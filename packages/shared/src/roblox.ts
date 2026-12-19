// Roblox analytics: the contract between the server (server/src/roblox/**) and the desktop view
// (desktop/src/integrations/roblox/**). Both sides import these types; change them in one place.
//
// Trust rules (both sides):
// - A number is a measurement. `null` is "no measurement" and always carries a reason (PointStatus /
//   Availability). Never coerce a missing value to 0, and never show 0 for a missing value.
// - Roblox marks some points Projected or NotStatisticallySignificant; keep that flag end to end.
// - Times are epoch milliseconds, UTC. Daily buckets start at 00:00 UTC (Roblox aligns buckets to UTC).

/** Roblox Analytics Query API granularities we store. `none` = one aggregate over the whole range. */
export type RbxGranularity = 'minute' | 'halfHour' | 'hour' | 'day' | 'week' | 'month' | 'none';

/** Why a point has (or lacks) a value. */
export type PointStatus =
  | 'valid'          // Roblox reported it
  | 'projected'      // Roblox's estimate for an incomplete bucket
  | 'insignificant'  // Roblox flagged NotStatisticallySignificant (small sample)
  | 'pending'        // bucket too recent: Roblox hasn't reported it yet (normal reporting delay)
  | 'missing';       // Roblox returned nothing for a bucket it should have (gap)

export interface RbxPoint {
  /** Bucket start (epoch ms, UTC). For granularity 'none', the range start. */
  t: number;
  v: number | null;
  s: PointStatus;
}

/** Whether a metric can be shown at all for this game, and if not, why. */
export type Availability =
  | 'ok'
  | 'syncing'           // first sync not finished
  | 'not_instrumented'  // needs in-game AnalyticsService calls (funnels, custom events, economy, journeys)
  | 'not_eligible'      // Roblox withholds it (e.g. too few players, feature not enabled for the experience)
  | 'no_permission'     // the API key lacks the scope
  | 'unsupported'       // Roblox doesn't offer it for this game/metric/breakdown
  | 'error';            // last fetch failed; `detail` says why

export type MetricUnit = 'robux' | 'usd' | 'count' | 'users' | 'percent' | 'ratio' | 'minutes' | 'seconds' | 'hours' | 'fps' | 'bytes' | 'ms';

/** Which way is good. Drives colors/wording on the frontend and severity on the server. */
export type Polarity = 'up' | 'down' | 'neutral';

export type MetricGroup =
  | 'monetization' | 'engagement' | 'retention' | 'acquisition' | 'recommendation' | 'thumbnails'
  | 'behavior' | 'economy' | 'performance' | 'datastores' | 'safety' | 'ads';

/** Server-provided catalog entry. The server owns the list (it mirrors what Roblox actually supports). */
export interface MetricDef {
  /** Roblox metric name, e.g. 'DailyRevenue', 'ForwardD1Retention', 'ClientFpsP50'. */
  id: string;
  label: string;
  description: string;
  group: MetricGroup;
  unit: MetricUnit;
  polarity: Polarity;
  granularities: RbxGranularity[];
  /** Breakdown dimensions Roblox accepts for this metric, e.g. ['Platform', 'Country']. */
  breakdowns: string[];
  /** How far back Roblox keeps it (days). */
  retentionDays: number;
  /** Needs in-game instrumentation (AnalyticsService) to have data. */
  needsInstrumentation?: boolean;
  /** Typical reporting delay before a bucket becomes final (ms), measured by the server. */
  typicalDelayMs?: number;
}

export interface RbxSeries {
  metric: string;
  granularity: RbxGranularity;
  /** Breakdown dimension values for this series, e.g. { Platform: 'Mobile' }. Empty = total. */
  dims: Record<string, string>;
  points: RbxPoint[];
  availability: Availability;
  detail?: string;
}

/** Bulk read of stored data. One request, many series. */
export interface SeriesQuery {
  metrics: string[];
  granularity: RbxGranularity;
  from: number;
  to: number;
  /** Optional single breakdown dimension (e.g. 'Platform'); the server returns one series per value (top 12 + 'Other'). */
  breakdown?: string;
  /** Optional filter, e.g. { Platform: 'Mobile' }. */
  filter?: Record<string, string>;
}
export interface SeriesResult { series: RbxSeries[]; freshness: Freshness }

// ── Games ────────────────────────────────────────────────────────────────────

