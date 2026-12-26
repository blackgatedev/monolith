// Ads: your Roblox ad campaigns, what Roblox reports (spend, impressions, clicks) next to what Monolith
// measures after the click (players who came back, Robux they spent). Pause/resume only, always confirmed.
import { useEffect, useRef, useState } from 'react';
import type { AdCampaign, AdsResult, RbxGame, RbxPoint, RbxRange } from '@monolith/shared';
import { Sparkline } from './charts';
import { AVAILABILITY_TEXT, fmt } from './format';
import { errorText, rbx } from './api';


const money = (v: number | null | undefined) => (v == null ? '—' : v < 1 && v > 0 ? '$' + v.toFixed(v < 0.01 ? 4 : 3) : fmt(v, 'usd'));
const rate = (v: number | null | undefined) => (v == null ? '—' : (v * 100).toFixed(v < 0.1 ? 1 : 0) + '%');
const date = (t: number | null) => (t ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '—');

const STATUS: Record<AdCampaign['status'], string> = {
  active: 'Live', paused: 'Paused', scheduled: 'Scheduled', ended: 'Ended', rejected: 'Rejected', draft: 'Draft', unknown: '—',
};

function liveStatus(c: AdCampaign): AdCampaign['status'] {
  if (c.status === 'active' && c.deliveryStatus && c.deliveryStatus !== 'SERVING') {
    if (c.deliveryStatusReasons?.includes('COMPLETED')) return 'ended';
    if (c.startAt && c.startAt > Date.now()) return 'scheduled';
  }
  return c.status;
}

function useAds(game: RbxGame, range: RbxRange) {
  const ref = useRef<HTMLElement>(null);
  const [seen, setSeen] = useState(false);
  const [data, setData] = useState<AdsResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { setSeen(true); io.disconnect(); } }, { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  useEffect(() => {
    if (!seen) return;
    let live = true;
    rbx.ads(game.id, range).then((d) => { if (live) { setData(d); setErr(null); } }).catch((e) => { if (live) setErr(errorText(e)); });
    return () => { live = false; };
  }, [seen, game.id, range]);
  return { ref, data, err, setData };
}

export function AdsSection({ game, range }: { game: RbxGame; range: RbxRange }) {
  const { ref, data, err, setData } = useAds(game, range);
  const campaigns = (data?.campaigns ?? []).map(withToday);
  const live = campaigns.find((c) => liveStatus(c) === 'active');
  const title = live ? `“${live.name}” is live` : campaigns.length ? 'Your ad campaigns' : 'Ads';
  const billingProblem = data?.paymentStatus && data.paymentStatus !== 'READY' && data.paymentStatus !== 'ACTIVE';

  const replace = (c: AdCampaign) => setData((d) => d && { ...d, campaigns: d.campaigns.map((x) => (x.id === c.id ? { ...x, ...c } : x)) });

  return <section id="rx-ads" className="rx-section" ref={ref} data-tour="rx-ads">
    <header className="rx-sec-head"><div><span className="rx-kicker">Ads</span><h2>{title}</h2></div>
      {data?.totals.spend != null && <span className="rx-sec-note">{money(data.totals.spend)} spent · {data.totals.costPerReturningPlayer != null ? <>{money(data.totals.costPerReturningPlayer)} per returning player <em className="rx-est">est.</em></> : 'returning players still maturing'}</span>}
    </header>
    {err ? <div className="rx-unavail" data-a="error"><b>Couldn’t load ads</b><span>{err}</span></div>
      : !data ? <div className="rx-skel" style={{ height: 220 }} />
      : data.availability !== 'ok' ? <div className="rx-unavail" data-a={data.availability}>
          <b>{AVAILABILITY_TEXT[data.availability] || 'No ads data'}</b>
          <span>{data.availability === 'no_permission' ? 'Add the ad.campaign (read) and ad.billing (read) permissions to your API key to see campaigns here.' : data.detail}</span>
        </div>
      : !campaigns.length ? <div className="rx-unavail" data-a="ok"><b>No campaigns for this game yet</b><span>Campaigns you create in Ads Manager appear here with what happened after the click.</span></div>
      : <>
        {billingProblem && <div className="rx-ad-warn" role="status">
          <b>Billing needs attention</b>
          <span>{data.paymentStatusReason === 'NO_PAYMENT_METHOD' ? 'Your ad account has no payment method, so new campaigns can’t run.' : `Roblox reports ${String(data.paymentStatus).toLowerCase().replace(/_/g, ' ')}${data.paymentStatusReason ? ` (${data.paymentStatusReason.toLowerCase().replace(/_/g, ' ')})` : ''}.`} Fix it in Ads Manager.</span>
        </div>}
        {live && <LiveCard c={live} />}
        <div className="rx-card rx-ad-list">
          <div className="rx-ad-row rx-ad-head" aria-hidden>
            <span>Campaign</span><span>Spend</span><span>Clicks</span><span>Click rate</span><span>Per click</span><span title="Players from ads who came back the next day (estimated from the Sponsored Ads source)">Came back</span><span>Per returning</span><span />
          </div>
          {campaigns.map((c) => <CampaignRow key={c.id} c={c} game={game} onChange={replace} />)}
          <p className="rx-foot">Spend, impressions and clicks are Roblox’s numbers. “Came back” and “per returning” are Monolith’s estimates from players who arrived through Sponsored Ads; Roblox doesn’t report plays per ad.</p>
        </div>
      </>}
  </section>;
}

