// "Three runs, one deadline": the four real QNX 8.0 captures told as one story for a reader with no real-time
// background. Every number comes from public/story/three-runs.json, which the engine writes at build time.
import type { ReactNode } from 'react';
import { Glyph, Skeleton, fmtInt, useAsync } from '../lib.tsx';
import { GLOSSARY, PlainTerm } from '../components/PlainTerm.tsx';
import type { Term } from '../components/PlainTerm.tsx';
import { PriorityMaps } from '../components/PriorityMap.tsx';
import { METRICS, fmtMetric, landingSentence, metric, noiseBand, perHundred, runOf } from '../storyModel.ts';
import type { StoryData, StoryRole, StoryRun } from '../storyModel.ts';

const REPO = 'https://github.com/duongnq2798/critical-instant/blob/main';
const us = (ns: number) => `${(ns / 1e3).toLocaleString('en-US', { maximumFractionDigits: 1 })} µs`;
const ms = (ns: number) => `${(ns / 1e6).toLocaleString('en-US', { maximumFractionDigits: 1 })} ms`;
const every = (r: StoryRun) => (r.periodNs === 1e6 ? 'millisecond' : ms(r.periodNs));
const times = (r: number) => (Math.abs(r - 2) < 0.15 ? 'twice' : `${r.toFixed(1)} times`);
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const ROLE_WORD: Record<StoryRole, string> = { baseline: 'Baseline', regression: 'Regression', rerun: 'Baseline, run again', fix: 'Fix' };

function useStory() {
  return useAsync<StoryData>(
    () => fetch(new URL('story/three-runs.json', document.baseURI)).then((r) => {
      if (!r.ok) throw new Error(`story data: HTTP ${r.status}`);
      return r.json();
    }),
    [],
  )[0];
}

/** A hundred squares, one per run in a hundred; filled squares missed the deadline (shape, not only colour). */
function IconArray({ run }: { run: StoryRun }) {
  const n = perHundred(run);
  return (
    <figure className="st-icons">
      <figcaption>
        <span className="st-icons-t">{ROLE_WORD[run.role]}</span>
        <span className="ledger">about <b>{n}</b> in 100 missed</span>
      </figcaption>
      <div className="st-grid" role="img" aria-label={`${ROLE_WORD[run.role]}: ${fmtInt(run.misses)} of ${fmtInt(run.runs)} runs missed the deadline, about ${n} in every 100`}>
        {Array.from({ length: 100 }, (_, i) => (
          <i key={i} className={i < n ? 'is-miss' : ''} />
        ))}
      </div>
      <div className="ledger muted st-icons-n">{fmtInt(run.misses)} of {fmtInt(run.runs)} runs · {fmtMetric(run.misses / run.runs, 'pct')}</div>
    </figure>
  );
}

/** The threads that went ahead of the control loop while it waited, as people in a queue. */
function Queue({ run, scale }: { run: StoryRun; scale: number }) {
  return (
    <div className="st-queue">
      <div className="st-queue-h">
        <b>{ROLE_WORD[run.role]}</b>
        <span className="muted"> · {fmtInt(run.observedMisses)} misses the trace fully saw</span>
      </div>
      <ul>
        {run.ahead.map((a) => (
          <li key={a.name} className={a.isNew ? 'is-new' : ''}>
            <span className="st-chip">
              {a.isNew && <span aria-hidden="true">★ </span>}
              <span className="st-name">{a.name}</span>
              <span className="ledger muted"> prio {a.prio}</span>
              {a.isNew && <span className="st-new">new in this build</span>}
            </span>
            <span className="st-bar" aria-hidden="true"><i style={{ width: `${Math.max(1, (100 * a.ns) / scale)}%` }} /></span>
            <span className="ledger st-q-v">
              ran {ms(a.ns)} <span className="muted">in {fmtInt(a.misses)} of {fmtInt(run.observedMisses)}</span>
            </span>
          </li>
        ))}
      </ul>
      {run.othersAhead.length > 0 && (
        <p className="muted st-small">
          Another program also went ahead a few times: {run.othersAhead.map((o) => `${o.name} (prio ${o.prio}, in ${o.misses} of ${fmtInt(run.observedMisses)})`).join(', ')}.
        </p>
      )}
    </div>
  );
}

