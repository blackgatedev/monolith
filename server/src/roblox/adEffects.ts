import type { AdCampaign, RbxInsight, RbxGame, RbxPoint } from '@monolith/shared';
import { first, dau, d1, sponsored, sum, type RichCampaign } from './ads.ts';
import { day } from './fake.ts';
import { D, H } from './catalog.ts';
import { raw } from './read.ts';
import { snapshot } from './adApi.ts';
import { valid, indexPoints } from './stats.ts';

type Emit = (
  c: AdCampaign,
  key: string,
  tone: RbxInsight['tone'],
  title: string,
  summary: string,
  action: string,
) => RbxInsight;
const pct = (v: number) => Math.round(v * 100) + '%';
const avg = (a: number[]) => sum(a) / a.length;
const amount = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 1 });
const play = 'AveragePlayTimeMinutesPerDAU';
function interval(a: number[]) {
  return amount(Math.min(...a)) + ' to ' + amount(Math.max(...a));
}
function windowMean(points: RbxPoint[], t: number, n: number) {
  const values = points.filter(valid).filter((p) => p.t >= t && p.t < t + n * D);
  return values.length === n ? avg(values.map((p) => p.v)) : null;
}
export function campaignEffects(g: RbxGame, c: RichCampaign, players: Map<number, number>, emit: Emit) {
  const s = snapshot(g);
  const days = c.spendPoints.filter(valid).filter((p) => p.v > 0);
  if (!days.length) return;
  const start = days[0]!.t,
    stop = days.at(-1)!.t + D;
  const lines = (m: string, ...dims: string[]) => raw(g.id, m, 'day', start - 7 * D, day(), dims);
  const source = (m: string) => lines(m, first).find((l) => sponsored(l.dims[first]!))?.points ?? [];
  const rate = (m: string) => {
    const index = indexPoints(source(m));
    const mature = days.filter((p) => index.has(p.t) && players.has(p.t));
    const count = sum(mature.map((p) => players.get(p.t)!));
    return count >= 30 ? sum(mature.map((p) => players.get(p.t)! * index.get(p.t)!)) / count : null;
  };
  const retention = rate(d1),
    week = rate('ForwardD7Retention');
  const organic = indexPoints(lines(d1, first).find((l) => /^organic$/i.test(l.dims[first]!))?.points ?? []);
  const peer = days.filter((p) => organic.has(p.t) && p.t <= day() - 2 * D).map((p) => organic.get(p.t)!);
  if (retention !== null && peer.length >= 3 && retention >= avg(peer))
    emit(
      c,
      'retention_win',
      'win',
      c.name + ' players kept coming back',
      'Estimated D1 was ' + pct(retention) + ' against ' + pct(avg(peer)) + ' for organic arrivals.',
      'Keep this audience as a benchmark.',
    );
  const bill = s.billing?.find((b) => b.id === c.billingAccountId);
  const upcoming = s.campaigns.find((x) => x.status === 'scheduled' && x.account === c.billingAccountId);
  if (bill && (bill.paymentStatus === 'ACTION_REQUIRED' || (bill.credit === 0 && upcoming))) {
    const blocked = bill.paymentStatus === 'ACTION_REQUIRED';
    const i = emit(
      c,
      'billing',
      blocked ? 'problem' : 'info',
      (upcoming?.name ?? c.name) + ' needs a billing check',
      bill.paymentStatusReason === 'NO_PAYMENT_METHOD'
        ? 'No payment method is on file. Delivery may be blocked.'
        : blocked
          ? 'Roblox requires billing action.'
          : 'Ad credit is zero. Check whether scheduled delivery uses a card.',
      'Review billing in Ads Manager.',
    );
    i.fingerprint = 'ads.billing:' + bill.id;
  }
  if (c.deliveryStatus === 'SERVING') {
    const today = c.hourly.clicks.filter(valid).filter((p) => p.t >= day());
    const initial = c.clickPoints.filter(valid).filter((p) => p.t >= start && p.t < start + 3 * D);
    const recent = c.hourly.spend.filter(valid).filter((p) => p.t >= day());
    const budget =
      c.budgetPeriod === 'daily' ? c.budget : c.budget && c.durationInDays ? c.budget / c.durationInDays : null;
    const pace =
      budget && recent.length
        ? ' Spending at ' + pct((sum(recent.map((p) => p.v)) * 24) / recent.length / budget) + ' of even daily pace.'
        : '';
    const clicks =
      today.length && initial.length
        ? ' ' +
          sum(today.map((p) => p.v)) +
          ' clicks in ' +
          today.length +
          ' reported hours today versus about ' +
          amount((avg(initial.map((p) => p.v)) * today.length) / 24) +
          ' at the opening daily average.'
        : '';
    const i = emit(
      c,
      'live',
      'info',
      c.name + ' is serving',
      'Roblox reports active delivery.' +
        pace +
        clicks +
        (retention === null ? ' D1 is pending.' : ' Estimated D1 is ' + pct(retention) + '.'),
      'Watch the next full day before changing targeting.',
    );
    i.caveats.push('UTC hours. Opening-day clicks are prorated evenly, without a time-of-day correction.');
    const change = s.events.filter((e) => e.id === c.id && e.at > day() - 3 * D && e.kind.endsWith('changed')).at(-1);
    if (change) i.chain?.unshift({ kind: 'trigger', label: change.label });
  }
  // Equal-length windows around confirmed delivery. Never fill an absent
  // observation with zero. The endpoints are alternative baselines, not a CI.
  if (!c.startAt || Math.abs(c.startAt - start) > D || days.length < 3 || stop - start !== days.length * D) return;
  const ended = ['ended', 'paused'].includes(c.status);
  // Young games may have only a few days of history before their first campaign: shrink every window
  // to the consecutive days actually reported before the start (still at least 3).
  const reportedBefore = (() => {
    const have = new Set((raw(g.id, dau, 'day', start - 7 * D, start, [])[0]?.points ?? []).filter(valid).map((p) => p.t));
    let k = 0;
    while (k < 7 && have.has(start - (k + 1) * D)) k++;
    return k;
  })();
  const n = Math.min(7, days.length, reportedBefore, ended ? Math.floor((day() - stop) / D) : 7);
  if (n < 3) return;
  const windows = [start - n * D, start, ...(ended ? [stop] : [])];
  const cost = sum(days.slice(0, n).map((p) => p.v));
  if (cost < 10 || sum(days.slice(0, n).map((p) => players.get(p.t) ?? 0)) < 30) return;
  const compare = (p: RbxPoint[]) => windows.map((t) => windowMean(p, t, n));
  const traffic = lines(dau)[0]?.points ?? [];
  const partition = lines(dau, 'AcquisitionSource');
  if (!partition.some((l) => sponsored(l.dims.AcquisitionSource!))) return;
  const others = partition.filter((l) => !sponsored(l.dims.AcquisitionSource!));
  const control: RbxPoint[] = [];
  // Roblox omits breakdown rows whose value is zero (a tiny game before its campaign may only have
  // "Others"). On a day the total is reported, a missing source row means zero, not unknown.
  for (const t of windows)
    for (let j = 0; j < n; j++) {
      const at = t + j * D,
        reported = windowMean(traffic, at, 1) !== null,
        values = others.map((l) => windowMean(l.points, at, 1) ?? (reported ? 0 : null));
      if (values.length && values.every((x) => x !== null))
        control.push({ t: at, v: sum(values as number[]), s: 'valid' });
    }
  const counts = compare(traffic),
    base = compare(control);
  if ([...counts, ...base].some((x) => x === null)) return;
  const refs = ended ? [0, 2] : [0];
  const lift = refs.map((j) => counts[1]! - counts[j]! - (base[1]! - base[j]!));
  if (!ended) lift.push(counts[1]! - counts[0]!);
  const revenue = compare(lines('DailyRevenue')[0]?.points ?? []);
  const text = (a: (number | null)[], fmt = amount) => a.map((x) => (x === null ? 'pending' : fmt(x))).join(' → ');
  const additions = compare(lines(dau, 'IsNewUser').find((l) => l.dims.IsNewUser === 'true')?.points ?? []);
  const summary =
    (ended ? 'Before, during and after' : 'Before and during') +
    ' (' +
    n +
    ' days each), DAU ' +
    text(counts) +
    ', other sources ' +
    text(base) +
    ', new players ' +
    text(additions) +
    '. D1 ' +
    text(compare(lines(d1)[0]?.points ?? []), pct) +
    ', minutes ' +
    text(compare(lines(play)[0]?.points ?? [])) +
    ', Robux ' +
    text(revenue) +
    '. Estimated lift ' +
    interval(lift) +
    ' players/day or ' +
    interval(lift.map((x) => (x * n) / cost)) +
    ' player-days per dollar.';
  const i = emit(
    c,
    'campaign_effect',
    'info',
    c.name + ' traffic impact',
    summary,
    'Compare with a holdout before attributing the whole lift to ads.',
  );
  // Use first-play source controls for cohort metrics. Keep unavailable
  // controls explicit, especially for small games with suppressed cells.
  const controlSeries = (metric: string, ...dims: string[]) =>
    lines(metric, first, ...dims).find((l) => /^organic$/i.test(l.dims[first]!))?.points ?? [];
  const organicNew = compare(controlSeries(dau, 'IsNewUser'));
  const organicD1 = compare(controlSeries(d1));
  const organicPlay = compare(controlSeries(play, 'IsNewUser'));
  i.summary +=
    ' Organic new players ' +
    text(organicNew) +
    ', D1 ' +
    text(organicD1, pct) +
    ', minutes ' +
    text(organicPlay) +
    '.';
  if ([...additions, ...organicNew].every((x) => x !== null)) {
    const gains = refs.flatMap((j) => [
      additions[1]! - additions[j]!,
      additions[1]! - additions[j]! - (organicNew[1]! - organicNew[j]!),
    ]);
    i.summary +=
      ' Estimated incremental new players per dollar range from ' + interval(gains.map((x) => (x * n) / cost)) + '.';
  }
  const total = counts[1]! - counts[0]!;
  if (total) {
    const changes = [
      { value: 'Sponsored Ads', v: lift[0]! },
      { value: 'Other sources', v: base[1]! - base[0]! },
    ].filter((x) => x.v * total > 0);
    const scale = sum(changes.map((x) => Math.abs(x.v)));
    i.explainedBy = changes.map((x) => ({
      dim: 'AcquisitionSource',
      value: x.value,
      share: Math.abs(x.v) / scale,
      change: null,
    }));
  }
  if (week !== null) i.summary += ' Estimated sponsored D7 was ' + pct(week) + '.';
  let robuxPerDollar: number[] | null = null;
  if (revenue.every((x) => x !== null) && base.every((x) => x! > 0)) {
    const gains = refs.flatMap((j) => [revenue[1]! - revenue[j]!, revenue[1]! - (revenue[j]! * base[1]!) / base[j]!]);
    robuxPerDollar = gains.map((x) => (x * n) / cost);
    i.summary +=
      ' Estimated incremental Robux per dollar range from ' + interval(robuxPerDollar) + '.';
  }
  // Plain-language version first; the full before/during/after numbers stay available as a detail line.
  {
    const prefix = i.summary.startsWith('Early signal. ') ? 'Early signal. ' : '';
    const detail = i.summary.slice(prefix.length);
    const whole = (x: number) => Math.round(x).toLocaleString('en-US');
    const round = (x: number) => (Math.abs(x) >= 20 ? Math.round(x / 10) * 10 : Math.round(x));
    const lo = Math.min(...lift), hi = Math.max(...lift);
    const extra = lo === hi || round(lo) === round(hi) ? '~' + round(lo) : round(lo) + '–' + round(hi);
    const parts = [
      (ended ? 'While it ran, daily players averaged ' : 'So far, daily players average ') +
        whole(counts[1]!) + ' vs ' + whole(counts[0]!) + ' before; about ' + extra + ' a day of that came from the ads.',
    ];
    const organic = base[1]! - base[0]!;
    if (organic > Math.max(3, base[0]! * 0.3))
      parts.push('Other sources rose too (' + whole(base[0]!) + ' → ' + whole(base[1]!) + ' a day), so some growth wasn’t the ads.');
    if (ended) {
      const kept = counts[2]! - counts[0]!;
      parts.push(
        kept > Math.max(3, counts[0]! * 0.5)
          ? 'After it ended the game held ' + whole(counts[2]!) + ' a day' + (base[2]! > base[0]! * 1.5 ? ', mostly from non-ad sources, so the campaign seems to have kick-started discovery.' : '.')
          : 'After it ended, daily players fell back to about ' + whole(counts[2]!) + '.',
      );
    }
    if (week !== null) parts.push(week < 0.03 ? 'Few ad players stuck: about ' + pct(week) + ' were still playing a week later.' : 'About ' + pct(week) + ' of ad players were still playing a week later.');
    if (robuxPerDollar) parts.push('Each $1 brought roughly ' + interval(robuxPerDollar) + ' Robux in purchases during the window.');
    i.summary = prefix + parts.join(' ');
    const heldOn = ended && counts[2]! - counts[0]! > Math.max(3, counts[0]! * 0.5);
    i.title = (
      hi <= 0 ? c.name + ' hasn’t moved daily players'
      : heldOn ? c.name + ' left the game bigger than it found it'
      : ended ? c.name + ' lifted daily players while it ran'
      : c.name + ' is lifting daily players'
    ).slice(0, 80);
    i.caveats.unshift('Numbers: ' + detail);
  }
  i.control = {
    treatedLabel: 'Daily players',
    controlLabel: 'Other sources',
    metric: dau,
    unit: 'users',
    treated: traffic.filter((p) => windows.some((t) => p.t >= t && p.t < t + n * D)),
    control,
    at: start,
    effect: lift[0]!,
    interval: null,
    placeboRate: null,
    verdict: 'plausible',
  };
  i.chain = [
    { kind: 'trigger', label: c.name + ' started' },
    { kind: 'mechanism', label: 'Ad players +' + Math.round(Math.max(0, lift[0]!)) + '/day' },
    { kind: 'effect', label: 'Daily players ' + Math.round(counts[0]!) + ' → ' + Math.round(counts[1]!) },
  ];
  i.caveats.push(
    'Descriptive scenarios using changes in non-sponsored DAU, with raw change as a second baseline for active campaigns. Revenue uses flat and traffic-scaled baselines. Overlapping changes can explain the lift.',
  );
}

