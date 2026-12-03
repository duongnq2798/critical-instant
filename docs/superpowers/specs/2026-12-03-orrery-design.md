# Design: the Orrery, a picture of the critical instant drawn from the QNX trace

Status: concept, motion and screens approved in chat on 2026-12-03 (direction 1, "Orrery"). This file is the written spec for review. A throwaway mockup on the real capture was shown in chat; it is not product code.

## Problem

Critical Instant's engine is strong, but the product has no single image that a judge remembers. The four Stage 2 criteria weigh the same. Design is one of them, and the first ten seconds of the video and of the demo decide how a judge reads the rest. The brief asks for a fantasy style with depth and art. Every animation must have a purpose. The look must stay professional and true to QNX engineering, and it must serve the Developer Tooling & Host Tools track directly.

The project is already named after a concept from real-time theory. Liu and Layland (1973) define the *critical instant* as the moment when every higher-priority task is released at once, so a lower-priority task sees its longest delay. The design turns that idea into a picture. The picture is computed from the kernel trace, so it shows what happened and invents nothing.

## Goals

- **One image.** An orrery (a mechanical model of a planetary system), in the style of an engraved star chart on light paper. It shows one control cycle of a QNX 8.0 capture, and who held the CPUs while the deadline thread waited.
- **Pictures are data.** Every mark comes from the engine. No number is typed by hand. Where something is layout only (the angle on an orbit), the caption says so.
- **One signature interaction: the crank.** You scrub through the instant; the CPU arms swing to the thread each CPU ran; a ledger adds up how long each thread ran while the victim waited.
- **The same image everywhere.** It appears on the home hero, while a trace loads, in a new Instant view, as a baseline-versus-candidate sky on the regression gate, on the evidence card PNG, and in the 12-second cold open of the video.
- **The workspace stays an instrument.** Timeline, Threads, Diagnostics and Compare keep their function, and get only the shared type, colour and motion tokens.
- **Honest about what the trace cannot say.** For example, in the chosen regression cycle CPU 0 ran the idle thread for 1,047.0 µs while `control` was READY. The demo sets no runmask, and the trace does not explain this. The ledger shows that row with a note that says so.

## Non-goals

- No rewrite to Next.js and no Supabase. The app stays Vite + React with the engine in a Web Worker, and traces never leave the machine. A server-side store would weaken that privacy point and earn nothing with judges.
- No illustration that is not computed (no decorative stars, no mascots).
- No dark theme. The light editorial look stays the default (the user rejected the dark UI on 2026-12-02).
- No new runtime dependency. The orrery is plain SVG with `requestAnimationFrame`.

## The mapping (the legend shown under every orrery)

| Mark | Meaning in the trace |
|---|---|
| Sun at the centre | `procnto`, the QNX microkernel. Everything else is a process around it, which is true to the microkernel architecture. |
| Orbit radius | Thread priority. The closer to the sun, the sooner it runs. Bands: 254–255 (kernel threads), each distinct application priority present in the window, and idle on the outside. |
| Angle on an orbit | Layout only: a stable hash of the thread key, spread so labels do not collide. The caption says so. |
| Body | A thread. It is filled with trace ink while RUNNING, and has a dashed amber halo while READY. Only the victim's halo pulses. It is an outline in every other state. |
| Four-point red star | A thread that has no counterpart in the baseline (`inBaseline === false`, the same rule as `missContention`), labelled "new in this build". |
| Arms from the sun | One per CPU. Each points at the thread that CPU is RUNNING. With no thread recorded on that CPU, the arm retracts, dims and reads "CPU n · no thread recorded". |
| Limb (graduated ring) | The chosen cycle, from release to completion, graduated in µs. The victim's own record is drawn as time passes (teal = running, amber = waiting). The budget is an amber tick. Time past the budget is a red band. Completion is a red tick. |
| Sky (outermost ring) | Every cycle of the span over the whole capture. Angle = when it started, radius = log of its duration, red = over budget. Grey bands = unobserved time (no events on any CPU). A pointer marks the chosen cycle. |
| Crank | A range input under the orrery, with play/pause. It plays the window in 4 s and states the slow-down factor ("1,772× slower than real time"). |
| Ledger | For each thread that ran while the victim was READY inside the cycle: the accumulated µs up to the crank position, a bar, its priority and the new-in-this-build tag. The idle row is included, with its note. |

## Choosing the instant (the rule is shown on screen)

