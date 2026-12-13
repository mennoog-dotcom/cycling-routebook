// Keeps a trip's bundled data in step with its Google Sheet, so the site needs
// no live third-party server to show names and tracks:
//  - src/shared/trips/<trip>/routes.js: the track of every Strava route in the sheet
//    (new routes are fetched from the KOM worker and stored)
//  - src/shared/trips/<trip>/osm.js: passes, summits, viewpoints and villages along the
//    routes from OpenStreetMap (Overpass), plus the house address from the
//    sheet geocoded with Nominatim (ROUTEBOOK_GEO)
// Run by .github/workflows/osm.yml.
// Usage: node scripts/update-osm.mjs   (no dependencies, Node 18+)

import fs from 'node:fs';
import vm from 'node:vm';

const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const UA = { 'user-agent': 'cycling-routebook-osm-refresh (GitHub Action)' };
const PLACE_KM = 3;   // keep villages within this distance of a route

const km = (a, b, c, d) => {
  const r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(x));
};

async function get(url, opts = {}, ms = 30000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, headers: { ...UA, ...(opts.headers || {}) }, signal: ctl.signal }); }
  finally { clearTimeout(t); }
}

async function sheetTab(sheetId, tab) {
  try {
    const r = await get(`https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&headers=0&sheet=${encodeURIComponent(tab)}`);
    return r.ok ? await r.text() : '';
  } catch (e) { console.warn('sheet tab', tab, e.message); return ''; }
}
async function sheetRouteIds(sheetId) {
  const ids = new Set();
  for (const tab of ['Rittenschema', 'Schema'])
    for (const m of (await sheetTab(sheetId, tab)).matchAll(/strava\.com\/routes\/(\d+)/g)) ids.add(m[1]);
  return [...ids];
}
// "Huisadres | <address>" in the Renners/Sheet9 tab (or adres/verblijf in a Trip tab)
async function sheetAddress(sheetId) {
  for (const tab of ['Trip', 'Renners', 'Sheet9']) {
    const m = (await sheetTab(sheetId, tab)).match(/^"(?:huis|adres|verblijf|accommodatie|onderkomen)[^"]*","([^"]+)"/im);
    if (m && m[1].trim()) return m[1].trim();
  }
  return null;
}
async function geocode(address) {
  const tries = [address, address.replace(/\bChem\.\s/i, 'Chemin ').replace(/\bRte\.?\s/i, 'Route ').replace(/\bAv\.\s/i, 'Avenue '),
    address.replace(/^\s*\d+\s*(bis|ter)?\s*/i, ''), (address.match(/\b\d{4,5}\s+[^,]+/) || [''])[0]];
  for (const q of [...new Set(tries)].filter(Boolean)) {
    try {
      const r = await get('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=' + encodeURIComponent(q));
      const j = r.ok ? await r.json() : [];
      if (j[0]) return { lat: +(+j[0].lat).toFixed(5), lng: +(+j[0].lon).toFixed(5), exact: q === tries[0] || q === tries[1] || q === tries[2] };
    } catch (e) { console.warn('geocode', e.message); }
    await new Promise(r => setTimeout(r, 1100));   // Nominatim: at most one request a second
  }
  return null;
}
function writeTracks(dir, tracks) {
  const file = `${dir}/routes.js`;
  const body = `/* Route geometry keyed by Strava route id, so a route keeps its track when
 * it moves to another day in the sheet. Auto-filled by the GitHub Action
 * (scripts/update-osm.mjs) from the KOM worker's /route/<id>; the site still
 * asks the worker for any route that is not here yet. */
window.ROUTE_TRACKS = Object.assign(window.ROUTE_TRACKS || {}, {
${Object.keys(tracks).sort().map(id => `  '${id}': ${JSON.stringify(tracks[id])}`).join(',\n')}
});
`;
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === body) return;
  fs.writeFileSync(file, body);
  console.log(dir, ': wrote', Object.keys(tracks).length, 'tracks');
}

function node(el) {
  const t = el.tags || {};
  const kind = t.mountain_pass === 'yes' || t.natural === 'saddle' ? 'pass' : t.natural === 'peak' ? 'peak' : t.place ? 'place' : 'view';
  const o = { name: String(t.name || '').replace(/[<>]/g, ''), lat: +el.lat.toFixed(5), lng: +el.lon.toFixed(5), ele: parseFloat(t.ele) || null, kind };
  if (t.place) o.place = t.place;
  if (t.wikidata) o.wikidata = t.wikidata;
  if (t.wikipedia) o.wiki = 'https://' + t.wikipedia.split(':')[0] + '.wikipedia.org/wiki/' + encodeURIComponent(t.wikipedia.split(':').slice(1).join(':'));
  return o;
}

