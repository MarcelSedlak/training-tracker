// Food tab: daily log vs plan targets, food search, barcode + label scanning, custom foods and recipes.
import * as F from './foods.js';
import { esc } from './charts.js';

const MEALS = [['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['dinner', 'Dinner'], ['snacks', 'Snacks'], ['bike', 'On the bike']];
const MEAL_NAME = Object.fromEntries(MEALS);
const $ = (s, el = document) => el.querySelector(s);
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const r0 = (v) => Math.round(v || 0);
const fmt = (v) => r0(v).toLocaleString('en');
const g1 = (v) => (v == null ? '–' : (Math.round(v * 10) / 10).toString());

let ctx = null;
let foods, recipes, diary, targets, recent, planCache = {};
const persist = () => { ctx.save('foods', foods); ctx.save('recipes', recipes); ctx.save('diary', diary); ctx.save('recent', recent); };

export function initNutrition(c) {
  ctx = c;
  foods = ctx.load('foods', {});
  recipes = ctx.load('recipes', {});
  diary = ctx.load('diary', {});
  targets = ctx.load('targets', {});
  recent = ctx.load('recent', []);
}

// ---------------- maths ----------------
function recipeTotals(rc) {
  const n = F.sum(rc.items.map((i) => F.scale(i.n100, i.grams)));
  const weight = rc.items.reduce((a, i) => a + (+i.grams || 0), 0);
  return { n, weight };
}
function recipePer100(rc) {
  const { n, weight } = recipeTotals(rc);
  const w = +rc.cookedWeight || weight || 1;
  return F.scale(n, (100 / w) * 100);
}
const perServing = (rc) => F.scale(recipeTotals(rc).n, 100 / Math.max(1, +rc.servings || 1));
function dayEntries(date) { return diary[date] || []; }
function dayTotals(date) { return F.sum(dayEntries(date).map((e) => e.n)); }

function targetFor(date) {
  const t = targets[date];
  if (t?.source === 'plan') return t;
  const rides = ctx.allRides().filter((r) => r.start.startsWith(date));
  return { ...F.autoTargets(ctx.settings, rides), ...(t?.source === 'none' ? { note: 'No plan found for this week' } : {}) };
}
async function loadPlan(date, interactive = false) {
  if (targets[date]?.source === 'plan') return;
  if (!ctx.drive.signedIn()) { if (!interactive) return; await ctx.drive.signIn(ctx.settings); }
  const wk = ctx.isoWeek(date);
  if (!(wk.key in planCache)) {
    const folder = await ctx.weekFolder(date, false);
    const file = folder && (await ctx.drive.find(`${wk.key}-nutrition.md`, folder, false));
    planCache[wk.key] = file ? await ctx.drive.readText(file.id) : null;
  }
  const t = planCache[wk.key] && F.parsePlanTargets(planCache[wk.key], date);
  targets[date] = t || { source: 'none' };
  ctx.save('targets', targets);
}

// ---------------- Drive sync of logs ----------------
let dirty = new Set(), flushTimer = null;
function markDirty(date) {
  dirty.add(date); ctx.save('foodDirty', [...new Set([...ctx.load('foodDirty', []), date])]);
  clearTimeout(flushTimer); flushTimer = setTimeout(() => flushDrive().catch((e) => console.warn(e)), 2500);
}
export async function flushDrive() {
  if (!ctx.drive.signedIn() || !ctx.settings.saveDrive) return 0;
  const pending = new Set([...ctx.load('foodDirty', []), ...dirty]);
  let n = 0;
  for (const date of pending) {
    const folder = await ctx.weekFolder(date, true);
    const t = targetFor(date), tot = dayTotals(date);
    const body = { source: 'training-tracker', date, savedAt: new Date().toISOString(), targets: t, totals: roundAll(tot),
      meals: Object.fromEntries(MEALS.map(([k]) => [k, dayEntries(date).filter((e) => e.meal === k).map((e) => ({ name: e.name, brand: e.brand || undefined, grams: r0(e.grams), servings: e.unit === 'serving' ? e.amount : undefined, ...roundAll(e.n) }))])) };
    await ctx.drive.put(`food-log-${date}.json`, folder, JSON.stringify(body, null, 1), 'application/json'); n++;
  }
  ctx.save('foodDirty', []); dirty = new Set();
  if (ctx.load('libDirty', false)) {
    const root = await ctx.drive.find(ctx.settings.driveRoot, null, true);
    if (root) {
      const nf = await ctx.drive.folder('nutrition', root.id);
      await ctx.drive.put('food-library.json', nf, JSON.stringify({ savedAt: new Date().toISOString(), foods: Object.values(foods).filter((f) => f.source === 'custom'), recipes: Object.values(recipes) }, null, 1), 'application/json');
      ctx.save('libDirty', false);
    }
  }
  return n;
}
const roundAll = (n) => Object.fromEntries(Object.entries(n).map(([k, v]) => [k, Math.round(v * 10) / 10]));
const libChanged = () => ctx.save('libDirty', true);

// ---------------- main view ----------------
const today = () => new Date().toLocaleDateString('sv-SE');
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const nice = (iso) => (iso === today() ? 'Today' : iso === addDays(today(), -1) ? 'Yesterday' : new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }));