`criticalInstant` considers fully observed over-budget instances of the span: no unobserved time inside, the same filter as `missContention`. It picks the one where the most distinct application threads at or above the victim's priority ran while the victim was READY. Kernel threads of `procnto` (clock, IPI, idle) are not counted, because they run in every cycle; they still appear on the inner orbit and in the ledger. Ties go to the instance with the most READY time, then to the earliest. The view states the rule ("the miss where the most application threads at or above control's priority ran while it waited: 3") and offers "longest miss" as a second choice.

On the real regression capture, this picks the 3,555.1 µs cycle (8.9× the 400 µs budget), in which `control` was READY for 2,108.8 µs and `sensor`, `load1` and `load2` all ran. It is one of 24 misses where all three ran, and the 8th longest of 407 fully observed misses.

Other rules were measured and rejected:
- "Longest time with every CPU held by an equal- or higher-priority thread" picks a cycle dominated by the kernel's own clock and IPI threads, which is likely a hypervisor artefact.
- The cycle in the chat mockup (1,957.1 µs) was hand-picked and is not what the rule returns.

When a trace has no span with a budget, or no fully observed miss, the orrery falls back to a 5 ms window around the longest READY latency of the highest-priority thread with READY time. It names that choice, and the limb shows no budget. When there is no READY time at all, the view shows the designed empty state ("No thread waited for a CPU in this trace") instead of an orrery.

## Architecture

```
trace-engine
  instant.ts        criticalInstant(model, span?, baseline?, opts?) -> InstantScene   (pure, tested)
  index.ts          exports criticalInstant, InstantScene

apps/web
  components/Orrery.tsx      SVG renderer + crank + ledger; props: scene, mode ('hero' | 'full' | 'mini' | 'sky')
  components/orreryGeom.ts   pure geometry: radii by priority band, angle hash, label placement, arc paths
  components/evidenceCard.ts draws the orrery onto the existing canvas card (same geometry module)
  views/Instant.tsx          #/trace/<id>/instant[?span=&pick=longest] : full orrery + synced timeline strip
  views/Home.tsx             hero uses the precomputed scene
  views/Compare.tsx          two 'sky' orreries (baseline, candidate); new stars only on the right
  browser/worker.ts          new message 'instant' -> criticalInstant on the in-browser model
apps/api
  GET /api/traces/:id/instant?span=&pick=  -> InstantScene (same function, server mode)
apps/web/scripts/hero-scene.ts  writes apps/web/public/scenes/qnx-regression.json (committed)
```

`InstantScene` is plain JSON:

- `trace`: name and provenance;
- `span`: name, victim key, label and priority, `budgetNs`, and the chosen instance (start, duration);
- `pick`: the rule and its count;
- `windowNs`;
- `cpus`;
- `threads[]`: key, label, priority, idle, `inBaseline`, and intervals clipped to the window, with state and CPU;
- `ledger[]`: key and ns while READY;
- `sky`: start and duration for every instance, in integer µs;
- `gaps[]`;
- `totals`: cycles, misses, fully observed misses.

The worker, the API and the build script all call the one engine function. So the hero, the Instant view, the card and the video show the same numbers.

The hero scene is precomputed by `hero-scene.ts` and fetched as a small JSON file. The orrery's square is reserved in the layout, so it paints without parsing the trace and without layout shift. A test regenerates the scene and fails if the committed file is stale.

## Motion (every movement has one meaning)

| Motion | Meaning | Timing |
|---|---|---|
| Arm swing | A context switch on that CPU | Exponential ease, about 120 ms to settle |
| Amber halo pulse | The victim is waiting for a CPU | 1.1 s cycle; only the victim pulses |
| Star kindles once | This thread is new in this build | 600 ms scale + fade, first appearance only |
| Limb draws | Time passing in the cycle; red past the budget | Follows the crank |
| Orrery assembles while loading | Real worker stages: parsed → model → spans → contention | Each ring appears when its stage message arrives |
| Orrery shrinks into the wordmark | Entering the workspace from home | View Transitions shared element, 420 ms |

Only `transform`, `opacity` and SVG attributes on about 20 elements change per frame. The sky (thousands of dots) is drawn once. Under `prefers-reduced-motion: reduce`:

- nothing plays by itself;
- the crank rests at the moment the ledger peaks;
- transitions become 120 ms crossfades;
- no pulse and no kindle;
- every piece of information stays.

## Screens

