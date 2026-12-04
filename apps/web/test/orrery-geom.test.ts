import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MIN_RING_GAP, RAD, skyPoint, SKY_MIN_US, skyBudgetRadius, skyMaxUs, skyWords, armTagText, threadName, fixedLabelBoxes, labelBoxes, prioGroups, arcPath, crankStep, describe, endWord, instantHref, layout, ledgerAt, ledgerRest, ledgerRows, limbTicks, readyUpTo, onCpu, peakTime, pol, shortName, slowdown, stateAt, timeAngle, victimCaption } from '../src/components/orreryGeom.ts';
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
  assert.equal(shortName('procnto-smp-instr/clock_cpu_0 [1:5]'), 'clock_cpu_0'); // trace names are shown as recorded, same as the engine's text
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

test('the victim sits at 9 o\'clock, outer bodies never share a sector, and repeated names get their thread id', () => {
  const { bodies } = layout(scene);
  assert.equal(bodies.find((b) => b.victim)!.a, 270);
  const outer = bodies.filter((b) => !b.kernel || b.idle).map((b) => b.a).sort((p, q) => p - q);
  for (let i = 0; i < outer.length; i++) {
    const gap = ((outer[(i + 1) % outer.length] - outer[i]) + 360) % 360 || 360;
    assert.ok(gap >= 360 / outer.length - 1e-9, `gap ${gap}`);
  }
  const names = bodies.map((b) => b.name);
  assert.equal(new Set(names).size, names.length, names.join(', '));
  assert.ok(names.includes('tracelogger 1') && names.includes('tracelogger 3'), names.join(', '));
});

test('ring labels sit in an empty sector near 6 o\'clock', () => {
  const { bodies, labelAngle } = layout(scene);
  assert.ok(Math.abs(labelAngle - 180) <= 360 / bodies.length, `${labelAngle}`);
  for (const b of bodies.filter((q) => !q.kernel || q.idle)) assert.ok(Math.abs(((b.a - labelAngle + 540) % 360) - 180) >= 15, `${b.key} at ${b.a}`);
});

test('kernel bodies sit between the outer sectors and away from the ring labels, so arms and labels do not cross them', () => {
  const { bodies, labelAngle } = layout(scene);
  const off = (p: number, q: number) => Math.abs(((p - q + 540) % 360) - 180);
  const outer = bodies.filter((b) => !b.kernel || b.idle);
  for (const k of bodies.filter((b) => b.kernel && !b.idle)) {
    for (const o of outer) assert.ok(off(k.a, o.a) >= 15, `${k.key} at ${k.a} vs ${o.key} at ${o.a}`);
    assert.ok(off(k.a, labelAngle) >= 15, `${k.key} at ${k.a} vs labels at ${labelAngle}`);
  }
});

test('instantHref carries the span when the link knows it', () => {
  assert.equal(instantHref('qnx regression', 1234.6, 'load_burst'), '#/t/qnx%20regression/instant?pick=at:1235&span=load_burst');
  assert.equal(instantHref('t1', 10), '#/t/t1/instant?pick=at:10');
});

test('the victim caption and the end mark only claim what the scene shows', () => {
  assert.equal(victimCaption(scene), 'MISSED ITS DEADLINE');
  assert.equal(endWord(scene), 'done');
  const met = { ...scene, instance: { ...scene.instance, durationNs: 300_000 } };
  assert.equal(victimCaption(met), 'MET ITS DEADLINE');
  const wait = { ...scene, span: { ...scene.span, name: null, budgetNs: null }, pick: { ...scene.pick, rule: 'ready-latency' as const } };
  assert.equal(victimCaption(wait), 'WAITED FOR A CPU');
  assert.equal(endWord(wait), 'waited');
  const noBudget = { ...scene, span: { ...scene.span, budgetNs: null }, readyNs: 0, pick: { ...scene.pick, rule: 'at' as const } };
  assert.equal(victimCaption(noBudget), null);
  assert.equal(endWord(noBudget), 'ran');
});

test('limb ticks scale with the window: about 60 ticks and at most 12 labels', () => {
  assert.deepEqual(limbTicks(scene), { step: 100_000, major: 500_000 });
  for (const ns of [1_000_000, 100_000_000, 1_000_000_000]) {
    const w = { ...scene, windowNs: [-ns * 0.08, ns * 1.08] as [number, number] };
    const { step, major } = limbTicks(w);
    const span = w.windowNs[1] - w.windowNs[0];
    assert.ok(span / step <= 61, `${ns}: ${span / step} ticks`);
    assert.ok(span / major <= 12.2, `${ns}: ${span / major} labels`);
    assert.ok(span / step >= 20, `${ns}: too few ticks`);
  }
});

