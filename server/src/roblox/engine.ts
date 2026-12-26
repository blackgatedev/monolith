import { snapshot } from './adApi.ts';
import { adSignals } from './adRules.ts';
import { country, productName, compact, short } from './names.ts';
import { headline, polish } from './copy.ts';
import { eventsFor, audit } from './overlap.ts';
import { did, scale, contributions, indexPoints, pairedInterval, type Range } from './stats.ts';
import { decode } from './store.ts';
import { watch, monthly, pace } from './outlook.ts';
import { experiments } from './experiments.ts';
import type { Evidence, HealthScore, RbxGame, RbxPoint, RbxInsight, PlaceVersion, RbxSeries } from '@monolith/shared';
import { newId } from '../ids.ts';
import { all, get, tx } from '../db.ts';
import { defs, D, H } from './catalog.ts';
import { day } from './fake.ts';
import { raw, funnelLabel, values, emptyHealth, report } from './read.ts';
import { state, put, persist, insights, type Row } from './store.ts';
import { testWindow, valid, median, decompose, mean, sum } from './stats.ts';
import { alerts } from './alerts.ts';
import { earlySignals } from './early.ts';

const pct = (n: number) => Math.round(n * 100) + '%';
const delta = (n: number) => (n > 0 ? 'up ' + pct(n) : 'down ' + pct(-n));
const dau = 'DailyActiveUsers',
  rev = 'DailyRevenue',
  d1 = 'ForwardD1Retention',
  play = 'AveragePlayTimeMinutesPerDAU',
  session = 'AverageSessionLengthMinutes',
  crash = 'ClientCrashRate15m',
  fps = 'ClientFpsP10',
  ccu = 'PeakConcurrentPlayers',
  cvr = 'PayingUsersCVR',
  arpu = 'AverageRevenuePerUser',
  stick = 'DauMauStickiness',
  item = 'ItemMonetizationRevenue';
