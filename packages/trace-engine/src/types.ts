/**
 * Core data model for Critical Instant.
 *
 * The input is the text emitted by QNX `traceprinter` (default -p format
 * "t:0x%08c CPU:%02C %-16Z:%-18z" followed by per-class parameters).
 * Everything downstream is derived deterministically from these events.
 */

/** Where a trace came from. Shown on every screen; never mixed up. */
export type Provenance = 'synthetic' | 'imported' | 'live';

export interface TraceHeader {
  /** Raw TRACE_* header keys as printed by traceprinter (e.g. TRACE_CYCLES_PER_SEC). */
  fields: Record<string, string>;
  cyclesPerSec: number | null;
  cpuCount: number | null;
  sysname: string | null;
}

export interface RawEvent {
  /** Index in file order (stable id used as evidence reference). */
  seq: number;
  /** 1-based source line number. */
  line: number;
  /** Unwrapped cycle count. */
  cycles: number;
  /** Nanoseconds since the first event (derived from cycles/cyclesPerSec). */
  t: number;
  cpu: number;
  /** traceprinter class column, e.g. THREAD, PROCESS, KER_CALL, INT_ENTR, USREVENT. */
  cls: string;
  /** traceprinter event column, e.g. THRUNNING, PROCCREATE_NAME, MSG_SENDV. */
  ev: string;
  /** key:value parameters (pid, tid, name, prio, ...). */
  args: Record<string, string>;
  /** Anything after the event column that was not key:value. */
  text: string;
}

export interface Diagnostic {
  level: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  line?: number;
}

export interface ParsedTrace {
  header: TraceHeader;
  events: RawEvent[];
  diagnostics: Diagnostic[];
  provenance: Provenance;
  /** Free-form note from the file (e.g. synthetic scenario description). */
  note: string | null;
  linesRead: number;
}

/** A thread state as reported by THREAD class events, without the TH prefix. */
export type ThreadState = string; // RUNNING, READY, SEND, RECEIVE, REPLY, MUTEX, NANOSLEEP, ...

export interface Interval {
  state: ThreadState;
  start: number; // ns
  end: number; // ns
  cpu: number; // cpu of the event that opened the interval
  /** true when the interval was still open at end of trace. */
  open: boolean;
  /** seq of the event that opened the interval. */
  seq: number;
}

export interface ThreadInfo {
  key: string; // "pid:tid"
  pid: number;
  tid: number;
  process: string | null;
  name: string | null;
  prio: number | null;
  idle: boolean;
  intervals: Interval[];
}

export interface RunSlice {
  key: string;
  start: number;
  end: number;
  cpu: number;
}

export interface SpanInstance {
  name: string;
  key: string;
  start: number;
  end: number;
  duration: number;
  beginSeq: number;
  endSeq: number;
}

export interface InterruptInstance {
  cpu: number;
  vector: string;
  start: number;
  end: number;
}

export interface KernelCallInstance {
  key: string | null;
  cpu: number;
  call: string;
  start: number;
  end: number;
}

/**
 * One message-passing exchange, paired from COMM class events: SND_MESSAGE (client's CPU, rcvid,
 * pid = server process), REC_MESSAGE (server's CPU, same rcvid) and REPLY_MESSAGE / MSG_ERROR
 * (tid + pid of the client). Pulses are not exchanges and are not recorded here.
 */
export interface MessageExchange {
  client: string; // pid:tid
  /** Receiving server thread (pid:tid); null when the message was never received in the trace. */
  server: string | null;
  serverPid: number;
  rcvid: string;
  send: number; // ns
  receive: number | null;
  reply: number | null;
  /** Unblocked with MsgError() instead of MsgReply(). */
  error: boolean;
  /** The trace lost this exchange's end: the client sent again before a reply was seen. */
  lost: boolean;
  /**
   * Index in `messages` of the exchange the client was serving when it sent this one (a nested hop,
   * client -> server -> its server): the client's most recent receive before the send was that
   * message, and it was not yet replied. Null when the client was serving no message (its last
   * receive was a pulse, or the message was already replied, or it received nothing in the trace).
   */
  parent: number | null;
}

