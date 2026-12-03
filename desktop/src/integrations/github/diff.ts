// Unified diff parsing for the "Files changed" viewer: hunks, split-view pairing, context expansion and
// the file tree. Pure: no DOM, no React.

export type LineType = 'ctx' | 'add' | 'del';
export interface DiffLine {
  type: LineType;
  text: string;
  /** Line number in the old file (ctx/del). */
  old?: number;
  /** Line number in the new file (ctx/add). */
  new?: number;
  /** Lines without a trailing newline ("\ No newline at end of file"). */
  noEol?: boolean;
  /** Context inserted by "expand" (not part of the original patch). */
  expanded?: boolean;
}
export interface Hunk {
  header: string;
  /** Text after the second @@ (enclosing function/section). */
  section: string;
  oldStart: number; oldLines: number;
  newStart: number; newLines: number;
  lines: DiffLine[];
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/** Parses one file's patch (the `patch` field of the REST files API, or a file section of a full diff). */
export function parsePatch(patch: string | null | undefined): Hunk[] {
  if (!patch) return [];
  const hunks: Hunk[] = [];
  let cur: Hunk | null = null;
  let o = 0, n = 0;
  const lines = patch.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  for (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const m = HUNK_RE.exec(line);
    if (m) {
      cur = {
        header: line, section: m[5] ?? '',
        oldStart: Number(m[1]), oldLines: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]), newLines: m[4] === undefined ? 1 : Number(m[4]),
        lines: [],
      };
      hunks.push(cur);
      o = cur.oldStart; n = cur.newStart;
      continue;
    }
    if (!cur) continue; // file headers (diff --git, ---, +++, index)
    const c = line[0];
    if (c === '\\') { const last = cur.lines[cur.lines.length - 1]; if (last) last.noEol = true; continue; }
    if (c === '+') cur.lines.push({ type: 'add', text: line.slice(1), new: n++ });
    else if (c === '-') cur.lines.push({ type: 'del', text: line.slice(1), old: o++ });
    else cur.lines.push({ type: 'ctx', text: c === ' ' ? line.slice(1) : line, old: o++, new: n++ });
  }
  return hunks;
}

export interface FullDiffFile { path: string; previousPath?: string; status: 'added' | 'removed' | 'modified' | 'renamed'; patch: string; additions: number; deletions: number; binary: boolean }

/** Splits a multi-file `git diff` into per-file patches. */
export function splitFullDiff(text: string): FullDiffFile[] {
  const out: FullDiffFile[] = [];
  const parts = text.split(/^diff --git /m).slice(1);
  for (const part of parts) {
    const head = part.split('\n', 1)[0] ?? '';
    const m = /^a\/(.+?) b\/(.+)$/.exec(head);
    let path = m?.[2] ?? head, prev = m?.[1];
    let status: FullDiffFile['status'] = 'modified';
    if (/^new file mode/m.test(part)) status = 'added';
    else if (/^deleted file mode/m.test(part)) status = 'removed';
    const rf = /^rename from (.+)$/m.exec(part), rt = /^rename to (.+)$/m.exec(part);
    if (rf && rt) { status = 'renamed'; prev = rf[1]; path = rt[1]!; }
    const at = part.indexOf('\n@@');
    const patch = at >= 0 ? part.slice(at + 1) : '';
    let additions = 0, deletions = 0;
    for (const h of parsePatch(patch)) for (const l of h.lines) { if (l.type === 'add') additions++; else if (l.type === 'del') deletions++; }
    out.push({ path, previousPath: status === 'renamed' ? prev : undefined, status, patch, additions, deletions, binary: /^Binary files /m.test(part) });
  }
  return out;
}

// ── Rows: what the viewer renders ───────────────────────────────────────────

