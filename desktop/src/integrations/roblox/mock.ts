// Demo backend: a deterministic synthetic Roblox game ("Pickaxe Tycoon") for the dev harness, the
// connect showcase, and "Preview with sample data". It implements the same RobloxBackend contract as
// the server, with realistic weekly seasonality, reporting delays, and a few planted stories:
//   - v142 (9 days ago) hurt mobile: D1 retention, crash rate and FPS P10 worse on Mobile only
//   - Sponsored ads (since 20 days ago) bring lots of new players with poor D1 retention
//   - "Golden Pickaxe" (12 days ago) is a breakout product: ARPPU up, conversion flat
//   - Data store write failures spiked 2 days ago
//   - Onboarding funnel leaks at "First sell"
import type { AdsResult,
  BehaviorResult, CohortGrid, CreateGameReq, Forecast, Pacing, PriceExperiment, ReleaseWatch, Evidence, HealthScore, InsightPatch, Kpi, MetricDef, MetricUnit, PlaceVersion, Polarity,
  ProductsResult, RbxGame, RbxGranularity, RbxInsight, RbxOverview, RbxPoint, RbxProduct, RbxRange, RbxSeries, SeriesQuery, SeriesResult,
  SyncState, UpdateGameReq,
} from '@monolith/shared';
import { RBX_DEFAULT_SETTINGS, RBX_RANGE_MS } from '@monolith/shared';
import type { RobloxBackend } from './api';

const H = 3600_000, D = 86_400_000;
const NOW = Date.now();
const TODAY = Math.floor(NOW / D) * D;
const THIS_HOUR = Math.floor(NOW / H) * H;
const dayIdx = (t: number) => Math.round((t - TODAY) / D); // 0 = today, -1 = yesterday