function macroBar(label, eaten, target, color, unit = 'g') {
  const pct = target ? (eaten / target) * 100 : 0, over = target && eaten > target * 1.08;
  return `<div class="mbar"><div class="between small"><span>${label}</span><span><span class="num">${fmt(eaten)}</span><span class="muted"> / ${target ? fmt(target) + ' ' + unit : '–'}</span></span></div>
    <div class="bar"><div style="width:${Math.min(100, pct).toFixed(1)}%;background:${over ? 'var(--orange)' : color}"></div></div>
    <span class="muted xs">${target ? (over ? `${fmt(eaten - target)} ${unit} over` : `${fmt(target - eaten)} ${unit} to go`) : ''}</span></div>`;
}

export function viewFood(dateArg) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateArg || '') ? dateArg : today();
  const t = targetFor(date), tot = dayTotals(date), entries = dayEntries(date);
  const left = (t.kcal || 0) - tot.kcal;
  const rideMin = ctx.allRides().filter((r) => r.start.startsWith(date)).reduce((a, r) => a + r.dur / 60, 0);
  const bikeTarget = F.bikeCarbTarget(t.bike, rideMin || null);
  const bikeEaten = F.sum(entries.filter((e) => e.meal === 'bike').map((e) => e.n)).c;
  const yday = addDays(date, -1);
  const kcalPct = t.kcal ? Math.min(100, (tot.kcal / t.kcal) * 100) : 0;
  const meals = MEALS.map(([k, name]) => {
    const list = entries.filter((e) => e.meal === k);
    const mt = F.sum(list.map((e) => e.n));
    const prev = dayEntries(yday).filter((e) => e.meal === k);
    if (k === 'bike' && !list.length && !bikeTarget && !rideMin) return '';
    return `<section class="card meal">
      <div class="card-head"><h2>${name}</h2><span class="muted small">${list.length ? `<span class="num">${fmt(mt.kcal)}</span> kcal · C ${fmt(mt.c)} · P ${fmt(mt.p)} · F ${fmt(mt.f)}` : ''}</span></div>
      ${list.map((e) => `<button class="entry" data-edit="${e.id}"><span class="t">${esc(e.name)}<br><span class="muted xs">${e.unit === 'serving' ? `${g1(e.amount)} serving${e.amount === 1 ? '' : 's'} · ` : ''}${fmt(e.grams)} g${e.brand ? ' · ' + esc(e.brand) : ''}</span></span><span class="r"><span class="num">${fmt(e.n.kcal)}</span><span class="muted xs">C ${fmt(e.n.c)} · P ${fmt(e.n.p)} · F ${fmt(e.n.f)}</span></span></button>`).join('')}
      <div class="meal-actions"><button class="btn ghost sm" data-add="${k}">+ Add food</button>${!list.length && prev.length ? `<button class="btn ghost sm" data-copy="${k}">Repeat yesterday (${prev.length})</button>` : ''}</div>
    </section>`;
  }).join('');
  const planNote = t.source === 'plan' ? `From your ${ctx.isoWeek(date).key} plan` : ctx.drive.signedIn() ? (t.note || 'Estimated from your rides') : 'Estimated from your rides';
  return `
  <header class="top"><div><p class="muted small">Nutrition</p><h1>Food</h1></div><a class="pill" href="#/food/library">Foods &amp; recipes</a></header>
  <div class="datebar"><a class="icon-btn" href="#/food/${addDays(date, -1)}" aria-label="Previous day">‹</a><span class="num">${nice(date)}</span>${date >= today() ? '<span class="icon-btn off" aria-hidden="true">›</span>' : `<a class="icon-btn" href="#/food/${addDays(date, 1)}" aria-label="Next day">›</a>`}</div>
  <section class="card">
    <div class="card-head"><h2>${esc(t.type || 'Day')}${t.session ? ` · <span class="muted">${esc(t.session)}</span>` : ''}</h2></div>
    <p class="sub">${planNote}${t.source !== 'plan' && ctx.settings.googleClientId ? ` · <button class="linkbtn" id="loadPlan">Load plan from Drive</button>` : ''}</p>
    <div class="kcal"><div><span class="num huge ${left < 0 ? 'orange' : ''}">${fmt(Math.abs(left))}</span><span class="muted"> kcal ${left < 0 ? 'over' : 'left'}</span></div><span class="muted small">${fmt(tot.kcal)} of ${fmt(t.kcal)}</span></div>
    <div class="bar thick"><div style="width:${kcalPct.toFixed(1)}%;background:${left < 0 ? 'var(--orange)' : 'var(--lime)'}"></div></div>
    <div class="macros">${macroBar('Carbs', tot.c, t.c, 'var(--blue)')}${macroBar('Protein', tot.p, t.p, '#46C2A8')}${macroBar('Fat', tot.f, t.f, '#E8D44D')}</div>
    <p class="muted xs">Sugars ${fmt(tot.sugar)} g · Fibre ${fmt(tot.fib)} g · Salt ${g1(tot.salt)} g${t.c ? ` · Carbs target ${g1(t.c / (ctx.settings.weight || 71))} g/kg` : ''}</p>
  </section>
  ${bikeTarget || t.bike ? `<section class="card"><div class="card-head"><h2>Fuel on the bike</h2><span class="num">${fmt(bikeEaten)}${bikeTarget ? ` / ${bikeTarget}` : ''} g</span></div><p class="sub">${esc(t.bike || '')}${t.fluid ? ' · ' + esc(t.fluid) : ''}</p>${bikeTarget ? `<div class="bar"><div style="width:${Math.min(100, (bikeEaten / bikeTarget) * 100)}%;background:var(--lime)"></div></div>` : ''}</section>` : ''}
  ${meals}
  <button class="fab" id="fabAdd" aria-label="Add food">+</button>`;
}

