import { z } from 'zod';
import { game, games, insights } from './store.ts';
import { overview, series, query, range } from './read.ts';
export const schemas = {
  roblox_games: z.object({}),
  roblox_overview: range.extend({ gameId: z.string() }),
  roblox_insights: z.object({ gameId: z.string(), status: z.enum(['all', 'open']).optional() }),
  roblox_series: z.object({ gameId: z.string(), query }),
};
export const robloxTools = Object.entries(schemas).map(([name, s]) => ({
  name,
  description: 'Read Roblox ' + name.slice(7) + ' from synced analytics. Times in UTC epoch milliseconds.',
  inputSchema: z.toJSONSchema(s, { io: 'input' }),
}));
export function readRoblox(u: string, name: string, args: unknown) {
  switch (name) {
    case 'roblox_games':
      return { games: games(u) };
    case 'roblox_overview': {
      const a = schemas.roblox_overview.parse(args);
      return overview(game(u, a.gameId), a.range);
    }
    case 'roblox_series': {
      const a = schemas.roblox_series.parse(args);
      return series(game(u, a.gameId), a.query);
    }
    case 'roblox_insights': {
      const a = schemas.roblox_insights.parse(args);
      return { insights: insights(game(u, a.gameId).id, a.status !== 'all') };
    }
    default:
      throw Error('Unknown tool');
  }
}
