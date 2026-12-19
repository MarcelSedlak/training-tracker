// Pure ride-analysis functions. No DOM, no network — testable in Node.

export const ZONES = [
  { name: 'Z1 Recovery', lo: 0, hi: 0.55, color: '#5B6270' },
  { name: 'Z2 Endurance', lo: 0.55, hi: 0.75, color: '#4C9BFF' },
  { name: 'Z3 Tempo', lo: 0.75, hi: 0.90, color: '#46C2A8' },
  { name: 'Z4 Threshold', lo: 0.90, hi: 1.05, color: '#E8D44D' },
  { name: 'Z5 VO2max', lo: 1.05, hi: 1.20, color: '#FF8B42' },
  { name: 'Z6 Anaerobic', lo: 1.20, hi: 1.50, color: '#FF5C7A' },
  { name: 'Z7 Neuromuscular', lo: 1.50, hi: Infinity, color: '#C77DFF' },
];

export const CURVE_DURATIONS = [1, 5, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600];

const HARD_WORDS = /sweet ?spot|interval|30\/15|over-?under|2x20|2×20|3x12|threshold|vo2|ftp test|ramp test|tempo|openers/i;

/** Replace nulls: power → 0, HR/cadence → previous valid value. */
export function clean(arr, carry = false) {
  if (!Array.isArray(arr)) return [];
  const out = new Array(arr.length);
  let prev = 0;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v == null || Number.isNaN(v)) out[i] = carry ? prev : 0;
    else { out[i] = v; prev = v; }
  }
  return out;
}

export function mean(a) {
  if (!a.length) return 0;
  let s = 0; for (const v of a) s += v; return s / a.length;
}

/** Best average power over a window of `d` samples (1 Hz assumed). */
export function bestAvg(p, d) {
  if (p.length < d || d < 1) return null;
  let s = 0;
  for (let i = 0; i < d; i++) s += p[i];
  let best = s;
  for (let i = d; i < p.length; i++) { s += p[i] - p[i - d]; if (s > best) best = s; }
  return best / d;
}

export function powerCurve(p) {
  const c = {};
  for (const d of CURVE_DURATIONS) { const v = bestAvg(p, d); if (v != null) c[d] = Math.round(v); }
  return c;
}

/** Normalized power: 30 s rolling average, 4th power mean, 4th root. */
export function normalizedPower(p) {
  if (p.length < 30) return Math.round(mean(p));
  let s = 0; for (let i = 0; i < 30; i++) s += p[i];
  let acc = 0, n = 0;
  for (let i = 30; i <= p.length; i++) {
    const a = s / 30; acc += a * a * a * a; n++;
    if (i < p.length) s += p[i] - p[i - 30];
  }
  return Math.round(Math.pow(acc / n, 0.25));
}

export function zoneSeconds(p, ftp) {
  const z = ZONES.map(() => 0);
  for (const v of p) {
    const r = v / ftp;
    let k = ZONES.findIndex((zz) => r < zz.hi);
    if (k < 0) k = ZONES.length - 1;
    z[k]++;
  }
  return z;
}

/** Aerobic decoupling (Pa:HR) between first and second half, %, after a 10 min warm-up. */
export function decoupling(p, hr) {
  const start = Math.min(600, Math.floor(p.length / 4));
  const len = p.length - start;
  if (len < 1200 || hr.length !== p.length) return null;
  const mid = start + Math.floor(len / 2);
  const ef = (a, b) => {
    const pp = p.slice(a, b), hh = hr.slice(a, b).filter((v) => v > 0);
    const h = mean(hh); return h ? mean(pp) / h : null;
  };
  const e1 = ef(start, mid), e2 = ef(mid, p.length);
  if (!e1 || !e2) return null;
  return Math.round(((e1 - e2) / e1) * 1000) / 10;
}

export function downsample(a, n = 300) {
  if (a.length <= n) return a.map((v) => Math.round(v));
  const out = [], step = a.length / n;
  for (let i = 0; i < n; i++) {
    const s = Math.floor(i * step), e = Math.max(s + 1, Math.floor((i + 1) * step));
    out.push(Math.round(mean(a.slice(s, e))));
  }
  return out;
}

export function categorize(name, intensity) {
  const n = name || '';
  if (/\brace\b/i.test(n) && !/pre-?race|openers|warm-?up|spin-?ups/i.test(n)) return 'race';
  if (HARD_WORDS.test(name || '') || (intensity && intensity >= 0.85)) return 'hard';
  return 'easy';
}

