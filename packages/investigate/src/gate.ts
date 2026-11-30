import { verifyAssertion } from '../../trace-engine/src/index.ts';
import type { QueryContext } from '../../trace-engine/src/index.ts';
import type { FinalReport, ReportInput } from './run.ts';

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
    if (!input || typeof input.summary !== 'string' || !input.cause || !Array.isArray(input.claims)) {
      return { accepted: false, message: 'error: report must have summary, cause, claims, interpretation, next_steps' };
    }
    const claims = input.claims.map((c) => ({ ...c, verdict: verifyAssertion(this.ctx, c.assertion) }));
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