test('a CPU tag never sits on a thread name or caption, whichever body its arm points at', async () => {
  const { armTagSpot, labelBoxes, tagBox } = await import('../src/components/orreryGeom.ts');
  const lay = layout(scene);
  const boxes = labelBoxes(lay.bodies, victimCaption(scene));
  const hit = (a: number[], b: number[]) => Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 0 && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 0;
  for (const b of lay.bodies) {
    if (b.kernel && !b.idle) continue;
    for (const cpu of [0, 1]) {
      const text = `CPU ${cpu}`;
      const [x, y] = armTagSpot(b, b.a, text, boxes.map((q) => q.box));
      for (const q of boxes) assert.ok(!hit(tagBox(x, y, text), q.box), `${text} on ${b.name} hits "${q.text}"`);
    }
  }
});

test('a CPU tag stays off the hub caption, for kernel targets and empty arms at every angle an arm can take', async () => {
  const { armTagSpot, hubCaptionBox, labelBoxes, tagBox } = await import('../src/components/orreryGeom.ts');
  const lay = layout(scene);
  const avoid = [...labelBoxes(lay.bodies, victimCaption(scene)).map((q) => q.box), hubCaptionBox()];
  const hit = (a: number[], b: number[]) => Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 0 && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 0;
  for (const b of lay.bodies) {
    const [x, y] = armTagSpot(b, b.a, 'CPU 0', avoid);
    assert.ok(!hit(tagBox(x, y, 'CPU 0'), hubCaptionBox()), `CPU 0 on ${b.name} hits the hub caption`);
  }
  // An empty arm points at c × 360 / CPUs (layout only), for 1 to 8 CPUs.
  for (let n = 1; n <= 8; n++) for (let c = 0; c < n; c++) {
    const a = (c * 360) / n;
    const [x, y] = armTagSpot(undefined, a, armTagText(c, true), avoid);
    for (const q of avoid) assert.ok(!hit(tagBox(x, y, armTagText(c, true)), q), `empty arm ${c} of ${n} at ${a}° hits a label`);
  }
});

test('no thread dot, with its READY halo or an arm lens, touches the hub caption or a ring label', async () => {
  const { fixedLabelBoxes } = await import('../src/components/orreryGeom.ts');
  const lay = layout(scene);
  const boxes = fixedLabelBoxes(lay);
  assert.ok(boxes.some((q) => /procnto/.test(q.text)) && boxes.some((q) => /KERNEL/.test(q.text)), 'hub caption and kernel ring label are both measured');
  for (const b of lay.bodies) {
    const [x, y] = pol(b.r, b.a);
    const rad = b.victim ? 17 : 15; // the READY halo (12) or, when an arm points here, its lens (15)
    for (const q of boxes) {
      const dx = Math.max(q.box[0] - x, 0, x - q.box[2]);
      const dy = Math.max(q.box[1] - y, 0, y - q.box[3]);
      assert.ok(Math.hypot(dx, dy) >= rad, `${b.name} (${b.a.toFixed(0)}°) touches "${q.text}"`);
    }
  }
});

test("a CPU tag stays off every thread's dot and keeps 3 units clear of the lens ring (r 15) of the thread its arm points at", async () => {
  const { armTagSpot, tagObstacles, tagBox } = await import('../src/components/orreryGeom.ts');
  const lay = layout(scene);
  const avoid = tagObstacles(lay, victimCaption(scene));
  const touches = (t: number[], x: number, y: number, rad: number) => Math.hypot(Math.max(t[0] - x, 0, x - t[2]), Math.max(t[1] - y, 0, y - t[3])) < rad;
  const check = (target: (typeof lay.bodies)[number] | undefined, a: number, text: string) => {
    const [x, y] = armTagSpot(target, a, text, avoid);
    const t = tagBox(x, y, text);
    for (const b of lay.bodies) {
      const [bx, by] = pol(b.r, b.a);
      assert.ok(!touches(t, bx, by, b === target ? 18 : b.victim ? 13 : 8), `${text} → ${target?.name ?? 'none'} touches ${b === target ? 'the lens of ' : ''}${b.name}`);
    }
  };
  for (const b of lay.bodies) for (const cpu of [0, 1]) check(b, b.a, `CPU ${cpu}`);
  for (let n = 1; n <= 8; n++) for (let c = 0; c < n; c++) check(undefined, (c * 360) / n, armTagText(c, true));
});

