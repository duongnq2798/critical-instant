import type { Diagnostic, ParsedTrace, Provenance, RawEvent, TraceHeader } from './types.ts';

/**
 * Parser for QNX `traceprinter` text output (default format).
 *
 * Documented default stream form (QNX SDP 8.0 traceprinter docs):
 *   t:clk_time CPU:cpu [class: event: [P1: [P2: ...]]]
 * Example from the docs:
 *   t:0x1310f052 CPU:00 THREAD  :THRUNNING     pid:1 tid:1
 *   t:0x1310e89d CPU:01 PROCESS :PROCCREATE_NAME
 *                       ppid:0
 *                       pid:1
 *                       name:./procnto-smp-instr
 *
 * The parser is deliberately tolerant: unknown classes/events are kept,
 * malformed lines are reported as diagnostics instead of aborting.
 */

const EVENT_RE = /^t:(0x[0-9a-fA-F]+|\d+)\s+CPU:\s*(\d+)\s+(.*)$/;
const HEADER_RE = /^\s*([A-Z][A-Z0-9_]+)::\s*(.*?)\s*$/;
const CONT_RE = /^\s+([A-Za-z_][\w]*):(.*)$/;
/** Keys whose value runs to end of line (may contain spaces). */
const REST_KEYS = new Set(['name', 'str', 'string', 'msg', 'path']);

export interface ParseOptions {
  /** Override / supply cycles per second when the header lacks it. */
  cyclesPerSec?: number;
  provenance?: Provenance;
  /** Hard cap to protect the host from pathological inputs. */
  maxLines?: number;
}

export function parseArgs(rest: string): { args: Record<string, string>; text: string } {
  const args: Record<string, string> = {};
  const leftovers: string[] = [];
  let s = rest.trim();
  while (s.length > 0) {
    const m = /^([A-Za-z_]\w*):(\S*)/.exec(s);
    if (m) {
      const key = m[1].toLowerCase();
      if (REST_KEYS.has(key)) {
        args[key] = s.slice(m[1].length + 1).trim();
        break;
      }
      args[key] = m[2];
      s = s.slice(m[0].length).trimStart();
    } else {
      const sp = s.search(/\s/);
      const tok = sp < 0 ? s : s.slice(0, sp);
      leftovers.push(tok);
      s = sp < 0 ? '' : s.slice(sp).trimStart();
    }
  }
  return { args, text: leftovers.join(' ') };
}

/** Split "CLASS   :EVENT    rest" — class may be padded with spaces before ':'. */
function splitClassEvent(body: string): { cls: string; ev: string; rest: string } | null {
  const colon = body.indexOf(':');
  if (colon < 0) return null;
  const cls = body.slice(0, colon).trim();
  if (!/^[A-Z][A-Z0-9_]*$/.test(cls)) return null;
  const after = body.slice(colon + 1);
  const m = /^\s*(\S*)(.*)$/.exec(after);
  if (!m) return { cls, ev: '', rest: '' };
  let ev = m[1];
  let rest = m[2];
  // An event token like "pid:1" means there was no event name.
  if (/^[a-z_]\w*:/.test(ev)) {
    rest = after;
    ev = '';
  }
  return { cls, ev, rest };
}

