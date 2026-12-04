// The Orrery: one control cycle of a QNX trace as an engraved star chart. Every mark is computed (see orreryGeom.ts);
// the angle on an orbit is layout only and the legend says so.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement, RefObject } from 'react';
import type { InstantScene } from '../api.ts';
import type { Body } from './orreryGeom.ts';
import { fmtInt } from '../lib.tsx';
import { C, RAD, VIEW, arcPath, armTagSpot, crankStep, describe, HUB_LINES, ringLabelLines, tagObstacles, endWord, labelSpot, layout, limbTicks, ledgerAt, ledgerRest, ledgerRows, onCpu, peakTime, pol, threadName, armTagText, skyBudgetRadius, skyPoint, skyScaleWords, skyWords, slowdown, stateAt, timeAngle, victimCaption } from './orreryGeom.ts';
import { verdict } from './verdict.ts';

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const us = (ns: number) => (ns / 1000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export interface Clock {
  x: number;
  playing: boolean;
  set(x: number): void;
  toggle(): void;
  slow: number;
}

/** False while the element is scrolled out of view, so a playing orrery stops its frame loop there. */
export function useOnScreen(ref: RefObject<Element | null>): boolean {
  const [on, setOn] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver !== 'function') return;
    const io = new IntersectionObserver(([e]) => setOn(e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return on;
}

/** Time inside the scene's window. Plays the window in playMs and loops; under reduced motion it rests at the peak.
 *  While `active` is false (off screen) the loop holds its place without scheduling frames. */
export function useInstantClock(scene: InstantScene, playMs = 4000, active = true): Clock {
  const [w0, w1] = scene.windowNs;
  const [x, setX] = useState(() => (reduced() ? peakTime(scene) : w0));
  const [playing, setPlaying] = useState(() => !reduced());
  useEffect(() => {
    setX(reduced() ? peakTime(scene) : w0);
    setPlaying(!reduced());
  }, [scene, w0]);
  useEffect(() => {
    if (!playing || !active) return;
    let raf = 0;
    let last = performance.now();
    const k = (w1 - w0) / playMs;
    const tick = (now: number) => {
      const dt = Math.min(64, now - last);
      last = now;
      setX((v) => (v + dt * k > w1 ? w0 : v + dt * k));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, active, w0, w1, playMs]);
  return {
    x,
    playing,
    set: (v) => {
      setPlaying(false);
      setX(Math.min(w1, Math.max(w0, v)));
    },
    toggle: () => setPlaying((p) => !p),
    slow: slowdown(scene, playMs),
  };
}

const star = (x: number, y: number, s: number) =>
  `M${x},${y - s}L${x + s * 0.28},${y - s * 0.28}L${x + s},${y}L${x + s * 0.28},${y + s * 0.28}L${x},${y + s}L${x - s * 0.28},${y + s * 0.28}L${x - s},${y}L${x - s * 0.28},${y - s * 0.28}Z`;

const Sky = memo(function Sky({ scene, maxUs }: { scene: InstantScene; maxUs?: number }) {
  const budget = scene.span.budgetNs;
  const br = skyBudgetRadius(scene, maxUs);
  const D = scene.trace.durationNs;
  const at = ((scene.instance.start - scene.trace.start) / D) * 360;
  const [px0, py0] = pol(RAD.sky0 - 4, at);
  const [px1, py1] = pol(RAD.sky1 + 8, at);
  const dots = { ok: '', over: '' };
  for (const [s, d] of scene.sky) {
    const [x, y] = skyPoint(scene, s, d, maxUs);
    const over = budget != null && d * 1000 > budget;
    const r = over ? 1.5 : 1.05;
    dots[over ? 'over' : 'ok'] += `M${(x - r).toFixed(1)},${y.toFixed(1)}a${r},${r} 0 1 0 ${2 * r},0a${r},${r} 0 1 0 ${-2 * r},0`;
  }
  return (
    <g className="orr-sky" aria-hidden="true">
      {scene.gaps
        .filter(([a, b]) => (b - a) * 1000 >= D / 720)
        .map(([a, b], i) => (
          <path key={i} d={arcPath((RAD.sky0 + RAD.sky1) / 2, ((a * 1000) / D) * 360, ((b * 1000) / D) * 360)} className="orr-gap" strokeWidth={RAD.sky1 - RAD.sky0} />
        ))}
      {/* one path per kind, not one element per run: ~3,000 elements would each be a paint chunk on every frame */}
      <path d={dots.ok} className="orr-dot" />
      <path d={dots.over} className="orr-dot-over" />
      {br && <circle cx={C} cy={C} r={br} className="orr-sky-budget" />}
      {scene.sky.length > 0 && <line x1={px0} y1={py0} x2={px1} y2={py1} className="orr-pointer" />}
    </g>
  );
});

const Limb = memo(function Limb({ scene }: { scene: InstantScene }) {
  const [w0, w1] = scene.windowNs;
  const { step, major } = limbTicks(scene);
  const ticks: ReactElement[] = [];
  for (let ns = Math.ceil(w0 / step) * step; ns <= w1; ns += step) {
    const maj = ns % major === 0;
    const a = timeAngle(scene, ns);
    const [x0, y0] = pol(RAD.limb + 14, a);
    const [x1, y1] = pol(RAD.limb + 14 - (maj ? 12 : 4), a);
    ticks.push(<line key={ns} x1={x0} y1={y0} x2={x1} y2={y1} className={maj ? 'orr-tick-maj' : 'orr-tick'} />);
    if (maj) {
      const [lx, ly] = pol(RAD.limb - 26, a);
      ticks.push(
        <text key={`l${ns}`} x={lx} y={ly + 3.5} className="orr-mono-s" textAnchor="middle">
          {ns === 0 ? 'release' : `${ns / 1e6} ms`}
        </text>,
      );
    }
  }
  const mark = (ns: number, cls: string, label: string) => {
    const a = timeAngle(scene, ns);
    const [x0, y0] = pol(RAD.limb - 14, a);
    const [x1, y1] = pol(RAD.limb + 22, a);
    const [lx, ly] = pol(RAD.limb + 30, a);
    return (
      <g className={cls}>
        <line x1={x0} y1={y0} x2={x1} y2={y1} />
        <text x={lx} y={ly + 4} textAnchor={a > 180 ? 'end' : 'start'}>
          {label}
        </text>
      </g>
    );
  };
  return (
    <g aria-hidden="true">
      <circle cx={C} cy={C} r={RAD.limb + 14} className="orr-limb" />
      <circle cx={C} cy={C} r={RAD.limb - 14} className="orr-limb-in" />
      {ticks}
      {scene.span.budgetNs != null && mark(scene.span.budgetNs, 'orr-mark-budget', `budget ${us(scene.span.budgetNs)} µs`)}
      {mark(scene.instance.durationNs, 'orr-mark-done', `${endWord(scene)} · ${us(scene.instance.durationNs)} µs`)}
    </g>
  );
});

/** One CPU arm. The angle is kept unwrapped so the CSS transition always turns the short way. */
function Arm({ r, a, empty }: { r: number; a: number; empty: boolean }) {
  const turn = useRef(a);
  const d = ((a - turn.current + 540) % 360) - 180;
  turn.current += d;
  const reach = Math.max(24, r - (empty ? 0 : 16));
  return (
    <g className={empty ? 'orr-arm is-empty' : 'orr-arm'}>
      <g className="orr-arm-rot" style={{ transform: `rotate(${turn.current}deg)` }}>
        <line x1={C} y1={C - 20} x2={C} y2={C - reach} />
        {!empty && <circle cx={C} cy={C - r} r={15} className="orr-lens" />}
      </g>
    </g>
  );
}

/** The CPU number on its arm, drawn above the bodies and kept clear of every name and caption. */
function ArmTag({ cpu, a, body, avoid }: { cpu: number; a: number; body: Body | undefined; avoid: Parameters<typeof armTagSpot>[3] }) {
  const text = armTagText(cpu, !body);
  const [tx, ty] = armTagSpot(body, a, text, avoid);
  return (
    <text x={tx} y={ty + 4} textAnchor="middle" className="orr-mono-s orr-arm-tag orr-halo-text">
      {text}
    </text>
  );
}

/** skyMaxUs puts the sky on a given outer edge, so two skies side by side share one scale. */
export function Orrery({ scene, x, mode = 'full', title, skyMaxUs: maxUs }: { scene: InstantScene; x: number; mode?: 'hero' | 'full' | 'sky'; title: string; skyMaxUs?: number }) {
  const lay = useMemo(() => layout(scene), [scene]);
  const arms = (mode === 'sky' ? [] : Array.from({ length: scene.trace.cpus }, (_, c) => c)).map((cpu) => {
    const t = onCpu(scene, cpu, x);
    const b = t ? lay.bodies.find((q) => q.key === t.key) : undefined;
    return { cpu, r: b?.r ?? 34, a: b?.a ?? (cpu * 360) / scene.trace.cpus, empty: !b, body: b };
  });
  // For screen readers: the same verdict the page leads with (the wait and its budget multiple), then the dial at its peak.
  // A sky alone says what its dots are instead.
  const peakDesc = useMemo(() => (mode === 'sky' ? skyWords(scene, maxUs) : `${verdict(scene)?.text ?? scene.pick.text} At the peak of the wait: ${describe(scene, peakTime(scene))}`), [scene, mode, maxUs]);
  const victim = scene.threads.find((t) => t.key === scene.span.victim)!;
  const timed = mode !== 'sky';
  const rec = victim.iv.filter((i) => i[2] === 'RUNNING' || i[2] === 'READY');
  const caption = victimCaption(scene);
  const avoid = useMemo(() => tagObstacles(lay, caption), [lay, caption]);
  const [hx0, hy0] = pol(RAD.limb - 18, timeAngle(scene, x));
  const [hx1, hy1] = pol(RAD.limb + 18, timeAngle(scene, x));
  // Three layers, so a frame repaints only what moved: the sky and the limb never change (underneath, rasterised
  // once); bodies, names and arms change only when a thread changes state; the recorded arcs and the hand move
  // every frame (on top, alone; they live on the limb, outside every body and label).
  return (
    <div className="orr-layers">
    <svg className={`orr orr-${mode} orr-bg`} viewBox={`0 0 ${VIEW} ${VIEW}`} aria-hidden="true">
      <Sky scene={scene} maxUs={maxUs} />
      {timed && <Limb scene={scene} />}
    </svg>
    <svg className={`orr orr-${mode}`} viewBox={`0 0 ${VIEW} ${VIEW}`} role="img" aria-label={title}>
      <title>{title}</title>
      <desc>{peakDesc}</desc>
      {lay.bands.map((b) => {
        const [lx, ly] = pol(b.r, lay.labelAngle);
        return (
          <g key={b.id} aria-hidden="true">
            <circle cx={C} cy={C} r={b.r} className={b.id === 'idle' ? 'orr-orbit is-idle' : 'orr-orbit'} />
            {b.id !== 'idle' && (
              <text x={lx} y={ly + 14} textAnchor="middle" className="orr-ring-l">
                {ringLabelLines(b.label).map((t, i) => (
                  <tspan key={i} x={lx} dy={i ? 12 : 0}>
                    {t}
                  </tspan>
                ))}
              </text>
            )}
          </g>
        );
      })}
      <g className="orr-hub" aria-hidden="true">
        {Array.from({ length: 48 }, (_, i) => {
          const [x0, y0] = pol(14, i * 7.5);
          const [x1, y1] = pol(i % 4 ? 20 : 27, i * 7.5);
          return <line key={i} x1={x0} y1={y0} x2={x1} y2={y1} />;
        })}
        <circle cx={C} cy={C} r={12} />
        <text textAnchor="middle" className="orr-mono-s">
          {HUB_LINES.map((l) => (
            <tspan key={l.text} x={C} y={l.y}>
              {l.text}
            </tspan>
          ))}
        </text>
      </g>
      {arms.map((p) => (
        <Arm key={p.cpu} r={p.r} a={p.a} empty={p.empty} />
      ))}
      {lay.bodies.map((b) => {
        const t = scene.threads.find((q) => q.key === b.key)!;
        const st = timed ? stateAt(t, x)?.[2] : undefined;
        const [px, py] = pol(b.r, b.a);
        const { nx, ny, anchor, capX, capY } = labelSpot(b);
        const isNew = b.inBaseline === false;
        const kernelOnly = b.kernel && !b.idle;
        return (
          <g key={b.key} className={`orr-body${st === 'RUNNING' ? ' is-run' : ''}${st === 'READY' ? ' is-ready' : ''}${b.victim ? ' is-victim' : ''}${isNew ? ' is-new' : ''}`}>
            <title>{`${b.name}${b.prio != null ? `, priority ${b.prio}` : ''}${kernelOnly ? ', a procnto kernel thread' : ''}`}</title>
            {st === 'READY' && <circle cx={px} cy={py} r={b.victim ? 17 : 12} className={b.victim ? 'orr-halo orr-pulse' : 'orr-halo'} />}
            {isNew ? <path d={star(px, py, 11)} className="orr-star" /> : <circle cx={px} cy={py} r={b.victim ? 9 : b.idle ? 4.5 : 6.5} className="orr-dot-body" />}
            {b.victim && <circle cx={px} cy={py} r={13} className="orr-victim-ring" />}
            {/* The kernel ring is named by its ring label; its threads' names are in the tooltip and the ledger. */}
            {b.named && (
              <text x={nx} y={ny} textAnchor={anchor} className="orr-name">
                {b.name}
              </text>
            )}
            {b.newTag && (
              <text x={capX} y={capY} textAnchor={anchor} className="orr-mono-s is-crit orr-halo-text">
                {b.newTag}
              </text>
            )}
            {b.victim && caption && (
              <text x={capX} y={capY} textAnchor={anchor} className="orr-mono-s orr-halo-text">
                {caption}
              </text>
            )}
          </g>
        );
      })}
      {arms.map((p) => (
        <ArmTag key={p.cpu} cpu={p.cpu} a={p.a} body={p.body} avoid={avoid} />
      ))}
    </svg>
    {timed && (
    <svg className={`orr orr-${mode} orr-live`} viewBox={`0 0 ${VIEW} ${VIEW}`} aria-hidden="true">
      {timed &&
        rec.map((i, k) => {
          const a = Math.max(i[0], scene.windowNs[0]);
          const b = Math.min(i[1], x);
          return b > a ? <path key={k} d={arcPath(RAD.limb, timeAngle(scene, a), timeAngle(scene, b))} className={i[2] === 'RUNNING' ? 'orr-rec-run' : 'orr-rec-ready'} /> : null;
        })}
      {timed && scene.span.budgetNs != null && x > scene.span.budgetNs && (
        <path d={arcPath(RAD.limb + 18, timeAngle(scene, scene.span.budgetNs), timeAngle(scene, Math.min(x, scene.instance.durationNs)))} className="orr-miss" />
      )}
      {timed && <line x1={hx0} y1={hy0} x2={hx1} y2={hy1} className="orr-hand" />}
    </svg>
    )}
    </div>
  );
}

/** Play/pause and a range input over the window. Keys: arrows 10 µs, PageUp/PageDown 100 µs, Home/End. */
export function Crank({ scene, clock }: { scene: InstantScene; clock: Clock }) {
  const v = scene.threads.find((t) => t.key === scene.span.victim)!;
  const st = stateAt(v, clock.x)?.[2];
  const b = scene.span.budgetNs;
  const end = endWord(scene);
  const phase = clock.x < 0 ? 'before release' : clock.x > scene.instance.durationNs ? end : b != null && clock.x > b ? 'over budget' : b != null ? 'inside budget' : end === 'waited' ? 'waiting' : 'running';
  // Screen readers hear the state only when the reader moves the crank (or pauses), at most once a second and
  // always the last position. While it plays by itself the region stays quiet, so the page does not talk forever.
  const [said, setSaid] = useState('');
  const lastSaid = useRef(0);
  useEffect(() => {
    if (clock.playing) return;
    const wait = Math.max(0, 1000 - (performance.now() - lastSaid.current));
    const id = setTimeout(() => {
      lastSaid.current = performance.now();
      setSaid(describe(scene, clock.x));
    }, wait);
    return () => clearTimeout(id);
  }, [scene, clock.x, clock.playing]);
  const [w0, w1] = scene.windowNs;
  return (
    <div className="orr-crank">
      <div className="orr-readout ledger">
        <span>
          t = {clock.x >= 0 ? '+' : '−'}
          {us(Math.abs(clock.x))} µs from release
        </span>
        <span>
          {threadName(scene.threads, v.key)}: <b className={st === 'RUNNING' ? 'is-run' : st === 'READY' ? 'is-ready' : ''}>{st === 'RUNNING' ? 'running' : st === 'READY' ? 'waiting for a CPU' : st ? st.toLowerCase() : 'no event'}</b>
          {' · '}
          <span className={phase === 'over budget' ? 'is-crit' : ''}>{phase}</span>
        </span>
      </div>
      <div className="orr-crank-row">
        <button type="button" className="orr-play" onClick={clock.toggle} aria-label={clock.playing ? 'Pause' : 'Play'}>
          {clock.playing ? '❚❚' : '▶'}
        </button>
        <input
          type="range"
          min={w0}
          max={w1}
          step={1000}
          value={Math.round(clock.x)}
          aria-label="Time in the cycle"
          aria-valuetext={`${us(clock.x)} µs from release`}
          onChange={(e) => clock.set(Number(e.target.value))}
          onKeyDown={(e) => {
            const n = crankStep(scene, clock.x, e.key);
            if (n != null) {
              e.preventDefault();
              clock.set(n);
            }
          }}
        />
      </div>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
    </div>
  );
}

/** Who ran while the victim waited for a CPU, counting up with the crank. */
export function OrreryLedger({ scene, x }: { scene: InstantScene; x: number }) {
  const at = ledgerAt(scene, x);
  const rows = ledgerRows(scene);
  // The CPUs' time while the victim waited that no row names; the faint bar is the whole cycle's total.
  const restAll = ledgerRest(scene, ledgerAt(scene, Infinity), Infinity);
  const restNow = ledgerRest(scene, at, x);
  const max = Math.max(1, ...rows.map((r) => r.ns), restAll);
  const vname = threadName(scene.threads, scene.span.victim);
  const th = (k: string) => scene.threads.find((t) => t.key === k)!;
  return (
    <section className="orr-ledger" aria-labelledby="orr-ledger-h">
      <h2 id="orr-ledger-h">
        While <span className="ledger">{vname}</span> waited for a CPU, these ran
      </h2>
      <ol>
        {rows.map((r) => {
          const t = th(r.key);
          const v = at.get(r.key) ?? 0;
          return (
            <li key={r.key} className={t.inBaseline === false ? 'is-new' : t.idle ? 'is-idle' : ''}>
              <span className="orr-name">{threadName(scene.threads, t.key)}</span>
              <span className="ledger muted">{t.idle ? 'idle' : `prio ${t.prio ?? '?'}`}</span>
              {t.inBaseline === false ? <span className="orr-tag">new<span className="orr-tag-x"> in this build</span></span> : <span />}
              <span className="ledger orr-ledger-v">{us(v)} µs</span>
              {/* The faint bar is the whole cycle's total, so the ranking reads at rest; the solid bar counts up with the crank. */}
              <span className="orr-bar" aria-hidden="true">
                <b style={{ transform: `scaleX(${r.ns / max})` }} />
                <i style={{ transform: `scaleX(${v / max})` }} />
              </span>
              {t.idle && <span className="orr-note">An idle thread ran while {vname} was READY. The trace does not record why.</span>}
            </li>
          );
        })}
        {restAll >= 1000 && (
          <li className="is-rest">
            <span className="orr-name">no thread recorded</span>
            <span className="ledger muted">—</span>
            <span />
            <span className="ledger orr-ledger-v">{us(restNow)} µs</span>
            <span className="orr-bar" aria-hidden="true">
              <b style={{ transform: `scaleX(${restAll / max})` }} />
              <i style={{ transform: `scaleX(${restNow / max})` }} />
            </span>
            <span className="orr-note">
              {scene.trace.cpus} CPUs × {us(scene.readyNs)} µs of waiting is {us(scene.trace.cpus * scene.readyNs)} µs of CPU time; the rows above name all but this part{scene.unobservedNs > 0 ? ', which includes time no CPU recorded' : ''}.
            </span>
          </li>
        )}
      </ol>
      <p className="orr-foot">
        {vname} waited {us(scene.readyNs)} µs for a CPU in this {scene.span.name ? 'cycle' : 'stretch'}
        {scene.span.budgetNs != null ? ` and finished after ${us(scene.instance.durationNs)} µs, ${(scene.instance.durationNs / scene.span.budgetNs).toFixed(1)}× its budget` : ''}. {scene.pick.text}
        {scene.totals.instances > 0 && ` ${fmtInt(scene.totals.misses)} of ${fmtInt(scene.totals.instances)} runs missed.`}
      </p>
    </section>
  );
}

const KEY_SIZE = 22;
/** Four marks a newcomer needs, each drawn as it appears on the dial. The full legend stays one click away. */
function ReadingKey({ scene }: { scene: InstantScene }) {
  const k = KEY_SIZE;
  const items: [ReactElement, string][] = [
    [<><circle cx={k / 2} cy={k / 2} r={9} className="orr-orbit" /><circle cx={k / 2} cy={k / 2} r={4.5} className="orr-orbit" /><circle cx={k / 2} cy={k / 2} r={1.8} fill="currentColor" /></>, 'Closer to the centre = goes first (higher priority)'],
    [<><line x1={3} y1={k - 3} x2={k - 6} y2={6} className="orr-key-arm" /><circle cx={k - 6} cy={6} r={3.5} className="orr-lens" /></>, `A green line = what each of the ${scene.trace.cpus} CPUs is running`],
    [<circle cx={k / 2} cy={k / 2} r={7} className="orr-halo" />, 'Dashed ring = waiting for a free CPU'],
  ];
  if (scene.threads.some((t) => t.inBaseline === false)) items.push([<path d={star(k / 2, k / 2, 8)} className="orr-star" />, 'Red star = new in this build']);
  return (
    <ul className="orr-key">
      {items.map(([g, t]) => (
        <li key={t}>
          <svg width={k} height={k} viewBox={`0 0 ${k} ${k}`} aria-hidden="true">{g}</svg>
          {t}
        </li>
      ))}
    </ul>
  );
}

export function OrreryLegend({ scene, clock }: { scene: InstantScene; clock?: Clock }) {
  return (
    <div className="orr-legend-wrap">
    <ReadingKey scene={scene} />
    <details className="orr-legend-more">
    <summary>How to read this chart</summary>
    <p className="orr-legend">
      Orbit radius = thread priority (closer to the microkernel runs first); the inner ring holds procnto's own threads. Angle on an orbit is layout only. Arms = the {scene.trace.cpus} CPUs, each pointing at the thread it ran.
      {scene.threads.some((t) => t.inBaseline === false) && ' Red star = a thread with no counterpart in the baseline.'}
      {scene.sky.length > 0 && ` Outer ring = all ${fmtInt(scene.sky.length)} runs of ${scene.span.name} in the capture, by time (around) and duration (outward, ${skyScaleWords(scene)}); red = over budget, outside the dashed budget ring; grey band = no events on any CPU.`}
      {clock && ` Plays ${fmtInt(Math.round(clock.slow))}× slower than real time.`}
    </p>
    </details>
    </div>
  );
}

const ASSEMBLY = ['parsed', 'model', 'spans', 'contention'] as const;
const ASSEMBLY_WORDS: Record<string, string> = {
  parsed: 'Events parsed',
  model: 'Threads and their states rebuilt',
  spans: 'Probe spans measured against their budgets',
  contention: 'Worked out who held the CPUs',
};
/** A dropped trace builds its orrery as the engine reports each real stage: hub, orbits, limb, arms. */
export function OrreryAssembly({ stage }: { stage: string }) {
  const n = ASSEMBLY.indexOf(stage as (typeof ASSEMBLY)[number]) + 1;
  return (
    <div className="orr-assembly-wrap">
      <svg className="orr-assembly" viewBox={`0 0 ${VIEW} ${VIEW}`} aria-hidden="true">
        <circle cx={C} cy={C} r={14} className="orr-asm-hub" style={{ opacity: n >= 1 ? 1 : 0.15 }} />
        {[RAD.kernel, RAD.app0, (RAD.app0 + RAD.appN) / 2, RAD.appN, RAD.idle].map((r) => (
          <circle key={r} cx={C} cy={C} r={r} className="orr-asm-orbit" style={{ opacity: n >= 2 ? 1 : 0 }} />
        ))}
        <circle cx={C} cy={C} r={RAD.limb} className="orr-asm-limb" style={{ opacity: n >= 3 ? 1 : 0 }} />
        {[300, 40].map((a) => {
          const [x, y] = pol(RAD.appN - 14, a);
          return <line key={a} x1={C} y1={C} x2={x} y2={y} className="orr-asm-arm" style={{ opacity: n >= 4 ? 1 : 0 }} />;
        })}
      </svg>
      <p className="orr-assembly-l" aria-live="polite">
        {ASSEMBLY_WORDS[stage] ?? 'Reading the file'}
      </p>
    </div>
  );
}
