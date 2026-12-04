// The orrery at its peak time, drawn on a canvas (for the PNG evidence card). Same geometry as the SVG.
import type { InstantScene } from '../api.ts';
import { C, RAD, labelSpot, layout, onCpu, peakTime, pol, skyBudgetRadius, skyPoint, stateAt, timeAngle } from './orreryGeom.ts';

export function drawOrrery(ctx: CanvasRenderingContext2D, scene: InstantScene, cx: number, cy: number, size: number, col: Record<string, string>) {
  const k = size / 820;
  const P = (r: number, a: number): [number, number] => {
    const [x, y] = pol(r, a);
    return [cx + (x - C) * k, cy + (y - C) * k];
  };
  const x = peakTime(scene);
  ctx.save();
  // the sky's unobserved stretches (trace time with no events), as bands under the runs, as on screen
  const D = scene.trace.durationNs;
  ctx.strokeStyle = col.surface2 ?? col.lineMajor;
  ctx.lineWidth = (RAD.sky1 - RAD.sky0) * k;
  for (const [a, b] of scene.gaps) {
    if ((b - a) * 1000 < D / 720) continue;
    ctx.beginPath();
    ctx.arc(cx, cy, ((RAD.sky0 + RAD.sky1) / 2) * k, (((a * 1000) / D) * 360 - 90) * (Math.PI / 180), (((b * 1000) / D) * 360 - 90) * (Math.PI / 180));
    ctx.stroke();
  }
  // the sky: every instance of the span, misses in red
  for (const [s, d] of scene.sky) {
    const [px, py] = skyPoint(scene, s, d);
    const over = scene.span.budgetNs != null && d * 1000 > scene.span.budgetNs;
    ctx.fillStyle = over ? col.crit : col.lineStrong;
    ctx.globalAlpha = over ? 0.85 : 0.5;
    ctx.beginPath();
    ctx.arc(cx + (px - C) * k, cy + (py - C) * k, over ? 1.4 : 1, 0, 7);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  // the budget on the sky's scale: runs outside this dashed ring missed it
  const br = skyBudgetRadius(scene);
  if (br) {
    ctx.strokeStyle = col.warn;
    ctx.lineWidth = 0.9;
    ctx.globalAlpha = 0.8;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.arc(cx, cy, br * k, 0, 7);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = col.ink;
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.arc(cx, cy, (RAD.limb + 14) * k, 0, 7);
  ctx.stroke();
  // the limb: the victim's instance in time, running and waiting
  const v = scene.threads.find((t) => t.key === scene.span.victim)!;
  ctx.lineWidth = 9 * k;
  for (const i of v.iv) {
    if (i[2] !== 'RUNNING' && i[2] !== 'READY') continue;
    const a0 = timeAngle(scene, Math.max(i[0], scene.windowNs[0]));
    const a1 = timeAngle(scene, Math.min(i[1], scene.windowNs[1]));
    ctx.strokeStyle = i[2] === 'RUNNING' ? col.accent : col.ready;
    ctx.beginPath();
    ctx.arc(cx, cy, RAD.limb * k, ((a0 - 90) * Math.PI) / 180, ((a1 - 90) * Math.PI) / 180);
    ctx.stroke();
  }
  const lay = layout(scene);
  ctx.setLineDash([2, 3]);
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = col.lineMajor;
  for (const b of lay.bands) {
    ctx.beginPath();
    ctx.arc(cx, cy, b.r * k, 0, 7);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  // one arm per CPU, to the thread it ran at the peak
  ctx.strokeStyle = col.accent;
  ctx.lineWidth = 3;
  for (let c = 0; c < scene.trace.cpus; c++) {
    const t = onCpu(scene, c, x);
    const b = t && lay.bodies.find((q) => q.key === t.key);
    if (!b) continue;
    const [x0, y0] = P(20, b.a);
    const [x1, y1] = P(b.r - 14, b.a);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  ctx.fillStyle = col.ink;
  ctx.beginPath();
  ctx.arc(cx, cy, 12 * k, 0, 7);
  ctx.fill();
  for (const b of lay.bodies) {
    const t = scene.threads.find((q) => q.key === b.key)!;
    const st = stateAt(t, x)?.[2];
    const [px, py] = P(b.r, b.a);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = b.inBaseline === false ? col.crit : col.ink;
    ctx.fillStyle = st === 'RUNNING' ? (b.inBaseline === false ? col.crit : col.accent) : col.surface;
    ctx.beginPath();
    ctx.arc(px, py, (b.victim ? 9 : 6.5) * k * 1.4, 0, 7);
    ctx.fill();
    ctx.stroke();
    if (st === 'READY') {
      ctx.strokeStyle = col.ready;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.arc(px, py, 16 * k * 1.4, 0, 7);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  // names last, with a paper halo, so arms never cross a word (kernel and idle threads stay unnamed, as on screen);
  // placed by the same rule as on screen, so a name sits beside its body, never across its READY ring
  ctx.font = `italic 400 ${Math.round(19 * k * 1.4)}px 'Instrument Serif', Georgia, serif`;
  ctx.lineJoin = 'round';
  for (const b of lay.bodies) {
    if (b.kernel || b.idle || !b.named) continue;
    const s = labelSpot(b);
    const [lx, ly] = [cx + (s.nx - C) * k, cy + (s.ny - C) * k];
    ctx.textAlign = s.anchor === 'start' ? 'left' : s.anchor === 'end' ? 'right' : 'center';
    ctx.strokeStyle = col.surface;
    ctx.lineWidth = 4;
    ctx.strokeText(b.name, lx, ly);
    ctx.fillStyle = b.inBaseline === false ? col.crit : col.ink;
    ctx.fillText(b.name, lx, ly);
  }
  ctx.restore();
}
