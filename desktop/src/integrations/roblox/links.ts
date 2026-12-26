// Monolith links: tasks from insights, GitHub releases on the timeline, before/after release impact.
import type { ID, PageRecord, PlaceVersion, RbxGame, RbxInsight } from '@monolith/shared';
import { keyBetween, markdownToEditor, newPage } from '@monolith/shared';
import { getState, mutateMany, selectRows } from '@/store';
import { fmt, pct } from './format';
import type { Marker } from './charts';

/** Databases that look like task trackers (have a status or done property), most recently edited first. */
export function taskDatabases(): PageRecord[] {
  const out: PageRecord[] = [];
  for (const r of getState().records.values()) {
    if (r.type !== 'page' || r.deleted || r.kind !== 'database' || !r.database) continue;
    if (r.database.properties.some((p) => p.role === 'status' || p.role === 'done')) out.push(r);
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

const SEVERITY_WORDS: Record<RbxInsight['severity'], RegExp> = {
  critical: /urgent|critical|p0|highest/i, high: /high|p1/i, medium: /medium|normal|p2/i, low: /low|p3/i,
};

function insightMarkdown(i: RbxInsight, game: RbxGame) {
  const lines = [
    `> ${i.summary}`,
    '',
    `**Game:** ${game.name} · **Confidence:** ${Math.round(i.confidence * 100)}%` + (i.affectedPlayers != null ? ` · **Players affected:** ~${fmt(i.affectedPlayers, 'users')}/day` : '') + (i.robuxImpact != null ? ` · **At stake:** ${fmt(i.robuxImpact, 'robux')}/week` : ''),
    '',
    '## Evidence',
    ...i.evidence.map((e) => `- ${e.label}: ${fmt(e.observed, e.unit)} (normally ${fmt(e.baseline, e.unit)}, ${pct(e.change)})`),
  ];
  if (i.segments.length) lines.push('', '## Where', ...i.segments.map((s) => `- ${s.value} (${s.dim}): ${Math.round(s.share * 100)}%`));
  if (i.actions.length) lines.push('', '## Next steps', ...i.actions.map((a) => `- [ ] ${a}`));
  if (i.caveats.length) lines.push('', '## Caveats', ...i.caveats.map((c) => `- ${c}`));
  lines.push('', `_Created from Monolith’s Roblox analytics (${new Date().toLocaleDateString()})._`);
  return lines.join('\n');
}

/** Create a task row for an insight in `db`. Returns the new row id. */
export async function createInsightTask(i: RbxInsight, game: RbxGame, db: PageRecord): Promise<ID> {
  const uid = getState().session?.user.id ?? 'local';
  const rows = selectRows(getState(), db.id);
  const props: PageRecord['props'] = {};
  const priority = db.database?.properties.find((p) => p.role === 'priority');
  const opt = priority?.options?.find((o) => SEVERITY_WORDS[i.severity].test(o.name));
  if (priority && opt) props[priority.id] = opt.id;
  const first = rows.reduce<string | null>((m, r) => (m === null || r.sortKey < m ? r.sortKey : m), null);
  const row = newPage({
    spaceId: db.spaceId, userId: uid, parentId: db.id, title: i.title, sortKey: keyBetween(null, first), props,
    content: markdownToEditor(insightMarkdown(i, game)) as PageRecord['content'],
  });
  await mutateMany([{ type: 'page', id: row.id, spaceId: row.spaceId, patch: row }]);
  return row.id;
}

/** Task databases with where they live, so same-named databases ("Tasks" in several spaces) can be told apart.
 *  Grouped by space (alphabetical), most recently edited first within a space. */
export function taskDatabaseChoices(): { db: PageRecord; space: string; parent: string | null }[] {
  const recs = getState().records;
  return taskDatabases().map((db) => {
    const sp = recs.get(db.spaceId);
    const parent = db.parentId ? recs.get(db.parentId) : undefined;
    return {
      db,
      space: sp && sp.type === 'space' ? sp.name || 'Untitled space' : 'Personal',
      parent: parent && parent.type === 'page' && !parent.deleted ? parent.title || 'Untitled' : null,
    };
  }).sort((a, b) => a.space.localeCompare(b.space) || b.db.updatedAt - a.db.updatedAt);
}

/** Status label of a linked task, if it still exists. */
export function taskStatus(id: ID | null | undefined): { title: string; status: string | null; done: boolean } | null {
  if (!id) return null;
  const row = getState().records.get(id);
  if (!row || row.type !== 'page' || row.deleted) return null;
  const db = row.parentId ? getState().records.get(row.parentId) : undefined;
  const props = db?.type === 'page' ? db.database?.properties ?? [] : [];
  const st = props.find((p) => p.role === 'status');
  const done = props.find((p) => p.role === 'done');
  const opt = st?.options?.find((o) => o.id === row.props[st.id]);
  return { title: row.title, status: opt?.name ?? null, done: done ? row.props[done.id] === true : /done|complete|shipped/i.test(opt?.name ?? '') };
}

// ── GitHub releases on the timeline ───────────────────────────────────────────
const ghCache = new Map<string, { at: number; markers: Marker[] }>();
export async function githubMarkers(repo: string | null): Promise<Marker[]> {
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return [];
  const hit = ghCache.get(repo);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.markers;
  try {
    const { api: gh } = await import('@/integrations/github/api');
    const [owner, name] = repo.split('/') as [string, string];
    const releases = await gh.releases(owner, name);
    const markers: Marker[] = releases.filter((r) => r.published_at).map((r) => ({
      t: Date.parse(r.published_at!), label: r.name || r.tag_name, sub: r.tag_name, kind: 'github' as const, id: 'gh' + r.id,
    }));
    ghCache.set(repo, { at: Date.now(), markers });
    return markers;
  } catch { return []; }
}

export const versionMarkers = (versions: PlaceVersion[]): Marker[] =>
  versions.map((v) => ({ t: v.createdAt, label: 'v' + v.versionNumber, sub: v.note ?? undefined, kind: 'roblox' as const, id: 'v' + v.versionNumber }));

export { beforeAfter } from './format';
