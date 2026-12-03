// First-load JS gate: gzip size of the JS chunks the entry HTML loads, following static imports
// (dynamic imports and the worker chunk are excluded: they load on intent, not on first paint).
//   node apps/web/scripts/bundle-size.ts [distDir]
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';

const BUDGET_KB = 90;
const dist = resolve(process.argv[2] ?? 'apps/web/dist');
const html = readFileSync(join(dist, 'index.html'), 'utf8');
const entry = [...html.matchAll(/<script[^>]+src="\.?\/?([^"]+\.js)"|<link[^>]+rel="modulepreload"[^>]+href="\.?\/?([^"]+\.js)"/g)].map((m) => m[1] ?? m[2]);
const seen = new Set<string>();
let total = 0;
const visit = (file: string) => {
  if (seen.has(file) || /worker/i.test(file)) return;
  seen.add(file);
  const code = readFileSync(join(dist, file), 'utf8');
  total += gzipSync(code).length;
  for (const m of code.matchAll(/(?:^|[;\s}])import\s*[^("']*?from\s*["']\.\/([\w.-]+\.js)["']|(?:^|[;\s}])import\s*["']\.\/([\w.-]+\.js)["']/g)) {
    const dep = m[1] ?? m[2];
    if (dep) visit(join(file, '..', dep).split('\\').join('/'));
  }
};
entry.forEach(visit);
if (seen.size === 0) {
  console.error(`no entry script found in ${join(dist, 'index.html')}: the gate would pass on nothing`);
  process.exit(1);
}
const kb = total / 1024;
console.log(`first-load JS: ${kb.toFixed(1)} kB gzip across ${seen.size} file(s) (budget ${BUDGET_KB} kB)`);
if (kb > BUDGET_KB) {
  console.error(`over the ${BUDGET_KB} kB budget`);
  process.exit(1);
}
