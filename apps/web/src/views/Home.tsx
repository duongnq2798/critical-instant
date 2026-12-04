import { api } from '../api.ts';
import type { Evidence, InstantScene, TraceSummary } from '../api.ts';
import type { Async } from '../lib.tsx';
import { ErrorBox, Glyph, ProvBadge, Skeleton, fmtInt, fmtNs, useAsync } from '../lib.tsx';
import { BudgetStrip } from '../components/BudgetStrip.tsx';
import { useRef } from 'react';
import { Crank, Orrery, OrreryLedger, OrreryLegend, useInstantClock, useOnScreen } from '../components/Orrery.tsx';
import { PlainTerm } from '../components/PlainTerm.tsx';
import { verdict } from '../components/verdict.ts';

/** The capture the hero's scene is built from, and its baseline (apps/web/scripts/hero-scene.ts writes scenes/<trace>.json). */
const HERO = { trace: 'qnx-regression', base: 'qnx-baseline' } as const;

/**
 * The precomputed critical instant of the bundled QNX regression capture.
 * Fetched at once, not after the trace list, so the hero's two-column layout is there from the first paint.
 */
function useHeroScene() {
  return useAsync<InstantScene | null>(() => fetch(new URL(`scenes/${HERO.trace}.json`, document.baseURI)).then((r) => (r.ok ? r.json() : null)).catch(() => null), [])[0];
}

function HeroOrrery({ scene }: { scene: InstantScene }) {
  const stage = useRef<HTMLDivElement>(null);
  const clock = useInstantClock(scene, 4000, useOnScreen(stage));
  return (
    <>
      <div className="hero-ledger">
        <OrreryLedger scene={scene} x={clock.x} />
      </div>
      <div className="hero-orrery" ref={stage}>
        <div className="orr-stage">
          <Orrery scene={scene} x={clock.x} mode="hero" title="The critical instant of the QNX 8.0 regression capture" />
        </div>
        <Crank scene={scene} clock={clock} />
        <OrreryLegend scene={scene} clock={clock} />
      </div>
    </>
  );
}

/**
 * A first-visit path: four real stops in this trace, in the order a reviewer would ask.
 * The first stop opens the exact window of the finding's first piece of evidence.
 */
