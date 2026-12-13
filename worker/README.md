# KOM sync — Cloudflare Worker

Pulls each rider's Strava segment efforts on the daily KOM segments and serves a
computed `standings.json` the routebook reads. No public Strava leaderboard API
exists, so every rider connects their own Strava once and we read *their own*
activity efforts.

## One-time setup

1. **Strava API app** — https://www.strava.com/settings/api
   - Note the **Client ID** and **Client Secret**.
   - Set **Authorization Callback Domain** to your Worker domain (e.g.
     `kom-sync.<your-subdomain>.workers.dev`) — you'll know it after step 4.

2. **Install + login**
   ```
   cd worker
   npm i -g wrangler
   wrangler login
   ```

3. **Create the KV namespace** and paste the id into `wrangler.toml`:
   ```
   wrangler kv namespace create KOM
   ```

4. **First deploy** (gives you the Worker URL):
   ```
   wrangler deploy
   ```
   Copy the printed `https://kom-sync.<subdomain>.workers.dev` URL.

5. **Fill in `wrangler.toml` [vars]**: `STRAVA_CLIENT_ID`, `REDIRECT_URI`
   (`<worker-url>/auth/callback`), `ALLOW_ORIGIN` (your Pages origin). Then set
   the Strava app's Callback Domain to the worker host.

6. **Set the secret(s)**:
   ```
   wrangler secret put STRAVA_CLIENT_SECRET
   wrangler secret put SYNC_KEY        # optional, protects GET /sync
   ```

7. **Redeploy**: `wrangler deploy`

8. **Point the site at it** — in `trips/2025-annecy/competition.js` set
   `backendUrl: "https://kom-sync.<subdomain>.workers.dev"` and commit.

## Use
- Each rider opens `<worker-url>/` and clicks **Koppel met Strava** once.
- The cron (every 30 min) refreshes standings; or hit `<worker-url>/sync?key=...`.
- The site fetches `<worker-url>/standings` and renders the Klassement live.

## From 2027: driven by the planning sheet
- `SHEET_ID` in `wrangler.toml` points at the planning sheet. Riders
  (`name | strava athlete URL`) and the **Daily segments** rows (`day | date |
  long segment | short segment`) are read from its *Renners* or *Sheet9* tab
  (cached 1 hour). `src/config.js` is only the fallback while those rows are
  still empty.
- Standings are stored per year (`/standings?year=2027`); the old
  `/standings` keeps serving the 2026 page. Syncing only runs during the trip
  week (plus 4 days) once the sheet drives it.
- `GET /route/<strava route id>` returns the route as `{pts:[[lat,lng,ele],...]}`
  using a connected rider's token (the owner `OWNER_ATHLETE` first), cached for
  7 days. The site uses it to draw any route that is in the sheet without a GPX
  export. The route must be visible to that rider (own route or public).
- After pulling this change, run `wrangler deploy` once from `worker/`.

## Notes
- Only athletes listed in the sheet (or `src/config.js` as fallback) are counted.
- Efforts are matched to a stage by the **activity date**, so a segment reused on
  two days (e.g. the huisklim) is attributed correctly.
- Secrets live only in the Worker env — never in this repo.

## Personal trainer (`/coach/*`)
The route book has a **Trainer** tab (`2027/coach27.js`): every rider picks
their name from the sheet's rider list, chooses a 4-digit PIN once, and chats
with their own coach (Claude, model in `COACH_MODEL`). The coach keeps a
profile, notes, a training plan towards the trip and the recent chat per rider
in KV (`coach:*` keys), and reads the rider's Strava rides when they connected
Strava (same link as the KOM sync).

Setup once (PowerShell, from `worker/`):
```
npm install
npx.cmd wrangler secret put ANTHROPIC_API_KEY    # key from platform.claude.com
npx.cmd wrangler deploy
```
Optional: `npx.cmd wrangler secret put ADMIN_KEY`, then clear a forgotten PIN with
`curl -X POST https://kom-sync.mennoog.workers.dev/coach/admin/reset-pin -d '{"key":"<ADMIN_KEY>","id":"<strava athlete id>"}'`.

Limits (wrangler.toml): `COACH_DAILY_LIMIT` messages per rider per day,
`COACH_MONTHLY_LIMIT` messages per month for the whole group.
