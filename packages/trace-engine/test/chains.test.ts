import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { analyzeTrace, chainChangeLines, compareAnalyses, parseTraceText, renderComparisonMarkdown, renderMarkdownReport } from '../src/index.ts';

// 1 GHz, so one cycle is one nanosecond. Same layout as real QNX 8.0 traceprinter output (see ipc.test.ts).
const ev = (t: number, cpu: number, cls: string, name: string, args: string) =>
  `t:0x${t.toString(16).padStart(8, '0')} CPU:0${cpu} ${cls.padEnd(15)} :${name.padEnd(18)} ${args}`;
const header = ['TRACEPRINTER version 1.02', ' -- HEADER FILE INFORMATION --', '  TRACE_CYCLES_PER_SEC:: 1000000000', '         TRACE_CPU_NUM:: 2', '         TRACE_SYSNAME:: QNX', ' -- KERNEL EVENTS --'];
const th = (t: number, state: string, pid: number, prio = 20) => ev(t, 0, 'THREAD', `TH${state}`, `pid:${pid} tid:1 priority:${prio} policy:2`);

// A (10:1) -> B (20:1) -> C (30:1). B serves A's message by sending to C, whose handler runs 1.5 ms.
// Later B receives a pulse and sends to C again: that send serves no message, so it is not a hop.
const CHAIN = [
  ...header,
  th(0, 'RUNNING', 10),
  ev(0, 1, 'THREAD', 'THRECEIVE', 'pid:20 tid:1 priority:10 policy:2'),
  ev(0, 1, 'THREAD', 'THRECEIVE', 'pid:30 tid:1 priority:10 policy:2'),
  ev(1, 1, 'THREAD', 'THRUNNING', 'pid:40 tid:1 priority:5 policy:2'),
  // A -> B
  ev(1_000, 0, 'COMM', 'SND_MESSAGE', 'rcvid:0x00000001 pid:20'),
  th(1_000, 'REPLY', 10),
  th(1_000, 'RUNNING', 20),
  ev(1_200, 0, 'COMM', 'REC_MESSAGE', 'rcvid:0x00000001 pid:20'),
  // B -> C while serving A's message (nested hop)
  ev(5_000, 0, 'COMM', 'SND_MESSAGE', 'rcvid:0x00000002 pid:30'),
  th(5_000, 'REPLY', 20),
  th(5_000, 'RUNNING', 30),
  ev(5_100, 0, 'COMM', 'REC_MESSAGE', 'rcvid:0x00000002 pid:30'),
  ev(1_505_100, 0, 'COMM', 'REPLY_MESSAGE', 'tid:1 pid:20'),
  th(1_505_100, 'READY', 20),
  ev(1_505_200, 0, 'THREAD', 'THRECEIVE', 'pid:30 tid:1 priority:10 policy:2'),
  th(1_505_200, 'RUNNING', 20),
  // B replies to A
  ev(1_600_000, 0, 'COMM', 'REPLY_MESSAGE', 'tid:1 pid:10'),
  th(1_600_000, 'READY', 10),
  th(1_600_100, 'RECEIVE', 20, 10),
  th(1_600_100, 'RUNNING', 10),
  // B handles a pulse and sends to C: not nested
  th(1_700_000, 'READY', 10),
  th(1_700_000, 'RUNNING', 20, 10),
  ev(1_700_010, 0, 'COMM', 'REC_PULSE', 'scoid:0x00000000 pid:20'),
  ev(1_701_000, 0, 'COMM', 'SND_MESSAGE', 'rcvid:0x00000003 pid:30'),
  th(1_701_000, 'REPLY', 20, 10),
  th(1_701_000, 'RUNNING', 30, 10),
  ev(1_701_100, 0, 'COMM', 'REC_MESSAGE', 'rcvid:0x00000003 pid:30'),
  ev(1_702_000, 0, 'COMM', 'REPLY_MESSAGE', 'tid:1 pid:20'),
  th(1_702_000, 'READY', 20, 10),
  ev(1_702_100, 0, 'THREAD', 'THRECEIVE', 'pid:30 tid:1 priority:10 policy:2'),
  th(1_702_100, 'RUNNING', 20, 10),
  th(1_702_200, 'RECEIVE', 20, 10),
  th(1_702_200, 'RUNNING', 10),
  th(1_800_000, 'RUNNING', 10),
].join('\n');

