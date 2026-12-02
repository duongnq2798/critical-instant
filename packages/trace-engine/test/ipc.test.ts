import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { analyzeTrace, compareAnalyses, parseTraceText, renderMarkdownReport, timelineWindow } from '../src/index.ts';

// 1 GHz, so one cycle is one nanosecond. Layout follows real QNX 8.0 traceprinter output:
// SND_MESSAGE is logged on the client's CPU (pid = server process), REC_MESSAGE on the server's,
// REPLY_MESSAGE names the client (tid, pid).
const ev = (t: number, cpu: number, cls: string, name: string, args: string) =>
  `t:0x${t.toString(16).padStart(8, '0')} CPU:0${cpu} ${cls.padEnd(15)} :${name.padEnd(18)} ${args}`;
const hand = (r = 2_000_000) => [
  'TRACEPRINTER version 1.02',
  ' -- HEADER FILE INFORMATION --',
  '  TRACE_CYCLES_PER_SEC:: 1000000000',
  '         TRACE_CPU_NUM:: 2',
  '         TRACE_SYSNAME:: QNX',
  ' -- KERNEL EVENTS --',
  ev(0, 0, 'THREAD', 'THRUNNING', 'pid:10 tid:1 priority:20 policy:2'),
  ev(0, 1, 'THREAD', 'THRECEIVE', 'pid:20 tid:1 priority:10 policy:2'),
  ev(5, 1, 'THREAD', 'THRUNNING', 'pid:30 tid:1 priority:40 policy:2'),
  ev(1_000, 0, 'COMM', 'SND_MESSAGE', 'rcvid:0x00000005 pid:20'),
  ev(1_000, 0, 'THREAD', 'THREPLY', 'pid:10 tid:1 priority:20 policy:2'),
  ev(1_000, 0, 'THREAD', 'THRUNNING', 'pid:20 tid:1 priority:20 policy:2'),
  ev(1_200, 0, 'COMM', 'REC_MESSAGE', 'rcvid:0x00000005 pid:20'),
  // the server is preempted by the hog for 1.5 ms while the client waits
  ev(100_000, 0, 'THREAD', 'THREADY', 'pid:20 tid:1 priority:20 policy:2'),
  ev(100_000, 0, 'THREAD', 'THRUNNING', 'pid:40 tid:1 priority:30 policy:2'),
  ev(1_600_000, 0, 'THREAD', 'THREADY', 'pid:40 tid:1 priority:30 policy:2'),
  ev(1_600_000, 0, 'THREAD', 'THRUNNING', 'pid:20 tid:1 priority:20 policy:2'),
  ev(r, 0, 'COMM', 'REPLY_MESSAGE', 'tid:1 pid:10'),
  ev(r, 0, 'THREAD', 'THREADY', 'pid:10 tid:1 priority:20 policy:2'),
  ev(r + 100, 0, 'THREAD', 'THRECEIVE', 'pid:20 tid:1 priority:10 policy:2'),
  ev(r + 100, 0, 'THREAD', 'THRUNNING', 'pid:10 tid:1 priority:20 policy:2'),
  // a pulse is not a message exchange
  ev(r + 100_000, 0, 'COMM', 'SND_PULSE_EXE', 'scoid:0x00000000 pid:20'),
  // a send that is never received nor replied before the trace ends
  ev(r + 400_000, 0, 'COMM', 'SND_MESSAGE', 'rcvid:0x00000006 pid:20'),
  ev(r + 400_000, 0, 'THREAD', 'THSEND', 'pid:10 tid:1 priority:20 policy:2'),
  ev(r + 400_000, 0, 'THREAD', 'THRUNNING', 'pid:40 tid:1 priority:30 policy:2'),
  ev(r + 500_000, 0, 'THREAD', 'THRUNNING', 'pid:40 tid:1 priority:30 policy:2'),
].join('\n');
const HAND = hand();

