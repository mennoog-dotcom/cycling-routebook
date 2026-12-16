/* Service worker for the 2027 route book: makes it an installable app that
 * also works without signal in the mountains.
 *  - the page, its scripts, icons and the bundled trip data: network first
 *    (so a new version shows at once), the cached copy without signal
 *  - the planning sheet, weather, KOM standings: network first, the last
 *    copy when offline
 *  - map tiles, terrain, fonts, libraries, photos: cache first, so a map you
 *    have seen (or saved with "Bewaar offline") keeps working
 * Bump VERSION to drop old caches after a big change. */
const VERSION = 'rb27-v10';
const APP = VERSION + '-app', DATA = VERSION + '-data', TILES = 'rb27-tiles', LIB = 'rb27-lib';
const SHELL = ['./', './index.html', './js/app.js', './css/app.css', './manifest.webmanifest', './icons/gb-icon-192.png',
  '../shared/js/gpx-parser.js', '../shared/js/race-style.js', '../shared/js/sheet-source.js', '../shared/js/auto-data.js', '../shared/trips/index.js',
  '../shared/trips/2027-vogezen/config.js', '../shared/trips/2027-vogezen/snapshot.js', '../shared/trips/2027-vogezen/routes.js', '../shared/trips/2027-vogezen/osm.js'];
const MAX_TILES = 9000;

self.addEventListener('install', e => {
  // cache: 'reload' skips the browser's HTTP cache (GitHub Pages keeps files 10 min), so an update really gets the new files
  e.waitUntil(caches.open(APP).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('rb27-v') && !k.startsWith(VERSION)) await caches.delete(k);
    await self.clients.claim();
  })());
});

const isTile = u => /tiles\.openfreemap\.org\/(planet\/.+|fonts\/)/.test(u) || /elevation-tiles-prod|tiles\.maps\.eox\.at|upload\.wikimedia\.org|fonts\.gstatic\.com/.test(u);
const isLib = u => /cdn\.jsdelivr\.net|cdn\.sheetjs\.com|cdnjs\.cloudflare\.com|unpkg\.com|fonts\.googleapis\.com/.test(u);
const isData = u => /docs\.google\.com\/spreadsheets|googleusercontent\.com|workers\.dev|open-meteo\.com|wikipedia\.org|tiles\.openfreemap\.org\/planet$/.test(u);

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = req.url;
  if (u.startsWith(self.location.origin)) e.respondWith(networkFirst(req, APP, 4000, true));
  else if (isTile(u)) e.respondWith(cacheFirst(req, TILES, true));
  else if (isLib(u)) e.respondWith(cacheFirst(req, LIB));
  else if (isData(u)) e.respondWith(networkFirst(req, DATA, 8000));
});

async function cacheFirst(req, name, trim) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok || res.type === 'opaque') { cache.put(req, res.clone()); if (trim && Math.random() < 0.02) trimCache(cache); }
    return res;
  } catch (err) { return Response.error(); }
}
async function networkFirst(req, name, ms, own) {
  const cache = await caches.open(name);
  try {
    // own files skip the browser's HTTP cache, so a new version is picked up straight away
    const res = await Promise.race([fetch(req, own ? { cache: 'no-cache' } : undefined), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    return (await cache.match(req, { ignoreSearch: own && req.mode === 'navigate' })) || (own && req.mode === 'navigate' && await cache.match('./index.html')) || Response.error();
  }
}
async function trimCache(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await cache.delete(keys[i]);
}

// "Bewaar offline": the page sends the tile URLs along the routes
self.addEventListener('message', e => {
  const m = e.data || {};
  if (m.type !== 'prefetch' || !Array.isArray(m.urls)) return;
  const port = e.ports[0];
  e.waitUntil((async () => {
    const cache = await caches.open(TILES);
    let done = 0, failed = 0, i = 0;
    const work = async () => {
      while (i < m.urls.length) {
        const url = m.urls[i++];
        try {
          if (!(await cache.match(url))) { const res = await fetch(url, { mode: 'cors', credentials: 'omit' }); if (res.ok) await cache.put(url, res); else failed++; }
        } catch (err) { failed++; }
        done++;
        if (port && (done % 10 === 0 || done === m.urls.length)) port.postMessage({ done, total: m.urls.length, failed });
      }
    };
    await Promise.all(Array.from({ length: 6 }, work));
  })());
});
