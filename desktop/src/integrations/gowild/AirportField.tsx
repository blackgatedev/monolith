import { useEffect, useId, useRef, useState, type Ref } from 'react';
import { findAirports, matchAirport, type Airport } from './airports';
import { boardText, FlapRow } from './SplitFlap';

const CELL = 26; // px per flap including its gap (see .gw-flap)

/** Airport picker rendered as a split-flap board: every keystroke, autocorrect and pick flips the letters. */
export function AirportField({ label, value, onChange, onSelect, choices, exclude, inputRef, placeholder = 'City or airport' }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onSelect: (airport: Airport) => void;
  choices?: readonly string[];
  exclude: string[];
  inputRef?: Ref<HTMLInputElement>;
  placeholder?: string;
}) {
  const id = useId();
  const board = useRef<HTMLDivElement>(null);
  const [cells, setCells] = useState(12);
  const [focused, setFocused] = useState(false);
  const [index, setIndex] = useState(-1);
  const [selection, setSelection] = useState<[number, number] | undefined>();
  const picked = matchAirport(value);
  const matches = findAirports(value, choices).filter(({ code }) => !exclude.includes(code));
  const typed = value.trim().length > 0;
  const predicted = typed && !picked ? matches[0] : undefined;
  const expanded = focused && matches.length > 0;

  useEffect(() => {
    const el = board.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setCells(Math.max(6, Math.min(18, Math.floor((entry.contentRect.width + 2) / CELL) - 4)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  function choose(airport: Airport) {
    onSelect(airport);
    setIndex(-1);
    setFocused(false);
    setSelection(undefined);
  }

  const text = focused ? value.toUpperCase().slice(0, cells) : picked ? boardText(picked.city, cells) : typed ? boardText(value, cells) : boardText(placeholder, cells);
  const code = picked?.code ?? predicted?.code ?? (typed ? '' : '···');
  const caret = focused && !(selection && selection[1] > selection[0]) ? Math.min(value.length, cells - 1) : -1;

  return <div className="gw-airport" data-focused={focused || undefined} data-picked={!!picked || undefined}>
    <label htmlFor={id}>
      <span>{label}</span>
      <small>{picked ? picked.name : predicted ? 'Enter for ' + predicted.city : choices?.length && !typed ? choices.length + ' Frontier destinations' : ''}</small>
    </label>
    <div className="gw-board" ref={board} onPointerDown={(e) => { if (e.target === e.currentTarget) e.preventDefault(); }}>
      <FlapRow text={text} cells={cells} dim={!focused && !typed} caret={caret}
        selection={focused && selection && selection[1] > selection[0] ? selection : undefined} stagger={focused ? 0 : 26} />
      <span className="gw-board-rule" />
      <FlapRow className="gw-board-code" text={code} cells={3} dim={!picked} stagger={40} />
      <input id={id} ref={inputRef} role="combobox" aria-expanded={expanded} aria-controls={expanded ? id + '-list' : undefined}
        aria-autocomplete="list" aria-activedescendant={expanded && index >= 0 ? id + '-' + index : undefined}
        aria-label={picked ? `${label}: ${picked.city} (${picked.code})` : label}
        autoComplete="off" spellCheck={false} maxLength={40} value={value} placeholder={placeholder}
        onFocus={(e) => { setFocused(true); setIndex(-1); e.currentTarget.select(); }}
        onSelect={(e) => setSelection([e.currentTarget.selectionStart ?? 0, e.currentTarget.selectionEnd ?? 0])}
        onBlur={() => {
          setFocused(false); setSelection(undefined);
          // Autocorrect: a partial entry settles on the best match, and the board flips to it.
          if (typed && !picked && matches[0] && value.trim().length >= 2) onSelect(matches[0]);
        }}
        onChange={(e) => { onChange(e.target.value); setFocused(true); setIndex(-1); }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.currentTarget.blur(); return; }
          if (!expanded) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setIndex((current) => e.key === 'ArrowDown' ? Math.min(current + 1, matches.length - 1) : Math.max(current - 1, 0));
          } else if (e.key === 'Enter' || e.key === 'Tab') {
            const option = matches[index] ?? picked ?? (typed ? matches[0] : undefined);
            if (option) { if (e.key === 'Enter') e.preventDefault(); choose(option); }
          }
        }} />
    </div>
    {expanded && <div className="gw-airport-options" role="listbox" id={id + '-list'} aria-label={`${label} airports`}>
      <div className="gw-options-head" aria-hidden="true"><span>Airport</span><span>{choices?.length ? 'Served from origin' : ''}</span></div>
      {matches.map((airport, i) => <div id={`${id}-${i}`} key={airport.code} role="option" aria-selected={i === index}
        data-predicted={i === 0 && index < 0 && typed && !picked || undefined}
        onPointerDown={(e) => e.preventDefault()} onPointerEnter={() => setIndex(i)} onClick={() => choose(airport)}>
        <b>{airport.code}</b>
        <span><strong>{airport.city}</strong><small>{airport.name}</small></span>
        {choices?.includes(airport.code) && <i>Frontier route</i>}
      </div>)}
    </div>}
  </div>;
}
