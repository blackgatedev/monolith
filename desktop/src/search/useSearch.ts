// The search pipeline: parse → (debounced, cancellable) native query → merge with JS sources → rank → group.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AiSession, Color, Icon, ID, PageRecord, SearchHit, SearchMatch } from '@monolith/shared';
import {
  findAll, fold, parseQuery, rankAll, resultKindOf, suggest, words, type Candidate, type HitRange, type ParsedQuery, type Ranked, type ResultKind, type Suggestion,
} from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { getState, selectActiveWorkspaceId, selectSettings, useStore } from '@/store';
import { isActive, useAiStore } from '@/store/ai';
import {
  breadcrumb, collectPeople, commandCandidates, commands, createPageCommand, optionColor, parseContext, suggestionValues, workspaceOf,
  type CommandDef, type Person,
} from './sources';
import * as devices from '@/store/devices';
import { useGitHubSearch } from '@/integrations/github/search';
import { useDiscordSearch } from '@/integrations/discord/search';
import { CAN, keys } from '@/lib/platform';

export type TabKey = 'all' | 'pages' | 'tasks' | 'databases' | 'people' | 'files' | 'commands';
export const TABS: { key: TabKey; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'pages', label: 'Pages' }, { key: 'tasks', label: 'Tasks' }, { key: 'databases', label: 'Databases' },
  { key: 'people', label: 'People' }, { key: 'files', label: 'Files' }, { key: 'commands', label: 'Commands' },
];

export type GroupKey = 'top' | 'continue' | 'ai' | 'recent' | 'page' | 'task' | 'database' | 'space' | 'person' | 'file' | 'command' | 'setting' | 'actions' | 'github' | 'discord';
const GROUP_LABEL: Record<GroupKey, string> = {
  top: 'Top hit', continue: 'Continue', ai: 'AI working now', recent: 'Recent', page: 'Pages', task: 'Tasks', database: 'Databases',
  space: 'Spaces', person: 'People', file: 'Files', command: 'Commands', setting: 'Settings', actions: 'Quick actions', github: 'GitHub', discord: 'Discord',
};
const KIND_GROUP: Record<ResultKind, GroupKey> = {
  page: 'page', row: 'page', task: 'task', database: 'database', space: 'space', workspace: 'space', file: 'file', person: 'person', command: 'command', setting: 'setting',
};
const KIND_TAB: Record<ResultKind, TabKey | null> = {
  page: 'pages', row: 'pages', task: 'tasks', database: 'databases', space: null, workspace: null, file: 'files', person: 'people', command: 'commands', setting: 'commands',
};

export interface Item {
  key: string;
  kind: ResultKind | 'continue' | 'more';
  title: string;
  titleRanges: HitRange[];
  icon?: Icon;
  command?: CommandDef;
  person?: Person;
  crumbs: string[];
  /** Best text snippet (body / description / property that isn't the badge). */
  snippet?: SearchMatch;
  /** "Matched in Status: …" badge. */
  prop?: SearchMatch & { color: Color | null };
  updatedAt?: number;
  updatedByName?: string;
  updatedById?: ID;
  ai?: AiSession;
  pageId?: ID;
  hit?: SearchHit;
  tier?: Ranked['tier'];
  /** For 'continue' (device handoff) items. */
  deviceName?: string;
  run?: () => void;
  /** For 'more' rows. */
  moreTab?: TabKey;
}
export interface Group { key: GroupKey; label: string; items: Item[]; total: number }

const EMPTY_HITS: SearchHit[] = [];
const DEBOUNCE = 60;
const LIMIT = 80;
const PER_GROUP = 6;

export interface SearchState {
  parsed: ParsedQuery;
  chipsParsed: ParsedQuery;
  groups: Group[];
  counts: Record<TabKey, number>;
  capped: boolean;
  loading: boolean;
  ms: number | null;
  empty: boolean;
  suggestions: Suggestion[];
  people: Person[];
}

