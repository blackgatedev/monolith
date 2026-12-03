import { useRef, useState } from 'react';
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { Check, ChevronDown, Copy, WrapText } from 'lucide-react';
import { Popover, Menu, type MenuItem } from '@/ui/Popover';
import { Tooltip } from '@/ui/Tooltip';

export const LANGUAGES: [id: string, label: string][] = [
  ['plaintext', 'Plain text'], ['typescript', 'TypeScript'], ['javascript', 'JavaScript'], ['tsx', 'TSX'], ['jsx', 'JSX'],
  ['json', 'JSON'], ['python', 'Python'], ['rust', 'Rust'], ['go', 'Go'], ['java', 'Java'], ['kotlin', 'Kotlin'],
  ['swift', 'Swift'], ['c', 'C'], ['cpp', 'C++'], ['csharp', 'C#'], ['php', 'PHP'], ['ruby', 'Ruby'], ['bash', 'Bash'],
  ['shell', 'Shell'], ['powershell', 'PowerShell'], ['sql', 'SQL'], ['xml', 'HTML / XML'], ['css', 'CSS'], ['scss', 'SCSS'],
  ['markdown', 'Markdown'], ['yaml', 'YAML'], ['ini', 'TOML / INI'], ['graphql', 'GraphQL'], ['diff', 'Diff'], ['lua', 'Lua'], ['luau', 'Luau'], ['dockerfile', 'Dockerfile'],
  ['r', 'R'], ['perl', 'Perl'], ['makefile', 'Makefile'], ['objectivec', 'Objective-C'], ['vbnet', 'VB.NET'], ['wasm', 'WebAssembly'],
];
const ALIASES: Record<string, string> = { ts: 'typescript', js: 'javascript', py: 'python', rs: 'rust', sh: 'bash', zsh: 'bash', html: 'xml', md: 'markdown', yml: 'yaml', toml: 'ini', 'c++': 'cpp', cs: 'csharp', ps1: 'powershell', golang: 'go', roblox: 'luau', docker: 'dockerfile', text: 'plaintext', txt: 'plaintext' };
export const normalizeLang = (l: string | null | undefined) => (l ? ALIASES[l.toLowerCase()] ?? l.toLowerCase() : null);

export function CodeBlockView({ node, updateAttributes, editor }: ReactNodeViewProps) {
  const lang = normalizeLang(node.attrs.language) ?? 'plaintext';
  const label = LANGUAGES.find(([id]) => id === lang)?.[1] ?? lang;
  const btn = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const wrap = !!node.attrs.wrap;

  const items: MenuItem[] = LANGUAGES.map(([id, l]) => ({ id, label: l, checked: id === lang, onSelect: () => updateAttributes({ language: id === 'plaintext' ? null : id }) }));

  const copy = async () => {
    try { await navigator.clipboard.writeText(node.textContent); } catch { /* clipboard unavailable */ }
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <NodeViewWrapper className="mn-code" data-wrap={wrap ? 'true' : 'false'}>
      <div className="mn-code-bar" contentEditable={false} onMouseDown={(e) => e.preventDefault()}>
        <button ref={btn} type="button" className="mn-code-lang" disabled={!editor.isEditable} onClick={() => setMenu(true)}>
          {label}<ChevronDown size={12} />
        </button>
        <span className="mn-code-actions">
          <Tooltip content={wrap ? 'Disable wrap' : 'Wrap lines'}>
            <button type="button" className={wrap ? 'is-active' : ''} onClick={() => updateAttributes({ wrap: !wrap })}><WrapText size={13} /></button>
          </Tooltip>
          <Tooltip content="Copy code">
            <button type="button" onClick={copy} className={copied ? 'is-done' : ''}>{copied ? <Check size={13} /> : <Copy size={13} />}</button>
          </Tooltip>
        </span>
      </div>
      <pre spellCheck={false}>
        <NodeViewContent<'code'> as="code" className={`hljs language-${lang}`} />
      </pre>
      <Popover open={menu} anchor={btn.current} onClose={() => setMenu(false)} width={200}>
        <Menu items={items} onClose={() => setMenu(false)} />
      </Popover>
    </NodeViewWrapper>
  );
}
