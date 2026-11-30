import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError } from './api.ts';
import type { Provenance, Severity } from './api.ts';

export function fmtNs(ns: number): string {
  const a = Math.abs(ns);
  if (a >= 1e9) return `${(ns / 1e9).toFixed(2)} s`;
  if (a >= 1e6) return `${(ns / 1e6).toFixed(2)} ms`;
  if (a >= 1e3) return `${(ns / 1e3).toFixed(1)} µs`;
  return `${Math.round(ns)} ns`;
}
/** A point in time, with as many digits as `resolutionNs` can tell apart (axis ticks, cursors). */
export function fmtAt(ns: number, resolutionNs: number): string {
  const unit = Math.abs(ns) >= 1e9 ? 1e9 : Math.abs(ns) >= 1e6 ? 1e6 : Math.abs(ns) >= 1e3 ? 1e3 : 1;
  const digits = Math.min(9, Math.max(0, Math.ceil(Math.log10(unit / Math.max(1, resolutionNs)))));
  return `${(ns / unit).toFixed(unit === 1 ? 0 : digits)} ${unit === 1e9 ? 's' : unit === 1e6 ? 'ms' : unit === 1e3 ? 'µs' : 'ns'}`;
}
export const fmtInt = (n: number) => n.toLocaleString('en-US');

