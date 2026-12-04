// Pure geometry for the Orrery: radius = priority band, angle = layout only (stable hash, spread in its band),
// limb = the instance in time, sky = every instance of the span. No DOM, no React: unit-tested in apps/web/test.
import type { InstantInterval, InstantScene, InstantThread } from '../../../../packages/trace-engine/src/instant.ts';

export const VIEW = 820;
export const C = 410;
export const RAD = { kernel: 84, app0: 150, appN: 236, idle: 282, limb: 310, sky0: 346, sky1: 396 };

/** Point at radius r and angle deg (0° = 12 o'clock, clockwise). */
export function pol(r: number, deg: number): [number, number] {
  const t = (deg * Math.PI) / 180;
  return [C + r * Math.sin(t), C - r * Math.cos(t)];
}

/** SVG path for a clockwise arc from a0 to a1 degrees; empty when a1 <= a0. */
export function arcPath(r: number, a0: number, a1: number): string {
  if (!(a1 > a0)) return '';
  const b = Math.min(a1, a0 + 359.99);
  const [x0, y0] = pol(r, a0);
  const [x1, y1] = pol(r, b);
  return `M${x0.toFixed(2)},${y0.toFixed(2)}A${r},${r} 0 ${b - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)},${y1.toFixed(2)}`;
}

/** The thread name as recorded, without the process path or the [pid:tid] suffix (the engine's rule). */
export const shortName = (label: string) => label.replace(/\s*\[\d+:\d+\]$/, '').split('/').pop()!;

type Named = { key: string; label: string };
const NAMES = new WeakMap<readonly Named[], Map<string, string>>();

/**
 * The name a reader sees for one of a scene's threads: the recorded name, then its tid when two threads share
 * that name ("tracelogger 4"), then pid:tid when that still clashes. Every view of a scene uses it, so the dial,
 * the ledger, the lanes and the sentences name a thread the same way.
 */
export function threadName(threads: readonly Named[], key: string): string {
  let m = NAMES.get(threads);
  if (!m) {
    const base = (t: Named) => shortName(t.label);
    const tid = (t: Named) => `${base(t)} ${t.key.split(':')[1]}`;
    const tally = (f: (t: Named) => string) => {
      const c = new Map<string, number>();
      for (const t of threads) c.set(f(t), (c.get(f(t)) ?? 0) + 1);
      return c;
    };
    const n1 = tally(base);
    const n2 = tally(tid);
    m = new Map(threads.map((t) => [t.key, n1.get(base(t))! < 2 ? base(t) : n2.get(tid(t))! < 2 ? tid(t) : `${base(t)} ${t.key}`]));
    NAMES.set(threads, m);
  }
  return m.get(key) ?? key;
}

/** The CPU number on its arm; an arm with no thread recorded on that CPU at this time says so. */
export const armTagText = (cpu: number, empty: boolean) => (empty ? `CPU ${cpu} · no record` : `CPU ${cpu}`);

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

export interface Body {
  key: string;
  name: string;
  prio: number | null;
  idle: boolean;
  kernel: boolean;
  inBaseline: boolean | null;
  r: number;
  a: number;
  victim: boolean;
  /** Its name is drawn. On a crowded dial only the threads the scene is about keep a visible name. */
  named: boolean;
  /** The caption of a thread with no counterpart in the baseline; shortened to NEW on a crowded dial. */
  newTag: string | null;
}
export interface Band {
  id: string;
  label: string;
  r: number;
}


/** Rings closer than this (view units) cannot carry their labels apart, so their priorities share a band. */
export const MIN_RING_GAP = 18;
/** More outer bodies than this and the dial is crowded: only the threads the scene is about keep a name. */
export const CROWDED = 14;
/** On a crowded dial the outer bodies leave this arc around 6 o'clock empty for the ring labels. */
const LABEL_GAP = 50;
/** On a crowded dial no other body sits this many degrees either side of the victim. */
const VICTIM_ZONE = 15;

