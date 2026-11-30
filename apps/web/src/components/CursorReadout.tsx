import { useMemo } from 'react';
import type { TimelineData } from '../api.ts';
import { TraceText, fmtAt, fmtNs } from '../lib.tsx';

export type Cursors = [number, number];

interface Row { key: string; label: string; prio: number | null; run: number; ready: number; ipc: number; other: number }
export interface CursorStats {
  a: number; b: number; d: number;
  rows: Row[];
  cpus: { cpu: number; busy: number; top: { label: string; ns: number }[] }[];
  unobserved: number;
  /** part of [a, b] lies outside the loaded window, so the numbers cover less than B − A */
  partial: boolean;
}

/** Time each thread spent in each state between the cursors, from the loaded THREAD segments. */
export function useCursorStats(data: TimelineData | null, cur: Cursors | null, focus: string | null): CursorStats | null {
  return useMemo(() => {
    if (!data || !cur) return null;
    const a = Math.min(cur[0], cur[1]);
    const b = Math.max(cur[0], cur[1]);
    const d = b - a;
    if (d <= 0) return null;
    const ov = (s: number, e: number) => Math.max(0, Math.min(e, b) - Math.max(s, a));
    const label = new Map(data.lanes.map((l) => [l.key, l.label]));
    const rows: Row[] = [];
    for (const ln of data.lanes) {
      const r: Row = { key: ln.key, label: ln.label, prio: ln.prio, run: 0, ready: 0, ipc: 0, other: 0 };
      for (const [s, e, st] of ln.segs) {
        if (e <= a) continue;
        if (s >= b) break;
        const o = ov(s, e);
        if (st === 'RUNNING') r.run += o;
        else if (st === 'READY') r.ready += o;
        else if (st === 'SEND' || st === 'REPLY') r.ipc += o;
        else r.other += o;
      }
      // Leave out the kernel idle threads and threads that sat message-blocked for the whole range
      // (e.g. shells waiting on a terminal): neither competed for a CPU here.
      const idleThread = ln.prio === 0 && /idle/.test(ln.label);
      const parked = r.run + r.ready === 0 && r.ipc >= 0.99 * d;
      if (r.run + r.ready + r.ipc > 0 && !idleThread && !parked) rows.push(r);
    }
    rows.sort((p, q) => Number(q.key === focus) - Number(p.key === focus) || q.run + q.ready - (p.run + p.ready) || q.ipc - p.ipc);
    const cpus = data.cpus.map((c) => {
      const by = new Map<string, number>();
      let busy = 0;
      for (const [s, e, k] of c.segs) {
        const o = ov(s, e);
        if (!o) continue;
        busy += o;
        by.set(k, (by.get(k) ?? 0) + o);
      }
      const top = [...by].sort((p, q) => q[1] - p[1]).slice(0, 3).map(([k, ns]) => ({ label: label.get(k) ?? k, ns }));
      return { cpu: c.cpu, busy, top };
    });
    const unobserved = data.gaps.reduce((t, [s, e]) => t + ov(s, e), 0);
    return { a, b, d, rows, cpus, unobserved, partial: a < data.start || b > data.end };
  }, [data, cur, focus]);
}

const pct = (x: number, d: number) => `${Math.round((100 * x) / d)}%`;

export function CursorReadout({ cur, resolution, stats, onZoom, onClear, colors }: { cur: Cursors; resolution: number; stats: CursorStats | null; onZoom: () => void; onClear: () => void; colors: Record<string, string> }) {
  const shown = stats?.rows.slice(0, 10) ?? [];
  return (
    <section className="ab" aria-labelledby="ab-h">
      <header className="ab-head">
        <h2 id="ab-h" className="sr-only">Between the cursors</h2>
        <dl className="ab-vals" aria-live="polite">
          <div><dt>A</dt><dd className="ledger">{fmtAt(cur[0], resolution)}</dd></div>
          <div><dt>B</dt><dd className="ledger">{fmtAt(cur[1], resolution)}</dd></div>
          <div className="ab-delta"><dt>B {'−'} A</dt><dd className="ledger">{fmtNs(Math.abs(cur[1] - cur[0]))}</dd></div>
          {stats && stats.unobserved > 0 && (
            <div><dt>Unobserved</dt><dd className="ledger">{fmtNs(stats.unobserved)} <span className="muted">({pct(stats.unobserved, stats.d)})</span></dd></div>
          )}
        </dl>
        <div style={{ display: 'flex', gap: 6 }}>
          <button className="btn" onClick={onZoom}>Zoom to A{'–'}B</button>
          <button className="btn btn-ghost" onClick={onClear}>Remove cursors</button>
        </div>
      </header>
      {stats?.partial && <p className="muted ab-note">Part of this range is outside the loaded window. Zoom out to include both cursors for complete numbers.</p>}
      {stats && stats.unobserved > stats.d * 0.5 && (
        <p className="muted ab-note">Most of this range has no trace events on any CPU, so the states below cover only the observed part.</p>
      )}
      {stats && (
        <div className="ab-grid">
          <div style={{ minWidth: 0, overflowX: 'auto' }}>
            <table className="ab-table">
              <thead>
                <tr>
                  <th>Thread</th>
                  <th className="num">RUNNING</th>
                  <th className="num">READY</th>
                  <th className="num">SEND/REPLY</th>
                  <th aria-hidden style={{ width: 132 }} />
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.key}>
                    <td><TraceText max={34}>{r.label}</TraceText>{r.prio != null && <span className="muted ledger" style={{ fontSize: 11 }}> p{r.prio}</span>}</td>
                    <td className="num">{r.run ? fmtNs(r.run) : ''}</td>
                    <td className="num" style={r.ready > 0.1 * stats.d ? { color: 'var(--warn)' } : undefined}>{r.ready ? fmtNs(r.ready) : ''}</td>
                    <td className="num">{r.ipc ? fmtNs(r.ipc) : ''}</td>
                    <td aria-hidden>
                      <span className="ab-bar">
                        <i style={{ width: pct(r.run, stats.d), background: colors.RUNNING }} />
                        <i style={{ width: pct(r.ready, stats.d), background: colors.READY }} />
                        <i style={{ width: pct(r.ipc, stats.d), background: colors.REPLY }} />
                      </span>
                    </td>
                  </tr>
                ))}
                {shown.length === 0 && <tr><td colSpan={5} className="muted">No thread was running, ready or message-blocked in this range.</td></tr>}
              </tbody>
            </table>
            {stats.rows.length > shown.length && <p className="muted ab-note">{stats.rows.length - shown.length} more threads with less time in this range.</p>}
          </div>
          <div>
            <h3 className="ab-sub">Who held each CPU</h3>
            <ul className="ab-cpus">
              {stats.cpus.map((c) => (
                <li key={c.cpu}>
                  <span className="ledger ink2">CPU {c.cpu}</span>{' '}
                  <span className="ledger muted">{pct(c.busy, stats.d)} busy</span>
                  {c.top.map((t) => (
                    <div key={t.label} className="ab-cpu-row">
                      <span className="ab-cpu-name"><TraceText max={40}>{t.label}</TraceText></span>
                      <span className="ledger">{fmtNs(t.ns)}</span>
                    </div>
                  ))}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
