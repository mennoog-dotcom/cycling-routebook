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
  index.html      landing page (the GitHub Pages home URL): includes a card per trip
  classic/        the original app (v1): index.html, js/, css/, trips/2026-annecy/, archive/
  v2/             the immersive 2027 app (PWA): index.html, js/, css/, sw.js
  shared/         used by both apps: js/ (data pipeline) and trips/ (sheet-driven trip data)
public/         copied into the site as-is: v2/ (manifest, icons) and 2027/ (redirect from the old v2 address)
worker/         Cloudflare Worker (Strava KOM sync), separate from the site
scripts/        update-osm.mjs, run hourly by .github/workflows/osm.yml
.github/        Github workflows
```

## The two front-ends and what they share

- **Landing page** (`src/index.html`): the site home, one card per trip. 2027 goes to the v2 app, 2026 to the classic app (`classic/?trip=2026`). A new trip means a new card there.
- **Classic app** (`src/classic/`): a week overview and a per-day view with map, altitude chart and climb popups for one trip, chosen with `?trip=<year>`.  It can show any trip, including the sheet-driven 2027 one (`classic/?trip=2027`).
- **v2 app** (`src/v2/`): a newer immersive page (3D map, week/Klassement views) and installable PWA that works offline (`sw.js`, `manifest.webmanifest`). It currently only shows the 2027 trip.

They are separate pages with separate code and styling (`src/classic/js/app.js` + `src/classic/css/style.css` vs `src/v2/js/app.js` + `src/v2/css/app.css`), They do not share UI code. What they share (in `src/shared/`) is the 2027 **data pipeline**.

Consequence: a change under `src/shared/` affects both front-ends and should be checked in both. A change under `src/classic/` only affects the classic app, and a change under `src/v2/` only affects v2. The build works out which files the v2 service worker has to cache, so there is no list to maintain. A new sheet-driven trip is added to `src/shared/trips/index.js`.

## Supporting pieces

| Path | Purpose | Used by |
|------|---------|---------|
| `scripts/update-osm.mjs` + `.github/workflows/osm.yml` | Hourly sync of routes and OpenStreetMap col names into `src/shared/trips/` | Both front-ends, indirectly, through the shared 2027 data |
| `worker/` | Cloudflare Worker that reads riders' Strava efforts and serves `/standings` and `/route/<id>` (see [worker/README.md](worker/README.md)) | Both front-ends |
| `vite.config.js`, `.github/workflows/deploy.yml` | Build the site and publish it to GitHub Pages | Both front-ends |

## How it is used

1. Open the site and pick a trip on the landing page (2026 opens in the classic app at `/classic/?trip=2026`, 2027 in the v2 app at `/v2/`).
2. **Overview**: see the whole week on a map; toggle long/short routes, or animate the week.
3. **Day view**: 3D map, altitude profile (hover the chart to see the position on the map), and detected climbs. Click a climb for details.
4. **Klassement** (trophy button): daily KOM standings, read live from the worker.
5. **Light/dark theme toggle.**
6. The 2027 app can be installed on a phone and a map area can be saved for offline use ("Bewaar offline").
7. Editor tools in the classic app: print the roadbook, and "Bak alle edits in" to bake local edits into `src/classic/trips/2026-annecy/trip.js`.

For 2027, editing the Google Sheet is all that is needed: put a Strava route number next to a day and the site follows on the next load. The sheet must be shared as "anyone with the link can view".

## Tech stack

- **Front-end**: plain HTML, CSS and JavaScript (ES modules), no framework.
- **Build**: [Vite](https://vite.dev/) (dev server and build, see [Local development](#local-development)) and [`vite-plugin-pwa`](https://vite-pwa-org.netlify.app/) for the v2 service worker.
- **Maps**: [MapLibre GL JS](https://maplibre.org/), OpenFreeMap tiles, elevation tiles for terrain.
- **Libraries**: MapLibre, Chart.js and SheetJS come from npm and are part of the build. SheetJS is installed from [its own site](https://cdn.sheetjs.com/) because the npm registry copy is outdated; update it by installing a newer tarball URL. Fonts come from Google Fonts.
- **Data**: Google Sheets (xlsx / gviz CSV export), GPX files, Strava routes, OpenStreetMap via Overpass and Nominatim, Open-Meteo for weather.
- **Backend**: a Cloudflare Worker (`worker/`) with KV storage and a cron trigger, deployed with Wrangler.
- **Automation**: GitHub Actions on Node 24: the hourly data sync (`scripts/update-osm.mjs`, no dependencies) and the Pages deploy.
- **Hosting**: GitHub Pages (static files built by Vite).

## Local development

### Install Node

You need Node.js, which includes `npm`. Vite 7 requires Node 20.19+ or 22.12+; CI uses Node 24, so install the current LTS (24).

- **macOS**: download the LTS installer from https://nodejs.org, or with [Homebrew](https://brew.sh): `brew install node`.
- **Windows**: download the LTS installer from https://nodejs.org (keep "Add to PATH" ticked), or in PowerShell: `winget install OpenJS.NodeJS.LTS`. Open a new terminal afterwards.

Check that it works:

```sh
node -v    # v24.x
npm -v
```

### Run the site

From the repo root:

```sh
npm install
npm run dev       # dev server at http://localhost:5173/
```

Then open: http://localhost:5173/

To check the real production output:

```sh
npm run build     # writes dist/
npm run preview   # serves dist/ at http://localhost:4173/
```

The service worker of the v2 app only exists in a build: test offline behaviour with `npm run build && npm run preview`, not with `npm run dev`.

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

### Tips

- The 2027 app reads the live Google Sheet and the deployed worker, so it needs internet access. If the sheet is unreachable it falls back to the bundled snapshot (`src/shared/trips/2027-vogezen/snapshot.js`).
- The preview server and the dev server can share an origin with a service worker you installed earlier. If a page looks stale, unregister it in DevTools.
- There are no automated tests. Check changes by hand (in `npm run dev` and `npm run preview`).

## Deployment

The site is static files built by Vite and hosted on GitHub Pages at https://mennoog-dotcom.github.io/cycling-routebook/. The Cloudflare Worker is not part of this pipeline: it runs on Cloudflare and is deployed by hand (see [The worker in production](#the-worker-in-production)).

### How it deploys

`.github/workflows/deploy.yml` builds and publishes the site. It runs:

- on every push to `master` (so merging a PR deploys it),
- by hand: Actions tab → "Deploy site" → Run workflow, or `gh workflow run deploy.yml`,
- and from the hourly data sync (`.github/workflows/osm.yml`) after it has committed new data. A push made with the built-in token does not trigger other workflows, so the sync calls the deploy explicitly.

The workflow checks out the branch tip, runs `npm ci && npm run build` on Node 24, uploads `dist/` as the Pages artifact, and deploys it. Deploys run one at a time and are never cancelled half-way.

### One-time setup

In the repo settings, set Pages → Source to **GitHub Actions**. Until that is set, the workflow runs but nothing is published.

### What triggers what

| You change | What happens |
|------------|--------------|
| Code or content on `master` | Deploy runs on the push |
| A route or the vacation house address in the Google Sheet | The next hourly sync commits updated `routes.js` / `osm.js` if anything changed, then deploys. The 2027 page also reads the sheet live, so sheet text changes show up without a deploy |
| `scripts/update-osm.mjs` or `osm.yml` | Pushing a change to either file also starts the sync, so you can test a script change without waiting for the hour. The sync itself only deploys if it found new data to commit, and only on `master` |
| `worker/` | Nothing: the live worker keeps running the last version you deployed. To publish a worker change, run `npx wrangler deploy` in `worker/` yourself |

### Checking and troubleshooting

- Check a build before merging: `npm run build && npm run preview` (serves `dist/` at http://localhost:4173/).
- Feature branches do not deploy. Pages deploys are limited to `master` by the default `github-pages` environment rule; to try a branch, allow it under Settings → Environments → github-pages and run the workflow by hand.
- If a deploy fails or is wrong, look at the run in the Actions tab. To roll back, revert the commit on `master`; the push redeploys the previous state.
- After a deploy, an open or installed 2027 app notices the new service worker and reloads once by itself. Nothing needs to be bumped by hand.

### The worker in production

The worker (`worker/`) is a separate Cloudflare Worker named `kom-sync`, live at https://kom-sync.mennoog.workers.dev. It is not on GitHub Pages and no GitHub workflow deploys it, instead it is published by running `wrangler deploy` from `worker/`. Merging a worker change to `master` does not update the live worker; a new version needs to be deployed by hand.

What it does there:

- **Strava connection:** each rider opens the worker URL once and clicks "Koppel met Strava" (`/auth/start`, `/auth/callback`). The worker stores each rider's Strava refresh token in a Cloudflare KV namespace (`KOM`). The Strava client secret is a Cloudflare secret, not in the repo.
- **Standings:** a cron trigger (every 30 minutes, set in `worker/wrangler.toml`) reads the riders' segment efforts for the daily KOM segments and stores the computed standings in KV. For 2027 it only does this during the trip week (plus 4 days). The apps fetch the result from `/standings?year=2027`.
- **Route tracks:** `/route/<strava route id>` returns a route's coordinates, using a connected rider's token and caching them for 7 days. The 2027 data pipeline uses this for routes that are in the sheet but have no GPX file.
- **Configuration:** the riders and daily segments come from the planning Google Sheet (cached for 1 hour), with `worker/src/config.js` as a fallback. `ALLOW_ORIGIN` in `wrangler.toml` must be the Pages origin, for CORS.

Both front-ends call it (`backendUrl` in the trip configs). Check that it is up by opening the worker URL, which shows a status page. Setup, secrets and the full endpoint list are in [worker/README.md](worker/README.md).
