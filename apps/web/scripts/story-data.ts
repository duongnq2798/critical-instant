// The Story page's data: four real QNX 8.0 captures reduced by the engine, so the page draws numbers it never computes
// and never types by hand. The capture commands are the ones recorded in docs/evidence/QNX_CAPTURE.md.
//   node apps/web/scripts/story-data.ts
import { gunzipSync } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { analyzeTrace, compareAnalyses, criticalInstant, missContention, parseTraceText } from '../../../packages/trace-engine/src/index.ts';
import type { StoryBody, StoryData, StoryRole, StoryRun } from '../src/storyModel.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
export const STORY_OUT = resolve(HERE, '../public/story/three-runs.json');
const SPAN = 'control_cycle';
/** instant-demo's default period (-p 1000 µs, runtime/qnx-agent/src/instant_demo.c); no capture command overrides it. */
const PERIOD_NS = 1_000_000;

const RUNS: { role: StoryRole; id: string; file: string; title: string; recorded: string; command: string }[] = [
  { role: 'baseline', id: 'qnx-baseline', file: 'qnx80-vbox-baseline.txt.gz', title: 'Baseline', recorded: '2026-11-30', command: './instant-capture.sh baseline 4 ./instant-demo -d 3' },
  { role: 'regression', id: 'qnx-regression', file: 'qnx80-vbox-regression.txt.gz', title: 'Regression', recorded: '2026-11-30', command: './instant-capture.sh regression 4 ./instant-demo -d 3 -L 55 -n 2 -b 700 -w 90' },
  { role: 'rerun', id: 'qnx-baseline-rerun', file: 'qnx80-vbox-baseline-rerun.txt.gz', title: 'Baseline, run again', recorded: '2026-12-03', command: './instant-capture.sh baseline2 4 ./instant-demo -d 3' },
  { role: 'fix', id: 'qnx-fix', file: 'qnx80-vbox-fix.txt.gz', title: 'Fix', recorded: '2026-12-03', command: './instant-capture.sh fixed 4 ./instant-demo -d 3 -L 45 -n 2 -b 700 -w 35' },
];
const GATES: [StoryRole, StoryRole][] = [['baseline', 'regression'], ['regression', 'fix'], ['baseline', 'fix'], ['baseline', 'rerun']];

const bare = (label: string) => label.replace(/\s*\[\d+:\d+\]$/, '');
const short = (label: string) => bare(label).split('/').pop()!;
const pid = (key: string) => key.split(':')[0];

export function buildStory(): StoryData {
  const load = (f: string) => analyzeTrace(parseTraceText(gunzipSync(readFileSync(resolve(ROOT, 'examples/traces', f))).toString('utf8')));
  const loaded = new Map(RUNS.map((r) => [r.role, load(r.file)]));
  const base = loaded.get('baseline')!;
  const baseSpan = base.analysis.spans.find((s) => s.name === SPAN)!;
  const baseNames = new Set(base.analysis.threads.filter((t) => pid(t.key) === pid(baseSpan.thread)).map((t) => short(t.label)));
  const runs: StoryRun[] = RUNS.map((r) => {
    const { analysis: a, model } = loaded.get(r.role)!;
    const span = a.spans.find((s) => s.name === SPAN);
    if (!span || span.budgetNs == null) throw new Error(`${r.file}: no budgeted ${SPAN} span`);
    const mc = missContention(model, SPAN, base.model);
    const scene = criticalInstant(model, { span: SPAN, baseline: base.model });
    if (!scene) throw new Error(`${r.file}: no critical instant`);
    const victim = a.threads.find((t) => t.key === span.thread)!;
    // Kernel threads (procnto, pid 1) are left out, as the critical instant's own rule does.
    const ahead = mc.contenders.filter((c) => c.atOrAbovePrio && c.prio != null && pid(c.key) !== '1');
    const row = (c: (typeof ahead)[number]) => ({ name: short(c.label), prio: c.prio!, isNew: c.inBaseline === false, misses: c.misses, ns: c.ranNs });
    const sensor = a.threads.find((t) => bare(t.label) === 'instant-demo/sensor');
    if (!sensor) throw new Error(`${r.file}: no instant-demo/sensor thread`);
    // The priority map: every thread of the victim's program, plus other programs' threads that went ahead of it.
    const aheadNames = new Set(ahead.map((c) => short(c.label)));
    const own = new Map<string, StoryBody>();
    for (const t of a.threads) {
      if (pid(t.key) !== pid(span.thread) || t.prio == null) continue;
      const name = short(t.label);
      if (!own.has(name)) own.set(name, { name, prio: t.prio, isNew: !baseNames.has(name), ahead: aheadNames.has(name), victim: t.key === span.thread, own: true });
    }
    const others = ahead.filter((c) => pid(c.key) !== pid(span.thread));
    const map = [...own.values(), ...[...new Map(others.map((c) => [short(c.label), c])).values()].map((c): StoryBody => ({ name: short(c.label), prio: c.prio!, isNew: c.inBaseline === false, ahead: true, victim: false, own: false }))];
    return {
      id: r.id,
      role: r.role,
      title: r.title,
      recorded: r.recorded,
      command: r.command,
      budgetNs: span.budgetNs,
      periodNs: PERIOD_NS,
      durationNs: a.meta.durationNs,
      loadPrio: a.threads.find((t) => bare(t.label) === 'instant-demo/load1')?.prio ?? null,
      runs: span.stats.count,
      misses: span.violations,
      observedMisses: mc.missesExamined,
      unobservedShare: a.meta.silentNs / a.meta.durationNs,
      readyNs: mc.readyNs,
      sensorWaitP99Ns: sensor.readyLatency.p99,
      ahead: ahead.filter((c) => pid(c.key) === pid(span.thread)).map(row),
      othersAhead: ahead.filter((c) => pid(c.key) !== pid(span.thread)).map(row),
      victim: { name: short(victim.label), prio: victim.prio ?? 0 },
      worst: { readyNs: scene.readyNs, durationNs: scene.instance.durationNs },
      map,
    };
  });
  const tolerance = 0.2;
  const gates = GATES.map(([b, c]) => {
    const cmp = compareAnalyses(loaded.get(b)!.analysis, loaded.get(c)!.analysis, { tolerance });
    return { base: b, cand: c, verdict: cmp.verdict, regressions: cmp.regressions.length };
  });
  return { version: 1, span: SPAN, tolerance, runs, gates };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  mkdirSync(dirname(STORY_OUT), { recursive: true });
  writeFileSync(STORY_OUT, JSON.stringify(buildStory()));
  console.log(`story data -> ${STORY_OUT}`);
}