// ── deterministic noise ──────────────────────────────────────────────────────
function hash(s: string) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function rand(key: string) { let t = hash(key) + 0x6d2b79f5; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
const noise = (key: string, amp: number) => 1 + (rand(key) * 2 - 1) * amp;
const ease = (x: number) => Math.max(0, Math.min(1, x));

// ── the story ────────────────────────────────────────────────────────────────
const V142 = -9, ADS_START = -20, PICKAXE = -12, DS_SPIKE = -2;
const WEEKDAY = [1.30, 0.93, 0.9, 0.92, 0.97, 1.12, 1.4]; // Sun..Sat
const PLATFORMS = { Mobile: 0.61, Desktop: 0.26, Console: 0.08, Tablet: 0.05 } as const;
const SOURCES = { 'Home recommendations': 0.44, Search: 0.14, 'Sponsored ads': 0.22, Friends: 0.12, Other: 0.08 } as const;
const COUNTRIES = { 'United States': 0.34, Brazil: 0.13, 'United Kingdom': 0.08, Philippines: 0.07, Germany: 0.05, Mexico: 0.05, Indonesia: 0.05, Canada: 0.04, France: 0.04, Other: 0.15 } as const;

function dau(d: number, platform?: string) {
  const date = new Date(TODAY + d * D);
  const growth = 9000 * Math.exp(0.0011 * (d + 400));
  const wk = WEEKDAY[date.getUTCDay()]!;
  const updateBump = 1 + 0.12 * Math.exp(-Math.max(0, d - V142) / 2) * (d >= V142 ? 1 : 0);
  const ads = d >= ADS_START ? 1.09 : 1;
  const share = platform ? (PLATFORMS as Record<string, number>)[platform] ?? 0.05 : 1;
  const mobileHit = platform === 'Mobile' && d >= V142 ? 0.95 : 1;
  return growth * wk * updateBump * ads * share * mobileHit * noise('dau' + d + (platform ?? ''), 0.035);
}
function d1(d: number, dims: Record<string, string>) {
  const p = dims.Platform, src = dims.AcquisitionSource;
  let base = 0.225;
  const src2 = src ?? dims.FirstPlayAcquisitionSource;
  if (src2) base = ({ 'Home recommendations': 0.25, Search: 0.23, 'Sponsored ads': 0.085, Friends: 0.34, Other: 0.2 } as Record<string, number>)[src2] ?? 0.2;
  if (p === 'Mobile') base = d >= V142 ? 0.181 : 0.238;
  else if (p === 'Desktop') base = 0.262;
  else if (p) base = 0.21;
  else {
    // blended: mobile regression and ads dilution
    if (d >= V142) base -= 0.035;
    if (d >= ADS_START) base -= 0.022;
  }
  return base * noise('d1' + d + JSON.stringify(dims), 0.04);
}
function arppu(d: number) { return 84 * (d >= PICKAXE ? 1 + 0.3 * ease((d - PICKAXE + 1) / 4) : 1) * noise('arppu' + d, 0.06); }
function conv(d: number) { return 0.031 * (d >= V142 ? 0.95 : 1) * noise('cvr' + d, 0.05); }

const PRODUCTS: { key: string; kind: RbxProduct['kind']; name: string; price: number; share: number; since?: number }[] = [
  { key: 'gp-vip', kind: 'gamePass', name: 'VIP Pass', price: 399, share: 0.27 },
  { key: 'dp-pickaxe', kind: 'developerProduct', name: 'Golden Pickaxe', price: 99, share: 0.23, since: PICKAXE },
  { key: 'gp-2x', kind: 'gamePass', name: '2× Coins', price: 249, share: 0.18 },
  { key: 'dp-coins-l', kind: 'developerProduct', name: 'Coin Vault', price: 449, share: 0.13 },
  { key: 'dp-egg', kind: 'developerProduct', name: 'Mystery Pet Egg', price: 75, share: 0.11 },
  { key: 'dp-coins-s', kind: 'developerProduct', name: 'Coin Pouch', price: 49, share: 0.05 },
  { key: 'ps', kind: 'privateServer', name: 'Private servers', price: 50, share: 0.03 },
];
function productShare(key: string, d: number) {
  const p = PRODUCTS.find((x) => x.key === key);
  if (!p) return 0;
  if (p.since != null && d < p.since) return 0;
  const boost = p.since != null ? 1 : d >= PICKAXE ? 0.77 : 1; // others shrink as the pickaxe takes share
  return p.share * boost;
}

/** Diurnal curve for hourly metrics (UTC; US evenings peak). */
const DIURNAL = [0.92, 1.0, 1.05, 1.02, 0.9, 0.72, 0.52, 0.4, 0.34, 0.32, 0.34, 0.4, 0.48, 0.55, 0.62, 0.68, 0.72, 0.76, 0.8, 0.84, 0.86, 0.85, 0.85, 0.88];

/** Value of a metric for a bucket; null = no data (with the status deciding why). */
function value(metric: string, t: number, g: RbxGranularity, dims: Record<string, string>): number | null {
  const d = dayIdx(Math.floor(t / D) * D);
  const plat = dims.Platform;
  const src = dims.AcquisitionSource ?? dims.FirstPlayAcquisitionSource;
  const country = dims.Country;
  const cShare = country ? (COUNTRIES as Record<string, number>)[country === 'US' ? 'United States' : country] ?? 0.02 : 1;
  const hourly = g === 'hour';
  const hourShape = hourly ? DIURNAL[new Date(t).getUTCHours()]! / 16.5 : 1;
  switch (metric) {
    case 'DailyActiveUsers': {
      if (dims.FirstPlayAcquisitionSource) return value('UniqueUsersWithPlaySessions', t, g, { AcquisitionSource: dims.FirstPlayAcquisitionSource });
      return dau(d, plat) * cShare * (dims.IsNewUser === 'true' ? 0.31 : 1);
    }
    case 'MonthlyActiveUsers': return dau(d) * 6.8;
    case 'Visits': return dau(d, plat) * 1.9 * cShare;
    case 'PeakConcurrentPlayers': return dau(d, plat) * 0.11 * (hourly ? DIURNAL[new Date(t).getUTCHours()]! : 1.05) * noise('ccu' + t, 0.03);
    case 'DailyRevenue': {
      const brazilLow = country === 'Brazil' ? 0.35 : 1;
      const o18 = dims.UserO18Eligibility ? (dims.UserO18Eligibility === 'Eligible' ? (country ? 0.42 : 0.24) : country ? 0.58 : 0.76) : 1;
      return dau(d, plat) * conv(d) * arppu(d) * cShare * brazilLow * o18 * (plat === 'Mobile' && d >= V142 ? 0.92 : 1);
    }
    case 'ItemMonetizationRevenue': {
      const day = dau(d) * conv(d) * arppu(d) * 0.97;
      const share = dims.ProductKey ? productShare(dims.ProductKey, d) : 1;
      return day * share * hourShape * (hourly ? noise('imr' + t + (dims.ProductKey ?? ''), 0.18) : 1);
    }
    case 'PayingUsers': return dau(d, plat) * conv(d) * cShare * (country === 'Brazil' ? 0.38 : 1);
    case 'PayingUsersCVR': return conv(d) * (country === 'Brazil' ? 0.38 : 1);
    case 'AverageRevenuePerPayingUser': return arppu(d);
    case 'AverageRevenuePerUser': return conv(d) * arppu(d);
    case 'ForwardD1Retention': return d1(d, dims);
    case 'ForwardD7Retention': return d1(d, dims) * 0.42;
    case 'ForwardD30Retention': return d1(d, dims) * 0.17;
    case 'DauMauStickiness': return 0.147 * (d >= ADS_START ? 0.95 : 1) * noise('stick' + d, 0.02);
    case 'AveragePlayTimeMinutesPerDAU': return (34 + (d >= V142 ? 2.5 : 0)) * (country === 'Brazil' ? 1.35 : 1) * noise('pt' + d + (plat ?? ''), 0.03);
    case 'AverageSessionLengthMinutes': return (plat === 'Mobile' && d >= V142 ? 13.2 : 16.8) * noise('sl' + d + (plat ?? ''), 0.03);
    case 'TotalPlayTimeHours': return dau(d) * 34 / 60;
    case 'ClientCrashRate15m': return (plat === 'Mobile' ? (d >= V142 ? 0.019 : 0.006) : plat ? 0.0035 : d >= V142 ? 0.0135 : 0.005) * noise('crash' + t + (plat ?? ''), 0.08);
    case 'ClientFpsP10': return (plat === 'Mobile' ? (d >= V142 ? 23.8 : 33.5) : plat === 'Desktop' ? 52 : plat ? 41 : d >= V142 ? 29 : 37) * noise('fps' + t + (plat ?? ''), 0.03);
    case 'ServerFrameRateP10': return 54 * noise('sfps' + t, 0.02);
    case 'UniqueUsersWithImpressions': return 2_400_000 * WEEKDAY[new Date(TODAY + d * D).getUTCDay()]! * (d >= ADS_START ? 1.18 : 1) * noise('imp' + d, 0.04);
    case 'ImpressionCVR': return 0.045 * (d >= -6 ? 0.93 : 1) * noise('icvr' + d, 0.03);
    case 'ClickCVR': return 0.58 * noise('ccvr' + d, 0.02);
    case 'UniqueUsersWithPlaySessions': {
      const newPlayers = dau(d) * 0.31;
      if (!src) return newPlayers;
      if (src === 'Sponsored ads' && d < ADS_START) return 0;
      return newPlayers * ((SOURCES as Record<string, number>)[src] ?? 0.05) * (d < ADS_START ? 1 / (1 - 0.22) : 1);
    }
    case 'SponsoredAdsSpendUsd': return d >= ADS_START ? 182 * noise('ads' + d, 0.08) : 0;
    case 'RFYPlayThroughRate': return 0.081 * (d >= -10 ? 1 - 0.012 * (d + 10) : 1) * noise('rfy' + d, 0.02);
    default: return 10 * noise(metric + t, 0.1);
  }
}

const METRICS: MetricDef[] = [
  m('DailyRevenue', 'Revenue', 'Robux earned per day from all sources.', 'monetization', 'robux', 'up', ['day', 'week', 'month'], ['Platform', 'Country', 'RevenueSource', 'UserO18Eligibility']),
  m('ItemMonetizationRevenue', 'Robux spent (realtime)', 'Robux spent on your passes and products, by hour.', 'monetization', 'robux', 'up', ['hour', 'day', 'none'], ['ProductKey', 'ProductType']),
  m('PayingUsers', 'Paying players', 'Players who spent Robux that day.', 'monetization', 'users', 'up', ['day'], ['Platform', 'Country']),
  m('PayingUsersCVR', 'Payer conversion', 'Share of daily players who spent Robux.', 'monetization', 'ratio', 'up', ['day'], ['Platform', 'Country']),
  m('AverageRevenuePerPayingUser', 'ARPPU', 'Robux per paying player.', 'monetization', 'robux', 'up', ['day'], ['Platform', 'Country']),
  m('AverageRevenuePerUser', 'ARPDAU', 'Robux per daily player.', 'monetization', 'robux', 'up', ['day'], ['Platform', 'Country']),
  m('DailyActiveUsers', 'Daily players', 'Unique players per day.', 'engagement', 'users', 'up', ['day', 'week', 'month'], ['Platform', 'Country', 'AgeGroupV2', 'OperatingSystem', 'FirstPlayAcquisitionSource', 'IsNewUser']),
  m('MonthlyActiveUsers', 'Monthly players', 'Unique players over 30 days.', 'engagement', 'users', 'up', ['day'], []),
  m('PeakConcurrentPlayers', 'Peak concurrent', 'Most players online at once.', 'engagement', 'users', 'up', ['hour', 'day'], ['Platform']),
  m('AveragePlayTimeMinutesPerDAU', 'Playtime per player', 'Minutes played per daily player.', 'engagement', 'minutes', 'up', ['day'], ['Platform', 'Country']),
  m('AverageSessionLengthMinutes', 'Session length', 'Average minutes per session.', 'engagement', 'minutes', 'up', ['day'], ['Platform']),
  m('Visits', 'Visits', 'Joins per day.', 'engagement', 'count', 'up', ['day'], ['Platform', 'Country']),
  m('ForwardD1Retention', 'Day-1 retention', 'New players who came back the next day.', 'retention', 'ratio', 'up', ['day'], ['Platform', 'AcquisitionSource', 'FirstPlayAcquisitionSource', 'Country']),
  m('ForwardD7Retention', 'Day-7 retention', 'New players still playing a week later.', 'retention', 'ratio', 'up', ['day'], ['Platform', 'AcquisitionSource']),
  m('ForwardD30Retention', 'Day-30 retention', 'New players still playing a month later.', 'retention', 'ratio', 'up', ['day'], ['Platform', 'AcquisitionSource']),
  m('DauMauStickiness', 'Stickiness', 'Daily ÷ monthly players: how often people come back.', 'retention', 'ratio', 'up', ['day'], []),
  m('UniqueUsersWithImpressions', 'Impressions', 'People who saw your game on Roblox.', 'acquisition', 'users', 'up', ['day'], ['AcquisitionSource']),
  m('ImpressionCVR', 'Click-through', 'Share of impressions that clicked.', 'acquisition', 'ratio', 'up', ['day'], []),
  m('ClickCVR', 'Click to play', 'Share of clicks that started playing.', 'acquisition', 'ratio', 'up', ['day'], []),
  m('UniqueUsersWithPlaySessions', 'New players', 'New players who started a session.', 'acquisition', 'users', 'up', ['day'], ['AcquisitionSource']),
  m('SponsoredAdsSpendUsd', 'Ad spend', 'Sponsored ads spend.', 'ads', 'usd', 'neutral', ['day'], []),
  m('RFYPlayThroughRate', 'Home play-through', 'Home recommendations that turned into play.', 'recommendation', 'ratio', 'up', ['day'], []),
  m('ClientCrashRate15m', 'Crash rate', 'Client crashes in the first 15 minutes, per session.', 'performance', 'ratio', 'down', ['hour', 'day'], ['Platform', 'PlaceVersion']),
  m('ClientFpsP10', 'FPS (worst 10%)', 'Frame rate the slowest 10% of players get.', 'performance', 'fps', 'up', ['hour', 'day'], ['Platform', 'PlaceVersion']),
  m('ServerFrameRateP10', 'Server FPS (P10)', 'Server heartbeat in its worst moments.', 'performance', 'fps', 'up', ['hour', 'day'], ['PlaceVersion']),
];
function m(id: string, label: string, description: string, group: MetricDef['group'], unit: MetricUnit, polarity: Polarity, granularities: RbxGranularity[], breakdowns: string[]): MetricDef {
  const perf = group === 'performance';
  return { id, label, description, group, unit, polarity, granularities, breakdowns, retentionDays: perf ? 28 : 1468, typicalDelayMs: id === 'ItemMonetizationRevenue' ? 2 * H : perf ? 3 * H : 30 * H };
}
const def = (id: string) => METRICS.find((x) => x.id === id);

const STEP: Record<RbxGranularity, number> = { minute: 60_000, halfHour: 30 * 60_000, hour: H, day: D, week: 7 * D, month: 30 * D, none: 0 };
/** Retention metrics need N days to mature. */
const MATURE: Record<string, number> = { ForwardD1Retention: 2, ForwardD7Retention: 8, ForwardD30Retention: 31 };

function points(metric: string, g: RbxGranularity, from: number, to: number, dims: Record<string, string>): RbxPoint[] {
  const step = STEP[g] || D;
  const start = Math.floor(from / step) * step;
  const out: RbxPoint[] = [];
  const retention = (def(metric)?.retentionDays ?? 1468) * D;
  for (let t = start; t < to; t += step) {
    let s: RbxPoint['s'] = 'valid';
    const d = dayIdx(Math.floor(t / D) * D);
    if (g === 'hour') { if (t >= THIS_HOUR - H) s = 'pending'; }
    else if (d >= 0 || d > -(MATURE[metric] ?? 1)) s = 'pending';
    else if (d === -1 && !MATURE[metric]) s = 'projected';
    if (t < NOW - retention) s = 'missing';
    if (metric === 'ClientFpsP10' && d === -16 && !dims.Platform) s = 'missing'; // a real-looking gap
    const small = (dims.Country === 'Canada' || dims.Platform === 'Tablet') && metric.startsWith('Forward') && rand(metric + t) < 0.35;
    if (s === 'valid' && small) s = 'insignificant';
    const v = s === 'pending' || s === 'missing' ? null : value(metric, t, g, dims);
    out.push({ t, v: v == null ? null : Math.round(v * 10_000) / 10_000, s });
  }
  return out;
}

function aggregate(metric: string, pts: RbxPoint[]) {
  const vals = pts.filter((p) => p.v != null).map((p) => p.v!);
  if (!vals.length) return null;
  const unit = def(metric)?.unit;
  const additive = unit === 'robux' && metric !== 'AverageRevenuePerPayingUser' && metric !== 'AverageRevenuePerUser' || metric === 'Visits' || metric === 'UniqueUsersWithPlaySessions' || metric === 'SponsoredAdsSpendUsd' || metric === 'TotalPlayTimeHours';
  if (metric === 'PeakConcurrentPlayers') return Math.max(...vals);
  return additive ? vals.reduce((a, b) => a + b, 0) : vals.reduce((a, b) => a + b, 0) / vals.length;
}

// ── game + insights ──────────────────────────────────────────────────────────
const VERSIONS: PlaceVersion[] = Array.from({ length: 26 }, (_, i) => {
  const n = 117 + i;
  const at = TODAY + (V142 - (25 - i) * 6) * D + (15 + (i % 5)) * H + (i * 7 % 50) * 60_000;
  return { placeId: '8817200314', versionNumber: n, createdAt: at, note: n === 142 ? 'Mines 2.0: new caves + lighting' : n === 139 ? 'Pet system' : null };
}).filter((v) => v.createdAt < NOW).concat([{ placeId: '8817200314', versionNumber: 143, createdAt: NOW - 9 * H, note: 'Mines 2.1: deeper caves' }]);

let sync: SyncState = { status: 'idle', lastSyncAt: NOW - 4 * 60_000, nextSyncAt: NOW + 26 * 60_000 };
function game(over: Partial<RbxGame> = {}): RbxGame {
  return {
    id: 'demo', universeId: '3120884471', rootPlaceId: '8817200314', name: 'Pickaxe Tycoon', iconUrl: null, scope: 'user:me', createdBy: 'me',
    createdAt: NOW - 30 * D, keyHint: 'x7Qe', keyScopes: ['universe.analytics:read', 'universe.place:read', 'game-pass:read', 'developer-product:read'],
    githubRepo: null, taskDatabaseId: null, settings: { ...RBX_DEFAULT_SETTINGS, salesPingMinRobux: 1500 }, sync, canManage: true, ...over,
  };
}
let games: RbxGame[] = [game()];
const insightState = new Map<string, Partial<RbxInsight>>();

function ev(metric: string, dims: Record<string, string>, days: number, windowFrom: number | null, g: RbxGranularity = 'day'): Evidence {
  const md = def(metric)!;
  const pts = points(metric, g, TODAY - days * D, TODAY + D, dims);
  const valid = pts.filter((p) => p.v != null);
  const split = windowFrom != null ? TODAY + windowFrom * D : TODAY - 7 * D;
  const before = valid.filter((p) => p.t < split).map((p) => p.v!);
  const after = valid.filter((p) => p.t >= split).map((p) => p.v!);
  const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)]! : null; };
  const baseline = med(before), observed = med(after);
  const spread = before.length ? (Math.max(...before) - Math.min(...before)) / 2.6 : 0;
  return {
    metric, label: md.label + (Object.keys(dims).length ? ' · ' + Object.values(dims).join(' · ') : ''), unit: md.unit, dims, observed, baseline,
    change: baseline && observed != null ? observed / baseline - 1 : null, points: pts, granularity: g,
    band: baseline != null ? { low: baseline - spread, high: baseline + spread } : null,
    window: windowFrom != null ? { from: split, to: TODAY + D } : undefined,
  };
}