test('the ledger accounts for every CPU while the victim waited: rows plus "no thread recorded"', () => {
  assert.equal(readyUpTo(scene, Infinity), scene.readyNs);
  assert.equal(readyUpTo(scene, scene.windowNs[0]), 0);
  const all = ledgerAt(scene, Infinity);
  const rest = ledgerRest(scene, all, Infinity);
  let named = 0;
  for (const v of all.values()) named += v;
  assert.ok(Math.abs(named + rest - scene.trace.cpus * scene.readyNs) <= 2 * scene.ledger.length + 2);
  // the real regression capture: about 185 µs of the 4.2 ms of CPU time has no thread on it
  assert.ok(rest > 150_000 && rest < 220_000, String(rest));
});

test('a contender the pick text counts keeps its ledger row even under 1 µs', () => {
  const sensor = scene.threads.find((t) => t.label.includes('/sensor'))!;
  const tiny = { ...scene, ledger: scene.ledger.map((r) => (r.key === sensor.key ? { ...r, ns: 400 } : r)) };
  assert.ok(ledgerRows(tiny).some((r) => r.key === sensor.key));
  const kernelTiny = { ...scene, ledger: [...scene.ledger, { key: scene.threads.find((t) => t.kernel && !t.idle)!.key, ns: 400 }] };
  assert.equal(ledgerRows(kernelTiny).length, ledgerRows(scene).length);
});

test('priority groups: none until the rings would crowd, the victim alone, never mixing above and below it', () => {
  assert.deepEqual(prioGroups([55, 50, 10], 50, 5), [[55], [50], [10]]);
  const ps = [254, 90, 80, 70, 60, 55, 50, 45, 40, 30, 20, 10, 5];
  const g = prioGroups(ps, 50, 5);
  assert.equal(g.length, 5);
  assert.deepEqual(g.flat(), ps, 'contiguous and complete, highest first');
  assert.ok(g.some((x) => x.length === 1 && x[0] === 50), 'victim alone');
  for (const x of g) assert.ok(x.every((p) => p > 50) || x.every((p) => p < 50) || (x.length === 1 && x[0] === 50), JSON.stringify(x));
  assert.equal(prioGroups([9, 8, 7, 6, 5, 4], null, 5).length, 5);
});

/** The hero scene plus `extra` application threads over `prios` priorities, every fifth one new in this build. */
function crowd(extra: number, prios: number): InstantScene {
  const t = scene.threads.find((x) => x.key === '794651:2')!;
  const names = ['worker', 'can_rx', 'can_tx', 'logger', 'planner', 'lidar_fusion', 'io-pkt', 'slogger2', 'pipe', 'devc-ser8250', 'random', 'camera_capture', 'gpsd'];
  const more = Array.from({ length: extra }, (_, i) => ({ ...t, key: `9:${i + 1}`, label: `app/${names[i % names.length]}${i >= names.length ? `_${i}` : ''} [9:${i + 1}]`, prio: 10 + ((i * 7) % prios) * 3, inBaseline: i % 5 !== 0 }));
  return { ...scene, threads: [...scene.threads, ...more] };
}
const hits = (a: number[], b: number[]) => Math.min(a[2], b[2]) > Math.max(a[0], b[0]) && Math.min(a[3], b[3]) > Math.max(a[1], b[1]);

test('a crowded dial (+20 to +40 threads, 13 to 20 priorities) keeps rings apart and no name on another', () => {
  for (const [extra, prios] of [[20, 13], [30, 13], [40, 20]]) {
    const s = crowd(extra, prios);
    const lay = layout(s);
    const rs = lay.bands.map((b) => b.r).sort((p, q) => p - q);
    for (let i = 1; i < rs.length; i++) assert.ok(rs[i] - rs[i - 1] >= MIN_RING_GAP, `+${extra}: rings ${rs[i - 1]} and ${rs[i]}`);
    // every body's name and caption, against every other body's and against the ring labels and hub caption
    const per = lay.bodies.map((b) => labelBoxes([b], victimCaption(s)).map((q) => q.box));
    const fixed = fixedLabelBoxes(lay).map((q) => q.box);
    for (let i = 0; i < per.length; i++) {
      for (const m of per[i]) for (const f of fixed) assert.ok(!hits(m, f), `+${extra}: ${lay.bodies[i].name} on a ring label`);
      for (let j = i + 1; j < per.length; j++) for (const m of per[i]) for (const n of per[j]) assert.ok(!hits(m, n), `+${extra}: ${lay.bodies[i].name} on ${lay.bodies[j].name}`);
    }
    // no name or caption on another body's dot, and none past the limb
    for (let i = 0; i < per.length; i++) for (const m of per[i]) {
      for (let j = 0; j < lay.bodies.length; j++) {
        if (j === i) continue;
        const [x, y] = pol(lay.bodies[j].r, lay.bodies[j].a);
        assert.ok(!hits(m, [x - 7, y - 7, x + 7, y + 7]), `+${extra}: ${lay.bodies[i].name} on the dot of ${lay.bodies[j].name}`);
      }
      for (const [x, y] of [[m[0], m[1]], [m[2], m[1]], [m[0], m[3]], [m[2], m[3]]]) assert.ok(Math.hypot(x - 410, y - 410) <= 310, `+${extra}: ${lay.bodies[i].name} past the limb`);
    }
    const v = lay.bodies.find((b) => b.victim)!;
    assert.equal(v.a, 270);
    assert.ok(v.named);
    assert.equal(new Set(lay.bodies.map((b) => b.a.toFixed(3) + ':' + b.r)).size, lay.bodies.length, 'no two bodies on one spot');
    // threads hidden from view keep their tooltip; the bodies that lost a name are counted, not dropped
    assert.equal(lay.bodies.length, s.threads.length);
    // the threads that ran while the victim waited are the scene; they keep their names
    for (const n of ['sensor', 'load1', 'load2']) assert.ok(lay.bodies.find((b) => b.name === n)!.named, `+${extra}: ${n} unnamed`);
    assert.ok(lay.bodies.some((b) => !b.named && !b.kernel), `+${extra}: crowding hid nothing`);
  }
});

