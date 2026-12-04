// The critical instant of one trace: the orrery, its crank, the same instant as CPU lanes, and the ledger.
import type { InstantScene, TraceSummary } from '../api.ts';
import { api } from '../api.ts';
import { Empty, ErrorBox, ProvBadge, Skeleton, useAsync } from '../lib.tsx';
import { useRef } from 'react';
import { Crank, Orrery, OrreryLedger, OrreryLegend, useInstantClock, useOnScreen } from '../components/Orrery.tsx';
import { CpuStrip } from '../components/CpuStrip.tsx';
import { threadName } from '../components/orreryGeom.ts';
import { noInstantWords } from '../components/instantEmpty.ts';

function Scene({ id, scene, q }: { id: string; scene: InstantScene; q: URLSearchParams }) {
  const stage = useRef<HTMLDivElement>(null);
  const clock = useInstantClock(scene, 4000, useOnScreen(stage));
  const pad = Math.max(scene.instance.durationNs * 0.35, 300_000);
  const from = Math.round(scene.instance.start - pad);
  const to = Math.round(scene.instance.start + scene.instance.durationNs + pad);
  const hl = `${Math.round(scene.instance.start)},${Math.round(scene.instance.start + scene.instance.durationNs)}`;
  const link = (pick: string) => {
    const p = new URLSearchParams(q);
    p.set('pick', pick);
    return `#/t/${encodeURIComponent(id)}/instant?${p}`;
  };
  const what = scene.span.name ?? `${threadName(scene.threads, scene.span.victim)}'s longest wait`;
  return (
    <div className="instant-grid">
      <div className="instant-main">
        <div className="orr-stage" ref={stage}>
          <Orrery scene={scene} x={clock.x} mode="full" title={`The critical instant of ${what}`} />
        </div>
        <Crank scene={scene} clock={clock} />
        <CpuStrip scene={scene} clock={clock} />
        <OrreryLegend scene={scene} clock={clock} />
      </div>
      <aside className="instant-side">
        <OrreryLedger scene={scene} x={clock.x} />
        <div className="hero-actions">
          <a className="btn" href={`#/t/${encodeURIComponent(id)}/timeline?from=${from}&to=${to}&hl=${hl}&thread=${encodeURIComponent(scene.span.victim)}`}>
            Open in Timeline
          </a>
          {scene.span.name && scene.pick.rule !== 'longest' && (
            <a className="btn btn-ghost" href={link('longest')}>
              Show the longest miss
            </a>
          )}
          {scene.span.name && scene.pick.rule !== 'contention' && (
            <a className="btn btn-ghost" href={link('contention')}>
              Show the most contended miss
            </a>
          )}
        </div>
      </aside>
    </div>
  );
}

/** No instant to draw: say exactly why, from who waited for a CPU and where. */
function NoInstant({ id }: { id: string }) {
  const [t] = useAsync(() => api.trace(id), [id]);
  if (t.status === 'loading') return <Skeleton h={160} />;
  const w = noInstantWords(t.status === 'ready' ? t.data.analysis.threads : []);
  if (t.status === 'error') return <Empty title="No instant to draw in this trace">No application thread waited for a CPU in fully observed time. The Timeline still shows every thread.</Empty>;
  return <Empty title={w.title}>{w.body}</Empty>;
}

export function Instant({ id, q, traces }: { id: string; q: URLSearchParams; traces: TraceSummary[] }) {
  const base = q.get('base') ?? undefined;
  const [scene, retry] = useAsync(() => api.instant(id, { span: q.get('span') ?? undefined, pick: q.get('pick') ?? undefined, base }), [id, q.toString()]);
  const t = traces.find((x) => x.id === id);
  const others = traces.filter((x) => x.id !== id);
  const setBase = (b: string) => {
    const p = new URLSearchParams(q);
    if (b) p.set('base', b);
    else p.delete('base');
    location.hash = `#/t/${encodeURIComponent(id)}/instant?${p}`;
  };
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">The critical instant</div>
          <h1 className="instant-title">Who held the CPUs while it waited</h1>
        </div>
        <div className="instant-tools">
          {t && <ProvBadge p={t.provenance} />}
          <label className="muted">
            Baseline{' '}
            <select value={base ?? ''} onChange={(e) => setBase(e.target.value)}>
              <option value="">none (no thread is marked new)</option>
              {others.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </header>
      {scene.status === 'loading' && (
        <div className="instant-grid" aria-busy="true">
          <div className="orr-stage">
            <Skeleton />
          </div>
          <Skeleton h={420} />
        </div>
      )}
      {scene.status === 'error' && <ErrorBox error={scene.error} retry={retry} />}
      {scene.status === 'ready' && !scene.data && <NoInstant id={id} />}
      {scene.status === 'ready' && scene.data && <Scene id={id} scene={scene.data} q={q} />}
    </div>
  );
}
