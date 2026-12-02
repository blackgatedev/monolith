export function relTime(ts: number, now = Date.now()): string {
  const s = Math.max(0, (now - ts) / 1000);
  if (s < 45) return 'Just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  const d = new Date(ts);
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  if (ts >= today.getTime()) return `${Math.round(s / 3600)}h ago`;
  if (ts >= today.getTime() - 86_400_000) return 'Yesterday';
  if (ts >= today.getTime() - 6 * 86_400_000) return d.toLocaleDateString([], { weekday: 'long' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) });
}

export function timeOfDay(h = new Date().getHours()): string {
  if (h < 5) return 'evening';
  if (h < 12) return 'morning';
  if (h < 17) return 'afternoon';
  return 'evening';
}

export function interpolate(tpl: string, name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? '';
  return tpl.replace(/\{timeOfDay\}/g, timeOfDay()).replace(/\{firstName\}/g, first).replace(/,\s*$/, '');
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
