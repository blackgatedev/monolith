// Selection toolbar: turn into, marks, link editor, color, alignment.
import { memo, useEffect, useRef, useState } from 'react';
import { useEditorState, type Editor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { NodeSelection } from '@tiptap/pm/state';
import {
  AlignCenter, AlignLeft, AlignRight, Baseline, Bold, Check, ChevronDown, Code, Italic, Link2, Strikethrough, Trash2, Underline,
} from 'lucide-react';
import { Tooltip } from '@/ui/Tooltip';
import { currentKind, turnInto, type TurnInto } from '../lib/blocks';
import { BLOCK_COLORS } from '../extensions/nodes';

export const KIND_LABEL: Record<TurnInto, string> = {
  paragraph: 'Text', h1: 'Heading 1', h2: 'Heading 2', h3: 'Heading 3', h4: 'Heading 4', h5: 'Heading 5', h6: 'Heading 6',
  bulletList: 'Bulleted list', orderedList: 'Numbered list', taskList: 'To-do list', blockquote: 'Quote', callout: 'Callout',
  toggle: 'Toggle', codeBlock: 'Code',
};
export const TURN_INTO_ORDER: TurnInto[] = ['paragraph', 'h1', 'h2', 'h3', 'taskList', 'bulletList', 'orderedList', 'toggle', 'blockquote', 'callout', 'codeBlock'];

type Panel = null | 'turn' | 'color' | 'align' | 'link';

interface BarState {
  bold: boolean; italic: boolean; underline: boolean; strike: boolean; code: boolean;
  link: string | null; kind: TurnInto; align: string; color: string | null; bg: string | null;
}

const shallowEq = (a: BarState | null, b: BarState | null) => {
  if (a === b) return true;
  if (!a || !b) return false;
  return (Object.keys(a) as (keyof BarState)[]).every((k) => a[k] === b[k]);
};

const mod = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+';

function Btn({ on, label, keys, onClick, children }: { on?: boolean; label: string; keys?: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip content={label} shortcut={keys} side="top">
      <button type="button" className={`mn-bb-btn ${on ? 'is-on' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={onClick} aria-label={label} aria-pressed={on}>
        {children}
      </button>
    </Tooltip>
  );
}

export const BubbleBar = memo(function BubbleBar({ editor }: { editor: Editor }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }): BarState | null => {
      if (!e || e.state.selection.empty) return null;
      return {
        bold: e.isActive('bold'), italic: e.isActive('italic'), underline: e.isActive('underline'),
        strike: e.isActive('strike'), code: e.isActive('code'),
        link: (e.getAttributes('link').href as string | undefined) ?? null,
        kind: currentKind(e),
        align: e.isActive({ textAlign: 'center' }) ? 'center' : e.isActive({ textAlign: 'right' }) ? 'right' : 'left',
        color: (e.getAttributes('textColor').color as string | undefined) ?? null,
        bg: e.isActive('highlight') ? ((e.getAttributes('highlight').color as string | undefined) ?? 'default') : null,
      };
    },
    equalityFn: shallowEq,
  });
  const [panel, setPanel] = useState<Panel>(null);
  const [href, setHref] = useState('');
  const linkInput = useRef<HTMLInputElement>(null);

  useEffect(() => { if (!s) setPanel(null); }, [s]);
  useEffect(() => { if (panel === 'link') { setHref(s?.link ?? ''); requestAnimationFrame(() => linkInput.current?.focus()); } }, [panel]); // eslint-disable-line react-hooks/exhaustive-deps

  const chain = () => editor.chain().focus();
  const toggle = (p: Panel) => setPanel((cur) => (cur === p ? null : p));
  const applyLink = () => {
    const v = href.trim();
    if (!v) chain().extendMarkRange('link').unsetLink().run();
    else {
      const url = /^(https?:|mailto:|monolith:|\/|#)/i.test(v) ? v : /^[\w.+-]+@[\w-]+\.[\w.]+$/.test(v) ? `mailto:${v}` : `https://${v}`;
      chain().extendMarkRange('link').setLink({ href: url }).run();
    }
    setPanel(null);
  };


  return (
    <BubbleMenu
      editor={editor}
      options={{ placement: 'top', offset: 10, flip: true, shift: { padding: 12 } }}
      shouldShow={({ editor: e, state, from, to }) => {
        if (!e.isEditable || from === to) return false;
        if (state.selection instanceof NodeSelection) return false;
        if (e.isActive('codeBlock')) return false;
        return state.doc.textBetween(from, to, ' ', ' ').trim().length > 0;
      }}
      className="mn-bubble"
    >
      {s && (
        <div className="mn-bb" onKeyDown={(e) => { if (e.key === 'Escape') { setPanel(null); editor.commands.focus(); } }}>
          {panel === 'link' ? (
            <div className="mn-bb-link">
              <Link2 size={14} className="mn-bb-link-icon" />
              <input
                ref={linkInput}
                value={href}
                placeholder="Paste or type a link…"
                onChange={(e) => setHref(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyLink(); } }}
              />
              <button type="button" className="mn-bb-btn" onClick={applyLink} aria-label="Apply link"><Check size={14} /></button>
              {s.link && <button type="button" className="mn-bb-btn" onClick={() => { chain().extendMarkRange('link').unsetLink().run(); setPanel(null); }} aria-label="Remove link"><Trash2 size={14} /></button>}
            </div>
          ) : (
            <>
              <button type="button" className={`mn-bb-turn ${panel === 'turn' ? 'is-on' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => toggle('turn')}>
                {KIND_LABEL[s.kind]}<ChevronDown size={12} />
              </button>
              <span className="mn-bb-sep" />
              <Btn on={s.bold} label="Bold" keys={`${mod}B`} onClick={() => chain().toggleBold().run()}><Bold size={15} strokeWidth={2.2} /></Btn>
              <Btn on={s.italic} label="Italic" keys={`${mod}I`} onClick={() => chain().toggleItalic().run()}><Italic size={15} /></Btn>
              <Btn on={s.underline} label="Underline" keys={`${mod}U`} onClick={() => chain().toggleUnderline().run()}><Underline size={15} /></Btn>
              <Btn on={s.strike} label="Strikethrough" keys={`${mod}Shift+S`} onClick={() => chain().toggleStrike().run()}><Strikethrough size={15} /></Btn>
              <Btn on={s.code} label="Inline code" keys={`${mod}E`} onClick={() => chain().toggleCode().run()}><Code size={15} /></Btn>
              <span className="mn-bb-sep" />
              <Btn on={!!s.link} label={s.link ? 'Edit link' : 'Link'} onClick={() => setPanel('link')}><Link2 size={15} /></Btn>
              <Btn on={panel === 'color' || !!s.color || !!s.bg} label="Color" onClick={() => toggle('color')}>
                <span className="mn-bb-color" data-color={s.color ?? undefined} data-bg={s.bg ?? undefined}><Baseline size={15} /></span>
              </Btn>
              <Btn on={panel === 'align'} label="Align" onClick={() => toggle('align')}>
                {s.align === 'center' ? <AlignCenter size={15} /> : s.align === 'right' ? <AlignRight size={15} /> : <AlignLeft size={15} />}
              </Btn>
            </>
          )}

          {panel === 'turn' && (
            <div className="mn-bb-panel mn-bb-panel-turn" onMouseDown={(e) => e.preventDefault()}>
              <div className="mn-bb-panel-title">Turn into</div>
              {TURN_INTO_ORDER.map((k) => (
                <button key={k} type="button" className={`mn-bb-row ${k === s.kind ? 'is-on' : ''}`} onClick={() => { turnInto(editor, k); setPanel(null); }}>
                  <span>{KIND_LABEL[k]}</span>{k === s.kind && <Check size={13} />}
                </button>
              ))}
            </div>
          )}
          {panel === 'color' && (
            <div className="mn-bb-panel mn-bb-panel-color" onMouseDown={(e) => e.preventDefault()}>
              <div className="mn-bb-panel-title">Text</div>
              <div className="mn-bb-swatches">
                <button type="button" className={`mn-sw ${!s.color ? 'is-on' : ''}`} onClick={() => chain().setTextColor(null).run()} aria-label="Default text color">A</button>
                {BLOCK_COLORS.map((c) => (
                  <button key={c} type="button" className={`mn-sw ${s.color === c ? 'is-on' : ''}`} data-color={c} onClick={() => chain().setTextColor(c).run()} aria-label={`${c} text`}>A</button>
                ))}
              </div>
              <div className="mn-bb-panel-title">Background</div>
              <div className="mn-bb-swatches">
                <button type="button" className={`mn-sw mn-sw-bg ${!s.bg ? 'is-on' : ''}`} onClick={() => chain().unsetHighlight().run()} aria-label="No background">A</button>
                {(['default', ...BLOCK_COLORS] as const).map((c) => (
                  <button key={c} type="button" className={`mn-sw mn-sw-bg ${s.bg === c ? 'is-on' : ''}`} data-bg={c} onClick={() => chain().setHighlight({ color: c === 'default' ? '' : c }).run()} aria-label={`${c} background`}>A</button>
                ))}
              </div>
            </div>
          )}
          {panel === 'align' && (
            <div className="mn-bb-panel mn-bb-panel-align" onMouseDown={(e) => e.preventDefault()}>
              {([['left', AlignLeft, 'Left'], ['center', AlignCenter, 'Center'], ['right', AlignRight, 'Right']] as const).map(([a, I, l]) => (
                <button key={a} type="button" className={`mn-bb-row ${s.align === a ? 'is-on' : ''}`} onClick={() => { chain().setTextAlign(a).run(); setPanel(null); }}>
                  <I size={14} /><span>{l}</span>{s.align === a && <Check size={13} />}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </BubbleMenu>
  );
});
