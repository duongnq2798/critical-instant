import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noInstantWords } from '../src/components/instantEmpty.ts';

const row = (pid: number, readyNs: number, idle = false) => ({ pid, idle, readyNs });

test('nothing waited: the plain empty state', () => {
  assert.equal(noInstantWords([row(1, 0), row(7, 0), row(1, 5_000, true)]).title, 'No thread waited for a CPU in this trace');
});

test('only procnto waited: says so instead of "no thread waited"', () => {
  const w = noInstantWords([row(1, 12_000), row(1, 3_000), row(7, 0)]);
  assert.equal(w.title, "Only the kernel's own threads waited for a CPU");
  assert.match(w.body, /^2 procnto threads waited 15\.0 µs in all\./);
});

test('application threads waited, but only across unobserved stretches (why the engine found no instant)', () => {
  const w = noInstantWords([row(7, 40_000), row(1, 9_000)]);
  assert.equal(w.title, 'Every wait for a CPU touched a stretch the trace did not record');
  assert.match(w.body, /^1 application thread waited 40\.0 µs in all/);
});
