import { z } from 'zod';
import { RBX_RANGE_MS, type PlaceVersion, type RbxGame, type RbxSeries } from '@monolith/shared';
import { game, games, insights, state } from './store.ts';
import { overview, series, query, range, products, behavior, cohorts, adReport } from './read.ts';
import { metrics } from './catalog.ts';
import { day } from './fake.ts';
import { all } from '../db.ts';
import { snapshot, readable } from './adApi.ts';

const scoped = z.object({ gameId: z.string() }),
  ranged = range.extend(scoped.shape);
export const schemas = {
  roblox_games: z.object({}),
  roblox_catalog: scoped.partial(),
  roblox_slices: scoped,
  roblox_overview: ranged,
  roblox_insights: scoped.extend({ status: z.enum(['all', 'open']).optional() }),
  roblox_series: scoped.extend({ query }),
  roblox_products: ranged,
  roblox_experiments: scoped,
  roblox_behavior: ranged,
  roblox_cohorts: scoped.extend({ granularity: z.enum(['day', 'week']) }),
  roblox_versions: scoped.extend({ from: z.number().default(0), to: z.number().default(Date.now) }),
  roblox_digest: scoped,
  roblox_ads: ranged,
  roblox_ad_breakdown: ranged.extend({
    campaignId: z.string().optional(),
    dimension: z.enum(['Platform', 'OperatingSystem', 'AgeGroup', 'Gender', 'AdId']),
    metric: z.enum(['clicks', 'impressions', 'spend']),
  }),
};
const descriptions: Record<keyof typeof schemas, string> = {
  roblox_games: 'List visible connected games and sync state.',
  roblox_catalog: 'All metrics, units, dimensions, retention and granularities. Rates are fractions 0–1.',
  roblox_slices: 'Check stored dimensions, coverage, availability and reporting delay before querying series.',
  roblox_overview: 'Health, KPIs, forecast, insights and ads. Campaign D1 cost may be estimated.',
  roblox_insights:
    'Full findings with controls, chains, scenarios, caveats and contributions. Campaign outcomes may be estimates.',
  roblox_series:
    'Stored metric points with statuses and labels. Use UTC epoch ms, one breakdown and remaining dimensions as filters. Missing is not zero. Money in Robux unless USD.',
  roblox_products: 'Product prices, sales trends, revenue and share in Robux.',
  roblox_experiments: 'Observed price changes and estimates of their impact.',
  roblox_behavior: 'Funnels, journeys, events and economy flows. Rates are fractions.',
  roblox_cohorts: 'Retention by cohort age, fractions 0–1. Size estimated from New DAU.',
  roblox_versions: 'Published versions by UTC epoch millisecond interval.',
  roblox_digest: 'Latest daily summary and linked insights.',
  roblox_ads: 'Campaign delivery and billing in USD. source_estimate means D1 and Robux are spend-share estimates.',
  roblox_ad_breakdown:
    'Daily creative delivery or game-wide audience clicks and impressions. Spend in USD. No measured per-ad retention.',
};
export const robloxTools = Object.entries(schemas).map(([name, s]) => ({
  name,
  description: descriptions[name as keyof typeof schemas],
  inputSchema: z.toJSONSchema(s, { io: 'input' }),
}));
function capped(lines: RbxSeries[]) {
  return {
    truncated: lines.length > 20 || lines.some((l) => l.points.length > 400),
    series: lines.slice(0, 20).map((l) => ({ ...l, points: l.points.slice(-400) })),
  };
}
function slices(g: RbxGame) {
  const data = new Map<string, { first: number; last: number }>();
  for (const r of all<{ m: string; g: string; k: string; first: number; last: number }>(
    'SELECT m,g,k,min(t) AS first,max(t) AS last FROM rb_points WHERE game=? GROUP BY m,g,k',
    g.id,
  )) {
    const key = [r.m, r.g, ...Object.keys(JSON.parse(r.k)).sort()].join(':');
    const prior = data.get(key);
    data.set(key, { first: Math.min(prior?.first ?? Infinity, r.first), last: Math.max(prior?.last ?? 0, r.last) });
  }
  const reports = new Map(
    all<{ k: string; data: string }>("SELECT k,data FROM rb_state WHERE game=? AND k LIKE '%:%'", g.id).map((r) => [
      r.k,
      JSON.parse(r.data),
    ]),
  );
  return [...new Set([...data.keys(), ...reports.keys()])].flatMap((key) => {
    const [metric, granularity, ...dimensions] = key.split(':');
    if (!metrics.some((m) => m.id === metric) && !data.has(key)) return [];
    const r = reports.get(key);
    return [
      {
        metric,
        granularity,
        dimensions,
        availability: r?.availability ?? 'ok',
        first: data.get(key)?.first ?? null,
        last: data.get(key)?.last ?? null,
        delayMs: r?.delay ?? null,
      },
    ];
  });
}
export function readRoblox(u: string, name: string, args: unknown) {
  if (!Object.hasOwn(schemas, name)) throw Error('Unknown tool');
  if (name === 'roblox_games') return { games: games(u) };
  if (name === 'roblox_catalog') {
    const a = schemas.roblox_catalog.parse(args);
    if (a.gameId !== undefined) game(u, a.gameId);
    return metrics;
  }
  const g = game(u, scoped.parse(args).gameId);
  switch (name) {
    case 'roblox_slices':
      return slices(g);
    case 'roblox_products':
      return products(g, ranged.parse(args).range);
    case 'roblox_behavior':
      return behavior(g, ranged.parse(args).range);
    case 'roblox_experiments':
      return state(g.id, 'experiments', []);
    case 'roblox_digest':
      return state(g.id, 'digest', null);
    case 'roblox_cohorts':
      return cohorts(g, schemas.roblox_cohorts.parse(args).granularity);
    case 'roblox_versions': {
      const { from, to } = schemas.roblox_versions.parse(args);
      return state<PlaceVersion[]>(g.id, 'versions', []).filter((v) => v.createdAt >= from && v.createdAt < to);
    }
    case 'roblox_ads':
      return adReport(g, ranged.parse(args).range).result;
    case 'roblox_overview': {
      const r = ranged.parse(args).range,
        a = adReport(g, r).result;
      return {
        ...overview(g, r),
        ads: {
          availability: a.availability,
          activeCampaign: a.campaigns.find((c) => c.deliveryStatus === 'SERVING')?.name ?? null,
          spend: a.totals.spend,
          costPerReturningPlayer: a.totals.costPerReturningPlayer,
          billingWarnings: a.billing.filter((b) => b.paymentStatus === 'ACTION_REQUIRED' || b.credit === 0),
        },
      };
    }
    case 'roblox_series': {
      const q = schemas.roblox_series.parse(args).query;
      if ((q.breakdown === 'PlaceVersion' || q.filter?.PlaceVersion) && q.filter?.Place === g.rootPlaceId)
        delete q.filter.Place;
      const result = series(g, q, true);
      return { ...result, ...capped(result.series) };
    }
    case 'roblox_ad_breakdown': {
      const { campaignId, range, metric, dimension } = schemas.roblox_ad_breakdown.parse(args);
      if (!readable(g)) return { availability: 'no_permission', ...capped([]) };
      const campaign = snapshot(g).campaigns.find((x) => x.id === campaignId);
      if (campaignId !== undefined && !campaign) throw Error('Unknown campaign');
      if (dimension !== 'AdId' && (campaign || metric === 'spend'))
        return { availability: 'unsupported', ...capped([]) };
      const m = 'SponsoredAds' + { clicks: 'Clicks', impressions: 'Impressions', spend: 'SpendUsd' }[metric];
      const result = series(
        g,
        { metrics: [m], granularity: 'day', breakdown: dimension, from: day() - RBX_RANGE_MS[range], to: day() },
        true,
      );
      return capped(result.series.filter((l) => !campaign || campaign.ads.some((a) => a.id === l.dims.AdId)));
    }
    case 'roblox_insights':
      return { insights: insights(g.id, schemas.roblox_insights.parse(args).status !== 'all') };
  }
}
