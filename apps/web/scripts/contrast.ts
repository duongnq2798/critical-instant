// Contrast gate for the design tokens in src/styles.css (WCAG 2.x relative luminance).
// Text tokens must reach 4.5:1 on every surface; control borders 3:1. Run: node apps/web/scripts/contrast.ts
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const root = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
const tok: Record<string, string> = {};
for (const m of root.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)) tok[m[1]] = m[2];

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

const surfaces = ['bg', 'surface-1', 'surface-2', 'surface-3'];
const text = ['ink', 'ink-2', 'muted', 'accent', 'warn', 'crit', 'ok', 'info', 'synthetic'];
const softs: [string, string][] = [['accent', 'accent-soft'], ['warn', 'warn-soft'], ['crit', 'crit-soft'], ['ok', 'ok-soft'], ['info', 'info-soft'], ['synthetic', 'synthetic-soft']];
const fails: string[] = [];
const check = (fg: string, bg: string, min: number) => {
  if (!tok[fg] || !tok[bg]) return fails.push(`missing token --${fg} or --${bg}`);
  const r = ratio(tok[fg], tok[bg]);
  if (r < min) fails.push(`--${fg} on --${bg}: ${r.toFixed(2)} < ${min}`);
  return r;
};
const rows: string[] = [];
for (const t of text) rows.push(`${t.padEnd(10)} ${surfaces.map((s) => `${s} ${check(t, s, 4.5)?.toFixed?.(2)}`).join('  ')}`);
for (const [fg, bg] of softs) rows.push(`${fg.padEnd(10)} on ${bg}: ${check(fg, bg, 4.5)?.toFixed?.(2)}`);
rows.push(`ink on bg (body): ${check('ink', 'bg', 7)?.toFixed?.(2)}`);
rows.push(`accent-ink on accent: ${check('accent-ink', 'accent', 4.5)?.toFixed?.(2)}`);
for (const s of ['bg', 'surface-1', 'surface-2']) rows.push(`line-strong on ${s}: ${check('line-strong', s, 3)?.toFixed?.(2)}`);
for (const st of ['st-running', 'st-ready', 'st-ipc', 'span-ok', 'span-over']) rows.push(`${st} on surface-1: ${check(st, 'surface-1', 3)?.toFixed?.(2)}`);
console.log(rows.join('\n'));
if (fails.length) {
  console.error(`\nFAIL\n${fails.join('\n')}`);
  process.exit(1);
}
console.log('\nPASS: every text token >= 4.5:1 on every surface, borders and state marks >= 3:1');