/** Application priorities, highest first, in at most `max` contiguous groups. The victim's priority is always a
 *  group of its own, so a band never mixes threads that go before the victim with ones that go after it. */
export function prioGroups(prios: number[], victim: number | null, max: number): number[][] {
  if (prios.length <= max) return prios.map((p) => [p]);
  const has = victim != null && prios.includes(victim);
  const above = has ? prios.filter((p) => p > victim!) : prios;
  const below = has ? prios.filter((p) => p < victim!) : [];
  const room = max - (has ? 1 : 0);
  // Split the rings between the two sides in proportion to how many priorities each has, at least one each.
  let na = above.length && below.length ? Math.max(1, Math.round((room * above.length) / (above.length + below.length))) : above.length ? room : 0;
  if (below.length) na = Math.min(na, room - 1);
  const nb = room - na;
  const split = (xs: number[], k: number) => {
    const n = Math.min(k, xs.length);
    return Array.from({ length: n }, (_, i) => xs.slice(Math.round((i * xs.length) / n), Math.round(((i + 1) * xs.length) / n)));
  };
  return [...split(above, na), ...(has ? [[victim!]] : []), ...split(below, nb)];
}

export function layout(scene: InstantScene): { bodies: Body[]; bands: Band[]; labelAngle: number } {
  const ts = scene.threads;
  const kernel = ts.filter((t) => t.kernel && !t.idle);
  const idle = ts.filter((t) => t.idle);
  const app = ts.filter((t) => !t.kernel && !t.idle);
  const prios = [...new Set(app.map((t) => t.prio ?? -1))].sort((p, q) => q - p);
  const bands: Band[] = [];
  const members = new Map<string, InstantThread[]>();
  if (kernel.length) {
    const ps = [...new Set(kernel.map((t) => t.prio ?? 0))].sort((p, q) => p - q);
    bands.push({ id: 'kernel', label: `KERNEL · PRIO ${ps.length > 1 ? `${ps[0]}–${ps[ps.length - 1]}` : ps[0]}`, r: RAD.kernel });
    members.set('kernel', kernel);
  }
  const groups = prioGroups(prios, scene.span.prio ?? null, Math.floor((RAD.appN - RAD.app0) / MIN_RING_GAP) + 1);
  groups.forEach((g, i) => {
    const r = groups.length === 1 ? (RAD.app0 + RAD.appN) / 2 : RAD.app0 + ((RAD.appN - RAD.app0) * i) / (groups.length - 1);
    const lo = g[g.length - 1];
    const hi = g[0];
    const name = (p: number) => (p < 0 ? '?' : String(p));
    const id = g.length === 1 ? `p${hi}` : `p${lo}-${hi}`;
    bands.push({ id, label: g.length === 1 ? `PRIO ${name(hi)}` : `PRIO ${name(lo)}–${name(hi)}`, r });
    members.set(id, app.filter((t) => g.includes(t.prio ?? -1)));
  });
  if (idle.length) {
    bands.push({ id: 'idle', label: 'IDLE', r: RAD.idle });
    members.set('idle', idle);
  }
  // Angles are layout only. Every body outside the kernel ring gets its own sector of the circle (so labels on
  // different rings never meet), the victim sits at 9 o'clock, and the rest follow a stable hash of their key.
  // The kernel ring is spread the same way on its own, half a sector off.
  const bandOf = new Map<string, Band>();
  for (const b of bands) for (const t of members.get(b.id)!) bandOf.set(t.key, b);
  const byHash = (p: InstantThread, q: InstantThread) => hash(p.key) - hash(q.key) || p.key.localeCompare(q.key);
  const outer = [...app, ...idle].sort(byHash);
  const vi = outer.findIndex((t) => t.key === scene.span.victim);
  if (vi > 0) outer.unshift(...outer.splice(vi, 1));
  const inner = [...kernel].sort(byHash);
  const nameOf = (t: InstantThread) => threadName(ts, t.key);
  const crowded = outer.length > CROWDED;
  // On a crowded dial a name is kept by the victim, threads new in this build, and the threads the ledger lists
  // (they ran while the victim waited); the rest keep their dot and their tooltip.
  const ledgered = new Set(scene.ledger.filter((r) => r.ns >= 1000).map((r) => r.key));
  const keep = (t: InstantThread) => !crowded || t.key === scene.span.victim || t.inBaseline === false || ledgered.has(t.key);
  const body = (t: InstantThread, a: number): Body => ({
    key: t.key,
    name: nameOf(t),
    prio: t.prio,
    idle: t.idle,
    kernel: t.kernel,
    inBaseline: t.inBaseline,
    r: bandOf.get(t.key)!.r,
    a: ((a % 360) + 360) % 360,
    victim: t.key === scene.span.victim,
    named: !(t.kernel && !t.idle) && keep(t),
    newTag: t.inBaseline === false ? (crowded ? 'NEW' : 'NEW IN THIS BUILD') : null,
  });
  const place = (list: InstantThread[], start: number) => list.map((t, i) => body(t, start + (i * 360) / list.length));
  if (!crowded) {
    // Ring labels go in the middle of the outer sector nearest 6 o'clock. Kernel bodies start one kernel half-step
    // past it, which puts them between outer sectors whenever the counts divide (2 CPUs: 4 kernel, 8 outer).
    const sector = 360 / Math.max(1, outer.length);
    const labelAngle = 270 + sector / 2 + Math.round((180 - 270 - sector / 2) / sector) * sector;
    const bodies = [...place(inner, labelAngle + 180 / Math.max(1, inner.length)), ...place(outer, 270)];
    return { bodies, bands, labelAngle: ((labelAngle % 360) + 360) % 360 };
  }
  // Crowded: the victim alone at 9 o'clock with VICTIM_ZONE degrees clear on each side for its name and caption,
  // the rest on an even grid over what is left of the circle minus an empty arc around 6 o'clock for the ring
  // labels. Named bodies are dealt out evenly over the grid, so their names sit apart.
  const rest = outer.filter((t) => t.key !== scene.span.victim);
  const lo = 180 + LABEL_GAP / 2;
  const hi = 540 - LABEL_GAP / 2;
  const step = (hi - lo - 2 * VICTIM_ZONE) / Math.max(1, rest.length - 1);
  const slots: number[] = [];
  for (let a = 270 + VICTIM_ZONE; a <= hi + 1e-9; a += step) slots.push(a);
  for (let a = 270 - VICTIM_ZONE; a >= lo - 1e-9; a -= step) slots.push(a);
  const named = rest.filter(keep);
  const plain = rest.filter((t) => !keep(t));
  const use = slots.slice(0, rest.length);
  // Named bodies keep 25° clear of the victim, whose name and caption are centred on its dot, when there is room.
  const off = (a: number) => Math.abs(((a - 270 + 540) % 360) - 180);
  const wide = use.map((_, i) => i).filter((i) => off(use[i]) >= 25);
  const cand = wide.length >= named.length ? wide : use.map((_, i) => i);
  const pick = named.map((_, i) => cand[Math.floor(((i + 0.5) * cand.length) / named.length)]);
  const angle = new Map<string, number>();
  named.forEach((t, i) => angle.set(t.key, use[pick[i]]));
  const taken = new Set(pick);
  const left = use.filter((_, i) => !taken.has(i));
  plain.forEach((t, i) => angle.set(t.key, left[i]));
  const victim = outer.find((t) => t.key === scene.span.victim);
  const outerBodies = [...(victim ? [body(victim, 270)] : []), ...rest.map((t) => body(t, angle.get(t.key)!))];
  const lay = { bodies: [...place(inner, 180 + 180 / Math.max(1, inner.length)), ...outerBodies], bands, labelAngle: 180 };
  // Last, the names in order of importance (the victim, then the threads that ran longest while it waited, then
  // the new ones). A name that would touch a name kept before it, a ring label, the hub caption, another body's
  // dot (with room for its READY halo) or the limb first tries trading places with the nearest body whose name is
  // not kept yet; if no place is clear it goes back to its tooltip.
  const ns = new Map(scene.ledger.map((r) => [r.key, r.ns]));
  const order = lay.bodies.filter((b) => b.named).sort((p, q) => Number(q.victim) - Number(p.victim) || (ns.get(q.key) ?? -1) - (ns.get(p.key) ?? -1) || p.key.localeCompare(q.key));
  const kept: Box[] = fixedLabelBoxes(lay).map((q) => q.box);
  const done = new Set<string>();
  const dotOf = (b: Body) => disc(...pol(b.r, b.a), b.victim ? 17 : 12);
  const inside = (q: Box) => [[q[0], q[1]], [q[2], q[1]], [q[0], q[3]], [q[2], q[3]]].every(([x, y]) => Math.hypot(x - C, y - C) <= RAD.limb - 16);
  const cap = victimCaption(scene);
  const clear = (b: Body) => {
    const mine = labelBoxes([b], cap).map((q) => q.box);
    return mine.every((m) => inside(m) && !kept.some((k) => overlaps(m, k)) && !lay.bodies.some((o) => o !== b && overlaps(m, dotOf(o)))) ? mine : null;
  };
  // A body that moves must not drop its dot on a name already kept.
  const dotFree = (o: Body) => !kept.some((k) => overlaps(dotOf(o), k));
  const movable = outerBodies.filter((o) => !o.victim);
  const gap = (p: number, q: number) => Math.abs(((p - q + 540) % 360) - 180);
  for (const b of order) {
    // The victim always keeps its name and caption; everything else is placed around them.
    let mine = b.victim ? labelBoxes([b], cap).map((q) => q.box) : clear(b);
    if (!mine && !b.victim) {
      for (const o of movable.filter((o) => o !== b && !done.has(o.key)).sort((p, q) => gap(p.a, b.a) - gap(q.a, b.a))) {
        [b.a, o.a] = [o.a, b.a];
        mine = clear(b);
        if (mine && dotFree(o)) break;
        mine = null;
        [b.a, o.a] = [o.a, b.a];
      }
    }
    if (mine) {
      kept.push(...mine);
      done.add(b.key);
    } else {
      b.named = false;
      b.newTag = null;
    }
  }
  return lay;
}

