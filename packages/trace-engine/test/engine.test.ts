import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { analyzeTrace, compareAnalyses, parseArgs, parseTraceText, renderMarkdownReport, simulate, SCENARIOS, timelineWindow, buildModel } from '../src/index.ts';

// Lines taken verbatim from the QNX SDP 8.0 traceprinter documentation example.
const DOC_SAMPLE = `TRACEPRINTER version 0.94
 -- HEADER FILE INFORMATION --
       TRACE_FILE_NAME:: /dev/shmem/tracebuffer.kev
  TRACE_CYCLES_PER_SEC:: 400000000
         TRACE_CPU_NUM:: 2
         TRACE_SYSNAME:: QNX
 -- KERNEL EVENTS --
t:0x1310e89d CPU:01 PROCESS :PROCCREATE_NAME
                      ppid:0
                      pid:1
                      name:./procnto-smp-instr
t:0x1310f052 CPU:00 THREAD  :THRUNNING     pid:1 tid:1
t:0x1310f201 CPU:01 THREAD  :THREADY       pid:1 tid:2
`;

test('parses the documented traceprinter example', () => {
  const p = parseTraceText(DOC_SAMPLE);
  assert.equal(p.events.length, 3);
  assert.equal(p.header.cyclesPerSec, 400_000_000);
  assert.equal(p.header.cpuCount, 2);
  const proc = p.events[0];
  assert.equal(proc.cls, 'PROCESS');
  assert.equal(proc.ev, 'PROCCREATE_NAME');
  assert.equal(proc.args.name, './procnto-smp-instr');
  assert.equal(proc.args.pid, '1');
  const run = p.events[1];
  assert.equal(run.cls, 'THREAD');
  assert.equal(run.ev, 'THRUNNING');
  assert.equal(run.cpu, 0);
  assert.deepEqual([run.args.pid, run.args.tid], ['1', '1']);
  // 0x1310f052 - 0x1310e89d = 1973 cycles at 400 MHz = 4932.5 ns
  assert.ok(Math.abs(run.t - 1973 * 2.5) < 1e-6);
  assert.equal(p.provenance, 'imported');
  assert.equal(p.diagnostics.filter((d) => d.level !== 'info').length, 0);
});

test('parseArgs keeps rest-of-line string values', () => {
  const r = parseArgs('pid:12 name:/usr/bin/my app tid:3');
  assert.equal(r.args.pid, '12');
  assert.equal(r.args.name, '/usr/bin/my app tid:3');
});

test('reports malformed and empty input without throwing', () => {
  const empty = parseTraceText('');
  assert.equal(empty.events.length, 0);
  assert.ok(empty.diagnostics.some((d) => d.code === 'no-events'));
  const junk = parseTraceText('t:0x10 CPU:00 THREAD :THRUNNING pid:1 tid:1\nthis is not a trace line\nt:zz CPU:00 X');
  assert.equal(junk.events.length, 1);
  assert.ok(junk.diagnostics.some((d) => d.code === 'unrecognized-line'));
  assert.ok(junk.diagnostics.some((d) => d.code === 'no-clock-rate'));
});

test('unwraps 32-bit cycle counter wrap', () => {
  const txt = 'TRACE_CYCLES_PER_SEC:: 1000000000\nt:0xfffffff0 CPU:00 THREAD :THRUNNING pid:5 tid:1\nt:0x00000010 CPU:00 THREAD :THREADY pid:5 tid:1\n';
  const p = parseTraceText(txt);
  assert.equal(p.events[1].t, 0x20);
  assert.ok(p.diagnostics.some((d) => d.code === 'timestamp-wrap'));
});

test('builds thread state intervals and spans from probe events', () => {
  const txt = [
    'TRACE_CYCLES_PER_SEC:: 1000000000',
    'TRACE_CPU_NUM:: 1',
    't:0x0000 CPU:00 THREAD  :THREADY pid:9 tid:1 prio:20',
    't:0x0064 CPU:00 THREAD  :THRUNNING pid:9 tid:1 prio:20',
    't:0x00c8 CPU:00 USREVENT:EVENT:900 str:INST|BUDGET|loop|1',
    't:0x00c8 CPU:00 USREVENT:EVENT:900 str:INST|B|loop',
    't:0x0898 CPU:00 USREVENT:EVENT:900 str:INST|E|loop',
    't:0x0900 CPU:00 THREAD  :THRECEIVE pid:9 tid:1 prio:20',
  ].join('\n');
  const m = buildModel(parseTraceText(txt));
  const th = m.threads.get('9:1')!;
  assert.deepEqual(th.intervals.map((i) => i.state), ['READY', 'RUNNING', 'RECEIVE']);
  assert.equal(th.intervals[0].end - th.intervals[0].start, 100);
  assert.equal(m.spans.length, 1);
  assert.equal(m.spans[0].duration, 0x898 - 0xc8);
  assert.equal(m.budgets.get('loop'), 1000);
});

