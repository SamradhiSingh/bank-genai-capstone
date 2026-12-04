// Small SVG chart kit, no chart library. Specs: 2px lines, ≤24px bars with 4px rounded data-ends,
// 2px surface gaps, hairline recessive grid, crosshair / per-mark tooltips, legend for ≥2 series,
// and a table view for every chart. Palette validated (light surface, colour-blind separation).
import { useEffect, useMemo, useRef, useState } from 'react';

export const SERIES = ['#0a8f84', '#d6962a', '#5b6ee1', '#e0624a']; // teal, brass, indigo, coral: fixed order

const compactFmt = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
export const rupeeCompact = (n) => `₹${compactFmt.format(n)}`;
export const rupee = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

function useWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    setW(Math.max(240, Math.floor(ref.current.getBoundingClientRect().width)));
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.floor(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

function niceTicks(max, count = 4) {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const ticks = [];
  for (let i = 0; i * step <= max + step * 0.001; i++) ticks.push(Number((i * step).toPrecision(12)));
  if (ticks.at(-1) < max) ticks.push(ticks.at(-1) + step);
  return ticks;
}

function Tooltip({ x, y, width, children }) {
  const left = Math.min(Math.max(x + 12, 0), width - 180);
  return <div className="viz-tip" style={{ left, top: Math.max(0, y - 10) }} role="status">{children}</div>;
}

/** Table view: every value reachable without hovering */
export function TableView({ columns, rows, summary = 'Show as table' }) {
  return (
    <details className="viz-table">
      <summary>{summary}</summary>
      <table className="ledger compact-table">
        <thead><tr>{columns.map((c, i) => <th key={c} className={i ? 'num' : ''}>{c}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} className={j ? 'num' : ''}>{v}</td>)}</tr>)}</tbody>
      </table>
    </details>
  );
}

export function Legend({ items }) {
  return (
    <ul className="viz-legend">
      {items.map((it) => (
        <li key={it.name}><i className={it.kind === 'line' ? 'key-line' : 'key-box'} style={{ background: it.color }} />{it.name}</li>
      ))}
    </ul>
  );
}

/** Single-series line with area wash, end dot + end label, crosshair tooltip */
export function LineChart({ points, height = 220, format = rupee, axisFormat = rupeeCompact, xLabel = (d) => d, color = SERIES[0], name = 'Balance' }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const m = { t: 16, r: 64, b: 28, l: 52 };
  const W = width, H = height, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const ys = points.map((p) => p.y);
  const ticks = niceTicks(Math.max(...ys) || 1);
  const yMax = ticks.at(-1);
  const x = (i) => m.l + (points.length < 2 ? iw / 2 : (i / (points.length - 1)) * iw);
  const y = (v) => m.t + ih - (v / yMax) * ih;
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join('');
  const area = `${line}L${x(points.length - 1)},${m.t + ih}L${x(0)},${m.t + ih}Z`;
  const xTickIdx = useMemo(() => {
    const n = points.length; if (n <= 1) return [0];
    const k = Math.max(2, Math.min(5, n, Math.floor(iw / 95))); return [...new Set(Array.from({ length: k }, (_, i) => Math.round((i * (n - 1)) / (k - 1))))];
  }, [points.length, iw]);
  const last = points.at(-1);

  function move(e) {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const i = Math.round(((px - m.l) / iw) * (points.length - 1));
    setHover(Math.max(0, Math.min(points.length - 1, i)));
  }
  function key(e) {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    setHover((h) => Math.max(0, Math.min(points.length - 1, (h ?? points.length - 1) + (e.key === 'ArrowRight' ? 1 : -1))));
  }

  return (
    <div className="viz" ref={ref} style={{ minHeight: H }}>
      {W > 0 && <svg width={W} height={H} role="img" aria-label={`${name}: ${points.length} points, latest ${last ? format(last.y) : 'none'}`}
        tabIndex={0} onPointerMove={move} onPointerLeave={() => setHover(null)} onKeyDown={key} onBlur={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line className="viz-grid" x1={m.l} x2={m.l + iw} y1={y(t)} y2={y(t)} />
            <text className="viz-axis" x={m.l - 8} y={y(t)} dy="0.32em" textAnchor="end">{axisFormat(t)}</text>
          </g>
        ))}
        {xTickIdx.map((i) => <text key={i} className="viz-axis" x={x(i)} y={H - 8} textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}>{xLabel(points[i].x)}</text>)}
        <path d={area} fill={color} opacity="0.1" />
        <path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        {last && (
          <>
            <circle cx={x(points.length - 1)} cy={y(last.y)} r="6" fill="var(--surface)" />
            <circle cx={x(points.length - 1)} cy={y(last.y)} r="4" fill={color} />
            <text className="viz-end" x={x(points.length - 1) + 10} y={y(last.y)} dy="0.32em">{axisFormat(last.y)}</text>
          </>
        )}
        {hover != null && (
          <g pointerEvents="none">
            <line className="viz-cross" x1={x(hover)} x2={x(hover)} y1={m.t} y2={m.t + ih} />
            <circle cx={x(hover)} cy={y(points[hover].y)} r="6" fill="var(--surface)" />
            <circle cx={x(hover)} cy={y(points[hover].y)} r="4" fill={color} />
          </g>
        )}
      </svg>}
      {hover != null && (
        <Tooltip x={x(hover)} y={y(points[hover].y)} width={W}>
          <span className="tip-x">{xLabel(points[hover].x, true)}</span>
          <span className="tip-row"><i className="key-line" style={{ background: color }} /><strong>{format(points[hover].y)}</strong> <span className="muted">{name}</span></span>
        </Tooltip>
      )}
    </div>
  );
}

