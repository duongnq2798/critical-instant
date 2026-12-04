import type { Analysis, InstantScene, Provenance, SpanInstances } from '../api.ts';
import { fmtNs } from '../lib.tsx';
import { drawOrrery } from './orreryCanvas.ts';
import { threadName } from './orreryGeom.ts';

/**
 * A 1200×630 PNG "evidence card" for posting a trace's verdict (chat, PR, issue).
 * Everything on it is read from the analysis and the span instances: no number is typed by hand,
 * and the provenance is printed on the card so a synthetic trace can never pass as a capture.
 */
export interface CardInput {
  id: string;
  name: string;
  provenance: Provenance;
  durationNs: number;
  silentNs: number;
  analysis: Analysis;
  spans: SpanInstances | null;
  link: string;
  /** The critical instant, drawn on the right; null or absent = full-width card. */
  scene?: InstantScene | null;
}

const W = 1200;
const H = 630;
const PAD = 64;

const css = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/** Break text into at most n lines of max px; the last line is cut with an ellipsis. */
function wrap(ctx: CanvasRenderingContext2D, text: string, max: number, n: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest && out.length < n - 1 && ctx.measureText(rest).width > max) {
    const words = rest.split(' ');
    let i = 1;
    while (i < words.length && ctx.measureText(words.slice(0, i + 1).join(' ')).width <= max) i++;
    out.push(words.slice(0, i).join(' '));
    rest = words.slice(i).join(' ');
  }
  if (rest) out.push(fit(ctx, rest, max));
  return out;
}

/** Cut text to fit `max` px, ending with an ellipsis. */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(s + '…').width > max) s = s.slice(0, -1);
  return s.trimEnd() + '…';
}

