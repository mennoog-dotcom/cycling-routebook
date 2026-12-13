# Cycling Routebook

An interactive, Dutch-language routebook for a yearly group cycling week. It shows every stage on a map (including a 3D flyover), the climbs/cols along the route, altitude profiles, weather, and a daily Strava "KOM" ranking (Klassement) between the riders.

Trips so far:

| Trip | Where | Source of data | Shown in |
|------|-------|----------------|----------|
| 2026 | Annecy | Hand-written `src/classic/trips/2026-annecy/trip.js` + bundled GPX | Classic app only |
| 2027 | Vogezen | A Google Sheet (single source of truth) + Strava routes | v2 app (the classic app can also show it: `classic/?trip=2027`) |

## Repo layout

```
src/            everything that is built into the website (Vite root)
  index.html      landing page (the GitHub Pages home URL): a card per trip, 2027 -> v2/, 2026 -> classic/?trip=2026
  classic/        the original app (v1): index.html, js/, css/, trips/2026-annecy/
  v2/             the immersive 2027 app (PWA): index.html, app27.js/css, sw.js, manifest, icons
  shared/         used by both apps: js/ (data pipeline) and trips/2027-vogezen/ (sheet-driven trip data)
worker/         Cloudflare Worker (Strava KOM sync), separate from the site
scripts/        update-osm.mjs, run hourly by .github/workflows/osm.yml
archive/        old notes kept for history
vite.config.js, package.json   build setup
```

## The two front-ends and what they share

- **Landing page** (`src/index.html`): the site home, one card per trip. 2027 goes to the v2 app, 2026 to the classic app (`classic/?trip=2026`). A new trip means a new card there.
- **Classic app** (`src/classic/`): a week overview and a per-day view with map, altitude chart and climb popups for one trip, chosen with `?trip=<year>` (without it you are sent back to the landing page).  It can show any trip, including the sheet-driven 2027 one (`classic/?trip=2027`).
- **v2 app** (`src/v2/`): a newer immersive page (3D map, week/Klassement views) and installable PWA that works offline (`sw.js`, `manifest.webmanifest`). It only shows the 2027 trip and links back to the landing page ("Alle edities") and to the classic view of 2027.

They are separate pages with separate code and styling (`src/classic/js/app.js` + `src/classic/css/style.css` vs `src/v2/app27.js` + `src/v2/app27.css`), and they load different MapLibre versions. They do not share UI code. What they share (in `src/shared/`) is the 2027 **data pipeline**:

| Piece | Classic | v2 |
|-------|:-------:|:--:|
| `src/shared/js/gpx-parser.js`, `race-style.js` | yes | yes |
| `src/shared/js/sheet-source.js` (builds a trip from the Google Sheet) | yes | yes |
| `src/shared/js/auto-data.js` (fills in routes/col names from the worker and OSM) | yes | yes |
| `src/shared/js/trip-totals.js` (km/hm/days totals on the landing page cards) | no | no (landing page only) |
| `src/shared/trips/2027-vogezen/*` (config, sheet snapshot, `routes.js`, `osm.js`) | yes | yes |
| Cloudflare Worker `/standings` and `/route/<id>` | yes | yes |
| `src/classic/js/*` (app, map-view, chart-view with Chart.js), `src/classic/css/style.css` | yes | no |
| `src/classic/trips/2026-annecy/*` (hand-written trip, GPX bundle, competition config) | yes | no |
| everything in `src/v2/` | no | yes |

Consequence: a change under `src/shared/` affects both front-ends and should be checked in both. A change under `src/classic/` only affects the classic app, and a change under `src/v2/` only affects v2. The v2 service worker lists the shared files it caches in `SHELL` in `src/v2/sw.js`; add a file there if v2 starts using a new one.

## Other supporting pieces

| Path | Purpose | Used by |
|------|---------|---------|
| `scripts/update-osm.mjs` + `.github/workflows/osm.yml` | Hourly sync of routes and OpenStreetMap col names into `src/shared/trips/` | Both, indirectly, through the shared 2027 data |
| `worker/` | Cloudflare Worker that reads riders' Strava efforts and serves `/standings` and `/route/<id>` (see [worker/README.md](worker/README.md)) | Both front-ends |
| `vite.config.js`, `.github/workflows/deploy.yml` | Build the site and publish it to GitHub Pages | Both |
| `src/classic/TESTING_GUIDE.md` | Manual checks for the classic app | Classic app |
| `archive/` | Notes on past fixes (`FIXES_SUMMARY.md`, `IMPLEMENTATION_SUMMARY.md`) | Nobody, history only |