export function audienceQuality(g: RbxGame, c: RichCampaign, emit: Emit) {
  const end = day() - D,
    start = end - 7 * D;
  const lines = (m: string, ...dims: string[]) => raw(g.id, m, 'day', start, end, dims);
  const ctr = (dim: string) => {
    const views = lines('SponsoredAdsImpressions', dim);
    return lines('SponsoredAdsClicks', dim).flatMap((l) => {
      const value = l.dims[dim]!,
        clicks = sum(l.points.filter(valid).map((p) => p.v));
      const impressions = sum(
        views
          .find((x) => x.dims[dim] === value)
          ?.points.filter(valid)
          .map((p) => p.v) ?? [],
      );
      return impressions >= 1000 && clicks >= 30 ? [{ value, clicks, ctr: clicks / impressions }] : [];
    });
  };
  const quality = ctr('Platform')
    .flatMap(({ value, clicks, ctr }) => {
      function find(m: string) {
        return (
          lines(m, first, 'Platform', ...(m === d1 ? [] : ['IsNewUser'])).find(
            (l) => l.dims.Platform === value && sponsored(l.dims[first]!),
          )?.points ?? []
        );
      }
      const counts = find(dau).filter(valid),
        rates = indexPoints(find(d1)),
        minutes = indexPoints(find(play));
      const aligned = counts.filter((p) => rates.has(p.t));
      const n = sum(aligned.map((p) => p.v));
      if (n < 30 || aligned.length < 3) return [];
      const time = aligned.every((p) => minutes.has(p.t)) ? sum(aligned.map((p) => p.v * minutes.get(p.t)!)) / n : null;
      return [{ value, clicks, ctr, time, n, rate: sum(aligned.map((p) => p.v * rates.get(p.t)!)) / n }];
    })
    .sort((a, b) => b.rate - a.rate);
  const a = quality[0],
    b = quality.at(-1);
  if (
    !a ||
    !b ||
    a.rate - b.rate < Math.max(0.08, 2 * Math.sqrt((a.rate * (1 - a.rate)) / a.n + (b.rate * (1 - b.rate)) / b.n))
  )
    return;
  const describe = (x: typeof a) =>
    x.value +
    ' had ' +
    amount(x.clicks) +
    ' clicks, ' +
    pct(x.ctr) +
    ' CTR and ' +
    pct(x.rate) +
    ' sponsored D1' +
    (x.time === null ? '' : ' with ' + amount(x.time) + ' minutes');
  const i = emit(
    c,
    'audience',
    'opportunity',
    'Sponsored retention varies by platform',
    describe(a) + '. ' + describe(b) + '.',
    'Test targeting on ' + a.value + ' while holding creative constant.',
  );
  i.fingerprint = 'ads.audience:Platform';
  i.caveats.push('Across campaigns. Targeting alone cannot establish why retention differs.');
  for (const dim of ['OperatingSystem', 'AgeGroup', 'Gender']) {
    const top = ctr(dim).sort((a, b) => b.clicks - a.clicks)[0];
    if (top)
      i.caveats.push(
        dim + ' click leader ' + top.value + ' had ' + pct(top.ctr) + ' CTR. Retention unavailable for this split.',
      );
  }
}
