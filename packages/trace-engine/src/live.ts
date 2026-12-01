/** Text served by the instant-rm resource manager at /dev/instant (runtime/qnx-agent/src/instant_rm.c). */
export interface LiveSpan { span: string; budgetUs: number; count: number; misses: number; missPct: number; lastUs: number; p99Us: number; maxUs: number; pid: number }
export interface LiveBudgets { path: string; serverPid: number; uptimeS: number; window: number; spans: LiveSpan[]; rejectedLines: number }

export class LiveParseError extends Error {}

/** First layout (wide). */
const HEAD_WIDE = /^# Critical Instant live budgets: (\S+) \(instant-rm pid (\d+), up ([\d.]+) s, p99 over the last (\d+) samples\)$/;
/** Current layout, fits an 80-column console: the window size is on its own comment line. */
const HEAD_80 = /^# (\S+): instant-rm pid (\d+), up ([\d.]+) s; all times in us$/;
const WINDOW_80 = /^# p99 over the last (\d+) samples of each span$/;

export function parseLiveBudgets(text: string): LiveBudgets {
  const lines = text.split(/\r?\n/);
  const first = lines[0]?.trim() ?? '';
  const h = HEAD_WIDE.exec(first) ?? HEAD_80.exec(first);
  if (!h) throw new LiveParseError('not /dev/instant output: the first line should be the instant-rm header ("# /dev/instant: instant-rm pid …")');
  const out: LiveBudgets = { path: h[1], serverPid: Number(h[2]), uptimeS: Number(h[3]), window: h[4] ? Number(h[4]) : 0, spans: [], rejectedLines: 0 };
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (i === 0 || !line) return;
    const rej = /^# rejected_lines (\d+)$/.exec(line);
    if (rej) out.rejectedLines = Number(rej[1]);
    const win = WINDOW_80.exec(line);
    if (win) out.window = Number(win[1]);
    if (line.startsWith('#')) return;
    const f = line.split(/\s+/);
    const n = f.slice(1).map(Number);
    if (f.length !== 9 || n.some((x) => !Number.isFinite(x))) throw new LiveParseError(`line ${i + 1}: expected 9 columns (span budget_us count misses miss% last_us p99_us max_us pid), got "${line}"`);
    out.spans.push({ span: f[0], budgetUs: n[0], count: n[1], misses: n[2], missPct: n[3], lastUs: n[4], p99Us: n[5], maxUs: n[6], pid: n[7] });
  });
  return out;
}