/** ISO week: { year, week, key: '2026-W51', monday: '2026-12-14' } for a 'YYYY-MM-DD…' local date. */
export function isoWeek(dateStr) {
  const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = (dt.getUTCDay() + 6) % 7; // Mon=0
  const monday = new Date(dt); monday.setUTCDate(dt.getUTCDate() - dow);
  const thursday = new Date(monday); thursday.setUTCDate(monday.getUTCDate() + 3);
  const wy = thursday.getUTCFullYear();
  const jan4 = new Date(Date.UTC(wy, 0, 4));
  const jan4Mon = new Date(jan4); jan4Mon.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7));
  const week = 1 + Math.round((monday - jan4Mon) / (7 * 864e5));
  const key = `${wy}-W${String(week).padStart(2, '0')}`;
  return { year: wy, week, key, monday: monday.toISOString().slice(0, 10) };
}

/**
 * Build a ride summary from an intervals.icu activity and its streams.
 * streams: { watts, heartrate, cadence } arrays at 1 Hz (may be missing).
 */
export function analyzeRide(act, streams, rider) {
  const ftp = rider.ftp || act.icu_ftp || 250;
  const p = clean(streams.watts);
  const hr = clean(streams.heartrate, true);
  const cad = clean(streams.cadence, true);
  const hasP = p.length > 0 && p.some((v) => v > 0);
  const hasHr = hr.some((v) => v > 0);
  const dur = act.moving_time || act.elapsed_time || p.length;
  const avgP = hasP ? Math.round(mean(p)) : Math.round(act.icu_average_watts || act.average_watts || 0);
  const np = hasP ? normalizedPower(p) : Math.round(act.icu_weighted_avg_watts || avgP);
  const IF = np && ftp ? np / ftp : 0;
  const tss = np ? Math.round(((dur * np * IF) / (ftp * 3600)) * 100) : Math.round(act.icu_training_load || 0);
  const hrNz = hr.filter((v) => v > 0);
  const avgHr = hasHr ? Math.round(mean(hrNz)) : Math.round(act.average_heartrate || 0);
  const cadNz = cad.filter((v) => v > 0);
  const name = act.name || 'Ride';
  return {
    id: String(act.id),
    start: act.start_date_local || act.start_date,
    name,
    type: act.type,
    dur,
    elapsed: act.elapsed_time || dur,
    dist: act.distance || 0,
    elev: Math.round(act.total_elevation_gain || 0),
    avgP, np,
    maxP: hasP ? Math.max(...p) : Math.round(act.max_watts || 0),
    avgHr,
    maxHr: hasHr ? Math.max(...hr) : Math.round(act.max_heartrate || 0),
    cad: cadNz.length ? Math.round(mean(cadNz)) : Math.round(act.average_cadence || 0),
    ftp,
    if: Math.round(IF * 100) / 100,
    tss,
    vi: avgP ? Math.round((np / avgP) * 100) / 100 : null,
    ef: avgHr && np ? Math.round((np / avgHr) * 100) / 100 : null,
    decoupling: hasP && hasHr ? decoupling(p, hr) : null,
    kj: hasP ? Math.round(p.reduce((a, b) => a + b, 0) / 1000) : Math.round((avgP * dur) / 1000),
    cat: categorize(name, IF),
    zones: hasP ? zoneSeconds(p, ftp) : null,
    curve: hasP ? powerCurve(p) : {},
    series: { p: hasP ? downsample(p) : [], hr: hasHr ? downsample(hr) : [] },
    week: isoWeek(act.start_date_local || act.start_date).key,
    hasStreams: hasP,
  };
}

/** Fitness (CTL), fatigue (ATL), form (TSB) from daily TSS when wellness data is missing. */
export function loadModel(rides, fromDate, toDate) {
  const daily = {};
  for (const r of rides) { const d = r.start.slice(0, 10); daily[d] = (daily[d] || 0) + (r.tss || 0); }
  const out = []; let ctl = 0, atl = 0;
  const d = new Date(fromDate + 'T00:00:00Z'), end = new Date(toDate + 'T00:00:00Z');
  while (d <= end) {
    const k = d.toISOString().slice(0, 10), t = daily[k] || 0;
    ctl += (t - ctl) / 42; atl += (t - atl) / 7;
    out.push({ date: k, ctl: Math.round(ctl * 10) / 10, atl: Math.round(atl * 10) / 10 });
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export function linreg(xs, ys) {
  const n = xs.length; if (n < 2) return null;
  const mx = mean(xs), my = mean(ys);
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  if (!den) return null;
  const b = num / den; return { a: my - b * mx, b };
}

export function fmtDur(s) {
  s = Math.round(s || 0);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`;
}
