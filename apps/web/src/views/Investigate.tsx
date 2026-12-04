import { useState } from 'react';
import { api, ApiError } from '../api.ts';
import type { InvestigationRun, RunClaim } from '../api.ts';
import { ErrorBox, Glyph, Loading, ProvBadge, fmtNs, go, useAsync } from '../lib.tsx';

const ICON = { verified: 'ok', contradicted: 'fail', unverifiable: 'info' } as const;
const COLOR = { verified: 'var(--ok)', contradicted: 'var(--crit)', unverifiable: 'var(--muted)' } as const;
const LABEL = { verified: 'Verified', contradicted: 'Contradicted by the trace', unverifiable: 'Not checkable' } as const;
const TOOL_WORDS: Record<string, string> = {
  overview: 'Read the trace overview',
  finding: 'Opened a finding',
  miss_contention: 'Measured who ran during every miss',
  span_instances: 'Listed probe span instances',
  window_stats: 'Measured a window',
  thread_states: 'Read one thread’s states',
  thread_metrics: 'Read one thread’s metrics',
  message_pairs: 'Read the message-passing pairs',
  submit_report: 'Submitted the report',
};
/** Assertion types whose numbers are durations in ns; the rest are counts or percentages. */
const NS_TYPES = new Set(['state_time', 'cpu_share', 'span_duration', 'ready_latency', 'unobserved', 'preempted_by']);

function claimWindow(c: RunClaim): [number, number] | null {
  const a = c.assertion;
  if (typeof a.from === 'number' && typeof a.to === 'number' && a.to > a.from) return [a.from, a.to];
  if (a.type === 'span_duration' && typeof a.start === 'number' && typeof a.ns === 'number') return [a.start, a.start + a.ns];
  return null;
}
const actual = (c: RunClaim) => (typeof c.verdict.actual === 'number' && NS_TYPES.has(c.assertion.type) ? fmtNs(c.verdict.actual) : String(c.verdict.actual));

