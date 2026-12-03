import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { arcPath, crankStep, describe, layout, ledgerAt, onCpu, peakTime, pol, shortName, slowdown, stateAt, timeAngle } from '../src/components/orreryGeom.ts';
import type { InstantScene } from '../../../packages/trace-engine/src/instant.ts';

const scene: InstantScene = JSON.parse(readFileSync(new URL('../public/scenes/qnx-regression.json', import.meta.url), 'utf8'));
const dist = (p: { r: number; a: number }, q: { r: number; a: number }) => {
  const [x1, y1] = pol(p.r, p.a);
  const [x2, y2] = pol(q.r, q.a);
  return Math.hypot(x1 - x2, y1 - y2);
};

test('radius falls with priority: kernel inside, idle outside', () => {
  const { bodies } = layout(scene);
  const r = (k: string) => bodies.find((b) => b.key === k)!.r;
  assert.ok(r('1:5') < r('794651:4'), 'kernel inside prio 55');
  assert.ok(r('794651:4') < r('794651:2'), 'prio 55 inside prio 50');
  assert.ok(r('794651:2') < r('1:1'), 'idle outermost');
  assert.equal(r('794651:4'), r('794651:5'));
});

test('angles are stable and no two bodies are closer than 30 px', () => {
  const a = layout(scene).bodies;
  const b = layout(JSON.parse(JSON.stringify(scene))).bodies;
  assert.deepEqual(a.map((x) => x.a), b.map((x) => x.a));
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) assert.ok(dist(a[i], a[j]) >= 30, `${a[i].key} vs ${a[j].key}: ${dist(a[i], a[j]).toFixed(1)}`);
});

test('layout spreads crowded bands (12 threads at one priority, 4 CPUs)', () => {
  const t = scene.threads.find((x) => x.key === '794651:2')!;
  const crowd = Array.from({ length: 12 }, (_, i) => ({ ...t, key: `9:${i}`, label: `demo/w${i} [9:${i}]` }));
  const s: InstantScene = { ...scene, trace: { ...scene.trace, cpus: 4 }, threads: [...scene.threads, ...crowd] };
  const bodies = layout(s).bodies;
  for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) assert.ok(dist(bodies[i], bodies[j]) >= 30, `${bodies[i].key} vs ${bodies[j].key}`);
});

test('state, CPU occupancy and the ledger agree with the engine', () => {
  const victim = scene.threads.find((t) => t.key === scene.span.victim)!;
  const all = ledgerAt(scene, Infinity);
  for (const r of scene.ledger) assert.ok(Math.abs((all.get(r.key) ?? 0) - r.ns) <= 2, `${r.key}: ${all.get(r.key)} vs ${r.ns}`);
  assert.equal(ledgerAt(scene, scene.windowNs[0]).size, 0);
  const p = peakTime(scene);
  assert.ok(p >= 0 && p <= scene.instance.durationNs);
  assert.equal(stateAt(victim, p)?.[2], 'READY');
  for (let c = 0; c < scene.trace.cpus; c++) {
    const t = onCpu(scene, c, p);
    assert.ok(t && !t.idle && (t.prio ?? -1) >= (scene.span.prio ?? 0), `CPU ${c} at the peak runs ${t?.key}`);
  }
});

test('time maps onto the limb, slowdown is stated, the description names both CPUs', () => {
  assert.equal(timeAngle(scene, scene.windowNs[0]), 0);
  assert.equal(timeAngle(scene, scene.windowNs[1]), 360);
  assert.ok(slowdown(scene, 4000) > 500);
  const d = describe(scene, peakTime(scene));
  assert.match(d, /CPU 0: /);
  assert.match(d, /CPU 1: /);
  assert.match(d, /waiting for a CPU/);
  assert.equal(arcPath(100, 10, 10), '');
  assert.equal(shortName('procnto-smp-instr/clock_cpu_0 [1:5]'), 'clock cpu 0');
  assert.equal(shortName('instant-demo/load1 [794651:4]'), 'load1');
});

test('the legend slow-down for the hero scene is the window length over 4 s', () => {
  const ms = (scene.windowNs[1] - scene.windowNs[0]) / 1e6;
  assert.equal(slowdown(scene, 4000), 4000 / ms);
});

test('crank keys: 10 µs arrows, 100 µs pages, Home/End to release and completion', () => {
  assert.equal(crankStep(scene, 1_000_000, 'ArrowRight'), 1_010_000);
  assert.equal(crankStep(scene, 1_000_000, 'ArrowLeft'), 990_000);
  assert.equal(crankStep(scene, 1_000_000, 'PageUp'), 1_100_000);
  assert.equal(crankStep(scene, 1_000_000, 'PageDown'), 900_000);
  assert.equal(crankStep(scene, 1_000_000, 'Home'), 0);
  assert.equal(crankStep(scene, 1_000_000, 'End'), scene.instance.durationNs);
  assert.equal(crankStep(scene, scene.windowNs[1], 'ArrowRight'), scene.windowNs[1]);
  assert.equal(crankStep(scene, 0, 'a'), null);
});
