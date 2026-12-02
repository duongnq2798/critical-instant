import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { api } from '../api.ts';
import type { TimelineData } from '../api.ts';
import { ErrorBox, Skeleton, fmtAt, fmtNs, useAsync } from '../lib.tsx';
import { CursorReadout, useCursorStats } from '../components/CursorReadout.tsx';
import type { Cursors } from '../components/CursorReadout.tsx';

const AXIS_H = 28;
const CPU_H = 18;
const IRQ_H = 12;
const LANE_H = 22;

// Colours are CSS tokens (see styles.css) so the DOM legend and the canvas share one palette.
const STATE_COLOR: Record<string, string> = {
  RUNNING: 'var(--st-running)',
  READY: 'var(--st-ready)',
  SEND: 'var(--st-ipc)',
  REPLY: 'var(--st-ipc)',
  RECEIVE: 'var(--st-receive)',
  MUTEX: 'var(--st-mutex)',
  CONDVAR: 'var(--st-blocked)',
  SEM: 'var(--st-blocked)',
  JOIN: 'var(--st-blocked)',
  INTR: 'var(--st-blocked)',
};
const stateColor = (s: string) => STATE_COLOR[s] ?? 'var(--st-sleep)';
/** "instant-demo/sensor [794651:2]" -> "sensor"; a label without a thread name keeps its process ("devb-eide"). */
const phoneLaneLabel = (l: string) => {
  const base = l.replace(/\s*\[[^\]]*\]$/, '');
  const slash = base.indexOf('/');
  return slash >= 0 && slash < base.length - 1 ? base.slice(slash + 1) : base;
};
// message arrows
const MSG_COLOR = 'var(--st-msg)';
/** Above this many exchanges in view the links become noise; zoom in to see them. */
const MAX_MSG_LINKS = 400;
const stateHeight = (s: string) => (s === 'RUNNING' ? 1 : s === 'READY' ? 0.62 : s === 'SEND' || s === 'REPLY' ? 0.42 : s === 'RECEIVE' ? 0.22 : 0.14);

function hashHue(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return 190 + (h % 80); // stay in the blue–violet family, away from amber/red signals
}

function niceStep(rangeNs: number, px: number) {
  const target = rangeNs / Math.max(1, px / 110);
  const p = Math.pow(10, Math.floor(Math.log10(target)));
  for (const m of [1, 2, 5, 10]) if (p * m >= target) return p * m;
  return p * 10;
}