/** Who can see a connected game: just you, or a workspace (members read; owners/admins manage). */
export type RbxScope = `user:${string}` | `ws:${string}`;

export interface RbxGame {
  id: string;
  universeId: string;
  /** Root place, used for links and place versions. */
  rootPlaceId: string | null;
  name: string;
  /** Roblox icon URL (rbxcdn), or null. */
  iconUrl: string | null;
  scope: RbxScope;
  createdBy: string;
  createdAt: number;
  /** Last 4 chars of the API key so people can tell keys apart. The key itself never leaves the server. */
  keyHint: string;
  /** Scopes the key was found to have when last checked. */
  keyScopes: string[];
  /** Optional GitHub repo ("owner/repo") whose releases are drawn on the timeline. */
  githubRepo: string | null;
  /** Database (page id) where "Create task" puts tasks by default. */
  taskDatabaseId: string | null;
  settings: RbxGameSettings;
  sync: SyncState;
  /** Can the current user change the key/settings or delete the game. */
  canManage: boolean;
}

export interface RbxGameSettings {
  /** Notify on new high-priority insights. */
  notifyInsights: boolean;
  /** Daily digest notification (sent at digestHourUtc). */
  dailyDigest: boolean;
  digestHourUtc: number;
  /** Hourly "sales" notification when realtime revenue in the last hour is above this (Robux). null = off. */
  salesPingMinRobux: number | null;
  /** Celebrate milestones (records, round numbers). */
  milestones: boolean;
}

export interface SyncState {
  status: 'idle' | 'syncing' | 'backfilling' | 'error' | 'key_invalid';
  lastSyncAt: number | null;
  nextSyncAt: number | null;
  /** 0..1 during the first backfill. */
  progress?: number;
  error?: string;
}

export interface Freshness {
  /** Latest bucket Roblox has finalized for daily metrics / hourly metrics. */
  dailyThrough: number | null;
  hourlyThrough: number | null;
  lastSyncAt: number | null;
}

export interface CreateGameReq {
  universeId: string;
  apiKey: string;
  scope: RbxScope;
  githubRepo?: string | null;
}
export interface UpdateGameReq {
  apiKey?: string;
  scope?: RbxScope;
  name?: string;
  githubRepo?: string | null;
  taskDatabaseId?: string | null;
  settings?: Partial<RbxGameSettings>;
}
/** POST /roblox/key-check: validate a key before saving. */
/** Without `universeId`, the server lists every game the key can read (`games`). */
export interface KeyCheckReq { universeId?: string; apiKey: string }

/** A game the key can read analytics for (from key discovery). */
export interface KeyGame {
  universeId: string;
  name: string;
  iconUrl: string | null;
  rootPlaceId: string | null;
  owner: 'user' | 'group';
  ownerName: string;
  visits: number | null;
  playing: number | null;
}
export interface KeyCheckRes {
  ok: boolean;
  name?: string;
  iconUrl?: string | null;
  rootPlaceId?: string | null;
  /** Scopes present (e.g. 'universe.analytics:read', 'game-pass:read', 'developer-product:read', 'universe.place:read'). */
  scopes: string[];
  /** Scopes we'd like but the key lacks, with what each unlocks. */
  missing: { scope: string; unlocks: string }[];
  error?: 'invalid_key' | 'wrong_universe' | 'no_analytics_scope' | 'roblox_unavailable' | 'no_games' | string;
  /** Discovery mode (no universeId): the games this key can read, most visited first. */
  games?: KeyGame[];
}

// ── Overview: the "how is my game doing" screen in one request ──────────────

export type RbxRange = '24h' | '7d' | '28d' | '90d' | '365d';

export interface Kpi {
  metric: string;
  label: string;
  unit: MetricUnit;
  polarity: Polarity;
  /** Value over the selected range (sum or average as appropriate for the metric). */
  value: number | null;
  /** Same-length previous period. */
  previous: number | null;
  /** Relative change (0.12 = +12%); null if either side is missing. */
  change: number | null;
  /** Is the change outside normal variation for this game (server's baseline test)? */
  significant: boolean;
  /** Typical range from the baseline (for "normal band" rendering). */
  band: { low: number; high: number } | null;
  spark: RbxPoint[];
  availability: Availability;
  detail?: string;
}