function insights(): RbxInsight[] {
  const base = (o: Partial<RbxInsight> & Pick<RbxInsight, 'id' | 'rule' | 'category' | 'tone' | 'severity' | 'title' | 'summary'>): RbxInsight => ({
    gameId: 'demo', fingerprint: o.id, confidence: 0.8, affectedPlayers: null, robuxImpact: null, trend: 'stable', priority: 50, evidence: [], segments: [],
    actions: [], caveats: [], related: [], firstSeenAt: NOW - 2 * D, lastSeenAt: NOW - 4 * 60_000, status: 'open', taskId: null, ...o, ...insightState.get(o.id),
  });
  return [
    base({
      id: 'i-v142-mobile', rule: 'release.platform_regression', category: 'release', tone: 'problem', severity: 'critical', priority: 96,
      title: 'Mobile players are leaving faster since v142',
      summary: 'New mobile players now come back the next day 18% of the time, down from 24%. Mobile crashes tripled and frame rate for the slowest phones fell by a third. Desktop is unchanged, which points at something in v142 that’s heavy on phones.',
      confidence: 0.86, affectedPlayers: 1720, robuxImpact: 21_400, trend: 'worsening', versionNumber: 142, firstSeenAt: TODAY + (V142 + 2) * D,
      evidence: [ev('ForwardD1Retention', { Platform: 'Mobile' }, 35, V142), ev('ClientCrashRate15m', { Platform: 'Mobile' }, 26, V142), ev('ClientFpsP10', { Platform: 'Mobile' }, 26, V142), ev('ForwardD1Retention', { Platform: 'Desktop' }, 35, V142)],
      segments: [{ dim: 'Platform', value: 'Mobile', share: 0.84 }, { dim: 'Platform', value: 'Tablet', share: 0.09 }, { dim: 'Platform', value: 'Desktop', share: 0.07 }],
      actions: ['Profile v142’s new cave lighting on a low-end Android phone. FPS for the slowest 10% fell from 34 to 24.', 'Check the crash logs for mobile sessions since v142.', 'Consider rolling the lighting back on mobile while you investigate.'],
      caveats: ['This is a correlation: v142 shipped the same day the drop started.', 'The two most recent days of D1 retention aren’t final yet.'],
      related: [{ id: 'r1', title: 'Mobile crash rate up 3.2×' }, { id: 'r2', title: 'Mobile session length down 21%' }],
      chain: [
        { kind: 'trigger', label: 'v142 shipped', detail: 'Mines 2.0: new caves + lighting', strength: 1 },
        { kind: 'mechanism', label: 'Phone crashes 3.2×, FPS 34 → 24', detail: 'Measured per place version: v141 vs v142 on Phone', metric: 'ClientCrashRate15m', change: 2.2, strength: 0.9 },
        { kind: 'effect', label: 'Phone D1 −5.7 pts', detail: 'New phone players come back the next day 24% less often', metric: 'ForwardD1Retention', change: -0.24, strength: 0.84 },
        { kind: 'segment', label: 'Phone explains 82% of the drop', detail: 'Computer and Console are flat', strength: 0.82 },
        { kind: 'money', label: '−R$ 18–24K / week', detail: 'Fewer returning phone players × what a returning phone player usually spends', change: -0.09, strength: 0.7 },
      ],
      control: (() => {
        const from = TODAY + (V142 - 16) * D, to = TODAY - D;
        return {
          treatedLabel: 'Phone', controlLabel: 'Computer', metric: 'ForwardD1Retention', unit: 'ratio' as const,
          treated: points('ForwardD1Retention', 'day', from, to, { Platform: 'Mobile' }), control: points('ForwardD1Retention', 'day', from, to, { Platform: 'Desktop' }),
          at: TODAY + V142 * D + 15 * H, effect: -0.061, interval: [-0.079, -0.043] as [number, number], placeboRate: 0.03, verdict: 'likely_causal' as const,
          confounders: [], timingOk: true,
        };
      })(),
      impactRange: { robuxPerWeek: [18_200, 24_100], playersPerDay: [1_480, 1_960] },
      explainedBy: [
        { dim: 'Platform', value: 'Phone', share: 0.82, change: -0.24 }, { dim: 'Platform', value: 'Tablet', share: 0.09, change: -0.11 },
        { dim: 'AgeGroupV2', value: '9–12', share: 0.41, change: -0.29 }, { dim: 'Country', value: 'Brazil', share: 0.16, change: -0.31 },
      ],
      coMoving: [
        { metric: 'ClientCrashRate15m', label: 'Phone crash rate', change: 2.17, lagDays: 0, strength: 0.94 },
        { metric: 'ClientFpsP10', label: 'Phone FPS (worst 10%)', change: -0.29, lagDays: 0, strength: 0.88 },
        { metric: 'AverageSessionLengthMinutes', label: 'Phone session length', change: -0.21, lagDays: 0, strength: 0.79 },
        { metric: 'RFYPlayThroughRate', label: 'Home play-through', change: -0.11, lagDays: 3, strength: 0.52 },
      ],
      whatIf: { label: 'Bring Phone back to v141 stability', assumption: 'Crash rate and FPS on Phone return to v141 levels and D1 follows, as it did on Computer.', playersPerDay: [1_480, 1_960], robuxPerWeek: [18_200, 24_100] },
    }),
    base({
      id: 'i-ds-errors', rule: 'datastores.error_spike', category: 'performance', tone: 'problem', severity: 'high', priority: 88,
      title: 'Save failures spiked on Tuesday',
      summary: '2.8% of data store writes failed yesterday, up from a normal 0.1%. Players may have lost progress. It started at 18:00 UTC and is already easing.',
      confidence: 0.93, affectedPlayers: 410, trend: 'improving', firstSeenAt: TODAY + DS_SPIKE * D,
      evidence: [{ ...ev('ServerFrameRateP10', {}, 10, DS_SPIKE), metric: 'DataStoreRequestsByStatus', label: 'Failed writes', unit: 'percent', baseline: 0.1, observed: 2.8, change: 27, band: { low: 0.04, high: 0.2 },
        points: Array.from({ length: 10 * 24 }, (_, i) => { const t = TODAY - 10 * D + i * H; const d = dayIdx(Math.floor(t / D) * D); const hr = (t - (TODAY + DS_SPIKE * D)) / H; return { t, v: t > NOW - H ? null : d === DS_SPIKE || d === DS_SPIKE + 1 ? (hr > 18 ? 4.5 * Math.exp(-(hr - 18) / 14) + 0.15 : 0.12) : 0.1 * noise('dse' + t, 0.4), s: t > NOW - H ? 'pending' : 'valid' }; }),
        granularity: 'hour' }],
      actions: ['Check UpdateAsync retries in the PlayerData module. Most failures were throttles (429).', 'Spread autosaves out. The spike lines up with the 18:00 save-all.', 'Tell affected players if any progress was lost.'],
      caveats: ['Roblox reports failures by status code only, so the reason is inferred from the throttle share.'],
    }),
    base({
      id: 'i-ads-quality', rule: 'acquisition.source_quality', category: 'acquisition', tone: 'problem', severity: 'high', priority: 81,
      title: 'Sponsored ads bring players who don’t stay',
      summary: 'Ads bring 22% of your new players, but only 8.5% of them come back the next day, against 25% from Home recommendations. You’re paying about $3.40 per returning player.',
      confidence: 0.82, affectedPlayers: 620, robuxImpact: null, trend: 'stable', firstSeenAt: TODAY + (ADS_START + 4) * D,
      evidence: [ev('ForwardD1Retention', { AcquisitionSource: 'Sponsored ads' }, 22, ADS_START + 1), ev('ForwardD1Retention', { AcquisitionSource: 'Home recommendations' }, 22, ADS_START + 1), ev('SponsoredAdsSpendUsd', {}, 30, ADS_START)],
      segments: [{ dim: 'AcquisitionSource', value: 'Sponsored ads', share: 0.22 }],
      chain: [
        { kind: 'trigger', label: 'Ad campaign started', detail: '20 days ago · $182/day', strength: 1 },
        { kind: 'effect', label: '22% of new players from ads', strength: 0.95 },
        { kind: 'mechanism', label: 'Ad players: D1 8.5% vs 25%', detail: 'Compared with first-time players from Home in the same weeks', strength: 0.9 },
        { kind: 'money', label: '$3.40 per returning player', detail: 'vs ~$0.90 typical for this genre’s organic retention value', strength: 0.75 },
      ],
      control: (() => {
        const from = TODAY + (ADS_START - 8) * D, to = TODAY - D;
        return {
          treatedLabel: 'Sponsored ads', controlLabel: 'Home recommendations', metric: 'ForwardD1Retention', unit: 'ratio' as const,
          treated: points('ForwardD1Retention', 'day', TODAY + ADS_START * D, to, { AcquisitionSource: 'Sponsored ads' }), control: points('ForwardD1Retention', 'day', from, to, { AcquisitionSource: 'Home recommendations' }),
          at: TODAY + ADS_START * D, effect: -0.165, interval: [-0.19, -0.14] as [number, number], placeboRate: null, verdict: 'plausible' as const,
          confounders: [{ label: 'Ad players are all first-timers; compared with first-time Home players only', at: TODAY + ADS_START * D }], timingOk: true,
        };
      })(),
      impactRange: { robuxPerWeek: null, playersPerDay: [540, 700] },
      whatIf: { label: 'Move half the ad budget to retention fixes', assumption: 'Ads keep their current retention; the saved $91/day is spent on nothing else.', robuxPerWeek: [-1_800, -600], playersPerDay: [-310, -250] },
      actions: ['Try a different ad creative that shows real gameplay, not just the thumbnail.', 'Narrow targeting to the age groups that retain best (13–17 retains 1.6× better here).', 'Lower the daily budget until retention improves. The other sources hold up fine without it.'],
      caveats: ['Ad players are new by definition; compare them with other first-time players, not with everyone.'],
    }),
    base({
      id: 'i-funnel-sell', rule: 'behavior.funnel_leak', category: 'behavior', tone: 'opportunity', severity: 'medium', priority: 64,
      title: 'Most new players quit right before their first sale',
      summary: 'In onboarding, 74% of new players mine their first ore but only 51% sell it. This step loses more players than all the others put together.',
      confidence: 0.77, affectedPlayers: 900, trend: 'stable',
      actions: ['Point new players at the sell pad with an arrow or a quest marker.', 'Give them a free first sale with a bonus.', 'Track a custom event for “opened sell menu” to see whether they find it at all.'],
      caveats: ['Funnel data comes from your AnalyticsService:LogOnboardingFunnelStepEvent calls.'],
    }),
    base({
      id: 'i-brazil', rule: 'monetization.segment_gap', category: 'monetization', tone: 'opportunity', severity: 'medium', priority: 58,
      title: 'Players in Brazil play longer but rarely buy',
      summary: 'Brazil is 13% of your players and plays 35% longer than average, but converts at about a third of the US rate. Cheaper starter offers could unlock a lot.',
      confidence: 0.71, robuxImpact: 4800, trend: 'stable',
      evidence: [ev('PayingUsersCVR', { Country: 'Brazil' }, 28, null), ev('AveragePlayTimeMinutesPerDAU', { Country: 'Brazil' }, 28, null)],
      segments: [{ dim: 'Country', value: 'Brazil', share: 0.13 }],
      actions: ['Add a low-priced starter pack (R$ 25–49).', 'Translate the shop into Portuguese.'],
      caveats: ['A “could unlock” estimate assumes Brazil reaches half the US conversion rate.'],
    }),
    base({
      id: 'i-rfy', rule: 'recommendation.early_warning', category: 'acquisition', tone: 'problem', severity: 'low', priority: 40,
      title: 'Home recommendations are converting a little less',
      summary: 'Play-through from Home has slipped 11% over 10 days. Roblox recommends games that keep players, so this often shows up before impressions fall.',
      confidence: 0.62, trend: 'worsening', evidence: [ev('RFYPlayThroughRate', {}, 40, -10)],
      actions: ['Fix the mobile retention issue first. It’s the most likely cause.'],
      caveats: ['Early signal; still inside the range seen in the last 90 days.'],
    }),
    base({
      id: 'w-pickaxe', rule: 'product.breakout', category: 'monetization', tone: 'win', severity: 'medium', priority: 70,
      title: 'Golden Pickaxe is a breakout hit',
      summary: 'Released 12 days ago, it’s already 23% of item revenue. Spend per payer is up 30% while the number of payers held steady: your buyers are buying more, not just more people buying.',
      confidence: 0.9, robuxImpact: 18_900, trend: 'improving', firstSeenAt: TODAY + (PICKAXE + 3) * D,
      evidence: [ev('AverageRevenuePerPayingUser', {}, 40, PICKAXE), ev('PayingUsersCVR', {}, 40, PICKAXE)],
      actions: ['Make a bundle with VIP Pass.', 'Try a limited-time Platinum version at R$ 199.'],
      chain: [
        { kind: 'trigger', label: 'Golden Pickaxe launched', detail: '12 days ago at R$ 99', strength: 1 },
        { kind: 'effect', label: '1 in 5 payers bought it', detail: 'Mostly players who already owned VIP', strength: 0.86 },
        { kind: 'mechanism', label: 'Spend per payer +30%', detail: 'Payer count held steady, so it’s extra spend, not new buyers', metric: 'AverageRevenuePerPayingUser', change: 0.3, strength: 0.84 },
        { kind: 'money', label: '+R$ 16–22K / week', strength: 0.8 },
      ],
      impactRange: { robuxPerWeek: [16_000, 22_000], playersPerDay: null },
      explainedBy: [{ dim: 'ProductKey', value: 'Golden Pickaxe', share: 0.71, change: null }, { dim: 'Platform', value: 'Computer', share: 0.48, change: 0.36 }],
      coMoving: [{ metric: 'AverageRevenuePerPayingUser', label: 'Spend per payer', change: 0.3, lagDays: 0, strength: 0.9 }, { metric: 'PayingUsers', label: 'Paying players', change: -0.01, lagDays: 0, strength: 0.2 }],
    }),
    base({
      id: 'i-v143-watch', rule: 'release.watch', category: 'release', tone: 'problem', severity: 'high', priority: 92, trend: 'new',
      title: 'v143 is tracking like v142 did',
      summary: '9 hours in, Phone crashes are up 26% vs the same hours after v142, and the first-hours pattern is 81% similar to v142’s, which later cost you D1 retention. It’s early, but this is the moment to check.',
      confidence: 0.64, affectedPlayers: 610, versionNumber: 143, firstSeenAt: NOW - 2 * H,
      chain: [
        { kind: 'trigger', label: 'v143 shipped 9h ago', strength: 1 },
        { kind: 'mechanism', label: 'Phone crashes +26%', detail: 'Same hours after release, vs v142', strength: 0.7 },
        { kind: 'effect', label: '81% similar to v142', detail: 'v142 later dropped Phone D1 by 5.7 pts', strength: 0.64 },
      ],
      impactRange: { playersPerDay: [300, 900], robuxPerWeek: [4_000, 15_000] },
      actions: ['Open v143’s Phone crash logs now, before tonight’s peak.', 'If they share v142’s lighting path, hold the rollout or hotfix it.'],
      caveats: ['Only 9 hours of data. Release watch firms up after 24 hours.', 'Similarity is to one past regression; a small sample.'],
    }),
    base({
      id: 'w-vip-price', rule: 'price.experiment', category: 'monetization', tone: 'win', severity: 'medium', priority: 66, trend: 'improving',
      title: 'Raising VIP Pass to R$ 399 paid off',
      summary: 'Since the price went from 299 to 399 ten days ago, sales dipped 12% but VIP revenue rose 17%. Demand is price-insensitive here (elasticity −0.36); there may be room up to about R$ 449.',
      confidence: 0.81, robuxImpact: 7_700, firstSeenAt: TODAY - 6 * D,
      chain: [
        { kind: 'trigger', label: 'Price 299 → 399', strength: 1 },
        { kind: 'effect', label: 'Sales −12%', detail: 'Same weekdays before vs after', strength: 0.85 },
        { kind: 'money', label: 'Revenue +17%', detail: '+R$ 6.4–9.0K / week', strength: 0.8 },
      ],
      impactRange: { robuxPerWeek: [6_400, 9_000], playersPerDay: null },
      actions: ['Keep R$ 399.', 'Test R$ 449 for two weeks; Monolith will read the result.'],
      caveats: ['Golden Pickaxe launched two days later and may have pulled some buyers either way.'],
    }),
    base({
      id: 'i-whales', rule: 'monetization.concentration', category: 'monetization', tone: 'problem', severity: 'medium', priority: 61, trend: 'worsening',
      title: 'Revenue leans on fewer, bigger spenders',
      summary: 'Payers are down 6% while spend per payer is up 30%. Your top 2% of payers now bring 41% of revenue, up from 29%. Strong now, but fragile if a handful of them stop.',
      confidence: 0.77, robuxImpact: null,
      chain: [
        { kind: 'effect', label: 'Payers −6%', metric: 'PayingUsers', change: -0.06, strength: 0.8 },
        { kind: 'mechanism', label: 'Spend per payer +30%', metric: 'AverageRevenuePerPayingUser', change: 0.3, strength: 0.85 },
        { kind: 'money', label: 'Top 2% = 41% of revenue', strength: 0.7 },
      ],
      explainedBy: [{ dim: 'ProductKey', value: 'Golden Pickaxe', share: 0.58, change: 1.4 }, { dim: 'ProductKey', value: 'Coin Vault', share: 0.21, change: 0.3 }],
      whatIf: { label: 'Win back payer count to last month’s level', assumption: 'Payers return to last month’s count at today’s average spend.', robuxPerWeek: [9_000, 14_000] },
      actions: ['Add a cheap first purchase (R$ 25–49) to widen the base.', 'Give big spenders something to keep coming back for (weekly exclusives).'],
      caveats: ['Payer spend distribution is estimated from product mix; Roblox doesn’t expose per-player spend.'],
    }),
    base({
      id: 'i-leading', rule: 'forecast.leading_indicator', category: 'engagement', tone: 'problem', severity: 'low', priority: 48, trend: 'worsening',
      title: 'Daily players likely to dip about 6% next week',
      summary: 'Home play-through and new-player D1 both fell over the last 10 days. In your history, that pair has led daily players by about 7 days. Fixing mobile retention is the most direct way to head it off.',
      confidence: 0.58, affectedPlayers: 820, firstSeenAt: TODAY - D,
      coMoving: [{ metric: 'RFYPlayThroughRate', label: 'Home play-through', change: -0.11, lagDays: 7, strength: 0.71 }, { metric: 'ForwardD1Retention', label: 'D1 retention', change: -0.16, lagDays: 6, strength: 0.66 }],
      impactRange: { playersPerDay: [420, 1_200], robuxPerWeek: null },
      actions: ['Fix the v142 mobile regression first.', 'Refresh the thumbnail to lift play-through while you do.'],
      caveats: ['Forecast, not fact: this lead pattern held 4 of the last 5 times.'],
    }),
    base({
      id: 'w-pets', rule: 'release.positive', category: 'engagement', tone: 'win', severity: 'medium', priority: 62, trend: 'improving',
      title: 'The pet system made sessions longer on every device',
      summary: 'Since v139 added pets, players stay about 2 minutes longer per session and day-7 retention is up 2.1 points. It held on Phone, Computer and Console alike, which is what you’d expect from a real gameplay change rather than a fluke.',
      confidence: 0.79, robuxImpact: 6_100, versionNumber: 139, firstSeenAt: TODAY - 20 * D,
      chain: [
        { kind: 'trigger', label: 'v139 added pets', strength: 1 },
        { kind: 'mechanism', label: '96K eggs hatched a day', detail: 'From your PetHatched event', strength: 0.82 },
        { kind: 'effect', label: 'Sessions +12%', detail: 'On every platform', metric: 'AverageSessionLengthMinutes', change: 0.12, strength: 0.78 },
        { kind: 'effect', label: 'D7 retention +2.1 pts', metric: 'ForwardD7Retention', change: 0.09, strength: 0.66 },
        { kind: 'money', label: '+R$ 4–8K / week', strength: 0.6 },
      ],
      impactRange: { robuxPerWeek: [4_200, 8_100], playersPerDay: [260, 520] },
      coMoving: [{ metric: 'CustomEventCount', label: 'Pets hatched', change: 1, lagDays: 0, strength: 0.86 }, { metric: 'AverageSessionLengthMinutes', label: 'Session length', change: 0.12, lagDays: 0, strength: 0.8 }],
      actions: ['Add a pet-themed product. Players are clearly invested.', 'Give pets a reason to come back daily (pet care streaks).'],
      caveats: ['No unaffected group to compare with (every platform got pets), so this is “plausible”, not proven.'],
    }),
    base({
      id: 'w-friends', rule: 'acquisition.best_source', category: 'acquisition', tone: 'win', severity: 'low', priority: 52, trend: 'stable',
      title: 'Friends bring your most loyal players',
      summary: 'Players who join through a friend come back the next day 34% of the time, against 22% overall, and they’re 1.8× as likely to buy. Every friend invite is worth about 3 sponsored-ad players.',
      confidence: 0.85, affectedPlayers: 1_200,
      chain: [
        { kind: 'trigger', label: 'Joined with a friend', strength: 1 },
        { kind: 'effect', label: 'D1 34% vs 22%', strength: 0.9 },
        { kind: 'money', label: '1.8× likely to buy', strength: 0.8 },
      ],
      whatIf: { label: 'Reward invites (both players get a pet egg)', assumption: 'Friend joins rise 20%, with the same retention as today.', playersPerDay: [180, 280], robuxPerWeek: [2_000, 3_600] },
      actions: ['Add an invite reward for both players.', 'Shift some ad budget into a referral promotion.'],
    }),
    base({
      id: 'w-saturday', rule: 'milestone.record', category: 'milestone', tone: 'win', severity: 'low', priority: 45,
      title: 'Best Saturday ever: 15.1K players',
      chain: [
        { kind: 'trigger', label: 'v142 update hype', strength: 0.7 }, { kind: 'effect', label: 'Ads +9% reach', strength: 0.6 },
        { kind: 'effect', label: 'Record Saturday', strength: 1 },
      ],
      summary: 'Last Saturday beat your previous record by 9%. It was also your best revenue day ever.',
      confidence: 1, trend: 'new', evidence: [ev('DailyActiveUsers', {}, 120, null)],
    }),
  ];
}

