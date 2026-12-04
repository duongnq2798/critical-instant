import { buildModel, gapOverlap, GAP_NS, threadLabel, whoRan } from './model.ts';
import { fmtNs, stats } from './stats.ts';
import { observedOverlap } from './query.ts';
import { healthScore as scoreHealth } from './health.ts';
import type { Analysis, AnalyzeOptions, CpuMetrics, Evidence, Finding, IpcChain, IpcPair, MessageExchange, ParsedTrace, SpanMetrics, ThreadMetrics, TraceModel } from './types.ts';

const BLOCKED_IPC = new Set(['SEND', 'REPLY']);

export interface AnalysisResult {
  analysis: Analysis;
  model: TraceModel;
}

export function analyzeTrace(trace: ParsedTrace, opts: AnalyzeOptions = {}): AnalysisResult {
  return analyzeModel(trace, buildModel(trace), opts);
}

/** The analysis of a model already built (the in-browser engine reports the model and the analysis as separate stages). */
export function analyzeModel(trace: ParsedTrace, model: TraceModel, opts: AnalyzeOptions = {}): AnalysisResult {
  const latencyThr = opts.latencyThresholdNs ?? 200_000;
  const starveThr = opts.starvationThresholdNs ?? 5_000_000;
  const windowNs = opts.windowNs ?? 10_000_000;
  for (const [k, v] of Object.entries(opts.budgets ?? {})) model.budgets.set(k, v);

  const dur = Math.max(1, model.duration);
  const label = (key: string) => threadLabel(model.threads.get(key));

  // ---- thread metrics
  const threads: ThreadMetrics[] = [];
  for (const t of model.threads.values()) {
    let runNs = 0;
    let readyNs = 0;
    let switchesIn = 0;
    const blockedNs: Record<string, number> = {};
    const lat: number[] = [];
    for (let i = 0; i < t.intervals.length; i++) {
      const iv = t.intervals[i];
      const d = iv.end - iv.start;
      if (iv.state === 'RUNNING') {
        runNs += d;
        switchesIn++;
      } else if (iv.state === 'READY') {
        readyNs += d;
        const next = t.intervals[i + 1];
        if (next && next.state === 'RUNNING' && !iv.open) lat.push(d);
      } else blockedNs[iv.state] = (blockedNs[iv.state] ?? 0) + d;
    }
    threads.push({
      key: t.key,
      label: threadLabel(t),
      pid: t.pid,
      tid: t.tid,
      prio: t.prio,
      idle: t.idle,
      runNs,
      cpuPct: (runNs / dur) * 100,
      readyNs,
      blockedNs,
      switchesIn,
      readyLatency: stats(lat),
    });
  }
  threads.sort((a, b) => b.runNs - a.runNs);

  // ---- CPU metrics
  const cpus: CpuMetrics[] = [];
  for (let c = 0; c < model.cpuCount; c++) {
    const list = model.runByCpu[c] ?? [];
    let busy = 0;
    const nWin = Math.max(1, Math.ceil(dur / windowNs));
    const win = new Array(nWin).fill(0);
    for (const s of list) {
      if (model.threads.get(s.key)?.idle) continue;
      busy += s.end - s.start;
      let a = s.start;
      while (a < s.end) {
        const w = Math.min(nWin - 1, Math.floor((a - model.start) / windowNs));
        const wEnd = model.start + (w + 1) * windowNs;
        const b = Math.min(s.end, wEnd);
        win[w] += b - a;
        if (b <= a) break;
        a = b;
      }
    }
    let peak = 0;
    let peakW = 0;
    win.forEach((v, i) => {
      const len = Math.min(windowNs, dur - i * windowNs);
      const p = len > 0 ? (v / len) * 100 : 0;
      if (p > peak) {
        peak = p;
        peakW = i;
      }
    });
    cpus.push({ cpu: c, busyPct: (busy / dur) * 100, peakWindowPct: Math.min(100, peak), peakWindowStart: model.start + peakW * windowNs, switches: list.length });
  }

  // ---- spans
  const spanGroups = new Map<string, typeof model.spans>();
  for (const s of model.spans) {
    const k = `${s.name}|${s.key}`;
    (spanGroups.get(k) ?? spanGroups.set(k, []).get(k)!).push(s);
  }
  const spans: SpanMetrics[] = [];
  for (const [k, list] of spanGroups) {
    const [name, thread] = k.split('|');
    const budget = model.budgets.get(name) ?? null;
    const violations = budget ? list.filter((s) => s.duration > budget).length : 0;
    const periods: number[] = [];
    for (let i = 1; i < list.length; i++) periods.push(list[i].start - list[i - 1].start);
    let jitter = null;
    if (periods.length >= 3) {
      const med = stats(periods).p50;
      jitter = stats(periods.map((p) => Math.abs(p - med)));
    }
    spans.push({ name, thread, stats: stats(list.map((s) => s.duration)), budgetNs: budget, violations, violationRate: list.length ? violations / list.length : 0, periodJitter: jitter });
  }

  // ---- interrupts and kernel calls
  const intGroups = new Map<string, number[]>();
  for (const i of model.interrupts) (intGroups.get(i.vector) ?? intGroups.set(i.vector, []).get(i.vector)!).push(i.end - i.start);
  const interrupts = [...intGroups.entries()]
    .map(([vector, d]) => ({ vector, count: d.length, ratePerSec: d.length / (dur / 1e9), duration: stats(d) }))
    .sort((a, b) => b.count - a.count);
  const kcGroups = new Map<string, number[]>();
  for (const k of model.kernelCalls) (kcGroups.get(k.call) ?? kcGroups.set(k.call, []).get(k.call)!).push(k.end - k.start);
  const kernelCalls = [...kcGroups.entries()].map(([call, d]) => ({ call, count: d.length, duration: stats(d) })).sort((a, b) => b.count - a.count);

  // ---- message passing, paired exactly from COMM events
  // An exchange's round trip counts only when it was replied, its end was not lost, and no silent
  // gap falls inside it: time the trace did not observe is not attributed to client or server.
  const msgEnd = (m: MessageExchange) => m.reply ?? model.end;
  const msgObserved = (m: MessageExchange) => msgEnd(m) - m.send - gapOverlap(model, m.send, msgEnd(m));
  const cleanTrip = (m: MessageExchange) => m.reply !== null && !m.lost && msgObserved(m) === m.reply - m.send;
  /**
   * What a server thread did during one exchange [a, b] received at rcv (observed time only).
   * Before the receive it was READY (woken by the send, waiting for a CPU) or busy elsewhere;
   * after it, it ran the handler, was preempted, blocked on its own messages, deferred the reply, or blocked otherwise.
   */
  const serverActivity = (server: string, a: number, rcv: number, b: number) => {
    const st = { busyNs: 0, runNs: 0, readyNs: 0, ipcNs: 0, receiveNs: 0, otherNs: 0 };
    for (const iv of model.threads.get(server)?.intervals ?? []) {
      if (iv.end <= a || iv.start >= b) continue;
      const pre = observedOverlap(model, iv.start, iv.end, a, rcv);
      if (iv.state === 'READY') st.readyNs += pre;
      else st.busyNs += pre;
      const o = observedOverlap(model, iv.start, iv.end, rcv, b);
      if (iv.state === 'RUNNING') st.runNs += o;
      else if (iv.state === 'READY') st.readyNs += o;
      else if (BLOCKED_IPC.has(iv.state)) st.ipcNs += o;
      else if (iv.state === 'RECEIVE') st.receiveNs += o;
      else st.otherNs += o;
    }
    return st;
  };
  type Activity = ReturnType<typeof serverActivity>;
  const activityParts = (st: Activity) =>
    [
      `${fmtNs(st.runNs)} running the handler`,
      st.readyNs > 0 ? `${fmtNs(st.readyNs)} READY (runnable but preempted)` : '',
      st.ipcNs > 0 ? `${fmtNs(st.ipcNs)} blocked on its own messages` : '',
      st.receiveNs > 0 ? `${fmtNs(st.receiveNs)} back in MsgReceive() with the reply deferred` : '',
      st.otherNs > 0 ? `${fmtNs(st.otherNs)} blocked otherwise` : '',
    ].filter(Boolean);
  /** One sentence on where the last server of a chain spent the time. */
  const chainStep = (st: Activity) => {
    const top = Math.max(st.runNs, st.readyNs, st.ipcNs, st.receiveNs, st.otherNs, st.busyNs);
    return top === 0
      ? 'its exchange lies in time the trace did not observe.'
      : top === st.runNs
        ? 'it spent the time running its handler, so profile that handler.'
        : top === st.readyNs
          ? 'it was runnable but preempted, so look at what held the CPU and at its priority.'
          : top === st.busyNs
            ? 'the message waited for it to call MsgReceive(), so it was busy with other clients.'
            : top === st.receiveNs
              ? 'it deferred the reply until an event, so the wait belongs to that event.'
              : top === st.ipcNs
                ? 'it was blocked on a send whose server the trace did not pair.'
                : 'it blocked on something other than message passing (a mutex, a device).';
  };
  const msgByClient = new Map<string, MessageExchange[]>();
  const msgPairs = new Map<string, MessageExchange[]>();
  for (const m of model.messages) {
    (msgByClient.get(m.client) ?? msgByClient.set(m.client, []).get(m.client)!).push(m);
    if (m.server) {
      const k = `${m.client}>${m.server}`;
      (msgPairs.get(k) ?? msgPairs.set(k, []).get(k)!).push(m);
    }
  }
  const ipcPairs: IpcPair[] = [...msgPairs.values()]
    .map((list) => ({
      client: list[0].client,
      server: list[0].server!,
      clientLabel: label(list[0].client),
      serverLabel: label(list[0].server!),
      count: list.length,
      errors: list.filter((m) => m.error).length,
      roundTrip: stats(list.filter(cleanTrip).map((m) => m.reply! - m.send)),
      unobserved: list.filter((m) => m.reply !== null && !m.lost && !cleanTrip(m)).length,
      queue: stats(list.map((m) => m.receive! - m.send)),
    }))
    .sort((a, b) => b.roundTrip.total - a.roundTrip.total || b.count - a.count)
    .slice(0, 100);

  // ---- multi-hop chains: a server that sends its own message while serving one. The model links
  // each nested send to the exchange its sender was serving (exact cases only), so a chain is a
  // root-to-leaf path through those links: client -> server -> that server's server -> ...
  const msgIndex = new Map<MessageExchange, number>(model.messages.map((m, i) => [m, i]));
  const children = new Map<number, number[]>();
  model.messages.forEach((m, i) => {
    if (m.parent !== null && m.server) (children.get(m.parent) ?? children.set(m.parent, []).get(m.parent)!).push(i);
  });
  const chainAcc = new Map<string, { path: string[]; roots: Set<number>; hops: Set<number>[] }>();
  const walk = (trail: number[]) => {
    const kids = children.get(trail[trail.length - 1]);
    if (kids && trail.length < 16) {
      for (const k of kids) walk([...trail, k]);
      return;
    }
    if (trail.length < 2) return;
    const path = [model.messages[trail[0]].client, ...trail.map((i) => model.messages[i].server!)];
    const key = path.join('>');
    const c = chainAcc.get(key) ?? chainAcc.set(key, { path, roots: new Set(), hops: trail.map(() => new Set<number>()) }).get(key)!;
    c.roots.add(trail[0]);
    trail.forEach((i, h) => c.hops[h].add(i));
  };
  for (const i of children.keys()) {
    const m = model.messages[i];
    if (m.parent === null && m.server) walk([i]);
  }
  const ipcChains: IpcChain[] = [...chainAcc.values()]
    .map((c) => {
      // Share of the outer round trip spent waiting on hop 2, over fully observed instances only.
      let inner = 0;
      let outer = 0;
      for (const r of c.roots) {
        const root = model.messages[r];
        const nested = (children.get(r) ?? []).map((i) => model.messages[i]).filter((m) => m.server === c.path[2]);
        if (!cleanTrip(root) || !nested.every(cleanTrip)) continue;
        outer += root.reply! - root.send;
        inner += nested.reduce((acc, m) => acc + (m.reply! - m.send), 0);
      }
      return {
        path: c.path,
        labels: c.path.map(label),
        count: c.roots.size,
        hops: c.hops.map((set) => stats([...set].map((i) => model.messages[i]).filter(cleanTrip).map((m) => m.reply! - m.send))),
        nestedShare: outer > 0 ? inner / outer : null,
      };
    })
    .sort((a, b) => b.count - a.count || b.path.length - a.path.length)
    .slice(0, 50);

  // ---- findings
  const findings: Finding[] = [];
  let fid = 0;
  const add = (f: Omit<Finding, 'id'>) => findings.push({ id: `F${String(++fid).padStart(3, '0')}`, ...f });

  const interferenceEvidence = (key: string, a: number, b: number, max = 3): { ev: Evidence[]; top: string | null; higherPrio: boolean } => {
    const ran = whoRan(model, a, b, key);
    const me = model.threads.get(key);
    const ev: Evidence[] = ran.slice(0, max).map((r) => {
      const t = model.threads.get(r.key);
      return { label: `ran during window: ${label(r.key)}${t?.prio != null ? ` prio ${t.prio}` : ''}`, start: a, end: b, thread: r.key, value: `${fmtNs(r.ns)} on CPU ${r.cpus.join(',')}` };
    });
    const top = ran[0]?.key ?? null;
    const tp = top ? model.threads.get(top)?.prio : null;
    return { ev, top, higherPrio: me?.prio != null && tp != null && tp >= me.prio };
  };

  // Rule: timing budget violations (from probe spans)
  for (const sm of spans) {
    if (!sm.budgetNs || sm.violations === 0) continue;
    const list = spanGroups.get(`${sm.name}|${sm.thread}`)!;
    const worst = [...list].sort((a, b) => b.duration - a.duration);
    // A miss whose overrun mostly lies in a silent gap was not observed; explain the worst *observed* one.
    const gapMiss = (s: (typeof list)[number]) => s.duration > sm.budgetNs! && gapOverlap(model, s.start, s.end) > 0.5 * (s.duration - sm.budgetNs!);
    const observedWorst = worst.filter((s) => !gapMiss(s));
    const wAll = worst[0];
    const w = observedWorst[0] && observedWorst[0].duration > sm.budgetNs ? observedWorst[0] : wAll;
    const t = model.threads.get(sm.thread);
    // During the worst instance, how long was the span thread READY (preempted / waiting for CPU)?
    let readyInWorst = 0;
    let ipcInWorst = 0;
    for (const iv of t?.intervals ?? []) {
      const ov = Math.min(w.end, iv.end) - Math.max(w.start, iv.start);
      if (ov <= 0) continue;
      if (iv.state === 'READY') readyInWorst += ov;
      if (BLOCKED_IPC.has(iv.state)) ipcInWorst += ov;
    }
    const inter = interferenceEvidence(sm.thread, w.start, w.end);
    const severity = sm.violationRate > 0.02 || wAll.duration > 2 * sm.budgetNs ? 'critical' : 'warning';
    const gapInWorst = gapOverlap(model, w.start, w.end);
    const violating = list.filter((s) => s.duration > sm.budgetNs!);
    const inGap = violating.filter(gapMiss).length;
    const lead =
      w === wAll
        ? `Worst instance took ${fmtNs(w.duration)} (${(w.duration / sm.budgetNs).toFixed(2)}× budget) on ${label(sm.thread)}.`
        : `Worst instance took ${fmtNs(wAll.duration)}, but most of its overrun lies in unobserved time. The worst observed miss took ${fmtNs(w.duration)} (${(w.duration / sm.budgetNs).toFixed(2)}× budget) on ${label(sm.thread)}.`;
    const gapNote = inGap
      ? ` ${inGap} of the ${violating.length} misses overlap silent gaps in the trace, where no CPU recorded any event; that time was not observed and cannot be attributed to a thread.`
      : '';
    const cause = gapInWorst > 0.5 * w.duration
      ? `${fmtNs(gapInWorst)} of that instance falls inside a silent gap in the trace (no events on any CPU), so the trace did not observe what delayed it, which is typical of a hypervisor descheduling a virtual machine, or of lost trace buffers.`
      : readyInWorst > ipcInWorst && readyInWorst > 0.2 * w.duration
        ? `The thread was READY (runnable but not on a CPU) for ${fmtNs(readyInWorst)} of that instance — CPU contention, not slow code. ${inter.top ? `Largest co-runner: ${label(inter.top)}.` : ''}`
        : ipcInWorst > 0.2 * w.duration
          ? `The thread spent ${fmtNs(ipcInWorst)} SEND/REPLY-blocked inside that instance — the IPC server path is the main contributor.`
          : `Most of the instance was spent RUNNING; the work itself got longer.${
              model.gaps.length ? ` This trace has silent gaps, so RUNNING time may also include hypervisor stalls shorter than ${fmtNs(GAP_NS)}.` : ''
            }`;
    add({
      rule: 'timing-budget',
      severity,
      title: `"${sm.name}" exceeded its ${fmtNs(sm.budgetNs)} budget ${sm.violations}× (${(sm.violationRate * 100).toFixed(1)}%)`,
      summary: `${lead} ${cause}${gapNote}`,
      subjects: [sm.thread],
      evidence: [
        ...(w === wAll ? worst : observedWorst).slice(0, 3).map((s) => ({ label: `span instance ${fmtNs(s.duration)}`, start: s.start, end: s.end, thread: s.key, seq: s.beginSeq, value: `${(s.duration / sm.budgetNs!).toFixed(2)}× budget` })),
        ...(w === wAll ? [] : [{ label: `worst instance ${fmtNs(wAll.duration)}, mostly unobserved`, start: wAll.start, end: wAll.end, thread: wAll.key, seq: wAll.beginSeq, value: `${fmtNs(gapOverlap(model, wAll.start, wAll.end))} in gaps` }]),
        { label: w === wAll ? 'READY time inside worst instance' : 'READY time inside worst observed miss', start: w.start, end: w.end, thread: sm.thread, value: fmtNs(readyInWorst) },
        ...(gapInWorst > 0 ? [{ label: 'unobserved (silent gap) inside worst instance', start: w.start, end: w.end, value: fmtNs(gapInWorst) }] : []),
        ...inter.ev,
      ],
      confidence: inGap > violating.length / 2 ? 0.6 : 0.95,
      confidenceRationale:
        inGap > violating.length / 2
          ? 'Span durations are exact, but most misses overlap silent gaps, so their cause is outside what the trace observed.'
          : 'Span begin/end come from explicit probe events on the same thread; durations are exact to the trace clock.',
      nextSteps: [
        // The first step follows the cause stated in the summary, so the two never disagree.
        gapInWorst > 0.5 * w.duration
          ? 'Capture again on real hardware or a VM with dedicated cores, so the delay falls in observed time.'
          : readyInWorst > ipcInWorst && readyInWorst > 0.2 * w.duration
            ? `Check priorities: is anything at or above prio ${t?.prio ?? '?'} sharing these CPUs? Consider runmask/affinity or adjusting the co-runner priority.`
            : ipcInWorst > 0.2 * w.duration
              ? 'Follow the SEND/REPLY chain: time the server thread that replies to this one.'
              : 'Profile the code path between the probe markers.',
        'Re-run with `instant compare` against a known-good baseline to confirm when this appeared.',
      ],
      metrics: { span: sm.name, budgetNs: sm.budgetNs, violations: sm.violations, worstNs: wAll.duration, worstObservedNs: w.duration, p99Ns: sm.stats.p99, readyInWorstNs: readyInWorst, missesInGaps: inGap },
    });
  }

  // Rule: scheduling latency (READY -> RUNNING) and priority anomalies.
  // Waiting is expected for the lowest-priority (background) work, so severity scales
  // with the thread's priority rank and whether it carries timing spans.
  const prios = threads.filter((t) => !t.idle && t.prio != null).map((t) => t.prio!).sort((a, b) => a - b);
  const medianPrio = prios.length ? prios[Math.floor(prios.length / 2)] : null;
  const spanThreads = new Set(spans.map((s) => s.thread));
  for (const tm of threads) {
    if (tm.idle || tm.readyLatency.count < 3) continue;
    if (tm.readyLatency.p99 < latencyThr && tm.readyLatency.max < 4 * latencyThr) continue;
    const t = model.threads.get(tm.key)!;
    const ready = t.intervals.filter((iv) => iv.state === 'READY' && !iv.open).sort((a, b) => b.end - b.start - (a.end - a.start));
    const w = ready[0];
    const inter = interferenceEvidence(tm.key, w.start, w.end);
    const lowerPrioRan = (() => {
      if (t.prio == null) return null;
      const ran = whoRan(model, w.start, w.end, tm.key);
      const lower = ran.filter((r) => {
        const p = model.threads.get(r.key)?.prio;
        return p != null && p < t.prio!;
      });
      return lower.length ? lower : null;
    })();
    const important = spanThreads.has(tm.key) || medianPrio == null || (tm.prio ?? 0) >= medianPrio;
    const wGap = gapOverlap(model, w.start, w.end);
    const unobserved = wGap > 0.5 * (w.end - w.start);
    add({
      rule: 'scheduling-latency',
      severity: !important ? 'info' : tm.readyLatency.p99 >= latencyThr * 2.5 ? 'critical' : 'warning',
      title: `${tm.label} waits up to ${fmtNs(tm.readyLatency.max)} for a CPU`,
      summary: `READY→RUNNING latency p99 ${fmtNs(tm.readyLatency.p99)}, p50 ${fmtNs(tm.readyLatency.p50)} over ${tm.readyLatency.count} wakeups (threshold ${fmtNs(latencyThr)}). ${
        inter.higherPrio ? 'During the worst wait, equal-or-higher-priority threads held the CPUs — this is priority-correct preemption, so the fix is in priority assignment or CPU partitioning.' : ''
      }${lowerPrioRan ? ` Lower-priority thread(s) ran during the worst wait (${lowerPrioRan.map((r) => label(r.key)).join(', ')}) — check runmask/affinity or inheritance effects.` : ''}${
        unobserved ? ` ${fmtNs(wGap)} of the worst wait lies inside a silent gap in the trace, so that part was not observed.` : ''
      }`,
      subjects: [tm.key],
      evidence: [{ label: 'longest READY interval', start: w.start, end: w.end, thread: tm.key, cpu: w.cpu, seq: w.seq, value: fmtNs(w.end - w.start) }, ...inter.ev],
      confidence: unobserved ? 0.5 : t.prio != null ? 0.9 : 0.75,
      confidenceRationale: unobserved
        ? 'The worst wait mostly overlaps unobserved time (silent gap): the latency is real on the trace clock, but its cause is not in the trace.'
        : t.prio != null
          ? 'Derived from THREAD state transitions with priority data.'
          : 'Derived from THREAD state transitions; no priority data, so causes are inferred from co-runners only.',
      nextSteps: ['Open the worst READY interval in the timeline and inspect the CPUs.', 'If the co-runner is higher priority by design, consider adaptive partitioning or moving it to another CPU via runmask.'],
      metrics: { p50Ns: tm.readyLatency.p50, p99Ns: tm.readyLatency.p99, maxNs: tm.readyLatency.max, wakeups: tm.readyLatency.count },
    });
    if (lowerPrioRan && w.end - w.start > latencyThr) {
      add({
        rule: 'priority-anomaly',
        severity: 'warning',
        title: `Lower-priority work ran while ${tm.label} (prio ${t.prio}) was READY`,
        summary: `For ${fmtNs(w.end - w.start)} the thread was runnable, yet ${lowerPrioRan.map((r) => label(r.key)).join(', ')} executed. On QNX this usually points to CPU affinity (runmask) restrictions or a trace window boundary.`,
        subjects: [tm.key, ...lowerPrioRan.map((r) => r.key)],
        evidence: lowerPrioRan.slice(0, 3).map((r) => ({ label: `lower-priority runner ${label(r.key)}`, start: w.start, end: w.end, thread: r.key, value: fmtNs(r.ns) })),
        confidence: 0.6,
        confidenceRationale: 'Runmask/affinity is not visible in the kernel trace; this is an indicator, not proof.',
        nextSteps: ['Check `pidin -f "a"`-style affinity information or the thread runmask on the target.'],
        metrics: { readyNs: w.end - w.start },
      });
    }
  }

  // Rule: starvation (continuous READY above threshold)
  for (const t of model.threads.values()) {
    if (t.idle) continue;
    const long = t.intervals.filter((iv) => iv.state === 'READY' && iv.end - iv.start >= starveThr);
    if (!long.length) continue;
    const w = long.sort((a, b) => b.end - b.start - (a.end - a.start))[0];
    const inter = interferenceEvidence(t.key, w.start, w.end);
    add({
      rule: 'starvation',
      severity: 'warning',
      title: `${threadLabel(t)} was starved for ${fmtNs(w.end - w.start)}`,
      summary: `${long.length} READY interval(s) at or above ${fmtNs(starveThr)}. ${inter.top ? `Main CPU holder: ${label(inter.top)}.` : ''}`,
      subjects: [t.key],
      evidence: [{ label: 'longest starvation', start: w.start, end: w.end, thread: t.key, seq: w.seq, value: fmtNs(w.end - w.start) }, ...inter.ev],
      confidence: 0.85,
      confidenceRationale: 'Continuous READY state observed in kernel THREAD events.',
      nextSteps: ['Decide whether this thread is allowed to be background work; if not, raise its priority or bound the CPU holder.'],
      metrics: { longestNs: w.end - w.start, count: long.length },
    });
  }

  // Rule: IPC blocking (REPLY/SEND blocked share)
  for (const tm of threads) {
    if (tm.idle) continue;
    const ipc = (tm.blockedNs['REPLY'] ?? 0) + (tm.blockedNs['SEND'] ?? 0);
    const active = tm.runNs + tm.readyNs + ipc;
    if (active <= 0 || ipc / active < 0.25 || ipc < 1_000_000) continue;
    const t = model.threads.get(tm.key)!;
    const ivs = t.intervals.filter((iv) => BLOCKED_IPC.has(iv.state)).sort((a, b) => b.end - b.start - (a.end - a.start));
    const w = ivs[0];
    const title = `${tm.label} spends ${((ipc / active) * 100).toFixed(0)}% of its active time blocked on message passing`;
    const head = `SEND/REPLY-blocked ${fmtNs(ipc)} vs RUNNING ${fmtNs(tm.runNs)}. Longest single wait ${fmtNs(w.end - w.start)}.`;
    const waitEv: Evidence = { label: `longest ${w.state}-blocked wait`, start: w.start, end: w.end, thread: tm.key, seq: w.seq, value: fmtNs(w.end - w.start) };
    const base = { ipcNs: ipc, runNs: tm.runNs, longestNs: w.end - w.start };
    const sent = (msgByClient.get(tm.key) ?? []).filter((m) => !m.lost);
    const received = sent.filter((m) => m.server);
    // How much of the blocked time the exchanges in the trace account for. The rest began before
    // the capture (its send is not in the trace), so its server is unknown.
    const pairedNs = sent.reduce((acc, m) => acc + (msgEnd(m) - m.send), 0);
    const covered = (iv: { start: number; end: number }) => sent.some((m) => m.send <= iv.start + 1_000 && msgEnd(m) >= iv.end - 1_000);
    const unpaired = !covered(w)
      ? ` The longest wait began before the capture${pairedNs < 0.5 * ipc ? `, and exchanges in the trace account for only ${fmtNs(pairedNs)} of the blocked time` : ''}, so its server is not in the trace.`
      : '';
    const mostlyPaired = pairedNs >= 0.5 * ipc;

    if (received.length) {
      // Exact: the busiest server by total observed round trip, and what it did during one representative exchange.
      const per = new Map<string, MessageExchange[]>();
      for (const m of received) (per.get(m.server!) ?? per.set(m.server!, []).get(m.server!)!).push(m);
      const busy = (l: MessageExchange[]) => l.reduce((acc, m) => acc + msgObserved(m), 0);
      const [server, list] = [...per.entries()].sort((x, y) => busy(y[1]) - busy(x[1]))[0];
      const clean = list.filter(cleanTrip);
      const rt = stats(clean.map((m) => m.reply! - m.send));
      // Explain the fully observed round trip closest to p99: the tail without a one-off outlier.
      // With none, the exchange with the most observed time (possibly still open at the end).
      // One exchange that is most of the blocked time is the story itself; otherwise show the tail.
      const dominantEx = list.find((m) => msgEnd(m) - m.send >= 0.5 * ipc);
      const shown = dominantEx
        ? dominantEx
        : clean.length
        ? clean.reduce((x, y) => (Math.abs(y.reply! - y.send - rt.p99) < Math.abs(x.reply! - x.send - rt.p99) ? y : x))
        : list.reduce((x, y) => (msgObserved(y) > msgObserved(x) ? y : x));
      const a = shown.send;
      const b = msgEnd(shown);
      const which = dominantEx
        ? 'the exchange that accounts for most of the blocked time'
        : clean.length
        ? Math.abs(b - a - rt.p99) < 1
          ? 'the p99 round trip'
          : 'the fully observed round trip closest to p99'
        : shown.reply === null
          ? 'the exchange still open at the end of the capture'
          : 'the round trip with the most observed time';
      const rcv = shown.receive!;
      const unobserved = gapOverlap(model, a, b);
      const obs = b - a - unobserved;
      const queueNs = rcv - a;
      // What the server thread did (observed time only). Before the receive it was either READY
      // (woken by the send, waiting for a CPU) or busy elsewhere; after it, the handler ran until the reply.
      const st = serverActivity(server, a, rcv, b);
      // The server's longest READY stretch inside the exchange: who held the CPU then.
      const sIvs = (model.threads.get(server)?.intervals ?? [])
        .filter((iv) => iv.state === 'READY' && iv.end > a && iv.start < b)
        .map((iv) => ({ start: Math.max(a, iv.start), end: Math.min(b, iv.end), seq: iv.seq }))
        .sort((x, y) => y.end - y.start - (x.end - x.start));
      const rw = sIvs[0];
      const inter = rw ? interferenceEvidence(server, rw.start, rw.end, 2) : { ev: [] as Evidence[], top: null };
      const parts = activityParts(st);
      // Nested hops: messages the server sent while serving this one (linked exactly in the model),
      // followed to the end of the chain, taking the nested exchange with the most observed time at each hop.
      const nested = (children.get(msgIndex.get(shown)!) ?? []).map((i) => model.messages[i]);
      const chain: MessageExchange[] = [];
      for (let cur = msgIndex.get(shown)!; chain.length < 15; ) {
        const kids = children.get(cur);
        if (!kids) break;
        cur = kids.reduce((x, y) => (msgObserved(model.messages[y]) > msgObserved(model.messages[x]) ? y : x));
        chain.push(model.messages[cur]);
      }
      const last = chain[chain.length - 1];
      const lastSt = last ? serverActivity(last.server!, last.send, last.receive!, msgEnd(last)) : null;
      const chainPath = [tm.key, server, ...chain.map((m) => m.server!)].map(label).join(' → ');
      const chainText = last
        ? ` While serving it, the server sent ${nested.length} nested message(s) of its own, ${fmtNs(nested.reduce((acc, m) => acc + msgObserved(m), 0))} observed in all. Longest chain: ${chainPath}; the last server, ${label(last.server!)}, spent ${activityParts(lastSt!).join(', ')}.`
        : '';
      const dominant = Math.max(st.runNs, st.readyNs, st.ipcNs, st.receiveNs, st.otherNs, st.busyNs);
      const step =
        obs <= 0 || dominant === 0
          ? 'This exchange lies in time the trace did not observe, so it cannot say what the server did. Capture again (on hardware or a VM with dedicated cores) to see it.'
          : dominant === st.readyNs
            ? `The server was runnable but preempted while the client waited${inter.top ? ` (CPU held by ${label(inter.top)})` : ''}. QNX runs a server at its client's priority once it receives the message, so look at what held the CPU and at the server's runmask.`
            : dominant === st.busyNs
              ? 'The message waited for the server to call MsgReceive(): the server was busy with other work or clients. Add server threads (a thread pool) or shorten the handler.'
              : dominant === st.receiveNs
                ? "The server received the message and went back to MsgReceive() without replying: it deferred the reply until an event (data arriving, a child exiting, a timer). The wait belongs to that event, not to the server's CPU time; this is expected for reads on a pipe or console and for waitpid()."
                : dominant === st.ipcNs
                  ? last
                    ? `The server was itself blocked sending to another server. The chain ends at ${label(last.server!)}: ${chainStep(lastSt!)}`
                    : 'The server was itself blocked sending to another server, but that send began before the capture or was not received in it: capture longer to follow the chain.'
                  : dominant === st.otherNs
                    ? 'After receiving, the server blocked on something other than message passing (a mutex, a condition variable, a device): look at what it waited for in that window.'
                    : 'The server spent the time running its handler: profile the handler for this message type.';
      const tripStats = rt.count
        ? `fully observed round trip p50 ${fmtNs(rt.p50)}, p99 ${fmtNs(rt.p99)} over ${rt.count}`
        : list.some((m) => m.reply !== null)
          ? 'no replied round trip was fully observed'
          : 'none replied before the capture ended';
      add({
        rule: 'ipc-blocking',
        severity: 'info',
        title,
        summary:
          `${head} Paired exactly from COMM events: ${list.length} message(s) to ${label(server)}, ${tripStats}. ` +
          `During ${which} (${fmtNs(obs)}${unobserved > 0 ? ` observed of ${fmtNs(b - a)}` : ''}) the server received the message after ${fmtNs(queueNs)}${st.busyNs > st.readyNs && queueNs > 0.25 * (b - a) ? ' (it was busy with other work)' : ''}, then spent ${parts.join(', ')}.` +
          `${rw && inter.top ? ` While the server was READY, the CPU was held by ${label(inter.top)}.` : ''}${chainText}${unpaired}`,
        subjects: [tm.key, server, ...chain.map((m) => m.server!).filter((k) => k !== tm.key && k !== server)],
        evidence: [
          { label: `${which} to ${label(server)}`, start: a, end: b, thread: tm.key, value: fmtNs(b - a) },
          ...chain.map((m) => ({ label: `nested hop ${label(m.client)} → ${label(m.server!)}`, start: m.send, end: msgEnd(m), thread: m.client, value: fmtNs(msgEnd(m) - m.send) })),
          ...(rw ? [{ label: 'server READY (preempted) during that exchange', start: rw.start, end: rw.end, thread: server, seq: rw.seq, value: fmtNs(rw.end - rw.start) }] : []),
          ...inter.ev,
          waitEv,
        ],
        confidence: mostlyPaired ? 0.9 : 0.8,
        confidenceRationale: mostlyPaired
          ? 'Client and server paired exactly by rcvid from COMM SND_MESSAGE, REC_MESSAGE and REPLY_MESSAGE events; blocked and server state times come from kernel THREAD events (unobserved gap time excluded).'
          : 'The exchanges shown are paired exactly from COMM events, but most of the blocked time began before the capture, so its server is not identified.',
        nextSteps: [step],
        metrics: { ...base, server, messages: list.length, pairedNs, ...(rt.count ? { roundTripP50: rt.p50, roundTripP99: rt.p99 } : {}), shownExchangeNs: b - a, queueNs, serverRunNs: st.runNs, serverReadyNs: st.readyNs, serverReceiveNs: st.receiveNs, ...(last ? { chainDepth: chain.length + 1, chainEnd: last.server!, chainPath } : {}) },
      });
      continue;
    }

    if (sent.length) {
      // Messages in the trace, but no receiving thread identified for any of them.
      const pending = [...sent].reverse().find((m) => m.receive === null && m.reply === null);
      const m = pending ?? sent[sent.length - 1];
      const proc = [...model.threads.values()].find((x) => x.pid === m.serverPid)?.process ?? `pid ${m.serverPid}`;
      add({
        rule: 'ipc-blocking',
        severity: 'info',
        title,
        summary: pending
          ? `${head} Its message to ${proc} (pid ${m.serverPid}) was sent at ${fmtNs(m.send - model.start)} and not received before the capture ended: no thread of that process called MsgReceive() for it.${unpaired}`
          : `${head} It sent ${sent.length} message(s) to ${proc} (pid ${m.serverPid}), but the receiving thread is not identified in the trace.${unpaired}`,
        subjects: [tm.key],
        evidence: [pending ? { label: `unreceived message to ${proc}`, start: m.send, end: model.end, thread: tm.key, value: fmtNs(model.end - m.send) } : { label: `message to ${proc}`, start: m.send, end: msgEnd(m), thread: tm.key, value: fmtNs(msgEnd(m) - m.send) }, waitEv],
        confidence: 0.8,
        confidenceRationale: pending
          ? 'The send is an exact COMM SND_MESSAGE event naming the server process; no REC_MESSAGE with its rcvid followed.'
          : 'The sends are exact COMM SND_MESSAGE events naming the server process; the receiving thread was not known when REC_MESSAGE was logged.',
        nextSteps: [pending ? `Check that ${proc} has a thread blocked in MsgReceive() on that channel, or whether all its threads are busy.` : 'Start the capture earlier so the receiving thread is known.'],
        metrics: { ...base, serverPid: m.serverPid, messages: sent.length, pairedNs },
      });
      continue;
    }

    if (model.messages.length) {
      // COMM was captured, but this thread sent nothing: its wait started before the capture.
      // Naming a co-running thread here would be a guess, so we do not.
      add({
        rule: 'ipc-blocking',
        severity: 'info',
        title,
        summary: `${head} COMM events were captured, but this thread sent no message during the capture: the wait began before the capture started, so its server is not in the trace.`,
        subjects: [tm.key],
        evidence: [waitEv],
        confidence: 0.8,
        confidenceRationale: 'Blocked time is exact. The send predates the capture, so the server is left unidentified rather than inferred from co-running threads.',
        nextSteps: ['Start the capture before the request is sent to pair it with its server.', 'A shell or daemon waiting for input is normally REPLY-blocked on its resource manager; that is expected.'],
        metrics: base,
      });
      continue;
    }

    const inter = interferenceEvidence(tm.key, w.start, w.end, 2);
    add({
      rule: 'ipc-blocking',
      severity: 'info',
      title,
      summary: `${head} ${inter.top ? `Likely server (ran during the wait): ${label(inter.top)}.` : ''}`,
      subjects: [tm.key],
      evidence: [waitEv, ...inter.ev],
      confidence: 0.7,
      confidenceRationale: 'Blocked time is exact; the server identity is inferred from co-running threads (enable COMM class events for exact pairing).',
      nextSteps: ['Capture with the COMM class enabled to pair client and server exactly.', 'Inspect the server handler for the message type on the hot path.'],
      metrics: base,
    });
  }

  // Rule: CPU saturation windows
  for (const c of cpus) {
    if (c.peakWindowPct < 95) continue;
    const ran = whoRan(model, c.peakWindowStart, c.peakWindowStart + windowNs).filter((r) => r.cpus.includes(c.cpu));
    add({
      rule: 'cpu-saturation',
      severity: c.peakWindowPct >= 99 ? 'warning' : 'info',
      title: `CPU ${c.cpu} saturated (${c.peakWindowPct.toFixed(0)}% busy) in a ${fmtNs(windowNs)} window`,
      summary: `Average utilization ${c.busyPct.toFixed(1)}%, but at least one window had no idle headroom. Any newly woken thread at or below the running priority must wait.`,
      subjects: ran.slice(0, 3).map((r) => r.key),
      evidence: ran.slice(0, 4).map((r) => ({ label: `busy: ${label(r.key)}`, start: c.peakWindowStart, end: c.peakWindowStart + windowNs, cpu: c.cpu, thread: r.key, value: fmtNs(r.ns) })),
      confidence: 0.9,
      confidenceRationale: 'Computed from RUNNING slices of non-idle threads.',
      nextSteps: ['Check whether the saturating thread is bounded (period/budget) or can be moved to another CPU.'],
      metrics: { peakPct: c.peakWindowPct, avgPct: c.busyPct },
    });
  }

  // Rule: periodic jitter
  for (const sm of spans) {
    if (!sm.periodJitter || sm.stats.count < 5) continue;
    const period = sm.stats.count > 1 ? dur / sm.stats.count : 0;
    if (sm.periodJitter.max < Math.max(50_000, period * 0.1)) continue;
    add({
      rule: 'release-jitter',
      severity: 'info',
      title: `"${sm.name}" release jitter up to ${fmtNs(sm.periodJitter.max)}`,
      summary: `Start-to-start deviation from the median period: p99 ${fmtNs(sm.periodJitter.p99)}, max ${fmtNs(sm.periodJitter.max)} across ${sm.stats.count} activations.`,
      subjects: [sm.thread],
      evidence: [],
      confidence: 0.8,
      confidenceRationale: 'Measured between consecutive probe begin markers; includes wake-up latency.',
      nextSteps: ['Correlate jitter peaks with interrupt bursts and scheduling latency in the timeline.'],
      metrics: { jitterMaxNs: sm.periodJitter.max, jitterP99Ns: sm.periodJitter.p99 },
    });
  }

  // Rule: interrupt handler duration outliers
  for (const it of interrupts) {
    if (it.duration.max < 50_000) continue;
    const inst = model.interrupts.filter((x) => x.vector === it.vector).sort((a, b) => b.end - b.start - (a.end - a.start))[0];
    add({
      rule: 'interrupt-latency',
      severity: it.duration.max > 200_000 ? 'warning' : 'info',
      title: `Interrupt ${it.vector}: kernel time up to ${fmtNs(it.duration.max)}`,
      summary: `${it.count} entries (${it.ratePerSec.toFixed(0)}/s), p99 ${fmtNs(it.duration.p99)}. Long INT_ENTR→INT_EXIT windows delay everything on that CPU.`,
      subjects: [],
      evidence: [{ label: 'longest interrupt', start: inst.start, end: inst.end, cpu: inst.cpu, value: fmtNs(inst.end - inst.start) }],
      confidence: 0.85,
      confidenceRationale: 'Paired INT_ENTR/INT_EXIT events on the same CPU.',
      nextSteps: ['Move work out of the ISR into an IST (InterruptAttachEvent + thread).'],
      metrics: { maxNs: it.duration.max, count: it.count },
    });
  }

  // Rule: silent gaps (unobserved time). Reported first-class because every timing finding
  // that overlaps a gap describes time the trace did not see.
  const silentNs = model.gaps.reduce((s, g) => s + (g.end - g.start), 0);
  if (model.gaps.length && silentNs > 0.01 * dur) {
    const top = [...model.gaps].sort((a, b) => b.end - b.start - (a.end - a.start));
    const share = silentNs / dur;
    add({
      rule: 'trace-gaps',
      severity: share > 0.1 ? 'critical' : 'warning',
      title: `${(share * 100).toFixed(0)}% of the trace is unobserved: ${model.gaps.length} silent gaps up to ${fmtNs(top[0].end - top[0].start)}`,
      summary: `For ${fmtNs(silentNs)} of ${fmtNs(dur)} no CPU recorded any event, not even clock interrupts or scheduling. A running QNX system is never that quiet, so either the target was not executing (a virtual machine descheduled by its hypervisor) or trace buffers were lost. Timing findings that overlap these gaps are flagged and down-weighted.`,
      subjects: [],
      evidence: top.slice(0, 5).map((g) => ({ label: 'silent gap', start: g.start, end: g.end, value: fmtNs(g.end - g.start) })),
      confidence: 0.9,
      confidenceRationale: `Gap = no event on any CPU for at least ${fmtNs(GAP_NS)}, measured directly on the trace clock.`,
      nextSteps: [
        'On a VM: measure timing on real hardware, or give the VM dedicated cores; hypervisor scheduling dominates these numbers.',
        'On hardware: raise the tracelogger buffer count (-n) or enable fewer event classes to avoid dropped buffers.',
      ],
      metrics: { silentNs, gaps: model.gaps.length, share },
    });
  }

  const sevOrder = { critical: 0, warning: 1, info: 2 } as const;
  findings.sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity] || b.confidence - a.confidence);
  findings.forEach((f, i) => (f.id = `F${String(i + 1).padStart(3, '0')}`));

  const healthScore = scoreHealth(findings);

  return {
    model,
    analysis: {
      meta: {
        provenance: trace.provenance,
        note: trace.note,
        sysname: trace.header.sysname,
        cpuCount: model.cpuCount,
        durationNs: model.duration,
        eventCount: trace.events.length,
        threadCount: model.threads.size,
        cyclesPerSec: trace.header.cyclesPerSec,
        silentNs: model.gaps.reduce((s, g) => s + (g.end - g.start), 0),
      },
      threads,
      cpus,
      spans,
      interrupts,
      kernelCalls,
      ipc: ipcPairs,
      ipcChains,
      findings,
      diagnostics: trace.diagnostics,
      assumptions: model.assumptions,
      healthScore,
    },
  };
}