/** Columns: grouped (default) or stacked; ≤24px bars, 4px rounded tops, 2px gaps, per-bar tooltips */
export function Columns({ categories, series, stacked = false, height = 220, format = rupee, axisFormat = rupeeCompact }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null); // {ci, si}
  const m = { t: 12, r: 12, b: 28, l: 52 };
  const W = width, H = height, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const totals = categories.map((_, ci) => (stacked ? series.reduce((s, se) => s + se.values[ci], 0) : Math.max(...series.map((se) => se.values[ci]))));
  const ticks = niceTicks(Math.max(...totals, 1));
  const yMax = ticks.at(-1);
  const band = iw / categories.length;
  const gap = 2;
  const barW = stacked ? Math.min(24, band * 0.6) : Math.min(24, (band * 0.7 - gap * (series.length - 1)) / series.length);
  const groupW = stacked ? barW : barW * series.length + gap * (series.length - 1);
  const y = (v) => m.t + ih - (v / yMax) * ih;
  const skip = Math.ceil(categories.length / Math.max(1, Math.floor(iw / 64)));

  // top-rounded rect path (4px data-end, square at the baseline)
  const bar = (x0, y0, w, h, round) => {
    if (h <= 0) return '';
    const r = round ? Math.min(4, w / 2, h) : 0;
    return `M${x0},${y0 + h}V${y0 + r}Q${x0},${y0} ${x0 + r},${y0}H${x0 + w - r}Q${x0 + w},${y0} ${x0 + w},${y0 + r}V${y0 + h}Z`;
  };

  const marks = [];
  categories.forEach((c, ci) => {
    const gx = m.l + ci * band + (band - groupW) / 2;
    let acc = 0;
    const topSi = stacked ? series.map((s) => s.values[ci] > 0).lastIndexOf(true) : -1;
    series.forEach((s, si) => {
      const v = s.values[ci];
      if (stacked) {
        const y1 = y(acc + v), h = y(acc) - y1 - (acc > 0 && v > 0 ? gap : 0);
        marks.push({ ci, si, d: bar(gx, y1, barW, h, si === topSi), hx: gx, hw: barW, hy: y1, hh: y(acc) - y1 });
        acc += v;
      } else {
        const x0 = gx + si * (barW + gap);
        marks.push({ ci, si, d: bar(x0, y(v), barW, y(0) - y(v), true), hx: x0, hw: barW, hy: y(v), hh: y(0) - y(v) });
      }
    });
  });
  const hm = hover && marks.find((mk) => mk.ci === hover.ci && mk.si === hover.si);

  return (
    <div className="viz" ref={ref}>
      {series.length > 1 && <Legend items={series.map((s, i) => ({ name: s.name, color: s.color || SERIES[i] }))} />}
      {W > 0 && <svg width={W} height={H} role="img" aria-label={`${series.map((s) => s.name).join(', ')} by ${categories.length} periods`}>
        {ticks.map((t) => (
          <g key={t}>
            <line className="viz-grid" x1={m.l} x2={m.l + iw} y1={y(t)} y2={y(t)} />
            <text className="viz-axis" x={m.l - 8} y={y(t)} dy="0.32em" textAnchor="end">{axisFormat(t)}</text>
          </g>
        ))}
        {categories.map((c, ci) => (ci % skip === 0 ? <text key={c + ci} className="viz-axis" x={m.l + ci * band + band / 2} y={H - 8} textAnchor="middle">{c}</text> : null))}
        {marks.map((mk) => (
          <g key={`${mk.ci}-${mk.si}`}>
            <path d={mk.d} fill={series[mk.si].color || SERIES[mk.si]} opacity={hover && (hover.ci !== mk.ci || hover.si !== mk.si) ? 0.55 : 1} />
            {/* hit target bigger than the mark */}
            <rect x={mk.hx - 2} y={Math.min(mk.hy, m.t + ih - 24) - 4} width={mk.hw + 4} height={Math.max(mk.hh, 24) + 4} fill="transparent" tabIndex={0}
              aria-label={`${categories[mk.ci]}, ${series[mk.si].name}: ${format(series[mk.si].values[mk.ci])}`}
              onPointerEnter={() => setHover({ ci: mk.ci, si: mk.si })} onPointerLeave={() => setHover(null)}
              onFocus={() => setHover({ ci: mk.ci, si: mk.si })} onBlur={() => setHover(null)} />
          </g>
        ))}
      </svg>}
      {hm && (
        <Tooltip x={hm.hx + hm.hw / 2} y={hm.hy} width={W}>
          <span className="tip-x">{categories[hm.ci]}</span>
          <span className="tip-row"><i className="key-line" style={{ background: series[hm.si].color || SERIES[hm.si] }} /><strong>{format(series[hm.si].values[hm.ci])}</strong> <span className="muted">{series[hm.si].name}</span></span>
        </Tooltip>
      )}
    </div>
  );
}