function kpi(metric: string, label: string, range: RbxRange): Kpi {
  const md = def(metric)!;
  const span = RBX_RANGE_MS[range];
  const g: RbxGranularity = range === '24h' ? 'hour' : 'day';
  const to = g === 'hour' ? THIS_HOUR + H : TODAY + D;
  const cur = points(metric, g, to - span, to, {});
  const prev = points(metric, g, to - 2 * span, to - span, {});
  // Like-for-like: only compare buckets the current period has actually reported (an unreported today is not a drop).
  const reported = cur.map((p) => p.v != null);
  const value = aggregate(metric, cur), previous = aggregate(metric, prev.filter((_, i) => reported[i]));
  const change = value != null && previous ? value / previous - 1 : null;
  const noiseBand = md.group === 'retention' ? 0.04 : md.group === 'performance' ? 0.06 : 0.05;
  return {
    metric, label, unit: md.unit, polarity: md.polarity, value, previous, change, significant: change != null && Math.abs(change) > noiseBand,
    band: (() => {
      // Per-bucket normal range (what the chart is drawn in), from the previous period's buckets.
      const v = prev.filter((p) => p.v != null).map((p) => p.v!).sort((x, y) => x - y);
      if (v.length < 4) return null;
      const q = (f: number) => v[Math.min(v.length - 1, Math.floor(f * v.length))]!;
      return { low: q(0.15), high: q(0.85) };
    })(),
    spark: points(metric, g, to - span, to, {}), availability: 'ok',
  };
}