/** 0–100 composite with its parts, so the frontend can explain the number. */
export interface HealthScore {
  score: number | null;
  /** vs. the game's own 28-day baseline: -1..1 per component. */
  components: { key: 'growth' | 'retention' | 'monetization' | 'stability' | 'acquisition'; label: string; value: number | null; weight: number; note: string }[];
  /** One sentence, plain English. */
  headline: string;
  trend: 'improving' | 'worsening' | 'stable' | 'unknown';
}

export interface RbxOverview {
  game: RbxGame;
  range: RbxRange;
  health: HealthScore;
  kpis: Kpi[];
  /** Highest-priority open insights (already ranked), max 8. */
  attention: RbxInsight[];
  /** Recent good news (milestones, records, positive insights), max 6. */
  wins: RbxInsight[];
  /** Release markers in range (Roblox place versions). GitHub releases are added by the desktop. */
  versions: PlaceVersion[];
  freshness: Freshness;
  // ── v2 (optional) ──
  pacing?: Pacing[];
  forecast?: Forecast | null;
  releaseWatch?: ReleaseWatch | null;
}

// ── Insights: the attention system ───────────────────────────────────────────

export type InsightSeverity = 'critical' | 'high' | 'medium' | 'low';
export type InsightTone = 'problem' | 'opportunity' | 'win' | 'info';
export type InsightStatus = 'open' | 'snoozed' | 'dismissed' | 'resolved';
export type InsightCategory = 'monetization' | 'engagement' | 'retention' | 'acquisition' | 'behavior' | 'performance' | 'release' | 'milestone';

/** One piece of evidence: a metric slice compared against its baseline. */
export interface Evidence {
  metric: string;
  label: string;
  unit: MetricUnit;
  dims?: Record<string, string>;
  /** What we observed vs. what was normal. */
  observed: number | null;
  baseline: number | null;
  change: number | null;
  /** The chart behind it: the frontend renders these points, with the baseline band if present. */
  points: RbxPoint[];
  granularity: RbxGranularity;
  band?: { low: number; high: number } | null;
  /** Where the anomaly window starts/ends (shaded on the chart). */
  window?: { from: number; to: number };
}

export interface RbxInsight {
  id: string;
  gameId: string;
  /** Stable key for the underlying condition (same condition → same fingerprint → updates, not duplicates). */
  fingerprint: string;
  /** Rule that produced it, e.g. 'revenue.arppu_driven', 'retention.d1_drop_after_release'. */
  rule: string;
  category: InsightCategory;
  tone: InsightTone;
  severity: InsightSeverity;
  /** Short, specific: "Mobile D1 retention fell to 18% after v142". */
  title: string;
  /** 1–3 sentences: what happened, why it matters, how sure we are. */
  summary: string;
  /** 0..1 */
  confidence: number;
  /** Estimated players affected (per day) and/or Robux at stake (per week); null if unknown. */
  affectedPlayers: number | null;
  robuxImpact: number | null;
  trend: 'worsening' | 'improving' | 'stable' | 'new';
  /** Ranking score the server sorted by (higher first). */
  priority: number;
  evidence: Evidence[];
  /** Segments where it's concentrated, e.g. [{ dim: 'Platform', value: 'Mobile', share: 0.82 }]. */
  segments: { dim: string; value: string; share: number }[];
  /** Concrete next steps, most useful first. */
  actions: string[];
  /** Honest limits: "Correlation only: v142 shipped the same day.", "Small sample (n≈140)". */
  caveats: string[];
  /** Release this coincides with, if any. */
  versionNumber?: number | null;
  /** Other insights folded into this one. */
  related: { id: string; title: string }[];
  firstSeenAt: number;
  lastSeenAt: number;
  status: InsightStatus;
  snoozedUntil?: number | null;
  /** Task created from it (page id), if any. */
  taskId?: string | null;
  // ── v2 reasoning (all optional; the frontend renders whatever is present) ──
  /** The causal story, in order: what changed → mechanism → who → what it cost. */
  chain?: CausalStep[];
  /** Difference-in-differences against an unaffected comparison group (e.g. Phone vs Computer around a release). */
  control?: ControlTest | null;
  /** Impact as a range (low, high), not a point guess. */
  impactRange?: { robuxPerWeek?: [number, number] | null; playersPerDay?: [number, number] | null } | null;
  /** Root-cause search: which segments explain the change, as shares of the total change (sum ≤ 1). */
  explainedBy?: { dim: string; value: string; share: number; change: number | null }[];
  /** Metrics that moved together in the same window (candidate mechanisms), strongest first. */
  coMoving?: { metric: string; label: string; change: number | null; lagDays: number; strength: number }[];
  /** "If you fix this" sizing. */
  whatIf?: WhatIf | null;
}

