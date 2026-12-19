import type { AdCampaign, AdsResult, RbxGame } from '@monolith/shared';
import { Client, Failure, publicGames } from './client.ts';
import { put, state } from './store.ts';
import { D } from './catalog.ts';

const root = '/ads-management/v1/';
export const readable = (g: RbxGame) => g.keyScopes.includes('ad.campaign:read');
export type Campaign = Pick<
  AdCampaign,
  'id' | 'name' | 'status' | 'objective' | 'startAt' | 'endAt' | 'budget' | 'budgetPeriod' | 'currency'
> & {
  account: string;
  paymentType: string;
  deliveryStatus: string;
  deliveryStatusReasons: string[];
  targeting: Record<string, unknown>;
  bidStrategy: string | null;
  durationInDays: number | null;
  creator: { groupId?: string; userId?: string };
  ads: { id: string; asset: string; status: string; reviewStatus: string; deliveryStatus: string }[];
  learning: boolean;
};
export type AdEvent = {
  at: number;
  id: string;
  label: string;
  kind: 'started' | 'ended' | 'paused' | 'budget changed' | 'targeting changed' | 'creative changed';
};
export type Billing = {
  id: string;
  paymentStatus: string | null;
  paymentStatusReason: string | null;
  credit: number | null;
  outstanding: number | null;
};
type Snapshot = {
  billing?: Billing[];
  history?: { at: number; campaign: Campaign }[];
  at: number;
  campaigns: Campaign[];
  events: AdEvent[];
  balance: AdsResult['balance'];
  error?: 'error' | 'no_permission';
};
export function snapshot(g: RbxGame): Snapshot {
  const empty: Snapshot = { at: 0, campaigns: [], events: [], balance: null };
  return readable(g) ? state(g.id, 'advertising', empty) : empty;
}
async function pages(c: Client, path: string, key: string) {
  const rows: any[] = [];
  const seen = new Set<string>();
  let token = '';
  do {
    if (seen.has(token)) throw new Failure(502);
    seen.add(token);
    const res = await c.call(
      root + path + (token ? (path.includes('?') ? '&' : '?') + 'pageToken=' + encodeURIComponent(token) : ''),
    );
    rows.push(...(res[key] ?? []));
    token = res.nextPageToken;
  } while (token);
  return rows;
}
const money = (x: unknown) => (typeof x === 'string' && /^\d+$/.test(x) ? Number(x) / 1e6 : null);
const date = (s: string) => Date.parse(s) || null;
function decode(x: any, ads: any[]): Campaign {
  const reasons: string[] = x.deliveryStatusReasons ?? [];
  const status =
    x.status === 'CANCELLED' || reasons.some((r) => ['COMPLETED', 'EXPIRED'].includes(r))
      ? 'ended'
      : x.deliveryStatus === 'REJECTED'
        ? 'rejected'
        : x.status === 'PAUSED'
          ? 'paused'
          : reasons.includes('SCHEDULED') ||
              Date.parse(x.schedule?.startTime) > Date.now() ||
              x.deliveryStatus === 'IN_REVIEW'
            ? 'scheduled'
            : x.deliveryStatus === 'SERVING'
              ? 'active'
              : 'unknown';
  return {
    id: x.id,
    name: x.name || 'Unnamed campaign',
    status,
    objective: x.objective ?? null,
    account: x.billingAccountId,
    paymentType: x.paymentType,
    deliveryStatus: x.deliveryStatus,
    deliveryStatusReasons: reasons,
    targeting: x.targeting ?? {},
    bidStrategy: x.bid?.strategy ?? null,
    durationInDays: x.schedule?.durationInDays ?? null,
    creator: x.creator ?? {},
    learning: reasons.includes('LEARNING'),
    startAt: date(x.schedule?.startTime),
    endAt: date(x.schedule?.endTime),
    budget: money(x.budget?.amountMicros),
    currency: 'usd',
    budgetPeriod: x.budget?.type === 'DAILY' ? 'daily' : x.budget?.type === 'LIFETIME' ? 'total' : null,
    ads: ads
      .map((a) => ({
        id: a.id,
        asset: a.creativeAssetId,
        status: a.status,
        reviewStatus: a.reviewStatus,
        deliveryStatus: a.deliveryStatus,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}
// No lifecycle history endpoint. Schedule boundaries approximate delivery, other changes
// are observed at poll time (including externally initiated pauses).
function record(s: Snapshot, c: Campaign, kind: AdEvent['kind'], at: number) {
  s.events.push({ at, id: c.id, kind, label: "Sponsored campaign '" + c.name + "' " + kind });
}
export function confirmed(g: RbxGame, id: string, status: 'paused' | 'active') {
  const s = snapshot(g),
    c = s.campaigns.find((x) => x.id === id);
  if (!c) return;
  c.status = status;
  c.deliveryStatus = status === 'paused' ? 'NOT_SERVING' : 'UNKNOWN';
  s.history?.push({ at: Date.now(), campaign: c });
  record(s, c, status === 'paused' ? 'paused' : 'started', Date.now());
  put(g.id, 'advertising', s);
}
export async function refreshAds(c: Client, g: RbxGame, current: () => boolean) {
  const at = Date.now(),
    old = snapshot(g);
  try {
    const campaigns: Campaign[] = [];
    for (const x of await pages(
      c,
      'campaigns?targetUniverseIds=' +
        g.universeId +
        '&endedAfter=' +
        encodeURIComponent(new Date(at - 400 * D).toISOString()),
      'campaigns',
    )) {
      if (!current()) return false;
      if (x.targetUniverseId !== g.universeId || !/^[\w-]+$/.test(x.id)) continue;
      const cached = old.campaigns.find((y) => y.id === x.id);
      if (
        (cached?.status === 'ended' || (cached?.status === 'paused' && x.status === 'PAUSED')) &&
        cached.deliveryStatus &&
        cached.endAt &&
        cached.endAt < at - 3 * D
      ) {
        campaigns.push(cached);
        continue;
      }
      campaigns.push(decode(x, await pages(c, 'campaigns/' + x.id + '/ads', 'ads')));
    }
    const accounts = new Set(campaigns.map((x) => x.account));
    const billing: Billing[] = [];
    if (g.keyScopes.includes('ad.billing:read')) {
      const owner = c.demo
        ? undefined
        : (await publicGames([g.universeId]).catch(() => new Map())).get(g.universeId)?.creator;
      const groups = new Set(campaigns.flatMap((x) => (x.creator.groupId ? [x.creator.groupId] : [])));
      if (owner?.type === 'Group') groups.add(String(owner.id));
      for (const suffix of ['', ...[...groups].map((id) => '?groupId=' + encodeURIComponent(id))]) {
        const rows = await pages(c, 'billing-accounts' + suffix, 'billingAccounts').catch(() => []);
        for (const b of rows)
          if (accounts.has(b.id) && !billing.some((x) => x.id === b.id))
            billing.push({
              id: b.id,
              paymentStatus: b.paymentStatus ?? null,
              paymentStatusReason: b.paymentStatusReason ?? null,
              credit: money(b.adCreditBalanceMicros),
              outstanding: money(b.outstandingBalanceMicros),
            });
      }
    }
    const amount = accounts.size === 1 ? billing[0]?.credit : null;
    const balance: AdsResult['balance'] = amount == null ? null : { amount, currency: 'usd' };
    if (!current() || snapshot(g).events.some((e) => e.at > at)) return false;
    const history = (old.history ?? []).filter((x) => x.at > at - 400 * D);
    const s: Snapshot = {
      at,
      campaigns,
      balance,
      billing,
      history,
      events: old.events.filter((e) => e.at > at - 400 * D),
    };
    for (const x of campaigns) {
      const prev = old.campaigns.find((y) => y.id === x.id);
      if (!prev || JSON.stringify(prev) !== JSON.stringify(x)) history.push({ at, campaign: x });
      if (prev?.targeting && JSON.stringify(prev.targeting) !== JSON.stringify(x.targeting))
        record(s, x, 'targeting changed', at);
      if (!prev || prev.status === 'scheduled') {
        if (x.startAt && x.startAt <= at && !['scheduled', 'rejected'].includes(x.status))
          record(s, x, 'started', x.startAt);
      } else {
        if (x.status !== prev.status && (x.status === 'paused' || x.status === 'active'))
          record(s, x, x.status === 'active' ? 'started' : 'paused', at);
        if (prev.budget !== x.budget || prev.budgetPeriod !== x.budgetPeriod) record(s, x, 'budget changed', at);
        if (JSON.stringify(prev.ads) !== JSON.stringify(x.ads)) record(s, x, 'creative changed', at);
      }
      if (x.status === 'ended' && prev?.status !== 'ended' && (prev || (x.endAt && x.endAt <= at)))
        record(s, x, 'ended', x.endAt && x.endAt <= at ? x.endAt : at);
      if (c.demo && !prev && x.status === 'paused') record(s, x, 'paused', Math.floor(at / D) * D - 24 * D);
    }
    put(g.id, 'advertising', s);
    return campaigns.length > 0;
  } catch (e) {
    if (current())
      put(g.id, 'advertising', {
        ...old,
        at,
        error: e instanceof Failure && e.status === 403 ? 'no_permission' : 'error',
        balance: null,
      });
    return false;
  }
}
