import { Suspense, lazy, useEffect } from 'react';
import { api } from './api.ts';
import type { TraceSummary } from './api.ts';
import { Glyph, Loading, Mark, ProvBadge, useAsync, useRoute, go } from './lib.tsx';
import { Home } from './views/Home.tsx';
import { Overview } from './views/Overview.tsx';
import { Timeline } from './views/Timeline.tsx';
import { Threads } from './views/Threads.tsx';
import { Library } from './views/Library.tsx';
import { Capture } from './views/Capture.tsx';
import { Investigate } from './views/Investigate.tsx';
import { Instant } from './views/Instant.tsx';
// The story loads on intent: it is not part of the first paint.
const Story = lazy(() => import('./views/Story.tsx').then((m) => ({ default: m.Story })));
const Compare = lazy(() => import('./views/Compare.tsx').then((m) => ({ default: m.Compare })));

export function App() {
  const route = useRoute();
  const [traces, reload] = useAsync(() => api.traces(), []);
  const [health] = useAsync(() => api.health(), []);
  const readOnly = health.status === 'ready' && health.data.readOnly;
  // The in-browser build knows its mode before the health call returns, so the sidebar footer never reflows.
  const inBrowser = import.meta.env.VITE_STATIC === '1' || (health.status === 'ready' && health.data.mode === 'browser');
  const list: TraceSummary[] = traces.status === 'ready' ? traces.data : [];
  const [section, id, sub] = route.path;
  const traceId = section === 't' ? id : list[0]?.id;
  const current = list.find((t) => t.id === traceId);
  const view = section === 't' ? sub ?? 'overview' : section ?? 'home';

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.metaKey || e.ctrlKey || e.altKey) return;
      if (!traceId) return;
      const map: Record<string, string> = { o: 'overview', n: 'instant', t: 'timeline', h: 'threads', i: 'investigate' };
      if (map[e.key]) go(`/t/${encodeURIComponent(traceId)}/${map[e.key]}`);
      if (e.key === 'c') go('/compare');
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [traceId]);

  useEffect(() => {
    document.title = current ? `${current.name} · Critical Instant` : 'Critical Instant';
  }, [current]);

  const link = (to: string, label: string, active: boolean, kbd?: string) => (
    <a href={`#/${to}`} aria-current={active ? 'page' : undefined}>
      {label}
      {kbd && <kbd>{kbd}</kbd>}
    </a>
  );
  const tid = traceId ? encodeURIComponent(traceId) : '';

  return (
    <div className="shell">
      <nav className="side" aria-label="Main">
        <a href="#/" className="brand" style={{ color: 'inherit', textDecoration: 'none' }}>
          <Mark />
          <span>
            <span className="brand-name">Critical Instant</span>
            <span className="brand-sub">QNX trace intelligence</span>
          </span>
        </a>
        <div className="nav">
          {link('', 'Home', view === 'home')}
          {link('story', 'The story', view === 'story')}
          <div className="nav-label">Trace</div>
          {traceId && link(`t/${tid}/overview`, 'Diagnostics', view === 'overview', 'O')}
          {traceId && link(`t/${tid}/instant`, 'Critical instant', view === 'instant', 'N')}
          {traceId && link(`t/${tid}/timeline`, 'Timeline', view === 'timeline', 'T')}
          {traceId && link(`t/${tid}/threads`, 'Threads', view === 'threads', 'H')}
          {traceId && link(`t/${tid}/investigate`, 'Investigate', view === 'investigate', 'I')}
          {/* While the trace list loads, hold the trace links' space so the rest of the nav does not jump. */}
          {!traceId && traces.status === 'loading' && [0, 1, 2, 3, 4].map((i) => <a key={i} className="nav-ph" aria-hidden="true" tabIndex={-1}>&nbsp;</a>)}
          <div className="nav-label">Workflow</div>
          {link('compare', 'Regression gate', view === 'compare', 'C')}
          {link('traces', 'Trace library', view === 'traces')}
          {link('capture', 'Capture on QNX', view === 'capture')}
        </div>
        <div className="side-foot">
          v0.1.0 · {inBrowser ? 'runs in your browser' : readOnly ? 'public read-only demo' : 'runs locally'} · no telemetry
          <br />
          <a href="https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/t/traceprinter.html" target="_blank" rel="noreferrer noopener">traceprinter docs <Glyph name="out" size={10} /></a>
        </div>
      </nav>
      <main className="main" id="main">
        {view !== 'home' && view !== 'story' && (
          <div className="topbar">
            <label className="sr-only" htmlFor="trace-pick">Trace</label>
            <select
              id="trace-pick"
              className="select"
              value={traceId ?? ''}
              onChange={(e) => go(`/t/${encodeURIComponent(e.target.value)}/${['overview', 'timeline', 'threads', 'investigate'].includes(view) ? view : 'overview'}`)}
              style={{ maxWidth: 320 }}
            >
              {list.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
            {current && (
              <div className="proof">
                <ProvBadge p={current.provenance} />
                {/* Short variant for phones (≤ 36 chars); CSS shows exactly one of the two. */}
                <span className="proof-short">
                  {current.provenance === 'synthetic' ? 'not from a QNX target' : current.provenance === 'live' ? 'QNX 8.0' : 'traceprinter'}
                  {current.silentNs > 0.05 * current.durationNs && <> · {Math.round((100 * current.silentNs) / current.durationNs)}% unobserved</>}
                </span>
                <span className="proof-wide">
                  {current.provenance === 'synthetic'
                    ? 'Simulated by Critical Instant — not captured on a QNX target.'
                    : current.provenance === 'live'
                      ? 'Captured on QNX 8.0 with tracelogger.'
                      : 'traceprinter output from a QNX target.'}
                  {current.silentNs > 0.05 * current.durationNs && (
                    <> {Math.round((100 * current.silentNs) / current.durationNs)}% unobserved (no events on any CPU).</>
                  )}
                </span>
                <a href="#/capture" aria-label={current.provenance === 'synthetic' ? 'capture a real trace' : 'how it was captured'}>
                  <span className="proof-wide">{current.provenance === 'synthetic' ? 'Capture a real trace' : 'How it was captured'}</span>
                  <span className="proof-short" aria-hidden><Glyph name="arrow" size={11} /></span>
                </a>
              </div>
            )}
          </div>
        )}
        {view === 'home' && <Home traces={traces} />}
        {view === 'overview' && traceId && <Overview id={traceId} />}
        {view === 'instant' && traceId && <Instant id={traceId} q={route.q} traces={list} />}
        {view === 'timeline' && traceId && <Timeline id={traceId} q={route.q} />}
        {view === 'threads' && traceId && <Threads id={traceId} />}
        {view === 'investigate' && traceId && <Investigate id={traceId} q={route.q} readOnly={readOnly} inBrowser={inBrowser} />}
        {view === 'compare' && (
          <Suspense fallback={<div className="page"><Loading label="Opening the regression gate" /></div>}>
            <Compare traces={list} q={route.q} />
          </Suspense>
        )}
        {view === 'traces' && <Library traces={traces} reload={reload} readOnly={readOnly} inBrowser={inBrowser} />}
        {view === 'capture' && <Capture />}
        {view === 'story' && (
          <Suspense fallback={<div className="page"><Loading label="Opening the story" /></div>}>
            <Story />
          </Suspense>
        )}
      </main>
    </div>
  );
}