export interface CausalStep {
  kind: 'trigger' | 'mechanism' | 'effect' | 'segment' | 'money' | 'control';
  /** Short: "v142 shipped", "Phone crashes 3.2×", "Phone D1 −6 pts", "−R$ 18–24K / week". */
  label: string;
  detail?: string;
  metric?: string;
  change?: number | null;
  /** How strongly this step follows from the previous one (0..1). */
  strength?: number;
}

export interface ControlTest {
  treatedLabel: string;   // "Phone"
  controlLabel: string;   // "Computer"
  metric: string;
  unit: MetricUnit;
  /** Daily points for both groups over the comparison window; `at` marks the event (release). */
  treated: RbxPoint[];
  control: RbxPoint[];
  at: number;
  /** Effect after removing what the control group did anyway (same unit as metric; ratio units in 0..1). */
  effect: number | null;
  /** 90% interval on the effect. */
  interval: [number, number] | null;
  /** Placebo check: share of pre-period placebo dates with an effect this large (lower is better). */
  placeboRate: number | null;
  verdict: 'likely_causal' | 'plausible' | 'inconclusive';
  /** Other events in the same window that could explain it (ad campaign start, price change, another release, platform-wide dip). Any present caps the verdict at 'plausible'. */
  confounders?: { label: string; at: number }[];
  /** Did the cause come first? False when the change started before the trigger. */
  timingOk?: boolean;
}

export interface WhatIf {
  /** "Bring the First sale step back to your best week (74% → 63%)" */
  label: string;
  assumption: string;
  playersPerDay?: [number, number] | null;
  robuxPerWeek?: [number, number] | null;
}

/** Today so far vs what a normal day of this weekday looks like at this hour (from hourly history). */
export interface Pacing {
  metric: string;          // 'ItemMonetizationRevenue' or 'PeakConcurrentPlayers'
  label: string;
  unit: MetricUnit;
  through: number;         // last reported hour (epoch ms)
  actual: number | null;   // cumulative so far today (or peak so far)
  expected: number | null; // expected by this hour
  band: [number, number] | null;
  /** Projected end of day, with range. */
  projected: [number, number] | null;
  /** Cumulative curves: today vs the typical same-weekday curve. */
  today: RbxPoint[];
  typical: RbxPoint[];
  verdict: 'ahead' | 'on_track' | 'behind' | 'unknown';
}

export interface Forecast {
  metric: string;          // 'DailyRevenue'
  label: string;
  unit: MetricUnit;
  /** Month to date (actual) and projected month total with 80% interval. */
  monthToDate: number | null;
  projected: number | null;
  interval: [number, number] | null;
  /** History + forecast points; forecast points carry s = 'projected' and the band. */
  points: RbxPoint[];
  bands: { t: number; low: number; high: number }[];
  /** Plain-English note: "On pace for your best month (+12% vs November)". */
  note: string;
}

/** Live watch on the newest release: hourly crash/FPS/CCU/spend vs the previous version, same hours. */
export interface ReleaseWatch {
  versionNumber: number;
  shippedAt: number;
  hoursIn: number;
  verdict: 'healthy' | 'watch' | 'regressing' | 'too_early';
  /** Similarity to past releases that later proved bad (0..1), with which one. */
  resemblesBad: { versionNumber: number; similarity: number } | null;
  checks: { metric: string; label: string; unit: MetricUnit; polarity: Polarity; now: number | null; before: number | null; change: number | null; status: 'ok' | 'watch' | 'bad' | 'pending' }[];
}

/** A price change on a pass/product, read as a natural experiment. */
export interface PriceExperiment {
  productKey: string;
  name: string;
  changedAt: number;
  priceBefore: number;
  priceAfter: number;
  /** Units/day and revenue/day, same-weekday-matched windows before and after. */
  unitsBefore: number | null; unitsAfter: number | null;
  revenueBefore: number | null; revenueAfter: number | null;
  /** Price elasticity of demand (Δunits% / Δprice%). */
  elasticity: number | null;
  verdict: 'keep' | 'revert' | 'too_early' | 'inconclusive';
  note: string;
  /** Revenue-maximising price estimate from the observed elasticity, if credible. */
  suggestedPrice: number | null;
}

