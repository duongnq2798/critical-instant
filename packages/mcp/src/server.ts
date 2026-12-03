#!/usr/bin/env node
/**
 * Critical Instant MCP server (stdio, JSON-RPC 2.0, newline-delimited).
 *
 * Read-only tools that let an AI assistant analyze QNX traceprinter output with the
 * same deterministic engine as the CLI. Files are only read from directories listed
 * in INSTANT_MCP_ROOTS (path-delimited), default: the current working directory.
 * No tool writes files, runs commands, or contacts the network.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { delimiter, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { ASSERTION_SCHEMA, analyzeTrace, compareAnalyses, fmtNs, missContention, parseTraceText, renderMarkdownReport, threadLabel, verifyAssertion, whoRan, windowStats } from '../../trace-engine/src/index.ts';
import type { Assertion } from '../../trace-engine/src/index.ts';

const ROOTS = (process.env.INSTANT_MCP_ROOTS ?? process.cwd()).split(delimiter).filter(Boolean).map((r) => realpathSync(resolve(r)));
const MAX = 256 * 1024 * 1024;
const cache = new Map<string, { mtime: number; result: ReturnType<typeof analyzeTrace> }>();

function safePath(p: unknown): string {
  if (typeof p !== 'string' || !p) throw new Error('path is required');
  const abs = realpathSync(resolve(p));
  if (!ROOTS.some((r) => abs === r || abs.startsWith(r + sep))) throw new Error(`path is outside the allowed roots (${ROOTS.join(', ')}). Set INSTANT_MCP_ROOTS to allow it.`);
  return abs;
}

function load(p: unknown) {
  const abs = safePath(p);
  const st = statSync(abs);
  if (st.size > MAX) throw new Error('trace too large');
  const hit = cache.get(abs);
  if (hit && hit.mtime === st.mtimeMs) return hit.result;
  const text = readFileSync(abs, 'utf8');
  const parsed = parseTraceText(text);
  if (!parsed.events.length) throw new Error('no trace events found; expected traceprinter text output');
  const result = analyzeTrace(parsed);
  cache.set(abs, { mtime: st.mtimeMs, result });
  return result;
}

const pathProp = { type: 'string', description: 'Path to a traceprinter text file' };
const TOOLS = [
  {
    name: 'analyze_trace',
    description: 'Analyze a QNX kernel trace (traceprinter text). Returns provenance, health score, timing spans and a compact list of findings. Read-only.',
    inputSchema: { type: 'object', properties: { path: pathProp }, required: ['path'] },
  },
  {
    name: 'get_finding',
    description: 'Full detail for one finding: evidence windows (ns from trace start), thread ids, confidence rationale and next steps.',
    inputSchema: { type: 'object', properties: { path: pathProp, id: { type: 'string', description: 'Finding id, e.g. F001' } }, required: ['path', 'id'] },
  },
  {
    name: 'who_ran',
    description: 'Which threads ran on which CPUs during a time window — the core question when a deadline was missed.',
    inputSchema: { type: 'object', properties: { path: pathProp, from_ns: { type: 'number' }, to_ns: { type: 'number' } }, required: ['path', 'from_ns', 'to_ns'] },
  },
  {
    name: 'thread_states',
    description: 'State intervals (RUNNING, READY, SEND, REPLY, RECEIVE, ...) for one thread inside a window. Max 400 intervals.',
    inputSchema: { type: 'object', properties: { path: pathProp, thread: { type: 'string', description: 'pid:tid' }, from_ns: { type: 'number' }, to_ns: { type: 'number' } }, required: ['path', 'thread'] },
  },
  {
    name: 'compare_traces',
    description: 'Regression check between a baseline and a candidate trace. Returns pass/fail, regressions, new findings and multi-hop message chains matched across the runs.',
    inputSchema: { type: 'object', properties: { baseline: pathProp, candidate: pathProp, tolerance: { type: 'number', description: 'Relative change counted as regression, default 0.2' }, gate_chains: { type: 'boolean', description: 'Count a slower multi-hop chain hop as a regression (default false)' } }, required: ['baseline', 'candidate'] },
  },
  {
    name: 'window_stats',
    description: 'For a time window: ns each thread spent RUNNING, READY, SEND/REPLY-blocked; per-CPU occupancy and top threads; unobserved (no-event) ns. Times are ns from trace start.',
    inputSchema: { type: 'object', properties: { path: pathProp, from_ns: { type: 'number' }, to_ns: { type: 'number' } }, required: ['path', 'from_ns', 'to_ns'] },
  },
  {
    name: 'miss_contention',
    description: 'For a probe span with a budget: across every fully observed over-budget instance, the threads that ran on any CPU while the span thread was READY (ranNs, misses, prio, atOrAbovePrio; with a baseline, inBaseline=false marks threads that are new). Finds causes that the worst miss alone hides.',
    inputSchema: { type: 'object', properties: { path: pathProp, span: { type: 'string' }, baseline: { ...pathProp, description: 'Optional baseline trace, to mark threads that are new' } }, required: ['path', 'span'] },
  },
  {
    name: 'verify_claims',
    description: 'Recompute typed claims about a trace and return verified / contradicted / unverifiable for each, with the actual value. Use before stating timing facts.',
    inputSchema: { type: 'object', properties: { path: pathProp, baseline: { ...pathProp, description: 'Optional baseline trace, needed for metric_delta claims' }, claims: { type: 'array', items: ASSERTION_SCHEMA } }, required: ['path', 'claims'] },
  },
  {
    name: 'trace_report',
    description: 'Markdown evidence report for a trace (returned as text, nothing is written to disk).',
    inputSchema: { type: 'object', properties: { path: pathProp }, required: ['path'] },
  },
];

type Args = Record<string, unknown>;
function call(name: string, a: Args): unknown {
  switch (name) {
    case 'window_stats': {
      const { model } = load(a.path);
      return windowStats(model, Number(a.from_ns), Number(a.to_ns));
    }
    case 'miss_contention': {
      const { model } = load(a.path);
      return missContention(model, String(a.span), a.baseline ? load(a.baseline).model : undefined);
    }
    case 'verify_claims': {
      if (!Array.isArray(a.claims)) throw new Error('claims must be an array');
      const x = load(a.path);
      const b = a.baseline ? load(a.baseline) : undefined;
      const ctx = { name: String(a.path), ...x, baseline: b ? { name: String(a.baseline), ...b } : undefined };
      return (a.claims as Assertion[]).map((c) => ({ claim: c, ...verifyAssertion(ctx, c) }));
    }
    case 'analyze_trace': {
      const { analysis: x } = load(a.path);
      return {
        provenance: x.meta.provenance,
        provenanceNote: x.meta.provenance === 'synthetic' ? 'Simulated trace, not captured on a QNX target.' : undefined,
        duration: fmtNs(x.meta.durationNs),
        cpus: x.meta.cpuCount,
        events: x.meta.eventCount,
        healthScore: x.healthScore,
        spans: x.spans.map((s) => ({ name: s.name, thread: s.thread, count: s.stats.count, p50: fmtNs(s.stats.p50), p99: fmtNs(s.stats.p99), max: fmtNs(s.stats.max), budget: s.budgetNs ? fmtNs(s.budgetNs) : null, violations: s.violations })),
        topThreads: x.threads.filter((t) => !t.idle).slice(0, 10).map((t) => ({ thread: t.key, label: t.label, prio: t.prio, cpuPct: +t.cpuPct.toFixed(1), readyP99: fmtNs(t.readyLatency.p99) })),
        findings: x.findings.map((f) => ({ id: f.id, severity: f.severity, rule: f.rule, title: f.title })),
        assumptions: x.assumptions,
        diagnostics: x.diagnostics.filter((d) => d.level !== 'info').slice(0, 10),
      };
    }
    case 'get_finding': {
      const f = load(a.path).analysis.findings.find((f) => f.id === a.id);
      if (!f) throw new Error(`finding ${String(a.id)} not found`);
      return f;
    }
    case 'who_ran': {
      const { model } = load(a.path);
      const from = Number(a.from_ns);
      const to = Number(a.to_ns);
      if (!(to > from)) throw new Error('to_ns must be greater than from_ns');
      return whoRan(model, from, to).slice(0, 30).map((r) => ({ thread: r.key, label: threadLabel(model.threads.get(r.key)), prio: model.threads.get(r.key)?.prio ?? null, ran: fmtNs(r.ns), ranNs: r.ns, cpus: r.cpus }));
    }
    case 'thread_states': {
      const { model } = load(a.path);
      const th = model.threads.get(String(a.thread));
      if (!th) throw new Error(`thread ${String(a.thread)} not found; use pid:tid from analyze_trace`);
      const from = a.from_ns === undefined ? model.start : Number(a.from_ns);
      const to = a.to_ns === undefined ? model.end : Number(a.to_ns);
      const ivs = th.intervals.filter((i) => i.end >= from && i.start <= to);
      return { thread: th.key, label: threadLabel(th), prio: th.prio, truncated: ivs.length > 400, intervals: ivs.slice(0, 400).map((i) => ({ state: i.state, startNs: i.start, endNs: i.end, duration: fmtNs(i.end - i.start), cpu: i.cpu })) };
    }
    case 'compare_traces': {
      const tol = a.tolerance === undefined ? undefined : Number(a.tolerance);
      const c = compareAnalyses(load(a.baseline).analysis, load(a.candidate).analysis, { tolerance: tol, gateChains: a.gate_chains === true });
      return { verdict: c.verdict, summary: c.summary, regressions: c.regressions, newFindings: c.newFindings, resolvedFindings: c.resolvedFindings, chains: c.chains, chainsGated: c.chainsGated, healthScore: c.healthScore };
    }
    case 'trace_report':
      return renderMarkdownReport(load(a.path).analysis);
    default:
      throw new Error(`unknown tool ${name}`);
  }
}

function reply(id: unknown, result: unknown) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}
function error(id: unknown, code: number, message: string) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg: { id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    msg = JSON.parse(line);
  } catch {
    return error(null, -32700, 'Parse error');
  }
  const { id, method, params } = msg;
  if (id === undefined) return; // notification (e.g. notifications/initialized)
  try {
    switch (method) {
      case 'initialize':
        return reply(id, {
          protocolVersion: (params?.protocolVersion as string) ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'critical-instant', version: '0.1.0' },
          instructions: 'Critical Instant: deterministic analysis of QNX kernel traces (traceprinter text). Start with analyze_trace, drill into findings with get_finding and who_ran. Always cite evidence windows; never infer telemetry the tools did not return. Synthetic traces are simulations.',
        });
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        return reply(id, { tools: TOOLS });
      case 'tools/call': {
        const name = String(params?.name ?? '');
        try {
          const out = call(name, (params?.arguments as Args) ?? {});
          return reply(id, { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) }] });
        } catch (e) {
          return reply(id, { isError: true, content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }] });
        }
      }
      default:
        return error(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    return error(id, -32603, e instanceof Error ? e.message : String(e));
  }
});