/** binary search: first segment with end >= t */
function firstSeg<T extends [number, number, ...unknown[]]>(segs: T[], t: number) {
  let lo = 0;
  let hi = segs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (segs[m][1] < t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

export function Timeline({ id, q }: { id: string; q: URLSearchParams }) {
  const [meta] = useAsync(() => api.trace(id), [id]);
  const duration = meta.status === 'ready' ? meta.data.durationNs : 0;
  const budgets = useMemo(() => {
    const m = new Map<string, number>();
    if (meta.status === 'ready') for (const s of meta.data.analysis.spans) if (s.budgetNs) m.set(s.name, s.budgetNs);
    return m;
  }, [meta]);

  const hl = useMemo(() => {
    const v = q.get('hl')?.split(',').map(Number);
    return v && v.length === 2 && v.every(Number.isFinite) ? (v as [number, number]) : null;
  }, [q]);
  const focus = q.get('thread');
  // A/B measurement cursors; an opened miss arrives with them already around it.
  const [cur, setCur] = useState<Cursors | null>(null);
  useEffect(() => setCur(hl ? [hl[0], hl[1]] : null), [hl]);

  const initial = useCallback((): [number, number] => {
    const f = Number(q.get('from'));
    const t = Number(q.get('to'));
    if (q.has('from') && q.has('to') && Number.isFinite(f) && Number.isFinite(t) && t > f) return [Math.max(0, f), t];
    return [0, duration || 1];
  }, [q, duration]);

  const [view, setView] = useState<[number, number]>([0, 1]);
  useEffect(() => {
    if (duration) setView(initial());
  }, [duration, initial]);

  const [data, setData] = useState<TimelineData | null>(null);
  const [fetched, setFetched] = useState<[number, number] | null>(null);
  const [err, setErr] = useState<Error | null>(null);
  const [loading, setLoading] = useState(false);

  // fetch a padded window when the view leaves the cached range or zooms in far
  useEffect(() => {
    if (!duration) return;
    const [a, b] = view;
    const w = b - a;
    if (fetched && a >= fetched[0] && b <= fetched[1] && w > (fetched[1] - fetched[0]) / 8) return;
    const fa = Math.max(0, a - w);
    const fb = Math.min(duration, b + w);
    const timer = setTimeout(() => {
      setLoading(true);
      api.timeline(id, fa, Math.max(fb, fa + 1)).then(
        (d) => {
          setData(d);
          setFetched([fa, fb]);
          setErr(null);
          setLoading(false);
        },
        (e) => {
          setErr(e);
          setLoading(false);
        },
      );
    }, 90);
    return () => clearTimeout(timer);
  }, [id, view, duration, fetched]);

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(1000);
  // Thread-name column: narrower on phones so the plot keeps most of the width.
  const LABEL_W = width < 640 ? 132 : 230;
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(320, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const lanes = useMemo(() => (data ? data.lanes.filter((l) => !l.idle) : []), [data]);
  const height = data ? AXIS_H + data.cpus.length * CPU_H + IRQ_H + 14 + lanes.length * LANE_H + 10 : 300;
  const plotW = width - LABEL_W - 12;
  const laneTop = data ? AXIS_H + data.cpus.length * CPU_H + IRQ_H + 14 : 0;

  // ---------- draw ----------
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !data) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = width * dpr;
    cv.height = height * dpr;
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    const [a, b] = view;
    const k = plotW / (b - a);
    const X = (t: number) => LABEL_W + (t - a) * k;
    const css = getComputedStyle(document.documentElement);
    const ink2 = css.getPropertyValue('--ink-2').trim();
    const muted = css.getPropertyValue('--muted').trim();
    const line = css.getPropertyValue('--line').trim();
    const mono = css.getPropertyValue('--font-ledger').trim();
    const ui = css.getPropertyValue('--font-ui').trim();
    // canvas cannot read var(): resolve tokens once per draw
    const resolved = new Map<string, string>();
    const paint = (v: string) => {
      if (!v.startsWith('var(')) return v;
      let c = resolved.get(v);
      if (c === undefined) resolved.set(v, (c = css.getPropertyValue(v.slice(4, -1)).trim()));
      return c;
    };

    // axis + grid
    const step = niceStep(b - a, plotW);
    g.font = `11px ${mono}`;
    g.textBaseline = 'middle';
    for (let t = Math.ceil(a / step) * step; t <= b; t += step) {
      const x = Math.round(X(t)) + 0.5;
      g.strokeStyle = line;
      g.beginPath();
      g.moveTo(x, AXIS_H - 6);
      g.lineTo(x, height);
      g.stroke();
      g.fillStyle = muted;
      g.fillText(fmtAt(t, step), x + 4, AXIS_H / 2);
    }

    // unobserved (silent gaps): no event on any CPU — a neutral hatch, never a data colour
    if (data.gaps.length) {
      const tile = document.createElement('canvas');
      tile.width = tile.height = 8 * dpr;
      const tg = tile.getContext('2d')!;
      tg.scale(dpr, dpr);
      tg.strokeStyle = muted;
      tg.globalAlpha = 0.45;
      tg.lineWidth = 1;
      tg.beginPath();
      tg.moveTo(0, 8);
      tg.lineTo(8, 0);
      tg.moveTo(-2, 2);
      tg.lineTo(2, -2);
      tg.moveTo(6, 10);
      tg.lineTo(10, 6);
      tg.stroke();
      const pat = g.createPattern(tile, 'repeat')!;
      pat.setTransform(new DOMMatrix().scale(1 / dpr));
      g.save();
      g.beginPath();
      g.rect(LABEL_W, 0, plotW + 12, height);
      g.clip();
      for (const [s, e] of data.gaps) {
        const x0 = X(s);
        const w = (e - s) * k;
        if (x0 + w < LABEL_W || x0 > width) continue;
        g.fillStyle = pat;
        g.fillRect(x0, AXIS_H, Math.max(1, w), height - AXIS_H);
        if (w > 84) {
          g.fillStyle = muted;
          g.font = `10px ${mono}`;
          g.fillText('unobserved', Math.max(LABEL_W, x0) + 4, AXIS_H + data.cpus.length * CPU_H + IRQ_H / 2 + 2);
        }
      }
      g.restore();
    }

    // highlight window (evidence)
    if (hl) {
      const x0 = Math.max(LABEL_W, X(hl[0]));
      const x1 = Math.min(width, X(hl[1]));
      if (x1 > x0) {
        g.fillStyle = 'rgba(179, 38, 27, 0.08)';
        g.fillRect(x0, AXIS_H, x1 - x0, height - AXIS_H);
        g.strokeStyle = 'rgba(179, 38, 27, 0.7)';
        g.setLineDash([4, 3]);
        g.strokeRect(x0 + 0.5, AXIS_H + 0.5, x1 - x0 - 1, height - AXIS_H - 1);
        g.setLineDash([]);
      }
    }

    // A/B band and its width, written on the axis like a scope's delta readout
    if (cur) {
      const x0 = X(Math.min(cur[0], cur[1]));
      const x1 = X(Math.max(cur[0], cur[1]));
      const cx0 = Math.max(LABEL_W, x0);
      const cx1 = Math.min(LABEL_W + plotW, x1);
      if (cx1 > cx0) {
        g.fillStyle = 'rgba(18, 26, 30, 0.05)';
        g.fillRect(cx0, AXIS_H, cx1 - cx0, height - AXIS_H);
        const txt = `B − A  ${fmtNs(Math.abs(cur[1] - cur[0]))}`;
        g.font = `500 11px ${mono}`;
        const tw = g.measureText(txt).width + 12;
        const mx = Math.min(Math.max((cx0 + cx1) / 2 - tw / 2, LABEL_W + 24), LABEL_W + plotW - tw);
        g.fillStyle = css.getPropertyValue('--bg').trim();
        g.fillRect(mx, 3, tw, AXIS_H - 8);
        g.fillStyle = css.getPropertyValue('--cursor').trim();
        g.fillText(txt, mx + 6, AXIS_H / 2 - 1);
      }
    }

    const clipPlot = () => {
      g.save();
      g.beginPath();
      g.rect(LABEL_W, 0, plotW + 12, height);
      g.clip();
    };

    // CPU rows
    data.cpus.forEach((c, i) => {
      const y = AXIS_H + i * CPU_H;
      g.fillStyle = ink2;
      g.font = `11px ${mono}`;
      g.fillText(`CPU ${c.cpu}`, 10, y + CPU_H / 2);
      clipPlot();
      for (const [s, e, key] of c.segs) {
        const x0 = X(s);
        const w = Math.max(0.6, (e - s) * k);
        if (x0 + w < LABEL_W || x0 > width) continue;
        g.fillStyle = `hsl(${hashHue(key)} 70% ${focus === key ? 70 : 52}%)`;
        g.fillRect(x0, y + 2, w, CPU_H - 4);
        if (w > 60) {
          const lane = data.lanes.find((l) => l.key === key);
          g.fillStyle = '#04111f';
          g.font = `10px ${ui}`;
          g.fillText((lane?.label ?? key).slice(0, Math.floor(w / 6)), x0 + 4, y + CPU_H / 2);
        }
      }
      g.restore();
    });

    // interrupts
    const iy = AXIS_H + data.cpus.length * CPU_H + 2;
    g.fillStyle = ink2;
    g.font = `11px ${mono}`;
    g.fillText('IRQ', 10, iy + IRQ_H / 2);
    clipPlot();
    for (const [s, e] of data.interrupts) {
      const x0 = X(s);
      const w = Math.max(1, (e - s) * k);
      g.fillStyle = paint(e - s > 50_000 ? 'var(--span-over)' : 'var(--info)');
      g.fillRect(x0, iy + 1, w, IRQ_H - 2);
    }
    g.restore();

    // thread lanes
    lanes.forEach((ln, i) => {
      const y = laneTop + i * LANE_H;
      if (focus === ln.key) {
        g.fillStyle = paint('var(--accent-soft)');
        g.fillRect(0, y, width, LANE_H);
      }
      g.fillStyle = focus === ln.key ? paint('var(--accent)') : ink2;
      g.font = `12px ${ui}`;
      const room = LABEL_W - (ln.prio != null ? 44 : 16);
      // On a phone the column is narrow: show the thread's own name (sensor, control, ipi_cpu_0), not its process.
      let label = LABEL_W < 200 ? phoneLaneLabel(ln.label) : ln.label;
      if (g.measureText(label).width > room) {
        while (label.length > 1 && g.measureText(label + '…').width > room) label = label.slice(0, -1);
        label += '…';
      }
      g.fillText(label, 10, y + LANE_H / 2);
      if (ln.prio != null) {
        g.fillStyle = muted;
        g.font = `10px ${mono}`;
        g.textAlign = 'right';
        g.fillText(`p${ln.prio}`, LABEL_W - 8, y + LANE_H / 2);
        g.textAlign = 'left';
      }
      clipPlot();
      const segs = ln.segs;
      for (let j = firstSeg(segs, a); j < segs.length && segs[j][0] <= b; j++) {
        const [s, e, st] = segs[j];
        const x0 = X(s);
        const w = Math.max(0.6, (e - s) * k);
        const hgt = (LANE_H - 6) * stateHeight(st);
        g.fillStyle = paint(stateColor(st));
        g.fillRect(x0, y + LANE_H - 3 - hgt, w, hgt);
      }
      // probe spans on this lane
      for (const sp of data.spans) {
        if (sp.key !== ln.key) continue;
        const bud = budgets.get(sp.name);
        const over = bud != null && sp.end - sp.start > bud;
        g.fillStyle = paint(over ? 'var(--span-over)' : 'var(--span-ok)');
        g.fillRect(X(sp.start), y + 1, Math.max(1, (sp.end - sp.start) * k), 2);
      }
      g.restore();
      g.strokeStyle = line;
      g.beginPath();
      g.moveTo(0, y + LANE_H + 0.5);
      g.lineTo(width, y + LANE_H + 0.5);
      g.stroke();
    });

    // message passing: send (client -> receiving server) solid, reply (server -> client) dashed
    const laneY = new Map(lanes.map((l, i) => [l.key, laneTop + i * LANE_H + LANE_H / 2]));
    const msgs = (data.messages ?? []).filter((m) => (m[2] ?? m[1] ?? m[0]) >= a && m[0] <= b);
    if (msgs.length > 0 && msgs.length <= MAX_MSG_LINKS) {
      clipPlot();
      const halo = css.getPropertyValue('--bg').trim() || '#0b0f14';
      const link = (x0: number, y0: number, x1: number, y1: number, dashed: boolean) => {
        const ang = Math.atan2(y1 - y0, x1 - x0);
        const head = () => {
          g.beginPath();
          g.moveTo(x1, y1);
          g.lineTo(x1 - 7 * Math.cos(ang - 0.42), y1 - 7 * Math.sin(ang - 0.42));
          g.lineTo(x1 - 7 * Math.cos(ang + 0.42), y1 - 7 * Math.sin(ang + 0.42));
          g.closePath();
        };
        // a paper-coloured halo first, so the link reads over RUNNING / READY bars
        const msgColor = paint(MSG_COLOR);
        for (const [color, w] of [[halo, 4], [msgColor, 1.6]] as const) {
          g.strokeStyle = color;
          g.fillStyle = color;
          g.lineWidth = w;
          g.setLineDash(dashed && color === msgColor ? [3, 2] : []);
          g.beginPath();
          g.moveTo(x0, y0);
          g.lineTo(x1, y1);
          g.stroke();
          g.setLineDash([]);
          head();
          if (color === halo) g.stroke();
          g.fill();
        }
        g.beginPath();
        g.arc(x0, y0, 2, 0, Math.PI * 2);
        g.fill();
        g.lineWidth = 1;
      };
      for (const [snd, rcv, rply, c, srv] of msgs) {
        const yc = laneY.get(c);
        const ys = srv ? laneY.get(srv) : undefined;
        if (yc === undefined || ys === undefined || yc === ys) continue;
        if (rcv !== null) link(X(snd), yc, X(rcv), ys, false);
        if (rply !== null) link(X(rply), ys, X(rply), yc, true);
      }
      g.restore();
    }
  }, [data, view, width, height, plotW, lanes, laneTop, hl, focus, budgets, cur]);

  // ---------- interaction ----------
  const clampView = useCallback(
    (a: number, b: number): [number, number] => {
      const minW = 2_000;
      let w = Math.max(minW, b - a);
      if (w > duration) w = duration;
      let na = Math.max(0, a);
      if (na + w > duration) na = duration - w;
      return [na, na + w];
    },
    [duration],
  );
  const zoomAt = useCallback(
    (factor: number, px: number) => {
      setView(([a, b]) => {
        const t = a + ((px - LABEL_W) / plotW) * (b - a);
        return clampView(t - (t - a) * factor, t + (b - t) * factor);
      });
    },
    [plotW, clampView, LABEL_W],
  );
  const pan = useCallback((frac: number) => setView(([a, b]) => clampView(a + (b - a) * frac, b + (b - a) * frac)), [clampView]);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) pan((e.deltaX || e.deltaY) / 600);
      else zoomAt(Math.pow(1.0018, e.deltaY), Math.max(LABEL_W, e.clientX - r.left));
    };
    cv.addEventListener('wheel', onWheel, { passive: false });
    return () => cv.removeEventListener('wheel', onWheel);
  }, [zoomAt, pan, LABEL_W]);

  const drag = useRef<{ x: number; view: [number, number] } | null>(null);
  const [tip, setTip] = useState<{ x: number; y: number; lines: string[] } | null>(null);

  const hitTest = (px: number, py: number) => {
    if (!data || px < LABEL_W) return null;
    const [a, b] = view;
    const t = a + ((px - LABEL_W) / plotW) * (b - a);
    const tol = ((b - a) / plotW) * 2;
    const gap = data.gaps.find(([s, e]) => s <= t && e >= t);
    if (gap) return ['Unobserved', `${fmtNs(gap[1] - gap[0])} with no event on any CPU`, `@ ${fmtNs(gap[0])}`, 'The target was not executing (VM descheduled) or trace buffers were lost.'];
    if (py >= laneTop) {
      const ln = lanes[Math.floor((py - laneTop) / LANE_H)];
      if (!ln) return null;
      const i = firstSeg(ln.segs, t - tol);
      const s = ln.segs[i];
      if (!s || s[0] > t + tol) return null;
      const sp = data.spans.find((x) => x.key === ln.key && x.start <= t && x.end >= t);
      const bud = sp ? budgets.get(sp.name) : undefined;
      return [ln.label, `${s[2]}  ${fmtNs(s[1] - s[0])}${s[2] === 'RUNNING' ? `  on CPU ${s[3]}` : ''}`, `@ ${fmtNs(s[0])}`, ...(sp ? [`span ${sp.name}: ${fmtNs(sp.end - sp.start)}${bud ? ` (${((sp.end - sp.start) / bud).toFixed(2)}× budget)` : ''}`] : [])];
    }
    const ci = Math.floor((py - AXIS_H) / CPU_H);
    const c = data.cpus[ci];
    if (c) {
      const s = c.segs.find((x) => x[0] <= t + tol && x[1] >= t - tol);
      if (!s) return [`CPU ${c.cpu}`, 'idle'];
      return [`CPU ${c.cpu}`, data.lanes.find((l) => l.key === s[2])?.label ?? s[2], `ran ${fmtNs(s[1] - s[0])} @ ${fmtNs(s[0])}`];
    }
    return null;
  };

  const stats = useCursorStats(id, cur, focus);

  if (meta.status === 'error') return <div className="page"><ErrorBox error={meta.error} /></div>;
  const [va, vb] = view;
  const msgsInView = data ? (data.messages ?? []).filter((m) => (m[2] ?? m[1] ?? m[0]) >= va && m[0] <= vb).length : 0;

  return (
    <div className="page fade-in" style={{ maxWidth: 'none' }}>
      <div className="page-head">
        <div>
          <h1>Timeline</h1>
          <p className="lead">
            Thread states from kernel THREAD events, CPU occupancy and interrupts. Scroll to zoom, drag to pan, hover for exact values.
            {hl && <> The dashed red window is the evidence you opened.</>}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="ledger muted" style={{ fontSize: 12 }} aria-live="polite">
            {fmtNs(va)} to {fmtNs(vb)} · {fmtNs(vb - va)} {loading ? '· loading…' : ''}
          </span>
          {!cur && <button className="btn" onClick={() => setCur([va + (vb - va) / 3, va + (2 * (vb - va)) / 3])}>Place A/B cursors</button>}
          <button className="btn" onClick={() => zoomAt(0.5, LABEL_W + plotW / 2)} aria-label="Zoom in">+</button>
          <button className="btn" onClick={() => zoomAt(2, LABEL_W + plotW / 2)} aria-label="Zoom out">{'−'}</button>
          {hl && <button className="btn" onClick={() => setView(clampView(hl[0] - (hl[1] - hl[0]) * 1.2, hl[1] + (hl[1] - hl[0]) * 1.2))}>Fit evidence</button>}
          <button className="btn" onClick={() => setView([0, duration])}>Whole trace</button>
        </div>
      </div>

      <div className="legend" style={{ marginBottom: 10 }}>
        <span><i style={{ background: STATE_COLOR.RUNNING }} />RUNNING</span>
        <span><i style={{ background: STATE_COLOR.READY }} />READY (waiting for a CPU)</span>
        <span><i style={{ background: STATE_COLOR.REPLY }} />SEND / REPLY blocked</span>
        <span><i style={{ background: STATE_COLOR.RECEIVE }} />RECEIVE blocked</span>
        <span><i style={{ background: 'var(--st-sleep)' }} />sleeping / other</span>
        <span><i style={{ background: 'var(--span-ok)', height: 3 }} />probe span · <span style={{ color: 'var(--crit)' }}>red = over budget</span></span>
        {data && data.gaps.length > 0 && <span><i className="hatch" />unobserved: no event on any CPU</span>}
        {data && (data.messages?.length ?? 0) > 0 && (
          <span>
            <i style={{ background: MSG_COLOR, height: 2 }} />
            message: send → receive, dashed = reply{msgsInView > MAX_MSG_LINKS ? ' (zoom in to draw)' : ''}
          </span>
        )}
      </div>

      {cur && (
        <CursorReadout
          cur={cur}
          resolution={(vb - va) / plotW}
          stats={stats}
          onZoom={() => {
            const a = Math.min(cur[0], cur[1]);
            const b = Math.max(cur[0], cur[1]);
            const pad = Math.max((b - a) * 0.15, 2_000);
            setView(clampView(a - pad, b + pad));
          }}
          onClear={() => setCur(null)}
          colors={STATE_COLOR}
        />
      )}
      <div className="tl-wrap" ref={wrapRef}>
        {!data && !err && <div style={{ padding: 16 }}><Skeleton h={320} /></div>}
        {err && <div style={{ padding: 16 }}><ErrorBox error={err as never} /></div>}
        {data && (
          <canvas
            ref={canvasRef}
            className="tl-canvas"
            style={{ height }}
            tabIndex={0}
            role="img"
            aria-label={`Timeline from ${fmtNs(va)} to ${fmtNs(vb)}, ${lanes.length} threads. Use plus and minus to zoom, arrow keys to pan, 0 for the whole trace.`}
            onKeyDown={(e) => {
              if (e.key === '+' || e.key === '=') zoomAt(0.6, LABEL_W + plotW / 2);
              else if (e.key === '-') zoomAt(1.6, LABEL_W + plotW / 2);
              else if (e.key === 'ArrowLeft') pan(-0.2);
              else if (e.key === 'ArrowRight') pan(0.2);
              else if (e.key === '0') setView([0, duration]);
              else return;
              e.preventDefault();
            }}
            onPointerDown={(e) => {
              (e.target as HTMLElement).setPointerCapture(e.pointerId);
              drag.current = { x: e.clientX, view };
            }}
            onPointerUp={() => (drag.current = null)}
            onPointerLeave={() => setTip(null)}
            onPointerMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              if (drag.current) {
                const dx = e.clientX - drag.current.x;
                const [a, b] = drag.current.view;
                const dt = (-dx / plotW) * (b - a);
                setView(clampView(a + dt, b + dt));
                setTip(null);
                return;
              }
              const lines = hitTest(e.clientX - r.left, e.clientY - r.top);
              setTip(lines ? { x: e.clientX - r.left, y: e.clientY - r.top, lines } : null);
            }}
            onDoubleClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              zoomAt(0.4, e.clientX - r.left);
            }}
          />
        )}
        {data && cur && ([0, 1] as const).map((k) => {
          const t = cur[k];
          const x = LABEL_W + ((t - va) / (vb - va)) * plotW;
          if (x < LABEL_W - 1 || x > LABEL_W + plotW + 1) return null;
          const move = (clientX: number) => {
            const r = wrapRef.current!.getBoundingClientRect();
            const nt = Math.min(duration, Math.max(0, va + ((clientX - r.left - LABEL_W) / plotW) * (vb - va)));
            setCur((c) => (c ? (k === 0 ? [nt, c[1]] : [c[0], nt]) : c));
          };
          const drag = {
            onPointerDown: (e: React.PointerEvent) => { e.currentTarget.setPointerCapture(e.pointerId); e.stopPropagation(); setTip(null); },
            onPointerMove: (e: React.PointerEvent) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e.clientX); },
          };
          return (
            <div key={k} className="tl-cursor" style={{ left: x, height }}>
              <div className="tl-cursor-hit" {...drag} aria-hidden />
              <div
                className="tl-cursor-handle"
                role="slider"
                tabIndex={0}
                aria-label={`Cursor ${k ? 'B' : 'A'}`}
                aria-valuemin={0}
                aria-valuemax={Math.round(duration)}
                aria-valuenow={Math.round(t)}
                aria-valuetext={fmtAt(t, (vb - va) / plotW)}
                {...drag}
                onKeyDown={(e) => {
                  const px = (vb - va) / plotW;
                  const step = e.key === 'ArrowLeft' ? -px : e.key === 'ArrowRight' ? px : 0;
                  if (!step && e.key !== 'Home' && e.key !== 'End') return;
                  e.preventDefault();
                  const nt = e.key === 'Home' ? va : e.key === 'End' ? vb : Math.min(duration, Math.max(0, t + step * (e.shiftKey ? 20 : 2)));
                  setCur((c) => (c ? (k === 0 ? [nt, c[1]] : [c[0], nt]) : c));
                }}
              >
                {k ? 'B' : 'A'}
              </div>
            </div>
          );
        })}
        {tip && (
          <div className="tl-tip" style={{ left: Math.min(tip.x + 14, width - 300), top: tip.y + 14 }}>
            {tip.lines.map((l, i) => (
              <div key={i} style={i === 0 ? { color: 'var(--ink)', fontWeight: 600 } : { color: 'var(--ink-2)' }}>{l}</div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
