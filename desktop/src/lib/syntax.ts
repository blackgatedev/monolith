// Shared syntax-highlighting setup for every lowlight instance (editor code blocks, GitHub diffs/files/markdown,
// export). `common` covers ~37 languages; this adds a Luau grammar (Roblox: types, `continue`, compound ops,
// interpolated strings, Roblox globals), aliases (tsx/jsx/luau/ps1…) and lazily loaded extra grammars.
// Colors live in styles/syntax.css (`--syn-*` tokens in tokens.css).
import type { HLJSApi, LanguageFn, Mode } from 'highlight.js';

/** The subset of lowlight's API used here. */
export interface LowlightLike {
  register: (grammars: Record<string, LanguageFn>) => void;
  registerAlias: (aliases: Record<string, string | readonly string[]>) => void;
  registered: (aliasOrName: string) => boolean;
}

const ROBLOX_GLOBALS =
  'game workspace script plugin shared Instance Vector3 Vector2 Vector3int16 Vector2int16 CFrame Color3 ColorSequence ColorSequenceKeypoint '
  + 'NumberSequence NumberSequenceKeypoint NumberRange UDim UDim2 Rect Region3 Region3int16 Ray RaycastParams OverlapParams TweenInfo '
  + 'BrickColor Enum Random DateTime PhysicalProperties Axes Faces Font PathWaypoint SharedTable task debug buffer bit32 utf8 '
  + 'typeof tick time wait delay spawn warn elapsedTime settings UserSettings gcinfo newproxy';
const LUA_BUILTINS =
  '_G _ENV _VERSION assert collectgarbage error getfenv getmetatable ipairs load loadstring next pairs pcall print rawequal rawget '
  + 'rawlen rawset require select setfenv setmetatable tonumber tostring type unpack xpcall '
  + 'coroutine string table math os';

