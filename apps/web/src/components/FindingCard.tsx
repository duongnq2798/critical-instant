import { useState } from 'react';
import type { Finding } from '../api.ts';
import { SevBadge, TraceText, fmtNs, go } from '../lib.tsx';
import { instantHref } from './orreryGeom.ts';

const RULE_LABEL: Record<string, string> = {
  'timing-budget': 'Timing budget',
  'scheduling-latency': 'Scheduling latency',
  'priority-anomaly': 'Priority anomaly',
  starvation: 'Starvation',
  'ipc-blocking': 'Message-passing wait',
  'cpu-saturation': 'CPU saturation',
  'release-jitter': 'Release jitter',
  'interrupt-latency': 'Interrupt time',
};

export function FindingCard({ f, traceId, open: initial = false }: { f: Finding; traceId: string; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  const openWindow = (start: number, end: number | undefined, thread?: string) => {
    const e = end ?? start;
    const padNs = Math.max((e - start) * 1.2, 300_000);
    go(`/t/${encodeURIComponent(traceId)}/timeline?from=${Math.round(start - padNs)}&to=${Math.round(e + padNs)}&hl=${Math.round(start)},${Math.round(e)}${thread ? `&thread=${encodeURIComponent(thread)}` : ''}`);
  };
  const bodyId = `finding-${f.id}`;
  return (
    <article className="finding fade-in" data-sev={f.severity}>
      <button className="finding-head" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((o) => !o)}>
        <SevBadge sev={f.severity} />
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: 'block', fontWeight: 600 }}>{f.title}</span>
          <span className="muted" style={{ fontSize: 12 }}>
            {RULE_LABEL[f.rule] ?? f.rule} · <span className="ledger">{f.id}</span> · {(f.confidence * 100).toFixed(0)}% confidence
          </span>
        </span>
        <span aria-hidden className="muted">{open ? '−' : '+'}</span>
      </button>
      {open && (
        <div className="finding-body" id={bodyId}>
          <p style={{ margin: '12px 0 0', maxWidth: '90ch' }} className="ink2">{f.summary}</p>
          {f.evidence.length > 0 && (
            <div className="evidence">
              <h3 style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 500, marginBottom: 4 }}>Evidence from the trace</h3>
              <ul>
                {f.evidence.map((e, i) => (
                  <li key={i}>
                    <span><TraceText>{e.label}</TraceText></span>
                    <span className="ledger muted" style={{ fontSize: 12 }}>
                      {fmtNs(e.start)}{e.end !== undefined ? ` to ${fmtNs(e.end)}` : ''}{e.value ? ` · ${e.value}` : ''}
                    </span>
                    <span className="evidence-acts">
                      <button className="btn btn-ghost" style={{ height: 26, fontSize: 12 }} onClick={() => openWindow(e.start, e.end, e.thread)}>
                        Open in timeline
                      </button>
                      {f.rule === 'timing-budget' && e.end !== undefined && (
                        <a className="btn btn-ghost" style={{ height: 26, fontSize: 12 }} href={instantHref(traceId, e.start, typeof f.metrics?.span === 'string' ? f.metrics.span : undefined)}>
                          Open this instant
                        </a>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 16, marginTop: 14 }}>
            <div>
              <h3 style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 500 }}>Next steps</h3>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {f.nextSteps.map((s, i) => <li key={i} style={{ marginBottom: 4 }}>{s}</li>)}
              </ul>
            </div>
            <div>
              <h3 style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 500 }}>Why this confidence</h3>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '8px 0 6px' }}>
                <div className="confidence"><i style={{ width: `${f.confidence * 100}%` }} /></div>
                <span className="ledger" style={{ fontSize: 12 }}>{(f.confidence * 100).toFixed(0)}%</span>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>{f.confidenceRationale}</p>
            </div>
          </div>
        </div>
      )}
    </article>
  );
}
