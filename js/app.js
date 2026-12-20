import { icu, drive } from './api.js';
import { analyzeRide, loadModel, isoWeek, ZONES, CURVE_DURATIONS, fmtDur, mean } from './metrics.js';
import * as ch from './charts.js';
import { initNutrition, viewFood, bindFood, viewLibrary, bindLibrary, flushDrive } from './nutrition.js';

const { C, esc } = ch;
const $ = (sel) => document.querySelector(sel);
const RIDE_TYPES = /ride|cycl/i;

// ---------------- storage ----------------
const DEFAULTS = {
  athleteId: '0', apiKey: '', googleClientId: '', driveRoot: 'Cycling Training', driveWeeks: 'weeks',
  historyStart: '2026-09-01', ftp: 250, weight: 71, maxHr: '', restHr: '', saveFit: true, saveDrive: true,
  height: 180, age: 27, sex: 'male', usdaKey: '',
};
const load = (k, d) => { try { const v = localStorage.getItem('tt.' + k); return v ? JSON.parse(v) : d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem('tt.' + k, JSON.stringify(v)); } catch (e) { toast('Browser storage is full: ' + e.message); } };
let settings = { ...DEFAULTS, ...load('settings', {}) };
let rides = load('rides', {});       // id -> summary
let wellness = load('wellness', []); // [{date, ctl, atl}]
let lastSync = load('lastSync', null);
let report = load('report', null);   // last sync: { listed, rides, strava, other }

const allRides = () => Object.values(rides).sort((a, b) => a.start.localeCompare(b.start));
const today = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD local
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// ---------------- UI helpers ----------------
function toast(msg, ms = 4000) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}
const card = (title, body, { sub = '', tag = '' } = {}) =>
  `<section class="card"><div class="card-head"><h2>${esc(title)}</h2>${tag ? `<span class="tag">${esc(tag)}</span>` : ''}</div>${sub ? `<p class="sub">${sub}</p>` : ''}${body}</section>`;
const stat = (label, val, unit, note, cls = '') =>
  `<div class="stat"><span class="muted small">${esc(label)}</span><span class="num big ${cls}">${val}<small> ${esc(unit)}</small></span><span class="muted xs">${note}</span></div>`;
