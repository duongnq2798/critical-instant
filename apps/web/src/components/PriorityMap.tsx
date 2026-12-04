// Before / after as three small priority maps on one shared scale: the control loop's ring is the same in each, so
// the new load threads are seen moving from inside it (they go first) to outside it (the fix). Every mark comes from
// public/story/three-runs.json; radius is the rank of the priority and the angle is layout only.
import type { ReactElement } from 'react';
import { MINI, miniAngles, miniRings } from '../storyModel.ts';
import type { StoryBody, StoryRun } from '../storyModel.ts';

const C = 150;
const VIEWBOX = "-16 20 332 244";
const pol = (r: number, deg: number): [number, number] => {
  const t = (deg * Math.PI) / 180;
  return [C + r * Math.sin(t), C - r * Math.cos(t)];
};
const star = (x: number, y: number, s: number) =>
  `M${x},${y - s}L${x + s * 0.28},${y - s * 0.28}L${x + s},${y}L${x + s * 0.28},${y + s * 0.28}L${x},${y + s}L${x - s * 0.28},${y + s * 0.28}L${x - s},${y}L${x - s * 0.28},${y - s * 0.28}Z`;
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const WORD: Record<string, string> = { baseline: 'Baseline', regression: 'Regression', rerun: 'Baseline, run again', fix: 'Fix' };

function Map1({ run, prev, rings, angles }: { run: StoryRun; prev?: StoryRun; rings: { prio: number; r: number }[]; angles: Map<string, number> }) {
  const victim = run.map.find((b) => b.victim)!;
  const rOf = (p: number) => rings.find((x) => x.prio === p)!.r;
  const ahead = run.map.filter((b) => b.ahead);
  const above = run.map.filter((b) => b.own && !b.victim && b.prio > victim.prio).map((b) => `${b.name} (${b.prio})`);
  // Threads whose priority changed since the map before this one: drawn with a ghost where they were.
  const moved = new Map<string, number>();
  for (const b of run.map) {
    const p = prev?.map.find((q) => q.name === b.name);
    if (p && p.prio !== b.prio) moved.set(b.name, p.prio);
  }
  const movedText = [...moved].map(([n, p]) => `${n} moved from priority ${p} to ${run.map.find((b) => b.name === n)!.prio}`);
  const label = `${WORD[run.role]}: ${victim.name} at priority ${victim.prio}. ${above.length ? `Above it: ${list(above)}. ` : ''}${movedText.length ? `${list(movedText)}. ` : ''}Went ahead of it while it waited: ${list(ahead.map((b) => b.name)) || 'none'}.`;
  const body = (b: StoryBody): ReactElement => {
    const deg = angles.get(b.name) ?? 0;
    const r = rOf(b.prio);
    const [x, y] = pol(r, deg);
    const [lx, ly] = pol(r + 12, deg);
    const sin = Math.sin((deg * Math.PI) / 180);
    const anchor = b.victim ? 'middle' : sin > 0.3 ? 'start' : sin < -0.3 ? 'end' : 'middle';
    const cos = Math.cos((deg * Math.PI) / 180);
    const cls = `pm-body${b.ahead ? ' is-ahead' : ''}${b.isNew ? ' is-new' : ''}${b.victim ? ' is-victim' : ''}`;
    const was = moved.get(b.name);
    const [gx, gy] = was != null ? pol(rOf(was), deg) : [0, 0];
    const dir = was != null && rOf(was) < r ? 1 : -1;
    const [ax, ay] = pol(r - dir * 10, deg);
    return (
      <g key={b.name} className={cls}>
        <title>{`${b.name}, priority ${b.prio}${was != null ? ` (was ${was})` : ''}${b.own ? '' : ', another program'}${b.isNew ? ', new in this build' : ''}${b.ahead ? `, went ahead of ${victim.name}` : ''}`}</title>
        {was != null && (
          <g className="pm-moved" aria-hidden="true">
            <path d={star(gx, gy, 6.5)} className="pm-ghost" />
            <line x1={gx} y1={gy} x2={ax} y2={ay} markerEnd={`url(#pm-arrow-${run.role})`} />
          </g>
        )}
        {b.victim && <circle cx={x} cy={y} r={11} className="orr-halo" />}
        {b.isNew ? <path d={star(x, y, 8.5)} className="pm-star" /> : <circle cx={x} cy={y} r={b.victim ? 6.5 : 5} className="pm-dot" />}
        <text x={b.victim ? x : lx} y={b.victim ? y - 19 : cos > 0.5 ? ly : ly + 5} textAnchor={anchor} className={`pm-name${b.ahead || b.victim || b.isNew ? '' : ' is-quiet'}`}>
          {b.name}
        </text>
      </g>
    );
  };
  return (
    <figure className={`pm pm-${run.role}`}>
      <svg viewBox={VIEWBOX} role="img" aria-label={label}>
        {moved.size > 0 && (
          <defs>
            <marker id={`pm-arrow-${run.role}`} viewBox="0 0 6 6" refX="5" refY="3" markerWidth="5" markerHeight="5" orient="auto">
              <path d="M0,0L6,3L0,6Z" className="pm-arrow-head" />
            </marker>
          </defs>
        )}
        {rings.map(({ prio, r }) => {
          const [x, y] = pol(r, MINI.labelAngle);
          const mine = prio === victim.prio;
          return (
            <g key={prio} aria-hidden="true">
              <circle cx={C} cy={C} r={r} className={mine ? 'pm-ring is-victim' : 'pm-ring'} />
              <text x={x} y={y + 4} textAnchor="middle" className="pm-ring-l">
                {prio}
              </text>
            </g>
          );
        })}
        <circle cx={C} cy={C} r={7} className="pm-hub" aria-hidden="true" />
        {run.map.map(body)}
      </svg>
      <figcaption>
        <span className="pm-t">{WORD[run.role]}</span>
        <span className="pm-c">
          Went ahead of {victim.name}: {ahead.length ? ahead.map((b, i) => (
            <span key={b.name}>
              {i ? ', ' : ''}
              <b className={b.isNew ? 'is-new' : ''}>{b.name}</b>
            </span>
          )) : 'nobody'}
        </span>
      </figcaption>
    </figure>
  );
}