export function useSearch(text: string, chipRaws: string[], tab: TabKey, open: boolean): SearchState {
  const version = useStore((s) => s.version);
  const people = useMemo(() => (open ? collectPeople() : []), [open]);
  // resolvers depend on spaces/databases; refresh at most once per records version
  const ctx = useMemo(() => parseContext(people), [people, version]);
  const combined = chipRaws.length ? `${chipRaws.join(' ')} ${text}` : text;
  const parsed = useMemo(() => parseQuery(combined, ctx), [combined, ctx]);
  const chipsParsed = useMemo(() => parseQuery(chipRaws.join(' ') + (chipRaws.length ? ' ' : ''), ctx), [chipRaws, ctx]);
  const empty = !parsed.text && !parsed.hasFilters && !parsed.phrases.length;
  const suggestions = useMemo(() => suggest(parsed.partial, (op) => suggestionValues(op, people)), [parsed.partial, people]);

  // ── native query: debounced + stale responses dropped ──
  const reqKey = JSON.stringify(parsed.request);
  const [native, setNative] = useState<{ key: string; hits: SearchHit[]; ms: number | null }>({ key: '', hits: EMPTY_HITS, ms: null });
  const seq = useRef(0);
  useEffect(() => {
    if (!open) return;
    const my = ++seq.current;
    if (empty || parsed.jsOnly || tab === 'people' || tab === 'commands') { setNative({ key: reqKey, hits: EMPTY_HITS, ms: null }); return; }
    const t = setTimeout(() => {
      const t0 = performance.now();
      bridge.search.query({ ...parsed.request, limit: LIMIT })
        .then((raw) => { const recs = useStore.getState().records; const hits = raw.filter((h) => !(recs.get(h.id) as PageRecord | undefined)?.isTemplate); if (my === seq.current) setNative({ key: reqKey, hits, ms: Math.max(1, Math.round(performance.now() - t0)) }); })
        .catch((e) => { console.warn('[search] query failed', e); if (my === seq.current) setNative({ key: reqKey, hits: EMPTY_HITS, ms: null }); });
    }, DEBOUNCE);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reqKey, open, empty, parsed.jsOnly, tab === 'people' || tab === 'commands']);
  const loading = !empty && native.key !== reqKey;

  const aiSessions = useAiStore((s) => s.sessions);
  // GitHub PRs / issues / repos (only when signed in; debounced, cached) and pasted github.com links
  const gh = useGitHubSearch(chipRaws.length ? '' : text, open && (tab === 'all' || tab === 'commands'));
  const dc = useDiscordSearch(chipRaws.length ? '' : text, CAN.discord && open && (tab === 'all' || tab === 'commands'));

  const result = useMemo(() => {
    const s = getState();
    const records = s.records;
    const aiByPage = new Map<ID, AiSession>();
    for (const x of Object.values(aiSessions)) if (x.pageId && isActive(x)) aiByPage.set(x.pageId, x);

    const pageItem = (p: PageRecord, extra: Partial<Item> = {}): Item => {
      const parent = p.parentId ? (records.get(p.parentId) as PageRecord | undefined) : undefined;
      const kind: ResultKind = p.kind === 'database' ? 'database' : parent?.kind === 'database' ? resultKindOf({ kind: 'row' } as SearchHit, parent) : 'page';
      return {
        key: `rec:${p.id}`, kind, title: p.title || 'Untitled', titleRanges: [], icon: p.icon, crumbs: breadcrumb(records, p),
        updatedAt: p.updatedAt, updatedById: p.updatedBy, updatedByName: people.find((x) => x.id === p.updatedBy)?.name,
        ai: aiByPage.get(p.id), pageId: p.id, ...extra,
      };
    };

    // ── empty state ──
    if (empty) {
      const groups: Group[] = [];
      const push = (key: GroupKey, items: Item[]) => { if (items.length) groups.push({ key, label: GROUP_LABEL[key], items, total: items.length }); };
      // Continue from another device (store/devices is added by the shell agent; guarded)
      const act = devicesSnapshot();
      if (act?.route && act.route.name === 'page') {
        const p = records.get(act.route.id) as PageRecord | undefined;
        if (p && p.type === 'page' && !p.deleted) push('continue', [{ ...pageItem(p), key: `continue:${p.id}`, kind: 'continue', deviceName: act.deviceName, updatedAt: act.at }]);
      }
      const ai: Item[] = [];
      for (const x of aiByPage.values()) { const p = records.get(x.pageId!) as PageRecord | undefined; if (p && p.type === 'page' && !p.deleted) ai.push(pageItem(p, { key: `ai:${p.id}` })); }
      push('ai', ai.slice(0, 4));
      const recent = (selectSettings(s)?.recent ?? [])
        .map((r) => records.get(r.id) as PageRecord | undefined)
        .filter((p): p is PageRecord => !!p && p.type === 'page' && !p.deleted && !p.isTemplate)
        .slice(0, 8).map((p) => pageItem(p));
      if (!recent.length) {
        // first run: most recently edited pages
        const all = [...records.values()].filter((r): r is PageRecord => r.type === 'page' && !r.deleted && !r.isTemplate && !(r.parentId && (records.get(r.parentId) as PageRecord | undefined)?.kind === 'database'));
        all.sort((a, b) => b.updatedAt - a.updatedAt);
        recent.push(...all.slice(0, 6).map((p) => pageItem(p)));
      }
      push('recent', recent);
      const quick = ['new-page', 'new-task', 'sidebar', 'settings', 'settings:appearance', 'ws:personal'];
      const cmds = commands();
      const wsCmds = cmds.filter((c) => c.id.startsWith('ws:')).slice(0, 2);
      push('actions', [...cmds.filter((c) => quick.includes(c.id) && !c.id.startsWith('ws:')), ...wsCmds].map((c) => cmdItem(c, [])));
      return { groups, counts: emptyCounts(), capped: false };
    }

    // ── candidates ──
    const cands: Candidate[] = [];
    const isOnly = new Set(parsed.is);
    const hits = native.key === reqKey || loading ? native.hits : EMPTY_HITS;
    for (const h of hits) {
      const parent = h.parentId ? (records.get(h.parentId) as PageRecord | undefined) : undefined;
      const kind = resultKindOf(h, parent);
      cands.push({ key: `rec:${h.id}`, kind, id: h.id, title: h.title, hit: h, updatedAt: h.updatedAt, spaceId: h.spaceId, workspaceId: workspaceOf(records, h.spaceId), aiActive: aiByPage.has(h.id) });
    }
    const onlyChipsAre = (k: string) => parsed.chips.every((c) => c.invalid || (c.op === 'is' && fold(c.value).startsWith(k)));
    const wantJs = parsed.chips.length === 0 || onlyChipsAre('person') || onlyChipsAre('people') || onlyChipsAre('command') || onlyChipsAre('cmd') || onlyChipsAre('action');
    const cmdList = commands();
    if (wantJs && parsed.terms.length && (!isOnly.size || isOnly.has('command'))) cands.push(...commandCandidates(cmdList));
    if (wantJs && (parsed.terms.length || isOnly.has('person')) && (!isOnly.size || isOnly.has('person'))) {
      for (const p of people) cands.push({ key: `person:${p.id}`, kind: 'person', id: p.id, title: p.name, keywords: p.username, bias: -10 });
    }
    const ranked = rankAll(cands, {
      terms: parsed.terms, recent: selectSettings(s)?.recent, activeWorkspaceId: selectActiveWorkspaceId(s),
      currentSpaceId: s.route.name === 'page' ? (records.get(s.route.id)?.spaceId ?? null) : s.route.name === 'space' ? s.route.id : null,
    });

    // ── items ──
    const items: Item[] = [];
    for (const r of ranked) {
      if (r.kind === 'command' || r.kind === 'setting') {
        const c = cmdList.find((x) => x.id === r.id);
        if (c) items.push({ ...cmdItem(c, r.titleRanges), tier: r.tier });
        continue;
      }
      if (r.kind === 'person') {
        const p = people.find((x) => x.id === r.id)!;
        items.push({ key: r.key, kind: 'person', title: p.name, titleRanges: r.titleRanges, person: p, crumbs: p.username ? [`@${p.username}`] : [], tier: r.tier });
        continue;
      }
      const h = r.hit!;
      const rec = records.get(h.id);
      const parent = h.parentId ? (records.get(h.parentId) as PageRecord | undefined) : undefined;
      const propM = h.matches.find((m) => m.field === 'property' && parsed.request.props);
      const snip = h.matches.find((m) => m !== propM && (m.field === 'body' || m.field === 'description' || m.field === 'property'));
      const base: Item = rec && rec.type === 'page'
        ? pageItem(rec)
        : {
          key: r.key, kind: r.kind, title: h.title || 'Untitled', titleRanges: [], crumbs: rec?.type === 'space' ? [breadcrumb(records, { spaceId: rec.id })[0] ?? 'Personal'] : rec?.type === 'workspace' ? ['Workspace'] : rec ? breadcrumb(records, { spaceId: rec.spaceId }) : [],
          icon: rec && (rec.type === 'space' || rec.type === 'workspace') ? rec.icon : undefined, updatedAt: h.updatedAt,
        };
      const pm = propM ?? (!snip && h.matches.find((m) => m.field === 'property'));
      items.push({
        ...base, key: r.key, kind: r.kind, title: h.title || base.title, titleRanges: r.titleRanges.length ? r.titleRanges : partialTitleRanges(h, parsed), hit: h, tier: r.tier,
        snippet: snip && snip !== pm ? snip : undefined,
        prop: pm ? { ...pm, color: optionColor(parent, pm.property, pm.text) } : undefined,
        ai: aiByPage.get(h.id) ?? base.ai,
      });
    }

    const counts = emptyCounts();
    counts.all = items.length;
    for (const it of items) { const t = KIND_TAB[it.kind as ResultKind]; if (t) counts[t]++; }

    // ── grouping ──
    const visible = tab === 'all' ? items : items.filter((it) => KIND_TAB[it.kind as ResultKind] === tab);
    const groups: Group[] = [];
    const strongTop = tab === 'all' && visible[0] && (visible[0].tier === 'exact' || visible[0].tier === 'prefix' || (visible[1] ? (ranked[0]!.score - ranked[1]!.score > 120) : true));
    let rest = visible;
    if (strongTop && visible.length > 3) { groups.push({ key: 'top', label: GROUP_LABEL.top, items: [visible[0]!], total: 1 }); rest = visible.slice(1); }
    const byGroup = new Map<GroupKey, Item[]>();
    for (const it of rest) {
      const g = KIND_GROUP[it.kind as ResultKind] ?? 'page';
      let arr = byGroup.get(g);
      if (!arr) byGroup.set(g, (arr = []));
      arr.push(it);
    }
    for (const [g, arr] of byGroup) {
      const cap = tab === 'all' && byGroup.size > 1 ? PER_GROUP : Infinity;
      const shown = arr.slice(0, cap);
      const tabFor = KIND_TAB[(arr[0]!.kind as ResultKind)];
      if (arr.length > cap && tabFor) shown.push({ key: `more:${g}`, kind: 'more', title: `Show all ${arr.length} ${GROUP_LABEL[g].toLowerCase()}`, titleRanges: [], crumbs: [], moreTab: tabFor });
      groups.push({ key: g, label: GROUP_LABEL[g], items: shown, total: arr.length });
    }
    if (gh.items.length && (tab === 'all' || tab === 'commands')) {
      const ghItems: Item[] = gh.items.map((g) => ({ key: g.key, kind: 'command', title: g.title, titleRanges: [], crumbs: g.crumbs, command: { id: g.key, label: g.title, icon: g.icon, group: 'command', run: g.run } }));
      if (ghItems[0]?.key === 'gh:link') groups.unshift({ key: 'github', label: GROUP_LABEL.github, items: ghItems, total: ghItems.length });
      else groups.push({ key: 'github', label: GROUP_LABEL.github, items: ghItems, total: ghItems.length });
    }
    if (dc.length && (tab === 'all' || tab === 'commands')) {
      const dcItems: Item[] = dc.map((d) => ({ key: d.key, kind: 'command', title: d.title, titleRanges: [], crumbs: d.crumbs, command: { id: d.key, label: d.title, icon: d.icon, group: 'command', run: d.run } }));
      groups.push({ key: 'discord', label: GROUP_LABEL.discord, items: dcItems, total: dcItems.length });
    }
    if (parsed.text && !parsed.hasFilters && (tab === 'all' || tab === 'pages') && !(items[0]?.tier === 'exact')) {
      const c = createPageCommand(parsed.text);
      groups.push({ key: 'actions', label: 'Create', items: [cmdItem(c, [])], total: 1 });
    }
    return { groups, counts, capped: hits.length >= LIMIT };
  }, [empty, native, reqKey, loading, parsed, people, tab, version, aiSessions, gh.items, dc]);

  return { parsed, chipsParsed, ...result, loading, ms: native.key === reqKey ? native.ms : null, empty, suggestions, people };
}

