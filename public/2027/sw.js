/* Retired service worker for the old /2027/ address. The app now lives at
 * ../v2/ with its own service worker. Phones that installed the app from
 * /2027/ still have the old worker, which would keep serving the old page.
 * The browser fetches this file on its next update check, and this
 * replacement then:
 *  - drops the old app caches (rb27-v1 to rb27-v6); the map tiles saved with
 *    "Bewaar offline" (rb27-tiles, rb27-lib) are shared with v2 and stay
 *  - sends every open /2027/ window to ../v2/
 *  - unregisters itself, so nothing is left under /2027/
 * No fetch handler: requests go straight to the network (and the redirect page). */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (/^rb27-v[1-6]-/.test(k)) await caches.delete(k);
    await self.clients.claim();
    const target = new URL('../v2/', self.registration.scope).href;
    for (const c of await self.clients.matchAll({ type: 'window' })) {
      try { await c.navigate(target); } catch (err) {}
    }
    await self.registration.unregister();
  })());
});
