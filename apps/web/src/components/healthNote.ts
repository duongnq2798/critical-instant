// One plain sentence under the "Timing health" score, so a 0/100 is not read as "the system is broken".
// The score counts findings, not how late anything ran; on a busy capture it sits at the floor.
import { HEALTH_PENALTY, healthPenalty } from '../../../../packages/trace-engine/src/health.ts';
import type { Severity } from '../../../../packages/trace-engine/src/types.ts';

export const HEALTH_RULE = `Start at 100 and lose ${HEALTH_PENALTY.critical} points per critical finding, ${HEALTH_PENALTY.warning} per warning and ${HEALTH_PENALTY.info} per info, never below 0.`;

export function healthNote(findings: readonly { severity: Severity }[], app?: { name: string; count: number }): string {
  const n = findings.length;
  if (n === 0) return 'No findings, so nothing is subtracted.';
  const penalty = healthPenalty(findings);
  const of = `${n} finding${n === 1 ? '' : 's'}`;
  const where = app ? ` ${app.count} of them ${app.count === 1 ? 'is' : 'are'} in ${app.name}.` : '';
  if (penalty >= 100) return `The ${of} cost ${penalty} points, so the score stops at 0. It counts findings, not how late work ran.${where}`;
  return `100 minus ${penalty} for ${of}.${where}`;
}
