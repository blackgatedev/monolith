import { useEffect, useState } from 'react';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { ListTree } from 'lucide-react';

interface Item { level: number; text: string; pos: number }

export function TocView({ editor, selected }: ReactNodeViewProps) {
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const collect = () => {
      const out: Item[] = [];
      editor.state.doc.descendants((n, pos) => {
        if (n.type.name === 'heading') { if (n.attrs.level <= 3) out.push({ level: n.attrs.level, text: n.textContent, pos }); return false; }
        return n.type.name === 'columns' || n.type.name === 'column' || n.type.name === 'toggle' || n.type.name === 'toggleBody' || n.type.name === 'callout';
      });
      setItems((prev) => (JSON.stringify(prev) === JSON.stringify(out) ? prev : out));
    };
    collect();
    const on = () => { if (t) clearTimeout(t); t = setTimeout(collect, 250); };
    editor.on('update', on);
    return () => { editor.off('update', on); if (t) clearTimeout(t); };
  }, [editor]);

  const go = (pos: number) => {
    const dom = editor.view.nodeDOM(pos) as HTMLElement | null;
    dom?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    editor.chain().focus().setTextSelection(pos + 1).run();
  };
  const min = Math.min(...items.map((i) => i.level), 3);
  return (
    <NodeViewWrapper className={`mn-toc ${selected ? 'is-selected' : ''}`} contentEditable={false} data-drag-handle="">
      {items.length ? items.map((i) => (
        <button key={i.pos} type="button" className="mn-toc-item" style={{ paddingLeft: (i.level - min) * 16 + 8 }} onClick={() => go(i.pos)}>
          {i.text || <em>Untitled heading</em>}
        </button>
      )) : (
        <div className="mn-toc-empty"><ListTree size={15} /> Add headings to build a table of contents.</div>
      )}
    </NodeViewWrapper>
  );
}
