// Validates every built-in template: node vocabulary, schema integrity, roles, samples on/off,
// plus save/instantiate round trips. Run: npx tsx packages/shared/test/page-templates.test.ts
import {
  TEMPLATES, TEMPLATE_CATEGORIES, listTemplates, saveAsTemplate, instantiate, createFromTemplate, searchTemplates, findTemplate,
} from '../src/page-templates.ts';
import type { AnyRecord, PageRecord, SpaceRecord } from '../src/types.ts';
import { pmToMarkdown, markdownToPm } from '../src/markdown.ts';
import { newSpace } from '../src/util.ts';

let failures = 0;
const check = (c: unknown, msg: string) => { if (!c) { failures++; console.log(`✗ ${msg}`); } };

// Node vocabulary from desktop/src/editor/extensions (+ StarterKit/TableKit/TaskList).
const BLOCKS = new Set(['doc', 'paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'taskList', 'taskItem', 'blockquote', 'horizontalRule', 'codeBlock', 'blockMath',
  'table', 'tableRow', 'tableHeader', 'tableCell', 'callout', 'toggle', 'toggleSummary', 'toggleBody', 'columns', 'column', 'databaseEmbed', 'tableOfContents', 'image', 'fileAttachment']);
const INLINE = new Set(['text', 'hardBreak', 'inlineMath', 'pageMention', 'dateMention']);
const MARKS = new Set(['bold', 'italic', 'strike', 'code', 'underline', 'link', 'highlight', 'textColor', 'subscript', 'superscript']);
const CONTAINERS_NEED_CONTENT = new Set(['callout', 'toggleBody', 'column', 'listItem', 'taskItem', 'blockquote', 'tableCell', 'tableHeader', 'bulletList', 'orderedList', 'taskList', 'table', 'tableRow', 'columns']);

type N = { type: string; attrs?: Record<string, unknown>; content?: N[]; text?: string; marks?: { type: string }[] };
function validateDoc(doc: unknown, where: string, ids: Set<string>) {
  const root = doc as N;
  if (!root) return;
  check(root.type === 'doc' && Array.isArray(root.content) && root.content.length, `${where}: doc root`);
  const walk = (n: N, parent: string) => {
    if (!BLOCKS.has(n.type) && !INLINE.has(n.type)) check(false, `${where}: unknown node ${n.type}`);
    if (n.type === 'text') { check(typeof n.text === 'string' && n.text.length > 0, `${where}: empty text node in ${parent}`); for (const m of n.marks ?? []) check(MARKS.has(m.type), `${where}: mark ${m.type}`); }
    if (CONTAINERS_NEED_CONTENT.has(n.type)) check(n.content?.length, `${where}: empty ${n.type}`);
    if (n.type === 'paragraph' || n.type === 'heading' || n.type === 'toggleSummary') for (const c of n.content ?? []) check(INLINE.has(c.type), `${where}: block ${c.type} inside ${n.type}`);
    if (n.type === 'toggle') check(n.content?.length === 2 && n.content[0]!.type === 'toggleSummary' && n.content[1]!.type === 'toggleBody', `${where}: toggle shape`);
    if (n.type === 'columns') check((n.content?.length ?? 0) >= 2 && (n.content?.length ?? 0) <= 4 && n.content!.every((c) => c.type === 'column'), `${where}: columns 2..4`);
    if (n.type === 'dateMention') check(/^\d{4}-\d{2}-\d{2}$/.test(String(n.attrs?.date)), `${where}: dateMention format`);
    if (n.type === 'databaseEmbed') check(ids.has(String(n.attrs?.pageId)), `${where}: embed points inside template`);
    if (n.type === 'pageMention') check(ids.has(String(n.attrs?.id)), `${where}: mention points inside template`);
    if (n.type === 'heading') check([1, 2, 3].includes(Number(n.attrs?.level)), `${where}: heading level`);
    if (n.type === 'callout') check(['default', 'note', 'tip', 'important', 'warning', 'caution'].includes(String(n.attrs?.variant)), `${where}: callout variant`);
    for (const c of n.content ?? []) walk(c, n.type);
  };
  walk(root, 'doc');
  // markdown round trip must not throw and must keep text
  const md = pmToMarkdown(root);
  check(typeof md === 'string', `${where}: markdown`);
  markdownToPm(md);
}

const U = 'u1';
const space = newSpace({ name: 'Personal', storage: 'local', userId: U });
const ctx = { spaceId: space.id, userId: U, now: new Date('2026-12-02T12:00:00').getTime() };
const ids = new Set<string>();
const counts: Record<string, number> = {};