export function Investigate({ id, q, readOnly, inBrowser }: { id: string; q: URLSearchParams; readOnly: boolean; inBrowser: boolean }) {
  const [list, reload] = useAsync(() => api.investigations(), [id]);
  const runs = list.status === 'ready' ? list.data.filter((r) => r.trace.name === id) : [];
  const runId = q.get('run') ?? runs[0]?.id ?? null;
  const [run] = useAsync(() => (runId ? api.investigation(runId) : Promise.resolve(null)), [runId]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const base = `/t/${encodeURIComponent(id)}`;
  const open = (w: [number, number]) => {
    const pad = Math.max((w[1] - w[0]) * 0.3, 200_000);
    go(`${base}/timeline?from=${Math.round(w[0] - pad)}&to=${Math.round(w[1] + pad)}&hl=${Math.round(w[0])},${Math.round(w[1])}`);
  };
  const start = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.investigate(id);
      reload();
      go(`${base}/investigate?run=${r.id}`);
    } catch (e) {
      setErr(e instanceof ApiError ? e : new ApiError(0, 'error', String(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page fade-in" style={{ maxWidth: 1180 }}>
      <div className="page-head">
        <div>
          <h1>Investigate</h1>
          <p className="lead">
            Claude walks the trace with read-only tools and writes a cause report. Every factual claim carries a check that Critical Instant
            recomputes from the trace, so a wrong number is marked, not hidden.
          </p>
        </div>
        {!readOnly && !inBrowser && (
          <button className="btn btn-primary" disabled={busy} onClick={start}>
            {busy ? 'Investigating, about a minute…' : 'Run an investigation'}
          </button>
        )}
      </div>
      {err && <ErrorBox error={err} />}
      {list.status === 'loading' && <Loading label="Loading investigations" />}
      {list.status === 'error' && <ErrorBox error={list.error} retry={reload} />}
      {list.status === 'ready' && runs.length === 0 && (
        <section className="card">
          <div className="card-body muted">
            No investigation of this trace yet.
            {inBrowser
              ? ' This in-browser demo holds no API key, so it shows recorded runs: the QNX regression capture and the synthetic regression. Run Critical Instant locally with ANTHROPIC_API_KEY set to start new ones.'
              : readOnly
              ? ' This demo is read-only. Recorded runs are available for the QNX regression capture and the synthetic regression.'
              : ' Run one with the button above, or from a shell: instant investigate <trace.txt>.'}
          </div>
        </section>
      )}
      {runs.length > 1 && (
        <div className="seg" role="group" aria-label="Runs of this trace" style={{ marginBottom: 12 }}>
          {runs.map((r) => (
            <button key={r.id} aria-pressed={r.id === runId} onClick={() => go(`${base}/investigate?run=${r.id}`)}>
              {new Date(r.startedAt).toLocaleString()}
            </button>
          ))}
        </div>
      )}
      {run.status === 'loading' && runId && <Loading label="Loading the run" />}
      {run.status === 'error' && <ErrorBox error={run.error} />}
      {run.status === 'ready' && run.data && <RunView run={run.data} open={open} traceId={id} />}
    </div>
  );
}

function RunView({ run, open, traceId }: { run: InvestigationRun; open: (w: [number, number]) => void; traceId: string }) {
  const r = run.report;
  const count = (k: keyof typeof ICON) => r?.claims.filter((c) => c.verdict.status === k).length ?? 0;
  return (
    <div className="inv">
      <p className="muted inv-meta">
        <ProvBadge p={run.trace.provenance} />
        <span>
          {run.recorded ? 'Recorded run' : 'Live run'}, {run.model}, {new Date(run.startedAt).toLocaleDateString()}. {run.steps.length} tool calls,
          {' '}${run.usage.costUsd.toFixed(2)}.
        </span>
      </p>
      {!r && (
        <section className="card">
          <div className="card-body">
            No report: the run ended with <span className="ledger">{run.stopReason}</span> before Claude submitted one.
          </div>
        </section>
      )}
      {r && (
        <section className="scope inv-report" aria-labelledby="inv-h">
          <h2 id="inv-h" className="inv-h">Report</h2>
          <p className="inv-summary">{r.summary}</p>
          <p className="inv-cause">
            <span className="tag tag-warn">{r.cause.category.replace('_', ' ')}</span> {r.cause.statement}
          </p>
          <p className="muted inv-unchecked">The summary and cause above are Claude’s words and are not checked. The claims below are.</p>
          <div className="inv-tally ledger" aria-label="Claim verdicts">
            <span style={{ color: COLOR.verified }}><Glyph name="ok" size={11} /> {count('verified')} verified</span>
            <span style={{ color: count('contradicted') ? COLOR.contradicted : undefined }} className={count('contradicted') ? undefined : 'muted'}>
              <Glyph name="fail" size={11} /> {count('contradicted')} contradicted
            </span>
            <span className="muted"><Glyph name="info" size={10} /> {count('unverifiable')} not checkable</span>
            {r.correctionRounds > 0 && <span className="muted">after one correction round</span>}
          </div>
          <ol className="claims">
            {r.claims.map((c, i) => {
              const w = claimWindow(c);
              return (
                <li key={i} className={`claim claim-${c.verdict.status}`}>
                  <span className="claim-mark" style={{ color: COLOR[c.verdict.status] }} title={LABEL[c.verdict.status]}>
                    <Glyph name={ICON[c.verdict.status]} size={12} />
                    <span className="sr-only">{LABEL[c.verdict.status]}: </span>
                  </span>
                  <span className="claim-text">
                    <span className={c.verdict.status === 'contradicted' ? 'struck' : undefined}>{c.statement}</span>
                    {c.verdict.status === 'contradicted' && <span className="claim-note">The trace says {actual(c)}</span>}
                    {c.verdict.status === 'unverifiable' && <span className="claim-note">Not checkable: {c.verdict.note}</span>}
                  </span>
                  {w && (
                    <span className="claim-acts">
                      <button className="btn btn-ghost claim-open" onClick={() => open(w)}>Open window</button>
                      {c.verdict.status === 'verified' && (
                        <a className="btn btn-ghost claim-open" href={`#/t/${encodeURIComponent(traceId)}/instant?pick=at:${Math.round(w[0])}`}>See it on the orrery</a>
                      )}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
          {r.interpretation.length > 0 && (
            <>
              <h3 className="ab-sub">Interpretation, not checked</h3>
              <ul className="inv-list">{r.interpretation.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </>
          )}
          {r.next_steps.length > 0 && (
            <>
              <h3 className="ab-sub">Next steps</h3>
              <ul className="inv-list">{r.next_steps.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </>
          )}
        </section>
      )}
      <section className="card" style={{ marginTop: 16 }} aria-labelledby="steps-h">
        <div className="card-head"><h2 id="steps-h">How it got there</h2></div>
        <ol className="card-body inv-steps">
          {run.steps.map((s) => (
            <li key={s.i}>
              <span className="ledger muted inv-step-n">{s.i}</span>
              <span>{TOOL_WORDS[s.tool] ?? s.tool}{!s.ok && <span className="muted"> (error, the model retried)</span>}</span>
              {s.window && (
                <button className="btn btn-ghost claim-open" onClick={() => open(s.window!)}>
                  {fmtNs(s.window[0])} to {fmtNs(s.window[1])}
                </button>
              )}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