/** One measure: the grey band is the spread of the two unchanged runs; the marks are the regression and the fix. */
function NoiseRow({ data, m }: { data: StoryData; m: (typeof METRICS)[number] }) {
  const [lo, hi] = noiseBand(data, m.key);
  const reg = metric(runOf(data, 'regression'), m.key);
  const fix = metric(runOf(data, 'fix'), m.key);
  const top = Math.max(hi, reg, fix) * 1.08;
  const x = (v: number) => `${(100 * v) / top}%`;
  // A label near an end grows inward, so it never leaves the track.
  const side = (v: number) => (v / top > 0.75 ? 'is-end' : v / top < 0.2 ? 'is-start' : '');
  return (
    <div className="st-noise-row">
      <div className="st-noise-l">
        {m.label}
        <span className="ledger muted st-noise-band"> · unchanged code: {fmtMetric(lo, m.unit)} – {fmtMetric(hi, m.unit)}</span>
      </div>
      <div className="st-noise-track" role="img" aria-label={`${m.label}. Unchanged code: ${fmtMetric(lo, m.unit)} to ${fmtMetric(hi, m.unit)}. Regression: ${fmtMetric(reg, m.unit)}. Fix: ${fmtMetric(fix, m.unit)}.`}>
        <span className="st-band" style={{ left: x(lo), width: `calc(${x(hi)} - ${x(lo)} + 2px)` }} />
        <span className={`st-mark is-reg ${side(reg)}`} style={{ left: x(reg) }}>
          <span className="st-mark-g" aria-hidden="true">◆</span>
          <span className="st-mark-t ledger">Regression {fmtMetric(reg, m.unit)}</span>
        </span>
        <span className={`st-mark is-fix ${side(fix)}`} style={{ left: x(fix) }}>
          <span className="st-mark-g" aria-hidden="true">●</span>
          <span className="st-mark-t ledger">Fix {fmtMetric(fix, m.unit)}</span>
        </span>
      </div>
    </div>
  );
}

function Scene({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="st-scene" aria-labelledby={`st-${n}`}>
      <div className="eyebrow">{n} of 5</div>
      <h2 id={`st-${n}`} className="st-h">{title}</h2>
      {children}
    </section>
  );
}

const USED: [Term, string][] = [
  ['deadline', 'Deadline'],
  ['thread', 'Thread'],
  ['priority', 'Priority'],
  ['cpu', 'CPU'],
  ['waiting', 'Waiting for a CPU'],
  ['unobserved', 'Not recorded'],
  ['criticalInstant', 'Critical instant'],
  ['kernelTrace', 'Kernel trace'],
  ['gate', 'Regression gate'],
  ['p99', '99 of 100'],
];

