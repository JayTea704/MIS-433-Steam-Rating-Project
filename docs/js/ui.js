// Small rendering helpers that produce the design system's components as HTML strings.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);
export const isNum = (v) => typeof v === 'number' && !Number.isNaN(v);
export const metaBand = (v) => (v >= 75 ? 'high' : v >= 50 ? 'mid' : 'low');
export const steamBand = (v) => (v >= 80 ? 'high' : v >= 40 ? 'mid' : 'low');
export const fmtInt = (n) => (isNum(n) ? Math.round(n).toLocaleString('en-US') : '');
export const fmtPlayers = (n) => (!isNum(n) ? '' : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}K` : fmtInt(n));
export const signed = (v, d = 1) => `${v >= 0 ? '+' : ''}${v.toFixed(d)}`;
// Python's round() rounds halves to even; match it where the notebook rounds
export function pyRound(x, d = 0) {
  const m = 10 ** d, v = x * m, f = Math.floor(v), diff = v - f;
  const r = Math.abs(diff - 0.5) < 1e-9 ? (f % 2 === 0 ? f : f + 1) : Math.round(v);
  return r / m;
}

export const pill = (t, cls = '') => `<span class="pill ${cls}">${esc(t)}</span>`;
export const pills = (items, cls = '') => `<div class="row">${items.map((t) => pill(t, cls)).join('')}</div>`;
export const tile = (label, num, cls, note) => `<div class="tile"><span class="small">${esc(label)}</span><span class="num ${cls}">${esc(num)}</span><span class="small">${note}</span></div>`;
export const grid = (items, min = 200, gap = 16) => `<div class="grid" style="--min:${min}px;--gap:${gap}px">${items.join('')}</div>`;
const head = (kind, src) => `<div class="panel-head"><span class="kicker ${kind === 'AI analysis' ? 'ai' : ''}">${kind}</span><span class="src">${esc(src)}</span></div>`;
export const aiCard = (inner, src) => `<div class="card ai">${head('AI analysis', src)}${inner}</div>`;
export const factsCard = (inner, src) => `<div class="card facts">${head('Facts', src)}${inner}</div>`;
export const card = (inner) => `<div class="card">${inner}</div>`;
export function hbar(label, valTxt, pct, cmp = false, lw = 170) {
  return `<div class="bar" style="--lw:${lw}px"><span class="lab">${esc(label)}</span><div class="track"><div class="fill ${cmp ? 'cmp' : ''}" style="width:${Math.max(0, Math.min(100, pct)).toFixed(1)}%"></div></div><span class="val">${esc(valTxt)}</span></div>`;
}
export function table(headers, rows, numericCols = []) {
  const th = headers.map((h, i) => `<th class="${numericCols.includes(i) ? 'num' : ''}">${esc(h)}</th>`).join('');
  const tr = rows.map((r) => `<tr>${r.map((c, i) => `<td class="${numericCols.includes(i) ? 'num' : ''}">${c}</td>`).join('')}</tr>`).join('');
  return `<div class="table-box"><table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table></div>`;
}
export const status = (msg) => `<div class="status" role="status"><span class="spinner" aria-hidden="true"></span><span>${esc(msg)}</span></div>`;
export const errorBox = (msg) => `<div class="status error" role="alert">${esc(msg)}</div>`;
export const aiUnavailable = (err) => `<p class="small">AI analysis unavailable${err ? `: ${esc(err)}` : '.'}</p>`;

// One text node, updated while a long task runs
export function progress(target) {
  return (msg) => { target.innerHTML = status(msg); };
}

// Simple multi-series line chart in SVG (used for live player tracking)
export function lineChart(series, { height = 240 } = {}) {
  const W = 760, H = height, L = 64, R = 16, T = 16, B = 28;
  const pts = series.flatMap((s) => s.points);
  if (!pts.length) return '';
  const xs = pts.map((p) => p.t), ys = pts.map((p) => p.v).filter(isNum);
  const x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1, y1 = Math.max(...ys, 1) * 1.08, y0 = 0;
  const X = (t) => L + ((t - x0) / Math.max(x1 - x0, 1)) * (W - L - R), Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const colors = ['var(--accent)', 'var(--compare)', 'var(--ink)', 'var(--muted)'];
  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => { const v = y0 + f * (y1 - y0); return `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${L - 8}" y="${Y(v) + 4}" text-anchor="end">${fmtPlayers(v)}</text>`; }).join('');
  const lines = series.map((s, i) => {
    const d = s.points.filter((p) => isNum(p.v)).map((p, j) => `${j ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join('');
    const dots = s.points.filter((p) => isNum(p.v)).map((p) => `<circle cx="${X(p.t).toFixed(1)}" cy="${Y(p.v).toFixed(1)}" r="3" fill="${colors[i % 4]}"/>`).join('');
    return `<path d="${d}" fill="none" stroke="${colors[i % 4]}" stroke-width="2"/>${dots}`;
  }).join('');
  const t0 = new Date(x0).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  const t1 = new Date(x1).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  const legend = series.map((s, i) => `<span><i style="background:${colors[i % 4]}"></i>${esc(s.name)} (${fmtPlayers(s.points.at(-1)?.v)})</span>`).join('');
  return `<div class="legend">${legend}</div><svg class="line" viewBox="0 0 ${W} ${H}" role="img" aria-label="Live player counts">${grid}${lines}<text x="${L}" y="${H - 6}">${t0}</text><text x="${W - R}" y="${H - 6}" text-anchor="end">${t1}</text></svg>`;
}