const kmh = (r) => (r.dist && r.dur ? ((r.dist / r.dur) * 3.6).toFixed(1) : '–');
const day = (iso) => new Date(iso.slice(0, 10) + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

// ---------------- sync ----------------
let syncing = false;
async function sync({ full = false, interactive = true } = {}) {
  if (syncing) return;
  if (!settings.apiKey) { location.hash = '#/settings'; toast('Add your intervals.icu API key first.'); return; }
  syncing = true; setSyncLabel('Syncing…');
  try {
    if (interactive && settings.saveDrive && settings.googleClientId && !drive.signedIn()) {
      try { await drive.signIn(settings); } catch (e) { toast(e.message, 6000); }
    }
    const newest = today();
    // Always list the whole history (one request): rides converted from Strava later show up too.
    const all = await icu.activities(settings, settings.historyStart, newest);
    const isStub = (a) => a.source === 'STRAVA' || /not available via the API/i.test(a._note || '');
    const stubs = all.filter(isStub);
    const list = all.filter((a) => !isStub(a) && RIDE_TYPES.test(a.type || ''));
    report = { listed: all.length, rides: list.length, strava: stubs.length, other: all.length - stubs.length - list.length, at: new Date().toISOString() };
    save('report', report);
    let added = 0, uploaded = 0;
    for (let i = 0; i < list.length; i++) {
      const a = list[i], id = String(a.id);
      setSyncLabel(`Syncing ${i + 1}/${list.length}`);
      if (!rides[id] || full) {
        let st = {};
        try { st = await icu.streams(settings, id); } catch (e) { console.warn('streams', id, e); }
        rides[id] = { ...analyzeRide(a, st, settings), drive: rides[id]?.drive || {} };
        added++; save('rides', rides);
      }
    }
    if (settings.saveDrive && drive.signedIn()) {
      const pending = allRides().filter((r) => !r.drive?.json || (settings.saveFit && !r.drive?.fit));
      for (let i = 0; i < pending.length; i++) {
        setSyncLabel(`Drive ${i + 1}/${pending.length}`);
        try { pending[i].drive ||= {}; uploaded += await saveToDrive(pending[i]); save('rides', rides); }
        catch (e) { console.warn('drive', e); toast(e.message, 6000); break; }
      }
    }
    try {
      const w = await icu.wellness(settings, settings.historyStart, newest);
      wellness = (w || []).filter((x) => x.ctl != null).map((x) => ({ date: x.id || x.date, ctl: +x.ctl.toFixed(1), atl: +(x.atl ?? 0).toFixed(1) }));
      save('wellness', wellness);
    } catch (e) { console.warn('wellness', e); }
    if (drive.signedIn()) { try { uploaded += await flushDrive(); } catch (e) { console.warn('food logs', e); } }
    lastSync = new Date().toISOString(); save('lastSync', lastSync);
    toast(`Synced: ${added} new ride${added === 1 ? '' : 's'}${uploaded ? `, ${uploaded} file${uploaded === 1 ? '' : 's'} saved to Drive` : ''}.${report.strava ? ` ${report.strava} came via Strava and are hidden: see Settings.` : ''}`, report.strava ? 8000 : 4000);
  } catch (e) {
    console.error(e);
    toast(e.message.includes('Failed to fetch') ? 'Could not reach intervals.icu. Check your connection.' : e.message, 7000);
  } finally {
    syncing = false; setSyncLabel(); route();
  }
}

/** Drive folder id for the week holding `dateIso` (Cycling Training / weeks / <ISO week>_<Monday>). */
async function weekFolder(dateIso, create = true) {
  const root = await drive.find(settings.driveRoot, null, true);
  if (!root) throw new Error(`Drive folder "${settings.driveRoot}" not found.`);
  const wk = isoWeek(dateIso);
  if (!create) {
    const weeks = await drive.find(settings.driveWeeks, root.id, true);
    return weeks && (await drive.find(`${wk.key}_${wk.monday}`, weeks.id, true))?.id;
  }
  const weeksId = await drive.folder(settings.driveWeeks, root.id);
  return drive.folder(`${wk.key}_${wk.monday}`, weeksId);
}

const slug = (s) => s.replace(/^Zwift - /, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'ride';
async function saveToDrive(r) {
  const weekId = await weekFolder(r.start.slice(0, 10), true);
  const base = `ride-${r.start.slice(0, 10)}-${r.start.slice(11, 16).replace(':', '')}-${slug(r.name)}`;
  let n = 0;
  if (!r.drive.json) {
    const { drive: _d, ...data } = r;
    const res = await drive.upload(base + '.json', weekId, JSON.stringify({ source: 'training-tracker', savedAt: new Date().toISOString(), ...data }, null, 1), 'application/json');
    r.drive.json = true; if (res === 'uploaded') n++;
  }
  if (settings.saveFit && !r.drive.fit) {
    try {
      const bytes = await icu.originalFile(settings, r.id);
      const res = await drive.upload(base + '.fit', weekId, bytes, 'application/octet-stream');
      if (res === 'uploaded') n++;
    } catch (e) { console.warn('fit', e); }
    r.drive.fit = true;
  }
  return n;
}

function setSyncLabel(txt) {
  const el = $('#syncState');
  if (!el) return;
  el.textContent = txt || (lastSync ? 'Synced ' + new Date(lastSync).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : 'Not synced');
}

// ---------------- derived data ----------------
function weekly(rs) {
  const by = {};
  for (const r of rs) {
    const w = r.week;
    by[w] ||= { key: w, label: w.slice(-2), easy: 0, hard: 0, race: 0, h: 0, tss: 0, n: 0 };
    by[w][r.cat] += r.dur / 3600; by[w].h += r.dur / 3600; by[w].tss += r.tss; by[w].n++;
  }
  // fill gaps
  const keys = Object.keys(by).sort();
  if (!keys.length) return [];
  const out = []; let d = isoWeek(rs[0].start).monday;
  const endMon = isoWeek(today()).monday;
  while (d <= endMon) { const k = isoWeek(d).key; out.push(by[k] || { key: k, label: k.slice(-2), easy: 0, hard: 0, race: 0, h: 0, tss: 0, n: 0 }); d = addDays(d, 7); }
  return out;
}
function bestCurve(rs) {
  const c = {};
  for (const r of rs) for (const [d, v] of Object.entries(r.curve || {})) if (!c[d] || v > c[d]) c[d] = v;
  return c;
}
function fitnessSeries(rs) {
  if (wellness.length > 1) return wellness;
  if (!rs.length) return [];
  return loadModel(rs, settings.historyStart, today());
}
const weeklyPoints = (series) => series.filter((p, i) => new Date(p.date + 'T00:00:00Z').getUTCDay() === 0 || i === series.length - 1);

function coachNotes(rs, weeks, fit) {
  const notes = [];
  const races = rs.filter((r) => r.cat === 'race' && r.avgP);
  if (races.length >= 2) {
    const f = races[0], l = races[races.length - 1], d = l.avgP - f.avgP;
    notes.push(`<strong>Race power ${d >= 0 ? 'is climbing' : 'dipped'}.</strong> ${f.avgP} W in your first race (${ch.shortDate(f.start)}), ${l.avgP} W in the latest, at ${f.avgHr || '–'} vs ${l.avgHr || '–'} bpm.`);
  }
  const ef = rs.filter((r) => r.cat === 'easy' && r.ef && r.dur >= 2400);
  if (ef.length >= 6) {
    const k = Math.max(3, Math.floor(ef.length / 4));
    const a = mean(ef.slice(0, k).map((r) => r.ef)), b = mean(ef.slice(-k).map((r) => r.ef));
    notes.push(`<strong>Aerobic efficiency ${b >= a ? 'up' : 'down'}.</strong> Endurance rides give ${b.toFixed(2)} W per heartbeat now vs ${a.toFixed(2)} early on${b > a ? `: about ${Math.round((b - a) * 125)} W more at 125 bpm` : ''}.`);
  }
  if (weeks.length >= 2) {
    const cur = weeks[weeks.length - 1], prev = weeks.slice(-5, -1), avg = mean(prev.map((w) => w.h));
    notes.push(`<strong>This week: ${cur.h.toFixed(1)} h</strong> vs your ${avg.toFixed(1)} h average over the previous ${prev.length} weeks.`);
  }
  const last = fit[fit.length - 1];
  if (last) {
    const tsb = Math.round(last.ctl - last.atl);
    notes.push(`<strong>Form ${tsb > 0 ? '+' : ''}${tsb}.</strong> ${tsb > 5 ? 'Fresh: a good day for something hard.' : tsb < -20 ? 'Heavy fatigue: keep the next days easy.' : 'Normal training load.'}`);
  }
  return notes;
}

// ---------------- views ----------------
function viewDashboard() {
  const rs = allRides();
  if (!rs.length) return onboarding();
  const weeks = weekly(rs), fit = fitnessSeries(rs), lastFit = fit[fit.length - 1];
  const races = rs.filter((r) => r.cat === 'race' && r.avgP);
  const lastRace = races[races.length - 1], firstRace = races[0];
  const totalH = rs.reduce((a, r) => a + r.dur, 0) / 3600, totalKm = rs.reduce((a, r) => a + r.dist, 0) / 1000;
  const wk = isoWeek(today());
  const thisWeek = rs.filter((r) => r.week === wk.key);
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d, i) => {
    const date = addDays(wk.monday, i), list = thisWeek.filter((r) => r.start.startsWith(date));
    const sec = list.reduce((a, r) => a + r.dur, 0);
    const main = list.slice().sort((a, b) => b.tss - a.tss)[0];
    const status = list.length ? 'done' : date > today() ? 'future' : 'rest';
    return `<a class="row ${status}" ${main ? `href="#/ride/${main.id}"` : ''}><span class="d">${d}</span><span class="dot ${status}" aria-hidden="true"></span><span class="t">${main ? esc(main.name.replace(/^Zwift - /, '')) : status === 'future' ? 'Planned or rest' : 'Rest'}</span><span class="m">${list.length ? `${Math.round(sec / 60)} min · ${main.np || main.avgP} W` : ''}</span></a>`;
  }).join('');
  const notes = coachNotes(rs, weeks, fit);
  const sumCat = (k) => rs.filter((r) => r.cat === k).reduce((a, r) => a + r.dur, 0) / 3600;
  const te = sumCat('easy'), th = sumCat('hard'), tr = sumCat('race'), tt = te + th + tr || 1;
  const pct = (v) => Math.round((v / tt) * 100);
  const efPts = rs.filter((r) => r.cat === 'easy' && r.ef && r.dur >= 2400).map((r) => ({ date: r.start.slice(0, 10), value: r.ef }));
  const hard = rs.filter((r) => r.cat === 'hard').slice(-8).reverse();
  const best90 = bestCurve(rs.filter((r) => r.start.slice(0, 10) >= addDays(today(), -90)));
  const curRows = [[5, '5 s'], [60, '1 min'], [300, '5 min'], [1200, '20 min']].map(([d, l]) =>
    `<div><div class="muted xs">${l}</div><div class="num">${best90[d] ? best90[d] + ' W' : '–'}</div><div class="muted xs">${best90[d] && settings.weight ? (best90[d] / settings.weight).toFixed(1) + ' W/kg' : ''}</div></div>`).join('');

  return `
  <header class="top"><div><p class="muted small">${day(today())} · Week ${wk.week}</p><h1>Training</h1></div><button class="pill" id="syncBtn"><i></i><span id="syncState"></span></button></header>
  <div class="grid2">
    ${stat('FTP', settings.ftp, 'W', `${(settings.ftp / settings.weight).toFixed(2)} W/kg`, 'lime')}
    ${lastRace ? stat('Race power', lastRace.avgP, 'W', firstRace !== lastRace ? `${lastRace.avgP - firstRace.avgP >= 0 ? '+' : ''}${lastRace.avgP - firstRace.avgP} W since ${ch.shortDate(firstRace.start)}` : ch.shortDate(lastRace.start), 'lime') : stat('Rides', rs.length, '', 'since ' + ch.shortDate(rs[0].start))}
    ${stat('Fitness', lastFit ? Math.round(lastFit.ctl) : '–', 'CTL', fit.length > 28 ? (() => { const d = Math.round(lastFit.ctl - fit[fit.length - 29].ctl); return `${d >= 0 ? '+' : ''}${d} in 4 weeks`; })() : '')}
    ${stat('Since ' + ch.shortDate(rs[0].start), totalH.toFixed(1), 'h', `${Math.round(totalKm).toLocaleString('en')} km · ${rs.length} rides`)}
  </div>
  ${stravaCard()}
  ${notes.length ? card('Coach notes', `<ul class="notes">${notes.map((n) => `<li>${n}</li>`).join('')}</ul>`, { sub: 'Worked out from your rides' }) : ''}
  ${card('This week', `<div class="rows">${days}</div>`, { sub: `${thisWeek.length} ride${thisWeek.length === 1 ? '' : 's'} · ${(thisWeek.reduce((a, r) => a + r.dur, 0) / 3600).toFixed(1)} h · ${thisWeek.reduce((a, r) => a + r.tss, 0)} TSS` })}
  ${card('Weekly volume', ch.stackedWeeks(weeks) + ch.legend([['Endurance', C.blue], ['Intervals', C.orange], ['Race', C.lime]]), { sub: `Hours per week · average ${mean(weeks.slice(-5, -1).map((w) => w.h)).toFixed(1)} h over the previous 4 weeks` })}
  ${card('Fitness and fatigue', ch.fitness(weeklyPoints(fit)) + ch.legend([['Fitness (CTL)', C.lime], ['Fatigue (ATL)', C.orange]]), { sub: lastFit ? `Form today ${Math.round(lastFit.ctl - lastFit.atl)}` : '', tag: wellness.length > 1 ? 'intervals.icu' : 'Estimated' })}
  ${races.length ? card('Race power', ch.dotLine(races.map((r) => ({ date: r.start.slice(0, 10), value: r.avgP, title: r.name })), { ref: settings.ftp, refLabel: `FTP ${settings.ftp} W` }), { sub: 'Average power in each race' }) : ''}
  ${card('Endurance efficiency', ch.scatterTrend(efPts), { sub: 'Normalized watts per heartbeat on endurance rides over 40 min. Higher = fitter.' })}
  ${card('Best power, last 90 days', `<div class="grid4">${curRows}</div>`)}
  ${card('Where your time goes', `<div class="split"><div style="width:${pct(te)}%;background:${C.blue}"></div><div style="width:${pct(th)}%;background:${C.orange}"></div><div style="width:${pct(tr)}%;background:${C.lime}"></div></div>
    <div class="grid3">${[['Endurance', te, C.blue], ['Intervals', th, C.orange], ['Races', tr, C.lime]].map(([n, h, c]) => `<div><div class="num mid" style="color:${c}">${pct(h)}%</div><div class="muted small">${n} · ${h.toFixed(0)} h</div></div>`).join('')}</div>`, { sub: 'All riding since ' + ch.shortDate(rs[0].start) })}
  ${hard.length ? card('Interval sessions', `<div class="rows">${hard.map((r) => `<a class="row" href="#/ride/${r.id}"><span class="t">${esc(r.name.replace(/^Zwift - /, ''))}<br><span class="muted xs">${ch.shortDate(r.start)} · ${fmtDur(r.dur)}</span></span><span class="num">${r.np} W<br><span class="muted xs">IF ${r.if}</span></span></a>`).join('')}</div>`, { sub: 'Normalized power for the whole session' }) : ''}
  <p class="muted xs">Load, fitness and zones use your FTP of ${settings.ftp} W. ${wellness.length > 1 ? 'Fitness comes from intervals.icu.' : 'Fitness is estimated from ride TSS.'}</p>`;
}