type Fact = Evidence & NonNullable<ReturnType<typeof testWindow>>;
export function fact(l: RbxSeries, end: number, label?: string): Fact | null {
  const w = testWindow(l.points, end);
  if (!w || l.availability !== 'ok') return null;
  const def = defs.get(l.metric)!;
  return {
    ...w,
    metric: l.metric,
    label: label ?? def.label,
    unit: label ? 'ratio' : def.unit,
    dims: l.dims,
    points: l.points,
    granularity: 'day',
    window: { from: end - D, to: end + D },
  };
}
function ratio(a: RbxSeries, b: RbxSeries, scale = 1): RbxSeries {
  const den = new Map(b.points.filter(valid).map((p) => [p.t, p.v]));
  return {
    ...a,
    points: a.points
      .filter(valid)
      .filter((p) => den.get(p.t)! > 0)
      .map((p) => ({ ...p, v: (p.v * scale) / den.get(p.t)! })),
  };
}
function combine(lines: RbxSeries[]) {
  if (!lines.length) return null;
  const totals = new Map<number, number[]>();
  for (const line of lines)
    for (const p of line.points.filter(valid)) {
      const arr = totals.get(p.t) ?? [];
      arr.push(p.v);
      totals.set(p.t, arr);
    }
  return {
    ...lines[0]!,
    dims: {},
    points: [...totals]
      .filter(([, a]) => a.length === lines.length)
      .map(([t, a]): RbxPoint => ({ t, v: sum(a), s: 'valid' })),
  };
}
export function enough(l: RbxSeries | undefined, end: number, min: number) {
  if (!l || l.availability !== 'ok') return false;
  return [end, end - D].every((t) => l.points.some((p) => p.t === t && valid(p) && p.v >= min));
}
export function evaluate(g: RbxGame) {
  const id = g.id,
    now = Date.now(),
    end = day() - D,
    results: RbxInsight[] = [];
  const cache = new Map<string, RbxSeries[]>();
  function lines(m: string, d: string[] = []) {
    const k = [m, ...d].join();
    if (!cache.has(k)) {
      const status = report(g, m, 'day', [...d]).availability;
      const a = status === 'ok' ? raw(id, m, 'day', end - (d.length && m !== item ? 90 : 400) * D, end + D, d) : [];
      cache.set(k, a);
    }
    return cache.get(k)!;
  }
  const line = (m: string, dim?: string, v?: string) =>
    dim ? lines(m, [dim]).find((l) => l.dims[dim] === v) : lines(m)[0];
  function read(m: string, dim?: string, v?: string, t = end) {
    const l = line(m, dim, v);
    if (!l) return null;
    if (m === d1) t = Math.min(t, Math.max(end - 4 * D, l.points.at(-1)?.t ?? end));
    return fact(l, t);
  }
  const traffic = read(dau),
    pay = read('PayingUsers'),
    money = read(rev),
    conversion = read(cvr),
    spend = read('AverageRevenuePerPayingUser');
  const large = enough(line(dau), end, 500) && !!traffic && traffic.baseline >= 500;
  const paid = large && enough(line('PayingUsers'), end, 50) && !!pay && pay.baseline >= 50;
  const versions = state<PlaceVersion[]>(id, 'versions', []).sort((a, b) => b.createdAt - a.createdAt);
  const release = versions.find((v) => v.createdAt >= end - 6 * D && v.createdAt < end - D);
  function add(
    rule: string,
    category: RbxInsight['category'],
    title: string,
    summary: string,
    action: string,
    facts: Fact[],
    tone: RbxInsight['tone'] = 'problem',
    sample = traffic?.observed ?? 0,
    impact: number | null = null,
    version?: number,
  ) {
    const f = facts[0]!;
    if (!large || !f || sample < 100) return;
    const confidence = Math.min(
      0.97,
      0.46 + Math.min(0.28, f.score * 0.045) + Math.min(0.23, Math.log10(sample / 100) * 0.105),
    );
    const critical = rule === 'storage.errors' && f.observed > 0.02;
    const severity = critical
      ? 'critical'
      : tone === 'win' || tone === 'info'
        ? 'low'
        : confidence > 0.75 && (Math.abs(f.change ?? 0) > 0.25 || rule === 'storage.errors')
          ? 'high'
          : 'medium';
    const segments = Object.entries(f.dims ?? {})
      .filter(([d]) => ['Country', 'AgeGroupV2', 'Platform', 'FirstPlayAcquisitionSource'].includes(d))
      .map(([dim, value]) => ({ dim, value, share: Math.min(1, sample / traffic!.observed) }));
    const fingerprint = [rule, JSON.stringify(f.dims), version ?? ''].join(':');
    const priority = Math.round(
      { critical: 55, high: 38, medium: 21, low: 8 }[severity] +
        confidence * 20 +
        Math.min(14, Math.log10(sample) * 3) +
        Math.min(8, f.score / 2),
    );
    const finding: RbxInsight = {
      id: newId(),
      gameId: id,
      fingerprint,
      rule,
      category,
      tone,
      severity,
      title,
      summary,
      confidence,
      priority,
      affectedPlayers: sample === traffic?.observed ? null : Math.round(sample),
      robuxImpact: impact,
      trend: 'new',
      evidence: facts.map(({ score: _score, significant: _significant, ...e }) => ({
        ...e,
        points: e.points.slice(-42),
      })),
      segments,
      actions: [action],
      caveats: [
        'These patterns can coincide without one causing the other.',
        ...(sample < 500 ? ['Limited sample of about ' + Math.round(sample) + ' per day.'] : []),
      ],
      versionNumber: version,
      related: facts.slice(1).map((a, n) => ({ id: a.metric + '-' + n, title: a.label + ' ' + delta(a.change ?? 0) })),
      firstSeenAt: now,
      lastSeenAt: now,
      status: 'open',
    };
    results.push(finding);
    return finding;
  }
  const bad = (a: Fact | null, up = false): a is Fact =>
    !!a?.significant && (up ? a.observed > a.baseline : a.observed < a.baseline);
  const facts = (...a: (Fact | null)[]) => a.filter((x) => x !== null);
  const engagement = read(play),
    yieldPerUser = read(arpu),
    loyalty = read(stick),
    discovery = read('ClickCVR');
  for (const a of facts(engagement, paid ? conversion : null)) {
    if (!a.significant || a.baseline <= 0) continue;
    if (a.metric === play && yieldPerUser?.significant && a.change! * yieldPerUser.change! < 0) continue;
    const high = a.metric === play && a.observed > Math.max(...values(a.points.filter((p) => p.t < a.window!.from)));
    add(
      high ? 'record.' + a.metric : 'shift.' + a.metric,
      high ? 'milestone' : a.metric === play ? 'engagement' : 'monetization',
      a.label + (high ? ' reached a new high' : ' is ' + delta(a.change!)),
      'Sustained movement on both matched days.',
      'Inspect the leading segments.',
      [a],
      a.change! > 0 ? 'win' : 'problem',
    );
  }
  if (paid && money?.significant && money.baseline >= 1000) {
    const drivers = facts(traffic, conversion, spend);
    const logs = decompose(
      drivers.map((d) => d.observed),
      drivers.map((d) => d.baseline),
    );
    const ranked = logs?.map((v, i) => ({ v: v * Math.sign(money.change!), i })).sort((a, b) => b.v - a.v);
    const lead = ranked?.[0];
    const detail =
      lead && lead.v > 0 && Math.abs(sum(logs!) - Math.log(money.observed / money.baseline)) < 0.1
        ? ' The largest aligned factor was ' +
          ['player count', 'payer conversion', 'spending per payer'][lead.i] +
          ' (' +
          delta(drivers[lead.i]!.change!) +
          ').'
        : ' The driver split is uncertain.';
    const win = money.observed > money.baseline;
    add(
      'revenue.drivers',
      'monetization',
      'Revenue is ' + delta(money.change!),
      'Daily revenue averaged R$ ' + compact(money.observed) + '.' + detail,
      'Compare purchase counts and prices for the leading products.',
      [money, ...drivers],
      win ? 'win' : 'problem',
      traffic!.observed,
      Math.round(7 * (money.observed - money.baseline)),
    );
  }
  if (paid && engagement?.significant && yieldPerUser?.significant && engagement.change! * yieldPerUser.change! < 0)
    add(
      'engagement.value',
      'monetization',
      'Playtime and spending are moving apart',
      'Time per player is ' +
        delta(engagement.change!) +
        ' while revenue per player is ' +
        delta(yieldPerUser.change!) +
        '.',
      'Review where offers appear in longer sessions.',
      [engagement, yieldPerUser],
      'opportunity',
    );
  if (traffic && traffic.change! >= -0.03 && bad(loyalty))
    add(
      'growth.churn',
      'retention',
      'Growth may be hiding churn',
      'Active players held up while stickiness fell ' + pct(-loyalty.change!) + '.',
      'Compare returning players by first-play source.',
      [loyalty, traffic],
    );
  for (const a of facts(traffic, read(ccu), read(d1))) {
    if (!a.significant || a.baseline < 0.01) continue;
    if (
      a.metric === d1 &&
      release &&
      lines(dau, ['Platform']).some((l) => enough(l, end, 500) && bad(read(d1, 'Platform', l.dims.Platform)))
    )
      continue;
    const record = a.observed > Math.max(...values(a.points.filter((p) => p.t < a.window!.from)));
    if (a.change! > 0 && !record) continue;
    add(
      record ? 'record.' + a.metric : 'drop.' + a.metric,
      record ? 'milestone' : 'engagement',
      a.label + (record ? ' reached a new high' : ' is ' + delta(a.change!)),
      record
        ? 'The two-day average beats every earlier day in the comparison window.'
        : 'Both recent days fell below their usual weekday levels.',
      'Check traffic sources and recent events.',
      [a],
      record ? 'win' : 'problem',
    );
  }
  for (const l of lines(dau, ['Platform'])) {
    const v = l.dims.Platform!,
      n = fact(l, end);
    if (!n || !enough(l, end, 500) || n.baseline < 500) continue;
    const issues = [d1, session, crash, fps, 'ClientMemoryUsageP90', rev]
      .map((m) => read(m, 'Platform', v))
      .filter(
        (a): a is Fact =>
          !!a &&
          (a.metric !== rev || enough(line('PayingUsers', 'Platform', v), end, 50)) &&
          bad(a, defs.get(a.metric)?.polarity === 'down'),
      );
    if (!issues.length) continue;
    const marker =
      release &&
      issues.every((a) => a.window!.from >= release.createdAt) &&
      issues.some((a) => {
        const first = Math.ceil(release.createdAt / D) * D;
        return testWindow(a.points, first + D)?.significant && !testWindow(a.points, first - D)?.significant;
      })
        ? release
        : undefined;
    if (marker) {
      for (const metric of [fps, crash]) {
        const current = line(metric, 'PlaceVersion', String(marker.versionNumber)),
          prior = line(metric, 'PlaceVersion', String(marker.versionNumber - 1));
        if (!current || !prior) continue;
        const history = { ...current, points: [...prior.points, ...current.points].sort((a, b) => a.t - b.t) };
        const comparison = fact(history, end);
        if (comparison && bad(comparison, metric === crash))
          issues.push({
            ...comparison,
            label:
              comparison.label + ' across all devices, v' + (marker.versionNumber - 1) + ' to v' + marker.versionNumber,
          });
      }
    }
    add(
      marker ? 'release.platform' : 'platform.regression',
      marker ? 'release' : 'performance',
      v + ' performance declined' + (marker ? ' after v' + marker.versionNumber : ''),
      issues.map((a) => a.label + ' is ' + delta(a.change!)).join(', ') + '.',
      'Reproduce on ' + v + ' and compare startup traces against the previous build.',
      issues,
      'problem',
      n.observed,
      null,
      marker?.versionNumber,
    );
  }
  const source = 'FirstPlayAcquisitionSource';
  const sources = lines(dau, [source, 'IsNewUser']);
  const totalSources = combine(sources);
  for (const l of sources) {
    const v = l.dims[source]!,
      ret = read(d1, source, v);
    if (!ret || !totalSources) continue;
    const t = ret.window!.from + D,
      n = fact(l, t),
      all = fact(totalSources, t);
    if (!n || !all || n.observed / all.observed < 0.15 || !enough(l, t, 500)) continue;
    const other = sources
      .filter((a) => a !== l && enough(a, t, 500))
      .sort((a, b) => sum(values(b.points)) - sum(values(a.points)))[0];
    if (!other) continue;
    const peer = read(d1, source, other.dims[source], t);
    if (
      !peer ||
      peer.observed > 1 ||
      ret.observed < 0 ||
      peer.window?.from !== t - D ||
      peer.observed - ret.observed < 0.08 ||
      ret.observed > peer.observed * 0.65
    )
      continue;
    if (
      ![t - D, t].every((time) => {
        const a = ret.points.find((p) => p.t === time),
          b = peer.points.find((p) => p.t === time);
        return a && b && valid(a) && valid(b) && b.v - a.v >= 0.08;
      })
    )
      continue;
    const time = lines(play, [source, 'IsNewUser']).find((a) => a.dims[source] === v);
    const played = time ? fact(time, t) : null;
    const cost = read('SponsoredAdsSpendUsd', undefined, undefined, t);
    const extra =
      /sponsored/i.test(v) && cost && ret.observed > 0
        ? ' Estimated spend per returning player is $' + (cost.observed / (n.observed * ret.observed)).toFixed(2) + '.'
        : '';
    add(
      'acquisition.quality',
      'acquisition',
      v + ' brings fewer returning players',
      pct(n.observed / all.observed) +
        ' of new players came through ' +
        v +
        '. Day-one retention was ' +
        pct(ret.observed) +
        ' versus ' +
        pct(peer.observed) +
        ' for ' +
        other.dims[source] +
        '.' +
        extra,
      'Test a creative that shows the actual first session.',
      facts(
        {
          ...ret,
          score: Math.min(
            7,
            (peer.observed - ret.observed) /
              Math.sqrt((ret.observed * (1 - ret.observed) + peer.observed * (1 - peer.observed)) / 500),
          ),
        },
        peer,
        n,
        played,
        extra ? cost : null,
      ),
      'opportunity',
      n.observed,
    );
  }
  for (const d of ['Platform', 'Country', 'AgeGroupV2'])
    for (const l of lines(dau, [d])) {
      const v = l.dims[d]!,
        p = read(play, d, v),
        c = read(cvr, d, v);
      if (enough(l, end, 500) && enough(line('PayingUsers', d, v), end, 50) && bad(p, true) && bad(c))
        add(
          'segment.value',
          'monetization',
          (d === 'Country' ? 'Players in ' + country(v) : d === 'Platform' ? v + ' players' : 'Players aged ' + v) +
            ' play longer but ' +
            (c.observed < 0.015 ? 'rarely buy' : 'buy less often'),
          'Playtime is ' + delta(p.change!) + ' and conversion is ' + delta(c.change!) + '.',
          'Test localized price tiers and offer timing.',
          [c, p],
          'opportunity',
          fact(l, end)?.observed ?? 0,
        );
    }
  function ratioRule(m: string, d: string, re: RegExp, rule: string, title: string, action: string) {
    const a = lines(m, [d]),
      total = combine(a),
      numer = combine(a.filter((l) => re.test(l.dims[d]!)));
    if (!numer || !total || !enough(total, end, 1000) || !enough(numer, end, 30)) return;
    const rate = fact(ratio(numer, total), end, title);
    if (bad(rate, true) && rate.observed - rate.baseline > 0.005)
      add(
        rule,
        'performance',
        title + ' rose to ' + pct(rate.observed),
        'The usual share was ' + pct(rate.baseline) + '. The increase persisted for two days.',
        action,
        [rate, ...(rule === 'session.exits' ? facts(read(crash), read('ClientMemoryUsageP90')) : [])],
      );
  }
  ratioRule(
    'DataStoreRequestsByStatus',
    'DataStoreStatus',
    /error|thrott|fail/i,
    'storage.errors',
    'Save failure rate',
    'Check save retries, request budgets and failed writes before the next release.',
  );
  ratioRule(
    'TotalSessionsEndedInBucket',
    'SessionTimeBucket',
    /^(0-60|<60|0-59)$/,
    'session.exits',
    'First-minute exits',
    'Time the loading screen and inspect first-session crashes.',
  );
  const server = facts(read('ServerFrameRateP10'), read('ServerCrashCount'), read('MemoryUsageP90')).filter(
    (a) => bad(a, a.metric !== 'ServerFrameRateP10') && a.baseline >= 5,
  );
  if (server.length)
    add(
      'server.health',
      'performance',
      'Server performance worsened',
      server[0]!.label + ' is ' + delta(server[0]!.change!) + '.',
      'Compare server memory and frame profiles by place.',
      facts(...server, read(session)),
    );
  const abuse = line('TotalAbuseReports'),
    hours = line('TotalPlayTimeHours');
  if (abuse && hours && enough(abuse, end, 30) && enough(hours, end, 1000)) {
    const a = fact(ratio(abuse, hours, 1000), end, 'Reports per 1,000 hours');
    if (bad(a, true) && a.baseline > 1)
      add(
        'safety.reports',
        'behavior',
        'More reports per hour played',
        'Reports per 1,000 hours rose ' + pct(a.change!) + '.',
        'Review report categories and moderation coverage.',
        [a],
      );
  }
  const flows = lines('EconomyTransactionAmount', ['FlowType', 'ItemSku']);
  for (const l of flows.filter((a) => /^source$/i.test(a.dims.FlowType!))) {
    const sink = flows.find((a) => /^sink$/i.test(a.dims.FlowType!) && a.dims.ItemSku === l.dims.ItemSku),
      wallet = read('EconomyAverageWalletBalance');
    if (!sink || !enough(sink, end, 500)) continue;
    const a = fact(ratio(l, sink), end, 'Source to sink ratio');
    if (bad(a, true) && a.observed > 1.2 && bad(wallet, true))
      add(
        'economy.balance',
        'monetization',
        'Balances are accumulating',
        'Rewards are outpacing spending for ' + l.dims.ItemSku + '.',
        'Inspect recent rewards and currency sinks.',
        [a, wallet],
      );
  }
  for (const [rule, metrics] of [
    ['discovery.stage', ['ClickCVR', 'EndToEndCVR', 'ImpressionCVR']],
    ['recommendation.signals', ['RFYPlayThroughRate', 'RFYD2To7PlayDays', 'RFYD1Playtime']],
  ] as const) {
    const weakest = facts(...metrics.map((m) => read(m)))
      .filter((a) => bad(a) && a.baseline > 0.005)
      .sort((a, b) => a.change! - b.change!);
    if (weakest.length && enough(line('UniqueUsersWithImpressions'), end, 5000))
      add(
        rule,
        'acquisition',
        weakest[0]!.metric === 'RFYPlayThroughRate'
          ? 'Home recommendations are converting less'
          : weakest[0]!.label + ' fell ' + pct(-weakest[0]!.change!),
        'The largest decline was ' + pct(-weakest[0]!.change!) + ' against comparable weekdays.',
        'Review creatives and qualified plays by traffic source.',
        weakest,
      );
  }
  for (const l of lines('ThumbnailQualifiedPTR', ['ThumbnailAsset'])) {
    const v = l.dims.ThumbnailAsset!,
      a = fact(l, end),
      b = read('ThumbnailAverageSessionLengthMinutes', 'ThumbnailAsset', v);
    if (bad(a, true) && bad(b) && enough(line('ThumbnailImpressions', 'ThumbnailAsset', v), end, 5000))
      add(
        'thumbnail.fit',
        'acquisition',
        'One thumbnail attracts more players but leads to shorter visits',
        'More viewers play but session length fell ' + pct(-b.change!) + '.',
        'Test artwork that better represents gameplay.',
        [a, b],
        'opportunity',
      );
  }
  const productNames = new Map<string, string>();
  for (const l of lines(item, ['ProductKey'])) {
    const a = fact(l, end),
      key = l.dims.ProductKey!;

    const config = get<Row>('SELECT data FROM rb_prices WHERE game=? AND k=? ORDER BY t DESC LIMIT 1', id, key);
    const name = productName(key, config && JSON.parse(config.data).name);
    productNames.set(key, name);
    if (!paid || !a || a.observed < 500) continue;
    a.label = name;
    const listed = config && JSON.parse(config.data).priceRobux;
    if (listed && Math.min(a.observed, a.baseline) / listed < 20) continue;
    const gross = line(item);
    if (gross && enough(gross, end, 2000)) {
      const share = fact(ratio(l, gross), end, 'Share of item revenue');
      if (
        share &&
        share.observed > 0.6 &&
        share.observed <= 1 &&
        share.baseline > 0.6 &&
        share.points.slice(-7).length === 7 &&
        share.points.slice(-7).every((p) => valid(p) && p.v > 0.6)
      )
        add(
          'product.concentration',
          'monetization',
          name + ' accounts for most sales',
          'It supplied ' + pct(share.observed) + ' of item revenue, with over 60% for seven reported days.',
          'Test another offer before changing the leading product.',
          [share],
          'opportunity',
        );
    }
    if (!a.significant || a.baseline < 500) continue;
    const snapshots = all<Row & { t: number }>(
      'SELECT data,t FROM rb_prices WHERE game=? AND k=? ORDER BY t DESC LIMIT 2',
      id,
      key,
    );
    const recent = snapshots[0],
      old = snapshots[1],
      price = recent && JSON.parse(recent.data).priceRobux,
      before = old && JSON.parse(old.data).priceRobux;
    const priceNote =
      recent && recent.t < end - D && recent.t > end - 7 * D && price > 0 && before > 0 && price !== before
        ? ' The listed price moved from R$ ' + before + ' to R$ ' + price + '. The number sold may also have changed.'
        : ' The total alone cannot tell us how many items sold.';
    add(
      'product.change',
      'monetization',
      name + ' sales ' + (a.change! > 0 ? 'rose ' : 'fell ') + pct(Math.abs(a.change!)),
      'Daily sales averaged about R$ ' +
        compact(a.observed) +
        ' compared with the usual R$ ' +
        compact(a.baseline) +
        '.' +
        priceNote,
      'Check recent price changes and placement for ' + name + '.',
      [a],
      a.change! > 0 ? 'win' : 'problem',
      traffic!.observed,
      Math.round(7 * (a.observed - a.baseline)),
    );
  }
  // Funnel counts are seven-day snapshots. Compare non-overlapping windows only.
  const funnel = raw(id, 'FunnelUserTotalCount', 'none', day() - 35 * D, day(), ['FunnelName', 'FunnelStep']);
  if (state<string>(id, 'FunnelName', '') === 'ok')
    for (const name of new Set(funnel.map((l) => l.dims.FunnelName!))) {
      const steps = funnel
        .filter((l) => l.dims.FunnelName === name)
        .sort((a, b) => a.dims.FunnelStep!.localeCompare(b.dims.FunnelStep!, undefined, { numeric: true }));
      const leaks: Fact[] = [];
      for (const [j, l] of steps.entries()) {
        const next = steps[j + 1];
        if (!next) continue;
        const counts = new Map(next.points.filter(valid).map((p) => [p.t, p.v]));
        const points = l.points
          .filter(valid)
          .filter((p) => p.v >= 500 && counts.has(p.t) && (day() - p.t) % (7 * D) === 0)
          .map((p) => ({ ...p, v: p.v - counts.get(p.t)! }));
        const current = points.at(-1);
        if (!current || current.t !== day() - 7 * D || points.length < 4) continue;
        const past = points.slice(0, -1).map((p) => p.v),
          baseline = median(past),
          noise = Math.max(30, baseline * 0.1, 1.4826 * median(past.map((x) => Math.abs(x - baseline))));
        const n = l.points.find((p) => p.t === current.t)?.v ?? 0;
        const previous = points.at(-2)!,
          previousN = l.points.find((p) => p.t === previous.t)?.v ?? 0;
        if (current.v < 100 || current.v / n - previous.v / previousN < 0.1 || current.v < baseline + 4 * noise)
          continue;
        leaks.push({
          metric: l.metric,
          label: next.labels?.FunnelStep
            ? "Drop-offs between '" + funnelLabel(l) + "' and '" + funnelLabel(next) + "'"
            : 'Drop-offs before ' + funnelLabel(next),
          unit: 'users',
          dims: l.dims,
          observed: current.v,
          baseline,
          change: baseline ? current.v / baseline - 1 : null,
          points,
          granularity: 'week',
          window: { from: current.t, to: day() },
          score: (current.v - baseline) / noise,
          significant: true,
          band: { low: Math.max(0, baseline - 2 * noise), high: baseline + 2 * noise },
        });
      }
      const worst = leaks.sort((a, b) => b.observed - a.observed)[0];
      if (worst)
        add(
          'funnel.loss',
          'behavior',
          'More ' +
            (name.toLowerCase() === 'onboarding' ? 'new ' : '') +
            'players quit ' +
            worst.label
              .slice('Drop-offs '.length)
              .replace(/before finish tutorial$/i, 'before finishing the tutorial')
              .replace(/before first sale$/i, 'before the first sale'),
          worst.observed +
            ' players stopped before the next step this week, compared with a typical ' +
            worst.baseline +
            '.',
          'Replay this transition with a new account and inspect failed interactions.',
          [worst],
          'problem',
          worst.observed,
        );
    }
  // Independent signals must clear both the practical and noise thresholds.
  if (paid && bad(pay) && bad(spend, true) && money && money.observed >= money.baseline * 0.9) {
    add(
      'payer.concentration',
      'monetization',
      'Fewer players are buying, but each buyer spends more',
      'Payers ' +
        delta(pay.change!) +
        ' and spend per payer ' +
        delta(spend.change!) +
        '. This suggests concentration risk. Individual purchases are unavailable.',
      'Check top-payer shares before expanding premium offers.',
      [pay, spend, money],
    );
  }
  const newcomers = read(dau, 'IsNewUser', 'true'),
    returning = read(dau, 'IsNewUser', 'false');
  if (bad(newcomers, true) && bad(returning) && returning.observed >= 500 && newcomers.baseline >= 500) {
    add(
      'growth.mix',
      'retention',
      'New arrivals may be masking churn',
      'New players ' + delta(newcomers.change!) + ', returning players ' + delta(returning.change!) + '.',
      'Check return incentives and acquisition mix.',
      [returning, newcomers],
    );
  }
  // Same access boundary only. Keep comparisons private to the owner.
  if (large && paid && conversion && g.scope === 'user:' + g.createdBy) {
    for (const r of all<Row>('SELECT data FROM rb_games WHERE id<>?', id)) {
      const peer = decode(r);
      if (peer.scope !== g.scope || peer.createdBy !== g.createdBy || peer.sync.status !== 'idle') continue;
      const other = (m: string) =>
        report(peer, m, 'day').availability === 'ok' ? raw(peer.id, m, 'day', end - 35 * D, end + D)[0] : undefined;
      const c = other(cvr);
      if (!c) continue;
      const counts = [other(dau), other('PayingUsers'), line(dau), line('PayingUsers')];
      if (
        !counts.every((l, j) =>
          Array.from({ length: 7 }, (_, i) => end - i * D).every((t) =>
            l?.points.some((p) => p.t === t && valid(p) && p.v >= (j % 2 ? 100 : 1000)),
          ),
        )
      )
        continue;
      const pairs = indexPoints(c.points),
        own = indexPoints(conversion.points);
      const ratios = Array.from({ length: 7 }, (_, j) => end - j * D).map((t) => pairs.get(t)! / own.get(t)!);
      if (ratios.every((x) => Number.isFinite(x) && x >= 2)) {
        add(
          'portfolio.conversion',
          'monetization',
          peer.name + ' converts at least twice as well',
          'Daily ratios ranged from ' +
            Math.min(...ratios).toFixed(1) +
            ' to ' +
            Math.max(...ratios).toFixed(1) +
            ' times. Audiences can differ.',
          'Test cross-promotion with a holdout group.',
          [conversion],
          'opportunity',
        );
        break;
      }
    }
  }
  const ad = indexPoints(line('SponsoredAdsSpendUsd')?.points ?? []);
  const products = lines(item, ['ProductKey']);
  const prices = experiments(id, products, day());
  const ads = snapshot(g);
  const campaignEvents = ads.error || !ads.campaigns.length ? [] : ads.events;
  const overlaps = eventsFor(
    versions,
    ad,
    prices.map((p) => p.item),
    products,
    ['Platform', 'Country', 'AgeGroupV2', 'IsNewUser'].map((d) => lines(dau, [d])),
    productNames,
    campaignEvents,
  );
  const starts = overlaps
    .filter(
      (e) =>
        e.key === 'ads' &&
        (campaignEvents.some((x) => x.kind === 'started' && Math.floor(x.at / D) * D === e.at) ||
          (!campaignEvents.some((x) => Math.floor(x.at / D) * D === e.at) && ad.get(e.at)! > ad.get(e.at - D)!)),
    )
    .map((e) => Math.floor(e.at / D) * D)
    .sort((a, b) => a - b);
  const campaign = starts.at(-1);
  function campaignTest(metric: string, v: string, t: number) {
    if (!campaign || campaign > t || !/sponsored/i.test(v)) return;
    const a = line(metric, source, v),
      b = lines(metric, [source]).find((l) => /organic/i.test(l.dims[source]!));
    if (!a || !b) return;
    const cohorts = [v, b.dims[source]!].map((k) =>
      indexPoints(sources.find((l) => l.dims[source] === k)?.points ?? []),
    );
    for (let u = campaign; u < Math.min(t + D, campaign + 7 * D); u += D) {
      if (!(ad.get(u)! > 0) || cohorts.some((m) => !(m.get(u)! >= 500 && m.get(u - 7 * D)! >= 500))) return;
    }
    return did(a, b, v, b.dims[source]!, campaign, t + D, starts, false, 0.02);
  }
  if (campaign && campaign >= end - 60 * D) {
    for (const m of ['ForwardD30Retention', 'ForwardD7Retention']) {
      const t = day() - (m.includes('30') ? 31 : 8) * D;
      const paidSource = sources.find((l) => /sponsored/i.test(l.dims[source]!));
      if (!paidSource || t < campaign + 2 * D) continue;
      const v = paidSource.dims[source]!,
        test = campaignTest(m, v, t),
        a = read(m, source, v, Math.min(t, campaign + 6 * D));
      if (!a || !bad(a) || !test?.interval || test.interval[1] >= -0.01) continue;
      const parent = results.find((i) => i.rule === 'acquisition.quality' && i.evidence[0]?.dims?.[source] === v);
      if (parent) {
        parent.evidence.push(a);
        parent.summary += ' ' + a.label + ' also fell ' + pct(-a.change!) + ' during the campaign.';
      } else {
        const created = add(
          'campaign.retention',
          'acquisition',
          v + ' cohorts retained worse',
          a.label + ' ' + delta(a.change!) + ' during the campaign.',
          'Check creative fit against organic cohorts.',
          [a],
        );
        if (created) created.control = test;
      }
    }
  }
  // Fit a seven-day lead on disjoint weekly observations. A separate recent
  // period must also beat the seasonal naive forecast.
  for (const m of ['RFYPlayThroughRate', d1]) {
    const signal = read(m);
    if (!bad(signal) || !traffic || !enough(line('UniqueUsersWithImpressions'), end, 5000)) continue;
    const t = signal.window!.from + D,
      x = indexPoints(signal.points),
      y = indexPoints(traffic.points);
    const pairs: { a: number; b: number }[] = [];
    for (let u = t - 14 * D; u >= t - 350 * D; u -= 7 * D) {
      const a = x.get(u)! / x.get(u - 7 * D)! - 1,
        b = y.get(u + 7 * D)! / y.get(u)! - 1;
      if (Number.isFinite(a + b) && y.get(u)! >= 500 && y.get(u + 7 * D)! >= 500) pairs.push({ a, b });
    }
    const train = pairs.slice(10),
      hold = pairs.slice(0, 10);
    if (train.length < 24) continue;
    const ax = mean(train.map((p) => p.a)),
      by = mean(train.map((p) => p.b));
    const beta = sum(train.map((p) => (p.a - ax) * (p.b - by))) / sum(train.map((p) => (p.a - ax) ** 2));
    const predict = (a: number) => by + beta * (a - ax);
    const errors = hold.map((p) => Math.abs(p.b - predict(p.a)));
    const width = Math.max(0.05, ...errors),
      estimate = predict(x.get(t)! / x.get(t - 7 * D)! - 1);
    if (
      !(
        beta > 0 &&
        estimate + width < -0.05 &&
        estimate - width > -1 &&
        mean(errors) < 0.8 * mean(hold.map((p) => Math.abs(p.b))) &&
        y.get(t)! >= 500
      )
    )
      continue;
    const range = scale([estimate - width, estimate + width], y.get(t)!);
    const lead = add(
      'leading.dau',
      'engagement',
      signal.label + ' suggests fewer daily players next week',
      'Historical seven-day model suggests ' +
        range.map((v) => compact(y.get(t)! + v)).join(' to ') +
        ' players. Range uses recent holdout errors.',
      'Monitor actual DAU and test discovery changes.',
      [signal, traffic],
      'info',
    );
    if (lead) lead.impactRange = { playersPerDay: range };
    break;
  }
  // Compare like-sized, mature first-play cohorts over the same seven days.
  const cohortEnd = day() - 2 * D;
  const cohortDays = Array.from({ length: 7 }, (_, j) => cohortEnd - j * D);
  const quality = sources
    .flatMap((l) => {
      const name = l.dims[source]!,
        r = line(d1, source, name),
        s = line('CustomEventSumValue', 'CustomEventName', 'FirstPlaySpendRobux:' + name);
      if (!r || !s) return [];
      const counts = indexPoints(l.points),
        rates = indexPoints(r.points),
        sales = indexPoints(s.points);
      if (
        !cohortDays.every(
          (t) => counts.get(t)! >= 500 && rates.get(t)! >= 0 && rates.get(t)! <= 1 && sales.get(t)! >= 500,
        )
      )
        return [];
      return [
        {
          name,
          r,
          s,
          n: mean(cohortDays.map((t) => counts.get(t)!)),
          ret: cohortDays.map((t) => rates.get(t)!),
          value: cohortDays.map((t) => sales.get(t)! / counts.get(t)!),
        },
      ];
    })
    .sort((a, b) => mean(b.ret) - mean(a.ret));
  const best = quality[0];
  if (best && paid && quality.length >= 2 && quality.length === sources.length) {
    const peers = quality.slice(1);
    const gaps = (k: 'ret' | 'value') => best[k].map((x, j) => x - Math.max(...peers.map((p) => p[k][j]!)));
    const retention = pairedInterval(gaps('ret'), 0.02),
      value = pairedInterval(gaps('value'), mean(best.value) * 0.1);
    const outcome = fact(best.r, cohortEnd),
      sales = fact(best.s, cohortEnd);
    if (outcome && sales && retention[0] > 0.03 && value[0] > 0.1 * mean(best.value)) {
      const baseline = mean(best.ret) - mean(gaps('ret'));
      const win = add(
        'acquisition.best',
        'acquisition',
        best.name + ' players return most often and spend the most',
        'Across seven days, ' +
          pct(mean(best.ret)) +
          ' of new ' +
          best.name +
          ' players returned the next day. They spent about R$ ' +
          compact(mean(best.value)) +
          ' each on day one, more than players from any other source. The audience mix may explain part of the gap.',
        'Test increasing traffic from this source by 10% and compare next-day returns.',
        [
          {
            ...outcome,
            observed: mean(best.ret),
            baseline,
            change: baseline ? mean(best.ret) / baseline - 1 : null,
            band: { low: mean(best.ret) - retention[1], high: mean(best.ret) - retention[0] },
            window: { from: cohortEnd - 6 * D, to: cohortEnd + D },
          },
          { ...sales, label: 'First-day spend', unit: 'robux' },
        ],
        'win',
        best.n,
      );
      if (win) {
        win.chain = [
          { kind: 'trigger', label: 'Seven mature daily cohorts from ' + best.name, strength: 1 },
          { kind: 'mechanism', label: 'R$ ' + mean(best.value).toFixed(2) + ' spent per arrival', strength: 0.55 },
        ];
        win.impactRange = { playersPerDay: scale(retention, best.n), robuxPerWeek: scale(value, 7 * best.n) };
        win.whatIf = {
          label: 'Bring in 10% more players from ' + best.name,
          assumption: 'Replace the same number of arrivals from the next-best sources, with stable rates and costs.',
          playersPerDay: scale(retention, 0.1 * best.n),
          robuxPerWeek: scale(value, 0.7 * best.n),
        };
        win.caveats.push('We compared equal numbers of arrivals. Players choose how they find the game.');
      }
    }
  }
  // A platform can improve on one outcome even when another platform regresses.
  const broadWins = new Set<string>();
  if (release && large) {
    const first = Math.ceil(release.createdAt / D) * D;
    for (const metric of [d1, session, rev]) {
      const platforms = lines(dau, ['Platform']);
      const eligible = platforms.flatMap((l) => {
        const v = l.dims.Platform!,
          a = read(metric, 'Platform', v);
        if (
          !a ||
          !enough(l, a.window!.to - D, 500) ||
          (metric === rev && !enough(line('PayingUsers', 'Platform', v), end, 50))
        )
          return [];
        return [{ a, v, l }];
      });
      const gained = eligible.filter(
        ({ a }) =>
          bad(a, true) &&
          a.window!.from >= first &&
          testWindow(a.points, first + D)?.significant &&
          !testWindow(a.points, first - D)?.significant,
      );
      if (!gained.length) continue;
      const broad = gained.length === platforms.length && platforms.length >= 2;
      const overall = read(metric);
      if (broad && (!overall || !bad(overall, true) || testWindow(overall.points, first - D)?.significant)) continue;
      for (const { a, v, l } of broad ? gained.slice(0, 1) : gained) {
        const outcome = broad ? overall! : a;
        const mechanism = [fps, crash, session]
          .filter((m) => m !== metric)
          .flatMap((m) => {
            const f = broad ? read(m) : read(m, 'Platform', v);
            return f && bad(f, m !== crash) && testWindow(f.points, first + D)?.significant ? [f] : [];
          });
        const win = add(
          'release.gain',
          'release',
          'v' +
            release.versionNumber +
            ' improved ' +
            outcome.label +
            ' ' +
            delta(outcome.change!) +
            ' on ' +
            (broad ? 'all platforms' : v),
          'Improvement appeared in the first two complete days after shipping.',
          'Validate the change before extending the rollout.',
          [outcome, ...mechanism],
          'win',
          broad ? traffic!.observed : fact(l, end)?.observed,
          metric === rev ? (outcome.observed - outcome.baseline) * 7 : null,
          release.versionNumber,
        );
        if (!win) continue;
        win.fingerprint += ':' + metric;
        if (broad) {
          const duplicate = results.find(
            (r) =>
              r !== win &&
              r.tone === 'win' &&
              r.evidence[0]?.metric === metric &&
              Object.keys(r.evidence[0]?.dims ?? {}).length === 0,
          );
          if (duplicate) results.splice(results.indexOf(duplicate), 1);
        }
        if (broad) {
          broadWins.add(win.id);
          win.caveats.push('Every measured platform improved. No unaffected control is available.');
        } else {
          const peer = eligible
            .filter(
              (p) =>
                p.v !== v &&
                p.a.change !== null &&
                Math.abs(p.a.change) < 0.05 &&
                !p.a.significant &&
                p.a.window!.to === a.window!.to,
            )
            .sort((a, b) => sum(values(b.l.points)) - sum(values(a.l.points)))[0];
          if (peer) {
            win.control = did(
              line(metric, 'Platform', v)!,
              line(metric, 'Platform', peer.v)!,
              v,
              peer.v,
              release.createdAt,
              a.window!.to,
              versions.map((v) => v.createdAt),
              mechanism.length > 0,
              metric === d1 ? 0.02 : a.baseline * 0.04,
            );
            if (win.control.interval && win.control.interval[0] > 0 && metric === rev)
              win.impactRange = { robuxPerWeek: scale(win.control.interval, 7) };
          }
        }
      }
    }
  }
  for (const { item: p, control } of prices)
    if (control) {
      const previous = control.verdict;
      const notes = audit(control, overlaps, 'price:' + p.productKey);
      p.note = [p.note.replace(previous.replace('_', ' '), control.verdict.replace('_', ' ')), ...notes].join(' ');
      if (control.timingOk === false) {
        p.verdict = 'inconclusive';
        p.suggestedPrice = null;
        p.note = p.note.replace(/ The model extrapolates.*?optimum\./, '');
      }
    }
  for (const { item: p, line: l, range, control } of prices) {
    if (
      !paid ||
      !l ||
      !range ||
      !['keep', 'revert'].includes(p.verdict) ||
      p.changedAt < day() - 28 * D ||
      prices.some((q) => q.item.productKey === p.productKey && q.item.changedAt > p.changedAt)
    )
      continue;
    const start = Math.ceil(p.changedAt / D) * D,
      baseline = p.revenueBefore!,
      observed = p.revenueAfter!;
    const a: Fact = {
      metric: item,
      unit: 'robux',
      label: p.name,
      dims: l.dims,
      points: l.points,
      granularity: 'day',
      baseline,
      observed,
      change: observed / baseline - 1,
      score: 5,
      significant: true,
      window: { from: start, to: start + 7 * D },
      band: { low: observed - range[1], high: observed - range[0] },
    };
    const price = add(
      'price.' + p.verdict,
      'monetization',
      (p.priceAfter > p.priceBefore ? 'Raising ' : 'Lowering ') +
        p.name +
        ' to R$ ' +
        p.priceAfter +
        (p.verdict === 'keep' ? ' paid off' : ' hurt sales'),
      'Estimated units sold were ' +
        delta(p.unitsAfter! / p.unitsBefore! - 1) +
        ', while revenue was ' +
        delta(a.change!) +
        '. ' +
        (control?.confounders?.length
          ? 'Other changes that week may explain some of the difference.'
          : 'The estimate assumes buyers paid the listed price.'),
      p.suggestedPrice
        ? 'Test R$ ' + p.suggestedPrice + ' with a small group and compare revenue per player.'
        : 'Compare the two prices with randomly assigned groups.',
      [a],
      p.verdict === 'keep' ? 'win' : 'problem',
    );
    if (price) {
      price.fingerprint += ':' + p.changedAt;
      price.control = control;
      price.impactRange = { robuxPerWeek: scale(range, 7) };
      price.chain = [
        { kind: 'trigger', label: p.name + ' R$ ' + p.priceBefore + ' → ' + p.priceAfter, strength: 1 },
        { kind: 'mechanism', label: 'Estimated units ' + delta(p.unitsAfter! / p.unitsBefore! - 1), strength: 0.6 },
      ];
      const duplicate = results.find(
        (i) => i.rule === 'product.change' && i.evidence[0]?.dims?.ProductKey === p.productKey,
      );
      if (duplicate) results.splice(results.indexOf(duplicate), 1);
    }
  }
  const hourCache = new Map<string, RbxPoint[]>();
  function hourly(m: string) {
    if (!hourCache.has(m))
      hourCache.set(
        m,
        report(g, m, 'hour').availability === 'ok' ? (raw(id, m, 'hour', day() - 43 * D, now)[0]?.points ?? []) : [],
      );
    return hourCache.get(m)!;
  }
  const badVersions = new Set(
    [...insights(id, false), ...results]
      .filter(
        (i) =>
          i.rule === 'release.platform' &&
          i.status !== 'dismissed' &&
          i.evidence.some((e) => e.metric === crash || e.metric === fps),
      )
      .map((i) => i.versionNumber!),
  );
  const releaseWatch = watch(versions, hourly, badVersions, now);
  const outlook = {
    pacing: [item, ccu].map((m) => pace(m, hourly(m), day())).filter((p) => p !== null),
    forecast: monthly(line(rev)?.points ?? [], day()),
    releaseWatch,
  };
  if (large && releaseWatch?.verdict === 'regressing') {
    const { versionNumber: v, resemblesBad: match, checks, shippedAt } = releaseWatch;
    const issues: Fact[] = checks
      .filter((c) => c.status === 'bad')
      .map((c) => {
        const points: RbxPoint[] = [];
        const previous = indexPoints(hourly(c.metric));
        const base = Math.ceil(versions[1]!.createdAt / H) * H;
        const diff: number[] = [];
        for (let j = 0; j < 12; j++) {
          const t = Math.ceil(shippedAt / H) * H + j * H,
            x = previous.get(t),
            y = previous.get(base + j * H);
          if (
            x === undefined ||
            y === undefined ||
            !previous.get(t - D) ||
            !previous.get(base + j * H - D) ||
            base + (j + 1) * H > shippedAt
          )
            break;
          points.push({ t, v: x, s: 'valid' });
          diff.push(x - y);
        }
        const interval = pairedInterval(diff);
        return {
          metric: c.metric,
          label: c.label,
          unit: c.unit,
          observed: c.now!,
          baseline: c.before!,
          change: c.change,
          granularity: 'hour',
          points,
          score: 5,
          significant: true,
          window: { from: shippedAt, to: now },
          band: { low: c.now! - interval[1], high: c.now! - interval[0] },
        };
      });
    const early = add(
      'release.watch',
      'release',
      'v' +
        v +
        (match && match.similarity >= 0.9
          ? ' is tracking like v' + match.versionNumber
          : ' shows early regression signals'),
      issues.map((a) => a.label + ' ' + delta(a.change!)).join(', ') +
        ' vs the previous launch and worse than the prior day.',
      'Check crash traces and rollout exposure.',
      issues,
      'problem',
      traffic!.observed,
      null,
      v,
    );
    if (early) {
      early.severity = 'high';
      early.priority = 110;
      early.caveats.push(
        'Only complete hours count. We used the number playing at once to estimate how many tried the update.',
      );
    }
  }
  const pretty = (r: Range) => r.map((x) => Math.round(x).toLocaleString('en-US')).join(' to ');

  const dimensions = ['Platform', 'Country', 'AgeGroupV2', source, 'AcquisitionSource', 'IsNewUser', 'ProductKey'];
  function explain(metric: string, t: number) {
    const overall = read(metric, undefined, undefined, t);
    if (!overall || overall.observed === overall.baseline) return [];
    const additive = [dau, rev, item].includes(metric);
    // Competing partitions overlap. Return only the best reconciled partition.
    const partitions = dimensions.map((dim) => {
      const slices = dim === source && metric === dau ? sources : lines(metric, [dim]);
      const rows = slices.flatMap((l) => {
        const a = fact(l, t),
          value = l.dims[dim]!;
        const exposure = dim === source ? sources.find((x) => x.dims[source] === value) : line(dau, dim, value);
        const w = exposure && fact(exposure, t);
        if (!a || (!additive && (!w || Math.min(w.baseline, w.observed) < 500))) return [];
        return [
          {
            value,
            before: a.baseline,
            after: a.observed,
            w0: additive ? 1 : w!.baseline,
            w1: additive ? 1 : w!.observed,
          },
        ];
      });
      if (rows.length < 2 || rows.length !== slices.length) return [];
      if (!additive) {
        const before = sum(rows.map((r) => r.w0)),
          after = sum(rows.map((r) => r.w1));
        for (const r of rows) {
          r.w0 /= before;
          r.w1 /= after;
        }
      }
      const diff = overall.observed - overall.baseline;
      if (Math.abs(sum(rows.map((r) => r.after * r.w1 - r.before * r.w0)) - diff) > 0.25 * Math.abs(diff)) return [];
      return contributions(rows, diff)
        .slice(0, 4)
        .map((p) => ({ ...p, dim }));
    });
    return partitions.sort((a, b) => (b[0]?.share ?? 0) - (a[0]?.share ?? 0))[0] ?? [];
  }
  const candidates = [
    ...new Set(all<{ m: string }>("SELECT DISTINCT m FROM rb_points WHERE game=? AND g='day'", id).map((r) => r.m)),
  ];
  const memo = new Map<string, ReturnType<typeof fact>>();
  function movement(l: RbxSeries, t: number) {
    const key = l.metric + JSON.stringify(l.dims) + t;
    if (!memo.has(key)) memo.set(key, fact(l, t));
    return memo.get(key);
  }
  function onset(l: RbxSeries, t: number) {
    let u = t;
    while (u > t - 7 * D && movement(l, u - D)?.significant) u -= D;
    return u;
  }
  for (const i of results) {
    const main = i.evidence[0]!,
      t = main.window!.to - D,
      platform = main.dims?.Platform,
      v = main.dims?.[source];
    const chain: NonNullable<RbxInsight['chain']> = i.chain ?? [];
    const impact: NonNullable<RbxInsight['impactRange']> = i.impactRange ?? {};
    const keys = Object.keys(main.dims ?? {});
    const original = keys.length === 1 ? line(main.metric, keys[0], main.dims![keys[0]!]) : line(main.metric);
    const pivot = original ? onset(original, t) : t;
    if (main.granularity === 'day') {
      i.coMoving = candidates
        .flatMap((m) => {
          if (m === main.metric || !defs.has(m)) return [];
          const other = (keys.length === 1 && line(m, keys[0], main.dims![keys[0]!])) || line(m);
          if (!other) return [];
          for (let lagDays = 0; lagDays <= 3; lagDays++) {
            const a = movement(other, pivot - lagDays * D);
            if (!a?.significant || movement(other, pivot - lagDays * D - D)?.significant || a.score < 4) continue;
            return [{ metric: m, label: a.label, change: a.change, lagDays, strength: Math.min(0.95, a.score / 10) }];
          }
          return [];
        })
        .sort((a, b) => b.strength - a.strength)
        .slice(0, 6);
      if (
        [dau, rev, d1, play, cvr, item].includes(main.metric) &&
        (!Object.keys(main.dims ?? {}).length || platform || i.rule === 'product.change')
      ) {
        const parts = explain(main.metric, t).filter(
          (p) => !keys.length || (main.dims?.[p.dim] === p.value && (p.rate + p.mix) * Math.sign(main.change ?? 0) > 0),
        );
        i.explainedBy = parts.map(({ dim, value, share, change }) => ({ dim, value, share, change }));
        const p = parts[0];
        if (p)
          i.caveats.push(
            (p.dim === 'ProductKey' ? productNames.get(p.value) : p.dim === 'Country' ? country(p.value) : p.value) +
              ' accounts for ' +
              pct(p.share) +
              ' of the change in the same direction.' +
              (Math.abs(p.mix) > Math.abs(p.rate) ? ' The mix of players changed more than their behavior.' : ''),
          );
      }
    }
    if (i.versionNumber) chain.push({ kind: 'trigger', label: 'v' + i.versionNumber + ' shipped', strength: 1 });
    if (i.rule === 'release.platform' && platform && release) {
      const a = line(main.metric, 'Platform', platform);
      const control = lines(dau, ['Platform'])
        .filter((l) => l.dims.Platform !== platform && enough(l, t, 500))
        .sort((a, b) => sum(values(b.points)) - sum(values(a.points)))
        .find((l) => {
          const peer = read(main.metric, 'Platform', l.dims.Platform, t);
          return peer && peer.change !== null && Math.abs(peer.change) < 0.05 && !peer.significant;
        });
      const peer = control?.dims.Platform,
        b = peer && line(main.metric, 'Platform', peer);
      const mechanism = i.evidence.filter(
        (e) => [crash, fps, 'ClientMemoryUsageP90'].includes(e.metric) && e.dims?.Platform && e.metric !== main.metric,
      );
      for (const e of mechanism.slice(0, 2))
        chain.push({
          kind: 'mechanism',
          metric: e.metric,
          label: platform + ' ' + e.label + ' ' + delta(e.change!),
          change: e.change,
          strength: 0.85,
        });
      const events = versions.map((v) => v.createdAt);
      const start = Math.ceil(release.createdAt / D) * D;
      if (a && b && peer && control) {
        const aligned = mechanism.some(
          (e) =>
            testWindow(e.points, start + D)?.significant &&
            !testWindow(e.points, start - D)?.significant &&
            i.evidence.some((other) => other.metric === e.metric && other.dims?.PlaceVersion) &&
            e.metric !== main.metric,
        );
        const sampleOk = [control, line(dau, 'Platform', platform)!].every((l) => {
          const counts = indexPoints(l.points);
          for (let u = start; u <= t; u += D)
            if (!(counts.get(u)! >= 500 && counts.get(u - 7 * D)! >= 500)) return false;
          return true;
        });
        if (sampleOk)
          i.control = did(
            a,
            b,
            platform,
            peer,
            release.createdAt,
            t + D,
            events,
            aligned,
            main.metric === d1 ? 0.02 : Math.abs(main.baseline!) * 0.04,
          );
      }
      if (i.control?.timingOk !== false && i.control?.interval && i.control.interval[1] < 0 && main.metric === d1) {
        const exposure = lines(dau, ['Platform', 'IsNewUser']).find(
          (l) => l.dims.Platform === platform && l.dims.IsNewUser === 'true',
        );
        const n = exposure && fact(exposure, t);
        if (n && enough(exposure, t, 500)) {
          impact.playersPerDay = scale(i.control.interval, n.observed);
          i.caveats.push('We used new players on this device to estimate how many would return.');
        }
      }
      // Price the observed ARPU deficit independently, without adding the retention estimate.
      const sales = line(rev, 'Platform', platform),
        users = line(dau, 'Platform', platform);
      const reference = peer && line(rev, 'Platform', peer);
      if (
        sales &&
        users &&
        reference &&
        control &&
        paid &&
        enough(line('PayingUsers', 'Platform', platform), end, 50)
      ) {
        const ar = ratio(sales, users),
          ref = ratio(reference, control),
          n = fact(users, end),
          r = fact(ar, end);
        if (n && bad(r) && r.baseline > 0 && i.control?.verdict !== 'inconclusive' && i.control) {
          const test = did(
            ar,
            ref,
            platform,
            peer!,
            release.createdAt,
            Math.min(end + D, ...events.filter((e) => e > release.createdAt).map((e) => Math.floor(e / D) * D)),
            events,
            false,
            r.baseline * 0.04,
          );
          if (test.timingOk !== false && test.interval && test.interval[1] < 0) {
            impact.robuxPerWeek = scale(test.interval, 7 * n.observed);
            i.evidence.push({
              ...r,
              metric: arpu,
              unit: 'robux',
              label: platform + ' revenue per player',
              points: r.points.slice(-42),
            });
            i.caveats.push(
              'The weekly estimate assumes the same number of daily players. Spending may have fallen for other reasons.',
            );
          }
        }
      }
      if (impact.playersPerDay || impact.robuxPerWeek)
        i.whatIf = {
          label: 'Restore pre-release performance',
          assumption: 'Assumes the measured gaps close and traffic holds steady.',
          playersPerDay: impact.playersPerDay && scale(impact.playersPerDay, -1),
          robuxPerWeek: impact.robuxPerWeek && scale(impact.robuxPerWeek, -1),
        };
    }
    if (i.rule === 'acquisition.quality' && v) {
      i.control = campaignTest(d1, v, t);
      const best = lines(d1, [source])
        .map((l) => fact(l, t))
        .filter(
          (a): a is Fact =>
            !!a &&
            enough(
              sources.find((l) => l.dims[source] === a.dims![source]),
              t,
              500,
            ),
        )
        .sort((a, b) => b.observed - a.observed)[0];
      const n = i.affectedPlayers;
      if (best && n && best.observed > main.observed!) {
        const gap = best.observed - main.observed!,
          width = 1.645 * Math.sqrt(0.5 / 500);
        if (gap > width) {
          impact.playersPerDay = scale([gap - width, gap + width], -n);
          i.whatIf = {
            label: 'Shift ad spend toward ' + best.dims![source] + ' quality',
            assumption:
              'Assumes equal acquisition cost and volume, and that replacement traffic retains like this source. Organic reach may not scale.',
            playersPerDay: scale(impact.playersPerDay, -1),
          };
        }
      }
    }
    if (i.rule === 'payer.concentration' && pay && spend) {
      i.whatIf = {
        label: 'If spending per payer returns to normal',
        assumption: 'Payer volume stays at its recent level. Individual concentration is unobserved.',
        robuxPerWeek: scale([spend.band.low - spend.observed, spend.band.high - spend.observed], 7 * pay.observed),
      };
    }
    if (i.rule === 'session.exits') {
      const mechanism = i.evidence
        .slice(1)
        .find(
          (e) => e.band && e.observed! > e.band.high && e.change! >= 0.15 && testWindow(e.points, end)?.significant,
        );
      if (mechanism)
        i.summary +=
          ' ' +
          mechanism.label +
          ' also rose ' +
          pct(mechanism.change!) +
          '. First-session exits may reflect client instability.';
    }
    if (i.rule === 'funnel.loss') {
      const starts = indexPoints(
        funnel.find((l) => l.dims.FunnelName === main.dims?.FunnelName && l.dims.FunnelStep === main.dims?.FunnelStep)!
          .points,
      );
      const n = starts.get(main.window!.from)!;
      const best = Math.min(...main.points.filter(valid).map((p) => p.v / starts.get(p.t)!));
      const gain = main.observed! - best * n,
        width = 1.645 * n * Math.sqrt(0.5 / 500);
      if (gain > width) {
        impact.playersPerDay = scale([gain - width, gain + width], -1 / 7);
        i.whatIf = {
          label: 'Restore the best recent completion rate of ' + pct(1 - best),
          assumption: 'Same weekly entrants and step definitions. Best week may reflect selection noise.',
          playersPerDay: scale(impact.playersPerDay, -1),
        };
      }
    }
    if (main.metric === cvr && main.dims?.Country && main.dims.Country !== 'US' && spend && paid) {
      const us = read(cvr, 'Country', 'US'),
        n = i.affectedPlayers;
      const usCount = read(dau, 'Country', 'US');
      if (
        us &&
        usCount &&
        n &&
        enough(line(dau, 'Country', 'US'), end, 1000) &&
        enough(line('PayingUsers', 'Country', 'US'), end, 50)
      ) {
        const gap = us.observed / 2 - main.observed!;
        const width =
          1.645 *
          Math.sqrt(
            (us.observed * (1 - us.observed)) / (4 * usCount.observed) + (main.observed! * (1 - main.observed!)) / n,
          );
        if (gap > width) {
          const gain = scale([gap - width, gap + width], n);
          i.whatIf = {
            label: 'Reach half the US conversion rate',
            assumption: 'Same traffic, with new payers spending the current game average.',
            playersPerDay: gain,
            robuxPerWeek: scale(gain, 7 * spend.observed),
          };
        }
      }
    }
    if (main.band) {
      const diff: Range = [main.observed! - main.band.high, main.observed! - main.band.low];
      if (main.metric === cvr && paid && spend && traffic) {
        const players = i.affectedPlayers ?? traffic.observed;
        impact.playersPerDay = scale(diff, players);
        impact.robuxPerWeek = scale(diff, 7 * players * spend.observed);
        i.caveats.push('This assumes daily player counts and spending per buyer stay the same.');
      }
      if (i.rule === 'session.exits') {
        const total = combine(lines(main.metric, ['SessionTimeBucket']));
        const n = total && fact(total, t);
        if (n) impact.playersPerDay = scale(diff, -n.observed);
      }
      if (i.robuxImpact !== null && !impact.robuxPerWeek) impact.robuxPerWeek = scale(diff, 7);
      if ([dau, 'PayingUsers'].includes(main.metric) && !impact.playersPerDay) impact.playersPerDay = diff;
      if (i.rule === 'engagement.value' && traffic) {
        const yieldFact = i.evidence[1]!;
        impact.robuxPerWeek = scale(
          [yieldFact.observed! - yieldFact.band!.high, yieldFact.observed! - yieldFact.band!.low],
          7 * traffic.observed,
        );
      }
    }
    if (i.rule === 'product.change' && i.tone === 'win') {
      const key = main.dims!.ProductKey!;
      const buyers = read('CustomEventCountUser', 'CustomEventName', 'ProductBuyer:' + key);
      const fresh = read('CustomEventCountUser', 'CustomEventName', 'NewProductBuyer:' + key);
      if (buyers && Math.min(buyers.baseline, buyers.observed) >= 50) {
        const oldSpend = main.baseline! / buyers.baseline,
          newSpend = main.observed! / buyers.observed;
        const volume = ((buyers.observed - buyers.baseline) * (oldSpend + newSpend)) / 2;
        const spend = ((newSpend - oldSpend) * (buyers.observed + buyers.baseline)) / 2;
        const newBuyers =
          fresh &&
          fresh.observed <= buyers.observed &&
          fresh.baseline <= buyers.baseline &&
          Math.min(fresh.baseline, fresh.observed) >= 20
            ? fresh
            : null;
        i.rule = 'product.breakout';
        i.fingerprint = i.fingerprint.replace('product.change', 'product.breakout');
        i.title = main.label + ' is a breakout hit';
        i.summary =
          'Sales ' +
          (Math.abs(main.change! - 1) < 0.005 ? 'doubled' : 'rose ' + pct(main.change!)) +
          ' compared with the same weekdays. Changes in buyer count account for about ' +
          (volume < 0 ? '−' : '') +
          'R$ ' +
          compact(volume) +
          ' a day and spending per buyer for ' +
          (spend < 0 ? '−' : '') +
          'R$ ' +
          compact(spend) +
          ' a day.';
        const detail = newBuyers
          ? 'First-time buyers moved from ' +
            Math.round(newBuyers.baseline) +
            ' to ' +
            Math.round(newBuyers.observed) +
            ' per day.'
          : 'First-time buyer counts are unavailable.';
        i.summary += ' ' + detail;
        i.evidence.push({ ...buyers, label: 'Product buyers', unit: 'users' });
        if (newBuyers) i.evidence.push({ ...newBuyers, label: 'First-time buyers', unit: 'users' });
        if (buyers.significant)
          impact.playersPerDay = [buyers.observed - buyers.band.high, buyers.observed - buyers.band.low];
        chain.push(
          { kind: 'trigger', label: main.label + ' sales accelerated', strength: 0.9 },
          {
            kind: 'mechanism',
            label: 'Buyers ' + delta(buyers.change!),
            detail,
            strength: 0.8,
          },
        );
      }
    }
    if (i.tone === 'win') {
      if (main.metric === d1 && !impact.playersPerDay) {
        const cohort = platform
          ? lines(dau, ['Platform', 'IsNewUser']).find(
              (l) => l.dims.Platform === platform && l.dims.IsNewUser === 'true',
            )
          : line(dau, 'IsNewUser', 'true');
        const n = cohort && fact(cohort, t);
        if (n && enough(cohort, t, 500) && main.band && i.control?.timingOk !== false) {
          const interval: Range = (platform ? i.control?.interval : null) ?? [
            main.observed! - main.band.high,
            main.observed! - main.band.low,
          ];
          if (interval[0] > 0) impact.playersPerDay = scale(interval, n.observed);
        }
      }
      // For aggregate wins compare the strongest contributing segment with a stable sibling.
      // The event date is inferred, so these checks never establish causation.
      if (!i.control && !i.versionNumber && keys.length === 0 && i.explainedBy?.length) {
        const { dim, value } = i.explainedBy[0]!;
        const treated = line(main.metric, dim, value);
        const supported = (v: string) =>
          enough(line(dau, dim, v), t, 500) &&
          (![rev, cvr].includes(main.metric) || enough(line('PayingUsers', dim, v), t, 50));
        const peer = lines(main.metric, [dim]).find((l) => {
          const f = movement(l, t);
          return (
            l !== treated &&
            f &&
            f.change !== null &&
            Math.abs(f.change) < 0.05 &&
            !f.significant &&
            supported(l.dims[dim]!)
          );
        });
        if (treated && peer && supported(value) && bad(movement(treated, t) ?? null, true)) {
          const at = onset(treated, t) - D;
          i.control = did(
            treated,
            peer,
            value,
            peer.dims[dim]!,
            at,
            t + D,
            [],
            false,
            Math.abs(movement(treated, t)!.baseline) * 0.04,
          );
          i.caveats.push(
            'This test compares the leading segment with a stable peer at the inferred onset. The overall gain is descriptive.',
          );
        }
      }
      if (main.metric === item && main.dims?.ProductKey && !i.control && !i.rule.startsWith('price.')) {
        const treated = products.find((p) => p.dims.ProductKey === main.dims!.ProductKey);
        const peer = products.find((p) => {
          const f = fact(p, t);
          return (
            p !== treated &&
            !overlaps.some((e) => e.key === 'price:' + p.dims.ProductKey && e.at >= pivot - 8 * D && e.at <= t) &&
            f &&
            f.baseline >= 1000 &&
            f.change !== null &&
            Math.abs(f.change) < 0.05 &&
            !f.significant
          );
        });
        if (treated && peer) {
          const at = onset(treated, t) - D;
          i.control = did(
            treated,
            peer,
            main.label,
            productNames.get(peer.dims.ProductKey!)!,
            at,
            t + D,
            [],
            false,
            main.baseline! * 0.05,
          );
          i.caveats.push('We estimated when sales changed. The products may have different placements or audiences.');
        }
      }
      if (main.metric === ccu && main.band) {
        impact.playersPerDay = [main.observed! - main.band.high, main.observed! - main.band.low];
        i.caveats.push('Player range measures the extra daily peak concurrent count, not unique arrivals.');
      }
      if (
        !impact.playersPerDay &&
        [session, play].includes(main.metric) &&
        traffic?.significant &&
        traffic.change! > 0 &&
        !platform
      ) {
        impact.playersPerDay = [traffic.observed - traffic.band.high, traffic.observed - traffic.band.low];
        i.caveats.push('DAU increased alongside engagement. Additional players may have other causes.');
      }
      if (!chain.some((s) => s.kind === 'trigger'))
        chain.push({
          kind: 'trigger',
          label: 'Change first detected ' + new Date(pivot - D).toISOString().slice(0, 10),
          strength: 0.7,
        });
      if (!chain.some((s) => s.kind === 'mechanism')) {
        const aligned = i.coMoving?.filter(
          (m) => m.change != null && m.change * (defs.get(m.metric)?.polarity === 'down' ? -1 : 1) > 0,
        );
        const driver =
          aligned?.find(
            (m) =>
              [play, session, d1, dau, ccu].includes(main.metric) &&
              ['Visits', session, play, dau, d1, fps, crash, 'TotalPlayTimeHours'].includes(m.metric),
          ) ?? aligned?.[0];
        const segment = i.explainedBy?.[0];
        const evidence = i.evidence
          .slice(1)
          .find((e) => e.change && e.band && (e.observed! > e.band.high || e.observed! < e.band.low));
        const mover = evidence ?? driver;
        chain.push({
          kind: 'mechanism',
          label: mover
            ? mover.label + ' ' + delta(mover.change!)
            : segment
              ? (segment.dim === 'ProductKey'
                  ? productNames.get(segment.value)
                  : segment.dim === 'Country'
                    ? country(segment.value)
                    : segment.value) +
                ' contributed ' +
                pct(segment.share)
              : 'Driver unresolved across reported metrics',
          metric: mover?.metric,
          strength: mover || segment?.share ? 0.5 : 0,
        });
      }
      if ((main.metric === session || main.metric === play) && main.band && !impact.robuxPerWeek) {
        const sales = read(rev, platform ? 'Platform' : undefined, platform);
        if (paid && bad(sales, true)) {
          impact.robuxPerWeek = scale([sales.observed - sales.band.high, sales.observed - sales.band.low], 7);
          i.caveats.push('Revenue rose alongside engagement. The financial range describes that parallel change.');
        }
      }
      if (!impact.robuxPerWeek && impact.playersPerDay && yieldPerUser && paid && [d1, dau].includes(main.metric)) {
        impact.robuxPerWeek = scale(impact.playersPerDay, 7 * yieldPerUser.observed);
        i.caveats.push('Scenario assumes incremental players spend the current daily average.');
      }
    }
    if (i.tone === 'problem' && main.granularity === 'day' && main.band && main.change) {
      const prior = testWindow(main.points, t - 2 * D);
      if (
        prior?.significant &&
        prior.change &&
        prior.change * main.change > 0 &&
        Math.abs(main.change) < Math.abs(prior.change) * 0.7 &&
        Math.abs(prior.change - main.change) > 0.1
      ) {
        i.trend = 'improving';
        const easing =
          main.label +
          ' eased from ' +
          (main.unit === 'ratio' ? (prior.observed * 100).toFixed(2) + '%' : prior.observed.toPrecision(3)) +
          ' to ' +
          (main.unit === 'ratio' ? (main.observed! * 100).toFixed(2) + '%' : main.observed!.toPrecision(3)) +
          ' over two days';
        if (i.rule === 'storage.errors') i.title = 'Save failures are easing but remain elevated';
        i.summary += ' ' + easing + '.';
        chain.push(
          { kind: 'trigger', label: 'Earlier ' + main.label + ' ' + delta(prior.change), strength: 0.9 },
          {
            kind: 'mechanism',
            label: easing,
            metric: main.metric,
            strength: 0.85,
            detail: 'Both periods still differ from their weekday baseline. The cause of recovery is unconfirmed.',
          },
        );
      }
    }
    if (i.control)
      i.caveats.push(
        ...audit(
          i.control,
          overlaps,
          i.versionNumber
            ? 'release:' + i.versionNumber
            : i.rule.startsWith('price.')
              ? 'price:' + main.dims?.ProductKey
              : i.rule.startsWith('acquisition.') || i.rule === 'campaign.retention'
                ? 'ads'
                : 'inferred',
        ),
      );
    if (broadWins.has(i.id) && release) {
      for (const event of overlaps.filter(
        (e) =>
          e.at >= release.createdAt - 7 * D && e.at < main.window!.to && e.key !== 'release:' + release.versionNumber,
      ))
        i.caveats.push('Overlapping event — ' + event.label + '.');
    }
    const verdict = i.control?.verdict ?? (broadWins.has(i.id) ? 'plausible' : 'inconclusive');
    if (!chain.length)
      chain.push({
        kind: 'trigger',
        label:
          v && campaign && /sponsored/i.test(v)
            ? (campaignEvents.find((e) => Math.floor(e.at / D) * D === campaign)?.label ??
              'Sponsored spend began ' + new Date(campaign).toISOString().slice(0, 10))
            : i.rule === 'leading.dau'
              ? main.label + ' ' + delta(main.change!)
              : i.title,
        strength: 0.9,
      });
    if (i.rule === 'leading.dau') chain.push({ kind: 'effect', label: i.summary, metric: dau, strength: 0.5 });
    if (!chain.some((s) => s.kind === 'mechanism') && i.rule !== 'leading.dau') {
      const mover = i.coMoving?.[0],
        second = i.evidence
          .slice(1)
          .find(
            (e) =>
              e.metric !== main.metric &&
              Math.abs(e.change ?? 0) >= 0.15 &&
              ('significant' in e
                ? e.significant
                : !!e.band && (e.observed! < e.band.low || e.observed! > e.band.high)),
          );
      const candidate = second ?? (mover && mover.lagDays > 0 ? mover : null);
      if (candidate)
        chain.push({
          kind: 'mechanism',
          label: candidate.label + ' ' + delta(candidate.change!),
          metric: candidate.metric,
          change: candidate.change,
          strength: 0.45,
        });
    }
    if (i.control?.verdict === 'likely_causal' && i.tone !== 'win') i.priority += 20;

    const band =
      (i.control?.treatedLabel === i.explainedBy?.[0]?.value && !keys.length ? null : i.control?.interval) ??
      (main.band ? [main.observed! - main.band.high, main.observed! - main.band.low] : null);
    if (i.rule !== 'leading.dau')
      chain.push({
        kind: 'effect',
        metric: main.metric,
        label: (platform ? platform + ' ' : '') + main.label + ' ' + delta(main.change ?? 0),
        change: main.change,
        detail:
          verdict.replace('_', ' ') +
          (band ? ' Change of ' + band.map((n) => n.toPrecision(3)).join(' to ') + ' ' + main.unit : ''),
        strength: verdict === 'likely_causal' ? 0.9 : verdict === 'plausible' ? 0.65 : 0.35,
      });
    if (impact.playersPerDay)
      chain.push({
        kind: 'segment',
        label:
          pretty(impact.playersPerDay) +
          ' ' +
          (platform ?? v ?? '') +
          (main.metric === d1
            ? ' returning players/day'
            : main.metric === 'PayingUsers'
              ? ' payers/day'
              : ' players/day'),
        strength: 0.65,
      });
    else if (i.segments[0]) chain.push({ kind: 'segment', label: i.segments[0].value, strength: 0.8 });
    if (impact.robuxPerWeek) {
      const range = impact.robuxPerWeek;
      i.robuxImpact = Math.round(mean(range));
      if (i.rule === 'release.platform' && i.evidence.some((e) => e.metric === arpu)) {
        const revenue = i.evidence.find((e) => e.metric === arpu)!;
        chain.push({
          kind: 'effect',
          label: platform + ' revenue per player ' + delta(revenue.change!),
          change: revenue.change,
          metric: arpu,
          strength: 0.55,
        });
      }
      chain.push({
        kind: 'money',
        label: 'R$ ' + pretty(range) + '/week',
        detail: 'Midpoint R$ ' + i.robuxImpact + '/week',
        strength: 0.65,
      });
    }
    if (i.tone === 'win' && !impact.robuxPerWeek)
      chain.push({ kind: 'money', label: 'No reliable Robux estimate', strength: 0 });
    if (i.tone === 'win')
      i.priority = 8 + Math.round(10 * i.confidence) + (i.control?.verdict === 'likely_causal' ? 20 : 0);
    if (i.tone === 'win' || i.tone === 'problem')
      i.priority += Math.round(
        Math.min(30, 5 * Math.log10(1 + Math.abs(i.robuxImpact ?? 0))) +
          Math.min(18, 5 * Math.log10(1 + Math.abs(impact.playersPerDay ? mean(impact.playersPerDay) : 0))),
      );
    i.chain = chain;
    i.impactRange = Object.keys(impact).length ? impact : null;
    i.caveats.push(
      'Causal confidence: ' +
        verdict.replace('_', ' ') +
        '. ' +
        (i.control
          ? 'We compared matching weekdays and assumed the two groups would otherwise have followed similar trends.'
          : 'The usual range comes from earlier weeks.'),
    );
    polish(i, productNames);
  }
  const findings = large ? adSignals(g, false, results) : [];
  results.push(...findings);
  const health: HealthScore = { ...emptyHealth, components: [] };
  for (const [key, a, invert] of [
    ['growth', traffic, false],
    ['retention', read(d1), false],
    ['monetization', paid ? yieldPerUser : null, false],
    ['stability', read(crash), true],
    ['acquisition', discovery, false],
  ] as const) {
    const value = large && a?.change != null ? Math.max(-1, Math.min(1, a.change * 3 * (invert ? -1 : 1))) : null;
    health.components.push({
      key,
      label: key[0]!.toUpperCase() + key.slice(1),
      value,
      weight: 0.2,
      note:
        value === null
          ? 'Not enough comparable data'
          : a!.label + ' ' + delta(a!.change!) + ' against matching weekdays',
    });
  }
  const efficiency = findings.filter((i) => i.rule === 'ads.roas' && i.tone !== 'info');
  if (efficiency.length) {
    const acquisition = health.components.find((c) => c.key === 'acquisition')!;
    const score = mean(efficiency.map((i) => (i.tone === 'win' ? 1 : -1)));
    acquisition.value = acquisition.value === null ? score : (acquisition.value + score) / 2;
    acquisition.note += '. Includes estimated first-day ad returns';
  }
  const parts = health.components.flatMap((c) => (c.value === null ? [] : [c.value]));
  if (parts.length >= 3) {
    health.score = Math.round(50 + 50 * mean(parts));
    const last = state(id, 'health', emptyHealth).score;
    health.trend =
      last === null
        ? 'unknown'
        : health.score > last + 2
          ? 'improving'
          : health.score < last - 2
            ? 'worsening'
            : 'stable';
    health.headline = headline(results);
  }
  return { results, health, large, outlook, experiments: prices.map((p) => p.item) };
}
export function analyze(g: RbxGame) {
  const evaluated = evaluate(g);
  const { health, large, outlook, experiments } = evaluated;
  // Small games: the statistical rules above need big samples, so add the early-signal rules (labelled as such).
  const early = large ? [] : earlySignals(g, outlook);
  const results = [
    ...evaluated.results,
    ...early.filter((e) => !evaluated.results.some((r) => r.fingerprint === e.fingerprint)),
  ];
  if (health.score === null && early.length) {
    const problem = early.filter((i) => i.tone === 'problem').sort((a, b) => b.priority - a.priority)[0];
    const win = early.filter((i) => i.tone === 'win').sort((a, b) => b.priority - a.priority)[0];
    // Two short sentences read better than one stitched clause (titles can already contain 'but').
    health.headline = win && problem ? `${win.title}. ${problem.title}.` : (problem ?? win ?? early[0]!).title + '.';
  }
  const old = new Map(insights(g.id, false).map((i) => [i.fingerprint, i]));
  const fresh: RbxInsight[] = [];
  tx(() => {
    put(g.id, 'health', health);
    put(g.id, 'outlook', outlook);
    put(g.id, 'experiments', experiments);
    for (const i of results) {
      const prior = old.get(i.fingerprint);
      if (prior) {
        old.delete(i.fingerprint);
        i.id = prior.id;
        i.firstSeenAt = prior.firstSeenAt;
        i.taskId = prior.taskId;
        i.status = prior.status;
        i.snoozedUntil = prior.snoozedUntil;
        const difference = Math.abs(i.evidence[0]?.change ?? 0) - Math.abs(prior.evidence[0]?.change ?? 0);
        if (i.trend !== 'improving') {
          i.trend =
            i.tone === 'win'
              ? difference > 0.05
                ? 'improving'
                : difference < -0.05
                  ? 'worsening'
                  : 'stable'
              : difference > 0.05
                ? 'worsening'
                : difference < -0.05 && i.tone !== 'problem'
                  ? 'improving'
                  : 'stable';
        }
        if (i.trend === 'worsening' && i.tone !== 'win') i.priority += 6;
        if (prior.status === 'resolved' && state(g.id, 'clear:' + i.id, false)) i.status = 'open';
      }
      if (
        i.status === 'open' &&
        (!prior ||
          (prior.severity !== 'critical' && i.severity === 'critical') ||
          (prior.severity === 'medium' && i.severity === 'high'))
      )
        fresh.push(i);
      put(g.id, 'clear:' + i.id, false);
      persist(i);
    }
    if (large && g.sync.status === 'idle')
      for (const i of old.values()) {
        const incomplete =
          !(i.rule === 'release.watch' && i.versionNumber !== outlook.releaseWatch?.versionNumber) &&
          i.evidence.some((a) => {
            if (a.metric === 'FunnelUserTotalCount') return state<string>(g.id, 'FunnelName', '') !== 'ok';
            const dims =
              a.metric === 'DataStoreRequestsByStatus'
                ? ['DataStoreStatus']
                : a.metric === 'TotalSessionsEndedInBucket'
                  ? ['SessionTimeBucket']
                  : Object.keys(a.dims ?? {});
            const status = report(g, a.metric, a.granularity, dims);
            if (status.availability !== 'ok' || status.through === null) return true;
            const t = status.through;
            if (
              t <
              day() -
                (a.metric === d1
                  ? 5
                  : a.metric === 'ForwardD7Retention'
                    ? 10
                    : a.metric === 'ForwardD30Retention'
                      ? 33
                      : 1) *
                  D
            )
              return true;
            return !raw(g.id, a.metric, a.granularity, t - D, t + D, dims).some(
              (l) =>
                Object.entries(a.dims ?? {}).every(([k, v]) => l.dims[k] === v) &&
                (a.granularity === 'hour' ? l.points.some(valid) : enough(l, t, 0)),
            );
          });
        if (i.status === 'dismissed' || incomplete) continue;
        put(g.id, 'clear:' + i.id, true);
        persist({ ...i, status: 'resolved' });
      }
    // Ad findings use derived dimensions that have no independent report status.
    if (g.sync.status === 'idle' && !snapshot(g).error)
      for (const i of old.values())
        if (i.rule.startsWith('ads.') && i.status === 'open') persist({ ...i, status: 'resolved' });
    // Early signals resolve as soon as their pattern is gone (records age out after a week).
    if (!large && g.sync.status === 'idle')
      for (const i of old.values()) {
        if (!i.rule.startsWith('early.') || i.status === 'dismissed' || i.status === 'resolved') continue;
        persist({ ...i, status: 'resolved' });
      }
    alerts(g, fresh);
  });
}
