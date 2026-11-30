import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function session() {
  const p = spawn(process.execPath, [resolve(ROOT, 'packages/mcp/src/server.ts')], { cwd: ROOT, env: { ...process.env, INSTANT_MCP_ROOTS: resolve(ROOT, 'examples') } });
  let buf = '';
  const waiters = new Map<number, (v: any) => void>();
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const m = JSON.parse(line);
      waiters.get(m.id)?.(m);
    }
  });
  let n = 0;
  const rpc = (method: string, params?: unknown) => new Promise<any>((r) => { const id = ++n; waiters.set(id, r); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return { rpc, close: () => p.kill() };
}

test('MCP handshake, tools, and sandboxed file access', async () => {
  const s = session();
  try {
    const init = await s.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    assert.equal(init.result.serverInfo.name, 'critical-instant');
    const tools = await s.rpc('tools/list');
    assert.ok(tools.result.tools.some((t: any) => t.name === 'who_ran'));
    const a = await s.rpc('tools/call', { name: 'analyze_trace', arguments: { path: 'examples/traces/synthetic-regression.txt' } });
    const body = JSON.parse(a.result.content[0].text);
    assert.equal(body.provenance, 'synthetic');
    assert.equal(body.findings[0].rule, 'timing-budget');
    const f = await s.rpc('tools/call', { name: 'get_finding', arguments: { path: 'examples/traces/synthetic-regression.txt', id: 'F001' } });
    assert.ok(JSON.parse(f.result.content[0].text).evidence.length > 0);
    const denied = await s.rpc('tools/call', { name: 'analyze_trace', arguments: { path: 'package.json' } });
    assert.equal(denied.result.isError, true);
    assert.match(denied.result.content[0].text, /outside the allowed roots/);
  } finally {
    s.close();
  }
});

test('window_stats and verify_claims over MCP', async () => {
  const s = session();
  const path = 'examples/traces/synthetic-regression.txt';
  try {
    const w = await s.rpc('tools/call', { name: 'window_stats', arguments: { path, from_ns: 0, to_ns: 50_000_000 } });
    assert.ok(JSON.parse(w.result.content[0].text).threads.length > 0);
    const v = await s.rpc('tools/call', { name: 'verify_claims', arguments: { path, claims: [{ type: 'unobserved', from: 0, to: 1_000_000, ns: 0 }, { type: 'span_count', span: 'nope', field: 'count', value: 1 }] } });
    const vs = JSON.parse(v.result.content[0].text);
    assert.equal(vs[0].status, 'verified');
    assert.equal(vs[1].status, 'unverifiable');
    const bad = await s.rpc('tools/call', { name: 'window_stats', arguments: { path, from_ns: 10, to_ns: 5 } });
    assert.equal(bad.result.isError, true);
  } finally {
    s.close();
  }
});