/** A gap between hunks (or before the first / after the last) that can be expanded with file contents. */
export interface Gap {
  /** First / last hidden line in the new file (1-based, inclusive). `toNew` = Infinity at the end of file. */
  fromNew: number; toNew: number;
  /** old = new + delta inside this gap. */
  delta: number;
}
export type UnifiedRow =
  | { kind: 'hunk'; key: string; hunk: number; header: string; section: string; gap: Gap | null }
  | { kind: 'line'; key: string; line: DiffLine };
export type SplitRow =
  | { kind: 'hunk'; key: string; hunk: number; header: string; section: string; gap: Gap | null }
  | { kind: 'pair'; key: string; left?: DiffLine; right?: DiffLine };

/** Gap above hunk `i` (null when the hunk starts right after the previous one). */
export function gapBefore(hunks: Hunk[], i: number): Gap | null {
  const h = hunks[i];
  if (!h) return null;
  const prev = hunks[i - 1];
  const fromNew = prev ? prev.newStart + prev.newLines : 1;
  const toNew = h.newStart - 1;
  if (toNew < fromNew) return null;
  return { fromNew, toNew, delta: h.oldStart - h.newStart };
}

/** Gap after the last hunk (to end of file; the caller clamps with the file length). */
export function gapAfter(hunks: Hunk[]): Gap | null {
  const h = hunks[hunks.length - 1];
  if (!h) return null;
  return { fromNew: h.newStart + h.newLines, toNew: Infinity, delta: (h.oldStart + h.oldLines) - (h.newStart + h.newLines) };
}

/** Context lines for new-file lines [from, to] of a gap. `fileLines` is the new file split on \n. */
export function contextLines(fileLines: string[], gap: Gap, from: number, to: number): DiffLine[] {
  const out: DiffLine[] = [];
  const end = Math.min(to, fileLines.length, gap.toNew);
  for (let n = Math.max(from, gap.fromNew); n <= end; n++) out.push({ type: 'ctx', text: fileLines[n - 1] ?? '', new: n, old: n + gap.delta, expanded: true });
  return out;
}

/** Expansion state per gap index (hunk index; hunks.length = trailing gap): lines revealed from the top / bottom of the gap. */
export type Expansions = Record<number, { top: number; bottom: number } | 'all'>;

/** Builds rows, splicing revealed context into gaps. Without file contents, gaps only show as hunk headers. */
export function unifiedRows(hunks: Hunk[], fileLines: string[] | null = null, exp: Expansions = {}): UnifiedRow[] {
  const rows: UnifiedRow[] = [];
  const reveal = (gi: number, gap: Gap | null): { top: DiffLine[]; bottom: DiffLine[]; rest: Gap | null } => {
    if (!gap || !fileLines) return { top: [], bottom: [], rest: gap };
    const to = Math.min(gap.toNew, fileLines.length);
    if (to < gap.fromNew) return { top: [], bottom: [], rest: null };
    const e = exp[gi];
    if (e === 'all') return { top: contextLines(fileLines, gap, gap.fromNew, to), bottom: [], rest: null };
    const topN = e?.top ?? 0, botN = e?.bottom ?? 0;
    if (gap.fromNew + topN > to - botN) return { top: contextLines(fileLines, gap, gap.fromNew, to), bottom: [], rest: null };
    return {
      top: contextLines(fileLines, gap, gap.fromNew, gap.fromNew + topN - 1),
      bottom: contextLines(fileLines, gap, to - botN + 1, to),
      rest: { fromNew: gap.fromNew + topN, toNew: to - botN, delta: gap.delta },
    };
  };
  hunks.forEach((h, i) => {
    const r = reveal(i, gapBefore(hunks, i));
    for (const l of r.top) rows.push({ kind: 'line', key: `x${i}t${l.new}`, line: l });
    // a fully revealed gap merges with the hunk above: no header needed
    if (r.rest || i === 0 || !fileLines) rows.push({ kind: 'hunk', key: `h${i}`, hunk: i, header: h.header, section: h.section, gap: r.rest });
    for (const l of r.bottom) rows.push({ kind: 'line', key: `x${i}b${l.new}`, line: l });
    h.lines.forEach((l, j) => rows.push({ kind: 'line', key: `${i}:${j}`, line: l }));
  });
  if (fileLines && hunks.length) {
    const tail = gapAfter(hunks);
    const r = reveal(hunks.length, tail);
    for (const l of r.top) rows.push({ kind: 'line', key: `xet${l.new}`, line: l });
    if (r.rest && r.rest.fromNew <= Math.min(r.rest.toNew, fileLines.length)) rows.push({ kind: 'hunk', key: 'hend', hunk: hunks.length, header: '', section: '', gap: r.rest });
  }
  return rows;
}

