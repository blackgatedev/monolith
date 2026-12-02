import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import type { EditorEvents } from '@tiptap/core';
import { motion } from 'motion/react';
import { CaseSensitive, ChevronDown, ChevronUp, Replace, X } from 'lucide-react';
import { Tooltip } from '@/ui/Tooltip';
import { findApi, findKey } from '../extensions/behavior';

export function FindBar({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [q, setQ] = useState(() => {
    const { from, to } = editor.state.selection;
    const sel = editor.state.doc.textBetween(from, to, ' ');
    return sel && sel.length < 80 && !sel.includes('\n') ? sel : findApi.state(editor)?.query ?? '';
  });
  const [rep, setRep] = useState('');
  const [showRep, setShowRep] = useState(false);
  const [cs, setCs] = useState(false);
  const [, force] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  useEffect(() => { findApi.set(editor, { query: q, caseSensitive: cs, index: 0 }); findApi.reveal(editor); }, [q, cs, editor]);
  useEffect(() => {
    const on = ({ transaction }: EditorEvents['transaction']) => {
      if (transaction.getMeta(findKey) || transaction.docChanged) force((n) => n + 1);
    };
    editor.on('transaction', on);
    return () => { editor.off('transaction', on); findApi.clear(editor); };
  }, [editor]);

  const st = findApi.state(editor);
  const total = st?.matches.length ?? 0;
  const cur = total ? (st?.index ?? 0) + 1 : 0;
  const close = () => { findApi.clear(editor); onClose(); editor.commands.focus(); };

  return (
    <motion.div
      className="mn-find"
      initial={{ opacity: 0, transform: 'translateY(-6px)' }}
      animate={{ opacity: 1, transform: 'translateY(0px)' }}
      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }}
    >
      <div className="mn-find-row">
        <input
          ref={input}
          value={q}
          placeholder="Find in page"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); findApi.go(editor, e.shiftKey ? -1 : 1); } }}
        />
        <span className="mn-find-count">{q ? `${cur}/${total}` : ''}</span>
        <Tooltip content="Match case"><button type="button" className={cs ? 'is-on' : ''} onClick={() => setCs(!cs)}><CaseSensitive size={15} /></button></Tooltip>
        <Tooltip content="Previous" shortcut="Shift+Enter"><button type="button" onClick={() => findApi.go(editor, -1)} disabled={!total}><ChevronUp size={15} /></button></Tooltip>
        <Tooltip content="Next" shortcut="Enter"><button type="button" onClick={() => findApi.go(editor, 1)} disabled={!total}><ChevronDown size={15} /></button></Tooltip>
        {editor.isEditable && <Tooltip content="Replace"><button type="button" className={showRep ? 'is-on' : ''} onClick={() => setShowRep(!showRep)}><Replace size={15} /></button></Tooltip>}
        <Tooltip content="Close" shortcut="Esc"><button type="button" onClick={close}><X size={15} /></button></Tooltip>
      </div>
      {showRep && editor.isEditable && (
        <div className="mn-find-row">
          <input value={rep} placeholder="Replace with" onChange={(e) => setRep(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); findApi.replace(editor, rep); } }} />
          <button type="button" className="mn-find-text" disabled={!total} onClick={() => findApi.replace(editor, rep)}>Replace</button>
          <button type="button" className="mn-find-text" disabled={!total} onClick={() => findApi.replaceAll(editor, rep)}>All</button>
        </div>
      )}
    </motion.div>
  );
}
