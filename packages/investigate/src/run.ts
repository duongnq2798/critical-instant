import type { Assertion, Verdict } from '../../trace-engine/src/index.ts';

export type CauseCategory = 'preemption' | 'ipc_server' | 'interrupt' | 'cpu_saturation' | 'unobserved' | 'none' | 'other';
export interface Claim { statement: string; assertion: Assertion }
export interface ReportInput { summary: string; cause: { category: CauseCategory; threads: string[]; statement: string }; claims: Claim[]; interpretation: string[]; next_steps: string[] }
export interface VerifiedClaim extends Claim { verdict: Verdict }
export interface FinalReport extends Omit<ReportInput, 'claims'> { claims: VerifiedClaim[]; correctionRounds: number }
export interface Step { i: number; tool: string; input: unknown; ok: boolean; window?: [number, number] }
export interface Usage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens?: number }
export interface InvestigationRun {
  version: 1; id: string; trace: { name: string; provenance: string }; baseline: { name: string } | null;
  model: string; startedAt: string; finishedAt: string; recorded: boolean;
  steps: Step[]; report: FinalReport | null; stopReason: string;
  usage: Usage & { costUsd: number };
}

/** Claude Opus 5.5 list prices, USD per million tokens: input 4, output 20, cache read 0.20, 5-minute cache write 5. */
export function costUsd(u: Usage): number {
  const usd = (u.inputTokens * 4 + u.outputTokens * 20 + u.cacheReadTokens * 0.2 + (u.cacheWriteTokens ?? 0) * 5) / 1e6;
  return Math.round(usd * 10000) / 10000;
}
