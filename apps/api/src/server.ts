import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, dirname } from 'node:path';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { analyzeTrace, compareAnalyses, parseTraceText, renderComparisonMarkdown, renderMarkdownReport, simulate, SCENARIOS, timelineWindow, histogram, windowStats, QueryError, criticalInstant, parsePick } from '../../../packages/trace-engine/src/index.ts';
import { investigate, isCredentialError } from '../../../packages/investigate/src/index.ts';
import type { Analysis, TraceModel, Provenance } from '../../../packages/trace-engine/src/index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const MAX_UPLOAD = Number(process.env.INSTANT_MAX_UPLOAD_MB ?? 256) * 1024 * 1024;

export interface TraceRecord {
  id: string;
  name: string;
  provenance: Provenance;
  createdAt: string;
  bytes: number;
  analysis: Analysis;
}

interface Store {
  dir: string;
  records: Map<string, TraceRecord>;
  models: Map<string, TraceModel>; // small LRU of in-memory models for timeline queries
}

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function openStore(dir: string): Store {
  mkdirSync(join(dir, 'traces'), { recursive: true });
  const records = new Map<string, TraceRecord>();
  for (const f of readdirSync(join(dir, 'traces'))) {
    if (!f.endsWith('.json')) continue;
    try {
      const r = JSON.parse(readFileSync(join(dir, 'traces', f), 'utf8')) as TraceRecord;
      records.set(r.id, r);
    } catch {
      /* skip corrupt record */
    }
  }
  return { dir, records, models: new Map() };
}

function ingest(store: Store, name: string, text: string, provenance?: Provenance, id: string = randomUUID()): TraceRecord {
  const parsed = parseTraceText(text, { provenance });
  if (parsed.events.length === 0) throw new HttpError(422, 'no-events', 'No trace events found. Upload traceprinter text output (convert .kev files with traceprinter first).');
  const { analysis, model } = analyzeTrace(parsed);
  const rec: TraceRecord = { id, name: name.slice(0, 120), provenance: parsed.provenance, createdAt: new Date().toISOString(), bytes: Buffer.byteLength(text), analysis };
  writeFileSync(join(store.dir, 'traces', `${id}.txt`), text);
  writeFileSync(join(store.dir, 'traces', `${id}.json`), JSON.stringify(rec));
  store.records.set(id, rec);
  cacheModel(store, id, model);
  return rec;
}

function cacheModel(store: Store, id: string, model: TraceModel) {
  store.models.delete(id);
  store.models.set(id, model);
  while (store.models.size > 6) store.models.delete(store.models.keys().next().value!);
}

function getModel(store: Store, id: string): TraceModel {
  const m = store.models.get(id);
  if (m) {
    cacheModel(store, id, m);
    return m;
  }
  const rec = store.records.get(id);
  if (!rec) throw new HttpError(404, 'not-found', `trace ${id} not found`);
  const text = readFileSync(join(store.dir, 'traces', `${id}.txt`), 'utf8');
  const { model } = analyzeTrace(parseTraceText(text, { provenance: rec.provenance }));
  cacheModel(store, id, model);
  return model;
}

/** Real captures shipped with the repo (gzipped traceprinter text). Provenance comes from the file. */
const REAL_TRACES: { id: string; name: string; file: string }[] = [
  { id: 'qnx-baseline', name: 'QNX 8.0 capture · baseline', file: 'qnx80-vbox-baseline.txt.gz' },
  { id: 'qnx-regression', name: 'QNX 8.0 capture · regression', file: 'qnx80-vbox-regression.txt.gz' },
  { id: 'qnx-baseline-rerun', name: 'QNX 8.0 capture · baseline re-run', file: 'qnx80-vbox-baseline-rerun.txt.gz' },
  { id: 'qnx-fix', name: 'QNX 8.0 capture · fix', file: 'qnx80-vbox-fix.txt.gz' },
];

function seedSamples(store: Store) {
  for (const [key, spec] of Object.entries(SCENARIOS)) {
    // Re-generated on every start so samples always reflect the current engine.
    const id = `sample-${key}`;
    ingest(store, `Synthetic · ${key}`, simulate(spec), 'synthetic', id);
  }
  for (const r of REAL_TRACES) {
    const path = join(ROOT, 'examples/traces', r.file);
    if (!existsSync(path)) continue;
    ingest(store, r.name, gunzipSync(readFileSync(path)).toString('utf8'), undefined, r.id);
  }
}