function viewRides() {
  const rs = allRides().reverse();
  if (!rs.length) return onboarding();
  let lastWeek = '';
  const items = rs.map((r) => {
    const head = r.week !== lastWeek ? `<h3 class="wk">${r.week.replace('-W', ' · Week ')}</h3>` : '';
    lastWeek = r.week;
    return `${head}<a class="ride" href="#/ride/${r.id}"><span class="badge ${r.cat}">${r.cat === 'race' ? 'Race' : r.cat === 'hard' ? 'Intervals' : 'Endurance'}</span><span class="t">${esc(r.name.replace(/^Zwift - /, ''))}<br><span class="muted xs">${day(r.start)} · ${fmtDur(r.dur)} · ${(r.dist / 1000).toFixed(1)} km</span></span><span class="num">${r.np || r.avgP} W<br><span class="muted xs">${r.tss} TSS</span></span></a>`;
  }).join('');
  return `<header class="top"><div><p class="muted small">${rs.length} rides</p><h1>Rides</h1></div><button class="pill" id="syncBtn"><i></i><span id="syncState"></span></button></header><section class="card list">${items}</section>`;
}

function viewRide(id) {
  const r = rides[id];
  if (!r) return `<p class="muted">Ride not found. <a href="#/rides">Back to rides</a></p>`;
  const rs = allRides();
  const sameDay = rs.filter((x) => x.start.slice(0, 10) === r.start.slice(0, 10));
  const races = rs.filter((x) => x.cat === 'race' && x.avgP).slice(-7);
  const prevBest = races.filter((x) => x.id !== r.id && x.start < r.start).reduce((m, x) => Math.max(m, x.avgP), 0);
  const best90 = bestCurve(rs.filter((x) => x.id !== r.id && x.start.slice(0, 10) >= addDays(r.start.slice(0, 10), -90) && x.start <= r.start));
  const insights = [];
  if (r.cat === 'race' && prevBest) insights.push(r.avgP > prevBest ? `Your best race yet: <strong>+${r.avgP - prevBest} W</strong> on your previous best (${prevBest} W).` : `${prevBest - r.avgP} W under your best race (${prevBest} W).`);
  if (r.if) insights.push(`Intensity factor ${r.if} (${Math.round(r.if * 100)}% of FTP as normalized power) for ${fmtDur(r.dur)}.`);
  if (r.vi) insights.push(`Variability ${r.vi}: ${r.vi > 1.1 ? 'surgy, typical of races and group rides' : 'steady, evenly paced'}.`);
  if (r.decoupling != null) insights.push(`Heart-rate drift ${r.decoupling}%: ${r.decoupling < 5 ? 'well under 5%, solid aerobic durability' : 'above 5%, the ride outlasted your current endurance or you under-fuelled'}.`);
  for (const d of [300, 1200]) if (r.curve[d] && best90[d] && r.curve[d] > best90[d]) insights.push(`New ${d / 60}-min best for 90 days: <strong>${r.curve[d]} W</strong> (was ${best90[d]} W).`);
  const zt = r.zones ? r.zones.reduce((a, b) => a + b, 0) || 1 : 1;
  const zones = r.zones ? `<div class="zones">${ZONES.map((z, i) => `<div class="zrow"><span class="muted small">${z.name}</span>${ch.bar((r.zones[i] / zt) * 100, z.color)}<span class="num small">${Math.round((r.zones[i] / zt) * 100)}%</span></div>`).join('')}</div>` : ch.empty('No power stream');
  const cv = [[1, '1 s'], [60, '1 min'], [300, '5 min'], [1200, '20 min']].map(([d, l]) => `<div><div class="muted xs">${l}</div><div class="num">${r.curve[d] ? r.curve[d] + ' W' : '–'}</div></div>`).join('');
  return `
  <header class="ride-head"><a href="#/rides" class="back">‹ Rides</a><p class="muted small">${day(r.start)} · ${r.start.slice(11, 16)}</p><h1 class="h-ride">${esc(r.name.replace(/^Zwift - /, ''))}</h1><div class="chips"><span class="badge ${r.cat}">${r.cat === 'race' ? 'Race' : r.cat === 'hard' ? 'Intervals' : 'Endurance'}</span>${/virtual/i.test(r.type) ? '<span class="chip">Indoor</span>' : '<span class="chip">Outdoor</span>'}<span class="chip">${r.tss} TSS</span></div></header>
  <div class="grid2">
    ${stat('Normalized power', r.np || '–', 'W', `avg ${r.avgP} W${r.np ? ` · ${(r.np / settings.weight).toFixed(2)} W/kg` : ''}`, 'lime')}
    ${stat('Duration', fmtDur(r.dur), '', `${(r.dist / 1000).toFixed(1)} km · ${kmh(r)} km/h`)}
    ${stat('Avg HR', r.avgHr || '–', 'bpm', r.maxHr ? 'max ' + r.maxHr : '', 'orange')}
    ${stat('Cadence', r.cad || '–', 'rpm', `${r.kj} kJ · max ${r.maxP} W`)}
  </div>
  ${card('Power and heart rate', ch.trace(r.series.p, r.series.hr, r.dur) + ch.legend([['Power', C.lime], ['Heart rate', C.orange]]))}
  ${insights.length ? card('How it went', `<ul class="notes">${insights.map((i) => `<li>${i}</li>`).join('')}</ul>`) : ''}
  ${r.cat === 'race' && races.length > 1 ? card('Compared with your races', `<div class="cmp">${races.map((x) => `<div><div class="between small"><span class="muted">${x.id === r.id ? 'This race' : ch.shortDate(x.start)}</span><span class="num">${x.avgP} W</span></div>${ch.bar(((x.avgP - 150) / (Math.max(...races.map((y) => y.avgP)) - 140)) * 100, x.id === r.id ? C.lime : C.grey)}</div>`).join('')}</div>`, { sub: 'Average race power' }) : ''}
  ${card('Time in power zones', zones, { sub: `Zones from FTP ${r.ftp} W` })}
  ${card('Power curve', ch.curve(r.curve, best90, CURVE_DURATIONS) + `<div class="grid4">${cv}</div>` + ch.legend([['This ride', C.lime], ['Best, previous 90 days', C.grey]]), { sub: 'Best power for each duration' })}
  ${sameDay.length > 1 ? card('Same day', `<div class="rows">${sameDay.map((x) => `<a class="row" href="#/ride/${x.id}"><span class="t">${esc(x.name.replace(/^Zwift - /, ''))}</span><span class="muted small">${fmtDur(x.dur)}</span><span class="num">${x.avgP} W</span></a>`).join('')}</div>`, { sub: `${fmtDur(sameDay.reduce((a, x) => a + x.dur, 0))} total` }) : ''}
  <p class="muted small saved">${r.drive?.json ? '✓ Saved to Drive' + (r.drive.fit ? ' with FIT file' : '') : 'Not in Drive yet'} · ${esc(settings.driveRoot)} / ${esc(settings.driveWeeks)} / ${isoWeek(r.start).key}_${isoWeek(r.start).monday}</p>`;
}