export interface InsightPatch {
  status?: InsightStatus;
  snoozedUntil?: number | null;
  taskId?: string | null;
}

// ── Game metadata ────────────────────────────────────────────────────────────

export interface PlaceVersion {
  placeId: string;
  versionNumber: number;
  createdAt: number;
  /** Optional label (from Roblox or the user). */
  note?: string | null;
}

export type ProductKind = 'gamePass' | 'developerProduct' | 'subscription' | 'privateServer' | 'other';

export interface RbxProduct {
  /** ProductKey as Roblox reports it in ItemMonetizationRevenue (or the pass/product id). */
  key: string;
  kind: ProductKind;
  name: string;
  priceRobux: number | null;
  iconUrl: string | null;
  forSale: boolean | null;
  /** Revenue in the selected range, and the previous range. */
  revenue: number | null;
  previousRevenue: number | null;
  /** Share of total item revenue in range (0..1). */
  share: number | null;
  /** Hourly revenue points for the range (sparkline). */
  points: RbxPoint[];
}
export interface ProductsResult { products: RbxProduct[]; totalRevenue: number | null; availability: Availability; detail?: string }

// ── Behavior (needs in-game AnalyticsService instrumentation) ───────────────

export interface FunnelStepStat { step: number; name: string; users: number | null; completionRate: number | null; churnRate: number | null }
export interface FunnelStat { name: string; steps: FunnelStepStat[]; availability: Availability }
/** A Roblox journey as a path graph: who reached each step, where they went next, where they stopped. */
export interface JourneyStat {
  name: string;
  /** Players who entered the journey in the window. */
  users: number | null;
  /** Steps in path order (depth from the start), excluding the synthetic entry. */
  nodes: { name: string; depth: number; users: number; next: number; dropOff: number; dropRate: number | null }[];
  transitions: { from: string; to: string; users: number }[];
}
export interface BehaviorResult {
  journeys?: JourneyStat[];
  funnels: FunnelStat[];
  customEvents: { name: string; count: number | null; users: number | null; points: RbxPoint[] }[];
  economy: { flow: 'source' | 'sink'; sku: string; amount: number | null; count: number | null }[];
  availability: { funnels: Availability; customEvents: Availability; economy: Availability; journeys?: Availability };
}

// ── Cohorts ──────────────────────────────────────────────────────────────────

/** DailyCohortRetention / WeeklyCohortRetention as a triangle: rows = cohort start, cols = day/week n. */
export interface CohortGrid {
  granularity: 'day' | 'week';
  rows: { cohort: number; size: number | null; values: (number | null)[] }[];
  availability: Availability;
}

// ── Ads (Roblox Ads API, beta) ───────────────────────────────────────────────

export type AdCampaignStatus = 'active' | 'paused' | 'scheduled' | 'ended' | 'rejected' | 'draft' | 'unknown';

/** One ad campaign for a game, with Roblox's own delivery numbers and Monolith's after-the-click quality. */
export interface AdCampaign {
  id: string;
  name: string;
  status: AdCampaignStatus;
  /** Roblox's objective / placement wording, as reported. */
  objective: string | null;
  startAt: number | null;
  endAt: number | null;
  /** Daily or total budget as Roblox reports it (USD or Robux, see `currency`). */
  budget: number | null;
  budgetPeriod: 'daily' | 'total' | null;
  currency: 'usd' | 'robux' | null;
  /** Delivery in the selected range (Roblox's numbers). */
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  plays: number | null;
  /** After the click (Monolith's numbers, from analytics): players who came back the next day, and what they spent. */
  returningPlayers: number | null;
  /** Robux spent by players this campaign brought, in range. */
  robuxFromPlayers: number | null;
  /** spend / returningPlayers. */
  costPerReturningPlayer: number | null;
  /** Daily points for charts: spend and plays. */
  spendPoints: RbxPoint[];
  playPoints: RbxPoint[];
  creatives: {
    id: string; name: string; impressions: number | null; clicks: number | null; plays: number | null; d1: number | null;
    creativeAssetId?: string; status?: string; reviewStatus?: string; deliveryStatus?: string;
    spend?: number | null; ctr?: number | null; cpc?: number | null;
  }[];
  /** Roblox's own delivery state: SERVING / NOT_SERVING (+ reasons such as COMPLETED), IN_REVIEW, REJECTED. */
  deliveryStatus?: string;
  deliveryStatusReasons?: string[];
  targeting?: Record<string, unknown>;
  paymentType?: string;
  bidStrategy?: string | null;
  durationInDays?: number | null;
  clickPoints?: RbxPoint[];
  impressionPoints?: RbxPoint[];
  /** Last 48 h, only while serving. */
  hourly?: { spend: RbxPoint[]; clicks: RbxPoint[]; impressions?: RbxPoint[] };
  /** How confident the after-the-click numbers are: Roblox attributes plays to campaigns; retention per campaign may be estimated from the ads source. */
  attribution: 'campaign' | 'source_estimate' | 'unavailable';
}