## How it is used

1. Open the site and pick a trip on the landing page (2026 opens in the classic app at `/classic/?trip=2026`, 2027 in the v2 app at `/v2/`).
2. **Overview**: see the whole week on a map; toggle long/short routes, or animate the week.
3. **Day view**: 3D map, altitude profile (hover the chart to see the position on the map), and detected climbs. Click a climb for details.
4. **Klassement** (trophy button): daily KOM standings, read live from the worker.
5. Light/dark theme toggle. The 2027 app can be installed on a phone and a map area can be saved for offline use ("Bewaar offline").
6. Editor tools in the classic app: print the roadbook, and "Bak alle edits in" to bake local edits into `src/classic/trips/2026-annecy/trip.js`.

For 2027, editing the Google Sheet is all that is needed: put a Strava route number next to a day and the site follows on the next load. The sheet must be shared as "anyone with the link can view". Open `/classic/?trip=2027` to see 2027 in the classic view.

## Tech stack

- **Front-end**: plain HTML, CSS and JavaScript with no framework. The scripts are classic `<script>` files that share globals, not ES modules yet.
- **Build**: [Vite](https://vite.dev/) (dev server and build, see below).
- **Maps**: [MapLibre GL JS](https://maplibre.org/) (from a CDN), OpenFreeMap tiles, elevation tiles for terrain.
- **Data**: Google Sheets (xlsx / gviz CSV export, parsed with SheetJS from a CDN), GPX files, Strava routes, OpenStreetMap via Overpass and Nominatim, Open-Meteo for weather.
- **Backend**: a Cloudflare Worker (`worker/`) with KV storage and a cron trigger, deployed with Wrangler.
- **Automation**: GitHub Actions on Node 24: the hourly data sync (`scripts/update-osm.mjs`, no dependencies) and the Pages deploy.
- **Hosting**: GitHub Pages (static files built by Vite).

## Local development

You need Node (24 is what CI uses). From the repo root:

```sh
npm install
npm run dev       # dev server at http://localhost:5173/
```

Then open:

- http://localhost:5173/ for the landing page
- http://localhost:5173/classic/ for the classic app
- http://localhost:5173/v2/ for the v2 (2027) app

To check the real production output:

```sh
npm run build     # writes dist/
npm run preview   # serves dist/ at http://localhost:4173/
```

### How the build works (and why it is still "step one")

The apps are not ES modules yet, so Vite cannot bundle their scripts. Today it builds the landing page and the classic page (minifying and hashing the classic CSS) and `vite.config.js` copies every other file into `dist/` untouched, with the same relative paths (`classic/js`, `shared/`, trip data). v2 is copied entirely as-is because its service worker caches fixed file names (`app27.css`, the manifest, icons), which Vite would rename. Vite prints a "can't be bundled without type=module" warning per script; that is expected. Next steps would be converting the scripts to ES modules, using npm packages instead of CDN links, and `vite-plugin-pwa` for v2.

### Deployment

`.github/workflows/deploy.yml` runs `npm ci && npm run build` and publishes `dist/` to GitHub Pages on every push to `master`, and after the hourly data sync commits new data. One-time setting: repo Settings → Pages → Source: **GitHub Actions**.

Tips:

- The 2027 app reads the live Google Sheet and the deployed worker, so it needs internet access. If the sheet is unreachable it falls back to the bundled snapshot (`src/shared/trips/2027-vogezen/snapshot.js`).
- The 2027 service worker caches aggressively. While developing, use a hard reload or unregister it in DevTools, and bump `VERSION` in `src/v2/sw.js` after a big change so clients drop old caches.
- There are no automated tests. Check changes by hand (in `npm run dev` and `npm run preview`) using [src/classic/TESTING_GUIDE.md](src/classic/TESTING_GUIDE.md).

### Running the sync script

```sh
node scripts/update-osm.mjs
```

Needs Node 18+ and internet access. It rewrites `src/shared/trips/<trip>/routes.js` and `osm.js`. CI does this hourly and commits the result, so run it locally only if you want to test changes to the script. Check `git diff src/shared/trips` afterwards.

### Working on the worker

```sh
cd worker
npm install
npx wrangler dev      # local worker
npx wrangler deploy   # deploy
```

Full one-time setup (Strava app, KV namespace, secrets) is in [worker/README.md](worker/README.md). Secrets such as `STRAVA_CLIENT_SECRET` live only in the Worker environment and must never be committed.
