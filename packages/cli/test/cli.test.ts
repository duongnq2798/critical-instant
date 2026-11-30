import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const cli = (args: string[], env: Record<string, string | undefined>) =>
  spawnSync(process.execPath, [resolve(ROOT, 'packages/cli/src/main.ts'), ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env } });

test('investigate without credentials explains how to fix it, exits 2, writes nothing', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'instant-')), 'run.json');
  const r = cli(['investigate', 'examples/traces/synthetic-regression.txt', '-o', out], { ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '' });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /Set ANTHROPIC_API_KEY/);
  assert.equal(existsSync(out), false);
});

test('gzipped traces load like plain text', () => {
  const r = cli(['analyze', 'examples/traces/qnx80-vbox-regression.txt.gz', '--json'], {});
  assert.equal(JSON.parse(r.stdout).meta.provenance, 'live');
});

test('live: prints /dev/instant budgets; --fail-on-miss exits 1 on misses; stdin works', () => {
  const ok = cli(['live', 'examples/live/qnx80-vbox-regression.txt'], {});
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /control_cycle/);
  assert.match(ok.stdout, /291 of 3001 over 400 µs \(9\.70 %\)/);
  assert.match(ok.stdout, /1 rejected line/);
  const gate = cli(['live', 'examples/live/qnx80-vbox-regression.txt', '--fail-on-miss'], {});
  assert.equal(gate.status, 1);
  const json = spawnSync(process.execPath, [resolve(ROOT, 'packages/cli/src/main.ts'), 'live', '-', '--json'], {
    cwd: ROOT, encoding: 'utf8', input: '# Critical Instant live budgets: /dev/instant (instant-rm pid 7, up 1.0 s, p99 over the last 1024 samples)\n# rejected_lines 0\n',
  });
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout).spans, []);
  const bad = cli(['live', 'README.md'], {});
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /not \/dev\/instant output/);
});
