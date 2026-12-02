/**
 * TEMP harness for the editor agent (mounted from main.tsx when the URL has `?editor`).
 *   ?editor            showcase page (every block type)
 *   ?editor=stress     5,000-block document for latency testing
 * Remove the main.tsx block before shipping.
 */
import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { PageRecord, Session } from '@monolith/shared';
import { markdownToPm, newSpace, pmToMarkdown } from '@monolith/shared';
import { createPage, initStore, mutateMany, updatePage, useRoute, usePage, useStore } from '@/store';
import { PageEditor } from './index';

const SPACE = 'Editor playground';

const SHOWCASE = `# Monolith editor

Type **/** for commands, **@** to mention a page or a date, **:** for emoji. Select text for the toolbar; hover a block for its ⋮⋮ handle.

## Text

Markdown just works: **bold**, *italic*, ~~strike~~, \`code\`, ==highlight==, <u>underline</u>, H<sub>2</sub>O, E = mc<sup>2</sup>, and [links](https://example.com). Smart quotes "like this" -- and arrows -> are automatic.

Inline math $e^{i\\pi} + 1 = 0$ and a date [@Dec 25, 2026](monolith://date/2026-12-25).

> The details are not the details. They make the design.

> [!TIP] ✨
> Callouts come in six styles. Click the icon to change it.

## Lists

- [x] Ship the editor
- [ ] Write the docs
  - [ ] Nested to-do
- [ ] Celebrate 🎉

1. First
2. Second
   - Mixed nesting
3. Third

<details open>
<summary>A toggle block</summary>

Hidden content lives here. Click the chevron.

</details>

## Code

\`\`\`typescript
export function keyBetween(a: string | null, b: string | null): string {
  // fractional index between two keys
  return midpoint(a ?? '', b);
}
\`\`\`

## Math

$$
\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}
$$

## Table

| Feature | Status | Notes |
| --- | --- | --- |
| Slash menu | Done | Fuzzy search |
| Tables | Done | Resizable columns |
| Mentions | Done | Live titles |

---

<!-- columns -->

**Left column.** Columns hold any blocks.

<!-- column -->

**Right column.** Drag blocks between them.

<!-- /columns -->

[TOC]
`;

function stressMarkdown(): string {
  const out: string[] = ['# Stress test (5,000 blocks)'];
  for (let i = 0; i < 5000; i++) {
    const k = i % 10;
    if (k === 0) out.push(`## Section ${i / 10}`);
    else if (k === 3) out.push(`- [ ] Task number ${i} with some **bold** text`);
    else if (k === 6) out.push(`> Quote ${i}: ${'lorem ipsum dolor sit amet '.repeat(2)}`);
    else out.push(`Paragraph ${i}. ${'The quick brown fox jumps over the lazy dog. '.repeat(1 + (i % 3))}`);
  }
  return out.join('\n\n');
}

async function boot(stress: boolean): Promise<string> {
  if (!useStore.getState().ready) await initStore();
  if (!useStore.getState().session) {
    const session: Session = { mode: 'local', user: { id: 'u-editor', username: 'writer', email: 'w@example.com', name: 'Writer', avatarAssetId: null, createdAt: Date.now() }, serverUrl: null, accessToken: null, expiresAt: null };
    useStore.setState({ session });
  }
  const recs = () => [...useStore.getState().records.values()];
  let space = recs().find((r) => r.type === 'space' && !r.deleted && r.name === SPACE);
  if (!space) {
    const s = newSpace({ name: SPACE, storage: 'local', userId: useStore.getState().session!.user.id });
    await mutateMany([{ type: 'space', id: s.id, spaceId: s.id, patch: s }]);
    space = s;
  }
  const title = stress ? 'Stress test' : 'Editor showcase';
  let page = recs().find((r): r is PageRecord => r.type === 'page' && !r.deleted && r.spaceId === space.id && r.title === title);
  if (!page) {
    page = await createPage({ spaceId: space.id, title, icon: { type: 'emoji', value: stress ? '🏋️' : '✍️' }, content: markdownToPm(stress ? stressMarkdown() : SHOWCASE) });
    if (!stress) {
      await createPage({ spaceId: space.id, title: 'Project plan', icon: { type: 'emoji', value: '🗺️' } });
      await createPage({ spaceId: space.id, title: 'Reading list', icon: { type: 'emoji', value: '📚' } });
    }
  }
  return page.id;
}

