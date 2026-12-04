// The timing health score: start at 100 and subtract a fixed penalty per finding, never below 0.
// Kept in its own small module so the web app can explain the score with the same numbers the engine uses.
import type { Severity } from './types.ts';

export const HEALTH_PENALTY: Record<Severity, number> = { critical: 25, warning: 8, info: 2 };

export function healthPenalty(findings: readonly { severity: Severity }[]): number {
  return findings.reduce((s, f) => s + HEALTH_PENALTY[f.severity], 0);
}

export function healthScore(findings: readonly { severity: Severity }[]): number {
  return Math.max(0, 100 - healthPenalty(findings));
}
