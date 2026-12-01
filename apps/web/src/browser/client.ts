// Main-thread side of the in-browser engine: one worker, request/response by sequence number.
import { ApiError } from '../api.ts';

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { res: (v: unknown) => void; rej: (e: unknown) => void }>();

function get(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (ev: MessageEvent<{ n: number; ok: boolean; result?: unknown; status?: number; code?: string; message?: string }>) => {
    const p = pending.get(ev.data.n);
    if (!p) return;
    pending.delete(ev.data.n);
    if (ev.data.ok) p.res(ev.data.result);
    else p.rej(new ApiError(ev.data.status ?? 500, ev.data.code ?? 'internal', ev.data.message ?? 'Error'));
  };
  worker.onerror = (ev) => {
    for (const p of pending.values()) p.rej(new ApiError(0, 'worker', ev.message || 'The in-browser engine failed to start'));
    pending.clear();
  };
  return worker;
}

export function call<T>(op: string, ...args: unknown[]): Promise<T> {
  const n = ++seq;
  return new Promise<T>((res, rej) => {
    pending.set(n, { res: res as (v: unknown) => void, rej });
    get().postMessage({ n, op, args, base: new URL('data/', document.baseURI).href });
  });
}
