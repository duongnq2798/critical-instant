// The same instant as lanes: the waiting thread and one lane per CPU, sharing the crank with the orrery.
// Drawn from the scene itself; "Open in Timeline" leads to the full instrument on the same window.
import type { PointerEvent } from 'react';
import type { InstantScene } from '../api.ts';
import type { Clock } from './Orrery.tsx';
import { endWord, threadName } from './orreryGeom.ts';

const W = 1000;
const LANE = 24;
const PADL = 96;

interface Seg {
  a: number;
  b: number;
  cls: string;
  who: string;
}

export function CpuStrip({ scene, clock }: { scene: InstantScene; clock: Clock }) {
  const [w0, w1] = scene.windowNs;
  const X = (ns: number) => PADL + ((ns - w0) / (w1 - w0)) * (W - PADL - 8);
  const v = scene.threads.find((t) => t.key === scene.span.victim)!;
  const lanes: { label: string; segs: Seg[] }[] = [
    {
      label: threadName(scene.threads, v.key),
      segs: v.iv.filter((i) => i[2] === 'RUNNING' || i[2] === 'READY').map((i) => ({ a: i[0], b: i[1], cls: i[2] === 'RUNNING' ? 'cs-run' : 'cs-ready', who: i[2] === 'RUNNING' ? 'running' : 'waiting for a CPU' })),
    },
  ];
  for (let c = 0; c < scene.trace.cpus; c++) {
    const segs: Seg[] = [];
    for (const t of scene.threads)
      for (const i of t.iv)
        if (i[2] === 'RUNNING' && i[3] === c)
          segs.push({ a: i[0], b: i[1], cls: t.idle ? 'cs-idle' : t.inBaseline === false ? 'cs-new' : t.key === v.key ? 'cs-run' : 'cs-other', who: threadName(scene.threads, t.key) });
    lanes.push({ label: `CPU ${c}`, segs });
  }
  const H = lanes.length * LANE + 24;
  const bottom = lanes.length * LANE;
  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    clock.set(w0 + ((px - PADL) / (W - PADL - 8)) * (w1 - w0));
  };
  return (
    <svg
      className="cpu-strip"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`The same instant as lanes: ${threadName(scene.threads, v.key)} and each CPU. Drag to move the time.`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        pick(e);
      }}
      onPointerMove={(e) => e.buttons && pick(e)}
    >
      {lanes.map((l, k) => (
        <g key={l.label} transform={`translate(0 ${k * LANE})`}>
          <text x={0} y={16} className={k === 0 ? 'cs-label is-victim' : 'cs-label'}>
            {l.label}
          </text>
          <rect x={PADL} y={3} width={W - PADL - 8} height={LANE - 6} className="cs-bg" />
          {l.segs.map((s, i) => {
            const a = Math.max(s.a, w0);
            const b = Math.min(s.b, w1);
            return b > a ? (
              <rect key={i} x={X(a)} y={3} width={Math.max(0.6, X(b) - X(a))} height={LANE - 6} className={s.cls}>
                <title>{s.who}</title>
              </rect>
            ) : null;
          })}
        </g>
      ))}
      {scene.span.budgetNs != null && <line x1={X(scene.span.budgetNs)} x2={X(scene.span.budgetNs)} y1={0} y2={bottom} className="cs-budget" />}
      <line x1={X(0)} x2={X(0)} y1={0} y2={bottom} className="cs-edge" />
      <line x1={X(scene.instance.durationNs)} x2={X(scene.instance.durationNs)} y1={0} y2={bottom} className="cs-done" />
      <line x1={X(clock.x)} x2={X(clock.x)} y1={-2} y2={bottom + 4} className="cs-cursor" />
      <text x={X(0)} y={H - 4} className="cs-label" textAnchor="middle">
        release
      </text>
      {scene.span.budgetNs != null && (
        <text x={X(scene.span.budgetNs)} y={H - 4} className="cs-label is-warn" textAnchor="start">
          {' '}budget
        </text>
      )}
      <text x={X(scene.instance.durationNs)} y={H - 4} className="cs-label is-crit" textAnchor="middle">
        {endWord(scene)}
      </text>
    </svg>
  );
}
