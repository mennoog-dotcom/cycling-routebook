// Strava KOM sync — Cloudflare Worker.
//
// Routes:
//   GET /                 status + "connect with Strava" page
//   GET /auth/start       redirect a rider to Strava OAuth
//   GET /auth/callback    exchange code, store the rider's refresh token in KV
//   GET /standings        public JSON the site reads (CORS)
//   GET /route/<id>       route geometry of a Strava route, [[lat,lng,ele],...] (CORS, cached)
//   GET /sync?key=...     manual sync trigger (protected by SYNC_KEY if set)
// Plus a cron trigger that runs the same sync automatically.
//
// Secrets are provided via env: STRAVA_CLIENT_SECRET (required), SYNC_KEY (optional).
// Public vars (wrangler.toml): STRAVA_CLIENT_ID, REDIRECT_URI, ALLOW_ORIGIN.

import { loadConfig } from './sheet.js';

const STRAVA = 'https://www.strava.com';
const API = 'https://www.strava.com/api/v3';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname.replace(/\/$/, '') || '/';
    try {
      if (p === '/') return htmlPage(statusPage(env, await loadConfig(env)));
      if (p === '/auth/start') return authStart(env);
      if (p === '/auth/callback') return authCallback(url, env);
      if (p === '/standings') return standings(request, env);
      const rm = p.match(/^\/route\/(\d{1,25})$/);
      if (rm) return route(rm[1], request, env);
      if (p === '/sync') {
        if (env.SYNC_KEY && url.searchParams.get('key') !== env.SYNC_KEY)
          return json({ error: 'unauthorized' }, 401, env);
        const out = await syncAll(env);
        return json({ ok: true, updatedAt: out.updatedAt, stages: Object.keys(out.stageResults).length }, 200, env);
      }
      return new Response('Not found', { status: 404 });
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500, env);
    }
  },

  // Automatic pull (see crons in wrangler.toml)
  async scheduled(event, env, ctx) {
    ctx.waitUntil(syncAll(env));
  }
};

// ── OAuth ────────────────────────────────────────────────────────────────
function authStart(env) {
  const q = new URLSearchParams({
    client_id: env.STRAVA_CLIENT_ID,
    redirect_uri: env.REDIRECT_URI,
    response_type: 'code',
    approval_prompt: 'auto',
    scope: 'read,activity:read_all'
  });
  return Response.redirect(`${STRAVA}/oauth/authorize?${q}`, 302);
}