test('a send made while serving a message is linked to that message (nested hop)', () => {
  const { model } = analyzeTrace(parseTraceText(CHAIN));
  assert.equal(model.messages.length, 3);
  const [ab, bc, pulse] = model.messages;
  assert.equal(ab.parent, null);
  assert.deepEqual([bc.client, bc.server, bc.parent], ['20:1', '30:1', 0]);
  assert.equal(pulse.parent, null, 'the last receive before this send was a pulse, so it serves no message');
});

test('analysis aggregates multi-hop chains with per-hop round trips', () => {
  const { analysis } = analyzeTrace(parseTraceText(CHAIN));
  assert.equal(analysis.ipcChains!.length, 1);
  const c = analysis.ipcChains![0];
  assert.deepEqual(c.path, ['10:1', '20:1', '30:1']);
  assert.equal(c.count, 1);
  assert.equal(c.hops[0].max, 1_600_000 - 1_000);
  assert.equal(c.hops[1].max, 1_505_100 - 5_000);
  assert.ok(Math.abs(c.nestedShare! - 1_500_100 / 1_599_000) < 1e-9);
});

test('ipc-blocking follows the chain to the last server and says what it did', () => {
  const { analysis } = analyzeTrace(parseTraceText(CHAIN));
  const f = analysis.findings.find((x) => x.rule === 'ipc-blocking' && x.subjects[0] === '10:1')!;
  assert.ok(f, 'A is REPLY-blocked for most of its active time');
  assert.deepEqual(f.subjects, ['10:1', '20:1', '30:1']);
  assert.match(f.summary, /Longest chain: pid 10 \[10:1\] → pid 20 \[20:1\] → pid 30 \[30:1\]/);
  assert.match(f.nextSteps[0], /chain ends at pid 30 \[30:1\]: it spent the time running its handler/);
  assert.equal(f.metrics.chainDepth, 2);
  assert.equal(f.metrics.chainEnd, '30:1');
  assert.ok(f.evidence.some((e) => e.label.startsWith('nested hop') && e.start === 5_000 && e.end === 1_505_100));
});

test('a deferred reply does not hide the hop: the most recent receive is the message being served', () => {
  // B receives D's message and defers it (back to MsgReceive), then receives A's and sends to C.
  const txt = [
    ...header,
    th(0, 'RUNNING', 50),
    ev(0, 1, 'THREAD', 'THRECEIVE', 'pid:20 tid:1 priority:10 policy:2'),
    ev(0, 1, 'THREAD', 'THRECEIVE', 'pid:30 tid:1 priority:10 policy:2'),
    ev(0, 1, 'THREAD', 'THREADY', 'pid:10 tid:1 priority:20 policy:2'),
    ev(1_000, 0, 'COMM', 'SND_MESSAGE', 'rcvid:0x00000001 pid:20'),
    th(1_000, 'REPLY', 50),
    th(1_000, 'RUNNING', 20),
    ev(1_100, 0, 'COMM', 'REC_MESSAGE', 'rcvid:0x00000001 pid:20'),
    th(2_000, 'RECEIVE', 20, 10),
    th(2_000, 'RUNNING', 10),
    ev(3_000, 0, 'COMM', 'SND_MESSAGE', 'rcvid:0x00000002 pid:20'),
    th(3_000, 'REPLY', 10),
    th(3_000, 'RUNNING', 20),
    ev(3_100, 0, 'COMM', 'REC_MESSAGE', 'rcvid:0x00000002 pid:20'),
    ev(4_000, 0, 'COMM', 'SND_MESSAGE', 'rcvid:0x00000003 pid:30'),
    th(4_000, 'REPLY', 20),
    th(4_000, 'RUNNING', 30),
    ev(4_100, 0, 'COMM', 'REC_MESSAGE', 'rcvid:0x00000003 pid:30'),
    ev(9_000, 0, 'COMM', 'REPLY_MESSAGE', 'tid:1 pid:20'),
    th(9_000, 'RECEIVE', 30, 10),
    th(9_000, 'RUNNING', 20),
    ev(9_500, 0, 'COMM', 'REPLY_MESSAGE', 'tid:1 pid:10'),
    th(9_500, 'READY', 10),
    th(10_000, 'RUNNING', 20),
  ].join('\n');
  const { model } = analyzeTrace(parseTraceText(txt));
  const [d, a, bc] = model.messages;
  assert.equal(d.client, '50:1');
  assert.equal(a.client, '10:1');
  assert.equal(d.reply, null, "D's reply is deferred past the end");
  assert.equal(bc.parent, 1, "the hop belongs to A's message, the most recent receive");
});

