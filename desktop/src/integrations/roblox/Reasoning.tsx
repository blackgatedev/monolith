// The visible reasoning: how Monolith knows what it claims. Causal chain, control-group test with a verdict,
// root-cause shares, co-moving metrics, impact ranges, what-if sizing. Plus the live cards: today's pacing,
// the month forecast, the release watch, and price experiments.
import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, Clock3, HelpCircle, Rocket, ShieldCheck, TrendingUp } from 'lucide-react';
import type { ControlTest, Forecast, Pacing, PriceExperiment, RbxGame, RbxInsight, ReleaseWatch } from '@monolith/shared';
import { TimeChart } from './charts';
import { day, fmt, hour, METRIC_LABEL, pct, pts, withGaps } from './format';
import { rbx } from './api';


export const VERDICT: Record<ControlTest['verdict'], { label: string; tone: 'strong' | 'mid' | 'weak'; text: string }> = {
  likely_causal: { label: 'Likely caused', tone: 'strong', text: 'The effect holds against a comparison group, rarely shows up on random dates, has a mechanism, and the cause came first.' },
  plausible: { label: 'Plausibly linked', tone: 'mid', text: 'The effect is real, but at least one causal check is missing or weak. Treat it as a strong lead, not proof.' },
  inconclusive: { label: 'Coincided with', tone: 'weak', text: 'The timing lines up, but the evidence doesn’t separate it from normal variation.' },
};

/** "How we know": the argument as a checklist anyone can follow, then the one chart that proves it. */
export function HowWeKnow({ insight: i }: { insight: RbxInsight }) {
  const c = i.control;
  const mech = (i.coMoving ?? []).filter((m) => m.lagDays <= 0).slice(0, 2);
  const checks: { ok: 'yes' | 'no' | 'na'; title: string; text: string }[] = [];
  if (c) {
    const eff = c.unit === 'ratio' && c.effect != null ? Math.abs(c.effect * 100).toFixed(1) + ' pts' : c.effect != null ? pct(Math.abs(c.effect)).replace('+', '') : '—';
    const rng = c.interval ? (c.unit === 'ratio' ? `${Math.abs(c.interval[1] * 100).toFixed(1)}–${Math.abs(c.interval[0] * 100).toFixed(1)} pts` : `${pct(c.interval[0])} to ${pct(c.interval[1])}`) : null;
    const clear = !!c.interval && (c.interval[0] > 0 || c.interval[1] < 0);
    checks.push({ ok: clear ? 'yes' : 'no', title: `Compared with ${c.controlLabel}`, text: clear ? `${c.treatedLabel} moved ${eff} more than ${c.controlLabel}, which had the same week${rng ? ` (90% range ${rng})` : ''}.` : `The gap with ${c.controlLabel} isn’t clearly different from zero.` });
    checks.push(c.placeboRate == null
      ? { ok: 'na', title: 'Random-date check', text: 'Not enough history to test past dates yet.' }
      : { ok: c.placeboRate <= 0.1 ? 'yes' : 'no', title: 'Random-date check', text: `${Math.round(c.placeboRate * 100)}% of past dates with no event show a gap this big${c.placeboRate <= 0.1 ? ', so this is unusual.' : ', so it could be noise.'}` });
    checks.push({ ok: c.timingOk === false ? 'no' : c.timingOk ? 'yes' : 'na', title: 'Cause came first', text: c.timingOk === false ? 'The change started before the event, so the event can’t be the cause.' : c.timingOk ? 'The change starts after the event, not before.' : 'Timing couldn’t be checked.' });
  }
  if (mech.length || c) checks.push(mech.length
    ? { ok: 'yes', title: 'A mechanism moved too', text: mech.map((m) => `${m.label} ${m.metric.includes('Crash') && m.change != null && m.change > 1 ? (1 + m.change).toFixed(1) + '×' : pct(m.change)}`).join(' and ') + ', the same day.' }
    : { ok: 'no', title: 'A mechanism moved too', text: 'Nothing else moved that would explain how. Treat it as a lead.' });
  if (c) checks.push(c.confounders?.length
    ? { ok: 'no', title: 'Nothing else happened', text: c.confounders.map((x) => x.label).join('; ') + '.' }
    : { ok: 'yes', title: 'Nothing else happened', text: 'No other release, price change or campaign in the same window.' });
  const v = c ? VERDICT[c.verdict] : null;
  const lag = (i.coMoving ?? []).filter((m) => m.lagDays !== 0);
  if (!checks.length && !i.explainedBy?.length && !lag.length) return null;
  return <div className="rz" data-tour="rx-how">
    {v && <div className="rz-head"><span className="rz-verdict" data-tone={v.tone}>{v.tone === 'strong' ? <ShieldCheck size={13} /> : v.tone === 'mid' ? <HelpCircle size={13} /> : <AlertTriangle size={13} />}{v.label}</span><p>{v.text}</p></div>}
    {checks.length > 0 && <ol className="rz-list">{checks.map((k, n) => <li key={n} data-ok={k.ok}>
      <i>{k.ok === 'yes' ? <CheckCircle2 size={15} /> : k.ok === 'no' ? <AlertTriangle size={14} /> : <HelpCircle size={14} />}</i>
      <div><b>{k.title}</b><span>{k.text}</span></div>
    </li>)}</ol>}
    {c && <figure className="rz-proof">
      <figcaption><b>{c.treatedLabel} vs {c.controlLabel}</b><span>{METRIC_LABEL[c.metric] ?? c.metric}, daily · the line marks the event{withGaps(c.treated).some((p) => p.s === 'missing') ? ' · the gap is the stretch between the two compared weeks' : ''}</span></figcaption>
      <TimeChart height={170} granularity="day" zero={false} markers={[{ t: c.at, label: 'Event', kind: 'roblox', id: 'at' }]} activeMarker="at"
        series={[{ id: 't', label: c.treatedLabel, points: withGaps(c.treated), unit: c.unit, tone: 'bad' }, { id: 'c', label: c.controlLabel, points: withGaps(c.control), unit: c.unit, tone: 'secondary' }]} />
      <div className="rz-legend"><span><i data-t="bad" /> {c.treatedLabel}</span><span><i /> {c.controlLabel}</span></div>
    </figure>}
    {i.explainedBy && i.explainedBy.length > 0 && <div className="rz-who">
      <span className="rx-mini-h">Who it comes from</span>
      {i.explainedBy.map((e, n) => <div key={e.dim + e.value} className="rz-bar" style={{ ['--w' as string]: e.share, ['--i' as string]: n }}>
        <span>{e.value}<small>{dimLabel(e.dim)}</small></span><i><b /></i><em>{Math.round(e.share * 100)}%</em>
      </div>)}
    </div>}
    {lag.length > 0 && <div className="rz-who">
      <span className="rx-mini-h">Early signals</span>
      {lag.map((m) => <p key={m.metric + m.label} className="rz-lag"><b>{m.label}</b> moved {pct(m.change)}, {Math.abs(m.lagDays)} days {m.lagDays > 0 ? 'before' : 'after'}.</p>)}
    </div>}
  </div>;
}

