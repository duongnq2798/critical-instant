import { useMemo, useState } from 'react';
import type { SpanInstances } from '../api.ts';
import { Glyph, fmtNs, go } from '../lib.tsx';

/**
 * The vertical scale of a budget line. One far outlier (e.g. a 100 ms hypervisor stall) would flatten
 * every other bar, so it stops at max(4× budget, 1.25× p99); taller bars are cut and marked.
 */
export function budgetScale(data: SpanInstances): number {
  const group = data.groups.find((g) => g.budgetNs) ?? data.groups[0];
  if (!group) return 1;
  const sorted = group.items.map((i) => i[1]).sort((p, q) => p - q);
  const realMax = sorted[sorted.length - 1] ?? 0;
  const p99 = sorted[Math.min(sorted.length - 1, Math.floor(0.99 * sorted.length))] ?? 0;
  const b = group.budgetNs ?? 0;
  return Math.max(b * 1.6, Math.min(realMax, Math.max(b * 4, p99 * 1.25)), 1);
}

/**
 * The budget line — Critical Instant's core picture. Every probe span instance is a bar whose
 * height is its measured duration; the amber line is the declared budget. Bars that
 * cross it are misses, drawn red, and each miss opens the exact timeline window
 * ("Explain this miss"). Computed entirely from trace data.
 */
export function BudgetStrip({ traceId, data, height = 150, compact = false, scaleMax }: { traceId: string; data: SpanInstances; height?: number; compact?: boolean; scaleMax?: number }) {
  const group = data.groups.find((g) => g.budgetNs) ?? data.groups[0];
  const [hover, setHover] = useState<number | null>(null);
  const misses = useMemo(() => (group?.budgetNs ? group.items.map((it, i) => ({ i, it })).filter(({ it }) => it[1] > group.budgetNs!).sort((a, b) => b.it[1] - a.it[1]) : []), [group]);
  if (!group) return null;
  const W = 1000;
  const H = height;
  const pad = { t: 12, b: 18 };
  const span = Math.max(1, data.end - data.start);
  // Cut bars keep their real value in the tooltip. A caller can pass a shared scale (the regression gate does).
  const realMax = group.items.reduce((m, i) => Math.max(m, i[1]), 0);
  const maxD = scaleMax ?? budgetScale(data);
  const cut = (d: number) => d > maxD;
  const y = (d: number) => H - pad.b - (Math.min(d, maxD) / maxD) * (H - pad.t - pad.b);
  const x = (t: number) => ((t - data.start) / span) * W;
  const bw = Math.max(1, (W / group.items.length) * 0.62);
  const budgetY = group.budgetNs ? y(group.budgetNs) : null;

  const explain = (start: number, dur: number) => {
    const padNs = Math.max(dur * 1.2, 300_000);
    go(`/t/${encodeURIComponent(traceId)}/timeline?from=${Math.round(start - padNs)}&to=${Math.round(start + dur + padNs)}&hl=${Math.round(start)},${Math.round(start + dur)}&thread=${encodeURIComponent(group.thread)}`);
  };
  const h = hover !== null ? group.items[hover] : null;
  const gaps = data.gaps ?? [];
  // A miss is "unobserved" when most of its overrun lies inside a silent gap (same rule as the engine).
  const gapIn = (t: number, d: number) => gaps.reduce((s, [a, b]) => s + Math.max(0, Math.min(b, t + d) - Math.max(a, t)), 0);
  const unobserved = (t: number, d: number) => group.budgetNs != null && gapIn(t, d) > 0.5 * (d - group.budgetNs);

  return (
    <figure style={{ margin: 0 }}>
      <div className="graticule" style={{ position: 'relative', borderRadius: 4 }}>
        {gaps.map(([a, b], i) => (
          <div key={i} className="hatch" aria-hidden style={{ position: 'absolute', top: 0, bottom: 18, left: `${(x(a) / W) * 100}%`, width: `max(1px, ${((b - a) / span) * 100}%)` }} />
        ))}
        <svg style={{ position: 'relative', display: 'block' }} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" width="100%" height={H} role="img" aria-label={`${group.name}: ${group.items.length} instances, ${misses.length} over the ${group.budgetNs ? fmtNs(group.budgetNs) : ''} budget`} onMouseLeave={() => setHover(null)}>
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
          {group.items.map(([t, d], i) =>
            cut(d) ? <rect key={`c${i}`} x={x(t) - bw / 2 - 1} y={pad.t - 6} width={bw + 2} height={3} fill="var(--ink)" pointerEvents="none" /> : null,
          )}
          {budgetY !== null && (
            <>
              <line x1={0} x2={W} y1={budgetY} y2={budgetY} stroke="var(--warn)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
            </>
          )}
          <line x1={0} x2={W} y1={H - pad.b} y2={H - pad.b} stroke="var(--line-strong)" vectorEffect="non-scaling-stroke" />
        </svg>
        {budgetY !== null && (
          <span className="ledger" style={{ position: 'absolute', right: 6, top: budgetY - 18, fontSize: 11, color: 'var(--warn)', background: 'var(--bg)', padding: '0 4px' }}>
            budget {fmtNs(group.budgetNs!)}
          </span>
        )}
        {h && (
          <div className="tl-tip" style={{ left: `min(calc(${(x(h[0]) / W) * 100}% + 8px), calc(100% - 190px))`, top: 4 }}>
            <div>{group.name} @ {fmtNs(h[0] - data.start)}</div>
            <div style={{ color: group.budgetNs && h[1] > group.budgetNs ? 'var(--crit)' : 'var(--ink)' }}>
              {fmtNs(h[1])}{group.budgetNs ? ` · ${(h[1] / group.budgetNs).toFixed(2)}× budget` : ''}
            </div>
            {group.budgetNs && h[1] > group.budgetNs && <div className="muted">{unobserved(h[0], h[1]) ? 'overrun inside unobserved time · click to see' : 'click to explain'}</div>}
          </div>
        )}
      </div>
      <figcaption style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginTop: 8, fontSize: 12 }} className="muted">
        <span>
          <span className="ledger ink2">{group.name}</span> on thread <span className="ledger">{group.thread}</span> · {group.items.length} instances
          {gaps.length > 0 && (
            <>
              {' · '}
              <i className="hatch" aria-hidden style={{ display: 'inline-block', width: 10, height: 10, verticalAlign: -1, marginRight: 4 }} />
              unobserved (no events on any CPU)
            </>
          )}
        </span>
        <span className="ledger">
          {realMax > maxD && <>bars above {fmtNs(maxD)} are cut (max {fmtNs(realMax)}) · </>}0 to {fmtNs(span)}
        </span>
      </figcaption>
      {!compact && (
        <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {misses.length === 0 ? (
            <span className="badge b-ok"><Glyph name="ok" size={11} />Every instance within budget</span>
          ) : (
            <>
              <span className="muted" style={{ fontSize: 12 }}>Worst misses:</span>
              {/* observed misses first (they can be explained), then unobserved ones; each group by duration */}
              {[...misses].sort((p, q) => Number(unobserved(p.it[0], p.it[1])) - Number(unobserved(q.it[0], q.it[1]))).slice(0, 5).map(({ i, it }) => (
                <button key={i} className="btn" style={{ height: 28, fontSize: 12 }} onClick={() => explain(it[0], it[1])}>
                  <Glyph name="miss" size={10} color="var(--crit)" />
                  <span className="ledger">{fmtNs(it[1])}</span>
                  <span className="muted">{unobserved(it[0], it[1]) ? 'unobserved' : 'explain'}</span>
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </figure>
  );
}