export interface AdsResult {
  availability: Availability;
  detail?: string;
  /** Ad credit / billing summary when the key has ad.billing:read. */
  balance: { amount: number; currency: 'usd' | 'robux' } | null;
  campaigns: AdCampaign[];
  /** Billing account health, e.g. ACTION_REQUIRED / NO_PAYMENT_METHOD. */
  paymentStatus?: string | null;
  paymentStatusReason?: string | null;
  outstandingBalance?: number | null;
  totals: { spend: number | null; plays: number | null; returningPlayers: number | null; costPerReturningPlayer: number | null; robuxFromPlayers: number | null };
}

/** POST /roblox/games/:id/ads/:campaignId/state — only pause/resume; never creates or raises spend. */
export interface AdStateReq { state: 'paused' | 'active'; confirm: true }

// ── Digest (daily notification + the desktop "Since you were away" strip) ────

export interface RbxDigest {
  gameId: string;
  /** The UTC day it covers. */
  day: number;
  headline: string;
  lines: string[];
  topInsightIds: string[];
}

// ── Live push (WS message on /sync/ws, t = 'roblox') ─────────────────────────

export type RbxPush =
  | { t: 'roblox'; kind: 'sync'; gameId: string; sync: SyncState }
  | { t: 'roblox'; kind: 'insights'; gameId: string }; // new/changed insights: refetch

// ── REST routes (all under the session's server, bearer auth) ────────────────
// GET    /roblox/catalog                                  → { metrics: MetricDef[] }
// POST   /roblox/key-check            KeyCheckReq         → KeyCheckRes
// GET    /roblox/games                                    → { games: RbxGame[] }
// POST   /roblox/games                CreateGameReq       → RbxGame
// PATCH  /roblox/games/:id            UpdateGameReq       → RbxGame
// DELETE /roblox/games/:id                                → { ok: true }
// POST   /roblox/games/:id/sync                           → { sync: SyncState }
// GET    /roblox/games/:id/overview?range=RbxRange        → RbxOverview
// POST   /roblox/games/:id/series     SeriesQuery         → SeriesResult
// GET    /roblox/games/:id/insights?status=open|all       → { insights: RbxInsight[] }
// PATCH  /roblox/insights/:id         InsightPatch        → RbxInsight
// GET    /roblox/games/:id/products?range=RbxRange        → ProductsResult
// GET    /roblox/games/:id/versions?from&to               → { versions: PlaceVersion[] }
// GET    /roblox/games/:id/behavior?range=RbxRange        → BehaviorResult
// GET    /roblox/games/:id/cohorts?granularity=day|week   → CohortGrid
// GET    /roblox/games/:id/digest                         → RbxDigest | null
// GET    /roblox/games/:id/experiments                    → { experiments: PriceExperiment[] }
// GET    /roblox/games/:id/ads?range=RbxRange             → AdsResult
// POST   /roblox/games/:id/ads/:campaignId/state AdStateReq → AdCampaign (managers only; resume requires confirm)
//
// Errors: { error: code } with HTTP status; codes include 'not_found', 'forbidden', 'invalid_key',
// 'roblox_unavailable', 'rate_limited' (with retryAfter seconds).

export const RBX_RANGE_MS: Record<RbxRange, number> = {
  '24h': 24 * 3600_000,
  '7d': 7 * 86_400_000,
  '28d': 28 * 86_400_000,
  '90d': 90 * 86_400_000,
  '365d': 365 * 86_400_000,
};

export const RBX_DEFAULT_SETTINGS: RbxGameSettings = {
  notifyInsights: true,
  dailyDigest: true,
  digestHourUtc: 14,
  salesPingMinRobux: null,
  milestones: true,
};