/** Pairs del/add runs side by side (GitHub's split view). */
export function splitRows(unified: UnifiedRow[]): SplitRow[] {
  const out: SplitRow[] = [];
  let dels: DiffLine[] = [], adds: DiffLine[] = [];
  let k = 0;
  const flush = () => {
    const n = Math.max(dels.length, adds.length);
    for (let i = 0; i < n; i++) out.push({ kind: 'pair', key: `p${k++}`, left: dels[i], right: adds[i] });
    dels = []; adds = [];
  };
  for (const r of unified) {
    if (r.kind === 'hunk') { flush(); out.push(r); continue; }
    const l = r.line;
    if (l.type === 'del') { if (adds.length) flush(); dels.push(l); }
    else if (l.type === 'add') adds.push(l);
    else { flush(); out.push({ kind: 'pair', key: `p${k++}`, left: l, right: l }); }
  }
  flush();
  return out;
}

/** Hunk-header text for a remaining gap ("@@ -a,b +c,d @@"). */
export function gapLabel(g: Gap, fileLen: number | null): string {
  const to = fileLen == null ? g.toNew : Math.min(g.toNew, fileLen);
  if (!Number.isFinite(to)) return '';
  return `${to - g.fromNew + 1} hidden line${to - g.fromNew === 0 ? '' : 's'}`;
}

// ── File tree ───────────────────────────────────────────────────────────────

export interface TreeNode { name: string; path: string; children: TreeNode[]; file?: string }

/** Builds a directory tree from paths, collapsing single-child directory chains ("src/app/ui"). Folders first, then by name. */
export function buildTree(paths: string[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', children: [] };
  for (const p of paths) {
    const parts = p.split('/');
    let node = root;
    parts.forEach((part, i) => {
      const isFile = i === parts.length - 1;
      const path = parts.slice(0, i + 1).join('/');
      let child = node.children.find((c) => c.name === part && !!c.file === isFile);
      if (!child) { child = { name: part, path, children: [], ...(isFile ? { file: p } : {}) }; node.children.push(child); }
      node = child;
    });
  }
  const collapse = (n: TreeNode): TreeNode => {
    n.children = n.children.map(collapse);
    while (!n.file && n.name && n.children.length === 1 && !n.children[0]!.file) {
      const only = n.children[0]!;
      n = { name: `${n.name}/${only.name}`, path: only.path, children: only.children };
    }
    n.children.sort((a, b) => (!!a.file === !!b.file ? a.name.localeCompare(b.name) : a.file ? 1 : -1));
    return n;
  };
  return collapse(root).children;
}

/** Depth-first file order matching the tree (so the list and the tree agree). */
export function treeOrder(nodes: TreeNode[]): string[] {
  const out: string[] = [];
  const walk = (ns: TreeNode[]) => { for (const n of ns) { if (n.file) out.push(n.file); else walk(n.children); } };
  walk(nodes);
  return out;
}

// ── Suggestions ─────────────────────────────────────────────────────────────

/** Extracts ```suggestion blocks from a review comment body. */
export function suggestions(body: string): string[] {
  const out: string[] = [];
  const re = /```suggestion[^\n]*\r?\n([\s\S]*?)(?:\r?\n)?```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) out.push(m[1] ?? '');
  return out;
}