const K = 22;
export function PriorityMaps({ runs }: { runs: StoryRun[] }) {
  const rings = miniRings(runs);
  const angles = miniAngles(runs);
  const victim = runs[0].map.find((b) => b.victim)!;
  const anyMoved = runs.some((r, i) => i > 0 && r.map.some((b) => runs[i - 1].map.some((q) => q.name === b.name && q.prio !== b.prio)));
  return (
    <div className="pm-wrap">
      <div className="pm-strip">
        {runs.map((r, i) => (
          <Map1 key={r.role} run={r} prev={runs[i - 1]} rings={rings} angles={angles} />
        ))}
      </div>
      <ul className="orr-key pm-key">
        <li>
          <svg width={K} height={K} viewBox={`0 0 ${K} ${K}`} aria-hidden="true"><circle cx={K / 2} cy={K / 2} r={9} className="orr-orbit" /><circle cx={K / 2} cy={K / 2} r={4.5} className="orr-orbit" /><circle cx={K / 2} cy={K / 2} r={2.5} fill="currentColor" /></svg>
          Closer to the centre = goes first (higher priority, number on the ring)
        </li>
        <li>
          <svg width={K} height={K} viewBox={`0 0 ${K} ${K}`} aria-hidden="true"><circle cx={K / 2} cy={K / 2} r={9} className="pm-ring is-victim" /></svg>
          {victim.name}'s ring, the same in all three
        </li>
        <li>
          <svg width={K} height={K} viewBox={`0 0 ${K} ${K}`} aria-hidden="true"><circle cx={7} cy={K / 2} r={5} className="pm-dot pm-fill" /><circle cx={17} cy={K / 2} r={4} className="pm-dot" /></svg>
          Filled = went ahead of {victim.name} while it waited; hollow = did not
        </li>
        <li>
          <svg width={K} height={K} viewBox={`0 0 ${K} ${K}`} aria-hidden="true"><path d={star(K / 2, K / 2, 8)} className="pm-star" /></svg>
          Red star = not in the baseline
        </li>
        {anyMoved && (
          <li>
            <svg width={K} height={K} viewBox={`0 0 ${K} ${K}`} aria-hidden="true"><path d={star(5, K / 2, 4.5)} className="pm-ghost" /><line x1={9} y1={K / 2} x2={19} y2={K / 2} className="pm-key-move" /><path d={`M${K - 3},${K / 2 - 3}L${K},${K / 2}L${K - 3},${K / 2 + 3}Z`} className="pm-arrow-head" /></svg>
            Dashed star and arrow = where it sat in the map before
          </li>
        )}
      </ul>
    </div>
  );
}
