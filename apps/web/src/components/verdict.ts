// One plain sentence for a critical instant: the deadline, how long the thread waited, and who went ahead of it.
// Every value comes from the scene; the sentence is for a reader who has never seen a scheduler.
import type { InstantScene } from '../../../../packages/trace-engine/src/instant.ts';
import { threadName } from './orreryGeom.ts';

export interface Verdict {
  victim: string;
  budgetNs: number;
  waitedNs: number;
  ahead: { key: string; name: string; isNew: boolean }[];
  text: string;
}

const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const count = (n: number) => words[n] ?? String(n);
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const us = (ns: number) => `${(ns / 1e3).toLocaleString('en-US', { maximumFractionDigits: 1 })} µs`;
const time = (ns: number) => (ns >= 1e6 ? `${(ns / 1e6).toFixed(1)} ms` : us(ns));

export function verdict(scene: InstantScene): Verdict | null {
  const budget = scene.span.budgetNs;
  if (budget == null || scene.pick.rule !== 'contention') return null;
  const vprio = scene.span.prio;
  const victim = threadName(scene.threads, scene.span.victim);
  const ahead = scene.ledger
    .map((r) => scene.threads.find((t) => t.key === r.key)!)
    .filter((t) => t && !t.kernel && !t.idle && t.key !== scene.span.victim && vprio != null && t.prio != null && t.prio >= vprio)
    .map((t) => ({ key: t.key, name: threadName(scene.threads, t.key), isNew: t.inBaseline === false }));
  const old = ahead.filter((a) => !a.isNew).map((a) => a.name);
  const fresh = ahead.filter((a) => a.isNew).map((a) => a.name).sort();
  // "sensor and two threads that are new in this build, load1 and load2, went ahead": the new ones are an aside.
  const freshPart = fresh.length ? `${fresh.length === 1 ? 'a thread that is' : `${count(fresh.length)} threads that are`} new in this build, ${list(fresh)},` : '';
  const who = old.length && freshPart ? `${list(old)} and ${freshPart}` : old.length ? list(old) : freshPart;
  const whoText = who ? `, while ${who} went ahead of it` : '';
  const text =
    `The ${victim} loop must finish within ${us(budget)}. ` +
    `In its worst fully observed miss it waited ${time(scene.readyNs)} for a free CPU, ${(scene.readyNs / budget).toFixed(1)} times its deadline${whoText}.`;
  return { victim, budgetNs: budget, waitedNs: scene.readyNs, ahead, text };
}
