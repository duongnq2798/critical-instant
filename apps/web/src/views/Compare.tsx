import { api } from '../api.ts';
import type { ChainDelta, ChainHopDelta, MetricDelta, SpanInstances, Stats, TraceSummary } from '../api.ts';
import { BudgetStrip, budgetScale } from '../components/BudgetStrip.tsx';
import { Empty, ErrorBox, Glyph, Loading, ProvBadge, fmtInt, fmtNs, go, useAsync } from '../lib.tsx';
import { Orrery } from '../components/Orrery.tsx';
import { skyDur, skyMaxUs, skyScaleWords, threadName } from '../components/orreryGeom.ts';

const fmtVal = (d: MetricDelta, v: number) => (d.unit === 'ns' ? fmtNs(v) : `${v.toFixed(1)}${d.unit === '%' ? '%' : ''}`);

export function Compare({ traces, q }: { traces: TraceSummary[]; q: URLSearchParams }) {
  const base = q.get('base') ?? (traces.find((t) => t.id === 'qnx-baseline') ?? traces.find((t) => t.id === 'sample-baseline'))?.id ?? traces[1]?.id ?? '';
  const cand = q.get('candidate') ?? (traces.find((t) => t.id === 'qnx-regression') ?? traces.find((t) => t.id === 'sample-regression'))?.id ?? traces[0]?.id ?? '';
  const [res, retry] = useAsync(() => (base && cand ? api.compare(base, cand) : Promise.resolve(null)), [base, cand]);
  const [lines] = useAsync(() => (base && cand ? Promise.all([api.spans(base), api.spans(cand)]) : Promise.resolve(null)), [base, cand]);
  const set = (b: string, c: string) => go(`/compare?base=${encodeURIComponent(b)}&candidate=${encodeURIComponent(c)}`);

  return (
    <div className="page fade-in">
      <div className="page-head">
        <div>
          <h1>Regression gate</h1>
          <p className="lead">Compare a candidate trace against a known-good baseline. Threads are matched by process and thread id, so different PIDs across boots still line up. The same check runs in CI with <span className="ledger">instant compare</span>.</p>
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
          <span aria-hidden className="muted" style={{ paddingBottom: 10 }}><Glyph name="arrow" size={14} /></span>
          <label style={{ display: 'grid', gap: 4, fontSize: 12 }} className="muted">
            Candidate
            <select className="select" value={cand} onChange={(e) => set(base, e.target.value)}>
              {traces.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <button className="btn btn-ghost" onClick={() => set(cand, base)}>Swap</button>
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
                <div className={`stamp ${pass ? 'stamp-pass' : 'stamp-fail'}`}>
                  <Glyph name={pass ? 'ok' : 'fail'} size={24} />
                  <span>{pass ? 'Pass' : 'Fail'}</span>
                </div>
                <div style={{ flex: 1, minWidth: 240 }}>
                  <div style={{ fontWeight: 600 }}>
                    {pass
                      ? 'No timing metric got worse beyond the 20% tolerance.'
                      : `${c.regressions.length} timing ${c.regressions.length === 1 ? 'metric' : 'metrics'} got worse beyond the 20% tolerance.`}
                  </div>
                  <div className="ink2" style={{ fontSize: 13, marginTop: 4 }}>
                    <span className="ledger">instant compare</span> gives the same verdict and exits with code {pass ? 0 : 1}.
                  </div>
                  {c.healthScore.baseline !== c.healthScore.candidate && <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
                    Health <span className="ledger">{c.healthScore.baseline}</span> to <span className="ledger" style={{ color: c.healthScore.candidate < c.healthScore.baseline ? 'var(--crit)' : 'var(--ok)' }}>{c.healthScore.candidate}</span>
                  </div>}
                </div>
                <div style={{ display: 'flex', gap: 6 }}><ProvBadge p={b.provenance} /><ProvBadge p={k.provenance} /></div>
              </div>
            </section>
            <Skies base={base} cand={cand} />

            {lines.status === 'ready' && lines.data && <GateLines a={lines.data[0]} b={lines.data[1]} ids={[b.id, k.id]} />}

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
              <aside style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0, overflowWrap: 'anywhere' }}>
                <section className="card" aria-labelledby="nf-h">
                  <div className="card-head"><h2 id="nf-h">Finding changes</h2></div>
                  <div className="card-body" style={{ fontSize: 13 }}>
                    {c.newFindings.length + c.resolvedFindings.length === 0 && <p className="muted" style={{ margin: 0 }}>Same warnings and criticals in both traces.</p>}
                    {c.newFindings.map((f, i) => <div key={'n' + i} style={{ marginBottom: 6 }}><span style={{ color: 'var(--crit)' }}><Glyph name="miss" size={9} /> New</span> {f}</div>)}
                    {c.resolvedFindings.map((f, i) => <div key={'r' + i} style={{ marginBottom: 6 }}><span style={{ color: 'var(--ok)' }}><Glyph name="ok" size={10} /> Resolved</span> {f}</div>)}
                  </div>
                </section>
                <section className="card" aria-labelledby="ci-h">
                  <div className="card-head"><h2 id="ci-h">Run it in CI</h2></div>
                  <div className="card-body">
                    <div className="code">{`instant compare baseline.txt candidate.txt \\
  --tolerance 0.2 -o timing-gate.md
# exit code 1 on regression`}</div>
                  </div>
                </section>
              </aside>
            </div>
            {c.chains && c.chains.length > 0 && <ChainChanges chains={c.chains} gated={!!c.chainsGated} />}
          </>
        );
      })()}
    </div>
  );
}