const overlaps = (a: Box, b: Box) => Math.min(a[2], b[2]) > Math.max(a[0], b[0]) && Math.min(a[3], b[3]) > Math.max(a[1], b[1]);

/** The interval of thread t that contains time x, or null. */
export function stateAt(t: InstantThread, x: number): InstantInterval | null {
  let lo = 0;
  let hi = t.iv.length - 1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    const iv = t.iv[m];
    if (x < iv[0]) hi = m - 1;
    else if (x >= iv[1]) lo = m + 1;
    else return iv;
  }
  return null;
}

/** The thread RUNNING on cpu at time x, or null. */
export function onCpu(scene: InstantScene, cpu: number, x: number): InstantThread | null {
  for (const t of scene.threads) {
    const iv = stateAt(t, x);
    if (iv && iv[2] === 'RUNNING' && iv[3] === cpu) return t;
  }
  return null;
}

function victimReady(scene: InstantScene): [number, number][] {
  const v = scene.threads.find((t) => t.key === scene.span.victim);
  return (v?.iv ?? [])
    .filter((i) => i[2] === 'READY')
    .map((i) => [Math.max(i[0], 0), Math.min(i[1], scene.instance.durationNs)] as [number, number])
    .filter(([a, b]) => b > a);
}

/** ns each ledger thread ran while the victim was READY inside the instance, up to time x. */
export function ledgerAt(scene: InstantScene, x: number): Map<string, number> {
  const out = new Map<string, number>();
  const ready = victimReady(scene);
  for (const row of scene.ledger) {
    const t = scene.threads.find((q) => q.key === row.key);
    if (!t) continue;
    let ns = 0;
    for (const [a, b0] of ready) {
      const b = Math.min(b0, x);
      if (b <= a) continue;
      for (const iv of t.iv) {
        if (iv[2] !== 'RUNNING') continue;
        const lo = Math.max(a, iv[0]);
        const hi = Math.min(b, iv[1]);
        if (hi > lo) ns += hi - lo;
      }
    }
    if (ns > 0) out.set(row.key, ns);
  }
  return out;
}