/** Luau (and Roblox) — a Lua superset with type annotations, `continue`, compound assignment and `` `…{x}…` `` strings. */
export const luau: LanguageFn = (hljs: HLJSApi) => {
  const IDENT = '[A-Za-z_][A-Za-z0-9_]*';
  const LONG_OPEN = '\\[=*\\[';
  const LONG_CLOSE = '\\]=*\\]';
  const LONG: Mode = { begin: LONG_OPEN, end: LONG_CLOSE, contains: ['self'] };
  const COMMENTS: Mode[] = [
    hljs.COMMENT('--(?!' + LONG_OPEN + ')', '$'),
    hljs.COMMENT('--' + LONG_OPEN, LONG_CLOSE, { contains: [LONG], relevance: 10 }),
  ];
  const KEYWORDS = {
    $pattern: hljs.UNDERSCORE_IDENT_RE,
    keyword: 'and break do else elseif end for function if in local not or repeat return then until while continue',
    literal: 'true false nil',
    built_in: `${LUA_BUILTINS} ${ROBLOX_GLOBALS}`,
    'variable.language': 'self',
  };
  const NUMBER: Mode = {
    scope: 'number',
    match: /\b(?:0[xX][\da-fA-F_]+|0[bB][01_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?)\b/,
    relevance: 0,
  };
  // `name: Type`, `): Type`, `x :: Type` (not `obj:Method(…)`)
  const TYPE_ANNOTATION: Mode = {
    scope: 'type',
    match: new RegExp(`(?<=[\\w)\\]?]\\s*::?\\s*)${IDENT}(?:\\.${IDENT})*\\??(?![\\w.]|\\s*[({"'\`])`),
    relevance: 0,
  };
  const SUBST: Mode = { scope: 'subst', begin: /\{/, end: /\}/, keywords: KEYWORDS, contains: [] };
  const INTERP: Mode = { scope: 'string', begin: '`', end: '`', contains: [hljs.BACKSLASH_ESCAPE, SUBST] };
  const STRINGS: Mode[] = [
    hljs.APOS_STRING_MODE, hljs.QUOTE_STRING_MODE, INTERP,
    { scope: 'string', begin: LONG_OPEN, end: LONG_CLOSE, contains: [LONG], relevance: 5 },
  ];
  const METHOD_CALL: Mode = { scope: 'title.function.invoke', match: new RegExp(`(?<=:)${IDENT}(?=\\s*[({"'\`])`), relevance: 0 };
  const CALL: Mode = {
    scope: 'title.function.invoke',
    match: new RegExp(`\\b(?!(?:and|or|not|if|elseif|while|until|return|function|local|in|then|do|typeof|type)\\b)${IDENT}(?=\\s*\\()`),
    relevance: 0,
  };
  const TYPE_DECL: Mode = {
    match: [/\b(?:export\s+)?type(?:\s+function)?/, /\s+/, new RegExp(IDENT)],
    scope: { 1: 'keyword', 3: 'title.class' },
    relevance: 2,
  };
  const ATTRIBUTE: Mode = { scope: 'meta', match: /@\w+/, relevance: 0 };
  const FUNCTION: Mode = {
    match: [/\bfunction/, /\s+/, new RegExp(`(?:${IDENT}[.:])*${IDENT}`)],
    scope: { 1: 'keyword', 3: 'title.function' },
    relevance: 0,
  };
  const PARAMS: Mode = {
    scope: 'params',
    begin: new RegExp(`(?<=\\bfunction(?:\\s+(?:${IDENT}[.:])*${IDENT})?\\s*(?:<[^>]*>)?\\s*)\\(`),
    end: /\)/,
    keywords: KEYWORDS,
    contains: [...COMMENTS, TYPE_ANNOTATION, ...STRINGS, NUMBER],
  };
  const COMPOUND: Mode = { scope: 'operator', match: /(?:\+|-|\*|\/\/|\/|%|\^|\.\.)=|->|::|\.\.\./, relevance: 0 };
  const body: Mode[] = [...COMMENTS, ...STRINGS, NUMBER, TYPE_DECL, ATTRIBUTE, FUNCTION, PARAMS, TYPE_ANNOTATION, METHOD_CALL, CALL, COMPOUND];
  SUBST.contains = body.filter((m) => m !== INTERP);
  return { name: 'Luau', aliases: ['luau', 'roblox', 'rbxlua'], keywords: KEYWORDS, contains: body };
};

/** Extra names → registered language (lowlight aliases). */
const ALIASES: Record<string, string[]> = {
  typescript: ['tsx', 'mts', 'cts'],
  javascript: ['jsx', 'mjs', 'cjs', 'node'],
  json: ['jsonc', 'json5', 'webmanifest'],
  bash: ['sh', 'zsh', 'shell-script', 'console'],
  ini: ['toml', 'env', 'dotenv', 'editorconfig', 'gitconfig'],
  xml: ['html', 'htm', 'svg', 'vue', 'svelte', 'xhtml', 'plist'],
  markdown: ['md', 'mdx'],
  csharp: ['cs', 'c#'],
  cpp: ['c++', 'cc', 'cxx', 'hpp'],
  python: ['py', 'pyi'],
  ruby: ['rb'],
  rust: ['rs'],
  yaml: ['yml'],
  plaintext: ['text', 'txt', 'gitignore', 'ignore'],
};

/** Registers Luau + aliases (sync, tiny). Safe to call more than once. */
export function registerSyntax(ll: LowlightLike): void {
  if (!ll.registered('luau')) ll.register({ luau });
  const pending: Record<string, string[]> = {};
  for (const [lang, names] of Object.entries(ALIASES)) {
    if (!ll.registered(lang)) continue;
    const missing = names.filter((n) => !ll.registered(n));
    if (missing.length) pending[lang] = missing;
  }
  if (Object.keys(pending).length) ll.registerAlias(pending);
}