function summary(r: TraceRecord) {
  const a = r.analysis;
  return {
    id: r.id,
    name: r.name,
    provenance: r.provenance,
    createdAt: r.createdAt,
    bytes: r.bytes,
    durationNs: a.meta.durationNs,
    eventCount: a.meta.eventCount,
    cpuCount: a.meta.cpuCount,
    threadCount: a.meta.threadCount,
    healthScore: a.healthScore,
    silentNs: a.meta.silentNs ?? 0,
    findings: { critical: a.findings.filter((f) => f.severity === 'critical').length, warning: a.findings.filter((f) => f.severity === 'warning').length, info: a.findings.filter((f) => f.severity === 'info').length },
  };
}

async function readBody(req: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, 'too-large', `Upload exceeds ${Math.round(limit / 1048576)} MB`);
    chunks.push(chunk as Buffer);
  }
  const buf = Buffer.concat(chunks);
  if (buf.subarray(0, 4096).includes(0)) throw new HttpError(415, 'binary', 'This looks like a binary .kev file. Convert it on the target or host with: traceprinter -f trace.kev -o trace.txt');
  return buf.toString('utf8');
}

function send(res: ServerResponse, status: number, body: unknown, type = 'application/json') {
  const data = type === 'application/json' ? JSON.stringify(body) : String(body);
  res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(data);
}

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon' };

function serveStatic(res: ServerResponse, path: string): boolean {
  const dist = join(ROOT, 'apps/web/dist');
  if (!existsSync(dist)) return false;
  let file = resolve(dist, '.' + decodeURIComponent(path));
  if (!file.startsWith(dist)) return false;
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
  const immutable = /[\/]assets[\/]/.test(file);
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' });
  res.end(readFileSync(file));
  return true;
}

const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

/** Fixed-window per-client request limiter (in memory; one process). */
function rateLimiter(limitPerMin: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (client: string): number | null => {
    if (limitPerMin <= 0) return null;
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    const h = hits.get(client);
    if (!h || h.reset < now) {
      hits.set(client, { n: 1, reset: now + 60_000 });
      return null;
    }
    h.n++;
    return h.n > limitPerMin ? Math.ceil((h.reset - now) / 1000) : null;
  };
}

/** Recorded runs shipped in examples/investigations (always marked recorded) plus runs made by this server, newest first. */
type RunFile = { id: string; startedAt: string; steps?: unknown; recorded?: boolean; [k: string]: unknown };
function listRuns(dataDir: string): RunFile[] {
  const read = (dir: string, recorded: boolean): RunFile[] => {
    if (!existsSync(dir)) return [];
    const out: RunFile[] = [];
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const r = JSON.parse(readFileSync(join(dir, f), 'utf8')) as RunFile;
        if (typeof r.id === 'string' && /^[\w-]+$/.test(r.id)) out.push(recorded ? { ...r, recorded: true } : r);
      } catch {
        // skip unreadable files
      }
    }
    return out;
  };
  return [...read(join(ROOT, 'examples', 'investigations'), true), ...read(join(dataDir, 'investigations'), false)]
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
}

export interface AppOptions {
  dataDir?: string;
  token?: string;
  seed?: boolean;
  /** Public demo mode: no uploads or deletes. Env: INSTANT_READONLY=1 */
  readOnly?: boolean;
  /** Requests per minute per client; 0 disables. Env: INSTANT_RATE_LIMIT. Default 240 in read-only mode, else off. */
  rateLimit?: number;
  /** Use X-Forwarded-For for the client address (only behind your own proxy). Env: INSTANT_TRUST_PROXY=1 */
  trustProxy?: boolean;
  /** The investigator to run for POST /investigate. Defaults to the Claude one; tests pass a stub (then no API key is needed). */
  investigate?: typeof investigate;
}

