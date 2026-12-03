#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  analyzeTrace,
  compareAnalyses,
  chainChangeLines,
  fmtNs,
  parseTraceText,
  renderComparisonMarkdown,
  renderMarkdownReport,
  simulate,
  SCENARIOS,
} from '../../trace-engine/src/index.ts';
import { parseLiveBudgets, LiveParseError } from '../../trace-engine/src/index.ts';
import type { Analysis, Finding } from '../../trace-engine/src/index.ts';

const VERSION = '0.1.0';
const MAX_BYTES = 512 * 1024 * 1024;

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code: string, s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const dim = (s: string) => c('2', s);
const bold = (s: string) => c('1', s);
const sevColor: Record<string, (s: string) => string> = { critical: (s) => c('31;1', s), warning: (s) => c('33', s), info: (s) => c('36', s) };

const HELP = `${bold('instant')} ${VERSION} — real-time intelligence for QNX kernel traces

${bold('USAGE')}
  instant <command> [options]

${bold('COMMANDS')}
  analyze <trace.txt>              Analyze traceprinter output and print findings
  report  <trace.txt> [-o file]    Write a Markdown evidence report
  compare <baseline> <candidate>   Regression check; exit code 1 on regression (CI gate)
  investigate <trace> [--baseline <trace>] [-o run.json] [--max-tool-calls N]
                                   Claude investigates the trace; every claim is recomputed
                                   from the trace (needs ANTHROPIC_API_KEY; about $0.05-0.25 a run on the bundled traces)
  live    <file | -> [--fail-on-miss]
                                   Live budgets from the instant-rm resource manager on the target,
                                   e.g. ssh target cat /dev/instant | instant live -
  sample  [--out dir]              Write the synthetic demo traces (clearly labelled)
  doctor                           Check the host / QNX toolchain environment
  serve   [--port 8787]            Start the Critical Instant API server for the web workspace

${bold('COMMON OPTIONS')}
  --json                     Machine-readable output
  --cycles-per-sec <hz>      Clock rate when the trace header lacks TRACE_CYCLES_PER_SEC
  --budget <span=us>         Timing budget for a probe span (repeatable)
  --latency-us <n>           Ready-latency finding threshold (default 200)
  --tolerance <0..1>         compare: relative change counted as regression (default 0.2)
  --gate-chains              compare: a slower multi-hop chain hop also fails the check

${bold('CAPTURE ON THE TARGET')}
  tracelogger -s 3 -w -f /tmp/run.kev && traceprinter -f /tmp/run.kev -o /tmp/run.txt
  (see runtime/qnx-agent/scripts/instant-capture.sh)
`;

function fail(msg: string, code = 2): never {
  process.stderr.write(`${c('31', 'error')}: ${msg}\n`);
  process.exit(code);
}

function loadTrace(path: string, opts: { cyclesPerSec?: number }) {
  const p = resolve(path);
  if (!existsSync(p)) fail(`trace file not found: ${path}`);
  const st = statSync(p);
  if (!st.isFile()) fail(`not a file: ${path}`);
  if (st.size > MAX_BYTES) fail(`trace is ${(st.size / 1e6).toFixed(0)} MB; limit is ${MAX_BYTES / 1e6} MB`);
  const raw = readFileSync(p);
  // gzip magic: 1f 8b. The committed QNX captures are stored gzipped.
  const buf = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
  if (buf.subarray(0, 4096).includes(0)) fail(`${path} looks binary. Convert .kev files on the target first: traceprinter -f ${path} -o trace.txt`);
  const parsed = parseTraceText(buf.toString('utf8'), { cyclesPerSec: opts.cyclesPerSec });
  if (parsed.events.length === 0) fail(`no trace events found in ${path}. Expected traceprinter text output.`);
  return parsed;
}

function budgetsFrom(list: string[] | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const b of list ?? []) {
    const m = /^([^=]+)=(\d+(?:\.\d+)?)$/.exec(b);
    if (!m) fail(`--budget expects span=microseconds, got "${b}"`);
    out[m[1]] = Number(m[2]) * 1000;
  }
  return out;
}

