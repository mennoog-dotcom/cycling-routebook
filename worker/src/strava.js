// Shared Strava helpers (token refresh + authenticated GET).

export const STRAVA = 'https://www.strava.com';
export const API = 'https://www.strava.com/api/v3';

// Exchange the stored refresh token for a fresh access token; persist rotation.
export async function accessToken(env, rider) {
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

export async function getJson(url, token) {
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 429) throw new Error('rate limited');
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}
