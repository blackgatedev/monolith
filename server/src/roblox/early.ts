// Early signals for small games (below the main engine's 500-daily-player bar). The main engine's statistical tests
// need large samples, so at small scale it stays silent. These rules only claim what small data can support:
// records, sustained multi-day trends, growth that isn't retaining, release changes and bursty revenue. Every finding
// is labelled an early signal with modest confidence, and resolves itself when the pattern stops.
import {adReport} from './ads.ts';
import { adSignals } from './adRules.ts';
import type { Evidence, PlaceVersion, RbxGame, RbxInsight, RbxPoint, ReleaseWatch } from '@monolith/shared';
import { newId } from '../ids.ts';
import { get } from '../db.ts';
import { D, defs } from './catalog.ts';
import { day } from './fake.ts';
import { raw,funnelLabel } from './read.ts';
import { state } from './store.ts';
import { valid } from './stats.ts';

const DAU = 'DailyActiveUsers', CCU = 'PeakConcurrentPlayers', REV = 'DailyRevenue', D1 = 'ForwardD1Retention',
  PLAY = 'AveragePlayTimeMinutesPerDAU', SESSION = 'AverageSessionLengthMinutes', VISITS = 'Visits', ITEM = 'ItemMonetizationRevenue';
const SMALL = 'Early signal: with a small player base, day-to-day swings are large, so treat this as a lead, not a verdict.';
const round = (n: number) => (n >= 100 ? Math.round(n) : Math.round(n * 10) / 10);
const fmtN = (n: number) => (n >= 10_000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K' : n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 1 : 0 }));
const pctS = (x: number) => (x > 0 ? '+' : '−') + Math.round(Math.abs(x) * 100) + '%';
/** Roblox source ids → words (HomeRecommendation → Home recommendations). */
const SOURCE: Record<string, string> = { HomeRecommendation: 'Home recommendations', Search: 'Search', SponsoredAds: 'Sponsored ads', Friends: 'Friends', FriendActivity: 'Friends', Badges: 'Badges', Organic: 'Organic', External: 'outside Roblox', Other: 'other sources' };
const sourceName = (s: string) => SOURCE[s] ?? s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);

type Line = { t: number; v: number }[];
function series(id: string, m: string, from: number, to: number, dims: string[] = []) {
  return raw(id, m, 'day', from, to, dims);
}
const valuesOf = (points: RbxPoint[]): Line => points.filter(valid).map((p) => ({ t: p.t, v: p.v }));

function evidence(metric: string, points: RbxPoint[], observed: number, baseline: number | null, window?: { from: number; to: number }): Evidence {
  const def = defs.get(metric);
  return {
    metric, label: def?.label ?? metric, unit: def?.unit ?? 'count', observed, baseline,
    change: baseline ? observed / baseline - 1 : null, points: points.slice(-42), granularity: 'day', window,
  };
}

