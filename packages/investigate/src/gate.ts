import { verifyAssertion } from '../../trace-engine/src/index.ts';
import type { QueryContext } from '../../trace-engine/src/index.ts';
import type { Verdict } from '../../trace-engine/src/index.ts';
import type { FinalReport, ReportInput } from './run.ts';

const CATEGORIES = ['preemption', 'ipc_server', 'interrupt', 'cpu_saturation', 'unobserved', 'none', 'other'];
const strings = (x: unknown) => Array.isArray(x) && x.every((v) => typeof v === 'string');

/** Returns what is wrong with a submitted report, or null if its shape is valid. */
function shapeProblem(r: ReportInput): string | null {
  if (!r || typeof r !== 'object') return 'report must be an object';
  if (typeof r.summary !== 'string') return 'summary must be a string';
  const c = r.cause;
  if (!c || typeof c !== 'object') return 'cause must be an object';
  if (!CATEGORIES.includes(c.category)) return `cause.category must be one of ${CATEGORIES.join(', ')}`;
  if (!strings(c.threads)) return 'cause.threads must be an array of strings';
  if (typeof c.statement !== 'string') return 'cause.statement must be a string';
  if (!Array.isArray(r.claims)) return 'claims must be an array';
  for (const [i, x] of r.claims.entries()) {
    if (!x || typeof x !== 'object') return `claims[${i}] must be an object`;
    if (typeof x.statement !== 'string') return `claims[${i}].statement must be a string`;
    if (!x.assertion || typeof x.assertion !== 'object') return `claims[${i}].assertion must be an object`;
  }
  if (r.interpretation != null && !strings(r.interpretation)) return 'interpretation must be an array of strings';
  if (r.next_steps != null && !strings(r.next_steps)) return 'next_steps must be an array of strings';
  return null;
}

/** One bad assertion must not lose the whole report: an unexpected error marks that claim not checkable. */
function check(ctx: QueryContext, a: Parameters<typeof verifyAssertion>[1]): Verdict {
  try {
    return verifyAssertion(ctx, a);
  } catch (e) {
    return { status: 'unverifiable', note: `check failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** submit_report: verify every claim; one correction round for contradicted claims; then accept and freeze. */
export class SubmitGate {
  final: FinalReport | null = null;
  private rounds = 0;
  private ctx: QueryContext;
  constructor(ctx: QueryContext) {
    this.ctx = ctx;
  }

  submit(input: ReportInput): { accepted: boolean; message: string } {
    if (this.final) return { accepted: false, message: 'A report was already accepted. Stop now.' };
    const problem = shapeProblem(input);
    // A malformed report is refused outright; it does not use up the correction round.
    if (problem) return { accepted: false, message: `error: ${problem}. Fix the report shape and call submit_report again.` };
    const claims = input.claims.map((c) => ({ ...c, verdict: check(this.ctx, c.assertion) }));
    const bad = claims.filter((c) => c.verdict.status === 'contradicted');
    if (bad.length && this.rounds === 0) {
      this.rounds = 1;
      return {
        accepted: false,
        message: `${bad.length} claim(s) contradicted by the trace. Fix or drop them and call submit_report once more:\n` +
          bad.map((c) => `- "${c.statement}": claimed ${JSON.stringify(c.assertion)}, actual ${String(c.verdict.actual)}`).join('\n'),
      };
    }
    this.final = { ...input, interpretation: input.interpretation ?? [], next_steps: input.next_steps ?? [], claims, correctionRounds: this.rounds };
    const tally = (k: string) => claims.filter((c) => c.verdict.status === k).length;
    return { accepted: true, message: `Report accepted: ${tally('verified')} verified, ${tally('contradicted')} contradicted, ${tally('unverifiable')} unverifiable. Stop now.` };
  }
}
