import { useState } from 'react';
import { api } from '../api.ts';
import type { Severity } from '../api.ts';
import { Empty, ErrorBox, Loading, fmtInt, fmtNs, useAsync } from '../lib.tsx';
import { BudgetStrip } from '../components/BudgetStrip.tsx';
import { FindingCard } from '../components/FindingCard.tsx';
import { downloadEvidenceCard } from '../components/evidenceCard.ts';
import { PlainTerm } from '../components/PlainTerm.tsx';
import { healthNote } from '../components/healthNote.ts';

/** "instant-demo/control [794651:3]" -> "instant-demo/control"; the full label stays in the row's tooltip. */
const shortLabel = (l: string) => l.replace(/\s*\[\d+:\d+\]$/, '');
/** A chain's thread names; pool threads share a name, so add each thread id when another chain would read the same. */
const chainName = (labels: string[], all: { labels: string[] }[]) => {
  const short = labels.map(shortLabel).join(' → ');
  const twin = all.filter((c) => c.labels.map(shortLabel).join(' → ') === short).length > 1;
  return twin ? labels.map((l) => l.replace(/\s*\[\d+:(\d+)\]$/, ' #$1')).join(' → ') : short;
};

function healthTone(h: number) {
  return h >= 85 ? 'var(--ok)' : h >= 60 ? 'var(--warn)' : 'var(--crit)';
}