- **Home.** Proof line; header; eyebrow; the question headline "Which thread broke your deadline?"; a lead that defines the critical instant in one sentence; two CTAs ("Open the QNX capture", "Drop your own trace"); the ledger on the left; the hero orrery on the right with crank and caption. Below the fold come three steps: capture on QNX 8.0, find the instant, gate the regression in CI with `instant compare`. At 390 px the orrery stacks above the ledger and the crank is full width.
- **Loading a dropped trace.** The orrery assembles from the user's own trace as the worker reports stages, then becomes that trace's Instant view.
- **Instant view (new).**
  - The full orrery, with a strip of the existing canvas timeline for the same window underneath. Scrubbing either moves both.
  - "Open in Timeline" keeps the window.
  - Each budget-miss finding in Diagnostics gets "Open this instant" (`pick=<instance start>`).
- **Regression gate.** Two sky orreries, baseline and candidate, show the same span. Stars that are new in the candidate appear only on the right. The existing verdict and table stay below.
- **Investigate.** Each verified claim that names a window gets "See it on the orrery". The AI draws nothing itself.
- **Evidence card PNG.** The orrery at the instant, plus the verdict numbers and the provenance line, drawn from the scene.
- **Video cold open.** It is recorded from the real Instant view: the sky, then the crank turning into the critical instant. It replaces scene B of the current hook. The narration stays.

Copy rules: names of threads are in the serif italic (star-chart labels), numbers and ids in Plex Mono, interface text in Plex Sans. Nothing says "confirmed" or "cause" unless the engine verified it.

## Accessibility and budgets (gates, never loosened to pass)

- **First-load JS** is at most 90 kB gzip, up from 72 kB today. The orrery component and its geometry add at most 12 kB.
- **Hero scene JSON** is at most 25 kB gzip.
- **CLS = 0** on home and on the Instant view.
- **60 fps** while playing, at a 4× CPU slowdown in DevTools.
- **Contrast:** the existing `scripts/contrast.ts` gate passes. New marks are at least 3:1 on the paper.
- **Crank keyboard:** it is a native range input. Arrows step 10 µs, PageUp and PageDown step 100 µs, Home and End go to release and completion. A polite live region announces the state of the victim and both CPUs, throttled to once per second while playing.
- **SVG description:** `role="img"` with a text summary of the instant (who held each CPU at the peak, the victim's wait, the budget multiple). The ledger is real text.
- **Screenshot matrix:** 390, 768 and 1440 px, with and without reduced motion, on Home, Instant, Compare and the card.

## Testing

- **Engine (`node:test`, real captures):**
  - `criticalInstant` on the regression capture picks the 3,555.1 µs cycle with `sensor`, `load1` and `load2` (3 application threads; 24 misses have all three).
  - Its ledger matches `whoRan` over the victim's READY intervals within 1 µs: sensor 1,375.4 µs, load2 835.1 µs, load1 598.4 µs, clock_cpu_0 105.1 µs, clock_cpu_1 70.8 µs, idle_cpu_0 1,047.0 µs.
  - `inBaseline` is false for load1 and load2.
  - On the baseline capture, no thread is marked new.
  - `pick=longest` returns the longest fully observed miss.
  - Fallback and empty states on a synthetic trace without budgets.
- **Geometry:** radii are monotonic in priority, angles are stable across runs, and labels do not overlap at 390 px (bounding-box check in the pure module).
- **Hero scene freshness test** (see Architecture).
- **Contrast gate, bundle-size check and the screenshot matrix** before each deploy.

## Order of work (about 6 working days, finishing before 2026-12-11)

1. `criticalInstant` and its tests; `hero-scene.ts` and the freshness test.
2. `orreryGeom.ts` and `Orrery.tsx`; the Home hero with ledger, crank and reduced-motion behaviour.
3. The Instant view with the synced timeline strip; links from Diagnostics; worker message and API endpoint.
4. Compare skies; Investigate links; evidence card.
5. Loading assembly and the View Transitions shrink; screenshot matrix; budgets.
6. Re-record the cold open, update the gallery, README, `docs/DEVPOST.md` and the Devpost entry; deploy Pages and the VPS.

That leaves the days up to the 2026-12-15 14:00 ET deadline as buffer.

## Risks

- **Story risk:** a judge reads the orrery as decoration. Mitigation: the legend sits under every orrery, the caption states what is layout only, and "Open in Timeline" is one click away.
- **Truth risk:** the chosen instant looks cherry-picked. Mitigation: the rule is printed, the "longest miss" choice is one click away, and the sky shows all 2,950 cycles.
- **Scope risk.** Cut order if time runs short:
  1. loading assembly;
  2. the View Transitions shrink;
  3. Investigate links;
  4. Compare skies.
  
  Never cut: the engine function with its tests, the Home hero, the Instant view, the evidence card and the cold open.