function viewSettings() {
  const f = (id, label, val, attrs = '') => `<label>${label}<input id="${id}" value="${esc(val ?? '')}" ${attrs}></label>`;
  return `
  <header class="top"><div><p class="muted small">Connections and rider</p><h1>Settings</h1></div></header>
  <form id="settingsForm" class="stack">
  ${card('intervals.icu', `${f('athleteId', 'Athlete ID', settings.athleteId, 'placeholder="0 = you" autocomplete="off"')}
    <label>API key<input id="apiKey" type="password" value="${esc(settings.apiKey)}" placeholder="intervals.icu › Settings › Developer" autocomplete="off"></label>
    <p class="muted xs">Saved only in this browser, never in the code on GitHub.</p>
    <div class="btns"><button type="button" class="btn" id="testIcu">Save and test</button><button type="button" class="btn ghost" id="removeKey">Remove key</button></div>`, { sub: 'Pulls your Zwift and Wahoo rides' })}
  ${card('Google Drive', `${f('googleClientId', 'OAuth client ID', settings.googleClientId, 'placeholder="…apps.googleusercontent.com" autocomplete="off"')}
    ${f('driveRoot', 'Folder', settings.driveRoot)}${f('driveWeeks', 'Weeks subfolder', settings.driveWeeks)}
    <label class="check"><input type="checkbox" id="saveDrive" ${settings.saveDrive ? 'checked' : ''}> Save each ride to its week folder</label>
    <label class="check"><input type="checkbox" id="saveFit" ${settings.saveFit ? 'checked' : ''}> Also save the original FIT file</label>
    <button type="button" class="btn ghost" id="driveSignIn">${drive.signedIn() ? 'Signed in to Google ✓' : 'Sign in with Google'}</button>`, { sub: 'So Claude can read your analysis' })}
  ${card('Rider', `<div class="grid2">${f('ftp', 'FTP (W)', settings.ftp, 'inputmode="numeric"')}${f('weight', 'Weight (kg)', settings.weight, 'inputmode="decimal"')}${f('maxHr', 'Max HR (bpm)', settings.maxHr, 'inputmode="numeric" placeholder="e.g. 190"')}${f('restHr', 'Resting HR', settings.restHr, 'inputmode="numeric" placeholder="e.g. 50"')}${f('height', 'Height (cm)', settings.height, 'inputmode="numeric"')}${f('age', 'Age', settings.age, 'inputmode="numeric"')}</div>
    <label>Sex (for energy estimate)<select id="sex"><option value="male" ${settings.sex === 'male' ? 'selected' : ''}>Male</option><option value="female" ${settings.sex === 'female' ? 'selected' : ''}>Female</option></select></label>`, { sub: 'Used for zones, W/kg, load and food targets' })}
  ${card('Food databases', `<label>USDA API key<input id="usdaKey" type="password" value="${esc(settings.usdaKey || '')}" placeholder="optional · DEMO_KEY is used without one" autocomplete="off"></label>
    <p class="muted xs">Searches use Open Food Facts (packaged products, barcodes) and USDA FoodData Central (basic foods). The shared USDA demo key allows about 30 searches an hour; a free personal key from api.data.gov allows far more. Saved only in this browser.</p>`)}
  ${card('Sync', `<div class="between small"><span class="muted">Last sync</span><span>${lastSync ? new Date(lastSync).toLocaleString('en-GB') : 'Never'}</span></div>
    ${f('historyStart', 'History from', settings.historyStart, 'type="date"')}
    <div class="between small"><span class="muted">Rides stored</span><span>${Object.keys(rides).length}</span></div>
    ${report ? `<div class="between small"><span class="muted">Last sync found</span><span>${report.rides} rides · ${report.strava} via Strava · ${report.other} other</span></div>` : ''}
    <div class="btns"><button type="button" class="btn" id="syncNow">Sync now</button><button type="button" class="btn ghost" id="fullSync">Re-analyse all</button></div>
    <button type="button" class="btn ghost danger" id="clearData">Clear stored rides</button>`)}
  </form>
  ${stravaCard()}`;
}