export function createApp(opts: AppOptions = {}) {
  const store = openStore(opts.dataDir ?? join(ROOT, '.data'));
  if (opts.seed !== false) seedSamples(store);
  const token = opts.token ?? process.env.INSTANT_API_TOKEN;
  const readOnly = opts.readOnly ?? process.env.INSTANT_READONLY === '1';
  const trustProxy = opts.trustProxy ?? process.env.INSTANT_TRUST_PROXY === '1';
  const runInvestigation = opts.investigate ?? investigate;
  let investigating = false;
  const limit = rateLimiter(opts.rateLimit ?? (process.env.INSTANT_RATE_LIMIT !== undefined ? Number(process.env.INSTANT_RATE_LIMIT) : readOnly ? 240 : 0));

  const authorized = (req: IncomingMessage) => {
    if (!token) return true;
    const h = req.headers.authorization ?? '';
    const given = Buffer.from(h.replace(/^Bearer\s+/i, ''));
    const want = Buffer.from(token);
    return given.length === want.length && timingSafeEqual(given, want);
  };

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const p = url.pathname;
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    const client = (trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : '') || req.socket.remoteAddress || '?';
    const retry = p.startsWith('/api/') ? limit(client) : null;
    if (retry !== null) {
      res.setHeader('retry-after', String(retry));
      return send(res, 429, { error: { code: 'rate-limited', message: `Too many requests; retry in ${retry}s` } });
    }
    const origin = req.headers.origin;
    if (origin && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-allow-headers', 'content-type, authorization, x-instant-client');
      res.setHeader('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') return send(res, 204, '');
    try {
      if (!p.startsWith('/api/')) {
        if (req.method === 'GET' && serveStatic(res, p)) return;
        throw new HttpError(404, 'not-found', 'Not found');
      }
      if (p === '/api/health') return send(res, 200, { ok: true, version: '0.1.0', traces: store.records.size, auth: !!token, readOnly });
      if (!authorized(req)) throw new HttpError(401, 'unauthorized', 'Missing or invalid bearer token');
      if (readOnly && req.method !== 'GET') throw new HttpError(403, 'read-only', 'This is a read-only public demo. Run Critical Instant locally to import your own traces.');

      if (p === '/api/traces' && req.method === 'GET') {
        const list = [...store.records.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(summary);
        return send(res, 200, { items: list });
      }
      if (p === '/api/traces' && req.method === 'POST') {
        const name = url.searchParams.get('name') || 'uploaded trace';
        const body = await readBody(req, MAX_UPLOAD);
        const rec = ingest(store, name, body);
        return send(res, 201, summary(rec));
      }
      if (p === '/api/compare' && req.method === 'GET') {
        const a = store.records.get(url.searchParams.get('base') ?? '');
        const b = store.records.get(url.searchParams.get('candidate') ?? '');
        if (!a || !b) throw new HttpError(400, 'bad-request', 'base and candidate must be existing trace ids');
        const tol = Number(url.searchParams.get('tolerance') ?? '0.2');
        const cmp = compareAnalyses(a.analysis, b.analysis, { tolerance: Number.isFinite(tol) && tol > 0 ? tol : 0.2 });
        if (url.searchParams.get('format') === 'md') return send(res, 200, renderComparisonMarkdown(cmp), 'text/markdown');
        return send(res, 200, { base: summary(a), candidate: summary(b), comparison: cmp });
      }
      if (p === '/api/investigations' && req.method === 'GET') {
        const items = listRuns(store.dir).map(({ steps: _steps, ...rest }) => rest);
        return send(res, 200, { items });
      }
      const inv = /^\/api\/investigations\/([^/]+)$/.exec(p);
      if (inv && req.method === 'GET') {
        const run = /^[\w-]+$/.test(inv[1]) ? listRuns(store.dir).find((r) => r.id === inv[1]) : undefined;
        if (!run) throw new HttpError(404, 'not-found', 'investigation not found');
        return send(res, 200, run);
      }
      const m = /^\/api\/traces\/([\w-]+)(?:\/(timeline|report\.md|latency|raw|spans|window|instant|investigate))?$/.exec(p);
      if (m) {
        const rec = store.records.get(m[1]);
        if (!rec) throw new HttpError(404, 'not-found', `trace ${m[1]} not found`);
        const sub = m[2];
        if (req.method === 'DELETE' && !sub) {
          if (rec.id.startsWith('sample-')) throw new HttpError(403, 'protected', 'Sample traces cannot be deleted');
          store.records.delete(rec.id);
          store.models.delete(rec.id);
          for (const ext of ['json', 'txt']) rmSync(join(store.dir, 'traces', `${rec.id}.${ext}`), { force: true });
          return send(res, 200, { deleted: rec.id });
        }
        if (sub === 'investigate' && req.method === 'POST') {
          // A paid call: require a header a plain cross-site form cannot send, so another page cannot start runs.
          if (req.headers['x-instant-client'] !== 'web') throw new HttpError(403, 'client-header', 'Send the x-instant-client: web header to start an investigation');
          if (!opts.investigate && !process.env.ANTHROPIC_API_KEY) throw new HttpError(503, 'no-credentials', 'Set ANTHROPIC_API_KEY for the API process to run live investigations');
          const b = url.searchParams.get('baseline');
          const brec = b ? store.records.get(b) : undefined;
          if (b && !brec) throw new HttpError(400, 'bad-request', `baseline ${b} not found`);
          if (investigating) throw new HttpError(409, 'busy', 'An investigation is already running; wait for it to finish');
          investigating = true;
          let run;
          try {
            run = await runInvestigation({
              ctx: { name: rec.id, model: getModel(store, rec.id), analysis: rec.analysis, baseline: brec ? { name: brec.id, model: getModel(store, brec.id), analysis: brec.analysis } : undefined },
            });
          } catch (e) {
            if (isCredentialError(e)) throw new HttpError(503, 'no-credentials', 'The API key was rejected; set a valid ANTHROPIC_API_KEY for the API process');
            throw e;
          } finally {
            investigating = false;
          }
          mkdirSync(join(store.dir, 'investigations'), { recursive: true });
          writeFileSync(join(store.dir, 'investigations', `${run.id}.json`), JSON.stringify(run));
          return send(res, 200, run);
        }
        if (req.method !== 'GET' || sub === 'investigate') throw new HttpError(405, 'method', 'Method not allowed');
        if (!sub) return send(res, 200, { ...summary(rec), analysis: rec.analysis });
        if (sub === 'report.md') return send(res, 200, renderMarkdownReport(rec.analysis, `Critical Instant report — ${rec.name}`), 'text/markdown');
        if (sub === 'raw') return send(res, 200, readFileSync(join(store.dir, 'traces', `${rec.id}.txt`), 'utf8').slice(0, 2_000_000), 'text/plain');
        const model = getModel(store, rec.id);
        if (sub === 'timeline') {
          const from = Number(url.searchParams.get('from') ?? model.start);
          const to = Number(url.searchParams.get('to') ?? model.end);
          if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new HttpError(400, 'bad-range', 'from/to must be numbers with to > from (ns)');
          const minNs = Math.max(0, (to - from) / 4000);
          return send(res, 200, timelineWindow(model, from, to, minNs));
        }
        if (sub === 'window') {
          try {
            return send(res, 200, windowStats(model, Number(url.searchParams.get('from')), Number(url.searchParams.get('to'))));
          } catch (e) {
            if (e instanceof QueryError) throw new HttpError(400, 'bad-range', e.message);
            throw e;
          }
        }
        if (sub === 'instant') {
          // The critical instant: one instance of a budgeted span, chosen by a printed rule, with what the Orrery draws.
          const bid = url.searchParams.get('base');
          const brec = bid ? store.records.get(bid) : undefined;
          if (bid && !brec) throw new HttpError(404, 'not-found', `trace ${bid} not found`);
          try {
            const opts = { span: url.searchParams.get('span') ?? undefined, pick: parsePick(url.searchParams.get('pick')), baseline: brec ? getModel(store, brec.id) : undefined };
            return send(res, 200, criticalInstant(model, opts));
          } catch (e) {
            if (e instanceof QueryError) throw new HttpError(400, 'bad-span', e.message);
            throw e;
          }
        }
        if (sub === 'spans') {
          // Every probe span instance, compact: [start, duration] per span name+thread.
          const groups: Record<string, { name: string; thread: string; budgetNs: number | null; items: [number, number][] }> = {};
          for (const s of model.spans) {
            const k = `${s.name}|${s.key}`;
            (groups[k] ??= { name: s.name, thread: s.key, budgetNs: model.budgets.get(s.name) ?? null, items: [] }).items.push([s.start, s.duration]);
          }
          return send(res, 200, { start: model.start, end: model.end, groups: Object.values(groups), gaps: model.gaps.map((g) => [g.start, g.end]) });
        }
        if (sub === 'latency') {
          const key = url.searchParams.get('thread');
          const th = key ? model.threads.get(key) : null;
          if (!th) throw new HttpError(400, 'bad-request', 'thread=<pid:tid> required');
          const vals: number[] = [];
          for (let i = 0; i < th.intervals.length - 1; i++) if (th.intervals[i].state === 'READY' && th.intervals[i + 1].state === 'RUNNING') vals.push(th.intervals[i].end - th.intervals[i].start);
          const spans = model.spans.filter((s) => s.key === key).map((s) => s.duration);
          return send(res, 200, { thread: key, readyLatency: histogram(vals, 40), spans: histogram(spans, 40) });
        }
      }
      throw new HttpError(404, 'not-found', `No route for ${req.method} ${p}`);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: { code: e.code, message: e.message } });
      console.error(e);
      return send(res, 500, { error: { code: 'internal', message: 'Internal error' } });
    }
  };
  return { handler, store };
}

export async function startServer(opts: { port?: number; host?: string; dataDir?: string } = {}) {
  const { handler } = createApp({ dataDir: opts.dataDir ?? process.env.INSTANT_DATA_DIR });
  const port = opts.port ?? Number(process.env.PORT ?? 8787);
  const host = opts.host ?? process.env.INSTANT_HOST ?? '127.0.0.1';
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(port, host, r));
  console.log(`Critical Instant API listening on http://${host}:${port}`);
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void startServer();
}
