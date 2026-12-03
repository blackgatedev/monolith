// GitHub Actions job logs → per-step sections. Pure.

export interface LogLine { t: number | null; text: string; kind: 'plain' | 'group' | 'endgroup' | 'error' | 'warning' | 'notice' | 'command' | 'debug' }
export interface StepLog { name: string; number: number; lines: LogLine[] }

const TS = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) ?/;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

export function parseLogLines(text: string): LogLine[] {
  const out: LogLine[] = [];
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    if (!raw && !out.length) continue;
    const m = TS.exec(raw);
    const t = m ? Date.parse(m[1]!) : null;
    let s = (m ? raw.slice(m[0].length) : raw).replace(ANSI, '');
    let kind: LogLine['kind'] = 'plain';
    const cmd = /^##\[(group|endgroup|error|warning|notice|command|debug)\]/.exec(s);
    if (cmd) { kind = cmd[1] as LogLine['kind']; s = s.slice(cmd[0].length); }
    else if (s.startsWith('[command]')) { kind = 'command'; s = s.slice(9); }
    out.push({ t, text: s, kind });
  }
  while (out.length && !out[out.length - 1]!.text && out[out.length - 1]!.kind === 'plain') out.pop();
  return out;
}

/** Assigns lines to steps by timestamp (steps from the jobs API). Lines before the first step go to "Set up job". */
export function splitBySteps(lines: LogLine[], steps: { name: string; number: number; started_at: string | null; completed_at: string | null }[]): StepLog[] {
  const timed = steps.filter((s) => s.started_at).map((s) => ({ ...s, a: Date.parse(s.started_at!), b: s.completed_at ? Date.parse(s.completed_at) + 999 : Infinity }));
  if (!timed.length) return [{ name: 'Log', number: 1, lines }];
  const out: StepLog[] = timed.map((s) => ({ name: s.name, number: s.number, lines: [] }));
  let cur = 0;
  for (const l of lines) {
    if (l.t != null) {
      // steps are sequential: advance while the line is past the current step's end
      while (cur < timed.length - 1 && l.t > timed[cur]!.b && l.t >= timed[cur + 1]!.a - 999) cur++;
    }
    out[cur]!.lines.push(l);
  }
  return out;
}

/** Collapsible groups inside a step: [{title, lines}] where title is null for ungrouped runs. */
export function groupLines(lines: LogLine[]): { title: string | null; lines: LogLine[] }[] {
  const out: { title: string | null; lines: LogLine[] }[] = [];
  let open: { title: string | null; lines: LogLine[] } | null = null;
  for (const l of lines) {
    if (l.kind === 'group') { open = { title: l.text, lines: [] }; out.push(open); continue; }
    if (l.kind === 'endgroup') { open = null; continue; }
    if (open) open.lines.push(l);
    else {
      const last = out[out.length - 1];
      if (last && last.title === null) last.lines.push(l);
      else out.push({ title: null, lines: [l] });
    }
  }
  return out;
}

export function duration(a: string | null | undefined, b: string | null | undefined): string {
  if (!a) return '';
  const ms = (b ? Date.parse(b) : Date.now()) - Date.parse(a);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