export function Story() {
  const s = useStory();
  if (s.status === 'loading')
    return (
      <div className="page story" aria-busy="true">
        <Skeleton h={420} />
      </div>
    );
  if (s.status === 'error')
    return (
      <div className="page story">
        <h1 className="st-title">Three runs, one deadline</h1>
        <p className="lead">The story's data did not load ({s.error.message}). The same numbers are in the <a href={`${REPO}/docs/evidence/QNX_CAPTURE.md`} target="_blank" rel="noreferrer noopener">capture evidence</a>.</p>
      </div>
    );
  const d = s.data;
  const base = runOf(d, 'baseline');
  const reg = runOf(d, 'regression');
  const rerun = runOf(d, 'rerun');
  const fix = runOf(d, 'fix');
  const ctrl = reg.victim;
  const ratio = reg.misses / reg.runs / (base.misses / base.runs);
  const newOnes = reg.ahead.filter((a) => a.isNew);
  const worstOver = reg.worst.readyNs / reg.budgetNs;
  const queueScale = Math.max(...[base, reg, fix].flatMap((r) => r.ahead.map((a) => a.ns)));
  const readyMax = Math.max(...d.runs.map((r) => r.readyNs));
  const gate = (b: StoryRole, c: StoryRole) => d.gates.find((g) => g.base === b && g.cand === c);
  const selfGate = gate('baseline', 'rerun');
  const fixGate = gate('baseline', 'fix');

  return (
    <div className="page story fade-in">
      <header className="st-head">
        <div className="eyebrow">A story in four real captures · QNX 8.0</div>
        <h1 className="st-title">Three runs, one deadline</h1>
        <p className="st-lead">
          A control loop on a QNX 8.0 system has <b>{us(base.budgetNs)}</b> ({ms(base.budgetNs)}) to do its work, every {every(base)}. Someone changed the code, and it started missing that{' '}
          <PlainTerm t="deadline">deadline</PlainTerm> {times(ratio)} as often. This is how Critical Instant found who was to blame, what the fix did, and what we still cannot prove.
        </p>
        <p className="muted st-small">
          Every number on this page is computed from four <PlainTerm t="kernelTrace">kernel traces</PlainTerm> recorded on QNX 8.0 in a virtual machine. None is typed by hand. Dotted words explain themselves: hover, tap or Tab to them.
        </p>
      </header>

      <Scene n={1} title={`${us(base.budgetNs)} to finish, every ${every(base)}`}>
        <p className="st-p">
          The control loop is a <PlainTerm t="thread">thread</PlainTerm> that wakes up every {every(base)} and must finish within {us(base.budgetNs)}. In the baseline capture it ran {fmtInt(base.runs)} times in {(base.durationNs / 1e9).toFixed(0)} seconds and missed {fmtInt(base.misses)} of them: about {perHundred(base)} in every 100. That is our starting point.
        </p>
        <div className="st-figs">
          <IconArray run={base} />
        </div>
      </Scene>

      <Scene n={2} title={`A change, and ${times(ratio)} the misses`}>
        <p className="st-p">
          The regression build changed two things. It added {newOnes.length} background threads at <PlainTerm t="priority">priority</PlainTerm> {reg.loadPrio}, one step above the control loop's {ctrl.prio}, and it gave the sensor server more work per request.
        </p>
        <div className="st-figs">
          <IconArray run={base} />
          <IconArray run={reg} />
        </div>
        <p className="muted st-small">Each square is one run out of a hundred. A filled square missed the deadline.</p>
      </Scene>

      <Scene n={3} title="Who went ahead of the control loop">
        <p className="st-p">
          Think of the two <PlainTerm t="cpu">CPUs</PlainTerm> as two checkout counters, and of priority as permission to go first. When the control loop misses, it is usually standing in line, <PlainTerm t="waiting">waiting for a CPU</PlainTerm>. In every miss the trace fully saw, Critical Instant added up who was at the counters during that wait.
        </p>
        <div className="st-queues">
          <Queue run={base} scale={queueScale} />
          <Queue run={reg} scale={queueScale} />
        </div>
        <div className="st-callout">
          <p>
            In the worst of them, the {ctrl.name} loop waited <b>{ms(reg.worst.readyNs)}</b> ({us(reg.worst.readyNs)}) for a free CPU, {worstOver.toFixed(1)} times its whole deadline, while {list(reg.ahead.map((a) => a.name))} went ahead. That moment is the <PlainTerm t="criticalInstant">critical instant</PlainTerm>.
          </p>
          <a className="btn btn-primary" href={`#/t/${reg.id}/instant?base=${base.id}`}>Watch that moment, slowed down</a>
        </div>
      </Scene>

      <Scene n={4} title="The fix: let the control loop go first">
        <p className="st-p">
          The fix keeps the same work but sets the background threads to priority {fix.loadPrio}, below the control loop's {fix.victim.prio}, and gives the sensor its old amount of work back. Now only {list(fix.ahead.map((a) => a.name))} goes ahead of the control loop, as in the baseline.
        </p>
        <PriorityMaps runs={[base, reg, fix]} />
        <div className="st-queues">
          <Queue run={fix} scale={queueScale} />
        </div>
        <figure className="st-bars">
          <figcaption>Total time the control loop stood waiting for a CPU, in the misses each trace fully saw</figcaption>
          {[base, reg, rerun, fix].map((r) => (
            <div key={r.role} className={`st-bars-row is-${r.role}`}>
              <span className="st-bars-l">{ROLE_WORD[r.role]}</span>
              <span className="st-bar" aria-hidden="true"><i style={{ width: `${(100 * r.readyNs) / readyMax}%` }} /></span>
              <span className="ledger">{ms(r.readyNs)}</span>
            </div>
          ))}
        </figure>
      </Scene>

      <Scene n={5} title="Is it fixed? The honest answer">
        <p className="st-p">
          One run on a virtual machine is noisy. So we also ran the unchanged baseline again, on another day. The grey band shows how far apart those two runs of the <em>same</em> code landed: that is the noise. A real change should land outside it.
        </p>
        <div className="st-noise">
          {METRICS.map((m) => <NoiseRow key={m.key} data={d} m={m} />)}
          <p className="st-legend muted"><span className="st-key-band" aria-hidden="true" /> unchanged code (two runs) <span className="st-key is-reg" aria-hidden="true">◆</span> regression <span className="st-key is-fix" aria-hidden="true">●</span> fix</p>
        </div>
        <p className="st-p">
          <b>{landingSentence(d, 'regression')}</b> {landingSentence(d, 'fix')}
        </p>
        <table className="st-gates">
          <caption>The <PlainTerm t="gate">regression gate</PlainTerm> on the same captures ({Math.round(d.tolerance * 100)} % tolerance)</caption>
          <thead><tr><th>Compared</th><th>Result</th></tr></thead>
          <tbody>
            {d.gates.map((g) => (
              <tr key={g.base + g.cand}>
                <td>{ROLE_WORD[g.base]} → {ROLE_WORD[g.cand]}</td>
                <td className={g.verdict === 'fail' ? 'is-crit' : 'is-ok'}><b>{g.verdict === 'fail' ? '✕ FAIL' : '✓ PASS'}</b> <span className="muted">· {g.regressions} measures worse</span></td>
              </tr>
            ))}
          </tbody>
        </table>
        {selfGate?.verdict === 'fail' && fixGate?.verdict === 'fail' && (
          <p className="st-p">
            The gate fails the fix. It also fails the unchanged code against itself, so on this virtual machine it cannot tell a fix from noise. We did not loosen it to get a green result.{' '}
            {Math.round(100 * Math.min(...d.runs.map((r) => r.unobservedShare)))}–{Math.round(100 * Math.max(...d.runs.map((r) => r.unobservedShare)))} % of each capture was <PlainTerm t="unobserved">not recorded at all</PlainTerm>. The next step is the same four captures on real hardware.
          </p>
        )}
      </Scene>

      <section className="st-end" aria-labelledby="st-words">
        <h2 id="st-words" className="st-h">The words on this page</h2>
        <dl className="st-gloss">
          {USED.map(([t, w]) => (
            <div key={t}>
              <dt>{w}</dt>
              <dd className="ink2">{GLOSSARY[t]}</dd>
            </div>
          ))}
        </dl>
        <details className="st-runs">
          <summary>The four captures and their commands</summary>
          <ul>
            {d.runs.map((r) => (
              <li key={r.role}>
                <b>{ROLE_WORD[r.role]}</b> <span className="muted">· recorded {r.recorded} · {Math.round(r.unobservedShare * 100)} % not recorded</span>
                <div className="ledger ink2 st-cmd">{r.command}</div>
                <a href={`#/t/${r.id}/overview`}>Open this trace</a>
              </li>
            ))}
          </ul>
        </details>
        <div className="hero-actions">
          <a className="btn btn-primary" href="#/traces">Try it on your own trace</a>
          <a className="btn" href="#/capture">How the captures were made</a>
          <a className="btn btn-ghost" href={`${REPO}/docs/evidence/QNX_CAPTURE.md`} target="_blank" rel="noreferrer noopener">Full evidence <Glyph name="out" size={10} /></a>
        </div>
      </section>
    </div>
  );
}