/** Baseline over candidate, on one shared scale, so the change in misses is visible at a glance. */
function GateLines({ a, b, ids }: { a: SpanInstances; b: SpanInstances; ids: [string, string] }) {
  const name = (a.groups.find((g) => g.budgetNs) ?? a.groups[0])?.name;
  const nameB = (b.groups.find((g) => g.budgetNs) ?? b.groups[0])?.name;
  if (!name || name !== nameB) return null;
  const scale = Math.max(budgetScale(a), budgetScale(b));
  return (
    <section className="card" aria-labelledby="gl-h" style={{ marginBottom: 16 }}>
      <div className="card-head"><h2 id="gl-h">Budget line, before and after: <span className="ledger">{name}</span></h2></div>
      <div className="card-body" style={{ display: 'grid', gap: 14 }}>
        <div><div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>Baseline</div><BudgetStrip traceId={ids[0]} data={a} height={96} compact scaleMax={scale} /></div>
        <div><div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>Candidate</div><BudgetStrip traceId={ids[1]} data={b} height={96} compact scaleMax={scale} /></div>
      </div>
    </section>
  );
}

const hopCell = (s: Stats | null) => (s && s.count ? <>{fmtNs(s.p99)} <span className="muted">({s.count})</span></> : <span className="muted">-</span>);

function HopChange({ h, gated }: { h: ChainHopDelta; gated: boolean }) {
  if (!h.delta) return <span className="muted">{h.baseline?.count && h.candidate?.count ? 'too few exchanges' : '-'}</span>;
  const r = h.delta.ratio !== null ? `${h.delta.ratio.toFixed(2)}× ` : '';
  if (h.delta.regression) return <span style={{ color: gated ? 'var(--crit)' : 'var(--warn)' }}><Glyph name={gated ? 'miss' : 'warn'} size={10} /> {r}worse{gated ? '' : ', not gated'}</span>;
  if (h.delta.improvement) return <span style={{ color: 'var(--ok)' }}><Glyph name="ok" size={10} /> {r}better</span>;
  return <span className="ink2">{r}within tolerance</span>;
}