test('the real capture is not crowded: every non-kernel thread keeps its name and the full NEW IN THIS BUILD caption', () => {
  const lay = layout(scene);
  for (const b of lay.bodies) assert.equal(b.named, !(b.kernel && !b.idle), b.key);
  assert.deepEqual(lay.bodies.filter((b) => b.newTag).map((b) => b.newTag), ['NEW IN THIS BUILD', 'NEW IN THIS BUILD']);
});

test('threadName: recorded name, then tid, then pid:tid, the same in every view', () => {
  const ts = [
    { key: '10:1', label: 'proc/a/control [10:1]' },
    { key: '10:2', label: 'proc/a/worker [10:2]' },
    { key: '10:3', label: 'proc/a/worker [10:3]' },
    { key: '20:2', label: 'proc/b/worker [20:2]' },
    { key: '30:1', label: 'proc/c/odd [name] [30:1]' },
  ];
  assert.equal(threadName(ts, '10:1'), 'control');
  assert.equal(threadName(ts, '10:3'), 'worker 3');
  assert.equal(threadName(ts, '10:2'), 'worker 10:2');
  assert.equal(threadName(ts, '20:2'), 'worker 20:2');
  // only the trailing [pid:tid] is cut, as the engine does
  assert.equal(shortName('proc/c/odd [name] [30:1]'), 'odd [name]');
  assert.equal(threadName(ts, '30:1'), 'odd [name]');
  const names = ts.map((t) => threadName(ts, t.key));
  assert.equal(new Set(names).size, names.length);
});

test('the scene names threads the same on the dial, in the sentences and in describe()', () => {
  const s = scene;
  const lay = layout(s);
  for (const b of lay.bodies) assert.equal(b.name, threadName(s.threads, b.key));
  const v = threadName(s.threads, s.span.victim);
  assert.ok(describe(s, peakTime(s)).includes(`. ${v} `));
});

test('sky scale: worst run or 30 ms at the edge, and two skies can share one edge', () => {
  const s = scene;
  const worst = Math.max(...s.sky.map((q) => q[1]));
  assert.equal(skyMaxUs(s), Math.max(30_000, worst));
  // a run at the shared edge sits on the outer ring; on a wider shared scale the same run moves inward
  const r = (maxUs?: number) => Math.hypot(...(skyPoint(s, 0, worst, maxUs).map((v) => v - 410) as [number, number]));
  assert.ok(Math.abs(r() - RAD.sky1) < 1e-6);
  assert.ok(r(worst * 4) < RAD.sky1 - 1);
  assert.ok(skyBudgetRadius(s, worst * 4)! < skyBudgetRadius(s)!);
  // at or under the inner edge's duration, a run sits on the inner ring
  assert.ok(Math.abs(Math.hypot(...(skyPoint(s, 0, SKY_MIN_US / 2).map((v) => v - 410) as [number, number])) - RAD.sky0) < 1e-6);
});

test('skyWords: counts the runs and the misses from the sky itself and names the scale', () => {
  const s = scene;
  const over = s.totals.misses;
  // the dots agree with the engine's count: a run over budget is drawn over it
  assert.equal(s.sky.filter(([, d]) => d * 1000 > s.span.budgetNs!).length, over);
  const w = skyWords(s);
  assert.ok(w.startsWith(`${s.sky.length.toLocaleString('en-US')} runs of ${s.span.name}`), w);
  assert.ok(w.includes(`log scale, ${SKY_MIN_US} µs or less at the inner edge`), w);
  assert.ok(w.includes(`${over.toLocaleString('en-US')} ran over the 400 µs budget`), w);
});
