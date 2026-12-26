const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
export const country = (v: string) =>
  /^[a-z]{2}$/i.test(v) ? (regions.of(v.toUpperCase()) ?? 'an unknown country') : v;
export const stepName = (v: string) => v.replace(/^\s*\d+\s*[.):-]?\s*/, '').trim() || 'the next step';
export const productName = (key: string, name?: string | null) =>
  name?.trim() && !/^\d+$/.test(name.trim()) ? name.trim() : 'a product (ID ' + key + ')';
export const compact = (n: number) =>
  new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 2 }).format(Math.abs(n));
export const short = (s: string, max = 70) => {
  const clean = s
    .replace(/\s*·\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
};