function Playground() {
  const stress = new URLSearchParams(location.search).get('editor') === 'stress';
  const [id, setId] = useState<string | null>(null);
  const route = useRoute();
  useEffect(() => { void boot(stress).then(setId); }, [stress]);
  const activeId = route.name === 'page' ? route.id : id;
  const page = usePage(activeId);
  const [ro, setRo] = useState(false);
  const [md, setMd] = useState(false);
  const markdown = useMemo(() => (md && page ? pmToMarkdown(page.content) : ''), [md, page]);
  if (!page) return <div style={{ padding: 40, color: 'var(--text-3)' }}>Loading editor playground…</div>;
  const btn: React.CSSProperties = { height: 26, padding: '0 10px', borderRadius: 6, background: 'var(--surface-2)', fontSize: 12, color: 'var(--text-2)' };
  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'auto', background: 'var(--bg)' }}>
      <div style={{ position: 'sticky', top: 0, zIndex: 40, display: 'flex', gap: 6, padding: '8px 12px', background: 'rgba(7,7,7,0.8)', backdropFilter: 'blur(12px)', borderBottom: '1px solid var(--line)' }}>
        <span style={{ fontSize: 12, color: 'var(--text-3)', alignSelf: 'center', marginRight: 8 }}>editor playground</span>
        {(['sans', 'serif', 'mono'] as const).map((f) => <button key={f} style={{ ...btn, color: page.font === f ? 'var(--text)' : undefined }} onClick={() => updatePage(page, { font: f })}>{f}</button>)}
        <button style={btn} onClick={() => updatePage(page, { fullWidth: !page.fullWidth })}>{page.fullWidth ? 'normal width' : 'full width'}</button>
        <button style={btn} onClick={() => setRo(!ro)}>{ro ? 'read-only ✓' : 'read-only'}</button>
        <button style={btn} onClick={() => setMd(!md)}>{md ? 'hide markdown' : 'markdown'}</button>
        <button style={btn} onClick={() => updatePage(page, { content: markdownToPm(pmToMarkdown(page.content) + '\n\n> [!NOTE]\n> External edit at ' + new Date().toLocaleTimeString()) })}>simulate remote edit</button>
        {route.name === 'page' && <button style={btn} onClick={() => useStore.setState({ route: { name: 'home' } })}>← showcase</button>}
      </div>
      <div style={{ display: 'flex' }}>
        <div style={{ flex: 1, minWidth: 0, paddingTop: 48 }}>
          <div style={{ maxWidth: page.fullWidth ? 'none' : 864, margin: '0 auto', padding: '0 72px 8px' }}>
            <div style={{ fontSize: 40, lineHeight: 1 }}>{page.icon?.type === 'emoji' ? page.icon.value : ''}</div>
            <h1 style={{ fontSize: 40, fontWeight: 700, letterSpacing: '-0.03em', margin: '12px 0 8px' }}>{page.title}</h1>
          </div>
          <PageEditor page={page} readOnly={ro} />
        </div>
        {md && <pre style={{ width: 420, flex: '0 0 420px', margin: 0, padding: 16, fontSize: 12, lineHeight: 1.5, color: 'var(--text-2)', borderLeft: '1px solid var(--line)', whiteSpace: 'pre-wrap', userSelect: 'text', position: 'sticky', top: 43, height: 'calc(100vh - 43px)', overflow: 'auto' }}>{markdown}</pre>}
      </div>
    </div>
  );
}

export function mountEditorHarness(): boolean {
  if (!new URLSearchParams(location.search).has('editor')) return false;
  Object.assign(window, { __mn: { useStore, mutate: mutateMany, pmToMarkdown } });
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:1;';
  document.body.appendChild(host);
  createRoot(host).render(<Playground />);
  return true;
}
