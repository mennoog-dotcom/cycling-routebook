// Refreshes trips/<trip>/osm.js: the passes, summits, viewpoints and villages
// along the routes in the trip's Google Sheet, from OpenStreetMap (Overpass).
// The site names every climb from this file straight away and only uses the
// live Overpass API on top, so col names no longer depend on a busy public
// server answering in the visitor's browser. Run by .github/workflows/osm.yml.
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

async function sheetRouteIds(sheetId) {
  const ids = new Set();
  for (const tab of ['Rittenschema', 'Schema']) {
    try {
      const r = await get(`https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&headers=0&sheet=${encodeURIComponent(tab)}`);
      if (!r.ok) continue;
      for (const m of (await r.text()).matchAll(/strava\.com\/routes\/(\d+)/g)) ids.add(m[1]);
    } catch (e) { console.warn('sheet tab', tab, e.message); }
  }
  return [...ids];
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
  const pts = ids.flatMap(id => tracks[id] || []).filter((p, i) => i % 3 === 0);
  if (!pts.length) return console.log(dir, ': no tracks, skipped');
  let s = 90, w = 180, n = -90, e = -180;
  pts.forEach(([la, ln]) => { s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, ln); e = Math.max(e, ln); });
  const box = [s - .03, w - .03, n + .03, e + .03].map(v => v.toFixed(3)).join(',');
  const q = `[out:json][timeout:90];(node["mountain_pass"="yes"]["name"](${box});node["natural"="saddle"]["name"](${box});node["natural"="peak"]["name"](${box});node["tourism"="viewpoint"]["name"]["ele"](${box});node["place"~"^(village|town|hamlet|locality|isolated_dwelling)$"]["name"](${box}););out body;`;
  let els = null;
  for (const ep of OVERPASS) {
    try {
      const r = await get(ep, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'content-type': 'application/x-www-form-urlencoded' } }, 120000);
      const txt = await r.text();
      if (r.ok && txt.trim().startsWith('{')) { els = JSON.parse(txt).elements || []; break; }
      console.warn(ep, r.status);
    } catch (err) { console.warn(ep, err.message); }
  }
  if (!els) throw new Error('Overpass unreachable');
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
`;
  const file = `${dir}/osm.js`;
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === body) return console.log(dir, ': unchanged');
  fs.writeFileSync(file, body);
  console.log(dir, ': wrote', nodes.length, 'nodes (' + nodes.filter(o => o.kind === 'place').length + ' places)');
}

for (const d of fs.readdirSync('trips')) {
  const dir = `trips/${d}`;
  if (fs.existsSync(`${dir}/osm.js`)) await refresh(dir);   // only trips whose page loads osm.js
}
