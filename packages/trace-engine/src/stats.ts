import type { Stats } from './types.ts';

export function stats(values: number[]): Stats {
  if (values.length === 0) return { count: 0, min: 0, max: 0, mean: 0, p50: 0, p95: 0, p99: 0, total: 0 };
  const v = [...values].sort((a, b) => a - b);
  const total = v.reduce((s, x) => s + x, 0);
  const q = (p: number) => v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))];
  return { count: v.length, min: v[0], max: v[v.length - 1], mean: total / v.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), total };
}

export function fmtNs(ns: number): string {
  const a = Math.abs(ns);
  if (a >= 1e9) return `${(ns / 1e9).toFixed(2)} s`;
  if (a >= 1e6) return `${(ns / 1e6).toFixed(2)} ms`;
  if (a >= 1e3) return `${(ns / 1e3).toFixed(1)} µs`;
  return `${Math.round(ns)} ns`;
}

export function pct(x: number, digits = 1): string {
  return `${x.toFixed(digits)}%`;
}

/** Histogram with log-spaced or linear buckets, for UI. */
export function histogram(values: number[], buckets = 30): { lo: number; hi: number; count: number }[] {
  if (values.length === 0) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) return [{ lo: min, hi: max, count: values.length }];
  const w = (max - min) / buckets;
  const out = Array.from({ length: buckets }, (_, i) => ({ lo: min + i * w, hi: min + (i + 1) * w, count: 0 }));
  for (const x of values) out[Math.min(buckets - 1, Math.floor((x - min) / w))].count++;
  return out;
}
