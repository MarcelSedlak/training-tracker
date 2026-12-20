// Food data sources (Open Food Facts, USDA), label OCR parsing, barcode scanning and target maths.
// Nutrients are always stored per 100 g: { kcal, c, sugar, f, sat, p, fib, salt }.

export const NUTRIENTS = [
  ['kcal', 'Energy', 'kcal'], ['c', 'Carbs', 'g'], ['sugar', 'of which sugars', 'g'], ['f', 'Fat', 'g'],
  ['sat', 'of which saturates', 'g'], ['p', 'Protein', 'g'], ['fib', 'Fibre', 'g'], ['salt', 'Salt', 'g'],
];
const r1 = (v) => (v == null || Number.isNaN(+v) ? null : Math.round(+v * 10) / 10);

export function scale(n100, grams) {
  const k = grams / 100, out = {};
  for (const [key] of NUTRIENTS) out[key] = (n100?.[key] || 0) * k;
  return out;
}
export function sum(list) {
  const t = {}; for (const [k] of NUTRIENTS) t[k] = 0;
  for (const n of list) for (const [k] of NUTRIENTS) t[k] += n?.[k] || 0;
  return t;
}
export const kcalFromMacros = (n) => Math.round(4 * (n.c || 0) + 4 * (n.p || 0) + 9 * (n.f || 0));

// ---------- Open Food Facts ----------
const OFF = 'https://world.openfoodfacts.org';
const OFF_FIELDS = 'code,product_name,product_name_en,product_name_sl,generic_name,brands,nutriments,serving_quantity,serving_size,quantity';

export function fromOff(p) {
  const n = p.nutriments || {};
  const kcal = n['energy-kcal_100g'] ?? (n['energy-kj_100g'] != null ? n['energy-kj_100g'] / 4.184 : n.energy_100g != null ? n.energy_100g / 4.184 : null);
  const food = {
    id: 'off:' + p.code, source: 'off', barcode: p.code,
    name: (p.product_name_sl || p.product_name || p.product_name_en || p.generic_name || 'Unnamed product').trim(),
    brand: (p.brands || '').split(',')[0].trim(),
    serving: +p.serving_quantity || null,
    n: { kcal: r1(kcal), c: r1(n.carbohydrates_100g), sugar: r1(n.sugars_100g), f: r1(n.fat_100g), sat: r1(n['saturated-fat_100g']), p: r1(n.proteins_100g), fib: r1(n.fiber_100g), salt: r1(n.salt_100g ?? (n.sodium_100g != null ? n.sodium_100g * 2.5 : null)) },
  };
  if (food.n.kcal == null && (food.n.c != null || food.n.p != null)) food.n.kcal = kcalFromMacros(food.n);
  return food;
}
const hasMacros = (f) => f.n.kcal != null && (f.n.c != null || f.n.p != null || f.n.f != null);

