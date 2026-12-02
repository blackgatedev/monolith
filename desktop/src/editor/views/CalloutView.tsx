import { useRef, useState } from 'react';
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { CALLOUT_ICONS, CALLOUT_VARIANTS, type CalloutVariant, type Icon } from '@monolith/shared';
import { Popover, Menu, type MenuItem } from '@/ui/Popover';
import { IconPickerPopover } from '@/ui/IconPicker';
import { IconView } from '@/ui/IconView';
import { getCtx } from '../lib/context';

const LABEL: Record<CalloutVariant, string> = { default: 'Default', note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' };

function iconFromAttr(s: string): Icon {
  if (s.startsWith('lucide:')) return { type: 'lucide', name: s.slice(7) };
  return { type: 'emoji', value: s };
}

export function CalloutView({ node, updateAttributes, editor }: ReactNodeViewProps) {
  const btn = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const [picker, setPicker] = useState(false);
  const variant = (node.attrs.variant ?? 'default') as CalloutVariant;
  const icon = String(node.attrs.icon || CALLOUT_ICONS[variant]);

  const items: MenuItem[] = [
    ...CALLOUT_VARIANTS.map((v, i): MenuItem => ({
      id: v, label: LABEL[v], checked: v === variant, section: i === 0 ? 'Style' : undefined,
      icon: () => <span className="mn-swatch" data-variant={v} />,
      onSelect: () => {
        const keepIcon = icon !== CALLOUT_ICONS[variant];
        updateAttributes({ variant: v, icon: keepIcon ? icon : CALLOUT_ICONS[v] });
      },
    })),
    { id: 'icon', label: 'Change icon…', separatorBefore: true, onSelect: () => setTimeout(() => setPicker(true), 0) },
  ];

  return (
    <NodeViewWrapper className="mn-callout" data-variant={variant} data-block-color={node.attrs.blockColor ?? undefined}>
      <button
        ref={btn}
        type="button"
        className="mn-callout-icon"
        contentEditable={false}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.isEditable && setMenu(true)}
        aria-label="Callout style"
      >
        <IconView icon={iconFromAttr(icon)} size={18} />
      </button>
      <NodeViewContent className="mn-callout-content" />
      <Popover open={menu} anchor={btn.current} onClose={() => setMenu(false)}>
        <Menu items={items} onClose={() => setMenu(false)} />
      </Popover>
      <IconPickerPopover
        open={picker}
        anchor={btn.current}
        onClose={() => setPicker(false)}
        spaceId={getCtx(editor).spaceId}
        value={iconFromAttr(icon)}
        allowRemove={false}
        onChange={(i) => {
          if (!i) return;
          updateAttributes({ icon: i.type === 'emoji' ? i.value : i.type === 'lucide' ? `lucide:${i.name}` : CALLOUT_ICONS[variant] });
        }}
      />
    </NodeViewWrapper>
  );
}
