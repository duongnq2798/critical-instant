import { useMemo, useState } from 'react';
import { api } from '../api.ts';
import type { ThreadMetrics } from '../api.ts';
import { ErrorBox, Loading, TraceText, fmtNs, go, useAsync } from '../lib.tsx';

type Col = { key: string; label: string; num?: boolean; get: (t: ThreadMetrics) => number | string; fmt?: (t: ThreadMetrics) => string };
const ipc = (t: ThreadMetrics) => (t.blockedNs.SEND ?? 0) + (t.blockedNs.REPLY ?? 0);
const COLS: Col[] = [
  { key: 'label', label: 'Thread', get: (t) => t.label },
  { key: 'prio', label: 'Prio', num: true, get: (t) => t.prio ?? -1, fmt: (t) => (t.prio == null ? '—' : String(t.prio)) },
  { key: 'cpu', label: 'CPU %', num: true, get: (t) => t.cpuPct, fmt: (t) => t.cpuPct.toFixed(1) },
  { key: 'p50', label: 'Ready p50', num: true, get: (t) => t.readyLatency.p50, fmt: (t) => fmtNs(t.readyLatency.p50) },
  { key: 'p99', label: 'Ready p99', num: true, get: (t) => t.readyLatency.p99, fmt: (t) => fmtNs(t.readyLatency.p99) },
  { key: 'max', label: 'Ready max', num: true, get: (t) => t.readyLatency.max, fmt: (t) => fmtNs(t.readyLatency.max) },
  { key: 'ipc', label: 'IPC blocked', num: true, get: ipc, fmt: (t) => fmtNs(ipc(t)) },
  { key: 'sw', label: 'Dispatches', num: true, get: (t) => t.switchesIn, fmt: (t) => t.switchesIn.toLocaleString() },
];

export function Threads({ id }: { id: string }) {
  const [t, retry] = useAsync(() => api.trace(id), [id]);
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: 'p99', dir: -1 });
  const [showIdle, setShowIdle] = useState(false);
  const rows = useMemo(() => {
    if (t.status !== 'ready') return [];
    const col = COLS.find((c) => c.key === sort.key)!;
    return t.data.analysis.threads
      .filter((x) => showIdle || !x.idle)
      .sort((a, b) => {
        const va = col.get(a);
        const vb = col.get(b);
        return (typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb))) * sort.dir;
      });
  }, [t, sort, showIdle]);

  if (t.status === 'loading') return <div className="page"><Loading label="Loading threads" /></div>;
  if (t.status === 'error') return <div className="page"><ErrorBox error={t.error} retry={retry} /></div>;
  const worstP99 = Math.max(1, ...rows.map((r) => r.readyLatency.p99));

  return (
    <div className="page fade-in">
      <div className="page-head">
        <div>
          <h1>Threads</h1>
          <p className="lead">Per-thread CPU time, READY→RUNNING scheduling latency and message-passing waits. Click a row to open its states in the timeline.</p>
        </div>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }} className="ink2">
          <input type="checkbox" checked={showIdle} onChange={(e) => setShowIdle(e.target.checked)} /> show idle threads
        </label>
      </div>
      <div className="card" style={{ overflowX: 'auto' }}>
        <table>
          <thead>
            <tr>
              {COLS.map((c) => (
                <th key={c.key} className={c.num ? 'num' : undefined} aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                  <button onClick={() => setSort((s) => ({ key: c.key, dir: s.key === c.key ? (s.dir === 1 ? -1 : 1) : -1 }))}>
                    {c.label}
                    {sort.key === c.key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="clickable" tabIndex={0} onClick={() => go(`/t/${encodeURIComponent(id)}/timeline?thread=${encodeURIComponent(r.key)}`)} onKeyDown={(e) => e.key === 'Enter' && go(`/t/${encodeURIComponent(id)}/timeline?thread=${encodeURIComponent(r.key)}`)}>
                {COLS.map((c) => (
                  <td key={c.key} className={c.num ? 'num' : undefined}>
                    {c.key === 'label' ? (
                      <>
                        <TraceText max={48}>{r.label}</TraceText>
                        {r.idle && <span className="muted" style={{ fontSize: 11 }}> idle</span>}
                      </>
                    ) : c.key === 'p99' ? (
                      <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', justifyContent: 'flex-end' }}>
                        <span aria-hidden style={{ display: 'inline-block', width: 60, height: 6, background: 'var(--surface-3)', borderRadius: 3 }}>
                          <span style={{ display: 'block', height: '100%', width: `${(r.readyLatency.p99 / worstP99) * 100}%`, background: r.readyLatency.p99 > 200_000 ? 'var(--warn)' : 'var(--accent)', borderRadius: 3 }} />
                        </span>
                        {c.fmt!(r)}
                      </span>
                    ) : (
                      c.fmt ? c.fmt(r) : String(c.get(r))
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