export function earlySignals(g: RbxGame, outlook: { releaseWatch?: ReleaseWatch | null }): RbxInsight[] {
  const id = g.id, end = day(), from = end - 60 * D, now = Date.now();
  const out: RbxInsight[] = [];
  const make = (o: Omit<RbxInsight, 'id' | 'gameId' | 'firstSeenAt' | 'lastSeenAt' | 'status' | 'related' | 'segments' | 'trend' | 'taskId'> & Partial<RbxInsight>): RbxInsight => ({
    id: newId(), gameId: id, firstSeenAt: now, lastSeenAt: now, status: 'open', related: [], segments: [], trend: 'new', taskId: null, ...o,
  });
  const line = (m: string) => series(id, m, from, end + D)[0];
  const versions = state<PlaceVersion[]>(id, 'versions', []).sort((a, b) => a.createdAt - b.createdAt);
  const dauLine = line(DAU);
  const dau = dauLine ? valuesOf(dauLine.points) : [];
  const typicalDau = dau.length ? mean(dau.slice(-14).map((p) => p.v)) : 0;
  if (dau.length < 7) return out;

  // 1 · Records: a day clearly above every earlier day (needs two weeks of history to mean anything).
  for (const [m, noun, unit, floor] of [[DAU, 'players', 'users', 20], [CCU, 'players online at once', 'users', 5], [REV, 'Robux', 'robux', 100]] as const) {
    const l = line(m);
    const pts = l ? valuesOf(l.points) : [];
    if (pts.length < 14) continue;
    // The record day is the highest of the last 3 reported days, so it stays visible for a few days.
    const lastThree = pts.filter((p) => p.t >= end - 3 * D);
    if (!lastThree.length) continue;
    const last = lastThree.reduce((b, p) => (p.v > b.v ? p : b));
    const before = pts.filter((p) => p.t < last.t), best = Math.max(...before.map((p) => p.v));
    if (before.length < 13 || last.v < floor || last.v <= best * 1.05) continue;
    const times = best > 0 ? last.v / best : null;
    const visits = valuesOf(line(VISITS)?.points ?? []);
    const vNow = visits.find((p) => p.t === last.t)?.v, vBefore = mean(visits.filter((p) => p.t < last.t).slice(-7).map((p) => p.v));
    const shipped = versions.filter((v) => v.createdAt >= last.t - 3 * D && v.createdAt <= last.t + D);
    // Which traffic source grew the most that day (when Roblox reports sources for this game).
    const sources = series(id, DAU, last.t - 8 * D, last.t + D, ['AcquisitionSource'])
      .map((s) => { const p = valuesOf(s.points); const day0 = p.find((x) => x.t === last.t)?.v ?? 0; return { name: sourceName(s.dims.AcquisitionSource ?? ''), gain: day0 - mean(p.filter((x) => x.t < last.t).map((x) => x.v)) }; })
      .filter((s) => s.name && Number.isFinite(s.gain) && s.gain > 0).sort((a, b) => b.gain - a.gain);
    const totalGain = sources.reduce((a, s) => a + s.gain, 0);
    const lead = sources[0];
    if(lead && /^sponsored/i.test(lead.name) && lead.gain>totalGain*.5){
      const {result,stats}=adReport(g,'7d',last.t+D);
      const driver=result.campaigns.filter(c=>(c.spend??0)>=10 && (stats.get(c.id)?.players??0)>=30 && c.spendPoints.some(p=>valid(p)&&p.t===last.t&&p.v>0)).sort((a,b)=>(b.spend??0)-(a.spend??0))[0];
      if(driver)lead.name='Sponsored ads, likely '+driver.name;
    }
    const date = new Date(last.t).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
    out.push(make({
      fingerprint: `early.record:${m}:${last.t}`, rule: 'early.record', category: 'milestone', tone: 'win', severity: 'low',
      title: `Record day: ${fmtN(round(last.v))} ${noun}${times && times >= 1.5 ? `, ${times.toFixed(1)}× your previous best` : ''}`,
      summary: `${date} beat your previous best of ${fmtN(round(best))} ${noun}` + (lead ? `. Most of the extra players came from ${lead.name}.` : '.') + (shipped.length ? ` It followed ${shipped.map((v) => 'v' + v.versionNumber).join(', ')}.` : ''),
      confidence: 0.9, priority: 40 + Math.min(20, Math.round((times ?? 1) * 4)),
      affectedPlayers: m === DAU ? Math.round(last.v - best) : null, robuxImpact: null,
      evidence: [evidence(m, l!.points, last.v, best, { from: last.t, to: last.t + D })],
      chain: [
        ...(shipped.length ? [{ kind: 'trigger' as const, label: 'Shipped ' + shipped.map((v) => 'v' + v.versionNumber).join(', '), strength: 0.5 }] : []),
        ...(lead ? [{ kind: 'mechanism' as const, label: `${lead.name} +${fmtN(round(lead.gain))} players`, strength: totalGain ? Math.min(0.95, lead.gain / totalGain) : 0.5 }] : []),
        ...(vNow && vBefore ? [{ kind: 'effect' as const, label: `Sessions ${pctS(vNow / vBefore - 1)}`, strength: 0.7 }] : []),
        { kind: 'effect', label: `${fmtN(round(last.v))} ${noun}`, strength: 1 },
      ],
      explainedBy: lead && totalGain ? sources.slice(0, 4).map((s) => ({ dim: 'AcquisitionSource', value: s.name, share: Math.min(1, s.gain / totalGain), change: null })) : undefined,
      actions: m === REV ? ['Check which product sold, and feature it while interest is high.'] : ['Find out what drove it (a shout-out, a recommendation push, the update) and do more of it.', 'Watch tomorrow’s day-1 retention: a spike only matters if those players come back.'],
      caveats: [unit === 'robux' ? 'Revenue at this scale moves with a few purchases.' : 'Spikes often fade; the next few days show whether it’s a new level.'],
    }));
  }

  // 2 · Growth that isn't sticking: more players, but they leave sooner or come back less.
  const recent = dau.slice(-7), prior = dau.slice(-14, -7);
  const growth = prior.length >= 5 ? mean(recent.map((p) => p.v)) / mean(prior.map((p) => p.v)) - 1 : NaN;
  const playPts = valuesOf(line(PLAY)?.points ?? []), d1Pts = valuesOf(line(D1)?.points ?? []);
  const weekChange = (pts: Line) => { const a = pts.slice(-7), b = pts.slice(-14, -7); return a.length >= 4 && b.length >= 4 ? mean(a.map((p) => p.v)) / mean(b.map((p) => p.v)) - 1 : NaN; };
  const playChange = weekChange(playPts), d1Change = weekChange(d1Pts);
  const sticking = growth > 0.3 && (playChange < -0.12 || d1Change < -0.12);
  if (sticking) {
    const steps=raw(id,'FunnelUserTotalCount','none',end-7*D,end,['FunnelName','FunnelStep'])
      .filter(l=>/onboarding/i.test(l.dims.FunnelName!)).sort((a,b)=>parseInt(a.dims.FunnelStep!)-parseInt(b.dims.FunnelStep!));
    const transition=steps.slice(1).flatMap((next,j)=>{
      const prev=steps[j]!,p=prev.points.filter(valid).at(-1),q=next.points.filter(valid).at(-1);
      return p&&q&&p.t===q.t&&p.v>q.v&&next.labels?.FunnelStep?[{loss:p.v-q.v,label:"Check the drop from '"+funnelLabel(prev)+"' to '"+funnelLabel(next)+"'."}]:[];
    }).sort((a,b)=>b.loss-a.loss)[0];
    const worse = [playChange < -0.12 ? `playtime per player ${pctS(playChange)}` : '', d1Change < -0.12 ? `day-1 retention ${pctS(d1Change)}` : ''].filter(Boolean);
    out.push(make({
      fingerprint: 'early.growth_not_sticking', rule: 'early.growth_not_sticking', category: 'retention', tone: 'problem', severity: 'medium',
      title: 'More players are arriving, but they’re not staying as long',
      summary: `Daily players are ${pctS(growth)} week over week, but ${worse.join(' and ')}. New players may be bouncing off the first session.`,
      confidence: 0.6, priority: 52, affectedPlayers: Math.round(mean(recent.map((p) => p.v)) - mean(prior.map((p) => p.v))), robuxImpact: null,
      evidence: [
        evidence(DAU, dauLine!.points, mean(recent.map((p) => p.v)), mean(prior.map((p) => p.v))),
        ...(playPts.length ? [evidence(PLAY, line(PLAY)!.points, mean(playPts.slice(-7).map((p) => p.v)), mean(playPts.slice(-14, -7).map((p) => p.v)))] : []),
        ...(d1Pts.length ? [evidence(D1, line(D1)!.points, mean(d1Pts.slice(-7).map((p) => p.v)), mean(d1Pts.slice(-14, -7).map((p) => p.v)))] : []),
      ],
      chain: [
        { kind: 'trigger', label: `Daily players ${pctS(growth)}`, strength: 1 },
        ...(playChange < -0.12 ? [{ kind: 'effect' as const, label: `Playtime ${pctS(playChange)}`, strength: 0.7 }] : []),
        ...(d1Change < -0.12 ? [{ kind: 'effect' as const, label: `Day-1 retention ${pctS(d1Change)}`, strength: 0.6 }] : []),
      ],
      actions: ['Play the first five minutes as a brand-new player. Is it obvious what to do?', transition?.label??'Check the onboarding funnel and FirstPlay journey in Behavior for the step where new players stop.'],
      caveats: [SMALL, 'New players usually retain worse than regulars, so a growth wave dilutes averages even when nothing is broken.'],
    }));
  }

  // 3 · Sustained trends: a metric moving the same way most days for a week (not one noisy day).
  for (const [m, label, unit, good] of [[PLAY, 'Playtime per player', 'min', 'up'], [SESSION, 'Session length', 'min', 'up'], [D1, 'Day-1 retention', '%', 'up']] as const) {
    if (sticking && (m === PLAY || m === D1)) continue; // already told as part of the growth story
    const l = line(m);
    const pts = l ? valuesOf(l.points).slice(-7) : [];
    if (pts.length < 6) continue;
    let down = 0, up = 0;
    for (let i = 1; i < pts.length; i++) { if (pts[i]!.v < pts[i - 1]!.v) down++; else if (pts[i]!.v > pts[i - 1]!.v) up++; }
    const change = pts.at(-1)!.v / pts[0]!.v - 1;
    const dir = down >= pts.length - 2 && change < -0.2 ? 'down' : up >= pts.length - 2 && change > 0.2 ? 'up' : null;
    if (!dir) continue;
    const bad = dir !== good;
    const show = (v: number) => (unit === '%' ? Math.round(v * 1000) / 10 + '%' : Math.round(v) + ' min');
    out.push(make({
      fingerprint: `early.trend:${m}:${dir}`, rule: 'early.trend', category: m === D1 ? 'retention' : 'engagement', tone: bad ? 'problem' : 'win', severity: bad ? 'medium' : 'low',
      title: `${label} has ${dir === 'down' ? 'fallen' : 'risen'} ${dir === 'down' ? down : up} of the last ${pts.length - 1} days`,
      summary: `${label} went from ${show(pts[0]!.v)} to ${show(pts.at(-1)!.v)} (${pctS(change)}) over a week, moving the same way almost every day. That consistency makes it more than a noisy day.`,
      confidence: 0.55, priority: bad ? 46 : 30, affectedPlayers: null, robuxImpact: null,
      evidence: [evidence(m, l!.points, pts.at(-1)!.v, pts[0]!.v, { from: pts[0]!.t, to: pts.at(-1)!.t + D })],
      actions: bad ? ['Compare with the release dates on the chart: did it start after an update?', 'Look at the journeys in Behavior for where sessions now end.'] : ['Note what changed this week, so you can repeat it.'],
      caveats: [SMALL],
    }));
  }

  // 4 · Release changes in the first hours/days (the main release watch waits for more data).
  const w = outlook.releaseWatch;
  if (w && w.hoursIn >= 6) {
    // Frame rate and crashes only: player counts and spend swing with the hour of day, so early hours can't compare them.
    const words: Record<string, string> = { ClientFpsP10: 'frame rate for the slowest players', ClientCrashRate15m: 'crash rate' };
    const moved = w.checks.filter((c) => words[c.metric] && c.change != null && c.now != null && (c.polarity === 'up' ? c.change < -0.15 : c.change > 0.3));
    const fps = moved.find((c) => c.metric.startsWith('ClientFps'));
    const crash = moved.find((c) => c.metric.startsWith('ClientCrash'));
    const lead = fps ?? crash;
    if (lead) {
      const v = w.versionNumber;
      out.push(make({
        fingerprint: `early.release:${v}`, rule: 'early.release', category: 'release', tone: 'problem', severity: 'medium', versionNumber: v,
        title: fps ? `v${v} may run slower: frame rate ${Math.round(fps.before ?? 0)} → ${Math.round(fps.now ?? 0)} FPS for the slowest players` : `v${v} may crash more: crash rate ${pctS(crash!.change!)}`,
        summary: `${w.hoursIn} hours after v${v} shipped, ${moved.map((c) => `${words[c.metric]} is ${pctS(c.change!)}`).join(' and ')} compared with the previous version. Slow frames on low-end devices often show up as shorter sessions a day or two later.`,
        confidence: w.hoursIn >= 24 ? 0.6 : 0.45, priority: 50, affectedPlayers: Math.round(typicalDau) || null, robuxImpact: null,
        evidence: [],
        chain: [{ kind: 'trigger', label: `v${v} shipped`, strength: 1 }, ...moved.map((c) => ({ kind: 'effect' as const, label: c.metric === 'ClientFpsP10' ? `Slowest FPS ${pctS(c.change!)}` : `Crashes ${pctS(c.change!)}`, strength: 0.6 }))],
        actions: ['Test v' + v + ' on a low-end phone and check the developer console for new warnings.', 'Compare what changed in this release: new effects, lighting, more parts or scripts.'],
        caveats: [`Only ${w.hoursIn} hours of data, and the hours of day differ between versions.`, SMALL],
      }));
    }
  }

  // 5 · Bursty revenue: a few purchases carry everything (with the product that sold most).
  const rev = valuesOf(line(REV)?.points ?? []).slice(-28);
  const total = rev.reduce((a, p) => a + p.v, 0);
  if (rev.length >= 14 && total >= 100) {
    const sorted = [...rev].sort((a, b) => b.v - a.v);
    const top3 = sorted.slice(0, 3).reduce((a, p) => a + p.v, 0);
    const zeroDays = rev.filter((p) => p.v === 0).length;
    if (top3 / total >= 0.7 && zeroDays >= rev.length / 2) {
      const products = series(id, ITEM, end - 28 * D, end + D, ['ProductKey'])
        .map((s) => ({ key: s.dims.ProductKey ?? '', robux: valuesOf(s.points).reduce((a, p) => a + p.v, 0) }))
        .filter((p) => p.key && p.robux > 0).sort((a, b) => b.robux - a.robux);
      const name = (key: string) => {
        const row = get<{ data: string }>('SELECT data FROM rb_prices WHERE game=? AND k=? ORDER BY t DESC LIMIT 1', id, key);
        try { return row ? (JSON.parse(row.data).name as string) : null; } catch { return null; }
      };
      const best = products[0], bestName = best ? name(best.key) : null;
      out.push(make({
        fingerprint: 'early.bursty_revenue', rule: 'early.bursty_revenue', category: 'monetization', tone: 'opportunity', severity: 'low',
        title: `Revenue comes in bursts: 3 days made ${Math.round((top3 / total) * 100)}% of this month’s Robux`,
        summary: `${zeroDays} of the last ${rev.length} days had no sales. A handful of purchases carry everything${bestName ? `, led by ${bestName}` : ''}. A cheap, always-relevant item gives the many non-buyers something to say yes to.`,
        confidence: 0.75, priority: 34, affectedPlayers: null, robuxImpact: null,
        evidence: [evidence(REV, line(REV)!.points, total / rev.length, null)],
        explainedBy: products.slice(0, 4).map((p) => ({ dim: 'ProductKey', value: name(p.key) ?? 'Product ' + p.key, share: p.robux / products.reduce((a, q) => a + q.robux, 0), change: null })),
        actions: ['Add a low-priced starter item (R$ 25–49) that every new player wants.', 'Put your best seller where new players see it in their first session.'],
        caveats: [SMALL],
      }));
    }
  }

  out.push(...adSignals(g,true,out));
  return out;
}
