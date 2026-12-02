import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/** Minimal fixed-row-height virtualizer. Rows are arbitrary; only visible ones render. */
export function VirtualList<T>({ rows, rowHeight, height, renderRow, overscan = 4, className, resetKey }: {
  rows: T[]; rowHeight: number; height: number; renderRow: (row: T, index: number) => ReactNode; overscan?: number; className?: string; resetKey?: unknown;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  useLayoutEffect(() => { if (ref.current) { ref.current.scrollTop = 0; setTop(0); } }, [resetKey]);
  const start = Math.max(0, Math.floor(top / rowHeight) - overscan);
  const end = Math.min(rows.length, Math.ceil((top + height) / rowHeight) + overscan);
  const items: ReactNode[] = [];
  for (let i = start; i < end; i++) {
    items.push(
      <div key={i} style={{ position: 'absolute', top: i * rowHeight, left: 0, right: 0, height: rowHeight }}>{renderRow(rows[i]!, i)}</div>,
    );
  }
  return (
    <div ref={ref} className={className} style={{ height, overflowY: 'auto', position: 'relative' }} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
      <div style={{ height: rows.length * rowHeight, position: 'relative' }}>{items}</div>
    </div>
  );
}

export function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}