const dimLabel = (d: string) => ({ Platform: 'device', AgeGroupV2: 'age', Country: 'country', FirstPlayAcquisitionSource: 'source', AcquisitionSource: 'source', ProductKey: 'product', IsNewUser: 'new vs returning' } as Record<string, string>)[d] ?? d;
// ── live cards ───────────────────────────────────────────────────────────────

export function PacingCard({ p }: { p: Pacing }) {
  const ratio = p.actual != null && p.expected ? p.actual / p.expected - 1 : null;
  const wd = new Date(p.through).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  return <div className="rz-card rz-live" data-verdict={p.verdict}>
    <span className="rx-mini-h"><Clock3 size={11} /> {p.label} · through {hour(p.through)}</span>
    <b className="rz-big">{fmt(p.actual, p.unit)}</b>
    <span className="rz-live-sub"><em data-v={p.verdict}>{ratio == null ? '—' : (ratio >= 0 ? pct(ratio) + ' ahead of' : pct(ratio).replace('−', '') + ' behind')}</em> a normal {wd} by now</span>
    <TimeChart compact height={64} granularity="hour" domain={[p.typical[0]?.t ?? p.through, p.typical.at(-1)?.t ?? p.through]}
      series={[{ id: 'today', label: 'Today', points: p.today, unit: p.unit, area: true, tone: p.verdict === 'behind' ? 'bad' : 'primary' }, { id: 'typ', label: `Typical ${wd}`, points: p.typical, unit: p.unit, tone: 'muted' }]} />
    {p.projected && <small className="rz-live-proj">Projected end of day: <b>{fmt(p.projected[0], p.unit)}–{fmt(p.projected[1], p.unit)}</b></small>}
  </div>;
}