async function refresh(dir) {
  const ctx = { window: {} };
  for (const f of ['config.js', 'routes.js']) if (fs.existsSync(`${dir}/${f}`)) vm.runInNewContext(fs.readFileSync(`${dir}/${f}`, 'utf8'), ctx);
  const src = (ctx.window.ROUTEBOOK_SOURCES || [])[0];
  if (!src || !src.sheetId) return console.log(dir, ': no sheet, skipped');
  const tracks = { ...(ctx.window.ROUTE_TRACKS || {}) };
  let ids = await sheetRouteIds(src.sheetId);
  console.log(dir, ': routes in sheet', ids.length);
  if (!ids.length) ids = Object.keys(tracks);   // sheet unreachable: use the bundled routes
  for (const id of ids.filter(id => !tracks[id])) {
    try {
      const r = await get(`${src.backendUrl}/route/${id}`);
      const j = r.ok ? await r.json() : null;
      if (j && Array.isArray(j.pts) && j.pts.length > 10) tracks[id] = j.pts;
      else console.warn('no track for route', id, r.status);
    } catch (e) { console.warn('route', id, e.message); }
  }
  writeTracks(dir, tracks);
  const address = await sheetAddress(src.sheetId);
  let geo = {};
  if (address) {
    const old = { window: {} };
    try { vm.runInNewContext(fs.readFileSync(`${dir}/osm.js`, 'utf8'), old); } catch (e) {}
    const known = (old.window.ROUTEBOOK_GEO || {})[address.toLowerCase()];
    const g = await geocode(address) || (known && { lat: known[0], lng: known[1] });   // keep the last answer when Nominatim is busy
    console.log(dir, ': address', g ? `found (${g.exact ? 'street' : 'town'})` : 'not found');
    if (g) geo[address.toLowerCase()] = [g.lat, g.lng];
  }
  const pts = ids.flatMap(id => tracks[id] || []).filter((p, i) => i % 3 === 0);
  if (!pts.length) return console.log(dir, ': no tracks, skipped');
  let s = 90, w = 180, n = -90, e = -180;
  pts.forEach(([la, ln]) => { s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, ln); e = Math.max(e, ln); });
  const box = [s - .03, w - .03, n + .03, e + .03].map(v => v.toFixed(3)).join(',');
  const q = `[out:json][timeout:90];(node["mountain_pass"="yes"]["name"](${box});node["natural"="saddle"]["name"](${box});node["natural"="peak"]["name"](${box});node["tourism"="viewpoint"]["name"]["ele"](${box});node["place"~"^(village|town|hamlet|locality|isolated_dwelling)$"]["name"](${box}););out body;`;
  // The public Overpass servers are often busy (502/504, or a 200 with an
  // HTML/XML error page). Try every mirror a few times; if none answers, keep
  // the osm.js from the last good run instead of failing the whole workflow.
  let els = null;
  for (let round = 0; round < 3 && !els; round++) {
    if (round) await new Promise(r => setTimeout(r, 30000 * round));
    for (const ep of OVERPASS) {
      try {
        const r = await get(ep, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'content-type': 'application/x-www-form-urlencoded' } }, 120000);
        const txt = await r.text();
        if (r.ok && txt.trim().startsWith('{')) { els = JSON.parse(txt).elements || []; break; }
        console.warn(ep, r.status, r.ok ? 'not JSON: ' + txt.replace(/\s+/g, ' ').slice(0, 120) : '');
      } catch (err) { console.warn(ep, err.message); }
    }
  }
  if (!els) {
    console.log(`::warning::${dir}: Overpass unreachable, kept the existing osm.js`);
    return;
  }
  // villages only near a route; a coarse grid keeps the distance check fast
  const grid = new Map(), cell = (la, ln) => Math.floor(la * 20) + ':' + Math.floor(ln * 14);
  pts.forEach(p => { const k = cell(p[0], p[1]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(p); });
  const nearRoute = o => {
    const la = Math.floor(o.lat * 20), ln = Math.floor(o.lng * 14);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++)
      for (const p of grid.get((la + a) + ':' + (ln + b)) || []) if (km(o.lat, o.lng, p[0], p[1]) <= PLACE_KM) return true;
    return false;
  };
  const nodes = els.map(node).filter(o => o.name && (o.kind !== 'place' || nearRoute(o)))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name) || a.lat - b.lat);
  const body = `/* OpenStreetMap extract (passes, summits, viewpoints, villages) along the
 * routes in the sheet, © OpenStreetMap contributors, ODbL. Refreshed daily by
 * .github/workflows/osm.yml (scripts/update-osm.mjs); do not edit by hand. */
window.OSM_FALLBACK = (window.OSM_FALLBACK || []).concat([
${nodes.map(o => JSON.stringify(o)).join(',\n')}
]);
window.ROUTEBOOK_GEO = Object.assign(window.ROUTEBOOK_GEO || {}, ${JSON.stringify(geo)});
`;
  const file = `${dir}/osm.js`;
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === body) return console.log(dir, ': unchanged');
  fs.writeFileSync(file, body);
  console.log(dir, ': wrote', nodes.length, 'nodes (' + nodes.filter(o => o.kind === 'place').length + ' places)');
}

for (const d of fs.readdirSync('src/shared/trips')) {
  const dir = `src/shared/trips/${d}`;
  if (fs.existsSync(`${dir}/osm.js`)) await refresh(dir);   // only trips whose page loads osm.js
}
