// SVG chart builders. Each returns an SVG string sized to `w`.
export const C = {
  bg: '#0E1014', card: '#171A20', bd: '#262A33', tx: '#F1F2F4', mu: '#A3A9B5',
  lime: '#C8F04A', orange: '#FF8B42', blue: '#4C9BFF', grey: '#5B6270',
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const shortDate = (iso) => `${+iso.slice(8, 10)} ${MON[+iso.slice(5, 7) - 1]}`;

function svg(w, h, label, inner, top = 10) {
  return `<svg width="100%" viewBox="0 -${top} ${w} ${h + top}" role="img" aria-label="${esc(label)}" preserveAspectRatio="xMidYMid meet">${inner}</svg>`;
}
function grid(w, y, label, x0 = 22) {
  return `<line x1="${x0}" x2="${w}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${C.bd}"/><text x="0" y="${(y + 4).toFixed(1)}" fill="${C.mu}" font-size="10">${label}</text>`;
}
const niceMax = (v, steps) => { for (const s of steps) if (v <= s) return s; return Math.ceil(v / 10) * 10; };

/** weeks: [{label, easy, hard, race}] hours */
export function stackedWeeks(weeks, w = 326, H = 140) {
  if (!weeks.length) return empty('No rides yet');
  const max = niceMax(Math.max(...weeks.map((x) => x.easy + x.hard + x.race)), [2, 4, 6, 8, 10, 12, 16, 20]);
  const ticks = [0, max / 2, max];
  let s = ticks.map((g) => grid(w, H - (g / max) * H, g + 'h')).join('');
  const n = weeks.length, slot = (w - 24) / n, bw = Math.min(18, slot * 0.65);
  weeks.forEach((x, i) => {
    const cx = 24 + i * slot + (slot - bw) / 2; let y = H;
    for (const [k, c] of [['easy', C.blue], ['hard', C.orange], ['race', C.lime]]) {
      const hh = (x[k] / max) * H;
      if (hh > 0.3) { s += `<rect x="${cx.toFixed(1)}" y="${(y - hh).toFixed(1)}" width="${bw.toFixed(1)}" height="${hh.toFixed(1)}" fill="${c}" rx="2"><title>${esc(x.label)}: ${x[k].toFixed(1)} h ${k}</title></rect>`; y -= hh; }
    }
    if (n <= 8 || i % Math.ceil(n / 8) === 0 || i === n - 1)
      s += `<text x="${(cx + bw / 2).toFixed(1)}" y="${H + 16}" fill="${C.mu}" font-size="10" text-anchor="middle">${esc(x.label)}</text>`;
  });
  return svg(w, H + 22, 'Weekly riding hours by intensity', s);
}

/** pts: [{date, ctl, atl}] */
export function fitness(pts, w = 326, H = 120) {
  if (pts.length < 2) return empty('Not enough data yet');
  const max = niceMax(Math.max(...pts.map((p) => Math.max(p.ctl, p.atl))), [20, 40, 60, 80, 100, 150]);
  const n = pts.length, px = (i) => 22 + (i * (w - 26)) / (n - 1), py = (v) => H - (v / max) * H;
  let s = [0, max / 2, max].map((g) => grid(w, py(g), g)).join('');
  const line = (k) => pts.map((p, i) => `${px(i).toFixed(1)},${py(p[k]).toFixed(1)}`).join(' ');
  s += `<polygon points="${px(0)},${H} ${line('ctl')} ${px(n - 1).toFixed(1)},${H}" fill="${C.lime}" opacity="0.12"/>`;
  s += `<polyline points="${line('atl')}" fill="none" stroke="${C.orange}" stroke-width="1.6" stroke-dasharray="4 3"/>`;
  s += `<polyline points="${line('ctl')}" fill="none" stroke="${C.lime}" stroke-width="2.4"/>`;
  const every = Math.ceil(n / 5);
  pts.forEach((p, i) => {
    if (i % every === 0 || i === n - 1)
      s += `<text x="${px(i).toFixed(1)}" y="${H + 16}" fill="${C.mu}" font-size="10" text-anchor="${i === n - 1 ? 'end' : i === 0 ? 'start' : 'middle'}">${shortDate(p.date)}</text>`;
  });
  s += `<circle cx="${px(n - 1).toFixed(1)}" cy="${py(pts[n - 1].ctl).toFixed(1)}" r="4" fill="${C.lime}"/>`;
  return svg(w, H + 22, 'Fitness and fatigue over time', s);
}

/** pts: [{date, value}] labelled dots with optional reference line */
export function dotLine(pts, { w = 326, H = 130, ref, refLabel, unit = 'W' } = {}) {
  if (!pts.length) return empty('No races yet');
  const vals = pts.map((p) => p.value).concat(ref ? [ref] : []);
  const lo = Math.floor((Math.min(...vals) - 10) / 10) * 10, hi = Math.ceil((Math.max(...vals) + 10) / 10) * 10;
  const n = pts.length, px = (i) => (n === 1 ? w / 2 : 26 + (i * (w - 52)) / (n - 1)), py = (v) => H - ((v - lo) / (hi - lo)) * H + 26;
  let s = '';
  if (ref) s += `<line x1="0" x2="${w}" y1="${py(ref).toFixed(1)}" y2="${py(ref).toFixed(1)}" stroke="${C.mu}" stroke-dasharray="3 4"/><text x="0" y="${(py(ref) - 5).toFixed(1)}" fill="${C.mu}" font-size="10">${esc(refLabel || '')}</text>`;
  if (n > 1) s += `<polyline points="${pts.map((p, i) => `${px(i).toFixed(1)},${py(p.value).toFixed(1)}`).join(' ')}" fill="none" stroke="${C.lime}" stroke-width="2.2"/>`;
  const every = Math.ceil(n / 7);
  pts.forEach((p, i) => {
    const last = i === n - 1;
    s += `<circle cx="${px(i).toFixed(1)}" cy="${py(p.value).toFixed(1)}" r="${last ? 5 : 3.5}" fill="${last ? C.lime : C.card}" stroke="${C.lime}" stroke-width="2"><title>${esc(p.title || '')}</title></circle>`;
    if (i % every === 0 || last) {
      s += `<text x="${px(i).toFixed(1)}" y="${(py(p.value) - 10).toFixed(1)}" fill="${C.tx}" font-size="11" font-weight="600" text-anchor="middle">${p.value}</text>`;
      s += `<text x="${px(i).toFixed(1)}" y="${H + 44}" fill="${C.mu}" font-size="10" text-anchor="middle">${shortDate(p.date)}</text>`;
    }
  });
  return svg(w, H + 50, `Values over time, last ${pts[n - 1].value} ${unit}`, s, 0);
}

/** pts: [{date, value}] scatter with linear trend */
export function scatterTrend(pts, { w = 326, H = 120, digits = 2 } = {}) {
  if (pts.length < 2) return empty('Needs a few endurance rides with power and heart rate');
  const t = (d) => Date.parse(d) / 864e5;
  const xs = pts.map((p) => t(p.date)), ys = pts.map((p) => p.value);
  const x0 = Math.min(...xs) - 3, x1 = Math.max(...xs) + 3;
  const lo = Math.min(...ys) - 0.05, hi = Math.max(...ys) + 0.05;
  const px = (x) => 26 + ((x - x0) / (x1 - x0)) * (w - 30), py = (v) => H - ((v - lo) / (hi - lo)) * H;
  let s = [lo + (hi - lo) * 0.1, (lo + hi) / 2, hi - (hi - lo) * 0.1].map((g) => grid(w, py(g), g.toFixed(digits), 26)).join('');
  const n = xs.length, mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n;
  let num = 0, den = 0; for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  if (den) { const b = num / den, a = my - b * mx; s += `<line x1="${px(x0)}" y1="${py(a + b * x0).toFixed(1)}" x2="${px(x1)}" y2="${py(a + b * x1).toFixed(1)}" stroke="${C.lime}" stroke-width="2" stroke-dasharray="5 4"/>`; }
  pts.forEach((p, i) => { s += `<circle cx="${px(xs[i]).toFixed(1)}" cy="${py(p.value).toFixed(1)}" r="4" fill="${C.blue}" opacity="0.9"><title>${shortDate(p.date)}: ${p.value}</title></circle>`; });
  // month labels
  const seen = new Set();
  for (let x = x0; x <= x1; x += 1) {
    const d = new Date(x * 864e5); const k = d.getUTCMonth();
    if (d.getUTCDate() === 15 && !seen.has(k)) { seen.add(k); s += `<text x="${px(x).toFixed(1)}" y="${H + 16}" fill="${C.mu}" font-size="10" text-anchor="middle">${MON[k]}</text>`; }
  }
  return svg(w, H + 22, 'Trend over time', s);
}

/** Power and HR trace for one ride */
export function trace(p, hr, durSec, w = 326, H = 120) {
  if (!p.length && !hr.length) return empty('No power or heart-rate stream for this ride');
  const pMax = Math.max(400, ...p) , n = Math.max(p.length, hr.length);
  const hLo = hr.length ? Math.min(...hr.filter((v) => v > 0)) - 10 : 0, hHi = hr.length ? Math.max(...hr) + 5 : 1;
  const px = (i, len) => 4 + (i * (w - 8)) / Math.max(1, len - 1);
  let s = '';
  if (p.length) s += `<polyline points="${p.map((v, i) => `${px(i, p.length).toFixed(1)},${(H - (v / pMax) * H).toFixed(1)}`).join(' ')}" fill="none" stroke="${C.lime}" stroke-width="1.3"/>`;
  if (hr.length) s += `<polyline points="${hr.map((v, i) => `${px(i, hr.length).toFixed(1)},${(H - ((Math.max(v, hLo) - hLo) / (hHi - hLo)) * H).toFixed(1)}`).join(' ')}" fill="none" stroke="${C.orange}" stroke-width="2"/>`;
  const mins = durSec / 60, step = mins > 90 ? 30 : mins > 40 ? 10 : 5;
  for (let m = 0; m <= mins; m += step) s += `<text x="${(4 + (m / mins) * (w - 8)).toFixed(1)}" y="${H + 15}" fill="${C.mu}" font-size="10" text-anchor="middle">${m}′</text>`;
  return svg(w, H + 20, `Power and heart rate across ${Math.round(mins)} minutes, ${n} points`, s, 4);
}

/** Power curve: today vs reference (log x) */
export function curve(today, best, durations, w = 326, H = 120) {
  const ds = durations.filter((d) => today[d] || best[d]);
  if (ds.length < 2) return empty('Not enough power data');
  const vals = ds.flatMap((d) => [today[d], best[d]]).filter(Boolean);
  const max = Math.max(...vals) * 1.05, min = Math.min(...vals) * 0.85;
  const lx = (d) => 6 + (Math.log(d) / Math.log(ds[ds.length - 1])) * (w - 12), py = (v) => H - ((v - min) / (max - min)) * H;
  const line = (src, col, dash) => {
    const pts = ds.filter((d) => src[d]).map((d) => `${lx(d).toFixed(1)},${py(src[d]).toFixed(1)}`);
    return pts.length > 1 ? `<polyline points="${pts.join(' ')}" fill="none" stroke="${col}" stroke-width="${dash ? 1.5 : 2.2}" ${dash ? 'stroke-dasharray="4 3"' : ''}/>` : '';
  };
  let s = line(best, C.grey, true) + line(today, C.lime, false);
  const lab = { 1: '1s', 5: '5s', 15: '15s', 60: '1m', 300: '5m', 1200: '20m', 3600: '60m' };
  for (const d of ds) if (lab[d]) s += `<text x="${lx(d).toFixed(1)}" y="${H + 15}" fill="${C.mu}" font-size="10" text-anchor="${d === ds[ds.length - 1] ? 'end' : d === ds[0] ? 'start' : 'middle'}">${lab[d]}</text>`;
  return svg(w, H + 20, 'Power curve, best power for each duration', s, 6);
}

export function bar(pct, col) {
  return `<div class="bar"><div style="width:${Math.max(0, Math.min(100, pct)).toFixed(1)}%;background:${col}"></div></div>`;
}
export function legend(items) {
  return `<div class="legend">${items.map(([n, c]) => `<span><i style="background:${c}"></i>${esc(n)}</span>`).join('')}</div>`;
}
export function empty(msg) { return `<p class="muted small empty">${esc(msg)}</p>`; }
export { esc };
