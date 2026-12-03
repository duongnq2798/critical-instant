import Anthropic from '@anthropic-ai/sdk';
import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { QueryContext } from '../../trace-engine/src/index.ts';
import { TOOL_DEFS, runTool } from './tools.ts';
import { SubmitGate } from './gate.ts';
import { costUsd } from './run.ts';
import type { InvestigationRun, ReportInput, Step, Usage } from './run.ts';

export const MODEL = 'claude-opus-5-5';

const SYSTEM = `You investigate timing problems in QNX 8.0 kernel traces for a real-time engineer.
Facts you can rely on:
- Times are nanoseconds from the start of the trace. Threads are "pid:tid".
- Thread states: RUNNING (on a CPU), READY (runnable, waiting for a CPU), SEND/REPLY (blocked in QNX message passing on a server), RECEIVE (a server waiting for work); others are blocked or sleeping.
- "Unobserved" time is a stretch with no events on any CPU (for example the VM was descheduled by its hypervisor). Never attribute unobserved time to a thread; say it is unobserved.
- Provenance matters: a synthetic trace is simulated; a live trace was captured on QNX.
Method: start with overview. Its missContention lists, across all fully observed misses, which threads ran while the span's thread was READY; a regression can have more than one cause, so account for every contender at or above the victim's priority with a large share or many misses, especially threads that are not in the baseline (inBaseline false). Then look at the worst observed budget misses, measure the windows around them with window_stats and thread_states, and compare with the baseline if one is given. When a thread waits in SEND or REPLY, message_pairs names its exact server, and its chains show when that server was itself waiting on another server. Prefer a few precise measurements over many broad ones.
Reporting: call submit_report once. Every factual statement must be a claim with an assertion the engine will recompute; copy numbers from tool results, do not round them by more than 1 %. The summary and cause statement are shown as not checked, so put no numbers in them: every number belongs in a claim. Put judgement and hypotheses in interpretation. If the evidence does not support a cause, use category "none" or "other" and say why. Name every culprit thread by pid:tid in cause.threads; when there are several causes, pick the category of the largest and describe the others in claims and interpretation. A miss_contention claim checks a contender's ranNs and misses across all misses.`;

/**
 * INSTANT_DEBUG_DIR=<dir>: saves each request body and response body as JSON files, to diagnose API errors.
 * Headers (and so the API key) are never written.
 */
function debugFetch(dir: string): typeof fetch {
  mkdirSync(dir, { recursive: true });
  let n = 0;
  return async (input, init) => {
    const i = ++n;
    if (typeof init?.body === 'string') writeFileSync(join(dir, `${i}-request.json`), init.body);
    const res = await fetch(input, init);
    writeFileSync(join(dir, `${i}-response-${res.status}.json`), await res.clone().text());
    return res;
  };
}

export interface InvestigateOptions { ctx: QueryContext; question?: string; maxToolCalls?: number; client?: Anthropic; onStep?: (s: Step) => void }

export async function investigate(opts: InvestigateOptions): Promise<InvestigationRun> {
  const { ctx } = opts;
  const max = opts.maxToolCalls ?? 20;
  const debugDir = process.env.INSTANT_DEBUG_DIR;
  const client = opts.client ?? new Anthropic(debugDir ? { fetch: debugFetch(debugDir) } : {});
  const gate = new SubmitGate(ctx);
  const steps: Step[] = [];
  const startedAt = new Date().toISOString();
  const record = (tool: string, input: unknown, ok: boolean, window?: [number, number]) => {
    const s: Step = { i: steps.length + 1, tool, input, ok, ...(window ? { window } : {}) };
    steps.push(s);
    opts.onStep?.(s);
  };
  const capped = () => steps.length >= max;

  const tools = TOOL_DEFS.map((d) =>
    betaTool({
      name: d.name,
      description: d.description,
      inputSchema: d.input_schema as never,
      run: async (input: unknown) => {
        if (d.name === 'submit_report') {
          const r = gate.submit(input as ReportInput);
          record(d.name, { claims: (input as ReportInput)?.claims?.length ?? 0 }, r.accepted);
          return r.message;
        }
        if (capped()) return `error: tool-call limit (${max}) reached; call submit_report now with what you have.`;
        const r = runTool(ctx, d.name, (input ?? {}) as Record<string, unknown>);
        record(d.name, input, r.ok, r.window);
        return r.content;
      },
    }),
  );

  const usage: Required<Usage> = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  let stopReason = 'unknown';
  const runner = client.beta.messages.toolRunner({
    model: MODEL,
    max_tokens: 16000,
    max_iterations: max + 4,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'high' },
    cache_control: { type: 'ephemeral' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM,
    tools,
    messages: [{
      role: 'user',
      content: opts.question ?? `Investigate the timing problems in trace "${ctx.name}"${ctx.baseline ? ` compared with baseline "${ctx.baseline.name}"` : ''}. Explain the worst observed deadline misses and their cause.`,
    }],
  });
  for await (const message of runner as AsyncIterable<Anthropic.Beta.BetaMessage>) {
    usage.inputTokens += message.usage.input_tokens;
    usage.outputTokens += message.usage.output_tokens;
    usage.cacheReadTokens += message.usage.cache_read_input_tokens ?? 0;
    usage.cacheWriteTokens += message.usage.cache_creation_input_tokens ?? 0;
    stopReason = message.stop_reason ?? stopReason;
    if (gate.final) break;
  }
  return buildRun({ ctx, gate, steps, usage, startedAt, lastStopReason: stopReason, maxToolCalls: max });
}

/** Assembles the run record; pure, so the no-report paths are unit-tested. */
export function buildRun(p: { ctx: QueryContext; gate: SubmitGate; steps: Step[]; usage: Usage; startedAt: string; lastStopReason: string; maxToolCalls: number }): InvestigationRun {
  const { ctx, gate, steps, usage } = p;
  return {
    version: 1, id: randomUUID(),
    trace: { name: ctx.name, provenance: ctx.analysis.meta.provenance },
    baseline: ctx.baseline ? { name: ctx.baseline.name } : null,
    model: MODEL, startedAt: p.startedAt, finishedAt: new Date().toISOString(), recorded: false,
    steps, report: gate.final,
    stopReason: gate.final ? 'report_accepted' : steps.length >= p.maxToolCalls ? 'tool_limit' : p.lastStopReason,
    usage: { ...usage, costUsd: costUsd(usage) },
  };
}

/** True for a missing or rejected API key: the SDK throws AuthenticationError (401) or, with no key at all, a plain Error. */
export function isCredentialError(e: unknown): boolean {
  return e instanceof Anthropic.AuthenticationError || (e instanceof Error && /Could not resolve authentication method/.test(e.message));
}
