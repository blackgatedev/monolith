// ─────────────────────────────────────────────────────────────────────────────
// Moving / copying page subtrees between spaces. Pure helpers shared by the server (true cloud→cloud
// moves), the desktop (local↔cloud copies, duplicate) and both MCP hosts. See protocol.ts "Page moves".
// ─────────────────────────────────────────────────────────────────────────────
import type { ID, PageRecord } from './types';

/** Root first, then every descendant (sub-pages, databases and their rows), breadth-first. Cycle-safe. */
export function pageSubtree<T extends { id: ID; parentId?: ID | null }>(rootId: ID, pages: Iterable<T>): T[] {
  const byParent = new Map<ID, T[]>();
  let root: T | undefined;
  for (const p of pages) {
    if (p.id === rootId) root = p;
    if (!p.parentId) continue;
    const arr = byParent.get(p.parentId);
    if (arr) arr.push(p); else byParent.set(p.parentId, [p]);
  }
  if (!root) return [];
  const out: T[] = [root];
  const seen = new Set<ID>([rootId]);
  for (let i = 0; i < out.length; i++) {
    for (const c of byParent.get(out[i]!.id) ?? []) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      out.push(c);
    }
  }
  return out;
}

function walk(v: unknown, fn: (o: Record<string, unknown>) => void) {
  if (Array.isArray(v)) { for (const x of v) walk(x, fn); return; }
  if (!v || typeof v !== 'object') return;
  const o = v as Record<string, unknown>;
  fn(o);
  for (const k of Object.keys(o)) walk(o[k], fn);
}

/**
 * Candidate asset ids a page references: every `assetId` (body images/files, image icon/banner, row templates)
 * plus string values of row props (a `files` property holds asset ids). Callers keep the ids that are
 * actually asset records.
 */
export function assetRefsOf(page: Pick<PageRecord, 'content' | 'icon' | 'banner' | 'props' | 'database'>, body: unknown = page.content): Set<ID> {
  const out = new Set<ID>();
  const take = (o: Record<string, unknown>) => { if (typeof o.assetId === 'string' && o.assetId) out.add(o.assetId); };
  walk(body, take);
  walk(page.icon, take);
  walk(page.banner, take);
  walk(page.database, take);
  for (const v of Object.values(page.props ?? {})) {
    if (typeof v === 'string') out.add(v);
    else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string') out.add(x);
  }
  return out;
}

const mapId = (m: Map<ID, ID>, v: unknown) => (typeof v === 'string' && m.has(v) ? m.get(v)! : v);

/** A body (PM JSON) with page mentions / database embeds and asset references remapped. Returns a copy. */
export function remapBody(body: unknown, pages: Map<ID, ID>, assets: Map<ID, ID>): unknown {
  if (!body || typeof body !== 'object') return body;
  const c = JSON.parse(JSON.stringify(body)) as unknown;
  walk(c, (o) => {
    if ('assetId' in o) o.assetId = mapId(assets, o.assetId);
    const attrs = o.attrs as Record<string, unknown> | undefined;
    if (attrs && typeof attrs === 'object') {
      if (o.type === 'pageMention') attrs.id = mapId(pages, attrs.id);
      if (o.type === 'databaseEmbed') attrs.pageId = mapId(pages, attrs.pageId);
    }
  });
  return c;
}

/**
 * Deep copy of a page with every reference remapped: parentId, body (mentions, embeds, assets), image
 * icon/banner, relation/files props and relation targets in a database schema. Ids not in a map stay.
 * `body` overrides `content` (e.g. the live Y state's JSON).
 */
export function remapPage<T extends PageRecord>(page: T, pages: Map<ID, ID>, assets: Map<ID, ID>, body: unknown = page.content): T {
  const c = JSON.parse(JSON.stringify({ ...page, content: body ?? null })) as T;
  c.content = remapBody(c.content, pages, assets);
  c.parentId = (mapId(pages, c.parentId) as ID | null) ?? null;
  const fix = (o: Record<string, unknown>) => { if ('assetId' in o) o.assetId = mapId(assets, o.assetId); };
  walk(c.icon, fix);
  walk(c.banner, fix);
  if (c.database) {
    for (const p of c.database.properties ?? []) if (p.relationDatabaseId) p.relationDatabaseId = mapId(pages, p.relationDatabaseId) as ID;
    for (const t of c.database.rowTemplates ?? []) { t.content = remapBody(t.content, pages, assets); walk(t.icon, fix); }
  }
  if (c.props) {
    for (const [k, v] of Object.entries(c.props)) {
      if (k.startsWith('sys.')) continue;
      if (Array.isArray(v)) c.props[k] = v.map((x) => mapId(assets, mapId(pages, x))) as string[];
      else if (typeof v === 'string') c.props[k] = mapId(assets, mapId(pages, v)) as string;
    }
  }
  return c;
}

/** Pinned / recent lists with moved ids replaced (null when nothing changed). */
export function remapPinsRecent(st: { pinned: ID[]; recent: { id: ID; at: number }[] }, pages: Map<ID, ID>): { pinned: ID[]; recent: { id: ID; at: number }[] } | null {
  if (!st.pinned.some((x) => pages.has(x)) && !st.recent.some((r) => pages.has(r.id))) return null;
  return { pinned: st.pinned.map((x) => pages.get(x) ?? x), recent: st.recent.map((r) => (pages.has(r.id) ? { ...r, id: pages.get(r.id)! } : r)) };
}