export interface TraceModel {
  start: number;
  end: number;
  duration: number;
  cpuCount: number;
  threads: Map<string, ThreadInfo>;
  /** RUNNING slices per CPU, sorted by start. */
  runByCpu: RunSlice[][];
  spans: SpanInstance[];
  budgets: Map<string, number>; // span name -> budget ns
  interrupts: InterruptInstance[];
  kernelCalls: KernelCallInstance[];
  /** Message-passing exchanges in send order (empty when the COMM class was not captured). */
  messages: MessageExchange[];
  /** Stretches with no events on any CPU (unobserved time), sorted by start. */
  gaps: { start: number; end: number }[];
  assumptions: string[];
}

export interface Stats {
  count: number;
  min: number;
  max: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  total: number;
}

export type Severity = 'critical' | 'warning' | 'info';

export interface Evidence {
  label: string;
  start: number;
  end?: number;
  cpu?: number;
  thread?: string; // pid:tid
  value?: string;
  seq?: number;
}

export interface Finding {
  id: string;
  rule: string;
  severity: Severity;
  title: string;
  summary: string;
  /** Threads this finding is about (pid:tid). */
  subjects: string[];
  evidence: Evidence[];
  confidence: number; // 0..1
  confidenceRationale: string;
  nextSteps: string[];
  metrics: Record<string, number | string>;
}

export interface ThreadMetrics {
  key: string;
  label: string;
  pid: number;
  tid: number;
  prio: number | null;
  idle: boolean;
  runNs: number;
  cpuPct: number; // % of one CPU over the trace
  readyNs: number;
  blockedNs: Record<string, number>;
  switchesIn: number;
  readyLatency: Stats;
}

export interface SpanMetrics {
  name: string;
  thread: string;
  stats: Stats;
  budgetNs: number | null;
  violations: number;
  violationRate: number;
  periodJitter: Stats | null;
}

export interface IpcPair {
  client: string; // pid:tid
  server: string; // pid:tid of the receiving thread
  clientLabel: string;
  serverLabel: string;
  /** Exchanges received by the server in the trace. */
  count: number;
  /** Exchanges that ended with MsgError(). */
  errors: number;
  /** Send to reply, for replied exchanges with no silent gap inside (unobserved time is not attributed). */
  roundTrip: Stats;
  /** Replied exchanges left out of roundTrip because a silent gap falls inside them. */
  unobserved: number;
  /** Send to receive: how long the message waited for the server to pick it up (client SEND-blocked). */
  queue: Stats;
}

/** A multi-hop message chain: a server sent its own message while serving one (A -> B -> C ...). */
export interface IpcChain {
  /** Threads along the chain (pid:tid), the outermost client first. */
  path: string[];
  labels: string[];
  /** Outermost exchanges that contained the whole chain. */
  count: number;
  /** Per hop (path[i] -> path[i+1]): fully observed round trips of the exchanges on this chain. */
  hops: Stats[];
  /**
   * Share of the outermost round trip spent waiting on the second hop, over the instances whose
   * outer and nested exchanges were all fully observed. Null when there is none.
   */
  nestedShare: number | null;
}

export interface CpuMetrics {
  cpu: number;
  busyPct: number;
  peakWindowPct: number;
  peakWindowStart: number;
  switches: number;
}

export interface Analysis {
  meta: {
    provenance: Provenance;
    note: string | null;
    sysname: string | null;
    cpuCount: number;
    durationNs: number;
    eventCount: number;
    threadCount: number;
    cyclesPerSec: number | null;
    /** Total ns of the trace inside silent gaps (no events on any CPU). */
    silentNs: number;
  };
  threads: ThreadMetrics[];
  cpus: CpuMetrics[];
  spans: SpanMetrics[];
  interrupts: { vector: string; count: number; ratePerSec: number; duration: Stats }[];
  kernelCalls: { call: string; count: number; duration: Stats }[];
  /** Client -> server message-passing pairs from COMM events, busiest first. Absent in older analyses. */
  ipc: IpcPair[];
  /** Multi-hop chains followed from nested sends, most frequent first. Absent in older analyses. */
  ipcChains?: IpcChain[];
  findings: Finding[];
  diagnostics: Diagnostic[];
  assumptions: string[];
  healthScore: number;
}

export interface AnalyzeOptions {
  /** Ready-latency p99 above this raises a finding (ns). Default 200 µs. */
  latencyThresholdNs?: number;
  /** Continuous READY above this is reported as starvation (ns). Default 5 ms. */
  starvationThresholdNs?: number;
  /** Utilization window for saturation detection (ns). Default 10 ms. */
  windowNs?: number;
  /** Budgets supplied from outside the trace, span name -> ns. */
  budgets?: Record<string, number>;
}