function Tour({ id, live, ev }: { id: string; live: boolean; ev?: Evidence }) {
  const t = encodeURIComponent(id);
  const win = ev && ev.end !== undefined
    ? (() => {
        const pad = Math.max((ev.end - ev.start) * 0.35, 300_000);
        return `#/t/${t}/timeline?from=${Math.round(ev.start - pad)}&to=${Math.round(ev.end + pad)}&hl=${Math.round(ev.start)},${Math.round(ev.end)}${ev.thread ? `&thread=${encodeURIComponent(ev.thread)}` : ''}`;
      })()
    : `#/t/${t}/timeline`;
  const stops: [string, string, string][] = [
    ['Open the worst miss', ev ? `${ev.label.charAt(0).toUpperCase()}${ev.label.slice(1)}${ev.value ? `, ${ev.value}` : ''}: who ran, who waited, which message was in flight.` : 'The timeline at the moment the budget broke.', win],
    ['Read the investigation', `Claude walks the trace with read-only tools; the engine re-checks every claim it makes.${live ? '' : ' Recorded run.'}`, `#/t/${t}/investigate`],
    ['Run the regression gate', 'Baseline against candidate, the same check instant compare runs in CI.', '#/compare'],
    ['Share the verdict', 'Export a Markdown evidence report or a PNG evidence card from Diagnostics.', `#/t/${t}/overview`],
  ];
  return (
    <section className="tour" aria-labelledby="tour-h">
      <h2 id="tour-h">First visit? Four stops, about three minutes</h2>
      <ol>
        {stops.map(([title, text, href], i) => (
          <li key={title}>
            <a href={href}>
              <span className="tour-n ledger">{i + 1}</span>
              <span className="tour-t">{title} <Glyph name="arrow" size={11} /></span>
              <span className="tour-d ink2">{text}</span>
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Prefer the real QNX capture; fall back to the synthetic demo only when it is missing. */
const HERO_ORDER = [HERO.trace, 'sample-regression'];

export function Home({ traces }: { traces: Async<TraceSummary[]> }) {
  const list = traces.status === 'ready' ? traces.data : [];
  const demo = HERO_ORDER.map((id) => list.find((t) => t.id === id)).find(Boolean) ?? list[0];
  const [spans] = useAsync(() => (demo ? api.spans(demo.id) : Promise.resolve(null)), [demo?.id]);
  const [detail] = useAsync(() => (demo ? api.trace(demo.id) : Promise.resolve(null)), [demo?.id]);
  const a = detail.status === 'ready' ? detail.data?.analysis : undefined;
  const top = a?.findings.find((f) => f.rule === 'timing-budget') ?? a?.findings[0];
  const span = a?.spans.find((s) => s.budgetNs);
  const unobserved = demo && demo.silentNs > 0.05 * demo.durationNs ? Math.round((100 * demo.silentNs) / demo.durationNs) : 0;
  const heroScene = useHeroScene();
  const scene = heroScene.status === 'ready' ? heroScene.data : null;
  const showOrr = heroScene.status === 'loading' || !!scene;
  // The hero's links open its capture only where this server lists it (a server with other traces gets the demo button).
  const has = (id: string) => traces.status !== 'ready' || list.some((t) => t.id === id);
  const heroLinks = showOrr && has(HERO.trace);
  const heroT = encodeURIComponent(HERO.trace);

  return (
    <div className="page home" style={{ maxWidth: 1440 }}>
      <section className={showOrr ? 'hero hero-orr' : 'hero'}>
        <div className="hero-copy">
          {showOrr && <div className="eyebrow">QNX 8.0 · kernel trace · regression build</div>}
          <h1 className="display">Which thread broke your deadline?</h1>
          <p className="lead hero-lead">
            When a real-time program misses its <PlainTerm t="deadline">deadline</PlainTerm>, the cause is often not its own code but who else had the CPU.
            Critical Instant reads QNX 8.0 <PlainTerm t="kernelTrace">kernel traces</PlainTerm> and shows who held the CPUs while your <PlainTerm t="thread">thread</PlainTerm> waited, at its <PlainTerm t="criticalInstant"><em className="serif-i">critical instant</em></PlainTerm>: measured from the trace, never guessed. It runs on your machine.
          </p>
          {showOrr && (
            <p className="hero-verdict" aria-busy={!scene}>
              <span className="eyebrow">In this QNX 8.0 capture</span>
              {scene ? verdict(scene)?.text ?? scene.pick.text : <Skeleton h={66} />}
            </p>
          )}
          <div className="hero-actions">
            {showOrr && <a className="btn btn-primary" href="#/story">Read the story in plain words</a>}
            {heroLinks && <a className="btn" href={`#/t/${heroT}/instant${has(HERO.base) ? `?base=${encodeURIComponent(HERO.base)}` : ''}`}>Open this instant</a>}
            {heroLinks ? (
              <a className="btn" href={`#/t/${heroT}/overview`}>Open the QNX 8.0 capture</a>
            ) : (
              demo && (
                <a className="btn btn-primary" href={`#/t/${encodeURIComponent(demo.id)}/overview`}>
                  {demo.provenance === 'live' ? 'Open the QNX 8.0 capture' : 'Open the demo trace'}
                </a>
              )
            )}
            <a className="btn" href="#/traces">Drop your own trace</a>
            <a className="btn btn-ghost" href="#/capture">How it was captured</a>
          </div>
          <p className="hero-links">
            <a href="https://youtu.be/9hbdLSTIGXU" target="_blank" rel="noreferrer noopener">Video, 2½ min <Glyph name="out" size={10} /></a>
            <a href="https://github.com/duongnq2798/critical-instant" target="_blank" rel="noreferrer noopener">Source on GitHub <Glyph name="out" size={10} /></a>
            <a href="https://github.com/duongnq2798/critical-instant/blob/main/docs/guides/CODELAB.md" target="_blank" rel="noreferrer noopener">Codelab, 5 min <Glyph name="out" size={10} /></a>
          </p>
          <ul className="hero-proof" aria-label="What it is built on">
            <li><b>Real QNX 8.0 captures.</b> Recorded with tracelogger and read from traceprinter output. A simulated trace is labelled as one.</li>
            <li><b>Exact message passing.</b> Client-to-server pairs from the kernel's send, receive and reply events, followed through multi-hop chains.</li>
            <li><b>A gate for CI.</b> <code>instant compare</code> fails a build whose timing got worse and lists each measure that did.</li>
          </ul>
        </div>
        {showOrr &&
          (scene ? (
            <HeroOrrery scene={scene} />
          ) : (
            <>
              {/* Holds the ledger's and the dial's space until the scene arrives (CLS 0). */}
              <div className="hero-ledger" aria-hidden="true">
                <Skeleton h={496} />
              </div>
              <div className="hero-orrery" aria-busy="true">
                <div className="orr-stage">
                  <Skeleton />
                </div>
              </div>
            </>
          ))}
      </section>

      <section className="scope" aria-labelledby="scope-title">
        <header className="scope-head">
          <h2 id="scope-title">
            Budget line{span ? <>: <span className="ledger">{span.name}</span></> : null}
          </h2>
          {demo && <ProvBadge p={demo.provenance} />}
        </header>
        {span && (
          <dl className="readouts" aria-label="Measurements from this trace">
            <div><dt>Budget</dt><dd className="ledger" style={{ color: 'var(--warn)' }}>{fmtNs(span.budgetNs!)}</dd></div>
            <div><dt>Runs</dt><dd className="ledger">{fmtInt(span.stats.count)}</dd></div>
            <div><dt>Misses</dt><dd className="ledger" style={{ color: 'var(--crit)' }}>{fmtInt(span.violations)} <span className="muted">({(span.violationRate * 100).toFixed(1)}%)</span></dd></div>
            <div><dt>p99</dt><dd className="ledger">{fmtNs(span.stats.p99)}</dd></div>
            {unobserved > 0 && <div><dt>Unobserved</dt><dd className="ledger">{unobserved}%</dd></div>}
          </dl>
        )}
        <div className="scope-body">
          {traces.status === 'error' && <ErrorBox error={traces.error} />}
          {spans.status === 'loading' && <Skeleton h={170} />}
          {spans.status === 'error' && <ErrorBox error={spans.error} />}
          {spans.status === 'ready' && spans.data && demo && <BudgetStrip traceId={demo.id} data={spans.data} height={170} />}
        </div>
        <p className="scope-note muted">
          Each bar is one run of the control loop, timed between two probe markers in the kernel trace; the amber line is its budget. Click a red bar to open that moment in the timeline.
          {demo?.provenance === 'live' && ' Recorded on QNX 8.0 in a VirtualBox VM, so hypervisor pauses show up as hatched, unobserved time.'}
          {demo?.provenance === 'synthetic' && ' This trace is simulated, not captured on a QNX target.'}
        </p>
        {top && (
          <div className="scope-finding">
            <div className="muted" style={{ fontSize: 12 }}>What Critical Instant concluded from this trace</div>
            <div style={{ fontWeight: 600, marginTop: 4 }}>{top.title}</div>
            <div className="ink2" style={{ fontSize: 13, marginTop: 4, maxWidth: '96ch' }}>{top.summary}</div>
          </div>
        )}
      </section>

      {demo && top && <Tour id={demo.id} live={demo.provenance === 'live'} ev={top.evidence[0]} />}

      <ol className="process" aria-label="How it works">
        {[
          ['Instrument', 'Wrap the code that has a deadline in INSTANT_BEGIN and INSTANT_END. One header; each probe is a TraceEvent user event.'],
          ['Capture', 'Record with tracelogger on the QNX 8.0 target and convert with traceprinter. Existing traces work too.'],
          ['Explain', 'Budgets, READY latency, message-passing waits, interrupts and unobserved time, each tied to trace windows.'],
          ['Gate', 'instant compare fails CI when a change makes timing worse. The same engine runs in the CLI, API and MCP server.'],
        ].map(([t, d]) => (
          <li key={t}>
            <h3>{t}</h3>
            <p className="ink2">{d}</p>
          </li>
        ))}
      </ol>
      <p className="muted" style={{ fontSize: 13, marginTop: 20 }}>
        Source, evidence and build steps: <a href="https://github.com/duongnq2798/critical-instant" target="_blank" rel="noreferrer noopener">github.com/duongnq2798/critical-instant <Glyph name="out" size={10} /></a>
      </p>
    </div>
  );
}