function overview(range: RbxRange): RbxOverview {
  const all = insights().filter((i) => i.status === 'open' || (i.status === 'snoozed' && (i.snoozedUntil ?? 0) < NOW));
  const health: HealthScore = {
    score: 71, trend: 'worsening',
    headline: 'Growing and earning more, but new mobile players are slipping away since v142.',
    components: [
      { key: 'growth', label: 'Growth', value: 0.42, weight: 0.2, note: 'Daily players +11% vs. the 4 weeks before' },
      { key: 'retention', label: 'Retention', value: -0.55, weight: 0.3, note: 'D1 down 5.7 pts, mostly mobile' },
      { key: 'monetization', label: 'Monetization', value: 0.61, weight: 0.2, note: 'Revenue +19%, driven by spend per payer' },
      { key: 'stability', label: 'Stability', value: -0.48, weight: 0.15, note: 'Mobile crash rate 3× since v142' },
      { key: 'acquisition', label: 'Acquisition', value: -0.08, weight: 0.15, note: 'More impressions, lower-quality ad traffic' },
    ],
  };
  return {
    game: games[0]!, range, health,
    kpis: [
      kpi('DailyRevenue', 'Revenue', range), kpi('DailyActiveUsers', 'Daily players', range), kpi('ForwardD1Retention', 'Day-1 retention', range),
      kpi('AveragePlayTimeMinutesPerDAU', 'Playtime / player', range), kpi('PayingUsersCVR', 'Payer conversion', range), kpi('ClientCrashRate15m', 'Crash rate', range),
    ],
    attention: all.filter((i) => i.tone !== 'win').sort((a, b) => b.priority - a.priority).slice(0, 8),
    wins: all.filter((i) => i.tone === 'win'),
    versions: VERSIONS.filter((v) => v.createdAt >= NOW - RBX_RANGE_MS[range] * 1.05),
    freshness: { dailyThrough: TODAY - 2 * D, hourlyThrough: THIS_HOUR - 2 * H, lastSyncAt: sync.lastSyncAt },
    pacing: [pacing('ItemMonetizationRevenue', 'Robux spent today', 'robux', 0.92), pacing('PeakConcurrentPlayers', 'Peak players today', 'users', 0.97)],
    forecast: forecast(),
    releaseWatch: releaseWatch(),
  };
}

