// Profit: what the Robux you earned are worth in dollars through DevEx, minus what you paid Roblox for ads.
// Qualifying U.S. 18+ spend converts at the higher rate; everything else at the standard rate.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { RbxGame, RbxPoint, RbxRange, SeriesResult } from '@monolith/shared';
import { RBX_RANGE_MS } from '@monolith/shared';
import { TimeChart } from './charts';
import { fmt } from './format';
import { errorText, rbx } from './api';
import { DEVEX_ADULT, DEVEX_STANDARD, computeProfit, isAdultValue, type Day } from './profitMath';

const D = 86_400_000;
const usd = (v: number | null | undefined) => (v == null ? '—' : (v < 0 ? '−' : '') + fmt(Math.abs(v), 'usd'));
const usdExact = (v: number) => (v < 0 ? '−$' : '$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Trailing n-day mean of net profit; null until n days exist. */
function rolling(days: Day[], from: number, n = 7): RbxPoint[] {
  const out: RbxPoint[] = [];
  for (let i = 0; i < days.length; i++) {
    if (days[i]!.t < from) continue;
    const win = days.slice(Math.max(0, i - n + 1), i + 1).filter((d) => d.t > days[i]!.t - n * D);
    out.push({ t: days[i]!.t, v: win.length >= Math.min(n, 4) ? win.reduce((a, d) => a + d.net, 0) / win.length : null, s: 'valid' });
  }
  return out;
}

function useQualifies(gameId: string): [boolean, (v: boolean) => void] {
  const key = 'rx-devex18:' + gameId;
  const [on, setOn] = useState(() => { try { return localStorage.getItem(key) !== '0'; } catch { return true; } });
  return [on, (v) => { setOn(v); try { localStorage.setItem(key, v ? '1' : '0'); } catch { /* private mode */ } }];
}

export function ProfitSection({ game, range }: { game: RbxGame; range: RbxRange }) {
  const ref = useRef<HTMLElement>(null);
  const [seen, setSeen] = useState(false);
  const [data, setData] = useState<{ base: SeriesResult; us: SeriesResult | null; all: SeriesResult | null; from: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [qualifies, setQualifies] = useQualifies(game.id);
  const [view, setView] = useState<'daily' | 'total'>('daily');

  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { setSeen(true); io.disconnect(); } }, { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  useEffect(() => {
    if (!seen) return;
    let live = true;
    // A trend needs a few weeks even when the page shows 7 days; fetch 6 extra days to seed the 7-day average.
    const to = Math.floor(Date.now() / D) * D + D;
    const from = to - Math.max(RBX_RANGE_MS[range], 28 * D);
    const q = { granularity: 'day' as const, from: from - 6 * D, to };
    Promise.all([
      rbx.series(game.id, { ...q, metrics: ['DailyRevenue', 'SponsoredAdsSpendUsd'] }),
      rbx.series(game.id, { ...q, metrics: ['DailyRevenue'], breakdown: 'UserO18Eligibility', filter: { Country: 'US' } }).catch(() => null),
      rbx.series(game.id, { ...q, metrics: ['DailyRevenue'], breakdown: 'UserO18Eligibility' }).catch(() => null),
    ]).then(([base, us, all]) => { if (live) { setData({ base, us, all, from }); setErr(null); } })
      .catch((e) => { if (live) setErr(errorText(e)); });
    return () => { live = false; };
  }, [seen, game.id, range]);

  const p = useMemo(() => {
    if (!data) return null;
    const revenue = data.base.series.find((s) => s.metric === 'DailyRevenue');
    const spend = data.base.series.find((s) => s.metric === 'SponsoredAdsSpendUsd');
    const all = computeProfit({ revenue, spend, usSplit: data.us, allSplit: data.all, qualifies });
    const days = all.days.filter((d) => d.t >= data.from);
    if (!days.length) return { ...all, days, revenue };
    const sumOf = (k: keyof Day) => days.reduce((a, d) => a + d[k], 0);
    const value = sumOf('value'), spent = sumOf('spend'), net = value - spent, robux = sumOf('robux'), adult = sumOf('adultRobux');
    const trend = rolling(all.days, data.from);
    let run = 0;
    const cumulative: RbxPoint[] = days.map((d) => ({ t: d.t, v: (run += d.net), s: 'valid' }));
    const measured = trend.filter((x) => x.v != null);
    const half = Math.floor(measured.length / 2);
    const early = half >= 3 ? measured.slice(0, half).reduce((a, x) => a + x.v!, 0) / half : null;
    const late = half >= 3 ? measured.slice(-half).reduce((a, x) => a + x.v!, 0) / half : null;
    const adDays = days.filter((d) => d.spend > 0).length;
    return { ...all, days, revenue, value, spent, net, robux, adult, trend, cumulative, early, late, adDays };
  }, [data, qualifies]);

  const s = p && 'value' in p ? p : null;
  const headline = !s ? 'Is it profitable?'
    : s.spent === 0 ? `${usd(s.value)} earned, no ad spend`
    : s.net >= 0 ? `Profitable: ${usd(s.net)} ahead after ads`
    : s.late != null && s.early != null && s.late > s.early ? `${usd(-s.net)} short, but closing the gap`
    : `${usd(-s.net)} short of breaking even`;
  const unit = s && s.spent > 0 ? s.value / s.spent : null;

  return <section id="rx-profit" className="rx-section" ref={ref} data-tour="rx-profit">
    <header className="rx-sec-head"><div><span className="rx-kicker">Profit</span><h2>{headline}</h2></div>
      <span className="rx-sec-note">DevEx value of Robux earned, minus ad spend · {data ? `${s?.days.length ?? 0} complete days` : ''}</span>
    </header>
    {err ? <div className="rx-unavail" data-a="error"><b>Couldn’t load profit</b><span>{err}</span></div>
      : !p ? <div className="rx-skel" style={{ height: 260 }} />
      : !s ? <div className="rx-unavail" data-a={p.revenue?.availability ?? 'error'}><b>No revenue days yet</b><span>Profit appears once Roblox reports a complete day of revenue.</span></div>
      : <>
        <div className="rx-profit-kpis">
          <div><span>DevEx value</span><b>{usd(s.value)}</b><small>{fmt(s.robux, 'robux')} earned</small></div>
          <div><span>Ad spend</span><b>{usd(s.spent)}</b><small>{s.adDays} day{s.adDays === 1 ? '' : 's'} with ads</small></div>
          <div data-mood={s.net >= 0 ? 'good' : 'bad'}><span>Profit</span><b>{usd(s.net)}</b><small>{s.net >= 0 ? 'after ads' : 'to break even'}</small></div>
          <div data-mood={unit == null ? undefined : unit >= 1 ? 'good' : 'bad'}><span>Back per $1 of ads</span><b>{unit == null ? '—' : usdExact(unit)}</b><small>{unit == null ? 'no ad spend' : unit >= 1 ? 'pays for itself' : 'below $1.00'}</small></div>
        </div>
        <div className="rx-grid rx-grid-money">
          <div className="rx-card rx-card-wide">
            <div className="rx-card-h"><b>{view === 'daily' ? 'Profit per day, 7-day average' : 'Running profit'}</b>
              <small>{s.early != null && s.late != null && view === 'daily'
                ? s.late > s.early ? `Improving: ${usd(s.early)} → ${usd(s.late)} a day` : s.late < s.early ? `Slipping: ${usd(s.early)} → ${usd(s.late)} a day` : 'Flat'
                : view === 'total' ? 'Above zero means you’ve made back what you spent' : ''}</small>
              <div className="rx-seg-ctl" role="group" aria-label="Profit view">
                <button type="button" aria-pressed={view === 'daily'} onClick={() => setView('daily')}>Per day</button>
                <button type="button" aria-pressed={view === 'total'} onClick={() => setView('total')}>Running total</button>
              </div>
            </div>
            <TimeChart height={190} granularity="day" zero={false}
              series={[view === 'daily'
                ? { id: 'net7', label: 'Profit / day (7-day avg)', points: s.trend, unit: 'usd', tone: 'primary', area: true }
                : { id: 'cum', label: 'Running profit', points: s.cumulative, unit: 'usd', tone: s.net >= 0 ? 'good' : 'bad', area: true }]}
              footnote={(t) => { const d = s.days.find((x) => x.t === t); return d ? <span>That day: {usdExact(d.value)} value − {usdExact(d.spend)} ads = <b>{usdExact(d.net)}</b></span> : null; }} />
          </div>
          <div className="rx-card">
            <div className="rx-card-h"><b>Value vs ad spend</b><small>per day</small></div>
            <TimeChart height={150} granularity="day"
              series={[
                { id: 'val', label: 'DevEx value', points: s.days.map((d) => ({ t: d.t, v: d.value, s: 'valid' })), unit: 'usd', tone: 'good' },
                { id: 'ads', label: 'Ad spend', points: s.days.map((d) => ({ t: d.t, v: d.spend, s: 'valid' })), unit: 'usd', tone: 'bad' },
              ]} />
          </div>
        </div>
        <div className="rx-profit-foot">
          <label className="rx-profit-toggle"><input type="checkbox" checked={qualifies} onChange={(e) => setQualifies(e.target.checked)} /> This game qualifies for the U.S. 18+ rate (R15 avatars only, no R6)</label>
          <p className="rx-foot">
            {s.source === 'us' ? <><b>{fmt(s.adult, 'robux')}</b> ({Math.round((s.adult / (s.robux || 1)) * 100)}%) came from verified 18+ U.S. players at ${DEVEX_ADULT}; the rest at ${DEVEX_STANDARD}.</>
              : s.source === 'all' ? <><b>{fmt(s.adult, 'robux')}</b> came from 18+-eligible players at ${DEVEX_ADULT}. Roblox didn’t split this by country, so non-U.S. adults are included and the value runs a little high.</>
              : qualifies ? <>Roblox hasn’t reported revenue split by 18+ eligibility yet, so every Robux is valued at ${DEVEX_STANDARD}. The split fills in after the next daily sync.</>
              : <>Every Robux valued at the standard ${DEVEX_STANDARD} DevEx rate.</>}
            {' '}Revenue is Roblox’s earned Robux per UTC day; spend is Sponsored Ads only. Roblox decides at cash-out which Robux qualify, so treat this as an estimate.
            {s.values.length > 0 && s.source !== 'none' && <> Eligibility labels seen: {s.values.map((v) => `${v} (${isAdultValue(v) ? '18+' : 'other'})`).join(', ')}.</>}
          </p>
        </div>
      </>}
  </section>;
}