test('baseline scenario is healthy; regression is caught with root cause', () => {
  const base = analyzeTrace(parseTraceText(simulate(SCENARIOS.baseline))).analysis;
  const reg = analyzeTrace(parseTraceText(simulate(SCENARIOS.regression))).analysis;
  assert.equal(base.meta.provenance, 'synthetic');
  assert.ok(!base.findings.some((f) => f.severity === 'critical'), 'baseline should have no critical findings');
  const budget = reg.findings.find((f) => f.rule === 'timing-budget');
  assert.ok(budget, 'regression must produce a timing-budget finding');
  assert.equal(budget!.severity, 'critical');
  assert.match(budget!.summary, /camera_pipeline/);
  assert.ok(budget!.evidence.length >= 2);
  const cmp = compareAnalyses(base, reg);
  assert.equal(cmp.verdict, 'fail');
  assert.ok(cmp.regressions.some((r) => r.subject === 'span control_cycle' && r.metric === 'p99'));
  const same = compareAnalyses(base, base);
  assert.equal(same.verdict, 'pass');
});

test('real QNX 8.0 trace: thread names, quoted probe strings, INT_DELIVER, silent gaps', () => {
  const txt = readFileSync(new URL('../../../examples/traces/qnx80-vbox-excerpt.txt', import.meta.url), 'utf8');
  const p = parseTraceText(txt);
  assert.equal(p.header.sysname, 'QNX');
  assert.equal(p.header.cpuCount, 2);
  const { analysis, model } = analyzeTrace(p);
  // PROCESS:PROCTHREAD_NAME names threads, not processes.
  const names = [...model.threads.values()].filter((t) => t.process?.endsWith('instant-demo')).map((t) => t.name).sort();
  assert.deepEqual(names.filter(Boolean), ['control', 'load1', 'load2', 'sensor']);
  // STR:"INST|B|control_cycle", d0:… must yield a clean span name and the declared budget.
  const span = analysis.spans.find((s) => s.name === 'control_cycle');
  assert.ok(span, 'control_cycle span parsed from quoted USREVENT strings');
  assert.equal(span!.budgetNs, 400_000);
  assert.ok(!analysis.spans.some((s) => /["',]/.test(s.name)));
  // QNX 8.0 interrupt delivery events are counted.
  assert.ok(analysis.interrupts.length > 0);
  // The VM was descheduled for long stretches; that must be reported, not blamed on a thread.
  const gaps = analysis.findings.find((f) => f.rule === 'trace-gaps');
  assert.ok(gaps && analysis.meta.silentNs > 0.5 * analysis.meta.durationNs);
});

test('simulator is deterministic', () => {
  assert.equal(simulate(SCENARIOS.baseline), simulate(SCENARIOS.baseline));
});

test('report and timeline render', () => {
  const r = analyzeTrace(parseTraceText(simulate({ ...SCENARIOS.regression, durationUs: 50_000 })));
  const md = renderMarkdownReport(r.analysis);
  assert.match(md, /SYNTHETIC/);
  const tl = timelineWindow(r.model, 0, 5_000_000);
  assert.ok(tl.lanes.length > 3);
  assert.ok(tl.lanes.every((l) => l.segs.every((s) => s[0] <= s[1])));
});

test('handles a large trace in reasonable time', () => {
  const txt = simulate({ ...SCENARIOS.regression, durationUs: 2_000_000 });
  const t0 = performance.now();
  const r = analyzeTrace(parseTraceText(txt));
  const ms = performance.now() - t0;
  assert.ok(r.analysis.meta.eventCount > 50_000);
  assert.ok(ms < 5000, `analysis took ${ms.toFixed(0)} ms`);
});

test('regression scenario equals all three faults switched on', () => {
  const all = simulate({ ...SCENARIOS.regression, regression: false, faults: { hog: true, slowServer: true, irqStorm: true } });
  assert.equal(all, simulate(SCENARIOS.regression));
});

test('a single injected fault changes the budget picture', () => {
  const base = analyzeTrace(parseTraceText(simulate(SCENARIOS.baseline))).analysis;
  const hogRun = analyzeTrace(parseTraceText(simulate({ ...SCENARIOS.baseline, name: 'hog', faults: { hog: true } })));
  const v = (a: typeof base) => a.spans.find((s) => s.name === 'control_cycle')!.violations;
  assert.ok(v(hogRun.analysis) > v(base), `hog ${v(hogRun.analysis)} vs base ${v(base)}`);
  assert.ok(hogRun.model.threads.has('4106:1'));
});
