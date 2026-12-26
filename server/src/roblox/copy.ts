import type { RbxInsight } from '@monolith/shared';
import { compact, country, short } from './names.ts';

const pct = (x: number) => Math.round(100 * Math.abs(x)) + '%';
const sign = (x: number) => (x < 0 ? '−' : '+');
const points = (x: number) => sign(x) + Number((100 * Math.abs(x)).toFixed(1)) + ' pts';
const labels: Record<string, string> = {
  ClientCrashRate15m: 'crashes',
  ClientFpsP10: 'frame rate',
  ClientMemoryUsageP90: 'memory use',
  ForwardD1Retention: 'D1',
  AverageRevenuePerUser: 'spend per player',
  PayingUsersCVR: 'purchase rate',
  DailyActiveUsers: 'daily players',
  AveragePlayTimeMinutesPerDAU: 'playtime',
  AverageSessionLengthMinutes: 'session length',
  DataStoreRequestsByStatus: 'save failures',
  FunnelUserTotalCount: 'drop-offs',
  RFYPlayThroughRate: 'Home play-through',
};
function interval([lo, hi]: [number, number], money = false) {
  const negative = hi < 0;
  const [a, b] = negative ? [-hi, -lo] : [lo, hi];
  const k = a >= 1000 && b < 1000000;
  const band = k ? Math.floor(a / 1000) + '–' + Math.ceil(b / 1000) + 'K' : Math.floor(a) + '–' + Math.ceil(b);
  return (negative ? '−' : lo >= 0 ? '+' : '') + (money ? 'R$ ' : '') + band;
}
export function polish(i: RbxInsight, names: Map<string, string>) {
  const [a, b] = i.evidence;
  if (!a) return;
  const platform = a.dims?.Platform,
    source = a.dims?.FirstPlayAcquisitionSource;
  const test = i.control,
    range = i.impactRange;
  const rate = test?.effect ?? a.observed! - a.baseline!;
  if (i.rule === 'release.platform' && platform && a.metric === 'ForwardD1Retention') {
    i.title = platform + ' players are leaving faster since v' + i.versionNumber;
    const crash = i.evidence.find((e) => e.metric === 'ClientCrashRate15m' && e.dims?.Platform);
    const cause =
      test?.verdict === 'likely_causal'
        ? 'The release is the likely cause.'
        : test?.timingOk === false
          ? 'The decline started before the release.'
          : 'The timing alone cannot establish the cause.';
    i.summary =
      (crash ? 'Crashes rose ' + pct(crash.change!) + ' and ' : '') +
      'next-day retention fell ' +
      Number((Math.abs(rate) * 100).toFixed(1)) +
      ' percentage points' +
      (test?.effect != null ? ' relative to ' + test.controlLabel : '') +
      '. ' +
      cause +
      (i.robuxImpact
        ? ' At current traffic, lower spending per player could cost about R$ ' + compact(i.robuxImpact) + ' a week.'
        : '');
    i.actions = [
      'Compare ' +
        platform +
        ' crash reports before and after v' +
        i.versionNumber +
        ' and test a rollback with a small group.',
    ];
  }
  if (i.rule === 'release.watch') {
    i.title = i.title
      .replace('is tracking like', 'shows the same warning signs as')
      .replace('shows early regression signals', 'is showing early signs of trouble');
    i.summary =
      'Compared with the previous launch, ' +
      i.evidence
        .map((e) => (labels[e.metric] ?? e.label) + ' ' + (e.change! > 0 ? 'rose ' : 'fell ') + pct(e.change!))
        .join(' and ') +
      '. The first few hours may not reflect the full rollout.';
    i.actions = ['Compare the most frequent crashes with the previous version before expanding the rollout.'];
  }
  if (i.rule === 'storage.errors' && i.trend === 'improving') {
    i.summary =
      'About ' +
      pct(a.observed!) +
      ' of save requests still fail, above the usual ' +
      Number((a.baseline! * 100).toFixed(1)) +
      '%. Failures have eased over the last two days, but the reason is unclear.';
  }
  if (i.rule === 'segment.value' && b) {
    i.summary =
      'Playtime rose ' +
      pct(b.change!) +
      ' while the share of players who bought something fell ' +
      pct(a.change!) +
      '. Test whether local prices or offer timing explain the gap.';
    i.actions = ['Test a lower entry price with a small group and compare revenue per player.'];
  }
  if (i.rule === 'payer.concentration')
    i.summary =
      'The number of buyers fell ' +
      pct(a.change!) +
      ' while each buyer spent ' +
      pct(b!.change!) +
      ' more on average. Revenue now depends on fewer people, though we cannot see how much the biggest buyers spent.';
  if (i.rule === 'recommendation.signals' && a.metric === 'RFYPlayThroughRate') {
    i.summary =
      'Home play-through fell ' +
      pct(a.change!) +
      ' compared with the same weekdays. Fewer people are starting a session after seeing the game on Home. The data cannot tell us why.';
    i.actions = ['Compare the current thumbnail with the previous one and track how many viewers start playing.'];
  }
  if (i.rule === 'leading.dau' && range?.playersPerDay) {
    const r = range.playersPerDay;
    i.title = a.label + ' points to fewer players next week';
    i.summary =
      'After similar declines, daily player counts fell about a week later. Recent forecast errors suggest a drop of ' +
      compact(r[1]) +
      ' to ' +
      compact(r[0]) +
      ' players if that pattern repeats.';
    i.actions = ['Track daily players for seven days and compare the change with last week.'];
  }
  if (i.rule === 'acquisition.quality' && source && b) {
    i.title = 'Players from ' + source + ' are less likely to return';
    const d7 = i.evidence.find((e) => e.metric === 'ForwardD7Retention');
    i.summary =
      pct(a.observed!) +
      ' of players from ' +
      source +
      ' returned the next day, compared with ' +
      pct(b.observed!) +
      ' from ' +
      b.dims?.FirstPlayAcquisitionSource +
      '. ' +
      (d7 ? 'Seven-day retention also fell ' + pct(d7.change!) + '. ' : '') +
      'The audiences may differ.';
    i.actions = ['Run an ad showing the first minute of play and compare next-day returns.'];
  }
  if (i.rule === 'funnel.loss') {
    i.summary =
      'About ' +
      compact(a.observed!) +
      ' players stopped at this step this week, compared with the usual ' +
      compact(a.baseline!) +
      '. The counts show where players left, not why.';
    i.actions = ['Replay this step with a new account and check which interactions fail.'];
  }

  if (i.rule === 'product.breakout')
    i.actions = ['Keep ' + a.label + ' in its current position and compare first-time purchases next week.'];
  if (i.rule === 'acquisition.best' && source) i.title = source + ' players return most often and spend the most';
  if (i.rule === 'price.keep' && i.robuxImpact)
    i.summary = i.summary.replace('. ', '. That works out to about R$ ' + compact(i.robuxImpact) + ' more a week. ');
  const display = (dim: string, value: string) =>
    dim === 'Country'
      ? country(value)
      : dim === 'ProductKey'
        ? (names.get(value) ?? 'a product (ID ' + value + ')')
        : value;
  if (test) {
    const dim = Object.keys(a.dims ?? {})[0] ?? i.explainedBy?.[0]?.dim;
    if (dim === 'Country') {
      test.treatedLabel = country(test.treatedLabel);
      test.controlLabel = country(test.controlLabel);
    }
  }
  for (const s of i.chain ?? []) {
    if (s.kind === 'money' && range?.robuxPerWeek) {
      s.label = interval(range.robuxPerWeek, true) + ' / week';
      s.detail = 'About R$ ' + compact(i.robuxImpact!) + ' ' + (i.robuxImpact! < 0 ? 'less' : 'more') + ' a week.';
    } else if (s.kind === 'segment') {
      if (range?.playersPerDay)
        s.label =
          interval(range.playersPerDay) +
          ' ' +
          (a.metric === 'ForwardD1Retention'
            ? 'returning players'
            : a.metric === 'PayingUsers' || i.rule === 'product.breakout'
              ? 'buyers'
              : 'players') +
          ' / day';
      else if (i.segments[0]) s.label = 'Players in ' + display(i.segments[0].dim, i.segments[0].value);
    } else if (s.kind === 'trigger') {
      if (i.rule === 'storage.errors') s.label = 'Save failures spiked';
      else if (i.rule === 'funnel.loss') s.label = 'More players quit early';
      else if (i.rule === 'acquisition.best') s.label = 'Seven days of ' + source + ' arrivals';
      else if (i.rule === 'segment.value') s.label = 'Players stayed longer';
      else if (i.rule === 'product.change') s.label = a.label + ' sales shifted';
      else if (i.rule === 'payer.concentration') s.label = 'Fewer players bought items';
      else if (i.rule === 'recommendation.signals') s.label = 'Fewer viewers started playing';
      else if (i.rule === 'acquisition.quality') s.label = source + ' brought new players';
    } else if (s.kind === 'mechanism') {
      if (i.rule === 'storage.errors' && i.trend === 'improving') s.label = 'Failures eased over two days';
      else if (i.rule === 'payer.concentration')
        s.label = 'Spend per buyer ' + sign(s.change ?? 0) + pct(s.change ?? 0);
      else if (s.metric === 'ClientCrashRate15m' && s.change != null)
        s.label = (platform ? platform + ' ' : '') + 'crashes ' + Number((1 + s.change).toFixed(1)) + '×';
      else if (s.metric && labels[s.metric] && s.change != null)
        s.label = (platform ? platform + ' ' : '') + labels[s.metric] + ' ' + sign(s.change) + pct(s.change);
    } else if (s.kind === 'effect') {
      if (i.rule === 'storage.errors') s.label = 'Save failures at ' + pct(a.observed!);
      else if (i.rule === 'leading.dau') s.label = 'Fewer players next week';
      else if (a.metric === 'ForwardD1Retention' && s.metric === a.metric)
        s.label = (platform ?? source ?? 'Overall') + ' D1 ' + points(rate);
      else if (s.change != null) {
        const subject = s.metric === a.metric && a.dims?.ProductKey ? 'Sales' : (labels[s.metric ?? ''] ?? a.label);
        s.label = subject + ' ' + sign(s.change) + pct(s.change);
      }
    }
    if (s.label.split(/\s+/).length > 6) {
      s.detail ??= s.label;
      s.label = s.label.split(/\s+/).slice(0, 6).join(' ');
    }
  }
  i.title = short(i.title).replace(/^a product /, 'A product ');
  i.summary = i.summary.charAt(0).toUpperCase() + i.summary.slice(1);
}
export function headline(results: RbxInsight[]) {
  const byPriority = (a: RbxInsight, b: RbxInsight) => b.priority - a.priority;
  const problem = results
    .filter((i) => i.tone === 'problem')
    .sort(
      (a, b) =>
        Number(b.control?.verdict === 'likely_causal') - Number(a.control?.verdict === 'likely_causal') ||
        byPriority(a, b),
    )[0];
  const win = results.filter((i) => i.tone === 'win').sort(byPriority)[0];
  if (!problem || !win)
    return (problem ?? win)?.title ? (problem ?? win)!.title + '.' : 'No sustained declines detected.';
  const subject = win.evidence[0]!;
  const good =
    win.rule === 'acquisition.best'
      ? subject.dims?.FirstPlayAcquisitionSource + ' players spend the most'
      : win.rule === 'product.breakout'
        ? subject.label + ' sales are up'
        : win.title;
  const main = problem.evidence[0]!;
  const bad =
    problem.rule === 'release.platform' && main.metric === 'ForwardD1Retention'
      ? main.dims?.Platform + ' retention has slipped since v' + problem.versionNumber
      : problem.title.charAt(0).toLowerCase() + problem.title.slice(1);
  const sentence = good + ', but ' + bad + '.';
  return sentence.length <= 80 ? sentence : short(good, 32) + ', but ' + short(bad, 40) + '.';
}