function stravaCard() {
  if (!report?.strava) return '';
  return card(`${report.strava} rides hidden by Strava`, `<p>intervals.icu has these rides, but they reached it through Strava, and Strava's rules block them from the API, so this app can't read them.</p>
    <ol class="notes"><li>In intervals.icu, open <strong>Settings</strong> and use <strong>Import All Strava Data</strong> (you download your archive from Strava: Settings › My Account › Download or Delete Your Account › Request Your Archive). intervals.icu then replaces the Strava copies with the original files, which the API can read.</li>
    <li>Keep Zwift and Wahoo connected directly in intervals.icu so new rides don't come through Strava. Zwift's connection doesn't bring in old rides.</li>
    <li>Then tap Sync now here. Converted rides appear automatically.</li></ol>`, { sub: `Last sync: ${report.rides} rides readable, ${report.strava} from Strava${report.other ? `, ${report.other} other activities` : ''}`, tag: 'Action needed' });
}

function onboarding() {
  return `<header class="top"><div><p class="muted small">Welcome</p><h1>Training</h1></div>${settings.apiKey ? '<button class="pill" id="syncBtn"><i></i><span id="syncState"></span></button>' : ''}</header>
  ${stravaCard()}
  ${card('Get started', `<ol class="notes"><li>Connect Zwift and your Wahoo to intervals.icu (directly, not via Strava).</li><li>Paste your intervals.icu API key in <a href="#/settings">Settings</a>.</li><li>Optional: add your Google OAuth client ID so each ride is saved to Drive.</li><li>Tap Sync now.</li></ol><a class="btn" href="#/settings">Open Settings</a>`)}`;
}