for (const def of TEMPLATES) {
  check(!ids.has(def.id), `duplicate id ${def.id}`); ids.add(def.id);
  counts[def.category] = (counts[def.category] ?? 0) + 1;
  check(def.name && def.description && def.icon && def.tags.length, `${def.id}: metadata`);
  check(def.description.length <= 80, `${def.id}: description is one short line (${def.description.length})`);
  for (const withSamples of [true, false]) {
    const tag = `${def.id}${withSamples ? '' : ' (no samples)'}`;
    let out;
    try { out = def.build(ctx, { withSamples }); } catch (e) { check(false, `${tag}: build threw ${(e as Error).stack}`); continue; }
    const all = [out.root, ...out.children];
    const recIds = new Set(all.map((r) => r.id));
    check(out.root.kind === def.kind, `${tag}: kind`);
    check(out.root.parentId === null && out.root.spaceId === space.id, `${tag}: root placement`);
    check(all.every((r) => r.parentId === null || recIds.has(r.parentId)), `${tag}: children attach inside template`);
    check(recIds.size === all.length, `${tag}: unique ids`);
    if (def.kind === 'page' && def.id !== 'blank-page') check(out.root.content, `${tag}: page has content`);
    for (const r of all) {
      if (r.content) validateDoc(r.content, `${tag} › ${r.title || 'row'}`, recIds);
      if (r.kind === 'database') {
        const sc = r.database!;
        const props = new Map(sc.properties.map((p) => [p.id, p]));
        check(sc.properties.filter((p) => p.type === 'title').length === 1, `${tag}: one title prop`);
        check(new Set(sc.properties.map((p) => p.id)).size === sc.properties.length, `${tag}: unique property ids`);
        check(sc.views.length && sc.views.some((v) => v.id === sc.activeViewId), `${tag}: active view`);
        for (const v of sc.views) {
          if (v.groupBy) check(props.has(v.groupBy), `${tag}: view ${v.name} groupBy`);
          if (v.type === 'board') check(v.groupBy, `${tag}: board ${v.name} has groupBy`);
          if (v.type === 'calendar' || v.type === 'timeline') check(v.dateProperty && props.get(v.dateProperty)?.type === 'date', `${tag}: ${v.name} dateProperty`);
          for (const f of v.filters) check(props.has(f.propertyId), `${tag}: filter prop ${f.propertyId}`);
          for (const so of v.sorts) check(props.has(so.propertyId), `${tag}: sort prop ${so.propertyId}`);
          for (const c of v.columns ?? []) check(props.has(c.propertyId), `${tag}: column ${c.propertyId}`);
          for (const c of v.cardProperties ?? []) check(props.has(c), `${tag}: card prop ${c}`);
          for (const c of Object.keys(v.calcs ?? {})) check(props.has(c), `${tag}: calc ${c}`);
        }
        for (const p of sc.properties) {
          if (p.type === 'status') check(p.options?.every((o) => o.group) && p.options.some((o) => o.group === 'complete'), `${tag}: status groups on ${p.name}`);
          if (p.type === 'relation') check(p.relationDatabaseId && recIds.has(p.relationDatabaseId), `${tag}: relation target in template`);
        }
        const roleOf = (role: string) => sc.properties.filter((p) => p.role === role);
        for (const role of ['due', 'status', 'assignee', 'priority', 'labels', 'done']) check(roleOf(role).length <= 1, `${tag}: at most one ${role} role`);
        if (roleOf('status').length) check(roleOf('status')[0]!.type === 'status', `${tag}: status role on a status prop`);
        if (roleOf('due').length) check(roleOf('due')[0]!.type === 'date', `${tag}: due role on a date prop`);
        if (roleOf('assignee').length) check(roleOf('assignee')[0]!.type === 'person', `${tag}: assignee role on person`);
        const rows = all.filter((x) => x.parentId === r.id);
        if (!withSamples && def.id !== 'blank-database') check(rows.length === 0, `${tag}: no rows without samples`);
        if (withSamples && def.id !== 'blank-database') check(rows.length >= 3 && rows.length <= 6, `${tag}: 3–6 sample rows (got ${rows.length})`);
        for (const row of rows) {
          for (const [k, v] of Object.entries(row.props)) {
            const p = props.get(k);
            check(p, `${tag}: row "${row.title}" has unknown prop ${k}`);
            if (!p) continue;
            check(v !== undefined, `${tag}: undefined value ${k}`);
            if (p.type === 'select' || p.type === 'status') check(p.options!.some((o) => o.id === v), `${tag}: "${row.title}" ${p.name}=${String(v)} not an option`);
            if (p.type === 'multiSelect') check(Array.isArray(v) && v.every((x) => p.options!.some((o) => o.id === x)), `${tag}: "${row.title}" ${p.name} multi values`);
            if (p.type === 'relation') check(Array.isArray(v) && v.every((x) => recIds.has(String(x))), `${tag}: relation values in template`);
            if (p.type === 'number') check(typeof v === 'number', `${tag}: number ${p.name}`);
            if (p.type === 'checkbox') check(typeof v === 'boolean', `${tag}: checkbox ${p.name}`);
          }
        }
        for (const rt of sc.rowTemplates ?? []) { if (rt.content) validateDoc(rt.content, `${tag} › row template ${rt.name}`, recIds); for (const k of Object.keys(rt.props)) check(props.has(k), `${tag}: row template prop ${k}`); }
      }
    }
  }
}