export function bindFood(dateArg) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateArg || '') ? dateArg : today();
  const main = document.getElementById('main');
  main.querySelectorAll('[data-add]').forEach((b) => (b.onclick = () => openPicker({ date, meal: b.dataset.add })));
  main.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => editEntry(date, b.dataset.edit)));
  main.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = () => {
    const prev = dayEntries(addDays(date, -1)).filter((e) => e.meal === b.dataset.copy);
    diary[date] = [...dayEntries(date), ...prev.map((e) => ({ ...e, id: uid() }))]; persist(); markDirty(date); ctx.rerender();
  }));
  $('#fabAdd').onclick = () => openPicker({ date, meal: defaultMeal() });
  const lp = $('#loadPlan');
  if (lp) lp.onclick = async () => { try { delete targets[date]; await loadPlan(date, true); ctx.rerender(); if (targets[date]?.source !== 'plan') ctx.toast(`No ${ctx.isoWeek(date).key}-nutrition.md in that week's Drive folder.`); } catch (e) { ctx.toast(e.message, 6000); } };
  if (targets[date]?.source !== 'plan') loadPlan(date).then(() => { if (targets[date]?.source === 'plan' && location.hash.startsWith('#/food')) ctx.rerender(); }).catch(() => {});
}
function defaultMeal() {
  const h = new Date().getHours() + new Date().getMinutes() / 60;
  return h < 10.5 ? 'breakfast' : h < 15 ? 'lunch' : h < 17.5 ? 'snacks' : 'dinner';
}

// ---------------- sheet system ----------------
const stack = [];
function sheetEl() {
  let el = document.getElementById('sheet');
  if (!el) { el = document.createElement('div'); el.id = 'sheet'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); document.body.appendChild(el); }
  return el;
}
function push(render) { stack.push(render); draw(); }
function pop() { const top = stack.pop(); top?.cleanup?.(); if (stack.length) draw(); else close(); }
function close() { while (stack.length) stack.pop()?.cleanup?.(); const el = sheetEl(); el.classList.remove('open'); el.innerHTML = ''; document.body.classList.remove('locked'); }
function draw() {
  const el = sheetEl(), render = stack[stack.length - 1];
  const { title, body, foot } = render.view();
  el.innerHTML = `<div class="sheet-in"><header class="sheet-head"><button class="icon-btn" data-back aria-label="${stack.length > 1 ? 'Back' : 'Close'}">${stack.length > 1 ? '‹' : '✕'}</button><h2>${title}</h2><span></span></header><div class="sheet-body">${body}</div>${foot ? `<footer class="sheet-foot">${foot}</footer>` : ''}</div>`;
  el.classList.add('open'); document.body.classList.add('locked');
  el.querySelector('[data-back]').onclick = pop;
  render.bind?.(el);
}
const redraw = () => stack.length && draw();
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && stack.length) pop(); });