async function authCallback(url, env) {
  const code = url.searchParams.get('code');
  if (!code) return htmlPage('<h1>Koppelen mislukt</h1><p>Geen code ontvangen.</p>');

  const res = await fetch(`${STRAVA}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.STRAVA_CLIENT_ID,
      client_secret: env.STRAVA_CLIENT_SECRET,
      code,
      grant_type: 'authorization_code'
    })
  });
  const tok = await res.json();
  if (!tok.access_token) return htmlPage(`<h1>Koppelen mislukt</h1><pre>${esc(JSON.stringify(tok, null, 2))}</pre>`);

  const athleteId = String(tok.athlete?.id);
  const CONFIG = await loadConfig(env);
  const name = CONFIG.riders[athleteId] || tok.athlete?.firstname || 'Renner';
  await env.KOM.put(`rider:${athleteId}`, JSON.stringify({
    athleteId, name, refreshToken: tok.refresh_token, connectedAt: new Date().toISOString()
  }));

  const known = CONFIG.riders[athleteId] ? '' :
    '<p style="color:#b45309">Let op: dit Strava-account staat niet in de deelnemerslijst — je tijden tellen pas mee als je id wordt toegevoegd.</p>';
  return htmlPage(`<h1>Gekoppeld ✅</h1><p>Bedankt <b>${esc(name)}</b>! Je Strava is verbonden. Je tijden op de KOM-segmenten worden nu automatisch opgehaald.</p>${known}<p>Je mag dit tabblad sluiten.</p>`);
}

// ── Standings (public read) ────────────────────────────────────────────────
async function standings(request, env) {
  if (request.method === 'OPTIONS') return json({}, 204, env);
  const year = new URL(request.url).searchParams.get('year');
  const raw = (year && /^\d{4}$/.test(year) && await env.KOM.get(`standings:${year}`)) || await env.KOM.get('standings');
  const data = raw ? JSON.parse(raw) : { sample: false, updatedAt: null, stageResults: {} };
  return json(data, 200, env);
}

// ── Route geometry (public read) ───────────────────────────────────────────
// Lets the site draw a route as soon as its Strava link is in the sheet, with
// no GPX export. Uses a connected rider's token: the route owner (OWNER_ATHLETE,
// default 453932) first, then the others. Cached in KV for 7 days.
async function route(id, request, env) {
  if (request.method === 'OPTIONS') return json({}, 204, env);
  const key = `route:${id}`;
  const hit = await env.KOM.get(key);
  if (hit) return new Response(hit, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=3600', ...corsHeaders(env) } });

  const list = await env.KOM.list({ prefix: 'rider:' });
  const owner = `rider:${env.OWNER_ATHLETE || '453932'}`;
  const names = list.keys.map(k => k.name).sort((a, b) => (b === owner) - (a === owner));
  for (const name of names) {
    let rider;
    try { rider = JSON.parse(await env.KOM.get(name)); } catch { continue; }
    try {
      const token = await accessToken(env, rider);
      const streams = await getJson(`${API}/routes/${id}/streams`, token);
      const by = {};
      (Array.isArray(streams) ? streams : []).forEach(s => { by[s.type] = s.data; });
      const ll = by.latlng || [], alt = by.altitude || [];
      if (ll.length < 10) continue;
      // ~1000 points is plenty for map + profile and keeps the response small
      const step = Math.max(1, Math.ceil(ll.length / 1000));
      const pts = [];
      for (let i = 0; i < ll.length; i += step)
        pts.push([+ll[i][0].toFixed(5), +ll[i][1].toFixed(5), alt[i] != null ? +(+alt[i]).toFixed(1) : 0]);
      const last = ll.length - 1;
      if ((last % step) !== 0) pts.push([+ll[last][0].toFixed(5), +ll[last][1].toFixed(5), alt[last] != null ? +(+alt[last]).toFixed(1) : 0]);
      const body = JSON.stringify({ id, pts, fetchedAt: new Date().toISOString() });
      await env.KOM.put(key, body, { expirationTtl: 7 * 86400 });
      return new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=3600', ...corsHeaders(env) } });
    } catch (e) { /* not visible to this rider or rate limited: try the next */ }
  }
  return json({ error: 'route not available (private, or no connected rider can see it)' }, 404, env);
}

// ── Sync ───────────────────────────────────────────────────────────────────
async function syncAll(env) {
  const CONFIG = await loadConfig(env);
  const year = String(CONFIG.tripStart).slice(0, 4);
  // Only pull during the trip week (plus a few days to catch late uploads)
  const now = Date.now();
  if (CONFIG.fromSheet && (now < Date.parse(CONFIG.tripStart + 'T00:00:00Z') - 86400e3 || now > Date.parse(CONFIG.tripEnd + 'T23:59:59Z') + 4 * 86400e3))
    return { skipped: true, updatedAt: null, stageResults: {} };
  const list = await env.KOM.list({ prefix: 'rider:' });
  const best = {}; // slot -> athleteId -> { long, short }

  const after = Math.floor(Date.parse(CONFIG.tripStart + 'T00:00:00Z') / 1000) - 86400;
  const before = Math.floor(Date.parse(CONFIG.tripEnd + 'T23:59:59Z') / 1000) + 86400;

  for (const k of list.keys) {
    let rider;
    try { rider = JSON.parse(await env.KOM.get(k.name)); } catch { continue; }
    try {
      const token = await accessToken(env, rider);
      const acts = await getJson(`${API}/athlete/activities?after=${after}&before=${before}&per_page=100`, token);
      for (const a of Array.isArray(acts) ? acts : []) {
        if (a.type && a.type !== 'Ride' && a.sport_type !== 'Ride') continue;
        const date = String(a.start_date_local || a.start_date || '').slice(0, 10);
        const stage = CONFIG.stages.find(s => s.date === date);
        if (!stage) continue;
        const detail = await getJson(`${API}/activities/${a.id}?include_all_efforts=true`, token);
        const efforts = detail.segment_efforts || [];
        // Best elapsed time on the long-route and short-route segments separately.
        const bestOn = segId => {
          const t = efforts.filter(e => e.segment?.id === segId).map(e => e.elapsed_time);
          return t.length ? Math.min(...t) : null;
        };
        const longT = bestOn(stage.segLong);
        const shortT = bestOn(stage.segShort);
        if (longT == null && shortT == null) continue;
        const slot = String(stage.slot);
        best[slot] = best[slot] || {};
        const cur = best[slot][rider.athleteId] || { long: null, short: null };
        if (longT != null && (cur.long == null || longT < cur.long)) cur.long = longT;
        if (shortT != null && (cur.short == null || shortT < cur.short)) cur.short = shortT;
        best[slot][rider.athleteId] = cur;
      }
    } catch (e) { /* skip this rider on any error, keep going */ }
  }

  const out = { sample: false, updatedAt: new Date().toISOString(), stageResults: {} };
  for (const slot in best)
    out.stageResults[slot] = Object.entries(best[slot]).map(([riderId, v]) => ({ riderId, long: v.long, short: v.short }));
  // Per-year key; the legacy key stays for the 2026 page
  await env.KOM.put(CONFIG.fromSheet ? `standings:${year}` : 'standings', JSON.stringify(out));
  return out;
}

// Exchange the stored refresh token for a fresh access token; persist rotation.
async function accessToken(env, rider) {
  const res = await fetch(`${STRAVA}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.STRAVA_CLIENT_ID,
      client_secret: env.STRAVA_CLIENT_SECRET,
      grant_type: 'refresh_token',
      refresh_token: rider.refreshToken
    })
  });
  const tok = await res.json();
  if (!tok.access_token) throw new Error('token refresh failed for ' + rider.athleteId);
  if (tok.refresh_token && tok.refresh_token !== rider.refreshToken) {
    rider.refreshToken = tok.refresh_token;
    await env.KOM.put(`rider:${rider.athleteId}`, JSON.stringify(rider));
  }
  return tok.access_token;
}

