// Reads the KOM competition setup (riders + daily segments) straight from the
// planning sheet, so nothing has to be edited here when the sheet changes.
// Tab "Renners" (or "Sheet9"): rows "name | strava athlete URL", then a row
// "Daily segments" followed by rows "day | date | long segment | short segment".
// Falls back to the static CONFIG when the sheet can't be read.

import { CONFIG } from './config.js';

const DAYS = ['za', 'zo', 'ma', 'di', 'wo', 'do', 'vr'];

export async function loadConfig(env) {
  const id = env.SHEET_ID;
  if (!id) return CONFIG;
  const cacheKey = 'sheet-config';
  const cached = await env.KOM.get(cacheKey);
  if (cached) { try { return JSON.parse(cached); } catch {} }

  let cfg = null;
  for (const tab of ['Renners', 'Sheet9']) {
    try {
      const r = await fetch(`https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&headers=0&sheet=${encodeURIComponent(tab)}`);
      if (!r.ok) continue;
      cfg = parse(parseCsv(await r.text()));
      if (cfg) break;
    } catch {}
  }
  if (!cfg) return CONFIG;
  await env.KOM.put(cacheKey, JSON.stringify(cfg), { expirationTtl: 3600 });
  return cfg;
}

// Rider list only (name + Strava athlete id), for the personal trainer. Works
// even before the daily KOM segments are filled in. Cached 1 hour.
export async function loadRiders(env) {
  const cfg = await loadConfig(env);
  if (cfg.fromSheet) return cfg.riders;
  const cached = await env.KOM.get('sheet-riders');
  if (cached) { try { return JSON.parse(cached); } catch {} }
  let riders = null;
  if (env.SHEET_ID) for (const tab of ['Renners', 'Sheet9']) {
    try {
      const r = await fetch(`https://docs.google.com/spreadsheets/d/${env.SHEET_ID}/gviz/tq?tqx=out:csv&headers=0&sheet=${encodeURIComponent(tab)}`);
      if (!r.ok) continue;
      const found = {};
      for (const row of parseCsv(await r.text())) {
        const a = String(row[0] ?? '').trim(), m = String(row[1] ?? '').match(/strava\.com\/athletes\/(\d+)/);
        if (m && a) found[m[1]] = a.replace(/[<>]/g, '');
      }
      if (Object.keys(found).length) { riders = found; break; }
    } catch {}
  }
  if (!riders) return CONFIG.riders;
  await env.KOM.put('sheet-riders', JSON.stringify(riders), { expirationTtl: 3600 });
  return riders;
}

function parse(rows) {
  const riders = {}, stages = [];
  let inSeg = false;
  for (const r of rows) {
    const a = String(r[0] ?? '').trim(), b = String(r[1] ?? '');
    const m = b.match(/strava\.com\/athletes\/(\d+)/);
    if (m && a) riders[m[1]] = a.replace(/[<>]/g, '');
    if (/daily segments/i.test(a)) { inSeg = true; continue; }
    if (!inSeg || !a) continue;
    const date = toDate(r[1]), segLong = segId(r[2]), segShort = segId(r[3]) || segLong;
    const slot = DAYS.indexOf(a.toLowerCase().slice(0, 2));
    if (date && segLong) stages.push({ slot: slot >= 0 ? slot : stages.length, date, segLong, segShort });
  }
  if (!Object.keys(riders).length || !stages.length) return null;
  const dates = stages.map(s => s.date).sort();
  return { tripStart: dates[0], tripEnd: dates[dates.length - 1], stages, riders, fromSheet: true };
}

function segId(v) {
  const s = String(v ?? '').trim();
  const m = s.match(/segments\/(\d+)/);
  return m ? +m[1] : (/^\d{3,}$/.test(s) ? +s : null);
}
function toDate(v) {
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
