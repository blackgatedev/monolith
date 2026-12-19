import { campaignEffects, audienceQuality } from './adEffects.ts';
import type { AdCampaign, RbxGame, RbxInsight } from '@monolith/shared';
import { newId } from '../ids.ts';
import { adReport, first, sponsored, sum, dau, d1 } from './ads.ts';
import { snapshot } from './adApi.ts';
import { D } from './catalog.ts';
import { raw } from './read.ts';
import { day } from './fake.ts';
import { contributions, valid, testWindow } from './stats.ts';

const play = 'AveragePlayTimeMinutesPerDAU',
  source = 'AcquisitionSource';
const pct = (x: number) => Math.round(100 * x) + '%';
const signed = (x: number) => (x > 0 ? '+' : '') + Math.round(x);
export const qualified = (players: number, spend: number) => players >= 30 && spend >= 10;
// Illustrative DevEx-style scenario, not an exchange quote. Stress the largest
// day's receipts by removing/repeating it. This is not a confidence interval.
export function roas(values: number[], spend: number) {
  const total = sum(values),
    burst = Math.max(...values);
  return [((total - burst) * 0.0035) / spend, ((total + burst) * 0.0035) / spend] as const;
}
type Pair = { ad: number; other: number };
export function impact(a: Pair, b: Pair) {
  return (a.ad * b.other) / a.other - b.ad;
}
export function split(a: Pair, b: Pair) {
  return contributions(
    ['ad', 'other'].map((k) => ({
      value: k === 'ad' ? 'Sponsored Ads' : 'Other sources',
      before: a[k as keyof Pair],
      after: b[k as keyof Pair],
      w0: 1,
      w1: 1,
    })),
    b.ad + b.other - a.ad - a.other,
  ).map(({ value, change, share }) => ({ dim: source, value, share, change }));
}
export function mix(a: Pair, b: Pair, r: Pair, s: Pair) {
  const before = a.ad / (a.ad + a.other),
    after = b.ad / (b.ad + b.other);
  const delta = after * s.ad + (1 - after) * s.other - before * r.ad - (1 - before) * r.other;
  const composition = ((after - before) * (s.ad + r.ad - s.other - r.other)) / 2;
  const shifted =
    delta < 0 && after > before && composition < delta * 0.6 && Math.abs(s.other - r.other) <= Math.abs(delta) * 0.35;
  return { before, after, delta, composition, shifted };
}
export function adSignals(g: RbxGame, early: boolean, existing: RbxInsight[]) {
  const s = snapshot(g),
    out: RbxInsight[] = [];
  if (s.error || !s.campaigns.length) return out;
  const unique = () => [...new Map(out.map((i) => [i.fingerprint, i])).values()];
  const end = day() - D,
    now = Date.now();
  const { result, stats } = adReport(g, '28d', end);
  const candidates = result.campaigns.filter(
    (c) => !s.campaigns.find((x) => x.id === c.id)?.learning && qualified(stats.get(c.id)?.players ?? 0, c.spend ?? 0),
  );
  if (!candidates.length) return out;
  function emit(c: AdCampaign, key: string, tone: RbxInsight['tone'], title: string, summary: string, action: string) {
    const rule = 'ads.' + key;
    const item: RbxInsight = {
      id: newId(),
      gameId: g.id,
      rule,
      fingerprint: rule + ':' + c.id,
      category: 'acquisition',
      tone,
      severity: 'low',
      title: title.slice(0, 80),
      summary: (early ? 'Early signal. ' : '') + summary,
      priority: tone === 'info' ? 32 : 56,
      confidence: early ? 0.48 : 0.68,
      affectedPlayers: null,
      robuxImpact: null,
      firstSeenAt: now,
      lastSeenAt: now,
      status: 'open',
      related: [],
      segments: [],
      trend: 'new',
      taskId: null,
      evidence: [
        {
          metric: 'SponsoredAdsSpendUsd',
          label: c.name,
          unit: 'usd',
          dims: { AdCampaign: c.name },
          observed: c.spend,
          baseline: null,
          change: null,
          points: c.spendPoints,
          granularity: 'day',
          window: { from: end - 28 * D, to: end },
        },
      ],
      chain: [
        { kind: 'trigger', label: c.name + ' delivery' },
        { kind: 'effect', label: title },
      ],
      actions: [action],
      caveats: [
        ...(early ? ['Early signal. A few players can change this comparison.'] : []),
        'Player outcomes are estimates from daily Sponsored Ads spend shares. Campaign audiences may differ.',
      ],
    };
    out.push(item);
    return item;
  }
  const cache = new Map<string, ReturnType<typeof raw>>();
  function lines(metric: string, ...dims: string[]) {
    const key = [metric, ...dims].join();
    if (!cache.has(key)) cache.set(key, raw(g.id, metric, 'day', end - 42 * D, day(), dims));
    return cache.get(key)!;
  }
  // Require daily coverage in both arms. Missing rows are not zero.
  function groups(metric: string, dim: string, from: number, until: number) {
    const grouped = new Map<string, number>();
    const dims = dim === first && metric !== d1 ? [dim, 'IsNewUser'] : [dim];
    for (const l of lines(metric, ...dims)) {
      const points = l.points.filter(valid).filter((p) => p.t >= from && p.t < until);
      if (points.length * D !== until - from) return null;
      grouped.set(l.dims[dim]!, sum(points.map((p) => p.v)) / points.length);
    }
    return grouped;
  }
  function pair(dim: string, from: number, until: number, metric = dau, allowZero = false): Pair | undefined {
    if (metric !== dau && until - from > D) {
      let ad = 0,
        other = 0,
        adCount = 0,
        otherCount = 0;
      for (let t = from; t < until; t += D) {
        const n = pair(dim, t, t + D),
          v = pair(dim, t, t + D, metric);
        if (!n || !v) return;
        ad += v.ad * n.ad;
        other += v.other * n.other;
        adCount += n.ad;
        otherCount += n.other;
      }
      return { ad: ad / adCount, other: other / otherCount };
    }
    const counts = groups(dau, dim, from, until),
      rates = metric === dau ? null : groups(metric, dim, from, until);
    if (!counts || (metric !== dau && !rates)) return;
    const n = { ad: 0, other: 0 },
      v = { ad: 0, other: 0 };
    for (const [key, count] of counts) {
      const arm = sponsored(key) ? 'ad' : 'other';
      if (rates && !rates.has(key)) return;
      n[arm] += count;
      v[arm] += count * (rates?.get(key) ?? 1);
    }
    if (!n.other || (!n.ad && !allowZero)) return;
    return rates ? { ad: v.ad / n.ad, other: v.other / n.other } : n;
  }
  for (const c of candidates) {
    const { dailySales, dailyPlayers } = stats.get(c.id)!;
    campaignEffects(g, c, dailyPlayers, emit);

    if (dailySales.length) {
      const [lo, hi] = roas(dailySales, c.spend!);
      const tone =
        dailySales.filter((x) => x > 0).length < 5 ? 'info' : lo > 1.25 ? 'win' : hi < 0.65 ? 'problem' : 'info';
      const i = emit(
        c,
        'roas',
        tone,
        c.name + ' first-day return estimate',
        'Estimated first-day receipts cover ' +
          pct(lo) +
          ' to ' +
          pct(hi) +
          ' of spend when the largest sales day is removed or repeated.',
        'Check later purchases before judging lifetime returns.',
      );
      i.caveats.push(
        'Assumes $0.0035 per earned Robux as a DevEx-style scenario. This sensitivity range excludes later spending.',
      );
    }
    const peers = candidates.filter(
      (p) => p !== c && p.objective === c.objective && p.costPerReturningPlayer && (p.returningPlayers ?? 0) >= 10,
    );
    const cost = c.costPerReturningPlayer;
    if (cost && (c.returningPlayers ?? 0) >= 10 && peers.length) {
      const other = sum(peers.map((p) => p.spend!)) / sum(peers.map((p) => p.returningPlayers!));
      if (cost > other * 1.75 || cost < other * 0.57)
        emit(
          c,
          'cost_per_returning_player',
          cost > other ? 'problem' : 'win',
          c.name + (cost > other ? ' has costly returns' : ' brings cheaper returns'),
          'Estimated cost per D1 return was $' + cost.toFixed(2) + ' versus $' + other.toFixed(2) + ' for peers.',
          'Compare targeting over matching dates before changing spend.',
        ).caveats.push('Different delivery dates can explain this gap.');
    }
    const creatives = c.creatives
      .filter((a) => (a.impressions ?? 0) >= 1000 && a.ctr !== null)
      .sort((a, b) => b.ctr! - a.ctr!);
    const best = creatives[0],
      worst = creatives.at(-1);
    if (
      best &&
      worst &&
      best.ctr! > worst.ctr! * 1.5 &&
      best.ctr! - worst.ctr! > 3 * Math.sqrt(best.ctr! / best.impressions! + worst.ctr! / worst.impressions!)
    ) {
      const describe = (a: typeof best) =>
        a.name +
        ' had ' +
        a.clicks +
        ' clicks, ' +
        (100 * a.ctr!).toFixed(2) +
        '% CTR' +
        (a.cpc !== null ? ' and $' + a.cpc.toFixed(3) + ' per click' : '');
      emit(
        c,
        'creative',
        'opportunity',
        c.name + ' creative quality varies',
        describe(best) + '. ' + describe(worst) + '. Creative retention is unavailable.',
        'Test the stronger creative against a holdout.',
      );
    }
    const recent = c.spendPoints.filter(valid).filter((p) => p.t >= end - 7 * D && p.v > 0);
    const budget =
      c.budgetPeriod === 'daily'
        ? c.budget
        : c.budgetPeriod === 'total' && c.startAt && c.endAt && c.endAt > c.startAt
          ? (c.budget! * D) / (c.endAt - c.startAt)
          : null;
    if (
      c.status === 'active' &&
      budget &&
      recent.length >= 3 &&
      qualified(sum(recent.map((p) => dailyPlayers.get(p.t) ?? 0)), sum(recent.map((p) => p.v)))
    ) {
      const ratio = sum(recent.map((p) => p.v)) / recent.length / budget;
      if (ratio < 0.55 || ratio > 1.45)
        emit(
          c,
          'budget_pacing',
          'info',
          c.name + ' delivery is off pace',
          'Spend averaged ' + pct(ratio) + ' of daily pace on recent delivery days.',
          'Check delivery limits and schedule in Ads Manager.',
        ).caveats.push('UTC days can differ from billing days. Lifetime budgets use even pacing.');
    }
    for (const e of s.events.filter((e) => e.id === c.id && ['paused', 'ended', 'started'].includes(e.kind))) {
      const t = Math.floor(e.at / D) * D;
      if (t < end - 25 * D || t + 4 * D > day()) continue;
      const start = e.kind === 'started',
        from = start ? t + D : t - 3 * D;
      const points = c.spendPoints.filter(valid).filter((p) => p.t >= from && p.t < from + 3 * D);
      if (!qualified(sum(points.map((p) => dailyPlayers.get(p.t) ?? 0)), sum(points.map((p) => p.v)))) continue;
      const a = pair(source, t - 3 * D, t, dau, start),
        b = pair(source, t + D, t + 4 * D, dau, true),
        n = pair(first, t - 3 * D, t, dau, start),
        m = pair(first, t + D, t + 4 * D, dau, true);
      if (!a || !b || !n || !m) continue;
      // A simultaneous change elsewhere in the ad portfolio defeats a single-campaign comparison.
      if (s.events.some((other) => other.id !== c.id && Math.abs(other.at - e.at) < 4 * D)) continue;
      const loss = impact(a, b),
        newLoss = impact(n, m);
      if (start ? loss >= -a.ad * 0.25 : loss <= a.ad * 0.25 || newLoss <= 0) continue;
      const chain: RbxInsight['chain'] = [
        { kind: 'trigger', label: c.name + ' ' + e.kind },
        { kind: 'mechanism', label: 'Sponsored players ' + signed(b.ad - a.ad) + '/day' },
        { kind: 'effect', label: 'Daily players ' + signed(b.ad + b.other - a.ad - a.other) + '/day' },
      ];
      if (start) {
        for (const i of existing)
          if (
            i.evidence[0]?.metric === dau &&
            (i.evidence[0].change ?? 0) > 0 &&
            Math.abs((i.evidence[0].window?.from ?? 0) - t) < 4 * D
          ) {
            i.chain = chain;
            i.explainedBy = split(a, b);
            i.caveats.push(
              'Campaign timing matches this change. Other sources changed by ' +
                signed(b.other - a.other) +
                ' players per day.',
            );
          }
        continue;
      }
      if (out.some((i) => i.fingerprint === 'ads.paused_impact:' + c.id)) continue;
      const item = emit(
        c,
        'paused_impact',
        'info',
        c.name + ' traffic fell after delivery stopped',
        'In three days before versus three after, daily players fell by an estimated ' +
          Math.round(loss) +
          ' and new players by ' +
          Math.round(newLoss) +
          ' per day after adjusting for other sources.',
        'Compare the drop with savings and check for overlapping releases.',
      );
      item.chain = chain;
      item.priority = loss / (a.ad + a.other) > 0.25 ? 74 : 42;
      item.evidence.push({
        metric: dau,
        label: 'Daily players',
        unit: 'users',
        observed: b.ad + b.other,
        baseline: a.ad + a.other,
        change: (b.ad + b.other) / (a.ad + a.other) - 1,
        points: lines(dau)[0]?.points ?? [],
        granularity: 'day',
        window: { from: t + D, to: t + 4 * D },
      });
      item.summary += ' Other-source daily players changed by ' + signed(b.other - a.other) + '.';
      item.explainedBy = split(a, b);
      item.caveats.push(
        'Assumes sponsored traffic would have followed other sources proportionally. Other changes can affect both groups.',
      );
      if (e.kind === 'ended' && loss > (a.ad + a.other) * 0.25)
        emit(
          c,
          'budget_pacing',
          'opportunity',
          c.name + ' ended after driving growth',
          'The estimated loss exceeds a quarter of prior daily traffic.',
          'Review the acquisition plan and organic alternatives.',
        );
    }
  }

  // Decompose the same daily window as the finding. A first-day spend event covers
  // new arrivals only, so the residual includes returning buyers from every channel.
  for (const item of existing) {
    const e = item.evidence[0];
    if (!e || e.granularity !== 'day' || Object.keys(e.dims ?? {}).length || e.baseline === null || e.observed === null)
      continue;
    const revenue = e.metric === 'DailyRevenue';
    if (![dau, d1, play, 'DailyRevenue'].includes(e.metric)) continue;
    const until = e.window?.to ?? day(),
      from = e.window?.from ?? until - 7 * D;
    if (
      !candidates.some((c) => {
        const p = c.spendPoints.filter(valid).filter((x) => x.t >= from && x.t < until);
        return qualified(sum(p.map((x) => stats.get(c.id)!.dailyPlayers.get(x.t) ?? 0)), sum(p.map((x) => x.v)));
      })
    )
      continue;
    const dim = e.metric === dau ? source : first;
    const rates = e.metric === d1 || e.metric === play;
    const daily = (t: number) => {
      if (revenue) {
        const sales = lines('CustomEventSumValue', 'CustomEventName').find((l) =>
          /^FirstPlaySpendRobux:Sponsored[ _]?Ads?$/i.test(l.dims.CustomEventName!),
        );
        const point = sales?.points.find((p) => p.t === t);
        return point && valid(point) ? { ad: point.v, other: 0 } : undefined;
      }
      const counts = pair(dim, t, t + D);
      if (!counts || !rates) return counts;
      const r = pair(dim, t, t + D, e.metric);
      if (!r) return;
      const total = counts.ad + counts.other;
      return { ad: (r.ad * counts.ad) / total, other: (r.other * counts.other) / total };
    };
    const days = Array.from({ length: early ? 14 : 30 }, (_, j) => until - (j + 1) * D);
    const samples = days.map((t) => ({ t, x: daily(t) }));
    const compare = (arm: keyof Pair) => {
      const points = samples.flatMap(({ t, x }) => (x ? [{ t, v: x[arm], s: 'valid' as const }] : []));
      if (!early) return testWindow(points, until - D);
      if (points.length !== 14 || until - from !== 7 * D) return;
      return {
        observed: sum(points.slice(0, 7).map((p) => p.v)) / 7,
        baseline: sum(points.slice(7).map((p) => p.v)) / 7,
      };
    };
    const ad = compare('ad'),
      other = compare('other');
    if (!ad || !other) continue;
    const a = { ad: ad.baseline, other: revenue ? e.baseline - ad.baseline : other.baseline };
    const b = { ad: ad.observed, other: revenue ? e.observed - ad.observed : other.observed };
    const diff = e.observed - e.baseline;
    if (a.other < 0 || b.other < 0 || !diff || Math.abs(b.ad + b.other - a.ad - a.other - diff) > 0.25 * Math.abs(diff))
      continue;
    const parts = split(a, b).map((p) => ({
      ...p,
      dim: revenue ? 'FirstPlaySpend' : dim,
      value: revenue ? (p.value === 'Sponsored Ads' ? 'Sponsored first-day revenue' : 'Remaining revenue') : p.value,
    }));
    if (parts.length && (!item.explainedBy?.length || parts[0]!.value.startsWith('Sponsored'))) {
      item.explainedBy = parts;
      if (revenue)
        item.caveats.push(
          'Only first-day Robux have a measured acquisition source. Remaining revenue includes repeat buyers.',
        );
    }
  }
  const week = end - 7 * D,
    prior = week - 7 * D;
  const lead = candidates.find((c) => {
    const p = c.spendPoints.filter(valid).filter((p) => p.t >= week);
    return qualified(sum(p.map((x) => stats.get(c.id)!.dailyPlayers.get(x.t) ?? 0)), sum(p.map((x) => x.v)));
  });
  if (!lead) return unique();
  audienceQuality(g, lead, emit);
  const a = pair(first, prior, week),
    b = pair(first, week, end);
  if (!a || !b || Math.min(a.ad, b.ad) * 7 < 30) return unique();
  for (const metric of [d1, play]) {
    const r = pair(first, prior, week, metric),
      v = pair(first, week, end, metric);
    if (!r || !v) continue;
    const x = mix(a, b, r, v);
    if (x.delta >= -(metric === d1 ? 0.015 : 1)) continue;
    const fmt = metric === d1 ? pct : (n: number) => n.toFixed(1) + ' min';
    const label = metric === d1 ? 'D1 retention' : 'Playtime';
    const summary =
      'Sponsored share moved from ' +
      pct(x.before) +
      ' to ' +
      pct(x.after) +
      '. ' +
      label +
      ' went from ' +
      fmt(r.ad) +
      ' to ' +
      fmt(v.ad) +
      ' for ads and ' +
      fmt(r.other) +
      ' to ' +
      fmt(v.other) +
      ' for other sources.';
    if (x.shifted) {
      const i = emit(
        lead,
        'mix_shift',
        'info',
        label + ' fell as the audience changed',
        summary + ' The mix accounts for about ' + pct(Math.min(1, x.composition / x.delta)) + ' of the decline.',
        'Test more specific targeting or a creative that better matches gameplay.',
      );
      i.fingerprint = 'ads.mix_shift:' + metric;
      i.evidence.unshift({
        metric,
        label,
        unit: metric === d1 ? 'ratio' : 'minutes',
        observed: x.after * v.ad + (1 - x.after) * v.other,
        baseline: x.before * r.ad + (1 - x.before) * r.other,
        change: null,
        points:
          lines(metric, first, ...(metric === d1 ? [] : ['IsNewUser'])).find((l) => sponsored(l.dims[first]!))
            ?.points ?? [],
        granularity: 'day',
        window: { from: week, to: end },
      });
      i.explainedBy = [
        {
          dim: first,
          value: 'Sponsored Ads',
          share: Math.min(1, x.composition / x.delta),
          change: x.after / x.before - 1,
        },
      ];
      i.chain = [
        { kind: 'trigger', label: 'Sponsored share rose' },
        { kind: 'effect', label: label + ' fell' },
      ];
      for (const problem of existing)
        if (problem.rule === 'early.growth_not_sticking') {
          problem.tone = 'info';
          problem.summary = summary;
          problem.actions = i.actions;
          problem.explainedBy = i.explainedBy;
        }
      break;
    }
    if (v.other < r.other && v.ad < r.ad)
      for (const i of existing)
        if (
          i.rule === 'early.growth_not_sticking' ||
          (i.evidence[0]?.metric === metric &&
            !Object.keys(i.evidence[0]?.dims ?? {}).length &&
            (i.evidence[0].change ?? 0) < 0)
        )
          i.summary += ' Both groups weakened over the last two mature weeks. ' + summary;
  }
  return unique();
}