async function getJson(url, token) {
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 429) throw new Error('rate limited');
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

// ── helpers ─────────────────────────────────────────────────────────────────
function corsHeaders(env) {
  return {
    'Access-Control-Allow-Origin': env.ALLOW_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type'
  };
}
function json(obj, status, env) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'content-type': 'application/json; charset=utf-8', ...corsHeaders(env) }
  });
}
function htmlPage(body) {
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>KOM sync</title>
    <body style="font-family:system-ui;max-width:640px;margin:40px auto;padding:0 16px;line-height:1.5;color:#111">${body}</body>`,
    { headers: { 'content-type': 'text/html; charset=utf-8' } });
}
function statusPage(env, CONFIG) {
  const connect = `${(env.REDIRECT_URI || '').replace(/\/auth\/callback$/, '')}/auth/start`;
  return `<h1>🏆 KOM sync</h1>
    <p>Verbind je Strava zodat je tijden op de KOM-segmenten automatisch meetellen in het klassement.</p>
    <p><a href="${connect}" style="display:inline-block;background:#FC4C02;color:#fff;padding:12px 18px;border-radius:10px;text-decoration:none;font-weight:700">Koppel met Strava</a></p>
    <p style="color:#666;font-size:.9rem">Deelnemers: ${Object.values(CONFIG.riders).map(esc).join(', ')}.</p>`;
}
function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