function pacing(metric: string, label: string, unit: MetricUnit, factor: number): Pacing {
  const through = THIS_HOUR - 2 * H;
  const peak = metric === 'PeakConcurrentPlayers';
  const curve = (day0: number, f: number, upto: number) => {
    let acc = 0; const out: RbxPoint[] = [];
    for (let t = day0; t <= upto; t += H) { const v = value(metric, t, 'hour', {}) ?? 0; acc = peak ? Math.max(acc, v * f) : acc + v * f; out.push({ t, v: acc, s: 'valid' }); }
    return out;
  };
  const today = curve(TODAY, factor, through);
  const typical = Array.from({ length: 24 }, (_, h) => {
    const vals = [1, 2, 3, 4].map((w) => curve(TODAY - w * 7 * D, 1, TODAY - w * 7 * D + h * H).at(-1)?.v ?? 0);
    return { t: TODAY + h * H, v: vals.reduce((a, b) => a + b, 0) / vals.length, s: 'valid' as const };
  });
  const actual = today.at(-1)?.v ?? null;
  const expected = typical.find((p) => p.t === through)?.v ?? null;
  const endTypical = typical.at(-1)?.v ?? null;
  const ratio = actual && expected ? actual / expected : null;
  return {
    metric, label, unit, through, actual, expected, band: expected ? [expected * 0.94, expected * 1.06] : null,
    projected: endTypical && ratio ? [endTypical * ratio * 0.95, endTypical * ratio * 1.04] : null, today, typical,
    verdict: ratio == null ? 'unknown' : ratio < 0.94 ? 'behind' : ratio > 1.06 ? 'ahead' : 'on_track',
  };
}

function forecast(): Forecast {
  const now = new Date(NOW);
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const monthEnd = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const hist = points('DailyRevenue', 'day', monthStart - 30 * D, TODAY - D, {});
  const last = hist.filter((p) => p.v != null).slice(-28).map((p) => p.v!);
  const level = last.reduce((a, b) => a + b, 0) / Math.max(1, last.length);
  const fut: RbxPoint[] = [], bands: Forecast['bands'] = [];
  for (let t = TODAY - D, k = 1; t < monthEnd; t += D, k++) {
    const wk = WEEKDAY[new Date(t).getUTCDay()]! / 1.077;
    const v = level * wk * 1.01;
    fut.push({ t, v, s: 'projected' });
    const spread = 0.07 + k * 0.012;
    bands.push({ t, low: v * (1 - spread), high: v * (1 + spread) });
  }
  const mtd = hist.filter((p) => p.t >= monthStart && p.v != null).reduce((a, p) => a + p.v!, 0);
  const rest = fut.reduce((a, p) => a + (p.v ?? 0), 0);
  const restLo = bands.reduce((a, b) => a + b.low, 0), restHi = bands.reduce((a, b) => a + b.high, 0);
  return {
    metric: 'DailyRevenue', label: 'Revenue this month', unit: 'robux', monthToDate: mtd, projected: mtd + rest, interval: [mtd + restLo, mtd + restHi],
    points: [...hist, ...fut], bands, note: 'On pace for your best month yet: about 12% above November.',
  };
}

