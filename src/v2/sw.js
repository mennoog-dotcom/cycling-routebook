/* Service worker for the 2027 route book: makes it an installable app that
 * also works without signal in the mountains.
 *  - the app itself (page, scripts, styles, icons, bundled trip data): all of
 *    it is precached on install. The page is network first (so a new version
 *    shows at once) with the precached copy without signal
 *  - the planning sheet, weather, KOM standings: network first, the last
 *    copy when offline
 *  - map tiles, terrain, fonts, photos: cache first, so a map you have seen
 *    (or saved with "Bewaar offline") keeps working
 * The list of app files is filled in by the build (vite-plugin-pwa), so there
 * is nothing to bump after a change. */
import { precache, getCacheKeyForURL } from 'workbox-precaching';

const DATA = 'rb27-data', TILES = 'rb27-tiles', LIB = 'rb27-lib';
const MAX_TILES = 9000;

precache(self.__WB_MANIFEST);
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    // the hand-versioned caches of earlier releases
    for (const k of await caches.keys()) if (/^rb27-v\d+-/.test(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

const isTile = u => /tiles\.openfreemap\.org\/(planet\/.+|fonts\/)/.test(u) || /elevation-tiles-prod|tiles\.maps\.eox\.at|upload\.wikimedia\.org|fonts\.gstatic\.com/.test(u);
const isLib = u => /fonts\.googleapis\.com/.test(u);
const isData = u => /docs\.google\.com\/spreadsheets|googleusercontent\.com|workers\.dev|open-meteo\.com|wikipedia\.org|tiles\.openfreemap\.org\/planet$/.test(u);

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = req.url;
  if (u.startsWith(self.location.origin)) e.respondWith(ownFile(req));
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
async function precached(url) {
  const key = getCacheKeyForURL(url);
  return key ? caches.match(key, { ignoreVary: true }) : undefined;
}
// The app's own files. Built assets have a hash in their name and never change,
// so the precached copy is used; the rest is network first.
async function ownFile(req) {
  const url = new URL(req.url);
  url.search = '';
  if (url.pathname.endsWith('/')) url.pathname += 'index.html';
  if (url.pathname.includes('/assets/')) return (await precached(url.href)) || fetch(req);
  try {
    // skips the browser's HTTP cache, so a new version is picked up straight away
    return await withTimeout(fetch(req, { cache: 'no-cache' }), 4000);
  } catch (err) {
    return (await precached(url.href)) || (req.mode === 'navigate' && await precached(new URL('index.html', self.registration.scope).href)) || Response.error();
  }
}
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
async function networkFirst(req, name, ms) {
  const cache = await caches.open(name);
  try {
    const res = await withTimeout(fetch(req), ms);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    return (await cache.match(req)) || Response.error();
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