/* ---------- routing (hash based, no server config needed) ---------- */
export interface Route { path: string[]; q: URLSearchParams }
export function parseHash(): Route {
  const h = location.hash.replace(/^#\/?/, '');
  const [p, qs] = h.split('?');
  return { path: p ? p.split('/').map(decodeURIComponent) : [], q: new URLSearchParams(qs ?? '') };
}
export function useRoute(): Route {
  const [r, setR] = useState(parseHash);
  useEffect(() => {
    const f = () => setR(parseHash());
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  return r;
}
export const go = (h: string) => {
  location.hash = h;
};

/* ---------- data hook with honest states ---------- */
export type Async<T> = { status: 'loading' } | { status: 'error'; error: ApiError } | { status: 'ready'; data: T };
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): [Async<T>, () => void] {
  const [state, set] = useState<Async<T>>({ status: 'loading' });
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    set({ status: 'loading' });
    fn().then(
      (data) => alive && set({ status: 'ready', data }),
      (e) => alive && set({ status: 'error', error: e instanceof ApiError ? e : new ApiError(0, 'client', String(e)) }),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  return [state, useCallback(() => setN((x) => x + 1), [])];
}

/* ---------- small components ---------- */
/**
 * State glyphs, drawn as SVG so they never fall outside the self-hosted font subset.
 * Shape carries the state as well as colour: miss = solid diamond, warning = triangle,
 * info = dot, ok = tick, synthetic = hollow dashed diamond, arrow/out = navigation.
 */
export type GlyphName = 'miss' | 'warn' | 'info' | 'ok' | 'fail' | 'capture' | 'synthetic' | 'arrow' | 'out' | 'swap';
export function Glyph({ name, size = 12, color = 'currentColor' }: { name: GlyphName; size?: number; color?: string }) {
  const p = { fill: 'none', stroke: color, strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden style={{ flexShrink: 0, verticalAlign: '-0.1em' }}>
      {name === 'miss' && <path d="M6 1.2 10.8 6 6 10.8 1.2 6Z" fill={color} />}
      {name === 'capture' && <path d="M6 1.2 10.8 6 6 10.8 1.2 6Z" fill={color} />}
      {name === 'synthetic' && <path d="M6 1.2 10.8 6 6 10.8 1.2 6Z" {...p} strokeDasharray="2 1.6" />}
      {name === 'warn' && <path d="M6 1.5 11 10.5H1Z" fill={color} />}
      {name === 'info' && <circle cx="6" cy="6" r="3.2" fill={color} />}
      {name === 'ok' && <path d="M2 6.4 4.8 9.2 10 2.8" {...p} strokeWidth={1.9} />}
      {name === 'fail' && <path d="M2.5 2.5 9.5 9.5M9.5 2.5 2.5 9.5" {...p} strokeWidth={1.9} />}
      {name === 'arrow' && <path d="M1.5 6h8.5M7 3l3 3-3 3" {...p} />}
      {name === 'out' && <path d="M4 2h6v6M10 2 3 9" {...p} />}
      {name === 'swap' && <path d="M2 4h8M7.5 1.5 10 4 7.5 6.5M10 8H2M4.5 5.5 2 8l2.5 2.5" {...p} />}
    </svg>
  );
}

/** The mark: a pulse overshooting the trigger level — the instant a deadline is missed. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="7" fill="var(--bg)" stroke="var(--line-major)" />
      <path d="M4 12.5h24" stroke="var(--warn)" strokeWidth="1.6" />
      <path d="M4 23h8l3.2-15.5L18.6 23H28" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx="14.2" cy="12.5" r="2.1" fill="var(--crit)" />
    </svg>
  );
}

const SEV_GLYPH: Record<Severity, GlyphName> = { critical: 'miss', warning: 'warn', info: 'info' };
export function SevBadge({ sev }: { sev: Severity }) {
  return (
    <span className={`badge b-${sev}`}>
      <Glyph name={SEV_GLYPH[sev]} size={10} />
      {sev}
    </span>
  );
}

const PROV_TEXT: Record<Provenance, string> = { synthetic: 'Synthetic', imported: 'Imported', live: 'QNX capture' };
const PROV_TITLE: Record<Provenance, string> = {
  synthetic: 'Generated by the Critical Instant simulator — not captured on a QNX target',
  imported: 'traceprinter output supplied by the user',
  live: 'Captured on a QNX 8.0 target with tracelogger and the Critical Instant probes',
};
export function ProvBadge({ p }: { p: Provenance }) {
  return (
    <span className={`badge b-${p}`} title={PROV_TITLE[p]}>
      <Glyph name={p === 'synthetic' ? 'synthetic' : 'capture'} size={10} />
      {PROV_TEXT[p]}
    </span>
  );
}

/** Text that came from a trace file: rendered as plain text, mono, length-capped, bidi-isolated. */
export function TraceText({ children, max = 160 }: { children: string; max?: number }) {
  const s = children.length > max ? children.slice(0, max - 1) + '…' : children;
  return (
    <bdi className="ledger" title={children.length > max ? children : undefined}>
      {s}
    </bdi>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty fade-in">
      <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden style={{ marginBottom: 10 }}>
        <path d="M20 4 36 20 20 36 4 20Z" fill="none" stroke="var(--line-strong)" strokeWidth="1.5" />
        <path d="M4 20h32" stroke="var(--line-strong)" strokeWidth="1.5" strokeDasharray="3 3" />
      </svg>
      <h3>{title}</h3>
      {children && <p className="muted" style={{ margin: '6px auto 14px', maxWidth: '52ch' }}>{children}</p>}
      {action}
    </div>
  );
}

export function ErrorBox({ error, retry }: { error: ApiError; retry?: () => void }) {
  return (
    <div className="error-box fade-in" role="alert">
      <h3>{error.code === 'offline' ? 'The API is not running' : error.code === 'not-found' ? 'Trace not found' : 'Something went wrong'}</h3>
      <p style={{ margin: '6px 0 10px' }} className="ink2">{error.message}</p>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        {retry && <button className="btn" onClick={retry}>Retry</button>}
        <span className="ledger muted" style={{ fontSize: 12 }}>code {error.code}</span>
      </div>
    </div>
  );
}

export function Skeleton({ h = 16, w = '100%' }: { h?: number; w?: number | string }) {
  return <div className="skel" style={{ height: h, width: w }} aria-hidden />;
}

export function Loading({ label }: { label: string }) {
  return (
    <div role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      <div className="grid g-4" style={{ marginBottom: 16 }}>
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} h={86} />)}
      </div>
      <Skeleton h={180} />
    </div>
  );
}
