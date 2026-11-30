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