test('COMM events pair client and server threads exactly (rcvid, send/receive/reply times)', () => {
  const { model } = analyzeTrace(parseTraceText(HAND));
  assert.equal(model.messages.length, 2);
  assert.deepEqual(
    { ...model.messages[0] },
    { client: '10:1', server: '20:1', serverPid: 20, rcvid: '0x00000005', send: 1_000, receive: 1_200, reply: 2_000_000, error: false, lost: false, parent: null },
  );
  const open = model.messages[1];
  assert.equal(open.client, '10:1');
  assert.equal(open.server, null, 'never received, so the server thread is unknown');
  assert.equal(open.serverPid, 20);
  assert.equal(open.receive, null);
  assert.equal(open.reply, null);
});

test('analysis aggregates message-passing pairs', () => {
  const { analysis } = analyzeTrace(parseTraceText(HAND));
  assert.equal(analysis.ipc.length, 1);
  const p = analysis.ipc[0];
  assert.equal(p.client, '10:1');
  assert.equal(p.server, '20:1');
  assert.equal(p.count, 1);
  assert.equal(p.errors, 0);
  assert.equal(p.roundTrip.max, 2_000_000 - 1_000);
  assert.equal(p.queue.max, 200);
});

test('ipc-blocking names the exact server and why it was slow', () => {
  const { analysis } = analyzeTrace(parseTraceText(HAND));
  const f = analysis.findings.find((x) => x.rule === 'ipc-blocking' && x.subjects[0] === '10:1');
  assert.ok(f, 'client is REPLY-blocked for ~80% of its active time');
  assert.ok(f!.confidence >= 0.9);
  assert.match(f!.confidenceRationale, /COMM/);
  assert.equal(f!.subjects[1], '20:1', 'server is a subject');
  assert.equal(f!.metrics.server, '20:1');
  // during the round trip the server was READY for 1.5 ms while pid 40 held the CPU
  assert.equal(f!.metrics.serverReadyNs, 1_500_000);
  assert.ok(f!.evidence.some((e) => e.thread === '40:1'), 'names the thread that held the CPU');
  assert.match(f!.summary, /preempted|READY/);
});

test('a wait whose send predates the capture is not blamed on a co-running thread', () => {
  // pid 50 is REPLY-blocked from the start; it never sends during the trace.
  const txt = HAND.replace(' -- KERNEL EVENTS --', ' -- KERNEL EVENTS --\n' + ev(0, 1, 'THREAD', 'THREPLY', 'pid:50 tid:1 priority:10 policy:2'));
  const { analysis } = analyzeTrace(parseTraceText(txt));
  const f = analysis.findings.find((x) => x.rule === 'ipc-blocking' && x.subjects[0] === '50:1');
  assert.ok(f);
  assert.doesNotMatch(f!.summary, /Likely server/);
  assert.match(f!.summary, /before the capture/);
});

test('real QNX trace: control -> sensor pairs exactly, and no idle shell is blamed on control', () => {
  const txt = gunzipSync(readFileSync(new URL('../../../examples/traces/qnx80-vbox-regression.txt.gz', import.meta.url))).toString('utf8');
  const { analysis, model } = analyzeTrace(parseTraceText(txt));
  const t = (name: string) => [...model.threads.values()].find((x) => x.process?.endsWith('instant-demo') && x.name === name)!.key;
  const pair = analysis.ipc.find((p) => p.client === t('control') && p.server === t('sensor'));
  assert.ok(pair, 'control -> sensor pair found');
  assert.ok(pair!.count > 2000);
  // every received exchange is received by a thread of the addressed process
  for (const m of model.messages) if (m.server) assert.equal(Number(m.server.split(':')[0]), m.serverPid);
  const ctl = analysis.findings.find((f) => f.rule === 'ipc-blocking' && f.subjects[0] === t('control'));
  assert.ok(ctl && ctl.metrics.server === t('sensor'));
  for (const f of analysis.findings.filter((x) => x.rule === 'ipc-blocking' && x.subjects[0] !== t('control'))) {
    assert.ok(f.subjects[1] !== t('control'), `${f.title} must not name control as its server`);
  }
});

