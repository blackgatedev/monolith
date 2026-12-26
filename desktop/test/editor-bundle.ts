// Loads the desktop editor's real extension registry (src/editor/extensions/index.ts → buildExtensions) in Node,
// without React, CSS, the store or the native bridge: esbuild bundles it with those modules stubbed out. Node
// views become plain DOM views (only built when an EditorView exists, e.g. under jsdom). Everything that
// defines the schema (nodes, marks, attrs, global attributes) is the production code, so tests built on this
// cover every registered extension automatically.
import { build, type Plugin } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, '..');
const repo = path.resolve(desktop, '..');

/** Stub module: every export is a function returning a minimal DOM node-view factory. */
function stubSource(names: string[]): string {
  const uniq = [...new Set(names)].filter((n) => /^[A-Za-z_$][\w$]*$/.test(n) && n !== 'default');
  return `
const nodeView = () => (props) => {
  const node = props && props.node;
  const dom = document.createElement(node && node.isInline ? 'span' : 'div');
  let contentDOM;
  if (node && !node.isLeaf) { contentDOM = document.createElement(node.isInline ? 'span' : 'div'); dom.appendChild(contentDOM); }
  return { dom, contentDOM };
};
const stub = function () { return nodeView(); };
export default stub;
${uniq.map((n) => `export const ${n} = ${n === 'isWeb' || n === 'isTauri' ? 'false' : 'stub'};`).join('\n')}
`;
}
/** Export names of a real source file (good enough for our own modules). */
function exportNames(file: string): string[] {
  let src = '';
  for (const f of [file, file + '.ts', file + '.tsx', path.join(file, 'index.ts'), path.join(file, 'index.tsx')]) {
    try { src = readFileSync(f, 'utf8'); break; } catch { /* next */ }
  }
  const out: string[] = [];
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/g)) out.push(m[1]!);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) for (const part of m[1]!.split(',')) { const n = part.trim().split(/\s+as\s+/).pop()!.replace(/^type\s+/, '').trim(); if (n && !part.trim().startsWith('type ')) out.push(n); }
  return out;
}
const TIPTAP_REACT = ['ReactNodeViewRenderer', 'ReactRenderer', 'NodeViewWrapper', 'NodeViewContent', 'useEditor', 'EditorContent', 'useEditorState'];

const stubbed = (p: string) => {
  const rel = path.relative(path.join(desktop, 'src'), p).replace(/\\/g, '/');
  if (rel.startsWith('..')) return false;
  if (rel === 'editor/views/toggleView.ts') return false; // plain DOM, keep
  return /^(editor\/views\/|ui\/|store\/|lib\/bridge|lib\/sync|lib\/collab|editor\/menus\/SuggestionList|database\/)/.test(rel);
};

const stubPlugin: Plugin = {
  name: 'monolith-stubs',
  setup(b) {
    b.onResolve({ filter: /\.css$/ }, (a) => ({ path: a.path, namespace: 'stub', pluginData: [] }));
    b.onResolve({ filter: /^@tiptap\/react$/ }, (a) => ({ path: a.path, namespace: 'stub', pluginData: TIPTAP_REACT }));
    b.onResolve({ filter: /^@\// }, (a) => {
      const base = path.join(desktop, 'src', a.path.slice(2));
      return stubbed(base) || stubbed(base + '.ts') ? { path: base, namespace: 'stub', pluginData: exportNames(base) } : undefined;
    });
    b.onResolve({ filter: /^\.\.?\// }, (a) => {
      const base = path.resolve(a.resolveDir, a.path);
      return stubbed(base) ? { path: base, namespace: 'stub', pluginData: exportNames(base) } : undefined;
    });
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubSource(a.pluginData as string[]), loader: 'js' }));
  },
};

export type EditorModule = typeof import('../src/editor/extensions/index.ts');

let cached: Promise<EditorModule> | null = null;
/** The bundled `src/editor/extensions/index.ts` module. */
export function loadEditorExtensions(): Promise<EditorModule> {
  cached ??= (async () => {
    const outDir = path.join(repo, 'node_modules', '.cache', 'monolith-test');
    mkdirSync(outDir, { recursive: true });
    const outfile = path.join(outDir, `editor-extensions-${process.pid}.mjs`);
    await build({
      entryPoints: [path.join(desktop, 'src', 'editor', 'extensions', 'index.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile,
      packages: 'external',
      alias: { '@monolith/shared': path.join(repo, 'packages', 'shared', 'src', 'index.ts') },
      jsx: 'automatic',
      logLevel: 'error',
      define: { 'import.meta.env.DEV': 'false' },
      plugins: [stubPlugin],
    });
    return (await import(pathToFileURL(outfile).href)) as EditorModule;
  })();
  return cached;
}