test('real QNX 8.0 captures: unmodified system servers form multi-hop chains', () => {
  const txt = gunzipSync(readFileSync(new URL('../../../examples/traces/qnx80-vbox-regression.txt.gz', import.meta.url))).toString('utf8');
  const { analysis } = analyzeTrace(parseTraceText(txt));
  const names = (analysis.ipcChains ?? []).map((c) => c.labels.map((l) => l.replace(/ \[.*\]$/, '')).join(' > '));
  assert.ok(names.includes('io-sock/iousb_poll_tq > io-usb-otg/usbdi_resmgr > procnto-smp-instr/proc_pool_thread'), names.join('\n'));
  assert.ok(names.some((n) => n.endsWith('> procnto-smp-instr/proc_pool_thread > devb-eide/fsys_resmgr')), names.join('\n'));
  const md = renderMarkdownReport(analysis);
  assert.match(md, /## Multi-hop message chains/);
});

test('compare matches chains across boots; chain hops gate only with gateChains', () => {
  const load = (f: string) => analyzeTrace(parseTraceText(gunzipSync(readFileSync(new URL(`../../../examples/traces/${f}`, import.meta.url))).toString('utf8'))).analysis;
  const base = load('qnx80-vbox-baseline.txt.gz');
  const cand = load('qnx80-vbox-regression.txt.gz');

  const plain = compareAnalyses(base, cand);
  assert.equal(plain.chainsGated, false);
  assert.equal(plain.regressions.length, 20, 'chains do not change the default verdict');
  // pids and server tids differ between the two boots, yet the chains line up by name
  const usb = plain.chains.find((c) => c.chain === 'io-sock/iousb_poll_tq #34 -> io-usb-otg/usbdi_resmgr -> procnto-smp-instr/proc_pool_thread');
  assert.ok(usb, plain.chains.map((c) => c.chain).join('\n'));
  assert.equal(usb.status, 'matched');
  assert.equal(usb.hops[0].delta, null, 'a hop with a handful of exchanges is not compared');
  assert.ok(usb.hops[1].delta?.regression, 'the procnto hop p99 got worse');
  assert.equal(plain.chains.find((c) => c.chain.startsWith('unnamed process #1 -> '))?.status, 'matched');
  assert.match(renderComparisonMarkdown(plain), /## Multi-hop message chains[\s\S]*worse \(not gated\)/);
  assert.ok(chainChangeLines(plain).some((l) => /hop 2 p99 .* 1\.34× worse \(not gated\)/.test(l)));

  const gated = compareAnalyses(base, cand, { gateChains: true });
  assert.equal(gated.regressions.length, 21);
  assert.ok(gated.regressions.some((d) => d.subject.startsWith('chain hop io-usb-otg/usbdi_resmgr -> procnto')));
  assert.equal(compareAnalyses(base, base, { gateChains: true }).verdict, 'pass');
});
