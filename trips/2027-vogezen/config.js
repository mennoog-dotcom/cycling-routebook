/* 2027 — Vogezen. The Google Sheet is the single source of truth.
 *
 * The site reads the sheet live (it must be shared as "anyone with the link
 * can view"). Everything else is filled in automatically:
 *   - route geometry from Strava via the KOM worker (/route/<id>)
 *   - col names + heights from OpenStreetMap
 *   - weather per day from Open-Meteo
 *   - KOM ranking from the worker (/standings)
 * Nothing in this file needs editing during the year.
 */
window.ROUTEBOOK_SOURCES = window.ROUTEBOOK_SOURCES || [];
window.ROUTEBOOK_SOURCES.push({
  year: 2027,
  sheetId: '1m1fShTsnR059EHccdC15EqonUw2yzvjJYYVdsigB38o',
  // Defaults, each can be overridden in an optional "Trip" tab (key | value)
  destination: 'Vogezen, Frankrijk',
  basecamp: '',
  start: '2027-06-19',       // Za 19 juni (first riding day); a Trip tab "start" overrides
  end: '2027-06-26',         // Za 26 juni, travel home
  center: [6.92, 47.92],
  defaultZoom: 10,
  backendUrl: 'https://kom-sync.mennoog.workers.dev',
  site: '2027/',            // the immersive page; ../index.html?trip=2027&classic=1 = old view
  snapshot: () => window.SHEET_SNAPSHOT_2027
});