// ---------------- router ----------------
function readForm() {
  const v = (id) => document.getElementById(id)?.value?.trim();
  const num = (id, d) => { const x = parseFloat(v(id)); return Number.isFinite(x) && x > 0 ? x : d; };
  settings = {
    ...settings, athleteId: v('athleteId') || '0', apiKey: document.getElementById('apiKey').value.trim(),
    googleClientId: v('googleClientId'), driveRoot: v('driveRoot') || 'Cycling Training', driveWeeks: v('driveWeeks') || 'weeks',
    saveDrive: document.getElementById('saveDrive').checked, saveFit: document.getElementById('saveFit').checked,
    ftp: num('ftp', 250), weight: num('weight', 71), maxHr: v('maxHr'), restHr: v('restHr'), historyStart: v('historyStart') || DEFAULTS.historyStart,
    height: num('height', 180), age: num('age', 27), sex: v('sex') || 'male', usdaKey: v('usdaKey') || '',
  };
  save('settings', settings);
}

function route(keepScroll = false) {
  const h = location.hash || '#/';
  const [, page, arg] = h.split('/');
  const main = $('#main');
  const y = window.scrollY;
  main.innerHTML = page === 'ride' ? viewRide(arg) : page === 'rides' ? viewRides() : page === 'settings' ? viewSettings()
    : page === 'food' ? (arg === 'library' ? viewLibrary() : viewFood(arg)) : viewDashboard();
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('on', a.dataset.p === (page === 'ride' ? 'rides' : page || '')));
  setSyncLabel(syncing ? 'Syncing…' : undefined);
  $('#syncBtn')?.addEventListener('click', () => sync({ interactive: true }));
  if (page === 'settings') bindSettings();
  if (page === 'food') arg === 'library' ? bindLibrary() : bindFood(arg);
  window.scrollTo(0, keepScroll ? y : 0);
}

