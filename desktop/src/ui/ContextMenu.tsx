import { useCallback, useState } from 'react';
import { Menu, Popover, type MenuItem } from './Popover';

/** Right-click menus: `const cm = useContextMenu(); <div onContextMenu={cm.onContextMenu}/> {cm.render(items)}` */
export function useContextMenu() {
  const [at, setAt] = useState<DOMRect | null>(null);
  const onContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setAt(new DOMRect(e.clientX, e.clientY, 0, 0));
  }, []);
  const close = useCallback(() => setAt(null), []);
  return {
    onContextMenu,
    openAt: (r: DOMRect) => setAt(r),
    close,
    isOpen: !!at,
    render: (items: MenuItem[]) => (
      <Popover open={!!at} anchor={at} onClose={close} offset={2}>
        <Menu items={items} onClose={close} />
      </Popover>
    ),
  };
}
