import { useMemo, useState } from 'react';
import type { SpanInstances } from '../api.ts';
import { fmtNs, go } from '../lib.tsx';

/**
 * The budget line — Critical Instant's core picture. Every probe span instance is a bar whose
 * height is its measured duration; the amber line is the declared budget. Bars that
 * cross it are misses, drawn red, and each miss opens the exact timeline window
 * ("Explain this miss"). Computed entirely from trace data.
 */
export function BudgetStrip({ traceId, data, height = 150, compact = false }: { traceId: string; data: SpanInstances; height?: number; compact?: boolean }) {
  const group = data.groups.find((g) => g.budgetNs) ?? data.groups[0];
  const [hover, setHover] = useState<number | null>(null);
  const misses = useMemo(() => (group?.budgetNs ? group.items.map((it, i) => ({ i, it })).filter(({ it }) => it[1] > group.budgetNs!).sort((a, b) => b.it[1] - a.it[1]) : []), [group]);
  if (!group) return null;
  const W = 1000;
  const H = height;
  const pad = { t: 10, b: 18 };
  const span = Math.max(1, data.end - data.start);
  const maxD = Math.max(group.budgetNs ? group.budgetNs * 1.6 : 0, ...group.items.map((i) => i[1]));
  const y = (d: number) => H - pad.b - (d / maxD) * (H - pad.t - pad.b);
  const x = (t: number) => ((t - data.start) / span) * W;
  const bw = Math.max(1, (W / group.items.length) * 0.62);
  const budgetY = group.budgetNs ? y(group.budgetNs) : null;

  const explain = (start: number, dur: number) => {
    const padNs = Math.max(dur * 1.2, 300_000);
    go(`/t/${encodeURIComponent(traceId)}/timeline?from=${Math.round(start - padNs)}&to=${Math.round(start + dur + padNs)}&hl=${Math.round(start)},${Math.round(start + dur)}&thread=${encodeURIComponent(group.thread)}`);
  };
  const h = hover !== null ? group.items[hover] : null;

  return (
    <figure style={{ margin: 0 }}>
      <div style={{ position: 'relative' }}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" width="100%" height={H} role="img" aria-label={`${group.name}: ${group.items.length} instances, ${misses.length} over the ${group.budgetNs ? fmtNs(group.budgetNs) : ''} budget`} onMouseLeave={() => setHover(null)}>
          {group.items.map(([t, d], i) => {
            const over = group.budgetNs != null && d > group.budgetNs;
            return (
              <rect
                key={i}
                x={x(t) - bw / 2}
                y={y(d)}
                width={bw}
                height={Math.max(1, H - pad.b - y(d))}
                fill={over ? 'var(--crit)' : hover === i ? 'var(--ink)' : 'var(--accent)'}
                opacity={over ? 1 : 0.55}
                style={{ cursor: over ? 'pointer' : 'default' }}
                onMouseEnter={() => setHover(i)}
                onClick={() => over && explain(t, d)}
              />
            );
          })}
          {budgetY !== null && (
            <>
              <line x1={0} x2={W} y1={budgetY} y2={budgetY} stroke="var(--warn)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
            </>
          )}
          <line x1={0} x2={W} y1={H - pad.b} y2={H - pad.b} stroke="var(--line-strong)" vectorEffect="non-scaling-stroke" />
        </svg>
        {budgetY !== null && (
          <span className="ledger" style={{ position: 'absolute', right: 6, top: budgetY - 18, fontSize: 11, color: 'var(--warn)', background: 'var(--surface-1)', padding: '0 4px' }}>
            budget {fmtNs(group.budgetNs!)}
          </span>
        )}
        {h && (
          <div className="tl-tip" style={{ left: `min(calc(${(x(h[0]) / W) * 100}% + 8px), calc(100% - 190px))`, top: 4 }}>
            <div>{group.name} @ {fmtNs(h[0] - data.start)}</div>
            <div style={{ color: group.budgetNs && h[1] > group.budgetNs ? 'var(--crit)' : 'var(--ink)' }}>
              {fmtNs(h[1])}{group.budgetNs ? ` · ${(h[1] / group.budgetNs).toFixed(2)}× budget` : ''}
            </div>
            {group.budgetNs && h[1] > group.budgetNs && <div className="muted">click to explain</div>}
          </div>
        )}
      </div>
      <figcaption style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginTop: 8, fontSize: 12 }} className="muted">
        <span>
          <span className="ledger ink2">{group.name}</span> on thread <span className="ledger">{group.thread}</span> · {group.items.length} instances
        </span>
        <span className="ledger">
          0 → {fmtNs(span)}
        </span>
      </figcaption>
      {!compact && (
        <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {misses.length === 0 ? (
            <span className="badge b-ok"><span aria-hidden>✓</span>every instance within budget</span>
          ) : (
            <>
              <span className="muted" style={{ fontSize: 12 }}>Worst misses:</span>
              {misses.slice(0, 5).map(({ i, it }) => (
                <button key={i} className="btn" style={{ height: 28, fontSize: 12 }} onClick={() => explain(it[0], it[1])}>
                  <span style={{ color: 'var(--crit)' }} aria-hidden>◆</span>
                  <span className="ledger">{fmtNs(it[1])}</span>
                  <span className="muted">explain →</span>
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </figure>
  );
}