test('timeline window carries message exchanges', () => {
  const { model } = analyzeTrace(parseTraceText(HAND));
  const tl = timelineWindow(model, 0, 2_500_000);
  assert.deepEqual(tl.messages[0], [1_000, 1_200, 2_000_000, '10:1', '20:1']);
});

test('compare reports message round-trip regressions per client -> server pair', () => {
  const load = (f: string) => analyzeTrace(parseTraceText(gunzipSync(readFileSync(new URL(`../../../examples/traces/${f}`, import.meta.url))).toString('utf8'))).analysis;
  const c = compareAnalyses(load('qnx80-vbox-baseline.txt.gz'), load('qnx80-vbox-regression.txt.gz'), { tolerance: 0.2 });
  const d = c.regressions.find((x) => x.subject === 'ipc instant-demo/control #3 -> instant-demo/sensor');
  assert.ok(d && d.metric === 'roundTrip p99', 'control -> sensor round trip regressed');
  // a p99 over a handful of exchanges is just the max: such pairs (a shell's few calls to procnto) are not compared
  assert.ok(!c.deltas.some((x) => x.subject.startsWith('ipc sh #1 ')));
});

test('markdown report lists message-passing pairs', () => {
  const md = renderMarkdownReport(analyzeTrace(parseTraceText(HAND)).analysis);
  assert.match(md, /## Message passing \(paired from COMM events\)/);
  assert.match(md, /\| pid 10 \[10:1\] \| pid 20 \[20:1\] \| 1 \|/);
});

// ---- review fixes

const mini = (lines: string[]) => ['TRACEPRINTER version 1.02', ' -- HEADER FILE INFORMATION --', '  TRACE_CYCLES_PER_SEC:: 1000000000', '         TRACE_CPU_NUM:: 2', ' -- KERNEL EVENTS --', ...lines].join('\n');

test('an exchange whose reply the trace lost is closed when the client sends again', () => {
  const { model } = analyzeTrace(parseTraceText(mini([
    ev(0, 0, 'THREAD', 'THRUNNING', 'pid:10 tid:1 priority:20 policy:2'),
    ev(100, 0, 'COMM', 'SND_MESSAGE', 'rcvid:0x00000005 pid:20'),
    ev(150, 1, 'THREAD', 'THRUNNING', 'pid:20 tid:1 priority:20 policy:2'),
    ev(200, 1, 'COMM', 'REC_MESSAGE', 'rcvid:0x00000005 pid:20'),
    // the REPLY_MESSAGE was lost with a trace buffer; the client runs and sends again
    ev(5_000, 0, 'COMM', 'SND_MESSAGE', 'rcvid:0x00000005 pid:20'),
    ev(5_100, 1, 'COMM', 'REC_MESSAGE', 'rcvid:0x00000005 pid:20'),
    ev(6_000, 1, 'COMM', 'REPLY_MESSAGE', 'tid:1 pid:10'),
    ev(9_000_000, 0, 'THREAD', 'THRUNNING', 'pid:10 tid:1 priority:20 policy:2'),
  ])));
  assert.equal(model.messages.length, 2);
  assert.equal(model.messages[0].lost, true);
  assert.equal(model.messages[1].reply, 6_000);
  const tl = timelineWindow(model, 1_000_000, 2_000_000);
  assert.equal(tl.messages.length, 0, 'a lost exchange is not drawn across the rest of the trace');
});

test('a send logged before its CPU has a known running thread is attributed by the next SEND/REPLY state', () => {
  const { model } = analyzeTrace(parseTraceText(mini([
    ev(0, 0, 'THREAD', 'THRUNNING', 'pid:20 tid:1 priority:20 policy:2'),
    ev(100, 1, 'COMM', 'SND_MESSAGE', 'rcvid:0x00000007 pid:20'),
    ev(110, 1, 'THREAD', 'THREPLY', 'pid:10 tid:3 priority:20 policy:2'),
    ev(200, 0, 'COMM', 'REC_MESSAGE', 'rcvid:0x00000007 pid:20'),
    ev(900, 0, 'COMM', 'REPLY_MESSAGE', 'tid:3 pid:10'),
  ])));
  assert.equal(model.messages.length, 1);
  assert.equal(model.messages[0].client, '10:3');
  assert.equal(model.messages[0].reply, 900);
});

test('a wait that began before the capture is not presented as paired, even if the thread sends later', () => {
  const { analysis } = analyzeTrace(parseTraceText(mini([
    ev(0, 1, 'THREAD', 'THREPLY', 'pid:50 tid:1 priority:10 policy:2'),
    ev(0, 0, 'THREAD', 'THRUNNING', 'pid:20 tid:1 priority:10 policy:2'),
    ev(3_000_000, 1, 'THREAD', 'THREADY', 'pid:50 tid:1 priority:10 policy:2'),
    ev(3_000_000, 1, 'THREAD', 'THRUNNING', 'pid:50 tid:1 priority:10 policy:2'),
    ev(3_100_000, 1, 'COMM', 'SND_MESSAGE', 'rcvid:0x00000009 pid:20'),
    ev(3_100_000, 1, 'THREAD', 'THREPLY', 'pid:50 tid:1 priority:10 policy:2'),
    ev(3_100_100, 0, 'COMM', 'REC_MESSAGE', 'rcvid:0x00000009 pid:20'),
    ev(3_200_000, 0, 'THREAD', 'THRUNNING', 'pid:20 tid:1 priority:10 policy:2'),
  ])));
  const f = analysis.findings.find((x) => x.rule === 'ipc-blocking' && x.subjects[0] === '50:1')!;
  assert.ok(f);
  assert.ok(f.confidence < 0.9, 'most blocked time is unpaired');
  assert.match(f.summary, /began before the capture/);
  assert.match(f.summary, /still open/);
});

test('the explained exchange is labelled for what it is, not as the p99 when the p99 one was unobserved', () => {
  const txt = readFileSync(new URL('../../../examples/traces/qnx80-vbox-excerpt.txt', import.meta.url), 'utf8');
  const { analysis } = analyzeTrace(parseTraceText(txt));
  for (const f of analysis.findings.filter((x) => x.rule === 'ipc-blocking')) assert.doesNotMatch(f.summary, /During a p99 round trip/);
});

test('compare matches pool servers by thread name, since pool tids differ between runs', () => {
  const load = (f: string) => analyzeTrace(parseTraceText(gunzipSync(readFileSync(new URL(`../../../examples/traces/${f}`, import.meta.url))).toString('utf8'))).analysis;
  const c = compareAnalyses(load('qnx80-vbox-baseline.txt.gz'), load('qnx80-vbox-regression.txt.gz'), { tolerance: 0.2 });
  assert.ok(c.deltas.some((x) => x.subject === 'ipc io-sock/iousb_poll_tq #34 -> io-usb-otg/usbdi_resmgr'), c.deltas.filter((x) => x.subject.startsWith('ipc')).map((x) => x.subject).join('\n'));
});

test('when one exchange is most of the blocked time, that exchange is the one explained', () => {
  const txt = gunzipSync(readFileSync(new URL('../../../examples/traces/qnx80-vbox-regression.txt.gz', import.meta.url))).toString('utf8');
  const { analysis } = analyzeTrace(parseTraceText(txt));
  const f = analysis.findings.find((x) => x.rule === 'ipc-blocking' && x.subjects[0] === '794652:1')!;
  assert.ok(f);
  assert.match(f.summary, /the exchange that accounts for most of the blocked time/);
  assert.match(f.summary, /reply deferred/);
});