/** Daily totals cover complete UTC days only; add today's hours so a live campaign shows what it has spent so far. */
function soFar(daily: number | null, hourly: RbxPoint[] | undefined, startAt: number | null) {
  const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  const hours = (hourly ?? []).filter((p) => p.v != null && p.t >= today && (!startAt || p.t >= startAt - 3600_000)).reduce((a, p) => a + p.v!, 0);
  return daily == null && !hours ? null : (daily ?? 0) + hours;
}

const withToday = (c: AdCampaign): AdCampaign => !c.hourly?.spend.length ? c : {
  ...c,
  spend: soFar(c.spend, c.hourly.spend, c.startAt),
  clicks: soFar(c.clicks, c.hourly.clicks, c.startAt),
  impressions: soFar(c.impressions, c.hourly.impressions, c.startAt),
};

function LiveCard({ c }: { c: AdCampaign }) {
  const spent = c.spend ?? 0;
  const total = c.budget != null && c.budgetPeriod === 'total' ? c.budget : null;
  const span = c.startAt && c.endAt ? c.endAt - c.startAt : null;
  const elapsed = span && c.startAt ? Math.min(1, Math.max(0, (Date.now() - c.startAt) / span)) : null;
  const used = total ? Math.min(1, spent / total) : null;
  const pace = used != null && elapsed ? used / elapsed : null;
  const runsOut = total && c.startAt && spent > 0 && elapsed ? c.startAt + (Date.now() - c.startAt) * (total / spent) : null;
  const ctr = c.impressions && c.clicks != null ? c.clicks / c.impressions : null;
  const hourly = c.hourly?.clicks ?? [];
  return <div className="rx-card rx-ad-live">
    <div className="rx-ad-live-main">
      <span className="rx-ad-dot" data-s="active" />
      <div>
        <b>{money(spent)}{total != null && <small> of {money(total)}</small>}</b>
        {used != null && <div className="rx-ad-bar" aria-label={`${Math.round(used * 100)}% of budget spent`}><i style={{ width: `${used * 100}%` }} />{elapsed != null && <em style={{ left: `${elapsed * 100}%` }} title="Even pace" />}</div>}
        <small>{pace == null ? `${date(c.startAt)} – ${date(c.endAt)}` : pace > 1.15 ? `Spending ahead of an even pace; budget runs out around ${date(runsOut)} (ends ${date(c.endAt)}).` : pace < 0.8 ? `Spending behind an even pace; some budget may be left on ${date(c.endAt)}.` : `On pace to finish the budget by ${date(c.endAt)}.`}</small>
      </div>
    </div>
    <div className="rx-ad-live-stats">
      <div><span>Impressions</span><b>{fmt(c.impressions, 'count', { compact: true })}</b></div>
      <div><span>Clicks</span><b>{fmt(c.clicks, 'count', { compact: true })}</b></div>
      <div><span>Click rate</span><b>{rate(ctr)}</b></div>
      <div><span>Per click</span><b>{c.clicks ? money(spent / c.clicks) : '—'}</b></div>
    </div>
    {hourly.length > 3 && <div className="rx-ad-live-spark"><small>Clicks per hour, last {hourly.length} h</small><Sparkline points={hourly} height={40} area /></div>}
  </div>;
}

