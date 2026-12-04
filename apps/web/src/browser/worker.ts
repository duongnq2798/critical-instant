/// <reference lib="webworker" />
// The Critical Instant engine running in the browser (in-browser build only). It answers the same
// questions as the HTTP API (apps/api/src/server.ts), so the views do not know which one they use.
// Bundled traces come with analyses computed at build time by this same engine; a trace you add is
// parsed and analyzed here, and never leaves the browser.
import { analyzeModel, analyzeTrace, buildModel, compareAnalyses, parseTraceText, renderMarkdownReport, timelineWindow, windowStats, QueryError, criticalInstant, parsePick } from '../../../../packages/trace-engine/src/index.ts';
import type { Analysis, Provenance, TraceModel } from '../../../../packages/trace-engine/src/index.ts';

interface Rec { id: string; name: string; provenance: Provenance; createdAt: string; bytes: number; analysis: Analysis }
interface Run { id: string; [k: string]: unknown }

class Fail extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let base = '';
const records = new Map<string, Rec>();
const uploaded = new Map<string, string>(); // id -> trace text, for traces added in this tab
const models = new Map<string, TraceModel>();
let runs: Run[] = [];
let ready: Promise<void> | null = null;

async function getJson<T>(file: string): Promise<T> {
  const r = await fetch(base + file);
  if (!r.ok) throw new Fail(r.status, 'static-data', `Could not load ${file} (${r.status})`);
  return r.json() as Promise<T>;
}

function init() {
  ready ??= (async () => {
    const [items, inv] = await Promise.all([getJson<Rec[]>('index.json'), getJson<Run[]>('investigations.json')]);
    for (const r of items) records.set(r.id, r);
    runs = inv;
  })();
  return ready;
}

function summary(r: Rec) {
  const a = r.analysis;
  const n = (s: string) => a.findings.filter((f) => f.severity === s).length;
  return {
    id: r.id, name: r.name, provenance: r.provenance, createdAt: r.createdAt, bytes: r.bytes,
    durationNs: a.meta.durationNs, eventCount: a.meta.eventCount, cpuCount: a.meta.cpuCount, threadCount: a.meta.threadCount,
    healthScore: a.healthScore, silentNs: a.meta.silentNs ?? 0,
    findings: { critical: n('critical'), warning: n('warning'), info: n('info') },
  };
}

function rec(id: string): Rec {
  const r = records.get(id);
  if (!r) throw new Fail(404, 'not-found', `trace ${id} not found`);
  return r;
}

async function model(id: string): Promise<TraceModel> {
  const hit = models.get(id);
  if (hit) {
    models.delete(id);
    models.set(id, hit);
    return hit;
  }
  const r = rec(id);
  let text = uploaded.get(id);
  if (text === undefined) {
    const res = await fetch(`${base}${encodeURIComponent(id)}.txt.gz`);
    if (!res.ok) throw new Fail(res.status, 'static-data', `Could not load the trace ${id}`);
    const buf = await res.blob();
    const magic = new Uint8Array(await buf.slice(0, 2).arrayBuffer());
    // Some servers already decode .gz (Content-Encoding); only inflate when the gzip magic is still there.
    text = magic[0] === 0x1f && magic[1] === 0x8b ? await new Response(buf.stream().pipeThrough(new DecompressionStream('gzip'))).text() : await buf.text();
  }
  const m = analyzeTrace(parseTraceText(text, { provenance: r.provenance })).model;
  models.set(id, m);
  while (models.size > 3) models.delete(models.keys().next().value!);
  return m;
}

