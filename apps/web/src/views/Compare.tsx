import { api } from '../api.ts';
import type { MetricDelta, TraceSummary } from '../api.ts';
import { Empty, ErrorBox, Loading, ProvBadge, fmtNs, go, useAsync } from '../lib.tsx';

const fmtVal = (d: MetricDelta, v: number) => (d.unit === 'ns' ? fmtNs(v) : `${v.toFixed(1)}${d.unit === '%' ? '%' : ''}`);

export function Compare({ traces, q }: { traces: TraceSummary[]; q: URLSearchParams }) {
  const base = q.get('base') ?? traces.find((t) => t.id === 'sample-baseline')?.id ?? traces[1]?.id ?? '';
  const cand = q.get('candidate') ?? traces.find((t) => t.id === 'sample-regression')?.id ?? traces[0]?.id ?? '';
  const [res, retry] = useAsync(() => (base && cand ? api.compare(base, cand) : Promise.resolve(null)), [base, cand]);
  const set = (b: string, c: string) => go(`/compare?base=${encodeURIComponent(b)}&candidate=${encodeURIComponent(c)}`);

  return (
    <div className="page fade-in">
      <div className="page-head">
        <div>
          <h1>Regression gate</h1>
          <p className="lead">Compare a candidate trace against a known-good baseline. Threads are matched by process and thread id, so different PIDs across boots still line up. The same check runs in CI with <span className="ledger">obsidian compare</span>.</p>
        </div>
      </div>
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-body" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
          <label style={{ display: 'grid', gap: 4, fontSize: 12 }} className="muted">
            Baseline
            <select className="select" value={base} onChange={(e) => set(e.target.value, cand)}>
              {traces.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <span aria-hidden className="muted" style={{ paddingBottom: 8 }}>→</span>
          <label style={{ display: 'grid', gap: 4, fontSize: 12 }} className="muted">
            Candidate
            <select className="select" value={cand} onChange={(e) => set(base, e.target.value)}>
              {traces.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <button className="btn btn-ghost" onClick={() => set(cand, base)}>swap</button>
        </div>
      </div>

      {traces.length < 2 && <Empty title="Need two traces">Import a baseline and a candidate trace to compare them.</Empty>}
      {res.status === 'loading' && <Loading label="Comparing" />}
      {res.status === 'error' && <ErrorBox error={res.error} retry={retry} />}
      {res.status === 'ready' && res.data && (() => {
        const { comparison: c, base: b, candidate: k } = res.data;
        const pass = c.verdict === 'pass';
        return (
          <>
            <section className="card" style={{ borderColor: pass ? 'var(--ok)' : 'var(--crit)', marginBottom: 16 }} aria-live="polite">
              <div className="card-body" style={{ display: 'flex', gap: 24, alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ fontSize: 34, fontWeight: 700, letterSpacing: '0.04em', color: pass ? 'var(--ok)' : 'var(--crit)' }} className="ledger">
                  {pass ? '✓ PASS' : '✕ FAIL'}
                </div>
                <div style={{ flex: 1, minWidth: 260 }}>
                  <div style={{ fontWeight: 600 }}>{c.summary}</div>
                  <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
                    Health <span className="ledger">{c.healthScore.baseline}</span> → <span className="ledger" style={{ color: c.healthScore.candidate < c.healthScore.baseline ? 'var(--crit)' : 'var(--ok)' }}>{c.healthScore.candidate}</span> · tolerance 20%
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}><ProvBadge p={b.provenance} /><ProvBadge p={k.provenance} /></div>
              </div>
            </section>

            <div className="grid g-main">
              <section className="card" aria-labelledby="reg-h">
                <div className="card-head"><h2 id="reg-h">Regressions ({c.regressions.length})</h2></div>
                <div className="card-body" style={{ overflowX: 'auto' }}>
                  {c.regressions.length === 0 ? (
                    <p className="muted" style={{ margin: 0 }}>No metric got worse beyond tolerance.</p>
                  ) : (
                    <table>
                      <thead><tr><th>Subject</th><th>Metric</th><th className="num">Baseline</th><th className="num">Candidate</th><th className="num">Change</th></tr></thead>
                      <tbody>
                        {c.regressions.map((d, i) => (
                          <tr key={i}>
                            <td className="ledger">{d.subject}</td>
                            <td>{d.metric}</td>
                            <td className="num">{fmtVal(d, d.baseline)}</td>
                            <td className="num" style={{ color: 'var(--crit)' }}>{fmtVal(d, d.candidate)}</td>
                            <td className="num">{d.ratio ? `${d.ratio.toFixed(2)}×` : 'new'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </section>
              <aside style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <section className="card" aria-labelledby="nf-h">
                  <div className="card-head"><h2 id="nf-h">Finding changes</h2></div>
                  <div className="card-body" style={{ fontSize: 13 }}>
                    {c.newFindings.length + c.resolvedFindings.length === 0 && <p className="muted" style={{ margin: 0 }}>Same warnings and criticals in both traces.</p>}
                    {c.newFindings.map((f, i) => <div key={'n' + i} style={{ marginBottom: 6 }}><span style={{ color: 'var(--crit)' }}>＋ new</span> {f}</div>)}
                    {c.resolvedFindings.map((f, i) => <div key={'r' + i} style={{ marginBottom: 6 }}><span style={{ color: 'var(--ok)' }}>✓ resolved</span> {f}</div>)}
                  </div>
                </section>
                <section className="card" aria-labelledby="ci-h">
                  <div className="card-head"><h2 id="ci-h">Run it in CI</h2></div>
                  <div className="card-body">
                    <div className="code">{`obsidian compare baseline.txt candidate.txt \\
  --tolerance 0.2 -o timing-gate.md
# exit code 1 on regression`}</div>
                  </div>
                </section>
              </aside>
            </div>
          </>
        );
      })()}
    </div>
  );
}
