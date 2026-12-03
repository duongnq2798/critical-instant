import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.ts';
import type { AppOptions } from '../src/server.ts';

async function withServer(opts: { token?: string }, fn: (base: string) => Promise<void>) {
  const { handler } = createApp({ dataDir: mkdtempSync(join(tmpdir(), 'obs-')), token: opts.token });
  const srv = createServer((q, r) => void handler(q, r));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  try { await fn(`http://127.0.0.1:${port}`); } finally { srv.close(); }
}

test('lists seeded synthetic samples and real QNX captures, serves analysis, timeline, compare', async () => {
  await withServer({}, async (base) => {
    const list = await (await fetch(`${base}/api/traces`)).json();
    const prov = Object.fromEntries(list.items.map((t: { id: string; provenance: string }) => [t.id, t.provenance]));
    assert.deepEqual(prov, { 'sample-baseline': 'synthetic', 'sample-regression': 'synthetic', 'qnx-baseline': 'live', 'qnx-regression': 'live', 'qnx-baseline-rerun': 'live', 'qnx-fix': 'live' });
    const real = await (await fetch(`${base}/api/traces/qnx-regression/spans`)).json();
    assert.ok(real.gaps.length > 0, 'real VM capture reports its silent gaps');
    const a = await (await fetch(`${base}/api/traces/sample-regression`)).json();
    assert.ok(a.analysis.findings.length > 0);
    const tl = await (await fetch(`${base}/api/traces/sample-regression/timeline?from=0&to=5000000`)).json();
    assert.ok(tl.lanes.length > 0);
    const cmp = await (await fetch(`${base}/api/compare?base=sample-baseline&candidate=sample-regression`)).json();
    assert.equal(cmp.comparison.verdict, 'fail');
  });
});