export function Overview({ id }: { id: string }) {
  const [t, retry] = useAsync(() => api.trace(id), [id]);
  const [spans] = useAsync(() => api.spans(id), [id]);
  const [sev, setSev] = useState<Severity | 'all'>('all');
  const [cardBusy, setCardBusy] = useState(false);

  if (t.status === 'loading') return <div className="page"><Loading label="Analyzing trace" /></div>;
  if (t.status === 'error') return <div className="page"><ErrorBox error={t.error} retry={retry} /></div>;
  const a = t.data.analysis;
  const counts = { critical: 0, warning: 0, info: 0 } as Record<Severity, number>;
  for (const f of a.findings) counts[f.severity]++;
  const shown = a.findings.filter((f) => sev === 'all' || f.severity === sev);
  // Findings about the program that declared the budgets come first; the rest (QNX's own services, the trace
  // logger, gaps where the VM was paused) is real but rarely what a developer came for, so it starts folded.
  const pidOf = (k: string) => k.split(':')[0];
  const appPids = new Set(a.spans.filter((s) => s.budgetNs).map((s) => pidOf(s.thread)));
  const appName = (() => {
    const t = a.threads.find((x) => appPids.has(pidOf(x.key)));
    return t ? shortLabel(t.label).split('/')[0] : null;
  })();
  const isApp = (f: (typeof shown)[number]) => f.subjects.some((k) => appPids.has(pidOf(k)));
  const mine = appPids.size ? shown.filter(isApp) : shown;
  const rest = appPids.size ? shown.filter((f) => !isApp(f)) : [];
  const budgeted = a.spans.find((s) => s.budgetNs);
  // The engine names the worst miss it could observe when the worst one sits in a silent gap.
  const worstObserved = a.findings.find((f) => f.rule === 'timing-budget' && f.subjects[0] === budgeted?.thread)?.metrics?.worstObservedNs as number | undefined;

  const download = async () => {
    const md = await api.report(id);
    const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
    const el = document.createElement('a');
    el.href = url;
    el.download = `instant-report-${id}.md`;
    el.click();
    URL.revokeObjectURL(url);
  };
  const card = async () => {
    setCardBusy(true);
    try {
      const link = `${location.origin}${location.pathname}#/t/${encodeURIComponent(id)}/overview`;
      const scene = await api.instant(id).catch(() => null);
      await downloadEvidenceCard({ id, name: t.data.name, provenance: t.data.provenance, durationNs: t.data.durationNs, silentNs: t.data.silentNs, analysis: a, spans: spans.status === 'ready' ? spans.data : null, link, scene });
    } finally {
      setCardBusy(false);
    }
  };

  return (
    <div className="page fade-in">
      <div className="page-head">
        <div>
          {/* keep "·" with the word before it, so a wrapped title never starts a line with it */}
          <h1>{t.data.name.replace(/ · /g, '\u00a0· ')}</h1>
          <p className="lead">{a.meta.note ?? `${a.meta.sysname ?? 'QNX'} trace · ${a.meta.cpuCount} CPUs`}</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <a className="btn" href={`#/t/${encodeURIComponent(id)}/timeline`} style={{ textDecoration: 'none' }}>Open timeline</a>
          <button className="btn" onClick={card} disabled={cardBusy} title="A 1200×630 PNG of this verdict, for a chat, issue or pull request">{cardBusy ? 'Drawing…' : 'Evidence card'}</button>
          <button className="btn btn-primary" onClick={download}>Export evidence report</button>
        </div>
      </div>

      <div className="grid g-4" style={{ marginBottom: 16 }}>
        <div className="card kpi" data-tone={a.healthScore >= 85 ? 'ok' : a.healthScore >= 60 ? 'warn' : 'crit'}>
          <div className="kpi-label"><PlainTerm t="health">Timing health</PlainTerm></div>
          <div className="kpi-value" style={{ color: healthTone(a.healthScore) }}>{a.healthScore}<span className="muted" style={{ fontSize: 16 }}>/100</span></div>
          <div className="kpi-sub">{counts.critical} critical · {counts.warning} warning · {counts.info} info</div>
          <div className="kpi-sub kpi-note">{healthNote(a.findings, appName ? { name: appName, count: a.findings.filter(isApp).length } : undefined)}</div>
        </div>
        <div className="card kpi" data-tone={!budgeted ? undefined : budgeted.stats.max > (budgeted.budgetNs ?? Infinity) ? 'crit' : 'ok'}>
          <div className="kpi-label">Worst {budgeted?.name ?? 'span'}</div>
          <div className="kpi-value" style={{ color: budgeted && budgeted.stats.max > (budgeted.budgetNs ?? Infinity) ? 'var(--crit)' : 'var(--ink)' }}>
            {budgeted ? fmtNs(budgeted.stats.max) : '—'}
          </div>
          <div className="kpi-sub">
            {budgeted ? `p99 ${fmtNs(budgeted.stats.p99)} · budget ${fmtNs(budgeted.budgetNs!)}` : 'no probe spans in this trace'}
            {worstObserved != null && budgeted && worstObserved < budgeted.stats.max && <> · mostly unobserved; worst observed {fmtNs(worstObserved)}</>}
          </div>
        </div>
        <div className="card kpi" data-tone={!budgeted ? undefined : budgeted.violations > 0 ? 'warn' : 'ok'}>
          <div className="kpi-label">Budget misses</div>
          <div className="kpi-value">{budgeted ? fmtInt(budgeted.violations) : '—'}</div>
          <div className="kpi-sub">{budgeted ? `${(budgeted.violationRate * 100).toFixed(1)}% of ${fmtInt(budgeted.stats.count)} runs` : 'add probes to declare budgets'}</div>
        </div>
        <div className="card kpi">
          <div className="kpi-label">Captured</div>
          <div className="kpi-value">{fmtNs(a.meta.durationNs)}</div>
          <div className="kpi-sub ledger">{fmtInt(a.meta.eventCount)} events · {a.meta.threadCount} threads · {a.meta.cpuCount} CPU</div>
        </div>
      </div>

      <div className="grid g-main">
        <section aria-labelledby="findings-h">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
            <h2 id="findings-h">Findings</h2>
            <div role="group" aria-label="Filter by severity" style={{ display: 'flex', gap: 4 }}>
              {(['all', 'critical', 'warning', 'info'] as const).map((s) => (
                <button key={s} className="btn" aria-pressed={sev === s} style={{ height: 28, fontSize: 12, background: sev === s ? 'var(--surface-3)' : undefined, borderColor: sev === s ? 'var(--accent)' : undefined }} onClick={() => setSev(s)}>
                  {s}{s !== 'all' ? ` ${counts[s]}` : ''}
                </button>
              ))}
            </div>
          </div>
          {shown.length === 0 ? (
            <Empty title={a.findings.length ? 'Nothing at this severity' : 'No findings above thresholds'}>
              {a.findings.length ? 'Try another filter.' : 'Every rule ran and nothing crossed its threshold. That is a result, not a missing one.'}
            </Empty>
          ) : (
            <>
              {appName && <h3 className="find-group">In your program, <span className="ledger">{appName}</span> <span className="muted">· {mine.length}</span></h3>}
              {mine.length === 0 && appName && <p className="muted" style={{ fontSize: 13 }}>Nothing about {appName} at this severity.</p>}
              {mine.map((f, i) => <FindingCard key={f.id} f={f} traceId={id} open={i === 0 && f.severity === 'critical'} />)}
              {rest.length > 0 && (
                <details className="find-rest">
                  <summary>
                    <span className="find-group">System and VM <span className="muted">· {rest.length}</span></span>
                    <span className="muted find-rest-d">QNX's own services, the trace logger, and time the virtual machine was paused</span>
                  </summary>
                  {rest.map((f) => <FindingCard key={f.id} f={f} traceId={id} open={false} />)}
                </details>
              )}
            </>
          )}
        </section>

        <aside style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          <section className="card" aria-labelledby="bl-h">
            <div className="card-head"><h2 id="bl-h">Budget line</h2></div>
            <div className="card-body">
              {spans.status === 'ready' && spans.data.groups.length > 0 && <BudgetStrip traceId={id} data={spans.data} height={120} />}
              {spans.status === 'ready' && spans.data.groups.length === 0 && (
                <Empty title="No probe spans">Wrap a deadline-bound code path with INSTANT_BEGIN / INSTANT_END from instant_probe.h to get a budget line.</Empty>
              )}
              {spans.status === 'error' && <ErrorBox error={spans.error} />}
            </div>
          </section>

          <section className="card" aria-labelledby="cpu-h">
            <div className="card-head"><h2 id="cpu-h">CPU load</h2><span className="muted" style={{ fontSize: 12 }}>avg · peak 10 ms window</span></div>
            <div className="card-body">
              {a.cpus.map((c) => (
                <div key={c.cpu} style={{ marginBottom: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                    <span className="ledger">CPU {c.cpu}</span>
                    <span className="ledger ink2">{c.busyPct.toFixed(1)}% · peak {c.peakWindowPct.toFixed(0)}%</span>
                  </div>
                  <div style={{ position: 'relative', height: 8, background: 'var(--surface-3)', borderRadius: 4, marginTop: 4 }}>
                    <div style={{ width: `${c.busyPct}%`, height: '100%', background: 'var(--accent)', borderRadius: 4 }} />
                    <div title="peak window" style={{ position: 'absolute', left: `calc(${c.peakWindowPct}% - 1px)`, top: -3, width: 2, height: 14, background: c.peakWindowPct >= 95 ? 'var(--crit)' : 'var(--warn)' }} />
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="card" aria-labelledby="ipc-h">
            <div className="card-head"><h2 id="ipc-h">Message passing</h2><span className="muted" style={{ fontSize: 12 }}>client → server · round trip</span></div>
            <div className="card-body" style={{ paddingTop: 6 }}>
              {(a.ipc ?? []).length > 0 ? (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {(a.ipc ?? []).slice(0, 6).map((p) => (
                    <li
                      key={p.client + p.server}
                      title={`${p.clientLabel} → ${p.serverLabel}: p50 ${fmtNs(p.roundTrip.p50)}, max ${fmtNs(p.roundTrip.max)}, send→receive p99 ${fmtNs(p.queue.p99)}${p.errors ? `, ${p.errors} MsgError` : ''}`}
                      style={{ padding: '7px 0', borderTop: '1px solid var(--line)', fontSize: 12, overflowWrap: 'anywhere' }}
                    >
                      <div className="ledger">{shortLabel(p.clientLabel)}</div>
                      <div className="ledger ink2">→ {shortLabel(p.serverLabel)}</div>
                      <div className="ledger muted" style={{ marginTop: 2 }}>
                        {fmtInt(p.count)} msg · {p.roundTrip.count ? <>p99 <span className="ink2">{fmtNs(p.roundTrip.p99)}</span></> : 'no reply in trace'}
                      </div>
                    </li>
                  ))}
                  {(a.ipcChains ?? []).length > 0 && (
                    <li style={{ padding: '9px 0 2px', borderTop: '1px solid var(--line)' }}>
                      <div className="muted" style={{ fontSize: 11, marginBottom: 4, letterSpacing: '0.02em' }}>Multi-hop chains · a server calling its own server</div>
                      {(a.ipcChains ?? []).slice(0, 3).map((c) => (
                        <div
                          key={c.path.join('>')}
                          title={`${c.labels.join(' → ')}\nround trip p99 per hop: ${c.hops.map((h) => (h.count ? fmtNs(h.p99) : 'not observed')).join(' → ')}`}
                          style={{ padding: '4px 0', fontSize: 12, overflowWrap: 'anywhere' }}
                        >
                          <div className="ledger">{chainName(c.labels, a.ipcChains ?? [])}</div>
                          <div className="ledger muted" style={{ marginTop: 2 }}>
                            {fmtInt(c.count)}× · {c.nestedShare === null ? 'not fully observed' : <>hop 2 = <span className="ink2">{Math.round(c.nestedShare * 100)}%</span> of round trip</>}
                          </div>
                        </div>
                      ))}
                    </li>
                  )}
                </ul>
              ) : a.ipc === undefined ? (
                <p className="muted" style={{ fontSize: 13, margin: 0 }}>This analysis was saved by an older version, before message pairing. Add the trace again to pair each client with its server.</p>
              ) : (
                <p className="muted" style={{ fontSize: 13, margin: 0 }}>No COMM events in this trace. Capture with the COMM class to pair each client with its server exactly.</p>
              )}
            </div>
          </section>

          <section className="card" aria-labelledby="irq-h">
            <div className="card-head"><h2 id="irq-h">Interrupts &amp; kernel calls</h2></div>
            <div className="card-body" style={{ paddingTop: 6 }}>
              <table>
                <thead><tr><th>Source</th><th className="num">count</th><th className="num">p99</th><th className="num">max</th></tr></thead>
                <tbody>
                  {a.interrupts.slice(0, 4).map((i) => (
                    <tr key={'i' + i.vector}><td className="ledger">IRQ {i.vector}</td><td className="num">{fmtInt(i.count)}</td><td className="num">{fmtNs(i.duration.p99)}</td><td className="num">{fmtNs(i.duration.max)}</td></tr>
                  ))}
                  {a.kernelCalls.slice(0, 5).map((k) => (
                    <tr key={'k' + k.call}><td className="ledger">{k.call}</td><td className="num">{fmtInt(k.count)}</td><td className="num">{fmtNs(k.duration.p99)}</td><td className="num">{fmtNs(k.duration.max)}</td></tr>
                  ))}
                  {a.interrupts.length + a.kernelCalls.length === 0 && <tr><td colSpan={4} className="muted">No INT_ENTR / KER_CALL events in this trace.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>

          {(a.assumptions.length > 0 || a.diagnostics.some((d) => d.level !== 'info')) && (
            <section className="card" aria-labelledby="asm-h">
              <div className="card-head"><h2 id="asm-h">Assumptions &amp; parser notes</h2></div>
              <div className="card-body">
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }} className="ink2">
                  {a.assumptions.map((s, i) => <li key={'a' + i}>{s}</li>)}
                  {a.diagnostics.filter((d) => d.level !== 'info').map((d, i) => <li key={'d' + i}>{d.message}{d.line ? <span className="ledger muted"> (line {d.line})</span> : null}</li>)}
                </ul>
              </div>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