export function ForecastCard({ f }: { f: Forecast }) {
  return <div className="rz-card rz-live">
    <span className="rx-mini-h"><TrendingUp size={11} /> {f.label} · forecast</span>
    <b className="rz-big">{fmt(f.projected, f.unit)}</b>
    <span className="rz-live-sub">{f.interval ? `80% range ${fmt(f.interval[0], f.unit)}–${fmt(f.interval[1], f.unit)}` : ''} · {fmt(f.monthToDate, f.unit)} so far</span>
    <TimeChart compact height={64} granularity="day" fan={f.bands} series={[{ id: 'f', label: f.label, points: f.points, unit: f.unit, area: true }]} />
    <small className="rz-live-proj">{f.note}</small>
  </div>;
}

export function ReleaseWatchCard({ w }: { w: ReleaseWatch }) {
  const tone = w.verdict === 'regressing' ? 'bad' : w.verdict === 'watch' ? 'warn' : w.verdict === 'healthy' ? 'good' : 'mute';
  return <div className="rz-card rz-live rz-watch" data-tone={tone}>
    <span className="rx-mini-h"><Rocket size={11} /> Release watch · v{w.versionNumber} · {w.hoursIn}h in</span>
    <b className="rz-big">{w.verdict === 'regressing' ? 'Regressing' : w.verdict === 'watch' ? 'Keep an eye' : w.verdict === 'healthy' ? 'Healthy' : 'Too early'}</b>
    {w.resemblesBad && <span className="rz-live-sub">First hours look <em data-v="behind">{Math.round(w.resemblesBad.similarity * 100)}% like v{w.resemblesBad.versionNumber}</em>, which later hurt retention</span>}
    <ul className="rz-checks">{w.checks.map((c) => <li key={c.metric + c.label} data-s={c.status}>
      <i />{c.label}<span>{c.status === 'pending' ? 'waiting' : c.unit === 'ratio' ? pts(c.now, c.before, 'ratio') : pct(c.change)}</span>
    </li>)}</ul>
  </div>;
}

export function ExperimentsCard({ game }: { game: RbxGame }) {
  const [list, setList] = useState<PriceExperiment[] | null>(null);
  useEffect(() => { let live = true; void rbx.experiments(game.id).then((r) => { if (live) setList(r.experiments); }).catch(() => { if (live) setList([]); }); return () => { live = false; }; }, [game.id]);
  if (!list?.length) return null;
  return <div className="rx-card rz-exp" data-tour="rx-experiments">
    <div className="rx-card-h"><b>Price experiments</b><small>every price change, read like an A/B test: same weekdays before and after</small></div>
    <div className="rz-exp-list">{list.map((e) => <div key={e.productKey + e.changedAt} className="rz-exp-item" data-v={e.verdict}>
      <div className="rz-exp-top"><b>{e.name}</b><span className="rz-exp-price">R$ {e.priceBefore} <ArrowRight size={12} /> R$ {e.priceAfter}</span><span className="rz-exp-v" data-v={e.verdict}>{e.verdict === 'keep' ? <><CheckCircle2 size={12} /> Keep</> : e.verdict === 'revert' ? 'Revert' : e.verdict === 'too_early' ? 'Too early' : 'Inconclusive'}</span></div>
      <div className="rz-exp-nums">
        <span><small>Sales / day</small><b>{fmt(e.unitsBefore, 'count')} → {fmt(e.unitsAfter, 'count')}</b><em>{e.unitsBefore && e.unitsAfter != null ? pct(e.unitsAfter / e.unitsBefore - 1) : ''}</em></span>
        <span><small>Revenue / week</small><b>{fmt(e.revenueBefore, 'robux')} → {fmt(e.revenueAfter, 'robux')}</b><em data-good={e.revenueBefore && e.revenueAfter && e.revenueAfter > e.revenueBefore || undefined}>{e.revenueBefore && e.revenueAfter != null ? pct(e.revenueAfter / e.revenueBefore - 1) : ''}</em></span>
        <span><small>Price sensitivity</small><b>{e.elasticity == null ? '—' : e.elasticity.toFixed(2)}</b><em>{e.elasticity == null ? '' : Math.abs(e.elasticity) < 1 ? 'low: buyers don’t mind' : 'high: buyers walk'}</em></span>
        {e.suggestedPrice != null && <span><small>Try next</small><b>R$ {e.suggestedPrice}</b><em>revenue-maximising estimate</em></span>}
      </div>
      <p>{e.note} <small>Changed {day(e.changedAt)}.</small></p>
    </div>)}</div>
  </div>;
}