test('upload validation: empty, binary, and valid traces', async () => {
  await withServer({}, async (base) => {
    const bad = await fetch(`${base}/api/traces?name=x`, { method: 'POST', body: 'hello' });
    assert.equal(bad.status, 422);
    const bin = await fetch(`${base}/api/traces`, { method: 'POST', body: new Uint8Array([0, 1, 2, 0]) });
    assert.equal(bin.status, 415);
    const ok = await fetch(`${base}/api/traces?name=doc`, { method: 'POST', body: 't:0x10 CPU:00 THREAD :THRUNNING pid:1 tid:1\nt:0x20 CPU:00 THREAD :THREADY pid:1 tid:1\n' });
    assert.equal(ok.status, 201);
    const rec = await ok.json();
    assert.equal(rec.provenance, 'imported');
    const del = await fetch(`${base}/api/traces/${rec.id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    const prot = await fetch(`${base}/api/traces/sample-baseline`, { method: 'DELETE' });
    assert.equal(prot.status, 403);
    const missing = await fetch(`${base}/api/traces/nope`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error.code, 'not-found');
  });
});

test('bearer token is enforced when configured', async () => {
  await withServer({ token: 's3cret' }, async (base) => {
    assert.equal((await fetch(`${base}/api/traces`)).status, 401);
    assert.equal((await fetch(`${base}/api/traces`, { headers: { authorization: 'Bearer wrong!' } })).status, 401);
    assert.equal((await fetch(`${base}/api/traces`, { headers: { authorization: 'Bearer s3cret' } })).status, 200);
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
  });
});

test('read-only demo mode blocks writes and rate limit returns 429', async () => {
  const { handler } = createApp({ dataDir: mkdtempSync(join(tmpdir(), 'obs-')), readOnly: true, rateLimit: 5 });
  const srv = createServer((q, r) => void handler(q, r));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  try {
    const h = await (await fetch(`${base}/api/health`)).json();
    assert.equal(h.readOnly, true);
    const up = await fetch(`${base}/api/traces`, { method: 'POST', body: 't:0x10 CPU:00 THREAD :THRUNNING pid:1 tid:1\n' });
    assert.equal(up.status, 403);
    assert.equal((await up.json()).error.code, 'read-only');
    const r = await fetch(`${base}/api/traces`);
    assert.ok(r.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"));
    let last = 0;
    for (let i = 0; i < 4; i++) last = (await fetch(`${base}/api/traces`)).status;
    assert.equal(last, 429);
  } finally {
    srv.close();
  }
});

async function withApp(opts: Omit<AppOptions, 'dataDir'>, fn: (base: string, dataDir: string) => Promise<void>) {
  const dataDir = mkdtempSync(join(tmpdir(), 'obs-'));
  const { handler } = createApp({ dataDir, ...opts });
  const srv = createServer((q, r) => void handler(q, r));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  try { await fn(`http://127.0.0.1:${port}`, dataDir); } finally { srv.close(); }
}

test('window endpoint returns per-thread state time; bad windows are 400', async () => {
  await withApp({}, async (base) => {
    const r = await fetch(`${base}/api/traces/sample-regression/window?from=0&to=20000000`);
    assert.equal(r.status, 200);
    assert.ok((await r.json()).threads.length > 0);
    assert.equal((await fetch(`${base}/api/traces/sample-regression/window?from=5&to=1`)).status, 400);
  });
});

test('recorded investigations are listed and served; ids are validated', async () => {
  await withApp({}, async (base, dataDir) => {
    mkdirSync(join(dataDir, 'investigations'), { recursive: true });
    const run = { version: 1, id: 'run-test-1', trace: { name: 'sample-regression', provenance: 'synthetic' }, baseline: null, model: 'm', startedAt: '2026-12-01T00:00:00Z', finishedAt: '', recorded: false, steps: [{ i: 1 }], report: null, stopReason: 'x', usage: { costUsd: 0 } };
    writeFileSync(join(dataDir, 'investigations', 'run-test-1.json'), JSON.stringify(run));
    const list = await (await fetch(`${base}/api/investigations`)).json();
    const item = list.items.find((x: { id: string }) => x.id === 'run-test-1');
    assert.ok(item, 'run listed');
    assert.equal(item.steps, undefined, 'list items carry no steps');
    const one = await (await fetch(`${base}/api/investigations/run-test-1`)).json();
    assert.equal(one.steps.length, 1);
    assert.equal((await fetch(`${base}/api/investigations/nope`)).status, 404);
    assert.equal((await fetch(`${base}/api/investigations/..%2F..%2Fpackage`)).status, 404);
  });
});

test('live investigation: refused in read-only mode, 503 without credentials', async () => {
  await withApp({ readOnly: true }, async (base) => {
    assert.equal((await fetch(`${base}/api/traces/sample-regression/investigate`, { method: 'POST', headers: CLIENT })).status, 403);
  });
  const saved = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    await withApp({}, async (base) => {
      const r = await fetch(`${base}/api/traces/sample-regression/investigate`, { method: 'POST', headers: CLIENT });
      assert.equal(r.status, 503);
      assert.equal((await r.json()).error.code, 'no-credentials');
    });
  } finally {
    if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
  }
});

const CLIENT = { 'x-instant-client': 'web' };

test('I4: live investigation needs the client header and runs one at a time', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let calls = 0;
  const fake = (async (o: { ctx: { name: string } }) => {
    calls++;
    await gate;
    return { id: 'run-fake-1', trace: { name: o.ctx.name } };
  }) as unknown as AppOptions['investigate'];
  await withApp({ investigate: fake }, async (base, dataDir) => {
    const url = `${base}/api/traces/sample-regression/investigate`;
    const plain = await fetch(url, { method: 'POST' });
    assert.equal(plain.status, 403, 'a cross-site form post cannot set the header');
    assert.equal((await plain.json()).error.code, 'client-header');
    const first = fetch(url, { method: 'POST', headers: CLIENT });
    await new Promise((r) => setTimeout(r, 50));
    const second = await fetch(url, { method: 'POST', headers: CLIENT });
    assert.equal(second.status, 409);
    release();
    const r = await first;
    assert.equal(r.status, 200);
    assert.equal((await r.json()).id, 'run-fake-1');
    assert.equal(calls, 1);
    assert.ok(readFileSync(join(dataDir, 'investigations', 'run-fake-1.json'), 'utf8').includes('run-fake-1'));
    const again = await fetch(url, { method: 'POST', headers: CLIENT });
    assert.equal(again.status, 200, 'the lock is released after a run');
  });
});

test('instant endpoint: scene for the real capture, pick=longest, bad span is 400, bad base is 404', async () => {
  await withApp({}, async (base) => {
    const r = await fetch(`${base}/api/traces/qnx-regression/instant?base=qnx-baseline`);
    assert.equal(r.status, 200);
    const sc = await r.json();
    assert.equal(sc.span.victim, '794651:3');
    assert.equal(sc.pick.rule, 'contention');
    assert.ok(sc.threads.some((t: { key: string; inBaseline: boolean | null }) => t.key === '794651:4' && t.inBaseline === false));
    const longest = await (await fetch(`${base}/api/traces/qnx-regression/instant?pick=longest`)).json();
    assert.equal(longest.pick.rule, 'longest');
    const bad = await fetch(`${base}/api/traces/qnx-regression/instant?span=nope`);
    assert.equal(bad.status, 400);
    assert.match(JSON.stringify(await bad.json()), /control_cycle/);
    assert.equal((await fetch(`${base}/api/traces/qnx-regression/instant?base=nope`)).status, 404);
  });
});
