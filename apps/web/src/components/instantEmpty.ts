// Why a trace has no critical instant, said exactly. The engine draws an instant only from a wait for a CPU by an
// application thread (procnto, pid 1, is left out) that touches no unobserved stretch; "no thread waited" is true
// only when nothing else waited either.
import { fmtNs } from '../../../../packages/trace-engine/src/stats.ts';

export interface WaitRow {
  pid: number;
  idle: boolean;
  readyNs: number;
}

export function noInstantWords(threads: readonly WaitRow[]): { title: string; body: string } {
  const app = threads.filter((t) => !t.idle && t.pid !== 1 && t.readyNs > 0);
  const kernel = threads.filter((t) => !t.idle && t.pid === 1 && t.readyNs > 0);
  const sum = (xs: WaitRow[]) => fmtNs(xs.reduce((s, t) => s + t.readyNs, 0));
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
  if (app.length)
    return {
      title: 'Every wait for a CPU touched a stretch the trace did not record',
      body: `${n(app.length, 'application thread')} waited ${sum(app)} in all, but each wait overlaps time when no CPU recorded any event, so the trace cannot say who held the CPUs. There is no instant it can show honestly. The Timeline still shows every thread.`,
    };
  if (kernel.length)
    return {
      title: "Only the kernel's own threads waited for a CPU",
      body: `${n(kernel.length, 'procnto thread')} waited ${sum(kernel)} in all. The critical instant is about application threads, so there is no instant to draw. The Timeline still shows every thread.`,
    };
  return {
    title: 'No thread waited for a CPU in this trace',
    body: 'No thread was ever READY, so there is no instant to draw. The Timeline still shows every thread.',
  };
}