/** How long the victim had been READY inside the instance by time x. */
export function readyUpTo(scene: InstantScene, x: number): number {
  let ns = 0;
  for (const [a, b] of victimReady(scene)) ns += Math.max(0, Math.min(b, x) - a);
  return ns;
}

/** CPU time while the victim waited that the ledger cannot name: CPUs × wait, minus every row. Never negative. */
export function ledgerRest(scene: InstantScene, at: Map<string, number>, x: number): number {
  let named = 0;
  for (const v of at.values()) named += v;
  return Math.max(0, scene.trace.cpus * readyUpTo(scene, x) - named);
}

/** The ledger rows worth a line: 1 µs or more, and always an application thread at or above the victim's
 *  priority, because the pick text counts (and may name) those whatever their size. */
export function ledgerRows(scene: InstantScene): InstantScene['ledger'] {
  const vp = scene.span.prio ?? Infinity;
  return scene.ledger.filter((r) => {
    if (r.ns >= 1000) return true;
    const t = scene.threads.find((q) => q.key === r.key);
    return !!t && !t.kernel && !t.idle && (t.prio ?? -1) >= vp && r.ns > 0;
  });
}

/** Degrees on the limb for a time relative to release (window start = 0°, window end = 360°). */
export const timeAngle = (scene: InstantScene, ns: number) => ((ns - scene.windowNs[0]) / (scene.windowNs[1] - scene.windowNs[0])) * 360;