/** Grammars outside `common`, loaded on demand (each its own small chunk). */
const EXTRA: Record<string, () => Promise<{ default: LanguageFn }>> = {
  dockerfile: () => import('highlight.js/lib/languages/dockerfile'),
  powershell: () => import('highlight.js/lib/languages/powershell'),
  dos: () => import('highlight.js/lib/languages/dos'),
  dart: () => import('highlight.js/lib/languages/dart'),
  scala: () => import('highlight.js/lib/languages/scala'),
  protobuf: () => import('highlight.js/lib/languages/protobuf'),
  elixir: () => import('highlight.js/lib/languages/elixir'),
  erlang: () => import('highlight.js/lib/languages/erlang'),
  haskell: () => import('highlight.js/lib/languages/haskell'),
  ocaml: () => import('highlight.js/lib/languages/ocaml'),
  fsharp: () => import('highlight.js/lib/languages/fsharp'),
  clojure: () => import('highlight.js/lib/languages/clojure'),
  nix: () => import('highlight.js/lib/languages/nix'),
  vim: () => import('highlight.js/lib/languages/vim'),
  groovy: () => import('highlight.js/lib/languages/groovy'),
  gradle: () => import('highlight.js/lib/languages/gradle'),
  cmake: () => import('highlight.js/lib/languages/cmake'),
  nginx: () => import('highlight.js/lib/languages/nginx'),
  properties: () => import('highlight.js/lib/languages/properties'),
  julia: () => import('highlight.js/lib/languages/julia'),
};
const EXTRA_ALIASES: Record<string, string[]> = { dockerfile: ['containerfile'], powershell: ['ps1', 'psm1', 'psd1', 'pwsh'], dos: ['bat', 'cmd'], groovy: ['jenkinsfile'] };

let extraLoad: Promise<void> | null = null;
/** Loads every extra grammar once (in parallel) and registers it with `ll`. Missing ones are skipped. */
export function loadExtraGrammars(ll: LowlightLike): Promise<void> {
  return (extraLoad ??= Promise.all(Object.entries(EXTRA).map(async ([name, load]) => {
    if (ll.registered(name)) return;
    try { ll.register({ [name]: (await load()).default }); } catch { /* not available */ }
  })).then(() => {
    const pending: Record<string, string[]> = {};
    for (const [lang, names] of Object.entries(EXTRA_ALIASES)) if (ll.registered(lang)) pending[lang] = names.filter((n) => !ll.registered(n));
    ll.registerAlias(pending);
  }));
}

/** Maps GitHub's `highlight-source-*` / linguist scope names (and fence info strings) to a lowlight language. */
export function langFromScope(scope: string): string {
  const s = scope.toLowerCase().replace(/^(?:highlight-)?(?:source|text)-/, '');
  const map: Record<string, string> = {
    js: 'javascript', ts: 'typescript', tsx: 'typescript', 'c++': 'cpp', cs: 'csharp', shell: 'bash', 'html-basic': 'xml', html: 'xml',
    'html-markdown-source-gfm-apib': 'markdown', md: 'markdown', gfm: 'markdown', 'gfm-markdown': 'markdown', 'json-with-comments': 'json',
    'css-scss': 'scss', 'css-less': 'less', python: 'python', 'python-console': 'python-repl', toml: 'ini', 'git-config': 'ini',
    'shell-session': 'bash', ruby: 'ruby', objc: 'objectivec', 'objc++': 'objectivec', ps: 'powershell', powershell: 'powershell', yaml: 'yaml',
    dockerfile: 'dockerfile', makefile: 'makefile', 'sql-mysql': 'sql', luau: 'luau', lua: 'lua',
  };
  return map[s] ?? s;
}

/** Languages tried by auto-detection for unlabeled fences (kept small: fewer false positives, faster). */
export const AUTO_SUBSET = [
  'typescript', 'javascript', 'json', 'bash', 'shell', 'python', 'rust', 'go', 'java', 'kotlin', 'csharp', 'cpp', 'c', 'ruby', 'php',
  'lua', 'luau', 'sql', 'yaml', 'xml', 'css', 'scss', 'diff', 'ini', 'markdown', 'swift', 'powershell', 'dockerfile',
];
