import { useRef, useState } from 'react';
import { api, ApiError } from '../api.ts';
import type { TraceSummary } from '../api.ts';
import type { Async } from '../lib.tsx';
import { ErrorBox, Glyph, Loading, ProvBadge, fmtInt, fmtNs, go } from '../lib.tsx';
import { OrreryAssembly } from '../components/Orrery.tsx';

export function Library({ traces, reload, readOnly, inBrowser }: { traces: Async<TraceSummary[]>; reload: () => void; readOnly: boolean; inBrowser: boolean }) {
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<ApiError | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const upload = async (file: File) => {
    setErr(null);
    setBusy(`Analyzing ${file.name}…`);
    try {
      setStage(inBrowser ? '' : null);
      const rec = await api.upload(file.name, file, setStage);
      reload();
      // in the browser build the engine says whether there is an instant to open; the server build opens the overview
      go(`/t/${encodeURIComponent(rec.id)}/${rec.instant ? 'instant' : 'overview'}`);
    } catch (e) {
      setErr(e instanceof ApiError ? e : new ApiError(0, 'client', String(e)));
    } finally {
      setBusy(null);
      setStage(null);
    }
  };

  return (
    <div className="page fade-in">
      <div className="page-head">
        <div>
          <h1>Trace library</h1>
          <p className="lead">
            {inBrowser
              ? <>Add <span className="ledger">traceprinter</span> text output from any QNX 8.0 system. The engine runs in this tab: your trace is analyzed in your browser and is never uploaded. It is kept until you close the tab.</>
              : readOnly
              ? 'Traces available in this demo. Each one is labelled with where it came from.'
              : <>Import <span className="ledger">traceprinter</span> text output from any QNX 8.0 system. Files are analyzed and stored locally in <span className="ledger">.data/</span>; nothing leaves this machine.</>}
          </p>
        </div>
      </div>

      {readOnly ? (
        <div className="empty" style={{ marginBottom: 16, textAlign: 'left' }}>
          <h2>Read-only public demo</h2>
          <p className="ink2" style={{ margin: '6px 0 0', maxWidth: '72ch' }}>
            Importing is turned off on this hosted copy, so no one's traces are stored here. To analyze your own QNX traces, run Critical Instant locally:
          </p>
          <div className="code" style={{ marginTop: 10 }}>{`git clone <repo> && cd critical-instant && pnpm install
pnpm build:web && pnpm api     # http://127.0.0.1:8787`}</div>
        </div>
      ) : (
      <div
        className="drop"
        data-over={over}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const f = e.dataTransfer.files[0];
          if (f) void upload(f);
        }}
        style={{ marginBottom: 16 }}
      >
        {stage != null ? (
          <OrreryAssembly stage={stage} />
        ) : (
          <>
        <h2>Drop a trace here</h2>
        <p className="muted" style={{ margin: '6px 0 14px' }}>
          Text from <span className="ledger">traceprinter -f trace.kev -o trace.txt</span>. Binary .kev files are rejected with instructions.
        </p>
        <button className="btn btn-primary" onClick={() => input.current?.click()} disabled={!!busy}>
          {busy ?? 'Choose file'}
        </button>
          </>
        )}
        <input ref={input} type="file" accept=".txt,.log,text/plain" hidden onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
        <div aria-live="polite" className="sr-only">{busy ?? ''}</div>
      </div>
      )}
      {err && <div style={{ marginBottom: 16 }}><ErrorBox error={err} /></div>}

      {traces.status === 'loading' && <Loading label="Loading traces" />}
      {traces.status === 'error' && <ErrorBox error={traces.error} retry={reload} />}
      {traces.status === 'ready' && (
        <div className="card" style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr><th>Trace</th><th>Source</th><th className="num">Duration</th><th className="num">Events</th><th className="num">CPUs</th><th className="num">Health</th><th>Findings</th><th /></tr>
            </thead>
            <tbody>
              {traces.data.map((t) => (
                <tr key={t.id} className="clickable" tabIndex={0} onClick={() => go(`/t/${encodeURIComponent(t.id)}/overview`)} onKeyDown={(e) => e.key === 'Enter' && go(`/t/${encodeURIComponent(t.id)}/overview`)}>
                  <td><bdi>{t.name}</bdi><div className="ledger muted" style={{ fontSize: 11 }}>{new Date(t.createdAt).toLocaleString()}</div></td>
                  <td><ProvBadge p={t.provenance} /></td>
                  <td className="num">{fmtNs(t.durationNs)}</td>
                  <td className="num">{fmtInt(t.eventCount)}</td>
                  <td className="num">{t.cpuCount}</td>
                  <td className="num">{t.healthScore}</td>
                  <td style={{ whiteSpace: 'nowrap', fontSize: 12 }}>
                    <span style={{ color: 'var(--crit)' }} title="critical"><Glyph name="miss" size={9} /> {t.findings.critical}</span>{'  '}
                    <span style={{ color: 'var(--warn)' }} title="warning"><Glyph name="warn" size={10} /> {t.findings.warning}</span>{'  '}
                    <span style={{ color: 'var(--info)' }} title="info"><Glyph name="info" size={9} /> {t.findings.info}</span>
                  </td>
                  <td>
                    {!readOnly && !t.id.startsWith('sample-') && !(inBrowser && t.id.startsWith('qnx-')) && (
                      <button
                        className="btn btn-ghost"
                        style={{ height: 26, fontSize: 12 }}
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (!confirm(`Delete "${t.name}"? This removes the stored trace and its analysis.`)) return;
                          await api.remove(t.id);
                          reload();
                        }}
                      >
                        delete
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