/** The sky's inner edge: runs this short or shorter sit on it. */
export const SKY_MIN_US = 40;
const SKY_MAX = new WeakMap<InstantScene, number>();
/** The sky's outer edge in µs: 30 ms, or the scene's slowest run when that is longer (once per scene). */
export function skyMaxUs(scene: InstantScene): number {
  let v = SKY_MAX.get(scene);
  if (v == null) {
    v = 30_000;
    for (const s of scene.sky) if (s[1] > v) v = s[1];
    SKY_MAX.set(scene, v);
  }
  return v;
}
const skyR = (scene: InstantScene, durUs: number, maxUs = skyMaxUs(scene)) =>
  RAD.sky0 + Math.min(1, Math.max(0, Math.log10(Math.max(durUs, 1) / SKY_MIN_US) / Math.log10(maxUs / SKY_MIN_US))) * (RAD.sky1 - RAD.sky0);
/** Sky dot: angle = start in the capture, radius = log duration. Pass maxUs to put two skies on one scale. */
export const skyPoint = (scene: InstantScene, startUs: number, durUs: number, maxUs?: number) => pol(skyR(scene, durUs, maxUs), ((startUs * 1000) / scene.trace.durationNs) * 360);
export const skyBudgetRadius = (scene: InstantScene, maxUs?: number) => (scene.span.budgetNs ? skyR(scene, scene.span.budgetNs / 1000, maxUs) : null);

/** A duration in µs, short: "400 µs", "106.1 ms". */
export const skyDur = (us: number) => (us >= 1000 ? `${+(us / 1000).toFixed(1)} ms` : `${+us.toFixed(1)} µs`);

/** The sky's scale in words: the inner and outer edge of the log-scale duration axis. */
export const skyScaleWords = (scene: InstantScene, maxUs = skyMaxUs(scene)) =>
  `log scale, ${SKY_MIN_US} µs or less at the inner edge, ${skyDur(maxUs)} at the outer`;