/** Multi-hop chains matched across the two runs; a hop is compared only with 20+ exchanges on both sides. */
function ChainChanges({ chains, gated }: { chains: ChainDelta[]; gated: boolean }) {
  return (
    <section className="card" aria-labelledby="ch-h" style={{ marginTop: 16 }}>
      <div className="card-head"><h2 id="ch-h">Multi-hop message chains</h2></div>
      <div className="card-body" style={{ overflowX: 'auto' }}>
        <p className="ink2" style={{ margin: '0 0 12px', fontSize: 13, maxWidth: '72ch' }}>
          {gated ? 'Chain hops count toward the verdict (--gate-chains).' : <>Shown for review, not part of the verdict. Add <span className="ledger" style={{ whiteSpace: 'nowrap' }}>--gate-chains</span> to gate them.</>} A hop is compared only when both runs have at least 20 fully observed exchanges on it. Servers are matched by name, since their pids change between boots.
        </p>
        <table>
          <thead><tr><th>Chain and hop</th><th className="num">Baseline p99 (n)</th><th className="num">Candidate p99 (n)</th><th>Change</th></tr></thead>
          {chains.map((ch) => (
            <tbody key={ch.chain}>
              <tr>
                <td colSpan={4} className="ledger" style={{ fontWeight: 500, paddingTop: 14 }}>
                  {ch.chain.split(' -> ').join(' → ')}{' '}
                  <span className="muted" style={{ fontWeight: 400 }}>{ch.status === 'matched' ? `· ${ch.baselineCount} → ${ch.candidateCount} exchanges` : ch.status === 'new' ? '· new in candidate' : '· not in candidate'}</span>
                </td>
              </tr>
              {ch.hops.map((h, i) => (
                <tr key={i}>
                  <td className="ledger muted" style={{ paddingLeft: 20 }}>hop {i + 1}: {h.hop.split(' -> ').map((p) => p.split('/').pop()).join(' → ')}</td>
                  <td className="num">{hopCell(h.baseline)}</td>
                  <td className="num">{hopCell(h.candidate)}</td>
                  <td><HopChange h={h} gated={gated} /></td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </section>
  );
}

/**
 * Two skies: every run of the gated span in the baseline and in the candidate, drawn the same way.
 * Threads with no counterpart in the baseline are red stars, and they can only appear on the right.
 */
function Skies({ base, cand }: { base: string; cand: string }) {
  const [c] = useAsync(() => api.instant(cand, { base }), [base, cand]);
  const span = c.status === 'ready' ? c.data?.span.name ?? undefined : undefined;
  const [b] = useAsync(() => (span ? api.instant(base, { span }).catch(() => null) : Promise.resolve(null)), [base, span]);
  if (c.status !== 'ready' || !c.data || !c.data.sky.length || b.status !== 'ready' || !b.data) return null;
  const fresh = c.data.threads.filter((t) => t.inBaseline === false).map((t) => threadName(c.data!.threads, t.key));
  // one outer edge for both, so the same distance from the centre is the same duration on the left and the right
  const maxUs = Math.max(skyMaxUs(b.data), skyMaxUs(c.data));
  return (
    <section className="skies" aria-labelledby="skies-h">
      <h2 id="skies-h">
        Two skies: <span className="ledger">{c.data.span.name}</span>
      </h2>
      <p className="muted skies-lead">Each dot is one run, placed by when it started (around) and how long it took (outward, {skyScaleWords(c.data, maxUs)}; both skies share this scale).</p>
      <ul className="skies-key" aria-label="Key">
        <li><i className="k-dot" aria-hidden="true" /> a run within the budget</li>
        <li><i className="k-dot is-over" aria-hidden="true" /> a run over the budget</li>
        {c.data.span.budgetNs != null && <li><i className="k-ring" aria-hidden="true" /> the budget, {skyDur(c.data.span.budgetNs / 1000)}</li>}
        <li><i className="k-gap" aria-hidden="true" /> no events on any CPU (not observed)</li>
      </ul>
      <div className="skies-row">
        <figure>
          <div className="orr-stage">
            <Orrery scene={b.data} x={0} mode="sky" skyMaxUs={maxUs} title={`Baseline: ${b.data.totals.misses} of ${b.data.totals.instances} runs missed`} />
          </div>
          <figcaption>
            Baseline · {fmtInt(b.data.totals.misses)} of {fmtInt(b.data.totals.instances)} runs missed
          </figcaption>
        </figure>
        <figure>
          <div className="orr-stage">
            <Orrery scene={c.data} x={0} mode="sky" skyMaxUs={maxUs} title={`Candidate: ${c.data.totals.misses} of ${c.data.totals.instances} runs missed`} />
          </div>
          <figcaption>
            Candidate · {fmtInt(c.data.totals.misses)} of {fmtInt(c.data.totals.instances)} runs missed
            {fresh.length > 0 && <span className="is-crit"> · new: {fresh.join(', ')}</span>}
          </figcaption>
        </figure>
      </div>
    </section>
  );
}