const ops: Record<string, (...a: never[]) => unknown> = {
  health: () => ({ ok: true, version: '0.1.0', readOnly: false, auth: false, mode: 'browser' }),
  traces: () => ({ items: [...records.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(summary) }),
  trace: (id: string) => ({ ...summary(rec(id)), analysis: rec(id).analysis }),
  report: (id: string) => renderMarkdownReport(rec(id).analysis, `Critical Instant report — ${rec(id).name}`),
  compare: (b: string, c: string) => {
    const a = records.get(b);
    const z = records.get(c);
    if (!a || !z) throw new Fail(400, 'bad-request', 'base and candidate must be existing trace ids');
    return { base: summary(a), candidate: summary(z), comparison: compareAnalyses(a.analysis, z.analysis, { tolerance: 0.2 }) };
  },
  timeline: async (id: string, from: number, to: number) => {
    const m = await model(id);
    const f = Number.isFinite(from) ? from : m.start;
    const t = Number.isFinite(to) ? to : m.end;
    if (t <= f) throw new Fail(400, 'bad-range', 'from/to must be numbers with to > from (ns)');
    return timelineWindow(m, f, t, Math.max(0, (t - f) / 4000));
  },
  window: async (id: string, from: number, to: number) => {
    try {
      return windowStats(await model(id), from, to);
    } catch (e) {
      if (e instanceof QueryError) throw new Fail(400, 'bad-range', e.message);
      throw e;
    }
  },
  instant: async (id: string, span: string | undefined, pick: string | undefined, baseId: string | undefined) => {
    if (baseId && !records.has(baseId)) throw new Fail(404, 'not-found', `trace ${baseId} not found`);
    const m = await model(id);
    const baseline = baseId ? await model(baseId) : undefined;
    try {
      return criticalInstant(m, { span, pick: parsePick(pick), baseline });
    } catch (e) {
      if (e instanceof QueryError) throw new Fail(400, 'bad-span', e.message);
      throw e;
    }
  },
  spans: async (id: string) => {
    const m = await model(id);
    const groups: Record<string, { name: string; thread: string; budgetNs: number | null; items: [number, number][] }> = {};
    for (const s of m.spans) (groups[`${s.name}|${s.key}`] ??= { name: s.name, thread: s.key, budgetNs: m.budgets.get(s.name) ?? null, items: [] }).items.push([s.start, s.duration]);
    return { start: m.start, end: m.end, groups: Object.values(groups), gaps: m.gaps.map((g) => [g.start, g.end]) };
  },
  upload: async (name: string, file: Blob, progress: (stage: string) => void) => {
    if (file.size > 256 * 1048576) throw new Fail(413, 'too-large', 'Upload exceeds 256 MB');
    const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
    if (head.includes(0)) throw new Fail(415, 'binary', 'This looks like a binary .kev file. Convert it on the target or host with: traceprinter -f trace.kev -o trace.txt');
    const text = await file.text();
    const parsed = parseTraceText(text);
    progress('parsed');
    if (parsed.events.length === 0) throw new Fail(422, 'no-events', 'No trace events found. Add traceprinter text output (convert .kev files with traceprinter first).');
    // each stage is reported when it is done: threads rebuilt, then spans checked against budgets, then the instant
    const built = buildModel(parsed);
    progress('model');
    const { analysis, model: m } = analyzeModel(parsed, built);
    progress('spans');
    const scene = criticalInstant(m);
    progress('contention');
    const id = crypto.randomUUID();
    const r: Rec = { id, name: name.slice(0, 120), provenance: parsed.provenance, createdAt: new Date().toISOString(), bytes: file.size, analysis };
    records.set(id, r);
    uploaded.set(id, text);
    models.set(id, m);
    return { ...summary(r), instant: scene != null };
  },
  remove: (id: string) => {
    if (!uploaded.has(id)) throw new Fail(403, 'protected', 'Bundled traces cannot be removed');
    records.delete(id);
    uploaded.delete(id);
    models.delete(id);
    return { deleted: id };
  },
  investigations: () => ({ items: runs.map(({ steps: _s, ...rest }) => rest) }),
  investigation: (id: string) => {
    const r = runs.find((x) => x.id === id);
    if (!r) throw new Fail(404, 'not-found', 'investigation not found');
    return r;
  },
  investigate: () => {
    throw new Fail(503, 'no-credentials', 'This in-browser demo holds no API key, so it shows recorded runs. Run Critical Instant locally with ANTHROPIC_API_KEY set to start new ones.');
  },
};

self.onmessage = async (ev: MessageEvent<{ n: number; op: string; args: unknown[]; base?: string }>) => {
  const { n, op, args } = ev.data;
  if (ev.data.base) base = ev.data.base;
  try {
    await init();
    const fn = ops[op];
    if (!fn) throw new Fail(404, 'not-found', `No operation ${op}`);
    // every op gets a progress reporter as its last argument; only upload uses it
    const result = await (fn as (...a: unknown[]) => unknown)(...args, (stage: string) => self.postMessage({ n, progress: stage }));
    self.postMessage({ n, ok: true, result });
  } catch (e) {
    const f = e instanceof Fail ? e : new Fail(500, 'internal', e instanceof Error ? e.message : String(e));
    self.postMessage({ n, ok: false, status: f.status, code: f.code, message: f.message });
  }
};