/** Old lines a review comment refers to, from its diff hunk (last `count` lines on the commented side). */
export function commentedLines(diffHunk: string, count = 1, side: 'LEFT' | 'RIGHT' = 'RIGHT'): string[] {
  const lines = parsePatch(diffHunk).flatMap((h) => h.lines).filter((l) => (side === 'RIGHT' ? l.type !== 'del' : l.type !== 'add'));
  return lines.slice(-Math.max(1, count)).map((l) => l.text);
}

/** Whole file names (lowercase) → lowlight language. */
const LANG_BY_NAME: Record<string, string> = {
  dockerfile: 'dockerfile', containerfile: 'dockerfile', makefile: 'makefile', gnumakefile: 'makefile', 'cmakelists.txt': 'cmake',
  gemfile: 'ruby', rakefile: 'ruby', podfile: 'ruby', brewfile: 'ruby', vagrantfile: 'ruby', jenkinsfile: 'groovy',
  'cargo.lock': 'ini', 'poetry.lock': 'ini', 'pipfile': 'ini', '.luaurc': 'json', '.babelrc': 'json', '.eslintrc': 'json', '.prettierrc': 'json',
  '.gitignore': 'ini', '.gitattributes': 'ini', '.gitmodules': 'ini', '.dockerignore': 'ini', '.npmignore': 'ini', '.editorconfig': 'ini', '.npmrc': 'ini',
  '.env': 'ini', '.bashrc': 'bash', '.zshrc': 'bash', '.profile': 'bash', '.bash_profile': 'bash', 'go.mod': 'go', 'go.sum': 'plaintext',
};
const LANG_BY_EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  luau: 'luau', lua: 'lua', rs: 'rust', py: 'python', pyi: 'python', pyw: 'python', go: 'go', rb: 'ruby', rake: 'ruby', gemspec: 'ruby',
  java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift', c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp', ino: 'arduino',
  cs: 'csharp', csx: 'csharp', vb: 'vbnet', php: 'php', sh: 'bash', bash: 'bash', zsh: 'bash', ps1: 'powershell', psm1: 'powershell', psd1: 'powershell',
  bat: 'dos', cmd: 'dos', json: 'json', jsonc: 'json', json5: 'json', webmanifest: 'json', yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', cfg: 'ini',
  conf: 'ini', env: 'ini', properties: 'properties', md: 'markdown', mdx: 'markdown', markdown: 'markdown', css: 'css', scss: 'scss', less: 'less',
  html: 'xml', htm: 'xml', xhtml: 'xml', xml: 'xml', svg: 'xml', vue: 'xml', svelte: 'xml', plist: 'xml', csproj: 'xml', rbxmx: 'xml', rbxlx: 'xml',
  sql: 'sql', graphql: 'graphql', gql: 'graphql', r: 'r', pl: 'perl', pm: 'perl', diff: 'diff', patch: 'diff', m: 'objectivec', mm: 'objectivec',
  scala: 'scala', sc: 'scala', dart: 'dart', proto: 'protobuf', ex: 'elixir', exs: 'elixir', erl: 'erlang', hs: 'haskell', ml: 'ocaml', fs: 'fsharp',
  fsx: 'fsharp', clj: 'clojure', cljs: 'clojure', nix: 'nix', vim: 'vim', groovy: 'groovy', gradle: 'gradle', cmake: 'cmake', jl: 'julia', wat: 'wasm',
  dockerfile: 'dockerfile', mk: 'makefile',
};

/** Lowlight language for a file path (by name, then extension), or null for unknown/plain files. */
export function languageOf(path: string): string | null {
  const name = path.split('/').pop()?.toLowerCase() ?? '';
  const byName = LANG_BY_NAME[name];
  if (byName) return byName === 'plaintext' ? null : byName;
  if (/^(?:docker|container)file[.-]/.test(name)) return 'dockerfile';
  if (/^\.env\./.test(name)) return 'ini';
  const ext = name.includes('.') ? name.split('.').pop()! : '';
  return LANG_BY_EXT[ext] ?? null;
}
