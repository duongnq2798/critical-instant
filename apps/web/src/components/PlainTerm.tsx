// Plain words for the trade's words. A term is underlined with dots; hover, tap or Tab shows one plain sentence.
// The definitions also make the Story page's glossary, so the two never disagree.
import { useId } from 'react';
import type { ReactNode } from 'react';
import { HEALTH_RULE } from './healthNote.ts';

export const GLOSSARY = {
  deadline: 'The time a piece of work must finish within, declared in the code. Critical Instant calls it a budget.',
  budget: 'The deadline a piece of work must meet, declared in the code with a probe.',
  thread: 'One line of work inside a program. The control loop, the sensor and the load are threads of one demo program.',
  priority: 'Who goes first. On QNX the CPU always goes to the waiting thread with the highest priority; equal priorities take turns.',
  waiting: 'Ready to work, but every CPU is busy with someone else. The trace calls this READY.',
  ready: 'Ready to work, but every CPU is busy with someone else: waiting in line for a CPU.',
  cpu: 'A processor core. With two, two threads can work at the same moment.',
  unobserved: 'Stretches where no CPU recorded anything because the virtual machine itself was paused. Nobody saw that time, so it is never blamed on a thread.',
  criticalInstant: 'From real-time theory (Liu & Layland, 1973): the worst moment for a task is when everything allowed to go before it arrives at once. Here, the miss in which the most threads went ahead of the control loop.',
  kernelTrace: 'A recording the QNX kernel makes of every scheduling decision, message and interrupt, with a timestamp on each.',
  gate: 'An automatic check in the build pipeline: it compares two traces and blocks the change if timing got worse by more than the tolerance (20 %).',
  p99: '99 of every 100 cases were faster than this.',
  microkernel: 'The small core of QNX (procnto) that schedules threads and passes messages between programs.',
  health: `A rough count of what the rules found. ${HEALTH_RULE} It counts findings, not their size; the budget misses say how late work ran.`,
} as const;
export type Term = keyof typeof GLOSSARY;

export function PlainTerm({ t, children }: { t: Term; children: ReactNode }) {
  const id = useId();
  return (
    <span className="term" tabIndex={0} aria-describedby={id}>
      {children}
      <span role="tooltip" id={id} className="term-tip">
        {GLOSSARY[t]}
      </span>
    </span>
  );
}