// ---------------- picker ----------------
function openPicker(opts) {
  const st = { tab: 'recent', q: '', results: null, busy: false, err: '' };
  const pick = (item, kind) => amountSheet({ ...opts, item, kind });
  const localMatch = (q) => {
    const w = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (s) => w.every((x) => s.toLowerCase().includes(x));
    return { foods: Object.values(foods).filter((f) => hit(`${f.name} ${f.brand || ''}`)).slice(0, 12), recipes: opts.mode === 'ingredient' ? [] : Object.values(recipes).filter((r) => hit(r.name)).slice(0, 8) };
  };
  const row = (f, kind, i) => {
    const n = kind === 'recipe' ? perServing(f) : f.n;
    const sub = kind === 'recipe' ? `Recipe · per serving · ${f.servings} serving${f.servings == 1 ? '' : 's'}` : `${f.brand ? esc(f.brand) + ' · ' : ''}per 100 g${f.source === 'usda' ? ' · USDA' : f.source === 'off' ? ' · Open Food Facts' : ''}`;
    return `<button class="pick" data-kind="${kind}" data-i="${i}"><span class="t">${esc(f.name)}<br><span class="muted xs">${sub}</span></span><span class="r"><span class="num">${fmt(n.kcal)}</span><span class="muted xs">C ${fmt(n.c)} · P ${fmt(n.p)} · F ${fmt(n.f)}</span></span></button>`;
  };
  let shown = [];
  const list = (items) => { const start = shown.length; shown.push(...items); return items.map(([f, k], j) => row(f, k, start + j)).join(''); };
  const view = () => {
    shown = [];
    let body = `<form class="search" id="pq"><input id="q" type="search" enterkeyhint="search" placeholder="Search foods, e.g. oats, banana, skyr" value="${esc(st.q)}" autocomplete="off"><button class="btn" type="submit">Search</button></form>
      <div class="quick">${tile('scanBarcode', 'Scan barcode', '<path d="M4 6v12M7 6v12M10 6v12M14 6v12M16 6v12M20 6v12"/>')}${tile('scanLabel', 'Scan label', '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>')}${tile('newFood', 'New food', '<path d="M12 5v14M5 12h14"/>')}${opts.mode === 'ingredient' ? '' : tile('newRecipe', 'New recipe', '<path d="M6 4h9l3 3v13H6z"/><path d="M9 11h6M9 15h6"/>')}</div>`;
    if (st.q && st.results !== undefined) {
      const loc = localMatch(st.q);
      body += `${loc.recipes.length || loc.foods.length ? `<h3 class="sec">Yours</h3>${list([...loc.recipes.map((r) => [r, 'recipe']), ...loc.foods.map((f) => [f, 'food'])])}` : ''}`;
      if (st.busy) body += `<p class="muted small pad">Searching Open Food Facts and USDA…</p>`;
      if (st.err) body += `<p class="warn small">${esc(st.err)}</p>`;
      if (st.results) {
        const { usda = [], off = [] } = st.results;
        body += usda.length ? `<h3 class="sec">Basic foods · USDA</h3>${list(usda.map((f) => [f, 'food']))}` : '';
        body += off.length ? `<h3 class="sec">Products · Open Food Facts</h3>${list(off.map((f) => [f, 'food']))}` : '';
        if (!usda.length && !off.length && !loc.foods.length && !loc.recipes.length) body += `<p class="muted small pad">Nothing found. Try fewer or English words, scan the barcode, or create the food.</p>`;
      }
    } else {
      body += `<div class="seg" role="tablist">${[['recent', 'Recent'], ['foods', 'My foods'], ...(opts.mode === 'ingredient' ? [] : [['recipes', 'Recipes']])].map(([k, l]) => `<button role="tab" aria-selected="${st.tab === k}" data-tab="${k}">${l}</button>`).join('')}</div>`;
      const items = st.tab === 'recent' ? recent.map((r) => (r.kind === 'recipe' ? recipes[r.id] && [recipes[r.id], 'recipe'] : foods[r.id] && [foods[r.id], 'food'])).filter(Boolean).filter(([, k]) => opts.mode !== 'ingredient' || k === 'food')
        : st.tab === 'foods' ? Object.values(foods).sort((a, b) => a.name.localeCompare(b.name)).map((f) => [f, 'food'])
          : Object.values(recipes).sort((a, b) => a.name.localeCompare(b.name)).map((r) => [r, 'recipe']);
      body += items.length ? list(items) : `<p class="muted small pad">${st.tab === 'recipes' ? 'No recipes yet. Create one with "New recipe".' : st.tab === 'foods' ? 'Foods you add, scan or create are saved here.' : 'Foods you log show up here for one-tap logging.'}</p>`;
    }
    return { title: opts.mode === 'ingredient' ? 'Add ingredient' : `Add to ${MEAL_NAME[opts.meal]}`, body };
  };
  const bind = (el) => {
    const q = $('#q', el);
    if (!st.q && !matchMedia('(pointer:coarse)').matches) q.focus();
    $('#pq', el).onsubmit = async (e) => {
      e.preventDefault(); st.q = q.value.trim(); st.results = null; st.err = '';
      if (!st.q) return redraw();
      st.busy = true; redraw();
      const [u, o] = await Promise.allSettled([F.usdaSearch(st.q, ctx.settings.usdaKey), F.offSearch(st.q)]);
      st.busy = false;
      st.results = { usda: u.status === 'fulfilled' ? u.value : [], off: o.status === 'fulfilled' ? o.value : [] };
      const errs = [u, o].filter((x) => x.status === 'rejected').map((x) => x.reason.message.replace('Failed to fetch', 'no connection'));
      st.err = errs.join(' ');
      redraw();
    };
    q.oninput = () => { if (!q.value) { st.q = ''; st.results = undefined; redraw(); $('#q', sheetEl())?.focus(); } };
    el.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { st.tab = b.dataset.tab; redraw(); }));
    el.querySelectorAll('.pick').forEach((b) => (b.onclick = () => { const [f, k] = shown[+b.dataset.i]; pick(f, k); }));
    $('#scanBarcode', el).onclick = () => barcodeSheet((food) => pick(food, 'food'), opts);
    $('#scanLabel', el).onclick = () => foodEditor({ scanNow: true, onSave: (f) => pick(f, 'food') });
    $('#newFood', el).onclick = () => foodEditor({ initial: st.q ? { name: st.q } : {}, onSave: (f) => pick(f, 'food') });
    const nr = $('#newRecipe', el); if (nr) nr.onclick = () => recipeEditor({});
  };
  push({ view, bind });
}
const tile = (id, label, path) => `<button class="tile" id="${id}"><svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>${label}</button>`;

