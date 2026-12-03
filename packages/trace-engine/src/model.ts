import type { InterruptInstance, Interval, KernelCallInstance, MessageExchange, ParsedTrace, RunSlice, SpanInstance, ThreadInfo, TraceModel } from './types.ts';

/**
 * Critical Instant user-event protocol (emitted by runtime/qnx-agent/instant_probe.h via
 * TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, ...)):
 *   INST|B|<span>            span begin on the calling thread
 *   INST|E|<span>            span end on the calling thread
 *   INST|BUDGET|<span>|<us>  declare a timing budget in microseconds
 */
// Real traceprinter output quotes the string: STR:"INST|B|name", d0:0x…  — so stop names at quotes/commas.
const MARKER_RE = /INST\|(B|E|BUDGET)\|([^|\s",]+)(?:\|(\d+(?:\.\d+)?))?/;

export function threadKey(pid: number, tid: number): string {
  return `${pid}:${tid}`;
}

function num(v: string | undefined): number | null {
  if (v === undefined || v === '') return null;
  const n = v.startsWith('0x') ? parseInt(v.slice(2), 16) : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Event-free stretch treated as unobserved time. */
export const GAP_NS = 5_000_000;

/** Total overlap (ns) between [a, b] and the model's silent gaps. */
export function gapOverlap(model: TraceModel, a: number, b: number): number {
  let ns = 0;
  for (const g of model.gaps) {
    if (g.end <= a) continue;
    if (g.start >= b) break;
    ns += Math.min(b, g.end) - Math.max(a, g.start);
  }
  return ns;
}

export function buildModel(trace: ParsedTrace): TraceModel {
  const events = trace.events;
  const assumptions: string[] = [];
  const maxCpu = events.reduce((m, e) => Math.max(m, e.cpu), 0);
  const cpuCount = Math.max(trace.header.cpuCount ?? 0, maxCpu + 1);
  const start = events.length ? events[0].t : 0;
  const end = events.length ? events[events.length - 1].t : 0;

  const threads = new Map<string, ThreadInfo>();
  const procNames = new Map<number, string>();
  const current = new Map<string, Interval>();
  const running: (string | null)[] = new Array(cpuCount).fill(null);
  const spans: SpanInstance[] = [];
  const openSpans = new Map<string, { start: number; seq: number }>();
  const budgets = new Map<string, number>();
  const interrupts: InterruptInstance[] = [];
  const intStack: { vector: string; start: number }[][] = Array.from({ length: cpuCount }, () => []);
  const kernelCalls: KernelCallInstance[] = [];
  const kcOpen: ({ call: string; start: number; key: string | null } | null)[] = new Array(cpuCount).fill(null);
  const messages: MessageExchange[] = [];
  const msgByClient = new Map<string, MessageExchange>();
  const msgByRcvid = new Map<string, MessageExchange>();
  const orphanSnd: (MessageExchange | null)[] = new Array(cpuCount).fill(null);
  const pulseReceives: { key: string; t: number }[] = [];
  const openExchange = (m: MessageExchange, client: string) => {
    // One message in flight per client thread: an earlier one still open lost its end
    // (for example its REPLY_MESSAGE was in a dropped trace buffer).
    const prev = msgByClient.get(client);
    if (prev) {
      prev.lost = true;
      if (msgByRcvid.get(prev.rcvid) === prev) msgByRcvid.delete(prev.rcvid);
    }
    m.client = client;
    messages.push(m);
    msgByClient.set(client, m);
  };

  const getThread = (pid: number, tid: number): ThreadInfo => {
    const key = threadKey(pid, tid);
    let t = threads.get(key);
    if (!t) {
      t = { key, pid, tid, process: procNames.get(pid) ?? null, name: null, prio: null, idle: false, intervals: [] };
      threads.set(key, t);
    }
    return t;
  };

  for (const e of events) {
    const pid = num(e.args['pid']);
    const tid = num(e.args['tid']);

    // PROCESS:PROCTHREAD_NAME carries pid + tid + name and names a *thread* (seen in real QNX 8.0 traces).
    if (e.cls === 'PROCESS' && e.ev === 'PROCTHREAD_NAME' && pid !== null && tid !== null && e.args['name']) {
      getThread(pid, tid).name = e.args['name'];
      continue;
    }

    if (e.cls === 'PROCESS' && pid !== null && e.args['name']) {
      procNames.set(pid, e.args['name']);
      for (const t of threads.values()) if (t.pid === pid) t.process = e.args['name'];
    }

    if (e.cls === 'THREAD' && pid !== null && tid !== null) {
      const t = getThread(pid, tid);
      const prio = num(e.args['prio'] ?? e.args['priority']);
      if (prio !== null) t.prio = prio;
      if (e.args['name'] && e.ev !== '') t.name = t.name ?? e.args['name'];
      if (e.ev.startsWith('TH')) {
        const state = e.ev.slice(2);
        if (state === 'CREATE' || state === 'NAME') continue;
        const prev = current.get(t.key);
        if (prev) {
          prev.end = e.t;
          prev.open = false;
          t.intervals.push(prev);
          current.delete(t.key);
        }
        // Keep per-CPU running pointer consistent.
        for (let c = 0; c < cpuCount; c++) if (running[c] === t.key) running[c] = null;
        if (state === 'DESTROY' || state === 'DEAD') continue;
        current.set(t.key, { state, start: e.t, end: end, cpu: e.cpu, open: true, seq: e.seq });
        if (state === 'RUNNING') running[e.cpu] = t.key;
        // A send logged while this CPU's running thread was unknown (trace start) belongs to the
        // thread that blocks in SEND or REPLY next on the same CPU.
        const orphan = orphanSnd[e.cpu];
        if (orphan) {
          orphanSnd[e.cpu] = null;
          if (state === 'SEND' || state === 'REPLY') openExchange(orphan, t.key);
        }
      }
      continue;
    }

    // Message passing (COMM class). SND_MESSAGE is logged on the client's CPU while the client runs,
    // with the rcvid and the server *process*; REC_MESSAGE on the server's CPU while the receiving
    // thread runs; REPLY_MESSAGE / MSG_ERROR name the client thread. A client thread has at most one
    // message in flight, so replies pair by client; receives pair by rcvid.
    if (e.cls === 'COMM') {
      if (e.ev === 'SND_MESSAGE' && pid !== null && e.args['rcvid']) {
        const m: MessageExchange = { client: '', server: null, serverPid: pid, rcvid: e.args['rcvid'], send: e.t, receive: null, reply: null, error: false, lost: false, parent: null };
        msgByRcvid.set(m.rcvid, m);
        const client = running[e.cpu];
        if (client) openExchange(m, client);
        else orphanSnd[e.cpu] = m;
      } else if (e.ev === 'REC_MESSAGE' && e.args['rcvid']) {
        const m = msgByRcvid.get(e.args['rcvid']);
        if (m && m.receive === null) {
          m.receive = e.t;
          m.server = running[e.cpu] ?? null;
          msgByRcvid.delete(m.rcvid);
        }
      } else if ((e.ev === 'REPLY_MESSAGE' || e.ev === 'MSG_ERROR') && pid !== null && tid !== null) {
        const key = threadKey(pid, tid);
        const m = msgByClient.get(key);
        if (m) {
          m.reply = e.t;
          m.error = e.ev === 'MSG_ERROR';
          msgByClient.delete(key);
          if (msgByRcvid.get(m.rcvid) === m) msgByRcvid.delete(m.rcvid);
        }
      } else if (e.ev === 'REC_PULSE') {
        // Logged on the receiving thread's CPU: that thread's next work is the pulse handler.
        const k = running[e.cpu];
        if (k) pulseReceives.push({ key: k, t: e.t });
      }
      continue;
    }

    // QNX 8.0 records interrupt delivery as a single INTERRUPT:INT_DELIVER event (intr_id:0x…(dec)).
    if (e.cls === 'INTERRUPT' && e.ev === 'INT_DELIVER') {
      const vector = (e.args['intr_id'] ?? e.text ?? '?').replace(/\(.*$/, '');
      interrupts.push({ cpu: e.cpu, vector, start: e.t, end: e.t });
      continue;
    }

    if (e.cls === 'INT_ENTR' || e.cls === 'INT_EXIT') {
      const vector = e.args['interrupt'] ?? e.args['vector'] ?? e.args['irq'] ?? (e.ev || e.text || '?');
      const stack = intStack[e.cpu] ?? (intStack[e.cpu] = []);
      if (e.cls === 'INT_ENTR') stack.push({ vector, start: e.t });
      else {
        const open = stack.pop();
        if (open) interrupts.push({ cpu: e.cpu, vector: open.vector, start: open.start, end: e.t });
      }
      continue;
    }

    if (e.cls === 'KER_CALL' || e.cls === 'KER_EXIT') {
      const call = e.ev.replace(/\/\d+$/, '') || '?';
      if (e.cls === 'KER_CALL') {
        kcOpen[e.cpu] = { call, start: e.t, key: running[e.cpu] ?? null };
      } else {
        const open = kcOpen[e.cpu];
        if (open && open.call === call) {
          kernelCalls.push({ key: open.key, cpu: e.cpu, call, start: open.start, end: e.t });
          kcOpen[e.cpu] = null;
        }
      }
      continue;
    }

    if (/US(R|ER)/.test(e.cls)) {
      const hay = [e.args['str'], e.args['string'], e.text, e.ev, ...Object.values(e.args)].filter(Boolean).join(' ');
      const m = MARKER_RE.exec(hay);
      if (!m) continue;
      const key = pid !== null && tid !== null ? threadKey(pid, tid) : running[e.cpu];
      if (m[1] === 'BUDGET') {
        if (m[3]) budgets.set(m[2], Number(m[3]) * 1000);
        continue;
      }
      if (!key) continue;
      const sk = `${key}|${m[2]}`;
      if (m[1] === 'B') openSpans.set(sk, { start: e.t, seq: e.seq });
      else {
        const o = openSpans.get(sk);
        if (o) {
          spans.push({ name: m[2], key, start: o.start, end: e.t, duration: e.t - o.start, beginSeq: o.seq, endSeq: e.seq });
          openSpans.delete(sk);
        }
      }
    }
  }

  for (const [key, iv] of current) {
    iv.end = end;
    iv.open = true;
    threads.get(key)!.intervals.push(iv);
  }

  // Idle detection.
  let idleByPrio = false;
  for (const t of threads.values()) {
    if (t.process === null) t.process = procNames.get(t.pid) ?? null;
    if (t.prio === 0 || /idle/i.test(t.name ?? '')) {
      t.idle = true;
      idleByPrio = true;
    }
  }
  if (!idleByPrio) {
    for (const t of threads.values()) if (t.pid === 1 && t.tid <= cpuCount) t.idle = true;
    assumptions.push(`No priority data: treated procnto (pid 1) threads 1..${cpuCount} as the per-CPU idle threads (QNX convention).`);
  }

  const runByCpu: RunSlice[][] = Array.from({ length: cpuCount }, () => []);
  for (const t of threads.values()) {
    t.intervals.sort((a, b) => a.start - b.start);
    for (const iv of t.intervals) if (iv.state === 'RUNNING') runByCpu[iv.cpu]?.push({ key: t.key, start: iv.start, end: iv.end, cpu: iv.cpu });
  }
  for (const list of runByCpu) list.sort((a, b) => a.start - b.start);

  if (!trace.header.cpuCount) assumptions.push(`CPU count not in header; inferred ${cpuCount} from events.`);

  // Silent gaps: stretches with no event on any CPU. A busy system emits events continuously
  // (clock interrupts, scheduling), so a long silence means the trace did not observe that time:
  // a virtual machine descheduled by its hypervisor, or lost trace buffers.
  const gaps: { start: number; end: number }[] = [];
  for (let i = 1; i < events.length; i++) {
    if (events[i].t - events[i - 1].t >= GAP_NS) gaps.push({ start: events[i - 1].t, end: events[i].t });
  }

  linkNestedMessages(messages, pulseReceives, end);

  return { start, end, duration: end - start, cpuCount, threads, runByCpu, spans, budgets, interrupts, kernelCalls, messages, gaps, assumptions };
}

/**
 * Link each message to the one its client was serving when it sent it (a nested hop: client ->
 * server -> its server). A thread runs one handler at a time, and it can only receive again by
 * calling MsgReceive(), which ends the previous handler (a deferred reply stays open, but the thread
 * has moved on). So the message a thread is serving at a send is its most recent receive before
 * the send, if that receive was a message (not a pulse) and the message was not yet replied.
 */
function linkNestedMessages(messages: MessageExchange[], pulseReceives: { key: string; t: number }[], traceEnd: number): void {
  // When an exchange stopped holding its server: the reply, or for a lost end the client's next send
  // (a client has one message in flight, so the old one was over by then), or the end of the trace.
  const nextSend = new Map<MessageExchange, number>();
  const lastByClient = new Map<string, MessageExchange>();
  for (const m of messages) {
    const prev = lastByClient.get(m.client);
    if (prev) nextSend.set(prev, m.send);
    lastByClient.set(m.client, m);
  }
  const held = (m: MessageExchange) => m.reply ?? (m.lost ? nextSend.get(m) ?? traceEnd : traceEnd);
  // Receives per thread, in time order: a message index, or -1 for a pulse.
  const receives = new Map<string, { t: number; msg: number }[]>();
  const push = (key: string, t: number, msg: number) => (receives.get(key) ?? receives.set(key, []).get(key)!).push({ t, msg });
  messages.forEach((m, i) => {
    if (m.server && m.receive !== null) push(m.server, m.receive, i);
  });
  for (const p of pulseReceives) push(p.key, p.t, -1);
  for (const list of receives.values()) list.sort((a, b) => a.t - b.t);
  for (const n of messages) {
    const list = receives.get(n.client);
    if (!list) continue;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].t <= n.send) lo = mid + 1;
      else hi = mid;
    }
    const last = list[lo - 1];
    if (last && last.msg >= 0 && held(messages[last.msg]) > n.send) n.parent = last.msg;
  }
}

/** Threads that ran on any CPU during [a, b], with overlap time. Idle threads are left out unless includeIdle. */
export function whoRan(model: TraceModel, a: number, b: number, exclude?: string, includeIdle = false): { key: string; ns: number; cpus: number[] }[] {
  const acc = new Map<string, { ns: number; cpus: Set<number> }>();
  for (const list of model.runByCpu) {
    // binary search first slice ending after a
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].end <= a) lo = mid + 1;
      else hi = mid;
    }
    // slices are sorted by start, but a long slice may start earlier; scan back a little
    let i = Math.max(0, lo - 8);
    for (; i < list.length && list[i].start < b; i++) {
      const s = list[i];
      const ov = Math.min(b, s.end) - Math.max(a, s.start);
      if (ov <= 0 || s.key === exclude) continue;
      const th = model.threads.get(s.key);
      if (th?.idle && !includeIdle) continue;
      const cur = acc.get(s.key) ?? { ns: 0, cpus: new Set<number>() };
      cur.ns += ov;
      cur.cpus.add(s.cpu);
      acc.set(s.key, cur);
    }
  }
  return [...acc.entries()].map(([key, v]) => ({ key, ns: v.ns, cpus: [...v.cpus].sort() })).sort((x, y) => y.ns - x.ns);
}

export function threadLabel(t: ThreadInfo | undefined): string {
  if (!t) return '?';
  const proc = t.process ? t.process.split('/').pop() : `pid ${t.pid}`;
  return `${proc}${t.name ? `/${t.name}` : ''} [${t.pid}:${t.tid}]`;
}