function releaseWatch(): ReleaseWatch {
  return {
    versionNumber: 143, shippedAt: NOW - 9 * H, hoursIn: 9, verdict: 'regressing', resemblesBad: { versionNumber: 142, similarity: 0.81 },
    checks: [
      { metric: 'ClientCrashRate15m', label: 'Phone crashes', unit: 'ratio', polarity: 'down', now: 0.024, before: 0.019, change: 0.26, status: 'bad' },
      { metric: 'ClientFpsP10', label: 'Phone FPS (worst 10%)', unit: 'fps', polarity: 'up', now: 22.1, before: 23.8, change: -0.07, status: 'watch' },
      { metric: 'PeakConcurrentPlayers', label: 'Players online', unit: 'users', polarity: 'up', now: 1_140, before: 1_120, change: 0.018, status: 'ok' },
      { metric: 'ItemMonetizationRevenue', label: 'Robux per hour', unit: 'robux', polarity: 'up', now: 2_380, before: 2_410, change: -0.012, status: 'ok' },
      { metric: 'ForwardD1Retention', label: 'Day-1 retention', unit: 'ratio', polarity: 'up', now: null, before: 0.181, change: null, status: 'pending' },
    ],
  };
}

const EXPERIMENTS: PriceExperiment[] = [{
  productKey: 'gp-vip', name: 'VIP Pass', changedAt: TODAY - 10 * D, priceBefore: 299, priceAfter: 399, unitsBefore: 210, unitsAfter: 185,
  revenueBefore: 62_790, revenueAfter: 73_815, elasticity: -0.36, verdict: 'keep', suggestedPrice: 449,
  note: 'Sales −12%, revenue +17.6%. Buyers barely flinched at the higher price.',
}, {
  productKey: 'dp-egg', name: 'Mystery Pet Egg', changedAt: TODAY - 2 * D, priceBefore: 99, priceAfter: 75, unitsBefore: 1_310, unitsAfter: null,
  revenueBefore: 129_690, revenueAfter: null, elasticity: null, verdict: 'too_early', suggestedPrice: null,
  note: 'Needs 5 more days of matched data before it can be read.',
}];