/** A sky on its own, in one sentence for screen readers: its runs, its scale and how many missed the budget. */
export function skyWords(scene: InstantScene, maxUs = skyMaxUs(scene)): string {
  const b = scene.span.budgetNs;
  const head = `${scene.sky.length.toLocaleString('en-US')} runs of ${scene.span.name ?? 'the span'}, placed around by start time in the capture and outward by duration (${skyScaleWords(scene, maxUs)}).`;
  return b == null ? head : `${head} ${scene.totals.misses.toLocaleString('en-US')} ran over the ${skyDur(b / 1000)} budget: red, outside the dashed ring.`;
}

/** How many times slower than real time the window plays in playMs. */
export const slowdown = (scene: InstantScene, playMs: number) => playMs / ((scene.windowNs[1] - scene.windowNs[0]) / 1e6);

/** The middle of the longest stretch where the victim was READY and every CPU ran a non-idle thread at or above its priority. */
export function peakTime(scene: InstantScene): number {
  const vp = scene.span.prio ?? -Infinity;
  const pts = new Set<number>();
  for (const t of scene.threads) for (const iv of t.iv) {
    pts.add(iv[0]);
    pts.add(iv[1]);
  }
  const ps = [...pts].filter((p) => p >= 0 && p <= scene.instance.durationNs).sort((a, b) => a - b);
  const v = scene.threads.find((t) => t.key === scene.span.victim)!;
  let best: [number, number] | null = null;
  let run: number | null = null;
  for (let i = 0; i + 1 < ps.length; i++) {
    const mid = (ps[i] + ps[i + 1]) / 2;
    let held = stateAt(v, mid)?.[2] === 'READY';
    for (let c = 0; held && c < scene.trace.cpus; c++) {
      const t = onCpu(scene, c, mid);
      held = !!t && !t.idle && (t.prio ?? -1) >= vp;
    }
    if (held) {
      run ??= ps[i];
      if (!best || ps[i + 1] - run > best[1] - best[0]) best = [run, ps[i + 1]];
    } else run = null;
  }
  if (best) return (best[0] + best[1]) / 2;
  const ready = victimReady(scene).sort((p, q) => q[1] - q[0] - (p[1] - p[0]))[0];
  return ready ? (ready[0] + ready[1]) / 2 : 0;
}

const us = (ns: number) => (ns / 1000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const STATE_WORDS: Record<string, string> = { RUNNING: 'running', READY: 'waiting for a CPU' };

/** One sentence for screen readers: the time, the victim's state and what each CPU ran. */
export function describe(scene: InstantScene, x: number): string {
  const v = scene.threads.find((t) => t.key === scene.span.victim)!;
  const st = stateAt(v, x)?.[2];
  const cpus = Array.from({ length: scene.trace.cpus }, (_, c) => {
    const t = onCpu(scene, c, x);
    return `CPU ${c}: ${t ? threadName(scene.threads, t.key) : 'no thread recorded'}`;
  });
  const b = scene.span.budgetNs;
  const phase = x < 0 ? 'before release' : x > scene.instance.durationNs ? 'after completion' : b != null && x > b ? 'over budget' : 'inside the cycle';
  return `${us(x)} µs from release, ${phase}. ${threadName(scene.threads, v.key)} ${st ? STATE_WORDS[st] ?? st.toLowerCase() : 'not recorded'}. ${cpus.join('. ')}.`;
}

/** Keyboard steps for the crank: arrows 10 µs, PageUp/PageDown 100 µs, Home/End = release/completion. */
export function crankStep(scene: InstantScene, x: number, key: string): number | null {
  const clamp = (v: number) => Math.min(scene.windowNs[1], Math.max(scene.windowNs[0], v));
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return clamp(x + 10_000);
    case 'ArrowLeft':
    case 'ArrowDown':
      return clamp(x - 10_000);
    case 'PageUp':
      return clamp(x + 100_000);
    case 'PageDown':
      return clamp(x - 100_000);
    case 'Home':
      return 0;
    case 'End':
      return scene.instance.durationNs;
    default:
      return null;
  }
}

