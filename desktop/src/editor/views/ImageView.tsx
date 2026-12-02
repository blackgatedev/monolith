// Image block: resize handles (both edges, symmetric when centered), caption, alignment toolbar.
import { useRef, useState } from 'react';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { AlignCenter, AlignLeft, AlignRight, Maximize2, Trash2 } from 'lucide-react';
import { useAssetUrl } from '@/ui/IconView';
import { Tooltip } from '@/ui/Tooltip';

export function ImageView({ node, updateAttributes, deleteNode, selected, editor }: ReactNodeViewProps) {
  const { assetId, src, alt, width, align } = node.attrs as { assetId: string | null; src: string | null; alt: string | null; width: number | null; align: 'left' | 'center' | 'right' };
  const assetUrl = useAssetUrl(assetId);
  const url = assetId ? assetUrl : src ?? '';
  const fig = useRef<HTMLDivElement>(null);
  const [liveW, setLiveW] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const editable = editor.isEditable;

  const startResize = (side: -1 | 1) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = fig.current;
    if (!el) return;
    const container = el.parentElement?.getBoundingClientRect().width ?? 720;
    const startX = e.clientX;
    const startW = el.getBoundingClientRect().width;
    const mult = align === 'center' ? 2 : 1;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    let w = startW;
    const move = (ev: PointerEvent) => {
      w = Math.round(Math.min(container, Math.max(96, startW + side * (ev.clientX - startX) * mult)));
      setLiveW(w);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setLiveW(null);
      updateAttributes({ width: w >= container - 2 ? null : w });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const w = liveW ?? width;
  return (
    <NodeViewWrapper className={`mn-image ${selected ? 'is-selected' : ''}`} data-align={align} data-drag-handle="">
      <div className="mn-image-frame" ref={fig} style={{ width: w ? `${w}px` : '100%' }} contentEditable={false}>
        {url && !failed ? (
          <img src={url} alt={alt ?? ''} draggable={false} onError={() => setFailed(true)} onLoad={() => setFailed(false)} />
        ) : (
          <div className="mn-image-missing">{failed ? 'Image unavailable' : 'Loading image…'}</div>
        )}
        {editable && (
          <>
            <span className="mn-resize mn-resize-l" onPointerDown={startResize(-1)} />
            <span className="mn-resize mn-resize-r" onPointerDown={startResize(1)} />
            <div className="mn-image-toolbar" onMouseDown={(e) => e.preventDefault()}>
              {([['left', AlignLeft, 'Align left'], ['center', AlignCenter, 'Center'], ['right', AlignRight, 'Align right']] as const).map(([a, I, label]) => (
                <Tooltip key={a} content={label}>
                  <button type="button" className={align === a ? 'is-active' : ''} onClick={() => updateAttributes({ align: a })}><I size={14} /></button>
                </Tooltip>
              ))}
              <Tooltip content="Full width"><button type="button" onClick={() => updateAttributes({ width: null })}><Maximize2 size={14} /></button></Tooltip>
              <span className="mn-tb-sep" />
              <Tooltip content="Delete"><button type="button" onClick={() => deleteNode()}><Trash2 size={14} /></button></Tooltip>
            </div>
          </>
        )}
      </div>
      {(editable || alt) && (
        <input
          className={`mn-image-caption ${alt ? 'has-value' : ''}`}
          value={alt ?? ''}
          readOnly={!editable}
          placeholder="Add a caption…"
          onChange={(e) => updateAttributes({ alt: e.target.value || null })}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') { e.preventDefault(); editor.commands.focus(); }
          }}
          style={{ width: w ? `${w}px` : '100%' }}
        />
      )}
    </NodeViewWrapper>
  );
}
