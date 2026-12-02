// KaTeX math (inline + block). Click to edit; Enter commits, Esc cancels, empty + Backspace deletes.
import { useEffect, useMemo, useRef, useState } from 'react';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import katex from 'katex';
import 'katex/dist/katex.min.css';

export function MathView({ node, updateAttributes, deleteNode, selected, editor, getPos }: ReactNodeViewProps) {
  const block = node.type.name === 'blockMath';
  const latex = String(node.attrs.latex ?? '');
  const [editing, setEditing] = useState(!latex && editor.isEditable);
  const [draft, setDraft] = useState(latex);
  const ta = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { if (!editing) setDraft(latex); }, [latex, editing]);
  useEffect(() => {
    if (editing) requestAnimationFrame(() => { ta.current?.focus(); ta.current?.select(); });
  }, [editing]);

  const html = useMemo(() => {
    const src = editing ? draft : latex;
    if (!src.trim()) return '';
    try { return katex.renderToString(src, { displayMode: block, throwOnError: false, strict: 'ignore' }); }
    catch { return ''; }
  }, [editing, draft, latex, block]);

  const commit = (moveAfter = true) => {
    const v = draft.trim();
    setEditing(false);
    if (!v) { deleteNode(); editor.commands.focus(); return; }
    if (v !== latex) updateAttributes({ latex: v });
    if (moveAfter) {
      const pos = typeof getPos === 'function' ? getPos() : undefined;
      if (pos !== undefined) editor.chain().focus().setTextSelection(pos + node.nodeSize).run();
    }
  };

  const open = () => { if (editor.isEditable) { setDraft(latex); setEditing(true); } };

  return (
    <NodeViewWrapper
      as={block ? 'div' : 'span'}
      className={`mn-math ${block ? 'mn-math-block' : 'mn-math-inline'} ${selected ? 'is-selected' : ''} ${editing ? 'is-editing' : ''}`}
      contentEditable={false}
    >
      <span
        className="mn-math-render"
        onClick={open}
        dangerouslySetInnerHTML={{ __html: html || `<span class="mn-math-empty">${block ? 'Add a TeX equation' : 'TeX'}</span>` }}
      />
      {editing && (
        <span className="mn-math-editor" onMouseDown={(e) => e.stopPropagation()}>
          <textarea
            ref={ta}
            value={draft}
            spellCheck={false}
            rows={block ? Math.min(8, Math.max(2, draft.split('\n').length)) : 1}
            placeholder={block ? 'E = mc^2' : 'x^2'}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => commit(false)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter' && (!block || e.metaKey || e.ctrlKey || !e.shiftKey) && !(block && e.shiftKey)) { e.preventDefault(); commit(); }
              else if (e.key === 'Escape') { e.preventDefault(); setDraft(latex); setEditing(false); if (!latex) deleteNode(); editor.commands.focus(); }
              else if (e.key === 'Backspace' && !draft) { e.preventDefault(); deleteNode(); editor.commands.focus(); }
            }}
          />
          <span className="mn-math-hint">{block ? '⇧↵ newline · ↵ done' : '↵ done'}</span>
        </span>
      )}
    </NodeViewWrapper>
  );
}
