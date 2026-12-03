// GitHub-flavored markdown: GitHub renders it (bodyHTML / html media type / POST /markdown) and we sanitize
// the HTML again here (allowlist), rewrite relative links, route github.com links inside the viewer and
// render ```suggestion blocks as a small diff. Plus the comment composer (write / preview).
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Bold, Code, Italic, Link2, List, ListChecks, Quote, FileDiff } from 'lucide-react';
import { bridge } from '@/lib/bridge';
import { parseGitHubUrl } from './route';
import { api } from './api';
import { errorText } from './client';
import { goGh } from './nav';
import { highlightBlocks } from './highlight';
import { keys, MOD_KEY } from '@/lib/platform';

const TAGS = new Set([
  'a', 'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'del', 's', 'ins', 'u', 'mark', 'code', 'pre', 'kbd', 'samp', 'var',
  'blockquote', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'img', 'input', 'details', 'summary', 'span', 'div', 'sup', 'sub',
  'picture', 'source', 'video', 'g-emoji', 'dl', 'dt', 'dd', 'abbr', 'small', 'caption', 'figure', 'figcaption',
]);
const DROP_WITH_CONTENT = new Set(['svg', 'math', 'script', 'style', 'iframe', 'object', 'embed', 'form', 'textarea', 'select', 'button', 'noscript', 'template', 'link', 'meta', 'base']);
const ATTRS: Record<string, string[]> = {
  '*': ['title', 'align', 'lang', 'dir', 'id'],
  a: ['href', 'name'], img: ['src', 'alt', 'width', 'height'], source: ['srcset', 'media', 'type'], video: ['src', 'controls', 'muted', 'loop', 'poster', 'width', 'height'],
  input: ['type', 'checked', 'disabled'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'], ol: ['start'], details: ['open'], 'g-emoji': ['alias'], pre: ['lang'],
};
const CLASS_OK = /^(pl-[\w-]+|language-[\w+#.-]+|highlight(-[\w+#-]+)?|user-mention|team-mention|issue-link|commit-link|task-list-item(-checkbox)?|contains-task-list|markdown-alert(-[\w-]+)?|octicon(-[\w-]+)?|color-fg-[\w-]+|anchor|heading-element|markdown-heading|snippet-clipboard-content|notranslate|position-relative|overflow-auto|js-suggested-changes-blob|suggested-change)$/;

export interface RenderBase { owner: string; repo: string; ref?: string; dir?: string }

function safeUrl(raw: string, kind: 'href' | 'src', base?: RenderBase): string | null {
  const v = raw.trim();
  if (!v) return null;
  if (v.startsWith('#')) return kind === 'href' ? v : null;
  if (/^(https?:|mailto:)/i.test(v)) return v;
  if (kind === 'src' && /^data:image\/(png|gif|jpe?g|webp|svg\+xml);/i.test(v)) return v;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return null; // javascript:, file:, vbscript:…
  if (v.startsWith('//')) return `https:${v}`;
  if (!base) return v.startsWith('/') ? `https://github.com${v}` : null;
  // relative to the rendered file (README in a dir)
  const ref = base.ref ?? 'HEAD';
  const dirParts = (base.dir ?? '').split('/').filter(Boolean);
  const parts = v.startsWith('/') ? [] : [...dirParts];
  for (const p of v.replace(/^\//, '').split('/')) { if (p === '..') parts.pop(); else if (p !== '.') parts.push(p); }
  const path = parts.join('/');
  return kind === 'src'
    ? `https://raw.githubusercontent.com/${base.owner}/${base.repo}/${ref}/${path}`
    : `https://github.com/${base.owner}/${base.repo}/blob/${ref}/${path}`;
}

export interface SuggestionCtx { original: string[] }

/** Sanitizes GitHub-rendered HTML into a fragment (allowlisted tags/attributes, safe URLs). */
export function sanitize(html: string, base?: RenderBase, suggestion?: SuggestionCtx): DocumentFragment {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const out = document.createDocumentFragment();
  const walk = (src: Node, dst: Node) => {
    for (const child of [...src.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) { dst.appendChild(document.createTextNode(child.textContent ?? '')); continue; }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as Element;
      const tag = el.tagName.toLowerCase();
      if (DROP_WITH_CONTENT.has(tag)) continue;
      if (suggestion && isSuggestionBlock(el)) { dst.appendChild(suggestionBlock(el.textContent ?? '', suggestion.original)); continue; }
      if (!TAGS.has(tag)) { walk(el, dst); continue; }
      const n = document.createElement(tag);
      const allowed = [...(ATTRS['*'] ?? []), ...(ATTRS[tag] ?? [])];
      for (const a of [...el.attributes]) {
        const name = a.name.toLowerCase();
        if (name === 'class') {
          const cls = a.value.split(/\s+/).filter((c) => CLASS_OK.test(c));
          if (cls.length) n.setAttribute('class', cls.join(' '));
          continue;
        }
        if (!allowed.includes(name)) continue;
        if (name === 'href' || name === 'src' || name === 'poster') {
          const u = safeUrl(a.value, name === 'href' ? 'href' : 'src', base);
          if (u) n.setAttribute(name, u);
          continue;
        }
        if (name === 'srcset') continue;
        if (name === 'id') { n.setAttribute('id', `gh-${a.value.replace(/^user-content-/, '')}`); continue; }
        n.setAttribute(name, a.value);
      }
      if (tag === 'input') { if (n.getAttribute('type') !== 'checkbox') continue; n.setAttribute('disabled', ''); }
      if (tag === 'img') { n.setAttribute('loading', 'lazy'); n.setAttribute('decoding', 'async'); n.setAttribute('referrerpolicy', 'no-referrer'); }
      if (tag === 'a') n.setAttribute('rel', 'noreferrer noopener');
      walk(el, n);
      dst.appendChild(n);
    }
  };
  walk(doc.body, out);
  return out;
}

function isSuggestionBlock(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'pre' && (el.getAttribute('lang') === 'suggestion' || el.querySelector('code.language-suggestion'))) return true;
  if (tag === 'div' && /highlight-source-suggestion|js-suggested-changes-blob/.test(el.getAttribute('class') ?? '')) return true;
  return false;
}

function suggestionBlock(text: string, original: string[]): HTMLElement {
  const box = document.createElement('div');
  box.className = 'ghm-suggest';
  const head = document.createElement('div');
  head.className = 'ghm-suggest-head';
  head.textContent = 'Suggested change';
  box.appendChild(head);
  const add = (cls: string, sign: string, line: string) => {
    const row = document.createElement('div');
    row.className = `ghm-suggest-row ${cls}`;
    const s = document.createElement('span'); s.className = 'ghm-suggest-sign'; s.textContent = sign;
    const c = document.createElement('code'); c.textContent = line || ' ';
    row.append(s, c);
    box.appendChild(row);
  };
  for (const l of original) add('del', '−', l);
  const next = text.replace(/\n$/, '').split('\n');
  for (const l of next) add('add', '+', l);
  return box;
}

/** Opens github.com links inside the viewer; everything else in the browser. */
export function handleLinkClick(e: React.MouseEvent) {
  const a = (e.target as HTMLElement).closest('a');
  if (!a) return;
  const href = a.getAttribute('href');
  if (!href) return;
  if (href.startsWith('#')) {
    e.preventDefault();
    const t = (e.currentTarget as HTMLElement).querySelector(`#gh-${CSS.escape(href.slice(1).replace(/^user-content-/, ''))}`);
    t?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  e.preventDefault();
  const internal = parseGitHubUrl(href);
  if (internal !== null && !/\/(files|raw)\//.test(href) && !e.ctrlKey && !e.metaKey) goGh(internal);
  else void bridge.win.openExternal(href);
}

/** Renders trusted-after-sanitize HTML. */
export const Html = memo(function Html({ html, base, className, suggestion, empty }: { html: string | null | undefined; base?: RenderBase; className?: string; suggestion?: SuggestionCtx; empty?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const sugKey = suggestion?.original.join('\n');
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.replaceChildren(sanitize(html ?? '', base, suggestion));
    highlightBlocks(el);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, base?.owner, base?.repo, base?.ref, base?.dir, sugKey]);
  if (!html?.trim()) return <div className={`ghm ghm-empty ${className ?? ''}`}>{empty ?? 'No description provided.'}</div>;
  return <div ref={ref} className={`ghm ${className ?? ''}`} onClick={handleLinkClick} />;
});

// ── Composer ────────────────────────────────────────────────────────────────

export interface ComposerProps {
  initial?: string;
  placeholder?: string;
  context?: string; // owner/repo for previews (#123 / @mentions)
  submitLabel: string;
  onSubmit: (body: string) => Promise<unknown>;
  onCancel?: () => void;
  secondary?: { label: string; onClick: (body: string) => Promise<unknown> }[];
  autoFocus?: boolean;
  compact?: boolean;
  /** Lines under the comment, for "Insert suggestion". */
  suggestLines?: string[];
  allowEmpty?: boolean;
}

export function Composer({ initial = '', placeholder = 'Leave a comment', context, submitLabel, onSubmit, onCancel, secondary, autoFocus, compact, suggestLines, allowEmpty }: ComposerProps) {
  const [text, setText] = useState(initial);
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(480, Math.max(compact ? 64 : 96, el.scrollHeight + 2))}px`;
  }, [text, tab, compact]);
  useEffect(() => { if (autoFocus) ta.current?.focus(); }, [autoFocus]);

  const run = async (label: string, fn: (b: string) => Promise<unknown>) => {
    if (!allowEmpty && !text.trim()) return;
    setBusy(label); setErr(null);
    try { await fn(text); setText(''); setTab('write'); }
    catch (e) { setErr(errorText(e)); }
    finally { setBusy(null); }
  };

  const wrap = useCallback((before: string, after = before, linePrefix?: string) => {
    const el = ta.current;
    if (!el) return;
    const { selectionStart: s, selectionEnd: e, value } = el;
    let next: string, caretS: number, caretE: number;
    if (linePrefix) {
      const ls = value.lastIndexOf('\n', s - 1) + 1;
      const block = value.slice(ls, e);
      const lines = block.split('\n').map((l) => linePrefix + l).join('\n');
      next = value.slice(0, ls) + lines + value.slice(e);
      caretS = ls; caretE = ls + lines.length;
    } else {
      const sel = value.slice(s, e);
      next = value.slice(0, s) + before + sel + after + value.slice(e);
      caretS = s + before.length; caretE = caretS + sel.length;
    }
    setText(next);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(caretS, caretE); });
  }, []);

  const insertSuggestion = () => {
    const block = `\`\`\`suggestion\n${(suggestLines ?? []).join('\n')}\n\`\`\`\n`;
    const el = ta.current;
    const pos = el?.selectionStart ?? text.length;
    setText(text.slice(0, pos) + (pos && text[pos - 1] !== '\n' ? '\n' : '') + block + text.slice(pos));
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void run(submitLabel, onSubmit); }
    else if (e.key === 'Escape' && onCancel) { e.preventDefault(); e.stopPropagation(); onCancel(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); wrap('**'); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') { e.preventDefault(); wrap('_'); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') { e.preventDefault(); wrap('`'); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); wrap('[', '](url)'); }
  };

  return (
    <div className={`ghc ${compact ? 'compact' : ''}`} onKeyDown={(e) => e.stopPropagation()}>
      <div className="ghc-head">
        <div className="ghc-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'write'} className={tab === 'write' ? 'on' : ''} onClick={() => setTab('write')}>Write</button>
          <button role="tab" aria-selected={tab === 'preview'} className={tab === 'preview' ? 'on' : ''} onClick={() => setTab('preview')}>Preview</button>
        </div>
        {tab === 'write' && (
          <div className="ghc-tools">
            <ToolBtn icon={Bold} label={keys('Bold (Ctrl B)')} onClick={() => wrap('**')} />
            <ToolBtn icon={Italic} label={keys('Italic (Ctrl I)')} onClick={() => wrap('_')} />
            <ToolBtn icon={Code} label={keys('Code (Ctrl E)')} onClick={() => wrap('`')} />
            <ToolBtn icon={Link2} label={keys('Link (Ctrl K)')} onClick={() => wrap('[', '](url)')} />
            <ToolBtn icon={Quote} label="Quote" onClick={() => wrap('', '', '> ')} />
            <ToolBtn icon={List} label="List" onClick={() => wrap('', '', '- ')} />
            <ToolBtn icon={ListChecks} label="Task list" onClick={() => wrap('', '', '- [ ] ')} />
            {suggestLines && <ToolBtn icon={FileDiff} label="Insert a suggestion" onClick={insertSuggestion} />}
          </div>
        )}
      </div>
      {tab === 'write' ? (
        <textarea ref={ta} className="ghc-input" value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} spellCheck />
      ) : (
        <Preview text={text} context={context} />
      )}
      {err && <div className="ghc-err">{err}</div>}
      <div className="ghc-foot">
        <span className="ghc-hint">Markdown supported · <kbd>{MOD_KEY}</kbd> <kbd>Enter</kbd> to submit</span>
        <div className="ghc-actions">
          {onCancel && <button className="ghx-btn ghost" onClick={onCancel} disabled={!!busy}>Cancel</button>}
          {secondary?.map((s) => (
            <button key={s.label} className="ghx-btn" disabled={!!busy || (!allowEmpty && !text.trim())} onClick={() => void run(s.label, s.onClick)}>
              {busy === s.label ? 'Working…' : s.label}
            </button>
          ))}
          <button className="ghx-btn primary" disabled={!!busy || (!allowEmpty && !text.trim())} onClick={() => void run(submitLabel, onSubmit)}>
            {busy === submitLabel ? 'Working…' : submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function ToolBtn({ icon: I, label, onClick }: { icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; label: string; onClick: () => void }) {
  return <button className="ghc-tool" title={label} aria-label={label} onClick={onClick} onMouseDown={(e) => e.preventDefault()}><I size={14} strokeWidth={1.7} /></button>;
}

function Preview({ text, context }: { text: string; context?: string }) {
  const [html, setHtml] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!text.trim()) { setHtml(''); return; }
    let alive = true;
    setHtml(null);
    api.renderMarkdown(text, context).then((h) => { if (alive) setHtml(h); }).catch((e) => { if (alive) setErr(errorText(e)); });
    return () => { alive = false; };
  }, [text, context]);
  const base = useMemo(() => undefined, []);
  if (err) return <div className="ghc-preview ghm-empty">{err}</div>;
  if (html === null) return <div className="ghc-preview ghm-empty">Rendering…</div>;
  return <div className="ghc-preview"><Html html={html} base={base} empty="Nothing to preview" /></div>;
}