initNutrition({
  get settings() { return settings; },
  load, save, toast, drive, isoWeek, weekFolder, allRides,
  rerender: () => route(true),
});

function bindSettings() {
  const form = $('#settingsForm');
  form.addEventListener('change', readForm);
  $('#testIcu').onclick = async () => {
    readForm();
    try { const me = await icu.me(settings); toast(`Connected to intervals.icu as ${me.name || me.id}.`); }
    catch (e) { toast(e.message.includes('Failed to fetch') ? 'Could not reach intervals.icu.' : e.message, 6000); }
  };
  $('#removeKey').onclick = () => { settings.apiKey = ''; save('settings', settings); route(); toast('API key removed from this browser.'); };
  $('#driveSignIn').onclick = async () => { readForm(); try { await drive.signIn(settings); toast('Signed in to Google.'); route(); } catch (e) { toast(e.message, 6000); } };
  $('#syncNow').onclick = () => { readForm(); sync(); };
  $('#fullSync').onclick = () => { readForm(); if (confirm('Download and re-analyse every ride since ' + settings.historyStart + '?')) sync({ full: true }); };
  $('#clearData').onclick = () => { if (confirm('Remove all stored rides from this browser? Your Drive files stay.')) { rides = {}; wellness = []; lastSync = null; report = null; save('report', null); save('rides', rides); save('wellness', wellness); save('lastSync', null); route(); } };
}

window.addEventListener('hashchange', () => route());
route();
// Auto-sync when opened, at most every 15 minutes.
if (settings.apiKey && (!lastSync || Date.now() - Date.parse(lastSync) > 15 * 60e3)) sync({ interactive: false });