/** When not every term is in the title (AND failed), still light up the terms that are. */
function partialTitleRanges(h: SearchHit, parsed: ParsedQuery): HitRange[] {
  const needles = needlesFor({ hit: h } as Item, parsed);
  return needles.length ? findAll(h.title, needles) : [];
}

function cmdItem(c: CommandDef, titleRanges: HitRange[]): Item {
  return { key: `cmd:${c.id}`, kind: c.group, title: c.label, titleRanges, command: c, crumbs: c.hint ? [keys(c.hint)] : [] };
}
function emptyCounts(): Record<TabKey, number> {
  return { all: 0, pages: 0, tasks: 0, databases: 0, people: 0, files: 0, commands: 0 };
}

// Device activity: read defensively (the devices slice belongs to the shell agent).
function devicesSnapshot() {
  try {
    const mod = devices as unknown as { otherActivities?: () => { deviceName: string; at: number; route: { name: string; id?: string } | null }[] };
    const list = mod.otherActivities?.() ?? [];
    const a = list[0];
    return a && Date.now() - a.at < 3 * 86_400_000 ? (a as { deviceName: string; at: number; route: { name: 'page'; id: string } | null }) : null;
  } catch { return null; }
}

/** Folded needles to highlight in the preview: matched substrings of every snippet + query terms. */
export function needlesFor(it: Item | undefined, parsed: ParsedQuery): string[] {
  const set = new Set<string>();
  for (const t of parsed.terms) if (t.length >= 2) set.add(t);
  for (const p of parsed.phrases) for (const w of words(fold(p))) if (w.w.length >= 2) set.add(w.w);
  for (const m of it?.hit?.matches ?? []) {
    if (m.field === 'property') continue;
    for (const [a, b] of m.ranges) { const s = fold(m.text.slice(a, b)).trim(); if (s.length >= 2) set.add(s); }
  }
  return [...set].sort((a, b) => b.length - a.length);
}
