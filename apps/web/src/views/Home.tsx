import { api } from '../api.ts';
import type { TraceSummary } from '../api.ts';
import type { Async } from '../lib.tsx';
import { ErrorBox, Skeleton, useAsync } from '../lib.tsx';
import { BudgetStrip } from '../components/BudgetStrip.tsx';

export function Home({ traces }: { traces: Async<TraceSummary[]> }) {
  const demo = traces.status === 'ready' ? traces.data.find((t) => t.id === 'sample-regression') ?? traces.data[0] : undefined;
  const [spans] = useAsync(() => (demo ? api.spans(demo.id) : Promise.resolve(null)), [demo?.id]);
  const [detail] = useAsync(() => (demo ? api.trace(demo.id) : Promise.resolve(null)), [demo?.id]);
  const top = detail.status === 'ready' ? detail.data?.analysis.findings[0] : undefined;

  return (
    <div className="page" style={{ maxWidth: 1180 }}>
      <section style={{ padding: '40px 0 28px' }}>
        <div className="ledger muted" style={{ fontSize: 12, letterSpacing: '0.12em', marginBottom: 14 }}>
          QNX 8.0 · KERNEL TRACE INTELLIGENCE
        </div>
        <h1 style={{ fontSize: 'clamp(30px, 4.4vw, 52px)', lineHeight: 1.06, letterSpacing: '-0.02em', fontWeight: 600, maxWidth: '18ch' }}>
          Which thread broke your deadline?
        </h1>
        <p className="lead" style={{ fontSize: 17, marginTop: 16 }}>
          Critical Instant reads QNX kernel traces and answers it with evidence: every timing budget miss, the exact window it happened in, and the threads that held the CPU instead.
          Deterministic analysis, no guessing. It runs on your machine and needs nothing from the cloud.
        </p>
        <div style={{ display: 'flex', gap: 10, marginTop: 22, flexWrap: 'wrap' }}>
          {demo && (
            <a className="btn btn-primary" href={`#/t/${encodeURIComponent(demo.id)}/overview`} style={{ textDecoration: 'none' }}>
              Open the regression demo
            </a>
          )}
          <a className="btn" href="#/traces" style={{ textDecoration: 'none' }}>Import your trace</a>
          <a className="btn btn-ghost" href="#/capture" style={{ textDecoration: 'none' }}>How to capture on QNX →</a>
        </div>
      </section>

      <section className="card" aria-labelledby="live-proof">
        <div className="card-head">
          <h2 id="live-proof">The budget line</h2>
          <span className="badge b-synthetic" title="Simulated by Critical Instant — not captured on a QNX target">
            <span aria-hidden>◇</span>synthetic demo trace
          </span>
        </div>
        <div className="card-body">
          <p className="muted" style={{ marginTop: 0, maxWidth: '80ch' }}>
            Each bar is one run of a 1 kHz motor-control loop, measured between two probe markers in the kernel trace. The amber line is its 400 µs budget.
            Red bars are misses — click one to see who was on the CPUs.
          </p>
          {traces.status === 'error' && <ErrorBox error={traces.error} />}
          {spans.status === 'loading' && <Skeleton h={150} />}
          {spans.status === 'error' && <ErrorBox error={spans.error} />}
          {spans.status === 'ready' && spans.data && demo && <BudgetStrip traceId={demo.id} data={spans.data} />}
          {top && (
            <div style={{ marginTop: 16, padding: 14, borderRadius: 10, background: 'var(--surface-2)', border: '1px solid var(--line)' }}>
              <div className="muted" style={{ fontSize: 12 }}>Top finding, computed from the same trace</div>
              <div style={{ fontWeight: 600, marginTop: 4 }}>{top.title}</div>
              <div className="ink2" style={{ fontSize: 13, marginTop: 4 }}>{top.summary}</div>
            </div>
          )}
        </div>
      </section>

      <section className="grid g-4" style={{ marginTop: 16 }} aria-label="How it works">
        {[
          ['1 · Instrument', 'Add INSTANT_BEGIN / INSTANT_END probes (one header, TraceEvent user events) around the code with a deadline.'],
          ['2 · Capture', 'tracelogger + traceprinter on the QNX 8.0 target. Any existing trace works too.'],
          ['3 · Explain', 'Budgets, READY latency, IPC waits, interrupts and saturation — each finding cites trace windows.'],
          ['4 · Gate', '`instant compare` fails CI when a change makes timing worse. Same engine in CLI, API and MCP.'],
        ].map(([t, d]) => (
          <div key={t} className="card kpi">
            <h3 className="ledger" style={{ fontSize: 12, color: 'var(--accent)' }}>{t}</h3>
            <p className="ink2" style={{ margin: '8px 0 0', fontSize: 13 }}>{d}</p>
          </div>
        ))}
      </section>
    </div>
  );
}