/** Horizontal bars, one series: row label left, value at the tip */
export function HBars({ items, format = (v) => v.toLocaleString('en-IN'), color = SERIES[0] }) {
  const max = Math.max(...items.map((i) => i.value), 1);
  return (
    <ul className="hbars">
      {items.map((it) => (
        <li key={it.label} title={`${it.label}: ${format(it.value)}`}>
          <span className="hb-label">{it.label}</span>
          <span className="hb-track"><i style={{ width: `${(it.value / max) * 100}%`, background: it.color || color }} /><b>{format(it.value)}</b></span>
        </li>
      ))}
    </ul>
  );
}

export function Sparkline({ values, width = 120, height = 36, color = '#d2a54a' }) {
  if (values.length < 2) return null;
  const max = Math.max(...values), min = Math.min(...values), span = max - min || 1;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * (width - 6) + 3).toFixed(1)},${(height - 4 - ((v - min) / span) * (height - 8)).toFixed(1)}`);
  const [lx, ly] = pts.at(-1).split(',');
  return (
    <svg width={width} height={height} aria-hidden="true" className="spark">
      <polyline points={pts.join(' ')} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={lx} cy={ly} r="3.5" fill={color} />
    </svg>
  );
}

/* ---------- data helpers ---------- */
export const dayKey = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); // YYYY-MM-DD in India time
export const shortDay = (k) => new Date(`${k}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

export function lastNDays(n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(dayKey(Date.now() - i * 86400000));
  return out;
}

/** Daily closing balance across accounts. entriesByAccount: {id: [{date, runningBalance}]} newest first */
export function dailyBalances(entriesByAccount, days) {
  const keys = lastNDays(days);
  const perAccount = Object.values(entriesByAccount).map((entries) => {
    const asc = [...entries].sort((a, b) => new Date(a.date) - new Date(b.date));
    let idx = 0, bal = 0;
    // balance before the window
    while (idx < asc.length && dayKey(asc[idx].date) < keys[0]) { bal = Number(asc[idx].runningBalance); idx++; }
    return keys.map((k) => { while (idx < asc.length && dayKey(asc[idx].date) <= k) { bal = Number(asc[idx].runningBalance); idx++; } return bal; });
  });
  return keys.map((k, i) => ({ x: k, y: perAccount.reduce((s, a) => s + a[i], 0) }));
}

/** Weekly money in / out, ignoring transfers between the customer's own accounts */
export function weeklyFlows(entries, weeks, ownLast4 = []) {
  const keys = lastNDays(weeks * 7);
  const labels = [], inn = [], out = [];
  for (let w = 0; w < weeks; w++) {
    const from = keys[w * 7], to = keys[w * 7 + 6];
    labels.push(shortDay(from));
    let a = 0, b = 0;
    for (const e of entries) {
      const k = dayKey(e.date);
      if (k < from || k > to) continue;
      if (e.counterparty && ownLast4.some((l4) => e.counterparty.endsWith(l4))) continue;
      if (e.direction === 'CREDIT') a += Number(e.amount); else b += Number(e.amount);
    }
    inn.push(a); out.push(b);
  }
  return { labels, inn, out };
}
