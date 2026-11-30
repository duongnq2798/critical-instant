/**
 * Critical Instant scenario simulator.
 *
 * Produces traceprinter-format text from a small, deterministic, priority-preemptive
 * multi-CPU scheduler model with QNX-style synchronous message passing
 * (SEND-blocked / RECEIVE-blocked / REPLY-blocked). Output is ALWAYS labelled
 * `provenance: synthetic`. It exists so the product can be demonstrated and tested
 * without a QNX target; it is never presented as captured telemetry.
 */

type Action =
  | { k: 'compute'; us: number }
  | { k: 'sleepUntil'; t: number }
  | { k: 'send'; to: string }
  | { k: 'receive' }
  | { k: 'reply' }
  | { k: 'mark'; s: string };

interface SimThread {
  id: string;
  pid: number;
  tid: number;
  proc: string;
  name: string;
  prio: number;
  idle: boolean;
  state: string;
  script: Iterator<Action>;
  remaining: number;
  wake: number;
  eligibleAt: number;
  readySince: number;
  cpu: number | null;
  queue: SimThread[];
  client: SimThread | null;
}

export interface ScenarioSpec {
  name: string;
  note: string;
  durationUs: number;
  cpus: number;
  seed: number;
  /** variant switches */
  regression: boolean;
  /** Individual injected faults; `regression: true` switches all three on. */
  faults?: { hog?: boolean; slowServer?: boolean; irqStorm?: boolean };
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function simulate(spec: ScenarioSpec): string {
  const rnd = mulberry32(spec.seed);
  const out: { ns: number; o: number; line: string }[] = [];
  let order = 0;
  let now = 0;
  const emit = (ns: number, cpu: number, cls: string, ev: string, args: string, cont: string[] = []) => {
    const head = `t:0x${Math.round(ns).toString(16).padStart(8, '0')} CPU:${String(cpu).padStart(2, '0')} ${cls.padEnd(8)}:${ev.padEnd(14)}${args ? ' ' + args : ''}`;
    out.push({ ns, o: order++, line: [head, ...cont.map((c) => `                    ${c}`)].join('\n') });
  };
  let subTick = -1;
  let sub = 0;
  const tns = () => {
    if (subTick !== now) {
      subTick = now;
      sub = 0;
    }
    return now * 1000 + Math.min(999, ++sub); // sub-µs ordering, monotone within a tick
  };

  const threads: SimThread[] = [];
  const byId = new Map<string, SimThread>();
  const mk = (id: string, pid: number, tid: number, proc: string, name: string, prio: number, script: () => Generator<Action>, idle = false) => {
    const th: SimThread = { id, pid, tid, proc, name, prio, idle, state: 'READY', script: script(), remaining: 0, wake: 0, eligibleAt: 0, readySince: 0, cpu: null, queue: [], client: null };
    threads.push(th);
    byId.set(id, th);
    return th;
  };

  const F = {
    hog: spec.regression || !!spec.faults?.hog,
    slowServer: spec.regression || !!spec.faults?.slowServer,
    irqStorm: spec.regression || !!spec.faults?.irqStorm,
  };
  // ---- workload
  mk('ctrl', 4101, 1, '/usr/bin/motor_ctrl', 'control', 50, function* () {
    yield { k: 'mark', s: 'INST|BUDGET|control_cycle|400' };
    let next = 1000;
    for (;;) {
      yield { k: 'sleepUntil', t: next };
      yield { k: 'mark', s: 'INST|B|control_cycle' };
      yield { k: 'compute', us: 110 + Math.floor(rnd() * 40) };
      yield { k: 'send', to: 'sensor' };
      yield { k: 'compute', us: 70 + Math.floor(rnd() * 30) + (rnd() < 0.01 ? 60 : 0) };
      yield { k: 'mark', s: 'INST|E|control_cycle' };
      next += 1000;
    }
  });
  mk('sensor', 4102, 1, '/usr/sbin/sensor_srv', 'rx', 49, function* () {
    for (;;) {
      yield { k: 'receive' };
      yield { k: 'compute', us: F.slowServer ? 85 + Math.floor(rnd() * 25) : 35 + Math.floor(rnd() * 10) };
      yield { k: 'reply' };
    }
  });
  mk('telemetry', 4103, 1, '/usr/bin/telemetry', 'uplink', 30, function* () {
    for (;;) {
      yield { k: 'compute', us: 2200 + Math.floor(rnd() * 600) };
      yield { k: 'sleepUntil', t: now + 20000 };
    }
  });
  mk('hmi', 4105, 1, '/usr/bin/hmi', 'render', 20, function* () {
    let next = 0;
    for (;;) {
      yield { k: 'compute', us: 3500 + Math.floor(rnd() * 1500) };
      next += 33333;
      yield { k: 'sleepUntil', t: next };
    }
  });
  mk('logger', 4104, 1, '/usr/bin/logger', 'flush', 10, function* () {
    for (;;) {
      yield { k: 'compute', us: 400 + Math.floor(rnd() * 200) };
      yield { k: 'sleepUntil', t: now + 250 };
    }
  });
  if (F.hog) {
    // Misconfiguration under test: a camera pipeline accidentally launched at prio 55
    // with two workers released in phase — together they occupy both CPUs.
    for (const w of [1, 2]) {
      mk(`cam${w}`, 4106, w, '/usr/bin/camera_pipeline', `worker${w}`, 55, function* () {
        let next = 7300 + w * 3;
        for (;;) {
          yield { k: 'sleepUntil', t: next };
          yield { k: 'compute', us: 450 + Math.floor(rnd() * 500) };
          next += 15000;
        }
      });
    }
  }
  const idle: SimThread[] = [];
  for (let c = 0; c < spec.cpus; c++) {
    idle.push(
      mk(`idle${c}`, 1, c + 1, 'procnto-smp-instr', `idle`, 0, function* () {}, true),
    );
  }

  // ---- interrupts
  interface Irq { vector: string; cpu: number; next: number; period: () => number; dur: () => number }
  const irqs: Irq[] = [
    { vector: '0x1b', cpu: 0, next: 1000, period: () => 1000, dur: () => 2 + Math.floor(rnd() * 3) },
    { vector: '0x60', cpu: 1, next: 2500, period: () => 3000 + Math.floor(rnd() * 4000), dur: () => (F.irqStorm && rnd() < 0.08 ? 90 + Math.floor(rnd() * 60) : 4 + Math.floor(rnd() * 4)) },
  ];
  const isrUntil = new Array(spec.cpus).fill(0);
  const running: (SimThread | null)[] = new Array(spec.cpus).fill(null);

  const setState = (th: SimThread, s: string, cpu: number) => {
    th.state = s;
    emit(tns(), cpu, 'THREAD', `TH${s}`, `pid:${th.pid} tid:${th.tid} prio:${th.prio}`);
  };
  const makeReady = (th: SimThread, cpu: number) => {
    setState(th, 'READY', cpu);
    th.readySince = now;
    th.eligibleAt = now + 1 + Math.floor(rnd() * 3); // kernel dispatch overhead
  };
  const release = (th: SimThread) => {
    if (th.cpu !== null && running[th.cpu] === th) running[th.cpu] = null;
    th.cpu = null;
  };

  // advance a running thread's script until it computes or blocks
  const step = (th: SimThread, cpu: number): void => {
    for (let guard = 0; guard < 50; guard++) {
      const r = th.script.next();
      if (r.done) {
        setState(th, 'DEAD', cpu);
        release(th);
        return;
      }
      const a = r.value;
      switch (a.k) {
        case 'compute':
          th.remaining = a.us;
          return;
        case 'mark':
          emit(tns(), cpu, 'USREVENT', 'EVENT:900', `str:${a.s}`);
          continue;
        case 'sleepUntil':
          if (a.t <= now) continue;
          emit(tns(), cpu, 'KER_CALL', 'CLOCK_NANOSLEEP', '');
          setState(th, 'NANOSLEEP', cpu);
          th.wake = a.t;
          release(th);
          return;
        case 'send': {
          const srv = byId.get(a.to)!;
          emit(tns(), cpu, 'KER_CALL', 'MSG_SENDV', `coid:0x40000001`);
          if (srv.state === 'RECEIVE') {
            srv.client = th;
            setState(th, 'REPLY', cpu);
            makeReady(srv, cpu);
          } else {
            setState(th, 'SEND', cpu);
            srv.queue.push(th);
          }
          release(th);
          return;
        }
        case 'receive': {
          emit(tns(), cpu, 'KER_CALL', 'MSG_RECEIVEV', `chid:0x1`);
          const c = th.queue.shift();
          if (c) {
            th.client = c;
            setState(c, 'REPLY', cpu);
            emit(tns(), cpu, 'KER_EXIT', 'MSG_RECEIVEV', `rcvid:0x${(c.pid * 16 + c.tid).toString(16)}`);
            continue;
          }
          setState(th, 'RECEIVE', cpu);
          release(th);
          return;
        }
        case 'reply': {
          emit(tns(), cpu, 'KER_CALL', 'MSG_REPLYV', '');
          const c = th.client;
          th.client = null;
          if (c) makeReady(c, cpu);
          emit(tns(), cpu, 'KER_EXIT', 'MSG_REPLYV', 'ret_val:0');
          continue;
        }
      }
    }
  };

  // ---- initial state (what _NTO_TRACE_START reports)
  const procs = new Map<number, string>();
  for (const th of threads) procs.set(th.pid, th.proc);
  for (const [pid, name] of procs) emit(0, 0, 'PROCESS', 'PROCCREATE_NAME', '', [`ppid:1`, `pid:${pid}`, `name:${name}`]);
  for (const th of threads) {
    if (th.idle) continue;
    setState(th, 'READY', 0);
  }
  for (let c = 0; c < spec.cpus; c++) {
    running[c] = idle[c];
    idle[c].cpu = c;
    setState(idle[c], 'RUNNING', c);
  }

  for (now = 0; now < spec.durationUs; now++) {
    // wakeups
    for (const th of threads) if (th.state === 'NANOSLEEP' && th.wake <= now) makeReady(th, 0);
    // interrupts
    for (const irq of irqs) {
      if (now >= irq.next) {
        const d = irq.dur();
        emit(now * 1000 + 0.1, irq.cpu, 'INT_ENTR', '', `interrupt:${irq.vector}`);
        emit((now + d) * 1000, irq.cpu, 'INT_EXIT', '', `interrupt:${irq.vector}`);
        isrUntil[irq.cpu] = Math.max(isrUntil[irq.cpu], now + d);
        irq.next = now + irq.period();
      }
    }
    // schedule: highest prio first, FIFO within prio
    const ready = threads.filter((t) => t.state === 'READY' && !t.idle && t.cpu === null && t.eligibleAt <= now).sort((a, b) => b.prio - a.prio || a.readySince - b.readySince);
    for (const th of ready) {
      let target = -1;
      for (let c = 0; c < spec.cpus; c++) if (!running[c] || running[c]!.idle) { target = c; break; }
      if (target < 0) {
        let low = th.prio;
        for (let c = 0; c < spec.cpus; c++) if (running[c] && running[c]!.prio < low) { low = running[c]!.prio; target = c; }
      }
      if (target < 0) continue;
      const prev = running[target];
      if (prev) {
        if (prev.idle) setState(prev, 'READY', target);
        else makeReady(prev, target);
        prev.cpu = null;
      }
      running[target] = th;
      th.cpu = target;
      setState(th, 'RUNNING', target);
      if (th.remaining <= 0) step(th, target);
    }
    // put idle back on empty CPUs
    for (let c = 0; c < spec.cpus; c++) {
      if (!running[c]) {
        running[c] = idle[c];
        idle[c].cpu = c;
        setState(idle[c], 'RUNNING', c);
      }
    }
    // execute one microsecond
    for (let c = 0; c < spec.cpus; c++) {
      if (isrUntil[c] > now) continue;
      const th = running[c];
      if (!th || th.idle) continue;
      th.remaining--;
      if (th.remaining <= 0) step(th, c);
    }
  }

  out.sort((a, b) => a.ns - b.ns || a.o - b.o);
  const header = [
    `# Critical Instant SYNTHETIC TRACE — generated by the Critical Instant scenario simulator; NOT captured on a QNX target.`,
    `# provenance: synthetic`,
    `# note: ${spec.note}`,
    `TRACEPRINTER-compatible text (default -p format), scenario "${spec.name}", seed ${spec.seed}`,
    ` -- HEADER FILE INFORMATION -- `,
    `       TRACE_FILE_NAME:: synthetic/${spec.name}.kev`,
    `  TRACE_CYCLES_PER_SEC:: 1000000000`,
    `         TRACE_CPU_NUM:: ${spec.cpus}`,
    `         TRACE_SYSNAME:: QNX`,
    `       TRACE_MACHINE:: instant-sim`,
    `   INSTANT_PROVENANCE:: synthetic`,
    ` -- KERNEL EVENTS -- `,
  ];
  return header.join('\n') + '\n' + out.map((e) => e.line).join('\n') + '\n';
}

export const SCENARIOS: Record<string, ScenarioSpec> = {
  baseline: {
    name: 'baseline',
    note: 'Motor-control loop (1 kHz, prio 50, 400 µs budget) querying a sensor server via MsgSend, with telemetry, HMI and logger load on 2 CPUs. Healthy configuration.',
    durationUs: 400_000,
    cpus: 2,
    seed: 7,
    regression: false,
  },
  regression: {
    name: 'regression',
    note: 'Same system after a change: camera_pipeline launched at prio 55 (above the control loop) with two in-phase workers, slower sensor server handler, occasional long NIC interrupt.',
    durationUs: 400_000,
    cpus: 2,
    seed: 7,
    regression: true,
  },
};
