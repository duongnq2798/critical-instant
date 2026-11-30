import { useEffect, useState } from 'react';
import { api } from '../api.ts';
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

/**
 * Time each thread spent in each state between the cursors. Computed by the engine (GET /window), the same
 * code the investigator's window_stats tool and verifier use, so the readout and the AI's claims cannot disagree.
 */
export function useCursorStats(traceId: string, cur: Cursors | null, focus: string | null): CursorStats | null {
  const [stats, setStats] = useState<CursorStats | null>(null);
  const a = cur ? Math.round(Math.min(cur[0], cur[1])) : 0;
  const b = cur ? Math.round(Math.max(cur[0], cur[1])) : 0;
  useEffect(() => {
    if (!cur || b <= a) {
      setStats(null);
      return;
    }
    let live = true;
    // Debounced: a cursor drag fires many changes; keep showing the last numbers until the new ones arrive.
    const t = setTimeout(() => {
      api.window(traceId, a, b).then(
        (w) => {
          if (!live) return;
          const rows: Row[] = w.threads.map((x) => ({ key: x.key, label: x.label, prio: x.prio, run: x.runNs, ready: x.readyNs, ipc: x.ipcNs, other: x.otherNs }));
          rows.sort((p, q) => Number(q.key === focus) - Number(p.key === focus));
          setStats({
            a, b, d: b - a, rows,
            cpus: w.cpus.map((c) => ({ cpu: c.cpu, busy: c.busyNs, top: c.top.map((x) => ({ label: x.label, ns: x.ns })) })),
            unobserved: w.unobservedNs,
            partial: false,
          });
        },
        () => { if (live) setStats(null); },
      );
    }, 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cur is captured through a/b
  }, [traceId, a, b, focus]);
  return stats;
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