/** Link to the Instant view at an absolute time; with the span when the caller knows it. */
export const instantHref = (traceId: string, at: number, span?: string) =>
  `#/t/${encodeURIComponent(traceId)}/instant?pick=at:${Math.round(at)}${span ? `&span=${encodeURIComponent(span)}` : ''}`;

/** The caption under the victim: only what the scene shows (null when it neither missed, met, nor waited). */
export function victimCaption(scene: InstantScene): string | null {
  const b = scene.span.budgetNs;
  if (b != null) return scene.instance.durationNs > b ? 'MISSED ITS DEADLINE' : 'MET ITS DEADLINE';
  return scene.readyNs > 0 ? 'WAITED FOR A CPU' : null;
}

/** The word on the end mark: a fallback instance is a wait, a budgeted run is done, any other run ran. */
export const endWord = (scene: InstantScene) => (scene.pick.rule === 'ready-latency' ? 'waited' : scene.span.budgetNs != null ? 'done' : 'ran');

/** Limb tick step on a 1-2-5 ladder (about 60 ticks over the window) and a labelled tick every 5 steps. */
export function limbTicks(scene: InstantScene): { step: number; major: number } {
  const raw = (scene.windowNs[1] - scene.windowNs[0]) / 60;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
  return { step, major: step * 5 };
}

export type Anchor = 'start' | 'middle' | 'end';
/** Where a body's name and caption go. Labels go outward, except on the outermost rings, where they turn inward
 *  so they never cross the limb; captions stack above the name at the top of the dial, below it elsewhere. */
export function labelSpot(b: Body): { nx: number; ny: number; anchor: Anchor; capX: number; capY: number } {
  const [px, py] = pol(b.r, b.a);
  const inward = b.r >= 230;
  const [lx, ly] = pol(inward ? b.r - 22 : b.r + (b.r < 120 ? 26 : 30), b.a);
  const sin = Math.sin((b.a * Math.PI) / 180) * (inward ? -1 : 1);
  const cos = Math.cos((b.a * Math.PI) / 180) * (inward ? -1 : 1);
  const anchor: Anchor = b.victim ? 'middle' : sin > 0.3 ? 'start' : sin < -0.3 ? 'end' : 'middle';
  const up = !b.victim && cos > 0.5;
  return {
    nx: b.victim ? px : lx,
    ny: b.victim ? py - 26 : up ? ly : ly + 5,
    anchor,
    capX: b.victim ? px : lx,
    capY: b.victim ? py + 36 : up ? ly - 22 : ly + 19,
  };
}

// Text boxes in view units, estimated from the CSS sizes (.orr-name 19 px italic serif, .orr-mono-s 11 px mono
// with .06em tracking), generous rather than tight.
type Box = [number, number, number, number];
function textBox(x: number, y: number, w: number, asc: number, desc: number, anchor: Anchor): Box {
  const x0 = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2;
  return [x0 - 2, y - asc - 2, x0 + w + 2, y + desc + 2];
}
const monoW = (s: string) => s.length * 7.4;
/** The box of an arm tag whose spot is (x, y); the text baseline sits 4 units below the spot. */
export const tagBox = (x: number, y: number, text: string): Box => textBox(x, y + 4, monoW(text), 9, 3, 'middle');

/** Every visible name and caption box: kernel threads carry no visible name, new threads and the victim a caption. */
export function labelBoxes(bodies: Body[], victimCaption: string | null): { text: string; box: Box }[] {
  const out: { text: string; box: Box }[] = [];
  for (const b of bodies) {
    const s = labelSpot(b);
    if (b.named) out.push({ text: b.name, box: textBox(s.nx, s.ny, b.name.length * 9.5, 15, 5, s.anchor) });
    const cap = b.newTag ?? (b.victim ? victimCaption : null);
    if (cap) out.push({ text: cap, box: textBox(s.capX, s.capY, monoW(cap), 9, 3, s.anchor) });
  }
  return out;
}