function printFinding(f: Finding) {
  console.log(`\n${sevColor[f.severity](`■ ${f.severity.toUpperCase()}`)} ${bold(f.title)} ${dim(`[${f.id} · ${f.rule} · ${(f.confidence * 100).toFixed(0)}% confidence]`)}`);
  console.log(`  ${f.summary}`);
  for (const e of f.evidence.slice(0, 4)) console.log(dim(`  ↳ ${e.label} @ ${fmtNs(e.start)}${e.end !== undefined ? `–${fmtNs(e.end)}` : ''}${e.value ? ` = ${e.value}` : ''}`));
  if (f.nextSteps[0]) console.log(`  ${c('34', '→')} ${f.nextSteps[0]}`);
}

function printAnalysis(a: Analysis, file: string) {
  const prov = a.meta.provenance === 'synthetic' ? c('35;1', 'SYNTHETIC (simulated, not from a QNX target)') : a.meta.provenance.toUpperCase();
  console.log(`${bold('Critical Instant')} ${dim('·')} ${file}`);
  console.log(`provenance ${prov}`);
  console.log(`${fmtNs(a.meta.durationNs)} · ${a.meta.cpuCount} CPU · ${a.meta.eventCount.toLocaleString()} events · ${a.meta.threadCount} threads · health ${bold(String(a.healthScore))}/100`);
  for (const s of a.spans) {
    console.log(`span ${bold(s.name)} n=${s.stats.count} p50 ${fmtNs(s.stats.p50)} p99 ${fmtNs(s.stats.p99)} max ${fmtNs(s.stats.max)}${s.budgetNs ? ` budget ${fmtNs(s.budgetNs)} violations ${s.violations}` : ''}`);
  }
  if (!a.findings.length) console.log(`\n${c('32', '✓')} no findings above thresholds`);
  for (const f of a.findings) printFinding(f);
  for (const d of a.diagnostics.filter((d) => d.level !== 'info')) console.log(dim(`\n${d.level}: ${d.message}${d.line ? ` (line ${d.line})` : ''}`));
  for (const s of a.assumptions) console.log(dim(`assumption: ${s}`));
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      out: { type: 'string', short: 'o' },
      'cycles-per-sec': { type: 'string' },
      budget: { type: 'string', multiple: true },
      'latency-us': { type: 'string' },
      tolerance: { type: 'string' },
      port: { type: 'string' },
      baseline: { type: 'string' },
      'max-tool-calls': { type: 'string' },
      'fail-on-miss': { type: 'boolean' },
      'gate-chains': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  const [cmd, ...rest] = positionals;
  if (values.version) return console.log(VERSION);
  if (!cmd || values.help || cmd === 'help') return console.log(HELP);
  const cps = values['cycles-per-sec'] ? Number(values['cycles-per-sec']) : undefined;
  if (cps !== undefined && !(cps > 0)) fail('--cycles-per-sec must be a positive number');
  const aopts = { budgets: budgetsFrom(values.budget), latencyThresholdNs: values['latency-us'] ? Number(values['latency-us']) * 1000 : undefined };

  switch (cmd) {
    case 'analyze': {
      if (!rest[0]) fail('usage: instant analyze <trace.txt>');
      const { analysis } = analyzeTrace(loadTrace(rest[0], { cyclesPerSec: cps }), aopts);
      if (values.json) console.log(JSON.stringify(analysis, null, 2));
      else printAnalysis(analysis, rest[0]);
      process.exitCode = analysis.findings.some((f) => f.severity === 'critical') ? 1 : 0;
      return;
    }
    case 'report': {
      if (!rest[0]) fail('usage: instant report <trace.txt> [-o report.md]');
      const { analysis } = analyzeTrace(loadTrace(rest[0], { cyclesPerSec: cps }), aopts);
      const md = renderMarkdownReport(analysis, `Critical Instant report — ${rest[0]}`);
      if (values.out) {
        writeFileSync(values.out, md);
        console.log(`wrote ${values.out}`);
      } else console.log(md);
      return;
    }
    case 'compare': {
      if (rest.length < 2) fail('usage: instant compare <baseline.txt> <candidate.txt>');
      const tol = values.tolerance ? Number(values.tolerance) : undefined;
      if (tol !== undefined && !(tol > 0 && tol < 10)) fail('--tolerance must be a positive fraction, e.g. 0.2');
      const a = analyzeTrace(loadTrace(rest[0], { cyclesPerSec: cps }), aopts).analysis;
      const b = analyzeTrace(loadTrace(rest[1], { cyclesPerSec: cps }), aopts).analysis;
      const cmp = compareAnalyses(a, b, { tolerance: tol, gateChains: values['gate-chains'] });
      if (values.json) console.log(JSON.stringify(cmp, null, 2));
      else if (values.out) {
        writeFileSync(values.out, renderComparisonMarkdown(cmp));
        console.log(`wrote ${values.out}`);
      } else {
        console.log(`${bold('Critical Instant regression check')} ${cmp.verdict === 'pass' ? c('32;1', 'PASS') : c('31;1', 'FAIL')}`);
        console.log(cmp.summary);
        for (const d of cmp.regressions) console.log(`  ${c('31', '▲')} ${d.subject} ${d.metric}: ${d.unit === 'ns' ? `${fmtNs(d.baseline)} → ${fmtNs(d.candidate)}` : `${d.baseline.toFixed(1)} → ${d.candidate.toFixed(1)}`}${d.ratio ? dim(` (${d.ratio.toFixed(2)}×)`) : ''}`);
        for (const d of cmp.improvements.slice(0, 5)) console.log(`  ${c('32', '▼')} ${d.subject} ${d.metric}`);
        for (const f of cmp.newFindings) console.log(`  ${c('33', '+')} new: ${f}`);
        if (cmp.chains.length) {
          console.log(`
${bold('Multi-hop message chains')} ${dim(cmp.chainsGated ? '(gated)' : '(not gated; --gate-chains to gate)')}`);
          for (const l of chainChangeLines(cmp)) console.log(`  ${l.startsWith('  ') ? dim(l) : l}`);
        }
      }
      process.exitCode = cmp.verdict === 'pass' ? 0 : 1;
      return;
    }
    case 'investigate': {
      if (!rest[0]) fail('usage: instant investigate <trace.txt> [--baseline <trace.txt>] [-o run.json]');
      const max = values['max-tool-calls'] ? Number(values['max-tool-calls']) : 20;
      if (!(max >= 1 && max <= 50)) fail('--max-tool-calls must be between 1 and 50');
      const cand = analyzeTrace(loadTrace(rest[0], { cyclesPerSec: cps }), aopts);
      const base = values.baseline ? analyzeTrace(loadTrace(values.baseline, { cyclesPerSec: cps }), aopts) : undefined;
      const { investigate, isCredentialError, renderRunText } = await import('../../investigate/src/index.ts');
      let run;
      try {
        run = await investigate({
          ctx: { name: basename(rest[0]), ...cand, baseline: base && values.baseline ? { name: basename(values.baseline), ...base } : undefined },
          maxToolCalls: max,
          onStep: (s) => process.stderr.write(dim(`  ${s.i}. ${s.tool}${s.ok ? '' : ' (error)'}
`)),
        });
      } catch (e) {
        if (isCredentialError(e)) fail('No valid Anthropic credentials. Set ANTHROPIC_API_KEY in your shell, then retry.');
        const api = e as { status?: number; requestID?: string | null; message?: string };
        if (typeof api.status === 'number') fail(`Anthropic API error${api.requestID ? ` (request id ${api.requestID})` : ''}: ${api.message}
Set INSTANT_DEBUG_DIR=<dir> to save the request and response bodies (never the headers).`);
        throw e;
      }
      // Save the paid run before anything else can fail.
      if (values.out) {
        writeFileSync(values.out, JSON.stringify(run, null, 1));
        console.error(`wrote ${values.out}`);
      }
      if (values.json) console.log(JSON.stringify(run, null, 2));
      else console.log(renderRunText(run));
      process.exitCode = run.report ? 0 : 1;
      return;
    }
    case 'live': {
      if (!rest[0]) fail('usage: instant live <file | -> [--fail-on-miss]   (the text of cat /dev/instant on the target)');
      if (rest[0] !== '-' && !existsSync(resolve(rest[0]))) fail(`file not found: ${rest[0]}`);
      let live;
      try {
        live = parseLiveBudgets(readFileSync(rest[0] === '-' ? 0 : resolve(rest[0]), 'utf8'));
      } catch (e) {
        if (e instanceof LiveParseError) fail(e.message);
        throw e;
      }
      const missed = live.spans.filter((s) => s.misses > 0);
      if (values.json) console.log(JSON.stringify(live, null, 2));
      else {
        console.log(`${bold('Critical Instant live')} ${dim('·')} ${live.path} on the target ${dim(`(instant-rm pid ${live.serverPid}, up ${live.uptimeS} s)`)}`);
        if (!live.spans.length) console.log(dim('  no spans reported yet'));
        for (const s of live.spans) {
          const mark = s.misses ? c('31', '■') : c('32', '✓');
          console.log(`${mark} ${bold(s.span)}  ${s.misses} of ${s.count} over ${s.budgetUs} µs (${s.missPct.toFixed(2)} %)  last ${s.lastUs} µs · p99 ${s.p99Us} µs (last ${live.window}) · max ${s.maxUs} µs  ${dim(`pid ${s.pid}`)}`);
        }
        if (live.rejectedLines) console.log(dim(`  ${live.rejectedLines} rejected line${live.rejectedLines === 1 ? '' : 's'} (malformed writes to ${live.path})`));
      }
      process.exitCode = values['fail-on-miss'] && missed.length ? 1 : 0;
      return;
    }
    case 'sample': {
      const dir = values.out ?? 'examples/traces';
      mkdirSync(dir, { recursive: true });
      for (const [name, spec] of Object.entries(SCENARIOS)) {
        const file = join(dir, `synthetic-${name}.txt`);
        writeFileSync(file, simulate(spec));
        console.log(`wrote ${file} ${dim('(synthetic)')}`);
      }
      return;
    }
    case 'doctor': {
      const { execSync } = await import('node:child_process');
      const has = (bin: string) => {
        try {
          execSync(process.platform === 'win32' ? `where ${bin}` : `command -v ${bin}`, { stdio: 'ignore' });
          return true;
        } catch {
          return false;
        }
      };
      const rows: [string, boolean, string][] = [
        ['node >= 22.18', Number(process.versions.node.split('.')[0]) >= 23 || process.versions.node >= '22.18', process.versions.node],
        ['QNX_HOST set', !!process.env.QNX_HOST, process.env.QNX_HOST ?? 'source qnxsdp-env.sh from your SDP 8.0 install'],
        ['QNX_TARGET set', !!process.env.QNX_TARGET, process.env.QNX_TARGET ?? '—'],
        ['qcc on PATH', has('qcc'), 'needed to build runtime/qnx-agent'],
        ['traceprinter on PATH', has('traceprinter'), 'host traceprinter converts .kev → text (ships with SDP)'],
      ];
      for (const [k, ok, info] of rows) console.log(`${ok ? c('32', '✓') : c('33', '!')} ${k.padEnd(22)} ${dim(info)}`);
      console.log(dim('\nTrace analysis works without the SDP; capturing and building the agent needs it.'));
      return;
    }
    case 'serve': {
      const port = values.port ? Number(values.port) : 8787;
      const { startServer } = await import('../../../apps/api/src/server.ts');
      await startServer({ port });
      return;
    }
    default:
      fail(`unknown command "${cmd}". Run instant --help.`);
  }
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e), 1));
