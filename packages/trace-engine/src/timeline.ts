import { threadLabel } from './model.ts';
import type { TraceModel } from './types.ts';

export interface TimelineData {
  start: number;
  end: number;
  lanes: { key: string; label: string; prio: number | null; idle: boolean; segs: [number, number, string, number][] }[];
  cpus: { cpu: number; segs: [number, number, string][] }[];
  interrupts: [number, number, number, string][];
  spans: { name: string; key: string; start: number; end: number }[];
  /** Unobserved stretches (no events on any CPU) clipped to the window. */
  gaps: [number, number][];
  /** Message exchanges overlapping the window: [send, receive, reply, client, server] (null = not in the trace). Capped. */
  messages: [number, number | null, number | null, string, string | null][];
}

const MAX_MESSAGES = 4000;

/**
 * Extract a window of the model for rendering. Segments shorter than `minNs`
 * are merged into their neighbour so a 400 ms view stays cheap to draw.
 */
export function timelineWindow(model: TraceModel, a = model.start, b = model.end, minNs = 0): TimelineData {
  const lanes: TimelineData['lanes'] = [];
  for (const t of model.threads.values()) {
    const segs: [number, number, string, number][] = [];
    for (const iv of t.intervals) {
      if (iv.end < a || iv.start > b) continue;
      const s = Math.max(a, iv.start);
      const e = Math.min(b, iv.end);
      const last = segs[segs.length - 1];
      if (minNs > 0 && last && e - s < minNs && last[2] !== 'RUNNING' && iv.state !== 'RUNNING') {
        last[1] = e;
        continue;
      }
      segs.push([s, e, iv.state, iv.cpu]);
    }
    lanes.push({ key: t.key, label: threadLabel(t), prio: t.prio, idle: t.idle, segs });
  }
  lanes.sort((x, y) => Number(x.idle) - Number(y.idle) || (y.prio ?? -1) - (x.prio ?? -1) || x.key.localeCompare(y.key));
  const cpus = model.runByCpu.map((list, cpu) => ({
    cpu,
    segs: list.filter((s) => s.end >= a && s.start <= b && !model.threads.get(s.key)?.idle).map((s) => [Math.max(a, s.start), Math.min(b, s.end), s.key] as [number, number, string]),
  }));
  const interrupts = model.interrupts.filter((i) => i.end >= a && i.start <= b).map((i) => [i.start, i.end, i.cpu, i.vector] as [number, number, number, string]);
  const spans = model.spans.filter((s) => s.end >= a && s.start <= b).map((s) => ({ name: s.name, key: s.key, start: s.start, end: s.end }));
  const gaps = model.gaps.filter((g) => g.end >= a && g.start <= b).map((g) => [Math.max(a, g.start), Math.min(b, g.end)] as [number, number]);
  const messages: TimelineData['messages'] = [];
  for (const m of model.messages ?? []) {
    if (m.send > b) break;
    if (m.lost || (m.reply ?? model.end) < a) continue;
    messages.push([m.send, m.receive, m.reply, m.client, m.server]);
    if (messages.length >= MAX_MESSAGES) break;
  }
  return { start: a, end: b, lanes, cpus, interrupts, spans, gaps, messages };
}
