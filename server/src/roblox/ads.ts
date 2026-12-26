import {
  RBX_RANGE_MS,
  type AdsResult,
  type AdCampaign,
  type RbxGame,
  type RbxRange,
  type RbxPoint,
} from '@monolith/shared';
import { snapshot, readable } from './adApi.ts';
import { D, H } from './catalog.ts';
import { day } from './fake.ts';
import { raw } from './read.ts';
import { indexPoints, valid } from './stats.ts';

export const first = 'FirstPlayAcquisitionSource',
  dau = 'DailyActiveUsers',
  d1 = 'ForwardD1Retention';
export const sponsored = (value: string) => /^sponsored[ _]?ads?$/i.test(value);
export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
function complete(xs: (number | null | undefined)[]) {
  return xs.length && xs.every((x) => x != null) ? sum(xs as number[]) : null;
}
export type RichCampaign = Omit<AdCampaign, 'creatives'> & {
  deliveryStatus: string;
  deliveryStatusReasons: string[];
  targeting: Record<string, unknown>;
  paymentType: string;
  billingAccountId: string;
  durationInDays: number | null;
  bidStrategy: string | null;
  hourly: { spend: RbxPoint[]; clicks: RbxPoint[]; impressions: RbxPoint[] };
  clickPoints: RbxPoint[];
  impressionPoints: RbxPoint[];
  creatives: (AdCampaign['creatives'][number] & {
    creativeAssetId: string;
    status: string;
    reviewStatus: string;
    deliveryStatus: string;
    spend: number | null;
    ctr: number | null;
    cpc: number | null;
  })[];
};
export function adReport(g: RbxGame, range: RbxRange = '28d', to = day()) {
  const s = snapshot(g),
    from = to - RBX_RANGE_MS[range];
  const billing = g.keyScopes.includes('ad.billing:read') ? (s.billing ?? []) : [];
  const only = billing.length === 1 ? billing[0] : null;
  const result: Omit<AdsResult, 'campaigns'> & {
    campaigns: RichCampaign[];
    billing: typeof billing;
    paymentStatus: string | null;
    paymentStatusReason: string | null;
    outstandingBalance: number | null;
  } = {
    billing,
    paymentStatus: only?.paymentStatus ?? null,
    paymentStatusReason: only?.paymentStatusReason ?? null,
    outstandingBalance: only?.outstanding ?? null,
    availability: !readable(g) ? 'no_permission' : (s.error ?? (s.at ? 'ok' : 'syncing')),
    campaigns: [],
    balance: g.keyScopes.includes('ad.billing:read') ? s.balance : null,
    totals: { spend: null, plays: null, returningPlayers: null, costPerReturningPlayer: null, robuxFromPlayers: null },
  };
  const stats = new Map<string, { players: number | null; dailySales: number[]; dailyPlayers: Map<number, number> }>();
  if (result.availability !== 'ok' || !s.campaigns.length) return { result, stats };
  const lines = (m: string, ...dims: string[]) => raw(g.id, m, 'day', from, to, dims);
  const sources = lines(dau, first, 'IsNewUser');
  const dim = sources.some((l) => sponsored(l.dims[first]!)) ? first : 'AcquisitionSource';
  const traffic = (dim === first ? sources : lines(dau, dim)).find((l) => sponsored(l.dims[dim]!));
  const source = traffic?.dims[dim];
  const players = indexPoints(traffic?.points ?? []);
  const retention = indexPoints(lines(d1, dim).find((l) => l.dims[dim] === source)?.points ?? []);
  const sales = indexPoints(
    lines('CustomEventSumValue', 'CustomEventName').find(
      (l) => l.dims.CustomEventName === 'FirstPlaySpendRobux:' + source,
    )?.points ?? [],
  );
  const delivery = ['SpendUsd', 'Clicks', 'Impressions'].map((m) => lines('SponsoredAds' + m, 'AdId'));
  function aggregate(i: number, ids?: string[]) {
    const map = new Map<number, number>();
    for (const l of delivery[i]!)
      if (!ids || ids.includes(l.dims.AdId!))
        for (const p of l.points) if (valid(p)) map.set(p.t, (map.get(p.t) ?? 0) + p.v);
    return [...map].map(([t, v]): RbxPoint => ({ t, v, s: 'valid' })).sort((a, b) => a.t - b.t);
  }
  const direct = ['SpendUsd', 'Clicks', 'Impressions'].map((m) => lines('SponsoredAds' + m, 'CampaignId'));
  const total = indexPoints(aggregate(0));
  const sums = new Map<number, number>();
  for (const l of direct[0]!) for (const p of l.points.filter(valid)) sums.set(p.t, (sums.get(p.t) ?? 0) + p.v);
  for (const [t, v] of sums) total.set(t, Math.max(v, total.get(t) ?? 0));
  const hour = Math.floor(Date.now() / H) * H;
  const hourly = (metric: string, id: string) =>
    raw(g.id, 'SponsoredAds' + metric, 'hour', hour - 48 * H, hour, ['CampaignId']).find(
      (l) => l.dims.CampaignId === id,
    )?.points ?? [];
  const amount = (i: number, ids: string[]) => complete(aggregate(i, ids).map((p) => p.v));
  // Analytics reports no plays or post-click outcomes. Allocate only on matching
  // UTC days, including unmapped ads in the denominator. Never rank creatives by spend share.
  result.detail =
    'Complete UTC days. Roblox does not report plays here. D1 and first-day Robux use daily Sponsored Ads spend shares. D1 and its cost exclude immature days. Missing cohort coverage yields no estimate.';
  for (const x of s.campaigns) {
    const ids = x.ads.map((a) => a.id),
      points = (i: number) => direct[i]!.find((l) => l.dims.CampaignId === x.id)?.points ?? aggregate(i, ids),
      spendPoints = points(0);
    const days = spendPoints.filter(valid).filter((p) => p.v > 0);
    const dailyPlayers = new Map<number, number>();
    const returns = days.map(({ t, v }) => {
      const n = players.get(t),
        r = retention.get(t);
      if (n === undefined || !total.get(t)) return null;
      const count = (n * v) / total.get(t)!;
      dailyPlayers.set(t, count);
      return r !== undefined && r >= 0 && r <= 1 && t <= day() - 2 * D ? count * r : null;
    });
    const dailySales = days.map(({ t, v }) => (sales.has(t) ? (sales.get(t)! * v) / total.get(t)! : null));
    const spend = complete(spendPoints.map((p) => p.v));
    const n = dailyPlayers.size === days.length && days.length ? sum([...dailyPlayers.values()]) : null;
    const mature = days.filter((p) => p.t <= day() - 2 * D);
    const eligible = n !== null && n >= 30 && (spend ?? 0) >= 10;
    const returningPlayers = eligible ? complete(returns.slice(0, mature.length)) : null;
    const robuxFromPlayers = eligible ? complete(dailySales) : null;
    stats.set(x.id, {
      players: n,
      dailyPlayers,
      dailySales: robuxFromPlayers === null ? [] : (dailySales as number[]),
    });
    const { id, name, status, objective, startAt, endAt, budget, budgetPeriod, currency } = x;
    const campaign: RichCampaign = {
      targeting: x.targeting,
      deliveryStatus: x.deliveryStatus,
      deliveryStatusReasons: x.deliveryStatusReasons,
      paymentType: x.paymentType,
      billingAccountId: x.account,
      bidStrategy: x.bidStrategy,
      durationInDays: x.durationInDays,
      hourly: { spend: hourly('SpendUsd', id), clicks: hourly('Clicks', id), impressions: hourly('Impressions', id) },
      clickPoints: points(1),
      impressionPoints: points(2),
      id,
      name,
      status,
      objective,
      startAt,
      endAt,
      budget,
      budgetPeriod,
      currency,
      spend,
      spendPoints,
      impressions: complete(
        points(2)
          .filter(valid)
          .map((p) => p.v),
      ),
      clicks: complete(
        points(1)
          .filter(valid)
          .map((p) => p.v),
      ),
      plays: null,
      playPoints: [],
      returningPlayers,
      robuxFromPlayers,
      costPerReturningPlayer: returningPlayers ? sum(mature.map((p) => p.v)) / returningPlayers : null,
      attribution: returningPlayers !== null || robuxFromPlayers !== null ? 'source_estimate' : 'unavailable',
      creatives: x.ads.map((a, i) => {
        const impressions = amount(2, [a.id]),
          clicks = amount(1, [a.id]),
          spend = amount(0, [a.id]);
        return {
          id: a.id,
          name: 'Creative ' + (i + 1),
          creativeAssetId: a.asset,
          status: a.status,
          reviewStatus: a.reviewStatus,
          deliveryStatus: a.deliveryStatus,
          spend,
          impressions,
          clicks,
          ctr: impressions && clicks !== null ? clicks / impressions : null,
          cpc: clicks && spend !== null ? spend / clicks : null,
          plays: null,
          d1: null,
        };
      }),
    };
    result.campaigns.push(campaign);
  }
  const active = result.campaigns.filter((c) => c.spend);
  const spend = complete(result.campaigns.map((c) => c.spend)),
    returningPlayers = complete(active.map((c) => c.returningPlayers));
  const matureSpend = sum(
    active.flatMap((c) =>
      c.spendPoints
        .filter(valid)
        .filter((p) => p.t <= day() - 2 * D)
        .map((p) => p.v),
    ),
  );
  result.totals = {
    spend,
    plays: null,
    returningPlayers,
    robuxFromPlayers: complete(active.map((c) => c.robuxFromPlayers)),
    costPerReturningPlayer: returningPlayers ? matureSpend / returningPlayers : null,
  };
  return { result, stats };
}