export function parseTraceText(input: string, opts: ParseOptions = {}): ParsedTrace {
  const diagnostics: Diagnostic[] = [];
  const header: TraceHeader = { fields: {}, cyclesPerSec: null, cpuCount: null, sysname: null };
  const events: RawEvent[] = [];
  let provenance: Provenance = opts.provenance ?? 'imported';
  let note: string | null = null;
  const maxLines = opts.maxLines ?? 20_000_000;

  const lines = input.split(/\r?\n/);
  if (lines.length > maxLines) {
    diagnostics.push({ level: 'error', code: 'too-large', message: `Input has ${lines.length} lines; limit is ${maxLines}. Truncated.` });
    lines.length = maxLines;
  }

  let epoch = 0; // added to handle 32-bit cycle wrap
  let lastRaw = -1;
  let malformed = 0;
  let last: RawEvent | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') continue;

    if (line.startsWith('#')) {
      const pm = /^#\s*provenance:\s*(synthetic|imported|live)\s*$/i.exec(line);
      if (pm && !opts.provenance) provenance = pm[1].toLowerCase() as Provenance;
      const nm = /^#\s*note:\s*(.*)$/i.exec(line);
      if (nm) note = note ? `${note} ${nm[1]}` : nm[1];
      last = null;
      continue;
    }

    const em = EVENT_RE.exec(line);
    if (em) {
      const rawTs = em[1].startsWith('0x') ? parseInt(em[1].slice(2), 16) : parseInt(em[1], 10);
      const cpu = parseInt(em[2], 10);
      const ce = splitClassEvent(em[3]);
      if (!ce || !Number.isFinite(rawTs)) {
        malformed++;
        if (malformed <= 20) diagnostics.push({ level: 'warning', code: 'malformed-event', message: `Could not parse event line`, line: i + 1 });
        last = null;
        continue;
      }
      // 32-bit wrap detection: only when stamps look 32-bit and drop by > 2^31.
      if (lastRaw >= 0 && rawTs < lastRaw && lastRaw - rawTs > 0x80000000 && lastRaw <= 0xffffffff) {
        epoch += 0x100000000;
        diagnostics.push({ level: 'info', code: 'timestamp-wrap', message: 'Detected 32-bit cycle counter wrap; unwrapped.', line: i + 1 });
      }
      lastRaw = rawTs;
      const { args, text } = parseArgs(ce.rest);
      const ev: RawEvent = { seq: events.length, line: i + 1, cycles: rawTs + epoch, t: 0, cpu, cls: ce.cls, ev: ce.ev, args, text };
      events.push(ev);
      last = ev;
      continue;
    }

    const hm = HEADER_RE.exec(line);
    if (hm && events.length === 0) {
      header.fields[hm[1]] = hm[2];
      continue;
    }

    const cm = CONT_RE.exec(line);
    if (cm && last) {
      const key = cm[1].toLowerCase();
      last.args[key] = cm[2].trim();
      continue;
    }

    // Banner lines ("TRACEPRINTER version", "-- KERNEL EVENTS --") are expected before events.
    if (events.length === 0) continue;
    malformed++;
    if (malformed <= 20) diagnostics.push({ level: 'warning', code: 'unrecognized-line', message: 'Unrecognized line skipped', line: i + 1 });
  }

  if (malformed > 20) diagnostics.push({ level: 'warning', code: 'malformed-summary', message: `${malformed} malformed or unrecognized lines in total` });

  // Header interpretation
  const cps = Number(header.fields['TRACE_CYCLES_PER_SEC']);
  header.cyclesPerSec = Number.isFinite(cps) && cps > 0 ? cps : null;
  const ncpu = Number(header.fields['TRACE_CPU_NUM']);
  header.cpuCount = Number.isFinite(ncpu) && ncpu > 0 ? ncpu : null;
  header.sysname = header.fields['TRACE_SYSNAME'] ?? null;
  const p = header.fields['OBSIDIAN_PROVENANCE'];
  if (p && !opts.provenance && (p === 'synthetic' || p === 'imported' || p === 'live')) provenance = p;

  let cyclesPerSec = opts.cyclesPerSec ?? header.cyclesPerSec;
  if (!cyclesPerSec) {
    diagnostics.push({
      level: 'warning',
      code: 'no-clock-rate',
      message: 'TRACE_CYCLES_PER_SEC missing; assuming 1 cycle = 1 ns. Pass cyclesPerSec to get real time units.',
    });
    cyclesPerSec = 1e9;
  }
  header.cyclesPerSec = cyclesPerSec;

  // traceprinter can interleave CPUs slightly out of order; sort stably by cycles.
  events.sort((a, b) => a.cycles - b.cycles || a.seq - b.seq);
  const base = events.length ? events[0].cycles : 0;
  const nsPerCycle = 1e9 / cyclesPerSec;
  for (let k = 0; k < events.length; k++) {
    events[k].t = (events[k].cycles - base) * nsPerCycle;
    events[k].seq = k;
  }

  if (events.length === 0) diagnostics.push({ level: 'error', code: 'no-events', message: 'No trace events found. Is this traceprinter output?' });

  return { header, events, diagnostics, provenance, note, linesRead: lines.length };
}