/** Where an arm's CPU tag goes: on the arm, just inside the body it points at, slid further in while it would
 *  sit on a name or caption (a name on an outer ring is drawn inward, along the arm). Empty arms: near the hub. */
export function armTagSpot(target: Body | undefined, a: number, text: string, avoid: Box[]): [number, number] {
  const at = (r: number, dy: number): [number, number] => {
    const [x, y] = pol(r, a);
    return [x, y + dy];
  };
  // The lens ring (r = 15) drawn around the thread the arm points at is an obstacle too, with 3 units to spare.
  const all = target ? [...avoid, disc(...pol(target.r, target.a), 18)] : avoid;
  const clear = ([x, y]: [number, number]) => {
    const t = tagBox(x, y, text);
    return all.every((q) => Math.min(t[2], q[2]) <= Math.max(t[0], q[0]) || Math.min(t[3], q[3]) <= Math.max(t[1], q[1]));
  };
  // On the arm first: the preferred spot, then inward to the hub, then outward up to the body's lens (or a little
  // past an empty arm). Only if the whole arm is covered does the tag step just above or below it.
  const r0 = target ? Math.max(44, target.r - 34) : 44;
  const rMax = target ? Math.max(r0, target.r - 16) : 120;
  for (const dy of [0, -14, 14, -24, 24]) {
    for (let r = r0; r >= 44; r -= 4) if (clear(at(r, dy))) return at(r, dy);
    for (let r = r0 + 4; r <= rMax; r += 4) if (clear(at(r, dy))) return at(r, dy);
  }
  return at(r0, 0);
}

// Labels near the hub are stacked on two narrow lines: one wide line would block the kernel ring, whose dots
// sit 360/n degrees apart at r = RAD.kernel.
/** The caption under the hub, one entry per line (baselines). */
export const HUB_LINES: { text: string; y: number }[] = [
  { text: 'procnto', y: C + 40 },
  { text: 'microkernel', y: C + 53 },
];
/** A ring label as drawn, one entry per line: the kernel ring's "KERNEL · PRIO a–b" goes on two lines. */
export const ringLabelLines = (label: string): string[] => (label.startsWith('KERNEL · ') ? ['KERNEL', label.slice('KERNEL · '.length)] : [label]);
const ringW = (s: string) => s.length * 7.6;
/** The box around the whole hub caption. */
export const hubCaptionBox = (): Box => {
  const bs = HUB_LINES.map((l) => textBox(C, l.y, monoW(l.text), 9, 3, 'middle'));
  return [Math.min(...bs.map((b) => b[0])), bs[0][1], Math.max(...bs.map((b) => b[2])), bs[bs.length - 1][3]];
};

/** Ring labels and the hub caption, as drawn: one box per line of text. */
export function fixedLabelBoxes(lay: { bands: Band[]; labelAngle: number }): { text: string; box: Box }[] {
  const out = HUB_LINES.map((l) => ({ text: l.text, box: textBox(C, l.y, monoW(l.text), 9, 3, 'middle') }));
  for (const b of lay.bands) {
    if (b.id === 'idle') continue;
    const [lx, ly] = pol(b.r, lay.labelAngle);
    ringLabelLines(b.label).forEach((t, i) => out.push({ text: t, box: textBox(lx, ly + 14 + i * 12, ringW(t), 8, 3, 'middle') }));
  }
  return out;
}

const disc = (x: number, y: number, r: number): Box => [x - r, y - r, x + r, y + r];
/** Everything a CPU tag must stay off: names, captions, ring labels, the hub caption and every thread's dot. */
export function tagObstacles(lay: { bodies: Body[]; bands: Band[]; labelAngle: number }, victimCaption: string | null): Box[] {
  const dots = lay.bodies.map((b) => disc(...pol(b.r, b.a), b.victim ? 13 : 8));
  return [...labelBoxes(lay.bodies, victimCaption).map((q) => q.box), ...fixedLabelBoxes(lay).map((q) => q.box), ...dots];
}