function seriesFor(q: SeriesQuery): RbxSeries[] {
  return q.metrics.flatMap((metric): RbxSeries[] => {
    const md = def(metric);
    if (!md) return [{ metric, granularity: q.granularity, dims: {}, points: [], availability: 'unsupported' as const }];
    if (!q.breakdown) return [{ metric, granularity: q.granularity, dims: q.filter ?? {}, points: points(metric, q.granularity, q.from, q.to, q.filter ?? {}), availability: 'ok' as const }];
    if (!md.breakdowns.includes(q.breakdown)) return [{ metric, granularity: q.granularity, dims: {}, points: [], availability: 'unsupported' as const, detail: `Roblox doesn’t break ${md.label} down by ${q.breakdown}.` }];
    const values = q.breakdown === 'Platform' ? Object.keys(PLATFORMS) : q.breakdown === 'AcquisitionSource' || q.breakdown === 'FirstPlayAcquisitionSource' ? Object.keys(SOURCES) : q.breakdown === 'Country' ? Object.keys(COUNTRIES)
      : q.breakdown === 'ProductKey' ? PRODUCTS.map((p) => p.key) : q.breakdown === 'UserO18Eligibility' ? ['Eligible', 'Ineligible'] : [];
    return values.map((v) => ({ metric, granularity: q.granularity, dims: { ...q.filter, [q.breakdown!]: v }, points: points(metric, q.granularity, q.from, q.to, { ...q.filter, [q.breakdown!]: v }), availability: 'ok' as const }));
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const mockBackend: RobloxBackend = {
  async catalog() { return { metrics: METRICS }; },
  async keyCheck(req) {
    await wait(1100);
    if (req.apiKey.trim().length < 8) return { ok: false, scopes: [], missing: [], error: 'invalid_key' };
    if (!req.universeId) return {
      ok: true, scopes: ['universe.analytics:read', 'universe.place:read', 'game-pass:read', 'developer-product:read'], missing: [],
      games: [
        { universeId: '3120884471', name: 'Pickaxe Tycoon', iconUrl: null, rootPlaceId: '8817200314', owner: 'group', ownerName: 'Sample Studio', visits: 4_210_000, playing: 1_140 },
        { universeId: '3120884472', name: 'Sky Golf', iconUrl: null, rootPlaceId: '8817200315', owner: 'group', ownerName: 'Sample Studio', visits: 88_000, playing: 32 },
        { universeId: '3120884473', name: 'Obby Lab', iconUrl: null, rootPlaceId: '8817200316', owner: 'user', ownerName: '', visits: 1_200, playing: 0 },
      ],
    };
    return {
      ok: true, name: 'Pickaxe Tycoon', iconUrl: null, rootPlaceId: '8817200314',
      scopes: ['universe.analytics:read', 'universe.place:read', 'game-pass:read'],
      missing: [{ scope: 'developer-product:read', unlocks: 'Names and prices for developer products' }],
    };
  },
  async games() { return { games }; },
  async createGame(req: CreateGameReq) {
    await wait(500);
    sync = { status: 'backfilling', lastSyncAt: null, nextSyncAt: null, progress: 0 };
    const g = game({ universeId: req.universeId, scope: req.scope, githubRepo: req.githubRepo ?? null, sync });
    games = [g];
    // Simulated backfill so the showcase and progress UI have something real to track.
    const t0 = Date.now();
    const tick = () => {
      const p = Math.min(1, (Date.now() - t0) / 26_000);
      sync = p < 1 ? { status: 'backfilling', lastSyncAt: null, nextSyncAt: null, progress: p } : { status: 'idle', lastSyncAt: Date.now(), nextSyncAt: Date.now() + 30 * 60_000 };
      games = games.map((x) => ({ ...x, sync }));
      if (p < 1) setTimeout(tick, 400);
    };
    tick();
    return g;
  },
  async updateGame(id: string, req: UpdateGameReq) {
    games = games.map((g) => g.id === id ? { ...g, ...('name' in req && req.name ? { name: req.name } : {}), githubRepo: req.githubRepo !== undefined ? req.githubRepo : g.githubRepo,
      taskDatabaseId: req.taskDatabaseId !== undefined ? req.taskDatabaseId : g.taskDatabaseId, scope: req.scope ?? g.scope, settings: { ...g.settings, ...req.settings },
      keyHint: req.apiKey ? req.apiKey.slice(-4) : g.keyHint } : g);
    return games.find((g) => g.id === id)!;
  },
  async deleteGame(id) { games = games.filter((g) => g.id !== id); },
  async sync() { sync = { ...sync, status: 'syncing' }; setTimeout(() => { sync = { status: 'idle', lastSyncAt: Date.now(), nextSyncAt: Date.now() + 30 * 60_000 }; }, 2500); return { sync }; },
  async overview(_id, range) { await wait(180); return overview(range); },
  async series(_id, q) { await wait(90); return { series: seriesFor(q), freshness: overview('7d').freshness }; },
  async insights(_id, status) { return { insights: insights().filter((i) => status === 'all' || i.status === 'open') }; },
  async patchInsight(id: string, p: InsightPatch) { insightState.set(id, { ...insightState.get(id), ...p }); return insights().find((i) => i.id === id)!; },
  async products(_id, range) {
    const span = RBX_RANGE_MS[range];
    const g: RbxGranularity = range === '24h' || range === '7d' ? 'hour' : 'day';
    const to = g === 'hour' ? THIS_HOUR + H : TODAY + D;
    const products: RbxProduct[] = PRODUCTS.map((p) => {
      const pts = points('ItemMonetizationRevenue', g, to - span, to, { ProductKey: p.key });
      const prev = points('ItemMonetizationRevenue', g, to - 2 * span, to - span, { ProductKey: p.key });
      const revenue = aggregate('ItemMonetizationRevenue', pts) ?? 0;
      const previousRevenue = aggregate('ItemMonetizationRevenue', prev) ?? 0;
      return { key: p.key, kind: p.kind, name: p.name, priceRobux: p.price, iconUrl: null, forSale: true, revenue, previousRevenue, share: null, points: pts };
    });
    const total = products.reduce((a, p) => a + (p.revenue ?? 0), 0);
    for (const p of products) p.share = total ? (p.revenue ?? 0) / total : null;
    products.sort((a, b) => (b.revenue ?? 0) - (a.revenue ?? 0));
    return { products, totalRevenue: total, availability: 'ok' };
  },
  async versions(_id, from, to) { return { versions: VERSIONS.filter((v) => v.createdAt >= from && v.createdAt < to) }; },
  async behavior(): Promise<BehaviorResult> {
    const steps = [['Spawned', 1], ['Started tutorial', 0.92], ['Picked up a pickaxe', 0.81], ['Mined first ore', 0.74], ['First sale', 0.51], ['First upgrade', 0.38], ['Joined a mine', 0.33]] as const;
    const n = 9800;
    return {
      funnels: [{ name: 'Onboarding', availability: 'ok', steps: steps.map(([name, r], i) => ({ step: i + 1, name, users: Math.round(n * r), completionRate: r, churnRate: i ? 1 - r / steps[i - 1]![1] : 0 })) }],
      customEvents: [
        { name: 'RebirthCompleted', count: 18_420, users: 6_210, points: points('X1', 'day', TODAY - 28 * D, TODAY, {}) },
        { name: 'PetHatched', count: 96_300, users: 21_800, points: points('X2', 'day', TODAY - 28 * D, TODAY, {}) },
        { name: 'ShopOpened', count: 141_000, users: 38_400, points: points('X3', 'day', TODAY - 28 * D, TODAY, {}) },
      ],
      economy: [
        { flow: 'source', sku: 'Mining', amount: 48_200_000, count: 2_100_000 }, { flow: 'source', sku: 'Daily reward', amount: 6_100_000, count: 61_000 },
        { flow: 'source', sku: 'Quests', amount: 9_800_000, count: 140_000 }, { flow: 'sink', sku: 'Upgrades', amount: 39_500_000, count: 820_000 },
        { flow: 'sink', sku: 'Pet eggs', amount: 12_900_000, count: 96_000 }, { flow: 'sink', sku: 'Rebirths', amount: 4_300_000, count: 18_400 },
      ],
      journeys: [(() => {
        const t = [['__entry__', 'Spawned', 1000], ['Spawned', 'Picked a pickaxe', 860], ['Picked a pickaxe', 'Mined first ore', 760], ['Mined first ore', 'Opened shop', 410], ['Mined first ore', 'Sold ore', 240], ['Opened shop', 'Bought upgrade', 180], ['Sold ore', 'Bought upgrade', 150], ['Bought upgrade', 'Joined a mine', 230]] as const;
        const inflow = new Map<string, number>(), out = new Map<string, number>();
        for (const [a, b, n] of t) { inflow.set(b, (inflow.get(b) ?? 0) + n); out.set(a, (out.get(a) ?? 0) + n); }
        const depth: Record<string, number> = { Spawned: 1, 'Picked a pickaxe': 2, 'Mined first ore': 3, 'Opened shop': 4, 'Sold ore': 4, 'Bought upgrade': 5, 'Joined a mine': 6 };
        return { name: 'FirstPlay', users: 1000, transitions: t.map(([from, to, users]) => ({ from, to, users })),
          nodes: [...inflow].map(([name, users]) => ({ name, depth: depth[name] ?? 9, users, next: out.get(name) ?? 0, dropOff: Math.max(0, users - (out.get(name) ?? 0)), dropRate: users ? Math.max(0, users - (out.get(name) ?? 0)) / users : null })) };
      })()],
      availability: { funnels: 'ok', customEvents: 'ok', economy: 'ok', journeys: 'ok' },
    };
  },
  async cohorts(_id, granularity): Promise<CohortGrid> {
    const rows = Array.from({ length: granularity === 'day' ? 14 : 10 }, (_, i) => {
      const step = granularity === 'day' ? D : 7 * D;
      const cohort = TODAY - (i + 2) * step;
      const di = dayIdx(cohort);
      const mobileHit = di >= V142 ? 0.84 : 1;
      const cols = granularity === 'day' ? 14 : 10;
      const values = Array.from({ length: cols }, (_, n) => {
        if (n === 0) return 1;
        if (cohort + n * step >= TODAY - D) return null;
        const base = granularity === 'day' ? 0.235 * Math.pow(n, -0.48) : 0.11 * Math.pow(n, -0.55);
        return Math.min(1, base * mobileHit * noise('coh' + i + ':' + n, 0.05));
      });
      return { cohort, size: Math.round(dau(di) * 0.31 * (granularity === 'week' ? 7 : 1)), values };
    });
    return { granularity, rows, availability: 'ok' };
  },
  async experiments() { await wait(120); return { experiments: EXPERIMENTS }; },
  async ads(): Promise<AdsResult> { await wait(160); return demoAds(); },
  async setAdState(_id, campaignId, state) {
    await wait(300);
    const c = demoAds().campaigns.find((x) => x.id === campaignId)!;
    adStates.set(campaignId, state);
    return { ...c, status: state, deliveryStatus: state === 'paused' ? 'NOT_SERVING' : 'SERVING' };
  },
  async digest() {
    return { gameId: 'demo', day: TODAY - D, headline: 'R$ 61.2K yesterday (+17%) · 12.4K players', lines: ['Golden Pickaxe led sales for the 6th day.', 'Mobile D1 retention is still down since v142.', 'Save failures are easing after Tuesday’s spike.'], topInsightIds: ['i-v142-mobile', 'i-ds-errors'] };
  },
};

export const DEMO_IDS = { V142, PICKAXE, ADS_START, TODAY };

// ── Ads (demo): one live campaign with good clicks, one finished campaign that brought leaky players. ──
const adStates = new Map<string, 'paused' | 'active'>();
function demoAds(): AdsResult {
  const H = 3600_000;
  const days = (from: number, to: number, f: (i: number) => number) => Array.from({ length: to - from }, (_, i) => ({ t: TODAY - (to - from - i) * D + (from - from), v: f(i), s: 'valid' as const }));
  const hourNow = Math.floor(Date.now() / H) * H;
  const hourly = (f: (i: number) => number) => Array.from({ length: 18 }, (_, i) => ({ t: hourNow - (18 - i) * H, v: f(i), s: 'valid' as const }));
  const live = adStates.get('demo-live') ?? 'active';
  const creative = (i: number, impressions: number, ctr: number, cpc: number) => ({
    id: 'ad' + i, name: 'Creative ' + (i + 1), impressions, clicks: Math.round(impressions * ctr), plays: null, d1: null,
    creativeAssetId: String(1000 + i), status: 'ACTIVE', reviewStatus: 'APPROVED', deliveryStatus: live === 'active' ? 'SERVING' : 'NOT_SERVING',
    spend: Math.round(impressions * ctr) * cpc, ctr, cpc,
  });
  return {
    availability: 'ok',
    detail: 'Complete UTC days. Roblox does not report plays here. D1 and first-day Robux are estimated from Sponsored Ads players.',
    balance: { amount: 0, currency: 'usd' },
    paymentStatus: 'READY', paymentStatusReason: null, outstandingBalance: 0,
    totals: { spend: 1648, plays: null, returningPlayers: 3120, costPerReturningPlayer: 0.53, robuxFromPlayers: 41200 },
    campaigns: [
      {
        id: 'demo-live', name: 'Winter Update Push', status: live, deliveryStatus: live === 'active' ? 'SERVING' : 'NOT_SERVING', deliveryStatusReasons: [],
        objective: 'PLAYS', startAt: TODAY - 3 * D, endAt: TODAY + 6 * D, budget: 600, budgetPeriod: 'total', currency: 'usd',
        spend: 212, impressions: 1_180_000, clicks: 61_300, plays: null, returningPlayers: 1460, robuxFromPlayers: 18_900, costPerReturningPlayer: 0.15,
        spendPoints: days(0, 3, (i) => 64 + i * 9), playPoints: [], clickPoints: days(0, 3, (i) => 19_000 + i * 2400), impressionPoints: [],
        hourly: { spend: hourly((i) => 2.6 + Math.sin(i / 3) * 0.5), clicks: hourly((i) => 780 + Math.sin(i / 3) * 140), impressions: hourly((i) => 14_500 + Math.sin(i / 3) * 2000) },
        targeting: { audienceType: 'ALL_PLAYERS', devices: ['PHONE', 'TABLET', 'COMPUTER'] }, paymentType: 'CREDIT_CARD', bidStrategy: 'AUTOMATED', durationInDays: 9,
        attribution: 'source_estimate',
        creatives: [creative(0, 640_000, 0.061, 0.0034), creative(1, 390_000, 0.048, 0.0037), creative(2, 150_000, 0.021, 0.0071)],
      },
      {
        id: 'demo-done', name: 'Launch Campaign', status: 'ended', deliveryStatus: 'NOT_SERVING', deliveryStatusReasons: ['COMPLETED'],
        objective: 'PLAYS', startAt: TODAY - 26 * D, endAt: TODAY - 21 * D, budget: 1500, budgetPeriod: 'total', currency: 'usd',
        spend: 1436, impressions: 6_900_000, clicks: 131_000, plays: null, returningPlayers: 1660, robuxFromPlayers: 22_300, costPerReturningPlayer: 0.87,
        spendPoints: days(0, 5, () => 287), playPoints: [], clickPoints: [], impressionPoints: [],
        targeting: { audienceType: 'ALL_PLAYERS', devices: ['TABLET'] }, paymentType: 'CREDIT_CARD', bidStrategy: 'AUTOMATED', durationInDays: 5,
        attribution: 'source_estimate',
        creatives: [creative(3, 4_100_000, 0.021, 0.011), creative(4, 2_800_000, 0.016, 0.012)],
      },
    ],
  };
}
