/** Text served by the instant-rm resource manager at /dev/instant (runtime/qnx-agent/src/instant_rm.c). */
export interface LiveSpan { span: string; budgetUs: number; count: number; misses: number; missPct: number; lastUs: number; p99Us: number; maxUs: number; pid: number }
export interface LiveBudgets { path: string; serverPid: number; uptimeS: number; window: number; spans: LiveSpan[]; rejectedLines: number }

export class LiveParseError extends Error {}

const HEAD = /^# Critical Instant live budgets: (\S+) \(instant-rm pid (\d+), up ([\d.]+) s, p99 over the last (\d+) samples\)$/;

export function parseLiveBudgets(text: string): LiveBudgets {
  const lines = text.split(/\r?\n/);
  const h = HEAD.exec(lines[0]?.trim() ?? '');
  if (!h) throw new LiveParseError('not /dev/instant output: the first line should start with "# Critical Instant live budgets"');
  const out: LiveBudgets = { path: h[1], serverPid: Number(h[2]), uptimeS: Number(h[3]), window: Number(h[4]), spans: [], rejectedLines: 0 };
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (i === 0 || !line) return;
    const rej = /^# rejected_lines (\d+)$/.exec(line);
    if (rej) out.rejectedLines = Number(rej[1]);
    if (line.startsWith('#')) return;
    const f = line.split(/\s+/);
    const n = f.slice(1).map(Number);
    if (f.length !== 9 || n.some((x) => !Number.isFinite(x))) throw new LiveParseError(`line ${i + 1}: expected 9 columns (span budget_us count misses miss% last_us p99_us max_us pid), got "${line}"`);
    out.spans.push({ span: f[0], budgetUs: n[0], count: n[1], misses: n[2], missPct: n[3], lastUs: n[4], p99Us: n[5], maxUs: n[6], pid: n[7] });
  });
  return out;
}