function CampaignRow({ c, game, onChange }: { c: AdCampaign; game: RbxGame; onChange: (c: AdCampaign) => void }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<null | 'paused' | 'active'>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const s = liveStatus(c);
  const ctr = c.impressions && c.clicks != null ? c.clicks / c.impressions : null;
  const cpc = c.clicks && c.spend != null ? c.spend / c.clicks : null;
  const est = c.attribution === 'source_estimate';
  const canToggle = game.canManage && (s === 'active' || s === 'paused');
  const left = c.budget != null && c.budgetPeriod === 'total' ? Math.max(0, c.budget - (c.spend ?? 0)) : null;

  async function apply(state: 'paused' | 'active') {
    setBusy(true); setErr(null);
    try { const updated = await rbx.setAdState(game.id, c.id, state); if (updated) onChange(updated); setConfirm(null); }
    catch (e) { setErr(errorText(e)); }
    finally { setBusy(false); }
  }

  return <div className="rx-ad-item" data-open={open || undefined}>
    <div className="rx-ad-row">
      <button type="button" className="rx-ad-name" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="rx-ad-dot" data-s={s} title={STATUS[s]} />
        <span><b>{c.name}</b><small>{STATUS[s]} · {date(c.startAt)} – {date(c.endAt)}{c.budget != null && ` · ${money(c.budget)} ${c.budgetPeriod === 'daily' ? 'a day' : 'total'}`}</small></span>
      </button>
      <span>{money(c.spend)}</span>
      <span>{fmt(c.clicks, 'count', { compact: true })}</span>
      <span>{rate(ctr)}</span>
      <span>{money(cpc)}</span>
      <span>{c.returningPlayers == null ? '—' : fmt(c.returningPlayers, 'users')}{est && c.returningPlayers != null && <em className="rx-est">est.</em>}</span>
      <span>{c.costPerReturningPlayer == null ? '—' : <b>{money(c.costPerReturningPlayer)}</b>}</span>
      <span className="rx-ad-act">
        {canToggle && !confirm && <button type="button" className="rx-ad-btn" onClick={() => setConfirm(s === 'active' ? 'paused' : 'active')}>{s === 'active' ? 'Pause' : 'Resume'}</button>}
      </span>
    </div>
    {confirm && <div className="rx-ad-confirm" role="alertdialog" aria-label={confirm === 'paused' ? 'Confirm pause' : 'Confirm resume'}>
      <span>{confirm === 'paused'
        ? <>Pause <b>{c.name}</b>? Roblox stops showing these ads; nothing more is spent until you resume.</>
        : <>Resume <b>{c.name}</b>? Roblox starts spending again{left != null ? <>, up to <b>{money(left)}</b> left in its budget</> : c.budget != null ? <>, up to <b>{money(c.budget)}</b> a day</> : null}.</>}</span>
      {err && <small className="rx-ad-err">{err}</small>}
      <button type="button" className="rx-ad-btn" onClick={() => { setConfirm(null); setErr(null); }} disabled={busy}>Cancel</button>
      <button type="button" className="rx-ad-btn" data-primary onClick={() => apply(confirm)} disabled={busy}>{busy ? 'Working…' : confirm === 'paused' ? 'Pause campaign' : `Resume and spend`}</button>
    </div>}
    {open && <div className="rx-ad-detail">
      {c.spendPoints.length > 1 && <div className="rx-ad-spark"><small>Spend per day</small><Sparkline points={c.spendPoints} height={36} area /></div>}
      {c.targeting && <p className="rx-ad-target">{targetingText(c.targeting)}</p>}
      {c.creatives.length > 0 && <table className="rx-ad-creatives">
        <thead><tr><th>Ad</th><th>Impressions</th><th>Clicks</th><th>Click rate</th><th>Per click</th></tr></thead>
        <tbody>{[...c.creatives].sort((a, b) => (b.ctr ?? -1) - (a.ctr ?? -1)).map((a, i, all) => {
          const enough = (a.impressions ?? 0) >= 1000;
          const best = enough && i === 0 && all.length > 1;
          return <tr key={a.id} data-thin={!enough || undefined}>
            <td>{a.name}{a.status === 'PAUSED' && <small> · paused</small>}{best && <em className="rx-ad-best">best</em>}</td>
            <td>{fmt(a.impressions, 'count', { compact: true })}</td><td>{fmt(a.clicks, 'count', { compact: true })}</td>
            <td>{enough ? rate(a.ctr) : <small title="Fewer than 1,000 impressions">too few</small>}</td><td>{money(a.cpc)}</td>
          </tr>;
        })}</tbody>
      </table>}
    </div>}
  </div>;
}

function targetingText(t: Record<string, unknown>) {
  const list = (k: string) => (Array.isArray(t[k]) ? (t[k] as string[]).map((x) => x.toLowerCase().replace(/^age_/, '').replace(/_/g, '–')).join(', ') : null);
  const parts = [
    t.audienceType === 'ALL_PLAYERS' ? 'All players' : t.audienceType ? String(t.audienceType).toLowerCase().replace(/_/g, ' ') : null,
    list('devices') && 'devices: ' + list('devices'),
    list('ageGroups') && 'ages ' + list('ageGroups'),
    list('countries') && 'countries: ' + (t.countries as string[]).join(', '),
    list('regions') && 'regions: ' + (t.regions as string[]).join(', '),
  ].filter(Boolean);
  return parts.length ? 'Targeting · ' + parts.join(' · ') : '';
}