export async function renderEvidenceCard(input: CardInput): Promise<HTMLCanvasElement> {
  const c = {
    bg: css('--bg', '#f4f3ee'),
    surface: css('--surface-1', '#fffefb'),
    ink: css('--ink', '#121a1e'),
    ink2: css('--ink-2', '#3a464d'),
    muted: css('--muted', '#5b666d'),
    line: css('--line', '#e4e2d9'),
    lineMajor: css('--line-major', '#d2cfc3'),
    accent: css('--accent', '#0b6b60'),
    warn: css('--warn', '#8a5200'),
    crit: css('--crit', '#b3261b'),
    synthetic: css('--synthetic', '#7a3ea6'),
    spanOk: css('--span-ok', '#1d8556'),
    spanOver: css('--span-over', '#c0392b'),
    ready: css('--st-ready', '#b86e00'),
    lineStrong: css('--line-strong', '#7f817a'),
    surface2: css('--surface-2', '#efeee7'),
  };
  const serif = "'Instrument Serif', Georgia, serif";
  const sans = "'Plex Sans', 'Segoe UI', system-ui, sans-serif";
  const mono = "'Plex Mono', Consolas, ui-monospace, monospace";
  await Promise.all([`400 64px ${serif}`, `italic 400 34px ${serif}`, `500 16px ${sans}`, `400 16px ${mono}`, `500 16px ${mono}`].map((f) => document.fonts.load(f).catch(() => null)));

  const canvas = document.createElement('canvas');
  const scale = 2;
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);

  // paper and card
  ctx.fillStyle = c.surface;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = c.accent;
  ctx.fillRect(0, H - 10, W, 10);

  const a = input.analysis;
  const ORR = input.scene ? 360 : 0; // width taken by the orrery column on the right
  const RIGHT = W - PAD - ORR;
  const span = a.spans.find((s) => s.budgetNs) ?? a.spans[0];
  const timing = a.findings.find((f) => f.rule === 'timing-budget' && f.subjects[0] === span?.thread);
  const worstObserved = timing?.metrics?.worstObservedNs as number | undefined;
  const unobservedPct = input.durationNs > 0 ? Math.round((100 * input.silentNs) / input.durationNs) : 0;

  // eyebrow and provenance
  ctx.textBaseline = 'alphabetic';
  ctx.font = `500 15px ${mono}`;
  ctx.fillStyle = c.accent;
  ctx.fillText('CRITICAL INSTANT · EVIDENCE CARD', PAD, 64);
  const prov =
    input.provenance === 'live' ? { text: '◆ QNX 8.0 capture (tracelogger)', color: c.accent } : input.provenance === 'synthetic' ? { text: '◇ SYNTHETIC · simulated, not from a QNX target', color: c.synthetic } : { text: '◆ Imported traceprinter output', color: c.ink2 };
  ctx.font = `500 15px ${mono}`;
  ctx.fillStyle = prov.color;
  ctx.textAlign = 'right';
  ctx.fillText(prov.text, W - PAD, 64);
  ctx.textAlign = 'left';

  // title and verdict
  ctx.font = `400 60px ${serif}`;
  ctx.fillStyle = c.ink;
  ctx.fillText(fit(ctx, input.name, W - 2 * PAD), PAD, 132);
  const verdict = span?.budgetNs
    ? `“${span.name}” missed its ${fmtNs(span.budgetNs)} budget in ${span.violations.toLocaleString('en-US')} of ${span.stats.count.toLocaleString('en-US')} runs (${(span.violationRate * 100).toFixed(1)}%).`
    : (a.findings[0]?.title ?? 'No findings above thresholds.');
  ctx.font = `italic 400 32px ${serif}`;
  ctx.fillStyle = c.ink2;
  // the verdict wraps to a second line when the orrery takes the right column; everything below moves down
  const lines = wrap(ctx, verdict, RIGHT - PAD, 2);
  lines.forEach((l, i) => ctx.fillText(l, PAD, 182 + i * 36));
  const dy = (lines.length - 1) * 36;

  // stats row
  const stats: { label: string; value: string; color?: string }[] = [];
  if (span?.budgetNs) stats.push({ label: 'Budget', value: fmtNs(span.budgetNs), color: c.warn });
  if (span) stats.push({ label: 'Runs', value: span.stats.count.toLocaleString('en-US') }, { label: 'p99', value: fmtNs(span.stats.p99) });
  if (span?.budgetNs) stats.push({ label: 'Misses', value: span.violations.toLocaleString('en-US'), color: span.violations ? c.crit : c.ink });
  if (worstObserved) stats.push({ label: input.scene ? 'Worst observed' : 'Worst observed miss', value: fmtNs(worstObserved), color: c.crit });
  if (unobservedPct >= 5) stats.push({ label: 'Unobserved', value: `${unobservedPct}%` });
  if (!span) stats.push({ label: 'Health', value: `${a.healthScore}/100` }, { label: 'Findings', value: String(a.findings.length) });
  let sx = PAD;
  const colW = (RIGHT - PAD) / Math.max(stats.length, 1);
  for (const s of stats) {
    ctx.font = `400 14px ${sans}`;
    ctx.fillStyle = c.muted;
    ctx.fillText(fit(ctx, s.label, colW - 12), sx, 236 + dy);
    ctx.font = `500 ${input.scene ? 21 : 28}px ${mono}`;
    ctx.fillStyle = s.color ?? c.ink;
    ctx.fillText(fit(ctx, s.value, colW - (input.scene ? 8 : 16)), sx, 268 + dy);
    sx += colW;
  }

  // budget line, from the real span instances
  const top = 304 + dy;
  // two columns leave the left one narrower: its last lines wrap instead of being cut, so the chart gives up 16 px
  const two = !!input.scene;
  const bottom = two ? 470 : 486;
  const left = PAD;
  const right = RIGHT;
  ctx.fillStyle = css('--bg', '#f4f3ee');
  ctx.fillRect(left, top, right - left, bottom - top);
  ctx.strokeStyle = c.lineMajor;
  ctx.lineWidth = 1;
  ctx.strokeRect(left + 0.5, top + 0.5, right - left - 1, bottom - top - 1);
  const group = input.spans?.groups.find((g) => g.budgetNs) ?? input.spans?.groups[0];
  if (input.spans && group && group.items.length) {
    const t0 = input.spans.start;
    const tspan = Math.max(1, input.spans.end - t0);
    const x = (t: number) => left + ((t - t0) / tspan) * (right - left);
    const sorted = group.items.map((i) => i[1]).sort((p, q) => p - q);
    const p99 = sorted[Math.min(sorted.length - 1, Math.floor(0.99 * sorted.length))] ?? 0;
    const b = group.budgetNs ?? 0;
    const maxD = Math.max(b * 1.6, Math.min(sorted[sorted.length - 1], Math.max(b * 4, p99 * 1.25)), 1);
    const y = (d: number) => bottom - 8 - (Math.min(d, maxD) / maxD) * (bottom - top - 20);
    // silent gaps: hatched, never blamed on a thread
    ctx.save();
    ctx.beginPath();
    for (const [g0, g1] of input.spans.gaps ?? []) ctx.rect(x(g0), top + 1, Math.max(1, x(g1) - x(g0)), bottom - top - 2);
    ctx.clip();
    ctx.strokeStyle = c.lineMajor;
    for (let i = -(bottom - top); i < right - left; i += 7) {
      ctx.beginPath();
      ctx.moveTo(left + i, bottom);
      ctx.lineTo(left + i + (bottom - top), top);
      ctx.stroke();
    }
    ctx.restore();
    const bw = Math.max(1, ((right - left) / group.items.length) * 0.62);
    for (const [t, d] of group.items) {
      const over = b > 0 && d > b;
      ctx.fillStyle = over ? c.spanOver : c.spanOk;
      const yy = y(d);
      ctx.fillRect(x(t), yy, bw, bottom - 8 - yy);
    }
    if (b > 0) {
      ctx.strokeStyle = c.warn;
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(left, y(b));
      ctx.lineTo(right, y(b));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `500 13px ${mono}`;
      const label = `budget ${fmtNs(b)}`;
      const lw = ctx.measureText(label).width;
      ctx.fillStyle = c.surface;
      ctx.fillRect(right - lw - 14, y(b) - 20, lw + 8, 17);
      ctx.fillStyle = c.warn;
      ctx.fillText(label, right - lw - 10, y(b) - 7);
    }
  } else {
    ctx.font = `400 16px ${sans}`;
    ctx.fillStyle = c.muted;
    ctx.fillText('No probe spans in this trace.', left + 16, top + 40);
  }
  ctx.font = `400 13px ${sans}`;
  ctx.fillStyle = c.muted;
  const legend = `${group ? `${group.name} on thread ${group.thread} · each bar is one run · red = over budget` : ''}${unobservedPct >= 5 ? (two ? ' · hatched = not observed' : ' · hatched = no event on any CPU (not observed)') : ''}`;
  ctx.fillText(fit(ctx, legend, RIGHT - PAD), PAD, bottom + 22);

  // the next most important finding (the verdict line already states the budget one), and where to check it
  const rank = { critical: 0, warning: 1, info: 2 } as const;
  const next = a.findings.filter((f) => f !== timing && f.severity !== 'info').sort((p, q) => rank[p.severity] - rank[q.severity])[0];
  const more = a.findings.filter((f) => f.severity !== 'info').length - (timing ? 1 : 0) - (next ? 1 : 0);
  if (next) {
    ctx.font = `500 17px ${sans}`;
    ctx.fillStyle = next.severity === 'critical' ? c.crit : c.warn;
    const tag = next.severity === 'critical' ? 'Also critical:' : 'Also:';
    const ny = two ? bottom + 62 : 552;
    ctx.fillText(tag, PAD, ny);
    const tw = ctx.measureText(tag + ' ').width;
    ctx.fillStyle = c.ink;
    // the count stays in one piece when the line wraps (no-break spaces)
    const text = `${next.title}${more > 0 ? `  (+${more}\u00a0more\u00a0findings)` : ''}`;
    (two ? wrap(ctx, text, RIGHT - PAD - tw, 2) : [fit(ctx, text, RIGHT - PAD - tw)]).forEach((l, i) => ctx.fillText(l, PAD + tw, ny + i * 22));
  }
  ctx.font = `400 13px ${mono}`;
  ctx.fillStyle = c.muted;
  const source = `Computed from the ${input.provenance === 'synthetic' ? 'simulated' : 'kernel'} trace, not typed in`;
  if (two) {
    // the link gets a line of its own, whole, so it can be typed back in
    ctx.fillText(fit(ctx, source, RIGHT - PAD), PAD, 584);
    ctx.fillText(fit(ctx, input.link, RIGHT - PAD), PAD, 602);
  } else ctx.fillText(fit(ctx, `${source} · ${input.link}`, RIGHT - PAD), PAD, 588);
  if (input.scene) {
    const ox = W - PAD - ORR / 2 + 8;
    drawOrrery(ctx, input.scene, ox, 400, ORR + 20, c);
    ctx.font = `500 12px ${mono}`;
    ctx.fillStyle = c.muted;
    ctx.textAlign = 'center';
    const who = threadName(input.scene.threads, input.scene.span.victim);
    ctx.fillText(fit(ctx, `WHO HELD THE CPUS WHILE ${who} WAITED`, ORR), ox, 606);
    ctx.textAlign = 'left';
  }
  return canvas;
}

export async function downloadEvidenceCard(input: CardInput): Promise<void> {
  const canvas = await renderEvidenceCard(input);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('could not render the card');
  const url = URL.createObjectURL(blob);
  const el = document.createElement('a');
  el.href = url;
  el.download = `instant-evidence-${input.id}.png`;
  el.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