export async function offBarcode(code) {
  const res = await fetch(`${OFF}/api/v2/product/${encodeURIComponent(code)}.json?fields=${OFF_FIELDS}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('Open Food Facts is not responding (' + res.status + ').');
  const j = await res.json();
  if (!j.product || j.status === 0) return null;
  const f = fromOff({ ...j.product, code: j.code || code });
  return hasMacros(f) ? f : { ...f, incomplete: true };
}

export async function offSearch(q) {
  const url = `${OFF}/cgi/search.pl?search_terms=${encodeURIComponent(q)}&search_simple=1&action=process&json=1&page_size=20&fields=${OFF_FIELDS}`;
  const res = await fetch(url);
  if (res.status === 429) throw new Error('Open Food Facts allows 10 searches a minute. Try again shortly.');
  if (!res.ok) throw new Error('Open Food Facts search failed (' + res.status + ').');
  const j = await res.json();
  return (j.products || []).map(fromOff).filter(hasMacros);
}

// ---------- USDA FoodData Central ----------
export async function usdaSearch(q, key) {
  const url = `https://api.nal.usda.gov/fdc/v1/foods/search?api_key=${encodeURIComponent(key || 'DEMO_KEY')}&query=${encodeURIComponent(q)}&dataType=${encodeURIComponent('Foundation,SR Legacy')}&pageSize=15`;
  const res = await fetch(url);
  if (res.status === 429 || res.status === 403) throw new Error('USDA limit reached. Add your own free USDA key in Settings.');
  if (!res.ok) throw new Error('USDA search failed (' + res.status + ').');
  const j = await res.json();
  return (j.foods || []).map((fd) => {
    const by = {};
    for (const x of fd.foodNutrients || []) by[x.nutrientId || +x.nutrientNumber] = x.value;
    const kcal = by[1008] ?? by[2047] ?? by[2048] ?? (by[1062] != null ? by[1062] / 4.184 : null);
    const n = { kcal: r1(kcal), c: r1(by[1005]), sugar: r1(by[2000] ?? by[1063]), f: r1(by[1004]), sat: r1(by[1258]), p: r1(by[1003]), fib: r1(by[1079]), salt: r1(by[1093] != null ? (by[1093] * 2.5) / 1000 : null) };
    if (n.kcal == null) n.kcal = kcalFromMacros(n);
    const name = fd.description.charAt(0) + fd.description.slice(1).toLowerCase();
    const units = (fd.foodMeasures || []).filter((m) => m.gramWeight > 0 && m.disseminationText && !/quantity not specified/i.test(m.disseminationText))
      .slice(0, 4).map((m) => ({ name: m.disseminationText.replace(/^1\s+/, '').toLowerCase().slice(0, 30), g: Math.round(m.gramWeight) }));
    return { id: 'usda:' + fd.fdcId, source: 'usda', name, brand: '', serving: null, units, n };
  }).filter(hasMacros);
}

// ---------- Label OCR ----------
const deaccent = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const KEYS = {
  sat: /saturat|nasicen|gesattigt|saturi|zasicen|satur/,
  sugar: /sugar|sladkor|zucker|zuccher|secer|sucre/,
  fib: /fib(re|er)|vlaknin|vlakna|ballaststoff|fibra/,
  p: /protein|beljakovin|eiweiss|bjelancevin|proteine/,
  salt: /\bsalt\b|\bsol\b|\bsalz\b|\bsale\b|\bsel\b/,
  c: /carbohydrat|ogljikov|kohlenhydrat|carboidrat|ugljikohidrat|glucide|ogljikovi/,
  f: /\bfat\b|\bfats\b|\bfett\b|grassi|mascob|mascobe|masti|lipid|matieres grasses|grasas/,
};
/** Parse OCR text of an EU-style nutrition table into per-100 g values (first column). */
export function parseLabel(text) {
  const lines = deaccent(text.toLowerCase()).replace(/,/g, '.').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const num = (s) => { const m = s.match(/<?\s*(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : null; };
  const out = {};
  const all = lines.join(' ');
  const kcal = all.match(/(\d+(?:\.\d+)?)\s*kcal/); const kj = all.match(/(\d+(?:\.\d+)?)\s*kj/);
  if (kcal) out.kcal = parseFloat(kcal[1]); else if (kj) out.kcal = Math.round(parseFloat(kj[1]) / 4.184);
  for (const line of lines) {
    for (const [k, re] of Object.entries(KEYS)) {
      if (out[k] != null || !re.test(line)) continue;
      if (k === 'f' && KEYS.sat.test(line)) continue;
      if (k === 'c' && KEYS.sugar.test(line)) continue;
      const after = line.slice(line.search(re));
      const v = num(after.replace(re, ' '));
      if (v != null && v < 1000) { out[k] = v; break; }
    }
  }
  return out;
}

let tessLoading = null;
function loadScript(src) {
  return new Promise((ok, fail) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => fail(new Error('Could not load ' + src.split('/').slice(-3).join('/'))); document.head.appendChild(s); });
}
export async function ocrImage(file, onProgress) {
  if (!window.Tesseract) { tessLoading ||= loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js'); await tessLoading; }
  const { data } = await window.Tesseract.recognize(file, 'eng', {
    logger: (m) => m.status === 'recognizing text' && onProgress?.(Math.round(m.progress * 100)),
  });
  return data.text || '';
}

// ---------- Barcode scanning ----------
let zxingLoading = null;
async function zxing() {
  if (!window.ZXing) { zxingLoading ||= loadScript('https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js'); await zxingLoading; }
  return window.ZXing;
}
const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'];

/** Live scan from the rear camera into `video`. Resolves with the code; call stop() to cancel. */
export function scanLive(video) {
  let stopped = false, stream = null, reader = null, timer = null;
  const stop = () => { stopped = true; clearTimeout(timer); reader?.reset?.(); stream?.getTracks().forEach((t) => t.stop()); };
  const result = (async () => {
    if ('BarcodeDetector' in window) {
      const supported = await window.BarcodeDetector.getSupportedFormats?.().catch(() => []) || [];
      const det = new window.BarcodeDetector({ formats: FORMATS.filter((f) => !supported.length || supported.includes(f)) });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = stream; await video.play();
      while (!stopped) {
        const codes = await det.detect(video).catch(() => []);
        if (codes.length) { const c = codes[0].rawValue; stop(); return c; }
        await new Promise((r) => (timer = setTimeout(r, 180)));
      }
      return null;
    }
    const Z = await zxing();
    reader = new Z.BrowserMultiFormatReader();
    const res = await reader.decodeOnceFromConstraints({ video: { facingMode: 'environment' } }, video);
    stop();
    return res?.getText?.() || res?.text || null;
  })();
  return { result, stop };
}

/** Decode a barcode from a photo (fallback when the live camera isn't available). */
export async function scanImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    if ('BarcodeDetector' in window) {
      const codes = await new window.BarcodeDetector({ formats: FORMATS }).detect(img).catch(() => []);
      if (codes.length) return codes[0].rawValue;
    }
    const Z = await zxing();
    const res = await new Z.BrowserMultiFormatReader().decodeFromImageElement(img).catch(() => null);
    return res?.getText?.() || null;
  } finally { URL.revokeObjectURL(url); }
}

// ---------- Targets ----------
/** Parse the day's row from a weekly "<week>-nutrition.md" plan table. */
export function parsePlanTargets(md, isoDate) {
  const d = new Date(isoDate + 'T12:00:00Z');
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
  const dayNum = d.getUTCDate();
  const rows = md.split('\n').map((l) => l.replace(/\\/g, '').trim()).filter((l) => l.startsWith('|'));
  const cells = (l) => l.split('|').slice(1, -1).map((c) => c.trim());
  const header = rows.find((l) => /kcal/i.test(l) && /carb/i.test(l));
  if (!header) return null;
  const h = cells(header).map((x) => x.toLowerCase());
  const col = (re) => h.findIndex((x) => re.test(x));
  const row = rows.find((l) => new RegExp(`^\\|\\s*${dow}\\w*\\s+${dayNum}\\b`, 'i').test(l));
  if (!row) return null;
  const c = cells(row);
  const n = (i) => { if (i < 0 || !c[i]) return null; const m = c[i].replace(/,(?=\d{3})/g, '').match(/(\d+(?:\.\d+)?)/); return m ? +m[1] : null; };
  return {
    source: 'plan', session: c[col(/session/)] || '', type: c[col(/type/)] || '',
    kcal: n(col(/kcal/)), c: n(col(/carb/)), p: n(col(/protein/)), f: n(col(/fat/)),
    bike: col(/bike/) >= 0 ? c[col(/bike/)] : '', fluid: col(/fluid/) >= 0 ? c[col(/fluid/)] : '',
  };
}

/** Fallback targets with the plan's method: Mifflin-St Jeor × 1.4 + ride kJ; carbs by load; protein 1.6 g/kg. */
export function autoTargets(rider, dayRides) {
  const w = +rider.weight || 71, hgt = +rider.height || 180, age = +rider.age || 27;
  const rmr = 10 * w + 6.25 * hgt - 5 * age + (rider.sex === 'female' ? -161 : 5);
  const kj = dayRides.reduce((a, r) => a + (r.kj || 0), 0);
  const tss = dayRides.reduce((a, r) => a + (r.tss || 0), 0);
  const mins = dayRides.reduce((a, r) => a + r.dur, 0) / 60;
  const cpk = tss === 0 ? 4.5 : tss < 50 ? 5.5 : tss < 80 ? 6.5 : 7;
  const kcal = Math.round((rmr * 1.4 + kj) / 50) * 50;
  const c = Math.round((cpk * w) / 5) * 5, p = Math.round(1.6 * w);
  const f = Math.max(Math.round((0.2 * kcal) / 9), Math.round((kcal - 4 * c - 4 * p) / 9));
  const type = tss === 0 ? 'Rest' : tss < 50 ? 'Moderate' : 'High';
  const bike = mins > 75 ? `${mins > 120 ? 60 : 50} g/h` : mins > 45 ? '30 g/h optional' : '';
  return { source: 'auto', type, session: dayRides.map((r) => r.name.replace(/^Zwift - /, '')).join(' + '), kcal, c, p, f, bike };
}

/** Grams of on-bike carbs implied by a target string like "50 g/h (~85 g)" or "~25 g warm-up + ~30 g race". */
export function bikeCarbTarget(text, rideMinutes) {
  if (!text) return null;
  const t = text.replace(/\\/g, '');
  const total = t.match(/\(\s*~?(\d+)\s*g\s*\)/);
  if (total) return +total[1];
  const perH = t.match(/(\d+)(?:\s*[–-]\s*(\d+))?\s*g\/h/);
  if (perH && rideMinutes) return Math.round((+(perH[2] || perH[1]) * rideMinutes) / 60);
  const gs = [...t.matchAll(/~?(\d+)(?:\s*[–-]\s*(\d+))?\s*g\b/g)].map((m) => +(m[2] || m[1]));
  return gs.length ? gs.reduce((a, b) => a + b, 0) : null;
}

/** Per-meal guidance from the plan's "Meal timing" list, e.g. { lunch: "~100 g carbs, 25–35 g protein" }. */
export function parseMealHints(md, isoDate) {
  const text = md.replace(/\\/g, '');
  const sec = text.split(/(?:^|\n)#+\s*/).find((s) => /^meal timing/i.test(s.trim()));
  if (!sec) return {};
  const map = [[/breakfast/i, 'breakfast'], [/lunch/i, 'lunch'], [/dinner|after the ride|within 1[–-]2 h after/i, 'dinner'], [/snack|before bed/i, 'snacks']];
  const out = {};
  for (const line of sec.split('\n')) {
    const m = line.match(/^\s*-\s*\*\*(.+?)\*\*\s*(.+)$/);
    if (!m) continue;
    const label = m[1].replace(/:$/, ''), body = m[2].replace(/\*\*/g, '').trim();
    const hit = map.find(([re]) => re.test(label));
    if (!hit) continue;
    const k = hit[1], txt = `${label.replace(/\s*\(optional\)/i, '')}: ${body}`;
    out[k] = out[k] ? `${out[k]} · ${txt}` : txt;
  }
  return out;
}