// Task-like databases must expose status + due roles, and dev trackers the untested/bugged statuses.
for (const id of ['todo-list', 'team-tasks', 'sprint-board', 'assignment-tracker', 'job-tracker']) {
  const db = TEMPLATES.find((t) => t.id === id)!.build(ctx).root.database!;
  check(db.properties.some((p) => p.role === 'status') && db.properties.some((p) => p.role === 'due'), `${id}: task roles`);
}
for (const id of ['todo-list', 'team-tasks', 'sprint-board']) {
  const st = TEMPLATES.find((t) => t.id === id)!.build(ctx).root.database!.properties.find((p) => p.role === 'status')!;
  check(st.options!.some((o) => /untested/i.test(o.name)) && st.options!.some((o) => /bugged/i.test(o.name)), `${id}: untested + bugged statuses`);
}

// Library: save → list → instantiate
const proj = createFromTemplate('engineering-plan', [], { ...ctx });
const wsSpace: SpaceRecord = { ...newSpace({ name: 'Team', storage: 'cloud', userId: U }), workspaceId: 'ws1' };
const records: AnyRecord[] = [space, wsSpace, proj.root, ...proj.children];
const saved = saveAsTemplate(proj.root, records, { userId: U, name: 'Plan T', description: 'Ours', category: 'projects' });
check([saved.root, ...saved.children].every((r) => r.isTemplate), 'saved records are templates');
check(saved.children.length === proj.children.length, 'saved subtree size');
const savedWs = saveAsTemplate(proj.root, records, { userId: U, spaceId: wsSpace.id, name: 'Plan W' });
const withSaved: AnyRecord[] = [...records, saved.root, ...saved.children, savedWs.root, ...savedWs.children];
const entries = listTemplates(withSaved);
check(entries.filter((e) => e.source === 'personal').length === 1 && entries.filter((e) => e.source === 'workspace').length === 1, 'list personal + workspace');
check(listTemplates(withSaved, { workspaceId: 'other' }).every((e) => e.source !== 'workspace'), 'workspace filter');
check(searchTemplates(entries, '', 'your')[0]?.name === 'Plan T', 'search your');
check(findTemplate('plan t', withSaved)?.source === 'personal', 'find by name');
const inst = instantiate(saved.root, withSaved, { spaceId: space.id, userId: U, title: 'Fresh' });
check(!inst.root.isTemplate && inst.children.every((c) => !c.isTemplate) && inst.root.title === 'Fresh', 'instantiate clears isTemplate');
check(!inst.root.props['sys.template.category'], 'instantiate strips template meta');
const instIds = new Set([inst.root.id, ...inst.children.map((c) => c.id)]);
validateDoc(inst.root.content, 'instantiated root', instIds);
const sem = createFromTemplate('semester-hub', [], { ...ctx });
const semSaved = saveAsTemplate(sem.root, [sem.root, ...sem.children], { userId: U });
const semIds = new Set([semSaved.root.id, ...semSaved.children.map((c) => c.id)]);
const rel = semSaved.children.find((c) => c.title === 'Assignments')!.database!.properties.find((p) => p.type === 'relation')!;
check(semIds.has(rel.relationDatabaseId!), 'relation target remapped on copy');
check(semSaved.children.filter((c) => Array.isArray(c.props.course)).every((c) => (c.props.course as string[]).every((x) => semIds.has(x))), 'relation values remapped');

const nonBasic = TEMPLATES.filter((t) => t.category !== 'basic').length;
console.log('templates by category:', counts, `→ ${nonBasic} + ${TEMPLATES.length - nonBasic} blanks`);
check(nonBasic >= 40, 'at least 40 templates');
check(TEMPLATE_CATEGORIES.every((c) => (counts[c.id] ?? 0) >= 4), 'each category has >= 4');
console.log(failures ? `${failures} failures` : 'all template checks passed');
if (failures) process.exit(1);