// ---------------- amount ----------------
function amountSheet({ date, meal, item, kind, entry, mode, onIngredient, ingredient }) {
  const isRecipe = kind === 'recipe';
  const n100 = isRecipe ? recipePer100(item) : item.n;
  const servingG = isRecipe ? (recipeTotals(item).weight && (+item.cookedWeight || recipeTotals(item).weight) / Math.max(1, +item.servings || 1)) : item.serving;
  const st = {
    unit: entry?.unit || ingredient?.unit || (isRecipe || servingG ? 'serving' : 'g'),
    amount: entry?.amount ?? ingredient?.amount ?? (isRecipe || servingG ? 1 : 100),
    meal: entry?.meal || meal,
  };
  const grams = () => (st.unit === 'serving' ? st.amount * (servingG || 0) : st.amount);
  const nutr = () => (isRecipe && st.unit === 'serving' ? F.scale(perServing(item), st.amount * 100) : F.scale(n100, grams()));
  const view = () => {
    const n = nutr();
    const chips = st.unit === 'serving' ? [0.5, 1, 1.5, 2, 3] : [25, 50, 100, 150, 200, 300];
    return {
      title: entry ? 'Edit entry' : mode === 'ingredient' ? 'Ingredient amount' : 'How much?',
      body: `<div class="food-title"><h3>${esc(item.name)}</h3><p class="muted small">${isRecipe ? `Recipe · ${item.servings} serving${item.servings == 1 ? '' : 's'}${servingG ? ` · ${fmt(servingG)} g each` : ''}` : `${item.brand ? esc(item.brand) + ' · ' : ''}${fmt(item.n.kcal)} kcal per 100 g${servingG ? ` · serving ${fmt(servingG)} g` : ''}`}</p></div>
        <div class="amount"><label class="grow">Amount<input id="amt" type="number" inputmode="decimal" step="any" min="0" value="${st.amount}"></label>
        ${servingG || isRecipe ? `<div class="seg small" role="tablist"><button role="tab" data-unit="serving" aria-selected="${st.unit === 'serving'}">${isRecipe ? 'servings' : 'servings'}</button><button role="tab" data-unit="g" aria-selected="${st.unit === 'g'}" ${!servingG && isRecipe && !recipeTotals(item).weight ? 'disabled' : ''}>grams</button></div>` : '<span class="unit muted">g</span>'}</div>
        <div class="chips">${chips.map((c) => `<button class="chip-btn" data-chip="${c}">${c}${st.unit === 'g' ? ' g' : ''}</button>`).join('')}</div>
        <div class="nutri" id="nutri">${nutriGrid(n, grams())}</div>
        ${mode === 'ingredient' ? '' : `<label>Meal<select id="meal">${MEALS.map(([k, l]) => `<option value="${k}" ${k === st.meal ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`}
        ${!isRecipe && item.source !== 'custom' ? `<p class="muted xs">${item.source === 'off' ? 'Data: Open Food Facts (ODbL), check against the pack.' : item.source === 'usda' ? 'Data: USDA FoodData Central.' : ''}</p>` : ''}`,
      foot: `${entry ? '<button class="btn ghost danger" id="del">Delete</button>' : ''}${!isRecipe && item.source !== 'custom' && !entry && mode !== 'ingredient' ? '<button class="btn ghost" id="editFood">Edit values</button>' : ''}<button class="btn grow" id="ok">${entry ? 'Save' : mode === 'ingredient' ? (ingredient ? 'Save' : 'Add to recipe') : `Add to ${MEAL_NAME[st.meal]}`}</button>`,
    };
  };
  const bind = (el) => {
    const amt = $('#amt', el);
    const upd = () => { st.amount = Math.max(0, parseFloat(amt.value) || 0); $('#nutri', el).innerHTML = nutriGrid(nutr(), grams()); };
    amt.oninput = upd;
    el.querySelectorAll('[data-chip]').forEach((b) => (b.onclick = () => { amt.value = b.dataset.chip; upd(); }));
    el.querySelectorAll('[data-unit]').forEach((b) => (b.onclick = () => {
      if (b.disabled || st.unit === b.dataset.unit) return;
      const g = grams(); st.unit = b.dataset.unit;
      st.amount = st.unit === 'g' ? r0(g) : servingG ? Math.round((g / servingG) * 100) / 100 : 1; redraw();
    }));
    const ms = $('#meal', el); if (ms) ms.onchange = () => { st.meal = ms.value; $('#ok', el).textContent = entry ? 'Save' : `Add to ${MEAL_NAME[st.meal]}`; };
    const ef = $('#editFood', el); if (ef) ef.onclick = () => foodEditor({ initial: item, onSave: (f) => { stack.pop(); amountSheet({ date, meal: st.meal, item: f, kind: 'food' }); } });
    const del = $('#del', el);
    if (del) del.onclick = () => { diary[date] = dayEntries(date).filter((e) => e.id !== entry.id); persist(); markDirty(date); close(); ctx.rerender(); };
    $('#ok', el).onclick = () => {
      if (!st.amount) return ctx.toast('Enter an amount.');
      if (mode === 'ingredient') { if (!foods[item.id] && item.source !== 'custom') { foods[item.id] = { ...item }; persist(); } onIngredient({ ref: item.id, name: item.name, brand: item.brand, n100: item.n, grams: r0(grams()), unit: st.unit, amount: st.amount }); return; }
      if (!isRecipe && !foods[item.id]) { foods[item.id] = { ...item }; }
      const e = { id: entry?.id || uid(), meal: st.meal, kind, ref: item.id, name: item.name, brand: item.brand || '', unit: st.unit, amount: st.amount, grams: grams(), n: nutr() };
      const list = dayEntries(date).filter((x) => x.id !== e.id);
      diary[date] = [...list, e];
      recent = [{ id: item.id, kind }, ...recent.filter((r) => r.id !== item.id)].slice(0, 30);
      persist(); markDirty(date); close(); ctx.rerender();
      ctx.toast(`${item.name.slice(0, 32)} · ${fmt(e.n.kcal)} kcal added to ${MEAL_NAME[e.meal]}.`);
    };
  };
  push({ view, bind });
}
function nutriGrid(n, grams) {
  return `<div class="ngrid"><div><span class="num big">${fmt(n.kcal)}</span><span class="muted xs">kcal</span></div><div><span class="num big" style="color:var(--blue)">${g1(n.c)}</span><span class="muted xs">carbs g</span></div><div><span class="num big" style="color:#46C2A8">${g1(n.p)}</span><span class="muted xs">protein g</span></div><div><span class="num big" style="color:#E8D44D">${g1(n.f)}</span><span class="muted xs">fat g</span></div></div><p class="muted xs">${fmt(grams)} g · sugars ${g1(n.sugar)} g · fibre ${g1(n.fib)} g · salt ${g1(n.salt)} g</p>`;
}
function editEntry(date, id) {
  const e = dayEntries(date).find((x) => x.id === id);
  if (!e) return;
  const item = e.kind === 'recipe' ? recipes[e.ref] : foods[e.ref];
  if (!item) { // source deleted: allow amount scaling from the stored snapshot
    const n100 = F.scale(e.n, (100 / Math.max(1, e.grams)) * 100);
    return amountSheet({ date, meal: e.meal, item: { id: e.ref, name: e.name, brand: e.brand, n: n100, source: 'custom' }, kind: 'food', entry: { ...e, unit: 'g', amount: r0(e.grams) } });
  }
  amountSheet({ date, meal: e.meal, item, kind: e.kind, entry: e });
}

// ---------------- barcode ----------------
function barcodeSheet(onFood) {
  let scan = null;
  const st = { msg: 'Point the camera at the barcode', manual: '' };
  const lookup = async (code) => {
    st.msg = `Looking up ${code}…`; redraw();
    const local = Object.values(foods).find((f) => f.barcode === code);
    if (local) { stack.pop()?.cleanup?.(); return onFood(local); }
    try {
      const f = await F.offBarcode(code);
      stack.pop()?.cleanup?.();
      if (f && !f.incomplete) { foods[f.id] = f; persist(); onFood(f); }
      else foodEditor({ initial: { ...(f || {}), barcode: code, source: 'custom', id: undefined }, scanNow: false, note: f ? 'Found the product, but without nutrition values. Scan the label or type them in.' : `Barcode ${code} isn't in Open Food Facts yet. Scan the nutrition table or type the values from the pack.`, onSave: onFood });
    } catch (e) { st.msg = e.message; redraw(); }
  };
  const view = () => ({
    title: 'Scan barcode',
    body: `<div class="camera"><video id="cam" playsinline muted></video><div class="reticle"></div></div>
      <p class="muted small center" id="scanMsg">${esc(st.msg)}</p>
      <label class="btn ghost file">Take a photo of the barcode instead<input id="bcPhoto" type="file" accept="image/*" capture="environment"></label>
      <form id="manual" class="search"><input id="code" inputmode="numeric" pattern="[0-9]*" placeholder="Or type the number under the barcode" value="${esc(st.manual)}"><button class="btn" type="submit">Find</button></form>`,
  });
  const bind = (el) => {
    scan?.stop();
    if (navigator.mediaDevices?.getUserMedia) {
      scan = F.scanLive($('#cam', el));
      scan.result.then((code) => code && lookup(code)).catch((e) => { const m = $('#scanMsg', sheetEl()); if (m) m.textContent = /Permission|NotAllowed/i.test(e.name + e.message) ? 'Camera access was blocked. Use a photo or type the number.' : 'Live scanning isn\'t available here. Use a photo or type the number.'; });
    }
    $('#bcPhoto', el).onchange = async (e) => {
      const file = e.target.files[0]; if (!file) return;
      $('#scanMsg', el).textContent = 'Reading barcode…';
      const code = await F.scanImage(file).catch(() => null);
      if (code) lookup(code); else $('#scanMsg', el).textContent = 'No barcode found in that photo. Try closer, sharper and flat.';
    };
    $('#manual', el).onsubmit = (e) => { e.preventDefault(); const c = $('#code', el).value.replace(/\D/g, ''); st.manual = c; if (c.length >= 8) { scan?.stop(); lookup(c); } else ctx.toast('Barcodes have 8 or 13 digits.'); };
  };
  push({ view, bind, cleanup: () => scan?.stop() });
}

// ---------------- food editor ----------------
function foodEditor({ initial = {}, onSave, scanNow = false, note = '' }) {
  const st = { f: { name: '', brand: '', barcode: '', serving: '', ...initial, n: { ...(initial.n || {}) } }, ocr: '', note };
  const isEdit = initial.source === 'custom' && initial.id;
  const view = () => ({
    title: isEdit ? 'Edit food' : 'New food',
    body: `${st.note ? `<p class="hint">${esc(st.note)}</p>` : ''}
      <label class="btn ghost file">${st.ocr || 'Scan nutrition table (photo)'}<input id="lblPhoto" type="file" accept="image/*" capture="environment"></label>
      <label>Name<input id="fname" value="${esc(st.f.name)}" placeholder="e.g. Skyr natural" required></label>
      <div class="grid2"><label>Brand<input id="fbrand" value="${esc(st.f.brand || '')}"></label><label>Serving (g)<input id="fserv" type="number" inputmode="decimal" step="any" value="${esc(st.f.serving || '')}" placeholder="optional"></label></div>
      <h3 class="sec">Per 100 g</h3>
      <div class="ngrid-in">${F.NUTRIENTS.map(([k, l, u]) => `<label class="${k === 'sugar' || k === 'sat' ? 'sub-n' : ''}">${l} (${u})<input data-n="${k}" type="number" inputmode="decimal" step="any" min="0" value="${st.f.n[k] ?? ''}"></label>`).join('')}</div>
      <p class="muted xs" id="kcalCheck"></p>
      <label>Barcode<input id="fcode" inputmode="numeric" value="${esc(st.f.barcode || '')}" placeholder="optional"></label>`,
    foot: `${isEdit ? '<button class="btn ghost danger" id="delFood">Delete</button>' : ''}<button class="btn grow" id="saveFood">Save food</button>`,
  });
  const read = (el) => {
    st.f.name = $('#fname', el).value.trim(); st.f.brand = $('#fbrand', el).value.trim();
    st.f.serving = parseFloat($('#fserv', el).value) || null; st.f.barcode = $('#fcode', el).value.replace(/\D/g, '');
    el.querySelectorAll('[data-n]').forEach((i) => { const v = parseFloat(i.value); st.f.n[i.dataset.n] = Number.isFinite(v) ? v : null; });
  };
  const check = (el) => {
    read(el); const k = st.f.n.kcal, m = F.kcalFromMacros(st.f.n);
    $('#kcalCheck', el).textContent = k && m && Math.abs(k - m) > Math.max(25, k * 0.15) ? `Check the numbers: the macros add up to about ${m} kcal, not ${k}.` : '';
  };
  const bind = (el) => {
    el.querySelectorAll('input').forEach((i) => (i.oninput = () => check(el)));
    check(el);
    const ph = $('#lblPhoto', el);
    ph.onchange = async (e) => {
      const file = e.target.files[0]; if (!file) return;
      read(el); st.ocr = 'Reading label… 0%'; redraw();
      try {
        const text = await F.ocrImage(file, (p) => { const b = sheetEl().querySelector('.file'); if (b?.firstChild) b.firstChild.textContent = `Reading label… ${p}%`; });
        const v = F.parseLabel(text), found = Object.keys(v);
        for (const k of found) st.f.n[k] = v[k];
        st.ocr = found.length ? `Read ${found.length} of 8 values · scan again` : 'Couldn\'t read the table · try again';
        st.note = found.length ? 'Check each value against the pack before saving: label scanning can misread numbers.' : 'Hold the phone straight above the table, in good light, with only the table in the picture.';
      } catch (err) { st.ocr = 'Scan nutrition table (photo)'; st.note = 'Label scanning failed: ' + err.message; }
      redraw();
    };
    if (scanNow) { scanNow = false; setTimeout(() => ph.click(), 50); }
    const del = $('#delFood', el);
    if (del) del.onclick = () => { if (confirm(`Delete ${st.f.name}? Logged entries stay.`)) { delete foods[initial.id]; persist(); libChanged(); close(); ctx.rerender(); } };
    $('#saveFood', el).onclick = () => {
      read(el);
      if (!st.f.name) return ctx.toast('Give the food a name.');
      if (st.f.n.kcal == null && st.f.n.c == null && st.f.n.p == null) return ctx.toast('Enter at least energy or the macros.');
      if (st.f.n.kcal == null) st.f.n.kcal = F.kcalFromMacros(st.f.n);
      const f = { ...st.f, id: isEdit ? initial.id : 'custom:' + uid(), source: 'custom' };
      foods[f.id] = f; persist(); libChanged();
      stack.pop();
      if (onSave) onSave(f); else if (stack.length) draw(); else close();
      ctx.rerender();
    };
  };
  push({ view, bind });
}

// ---------------- recipes ----------------
function recipeEditor(initial) {
  const st = { r: { id: initial.id || 'recipe:' + uid(), name: '', servings: 2, cookedWeight: '', items: [], ...structuredClone(initial) } };
  const isEdit = !!recipes[initial.id];
  const view = () => {
    const { n, weight } = recipeTotals(st.r), ps = F.scale(n, 100 / Math.max(1, +st.r.servings || 1));
    return {
      title: isEdit ? 'Edit recipe' : 'New recipe',
      body: `<label>Name<input id="rname" value="${esc(st.r.name)}" placeholder="e.g. Overnight oats"></label>
        <div class="grid2"><label>Servings<input id="rserv" type="number" inputmode="numeric" min="1" step="1" value="${st.r.servings}"></label><label>Cooked weight (g)<input id="rcw" type="number" inputmode="decimal" step="any" value="${st.r.cookedWeight || ''}" placeholder="${fmt(weight)} raw"></label></div>
        <p class="muted xs">Cooked weight is optional: weigh the finished pot to log by grams accurately (pasta and rice change weight when cooked).</p>
        <h3 class="sec">Ingredients</h3>
        ${st.r.items.map((i, k) => { const sn = F.scale(i.n100, i.grams); return `<button class="entry" data-ing="${k}"><span class="t">${esc(i.name)}<br><span class="muted xs">${fmt(i.grams)} g</span></span><span class="r"><span class="num">${fmt(sn.kcal)}</span><span class="muted xs">C ${fmt(sn.c)} · P ${fmt(sn.p)} · F ${fmt(sn.f)}</span></span></button>`; }).join('') || '<p class="muted small pad">No ingredients yet.</p>'}
        <button class="btn ghost" id="addIng">+ Add ingredient</button>
        <section class="card inset"><div class="card-head"><h2>Per serving</h2><span class="muted small">${fmt(weight)} g raw total</span></div>${nutriGrid(ps, (+st.r.cookedWeight || weight) / Math.max(1, +st.r.servings || 1))}</section>`,
      foot: `${isEdit ? '<button class="btn ghost danger" id="delRec">Delete</button>' : ''}<button class="btn grow" id="saveRec">Save recipe</button>`,
    };
  };
  const read = (el) => { st.r.name = $('#rname', el).value.trim(); st.r.servings = Math.max(1, parseInt($('#rserv', el).value) || 1); st.r.cookedWeight = parseFloat($('#rcw', el).value) || ''; };
  const bind = (el) => {
    ['#rserv', '#rcw'].forEach((s) => ($(s, el).onchange = () => { read(el); redraw(); }));
    $('#rname', el).oninput = () => read(el);
    $('#addIng', el).onclick = () => { read(el); openPicker({ mode: 'ingredient', onIngredient: addIng }); };
    el.querySelectorAll('[data-ing]').forEach((b) => (b.onclick = () => {
      read(el); const k = +b.dataset.ing, ing = st.r.items[k];
      const item = foods[ing.ref] || { id: ing.ref, name: ing.name, brand: ing.brand, n: ing.n100, source: 'custom' };
      amountSheet({ item, kind: 'food', mode: 'ingredient', ingredient: { unit: 'g', amount: ing.grams }, onIngredient: (x) => { st.r.items[k] = x; stack.pop(); redraw(); } });
      const top = stack[stack.length - 1], v = top.view, b0 = top.bind;
      top.view = () => { const o = v(); o.foot = `<button class="btn ghost danger" id="rmIng">Remove</button>` + o.foot; return o; };
      top.bind = (e2) => { b0(e2); $('#rmIng', e2).onclick = () => { st.r.items.splice(k, 1); stack.pop(); redraw(); }; };
      draw();
    }));
    const del = $('#delRec', el);
    if (del) del.onclick = () => { if (confirm(`Delete recipe ${st.r.name}? Logged entries stay.`)) { delete recipes[st.r.id]; persist(); libChanged(); close(); ctx.rerender(); } };
    $('#saveRec', el).onclick = () => {
      read(el);
      if (!st.r.name) return ctx.toast('Give the recipe a name.');
      if (!st.r.items.length) return ctx.toast('Add at least one ingredient.');
      recipes[st.r.id] = st.r; persist(); libChanged();
      stack.pop(); ctx.toast(`Recipe saved: ${st.r.name}.`);
      if (stack.length) draw(); else close();
      ctx.rerender();
    };
  };
  function addIng(x) {
    if (!foods[x.ref] && x.ref) { /* keep searched foods so they show in My foods */ }
    st.r.items.push(x);
    // pop amount + picker, back to the recipe
    while (stack.length && stack[stack.length - 1] !== self) stack.pop()?.cleanup?.();
    redraw();
  }
  const self = { view, bind };
  push(self);
}

// ---------------- library view ----------------
export function viewLibrary() {
  const rs = Object.values(recipes).sort((a, b) => a.name.localeCompare(b.name));
  const fs = Object.values(foods).sort((a, b) => a.name.localeCompare(b.name));
  return `<header class="ride-head"><a href="#/food" class="back">‹ Food</a><h1>Foods &amp; recipes</h1></header>
  <div class="btns"><button class="btn" id="libNewRecipe">New recipe</button><button class="btn ghost" id="libNewFood">New food</button><button class="btn ghost" id="libScan">Scan label</button></div>
  <section class="card"><div class="card-head"><h2>Recipes</h2><span class="muted small">${rs.length}</span></div>
    ${rs.map((r) => { const n = perServing(r); return `<button class="entry" data-rec="${esc(r.id)}"><span class="t">${esc(r.name)}<br><span class="muted xs">${r.items.length} ingredients · ${r.servings} serving${r.servings == 1 ? '' : 's'}</span></span><span class="r"><span class="num">${fmt(n.kcal)}</span><span class="muted xs">per serving · C ${fmt(n.c)} · P ${fmt(n.p)}</span></span></button>`; }).join('') || '<p class="muted small">Save meals you eat often, like overnight oats or a rice bowl, then log them in one tap.</p>'}
  </section>
  <section class="card"><div class="card-head"><h2>My foods</h2><span class="muted small">${fs.length}</span></div>
    ${fs.map((f) => `<button class="entry" data-food="${esc(f.id)}"><span class="t">${esc(f.name)}<br><span class="muted xs">${f.brand ? esc(f.brand) + ' · ' : ''}${f.source === 'custom' ? 'Yours' : f.source === 'off' ? 'Open Food Facts' : 'USDA'}${f.barcode ? ' · ' + f.barcode : ''}</span></span><span class="r"><span class="num">${fmt(f.n.kcal)}</span><span class="muted xs">per 100 g · C ${fmt(f.n.c)} · P ${fmt(f.n.p)}</span></span></button>`).join('') || '<p class="muted small">Foods you search, scan or create are kept here.</p>'}
  </section>
  <p class="muted xs">Saved in this browser${ctx.settings.googleClientId ? ' and backed up to Drive (Cycling Training / nutrition / food-library.json) when you sync' : ''}.</p>`;
}
export function bindLibrary() {
  const m = document.getElementById('main');
  $('#libNewRecipe').onclick = () => recipeEditor({});
  $('#libNewFood').onclick = () => foodEditor({});
  $('#libScan').onclick = () => foodEditor({ scanNow: true });
  m.querySelectorAll('[data-rec]').forEach((b) => (b.onclick = () => recipeEditor(recipes[b.dataset.rec])));
  m.querySelectorAll('[data-food]').forEach((b) => (b.onclick = () => {
    const f = foods[b.dataset.food];
    if (f.source === 'custom') foodEditor({ initial: f });
    else foodEditor({ initial: { ...f, source: 'custom', id: undefined }, note: `This copies ${f.source === 'off' ? 'the Open Food Facts' : 'the USDA'} values into your own food so you can correct them.`, onSave: () => { delete foods[f.id]; persist(); ctx.rerender(); } });
  }));
}
