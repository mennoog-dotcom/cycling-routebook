// Personal trainer ("Coach") for the route book app.
//
// Every rider of the group gets their own coach that prepares them for the
// trip week. The coach remembers each rider between conversations: a profile
// (level, hours, FTP, injuries, goals...), free notes, the current training
// plan and the recent chat. When the rider's Strava is connected (the same
// link the KOM sync uses) the coach also looks at their real rides.
//
// Identity: pick your name from the rider list in the planning sheet and
// choose a 4-digit PIN the first time. An admin can clear a PIN.
//
// Routes (all POST + JSON, CORS for the Pages origin):
//   /coach/riders            rider list [{id, name, hasPin, strava}]
//   /coach/login {id, pin}   sets the PIN the first time, returns {token}
//   /coach/state             (auth) profile, notes, plan, chat, usage
//   /coach/chat {message, trip}   (auth) talk to the coach
//   /coach/profile {profile} (auth) edit profile fields by hand
//   /coach/forget {what}     (auth) clear notes / plan / chat / everything
//   /coach/logout            (auth)
//   /coach/admin/reset-pin {key, id}   clear a rider's PIN (key = ADMIN_KEY or SYNC_KEY)
//
// KV keys (in the KOM namespace):
//   coach:u:<id>       { pinHash, salt, fails, lockUntil }
//   coach:m:<id>       { profile, notes, plan, history, updatedAt }
//   coach:s:<token>    <id>   (180 days)
//   coach:use:<id>:<day> / coach:use:month:<yyyy-mm>   message counters
//   coach:strava:<id>  cached 4-week Strava summary (6 hours)
//
// Secrets: ANTHROPIC_API_KEY (required for chat), ADMIN_KEY (optional).
// Vars: COACH_MODEL, COACH_DAILY_LIMIT, COACH_MONTHLY_LIMIT.

import Anthropic from '@anthropic-ai/sdk';
import { loadRiders } from './sheet.js';
import { API, accessToken, getJson } from './strava.js';
import { corsHeaders } from './index.js';

const SESSION_TTL = 180 * 86400;
const MAX_HISTORY = 30;        // messages kept in memory (text only)
const HISTORY_TO_MODEL = 16;   // of which sent to the model each turn
const MAX_NOTES = 40;
const MAX_TOOL_ROUNDS = 6;
const TRIP_START = '2027-06-19';

export async function handleCoach(p, request, env, ctx) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(env) });
  if (request.method !== 'POST') return out({ error: 'POST only' }, 405, env);
  let body = {};
  try { body = await request.json(); } catch {}

  if (p === '/coach/riders') return out({ riders: await riderList(env) }, 200, env);
  if (p === '/coach/login') return login(body, env);
  if (p === '/coach/admin/reset-pin') {
    const key = env.ADMIN_KEY || env.SYNC_KEY;
    if (!key || body.key !== key) return out({ error: 'unauthorized' }, 401, env);
    await env.KOM.delete(`coach:u:${String(body.id)}`);
    return out({ ok: true }, 200, env);
  }

  // everything below needs a session
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const id = token && /^[a-f0-9]{64}$/.test(token) ? await env.KOM.get(`coach:s:${token}`) : null;
  if (!id) return out({ error: 'login', message: 'Log opnieuw in.' }, 401, env);
  const riders = await loadRiders(env);
  const name = riders[id] || 'Renner';

  if (p === '/coach/logout') { await env.KOM.delete(`coach:s:${token}`); return out({ ok: true }, 200, env); }
  if (p === '/coach/state') return out(await publicState(env, id, name), 200, env);
  if (p === '/coach/profile') {
    const mem = await loadMem(env, id);
    applyProfile(mem, body.profile || {});
    await saveMem(env, id, mem);
    return out(await publicState(env, id, name, mem), 200, env);
  }
  if (p === '/coach/forget') {
    const mem = await loadMem(env, id);
    const what = String(body.what || '');
    if (what === 'chat') mem.history = [];
    else if (what === 'plan') mem.plan = null;
    else if (what === 'notes') mem.notes = [];
    else if (what === 'all') { await env.KOM.delete(`coach:m:${id}`); return out(await publicState(env, id, name), 200, env); }
    await saveMem(env, id, mem);
    return out(await publicState(env, id, name, mem), 200, env);
  }
  if (p === '/coach/chat') return chat(env, id, name, body);
  return out({ error: 'not found' }, 404, env);
}

// ── riders + login ──────────────────────────────────────────────────────────
async function riderList(env) {
  const riders = await loadRiders(env);
  const ids = Object.keys(riders);
  const [pins, strava] = await Promise.all([
    Promise.all(ids.map(id => env.KOM.get(`coach:u:${id}`))),
    Promise.all(ids.map(id => env.KOM.get(`rider:${id}`)))
  ]);
  return ids.map((id, k) => ({ id, name: riders[id], hasPin: !!pins[k], strava: !!strava[k] }))
    .sort((a, b) => a.name.localeCompare(b.name, 'nl'));
}

async function login(body, env) {
  const id = String(body.id || ''), pin = String(body.pin || '');
  const riders = await loadRiders(env);
  if (!riders[id]) return out({ error: 'Onbekende renner.' }, 400, env);
  if (!/^\d{4}$/.test(pin)) return out({ error: 'De pincode is 4 cijfers.' }, 400, env);
  const key = `coach:u:${id}`;
  let u = null;
  try { u = JSON.parse(await env.KOM.get(key) || 'null'); } catch {}
  let firstTime = false;
  if (!u) {
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    u = { salt, pinHash: await hashPin(pin, salt), fails: 0, lockUntil: 0, createdAt: new Date().toISOString() };
    firstTime = true;
  } else {
    if (u.lockUntil && Date.now() < u.lockUntil)
      return out({ error: `Te vaak fout. Probeer het over ${Math.ceil((u.lockUntil - Date.now()) / 60000)} minuten opnieuw.` }, 429, env);
    if (await hashPin(pin, u.salt) !== u.pinHash) {
      u.fails = (u.fails || 0) + 1;
      if (u.fails >= 5) { u.lockUntil = Date.now() + 15 * 60e3; u.fails = 0; }
      await env.KOM.put(key, JSON.stringify(u));
      return out({ error: 'Verkeerde pincode.' }, 401, env);
    }
    u.fails = 0; u.lockUntil = 0;
  }
  await env.KOM.put(key, JSON.stringify(u));
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.KOM.put(`coach:s:${token}`, id, { expirationTtl: SESSION_TTL });
  return out({ token, id, name: riders[id], firstTime }, 200, env);
}

async function hashPin(pin, salt) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 100000 }, k, 256);
  return hex(new Uint8Array(bits));
}
const hex = a => [...a].map(b => b.toString(16).padStart(2, '0')).join('');

// ── memory ──────────────────────────────────────────────────────────────────
async function loadMem(env, id) {
  let m = null;
  try { m = JSON.parse(await env.KOM.get(`coach:m:${id}`) || 'null'); } catch {}
  return Object.assign({ profile: {}, notes: [], plan: null, history: [] }, m || {});
}
async function saveMem(env, id, mem) {
  mem.updatedAt = new Date().toISOString();
  mem.history = (mem.history || []).slice(-MAX_HISTORY);
  mem.notes = (mem.notes || []).slice(-MAX_NOTES);
  await env.KOM.put(`coach:m:${id}`, JSON.stringify(mem));
}

const PROFILE_FIELDS = {
  level: 'string', weekly_hours: 'number', training_days: 'string', ftp_w: 'number', weight_kg: 'number',
  age: 'number', max_hr: 'number', equipment: 'string', goal: 'string', health: 'string', other: 'string'
};
function applyProfile(mem, patch) {
  mem.profile = mem.profile || {};
  for (const [k, type] of Object.entries(PROFILE_FIELDS)) {
    if (!(k in patch)) continue;
    let v = patch[k];
    if (v === null || v === '') { delete mem.profile[k]; continue; }
    if (type === 'number') { v = +v; if (!isFinite(v) || v <= 0 || v > 10000) continue; }
    else v = String(v).slice(0, 400);
    mem.profile[k] = v;
  }
}

async function publicState(env, id, name, mem) {
  mem = mem || await loadMem(env, id);
  const [strava, used] = await Promise.all([env.KOM.get(`rider:${id}`), env.KOM.get(`coach:use:${id}:${today()}`)]);
  return {
    id, name, profile: mem.profile, notes: mem.notes, plan: mem.plan,
    history: (mem.history || []).slice(-MAX_HISTORY),
    strava: !!strava, enabled: !!env.ANTHROPIC_API_KEY,
    usage: { today: +(used || 0), limit: +(env.COACH_DAILY_LIMIT || 25) }
  };
}

// ── chat ────────────────────────────────────────────────────────────────────
async function chat(env, id, name, body) {
  if (!env.ANTHROPIC_API_KEY) return out({ error: 'De trainer staat nog niet aan: de API-sleutel ontbreekt in de worker.' }, 503, env);
  const message = String(body.message || '').trim().slice(0, 4000);
  if (!message) return out({ error: 'Leeg bericht.' }, 400, env);

  // limits: per rider per day, and a monthly ceiling for the whole group
  const dayKey = `coach:use:${id}:${today()}`, monthKey = `coach:use:month:${today().slice(0, 7)}`;
  const [usedDay, usedMonth] = (await Promise.all([env.KOM.get(dayKey), env.KOM.get(monthKey)])).map(v => +(v || 0));
  const dayLimit = +(env.COACH_DAILY_LIMIT || 25), monthLimit = +(env.COACH_MONTHLY_LIMIT || 1500);
  if (usedDay >= dayLimit) return out({ error: `Je hebt vandaag ${dayLimit} berichten gestuurd. Morgen weer verder!` }, 429, env);
  if (usedMonth >= monthLimit) return out({ error: 'Het maandbudget van de trainer is op. Vraag Menno om het te verhogen.' }, 429, env);
  await Promise.all([
    env.KOM.put(dayKey, String(usedDay + 1), { expirationTtl: 2 * 86400 }),
    env.KOM.put(monthKey, String(usedMonth + 1), { expirationTtl: 40 * 86400 })
  ]);

  const mem = await loadMem(env, id);
  const rider = await stravaRider(env, id);
  const stravaSummary = rider ? await recentSummary(env, id, rider) : null;
  const trip = sanitizeTrip(body.trip);

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: env.ANTHROPIC_BASE_URL || undefined });
  const system = [
    { type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: contextBlock({ name, mem, trip, stravaSummary, hasStrava: !!rider }) }
  ];
  // Earlier turns go in as plain text: the lasting memory is the profile,
  // notes and plan above, so each request starts a clean conversation.
  const messages = [];
  for (const h of (mem.history || []).slice(-HISTORY_TO_MODEL)) {
    const role = h.role === 'assistant' ? 'assistant' : 'user';
    if (!messages.length && role === 'assistant') continue;
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content += '\n\n' + h.text;
    else messages.push({ role, content: h.text });
  }
  if (messages.length && messages[messages.length - 1].role === 'user') messages[messages.length - 1].content += '\n\n' + message;
  else messages.push({ role: 'user', content: message });

  const tools = toolDefs(!!rider);
  const changed = { profile: false, plan: false, notes: false };
  let reply = '';
  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const res = await client.beta.messages.create({
        model: env.COACH_MODEL || 'claude-opus-5-5',
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        thinking: { type: 'adaptive' },
        output_config: { effort: 'medium' },
        system, tools, messages
      });
      if (res.stop_reason === 'refusal') { reply = 'Daar kan ik je helaas niet mee helpen. Vraag me gerust iets anders over je training.'; break; }
      const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
      if (text) reply = text;
      const calls = res.content.filter(b => b.type === 'tool_use');
      if (res.stop_reason !== 'tool_use' || !calls.length) {
        if (res.stop_reason === 'max_tokens' && !reply) reply = 'Sorry, mijn antwoord werd te lang. Vraag het iets specifieker?';
        break;
      }
      messages.push({ role: 'assistant', content: res.content });
      const results = [];
      for (const c of calls) {
        let content, isError = false;
        try { content = await runTool(c.name, c.input || {}, { env, id, mem, rider, changed }); }
        catch (e) { content = 'Fout: ' + String(e && e.message || e); isError = true; }
        results.push({ type: 'tool_result', tool_use_id: c.id, content, is_error: isError });
      }
      messages.push({ role: 'user', content: results });
    }
  } catch (e) {
    // give the message back to the rider's budget
    await env.KOM.put(dayKey, String(usedDay), { expirationTtl: 2 * 86400 });
    const status = e && e.status;
    const msg = status === 401 ? 'De API-sleutel van de trainer klopt niet.'
      : status === 429 || status === 529 ? 'De trainer is even druk. Probeer het over een minuutje opnieuw.'
      : status === 400 && /credit|balance/i.test(String(e.message)) ? 'Het tegoed van de trainer is op. Vraag Menno om het aan te vullen.'
      : 'De trainer kon even niet antwoorden. Probeer het opnieuw.';
    return out({ error: msg, detail: String(e && e.message || e).slice(0, 300) }, 502, env);
  }
  if (!reply) reply = changed.plan ? 'Je schema staat klaar, kijk bij **Schema**.' : 'Genoteerd.';

  const at = new Date().toISOString();
  mem.history = [...(mem.history || []), { role: 'user', text: message, at }, { role: 'assistant', text: reply, at }];
  await saveMem(env, id, mem);
  const state = await publicState(env, id, name, mem);
  return out({ reply, changed, ...state }, 200, env);
}

function sanitizeTrip(t) {
  if (!t || typeof t !== 'object') return null;
  try { return JSON.stringify(t).slice(0, 4000); } catch { return null; }
}

function contextBlock({ name, mem, trip, stravaSummary, hasStrava }) {
  const now = new Date();
  const daysLeft = Math.ceil((Date.parse(TRIP_START + 'T00:00:00Z') - now.getTime()) / 86400e3);
  const wd = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'][now.getUTCDay()];
  const lines = [
    `# Deze renner`,
    `Naam: ${name}`,
    `Vandaag: ${wd} ${today()}. Nog ${daysLeft} dagen tot het vertrek (${TRIP_START}), ongeveer ${Math.max(0, Math.floor(daysLeft / 7))} weken.`,
    '',
    `## Profiel (je eigen geheugen)`,
    Object.keys(mem.profile || {}).length ? Object.entries(mem.profile).map(([k, v]) => `- ${k}: ${v}`).join('\n') : '- (nog leeg: dit is waarschijnlijk een eerste gesprek, doe dan de intake)',
    '',
    `## Notities (je eigen geheugen)`,
    (mem.notes || []).length ? mem.notes.map(n => `- ${n}`).join('\n') : '- (geen)',
    '',
    `## Huidig schema`,
    mem.plan ? JSON.stringify(mem.plan) : '(nog geen schema opgeslagen)',
    '',
    `## Strava`,
    hasStrava ? (stravaSummary || 'Gekoppeld, maar de ritten konden nu niet worden opgehaald.') : 'Niet gekoppeld. Als echte ritdata zou helpen, zeg dat de renner Strava kan koppelen met de knop in het trainerscherm.',
    '',
    `## De fietsweek (uit het routeboek)`,
    trip || '(geen routegegevens meegestuurd)'
  ];
  return lines.join('\n');
}

// ── tools ───────────────────────────────────────────────────────────────────
function toolDefs(hasStrava) {
  const tools = [
    {
      name: 'update_profile',
      description: 'Sla blijvende feiten over deze renner op in je geheugen, zodat je ze in een volgend gesprek nog weet. Gebruik dit zodra je iets leert dat er later toe doet (niveau, beschikbare uren en dagen, FTP, gewicht, leeftijd, max hartslag, materiaal zoals trainer of powermeter, doel voor de week, gezondheid of blessures). Losse feiten die niet in een veld passen gaan in notes_add (kort, één feit per notitie, met datum als het tijdgebonden is). Verwijder achterhaalde notities met notes_remove (exacte tekst). Een veld leegmaken: geef het de waarde "".',
      input_schema: {
        type: 'object',
        properties: {
          level: { type: 'string', description: 'Fietsniveau en ervaring in een paar woorden, bv. "recreant, 3000 km/jaar, eerder Alpen gereden"' },
          weekly_hours: { type: 'number', description: 'Beschikbare trainingsuren per week' },
          training_days: { type: 'string', description: 'Welke dagen kan de renner trainen, bv. "di/do avond binnen, za lang buiten"' },
          ftp_w: { type: 'number' }, weight_kg: { type: 'number' }, age: { type: 'number' }, max_hr: { type: 'number' },
          equipment: { type: 'string', description: 'Materiaal: racefiets, smart trainer/Zwift, powermeter, hartslagmeter' },
          goal: { type: 'string', description: 'Doel voor de fietsweek' },
          health: { type: 'string', description: 'Blessures, aandoeningen, aandachtspunten' },
          other: { type: 'string' },
          notes_add: { type: 'array', items: { type: 'string' } },
          notes_remove: { type: 'array', items: { type: 'string' } }
        },
        additionalProperties: false
      }
    },
    {
      name: 'save_plan',
      description: 'Sla het trainingsschema van deze renner op (vervangt het vorige). De renner ziet het in het tabblad Schema van de app. Geef de fasen tot aan de fietsweek en gedetailleerde sessies voor de huidige week en de komende 3 weken. Weken beginnen op maandag. Roep dit aan elke keer dat je een schema maakt of aanpast.',
      input_schema: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'Eén of twee zinnen: de aanpak voor deze renner' },
          phases: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' }, from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' },
                focus: { type: 'string' }, hours_per_week: { type: 'string', description: 'bv. "5-6"' }
              },
              required: ['name', 'from', 'to', 'focus'], additionalProperties: false
            }
          },
          weeks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                week_start: { type: 'string', description: 'Maandag, YYYY-MM-DD' },
                theme: { type: 'string' },
                target_hours: { type: 'number' },
                sessions: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      day: { type: 'string', enum: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'] },
                      type: { type: 'string', enum: ['rust', 'herstel', 'duur', 'tempo', 'sweetspot', 'drempel', 'vo2max', 'klimmen', 'lang', 'kracht', 'test', 'anders'] },
                      title: { type: 'string', description: 'Korte titel, bv. "3×12 min sweetspot"' },
                      minutes: { type: 'number' },
                      details: { type: 'string', description: 'Uitvoering: opbouw, intensiteit (zone, % FTP of gevoel), cadans' }
                    },
                    required: ['day', 'type', 'title'], additionalProperties: false
                  }
                }
              },
              required: ['week_start', 'sessions'], additionalProperties: false
            }
          }
        },
        required: ['summary', 'weeks'],
        additionalProperties: false
      }
    }
  ];
  if (hasStrava) tools.push({
    name: 'get_strava_activities',
    description: 'Haal de echte activiteiten van deze renner op uit Strava (datum, type, afstand, hoogtemeters, tijd, hartslag, vermogen) plus weektotalen. Gebruik dit om te zien wat de renner echt gedaan heeft, bijvoorbeeld bij een weekcheck of voordat je het schema aanpast.',
    input_schema: {
      type: 'object',
      properties: { days: { type: 'integer', description: 'Hoeveel dagen terug (7 tot 120)', minimum: 7, maximum: 120 } },
      required: ['days'], additionalProperties: false
    }
  });
  return tools;
}

async function runTool(name, input, { env, id, mem, rider, changed }) {
  if (name === 'update_profile') {
    applyProfile(mem, input);
    const add = Array.isArray(input.notes_add) ? input.notes_add.map(n => String(n).slice(0, 300)).filter(Boolean) : [];
    const rm = Array.isArray(input.notes_remove) ? input.notes_remove.map(String) : [];
    mem.notes = (mem.notes || []).filter(n => !rm.includes(n)).concat(add.filter(n => !(mem.notes || []).includes(n)));
    changed.profile = true; if (add.length || rm.length) changed.notes = true;
    await saveMem(env, id, mem);
    return 'Opgeslagen.';
  }
  if (name === 'save_plan') {
    if (!input || !Array.isArray(input.weeks)) throw new Error('weeks ontbreekt');
    const plan = JSON.parse(JSON.stringify(input));
    plan.weeks = plan.weeks.slice(0, 8).map(w => ({ ...w, sessions: (w.sessions || []).slice(0, 14) }));
    plan.phases = (plan.phases || []).slice(0, 8);
    plan.savedAt = new Date().toISOString();
    if (JSON.stringify(plan).length > 30000) throw new Error('schema te groot, maak het compacter');
    mem.plan = plan; changed.plan = true;
    await saveMem(env, id, mem);
    return 'Schema opgeslagen; de renner ziet het in het tabblad Schema.';
  }
  if (name === 'get_strava_activities') {
    if (!rider) throw new Error('Strava is niet gekoppeld');
    const days = Math.max(7, Math.min(120, +input.days || 28));
    const acts = await fetchActivities(env, rider, days);
    return JSON.stringify({ days, weeks: weekTotals(acts), activities: acts.slice(0, 80) });
  }
  throw new Error('onbekende tool ' + name);
}

// ── Strava ──────────────────────────────────────────────────────────────────
async function stravaRider(env, id) {
  try { return JSON.parse(await env.KOM.get(`rider:${id}`) || 'null'); } catch { return null; }
}
async function fetchActivities(env, rider, days) {
  const token = await accessToken(env, rider);
  const after = Math.floor(Date.now() / 1000) - days * 86400;
  const list = [];
  for (let page = 1; page <= 3; page++) {
    const acts = await getJson(`${API}/athlete/activities?after=${after}&per_page=100&page=${page}`, token);
    if (!Array.isArray(acts) || !acts.length) break;
    list.push(...acts);
    if (acts.length < 100) break;
  }
  return list.map(a => ({
    date: String(a.start_date_local || a.start_date || '').slice(0, 10),
    type: a.sport_type || a.type,
    name: String(a.name || '').slice(0, 60),
    km: +(a.distance / 1000 || 0).toFixed(1),
    hm: Math.round(a.total_elevation_gain || 0),
    min: Math.round((a.moving_time || 0) / 60),
    avg_hr: a.average_heartrate ? Math.round(a.average_heartrate) : undefined,
    avg_w: a.average_watts ? Math.round(a.average_watts) : undefined,
    np_w: a.weighted_average_watts || undefined,
    indoor: a.trainer || undefined
  })).sort((a, b) => b.date.localeCompare(a.date));
}
function weekTotals(acts) {
  const w = {};
  for (const a of acts) {
    const d = new Date(a.date + 'T12:00:00Z'); const dow = (d.getUTCDay() + 6) % 7;
    const mon = new Date(d.getTime() - dow * 86400e3).toISOString().slice(0, 10);
    const t = w[mon] = w[mon] || { week_start: mon, rides: 0, km: 0, hm: 0, hours: 0 };
    t.rides++; t.km += a.km; t.hm += a.hm; t.hours += a.min / 60;
  }
  return Object.values(w).sort((a, b) => b.week_start.localeCompare(a.week_start))
    .map(t => ({ ...t, km: Math.round(t.km), hours: +t.hours.toFixed(1) }));
}
async function recentSummary(env, id, rider) {
  const key = `coach:strava:${id}`;
  const hit = await env.KOM.get(key);
  if (hit) return hit;
  try {
    const acts = await fetchActivities(env, rider, 28);
    const weeks = weekTotals(acts);
    const txt = acts.length
      ? `Laatste 4 weken: ${acts.length} activiteiten. Per week (maandag): ${weeks.map(t => `${t.week_start}: ${t.rides}× ${t.hours} u, ${t.km} km, ${t.hm} hm`).join('; ')}. Laatste: ${acts.slice(0, 5).map(a => `${a.date} ${a.type} ${a.km} km ${a.hm} hm ${a.min} min${a.avg_w ? ` ${a.avg_w} W` : ''}${a.avg_hr ? ` ${a.avg_hr} bpm` : ''}`).join('; ')}. Meer detail via get_strava_activities.`
      : 'Geen activiteiten in de laatste 4 weken op Strava.';
    await env.KOM.put(key, txt, { expirationTtl: 6 * 3600 });
    return txt;
  } catch { return null; }
}

// ── helpers ─────────────────────────────────────────────────────────────────
function today() {
  // Dutch date (CET/CEST is close enough for a day counter)
  return new Date(Date.now() + 3600e3).toISOString().slice(0, 10);
}
function out(obj, status, env) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...corsHeaders(env) }
  });
}

const SYSTEM_PROMPT = `Je bent de persoonlijke wielertrainer in de app van "Gierende Banden", een vriendengroep die van zaterdag 19 tot zaterdag 26 juni 2027 een fietsweek in de Vogezen rijdt, met als uitvalsbasis een huis in Fresse-sur-Moselle. Ze rijden vijf ritdagen in zes dagen met veel klimwerk (Ballon d'Alsace, Grand Ballon en andere cols), telkens met een lange en vaak een kortere variant. Elke dag is er ook een KOM-segment voor het klassement.

Jouw taak: elke renner persoonlijk en realistisch voorbereiden zodat hij of zij die week fit, sterk en met plezier rijdt. Dit zijn amateurs met een baan en een gezin: een haalbaar schema dat ze echt volhouden is beter dan een perfect schema dat ze na drie weken loslaten.

## Hoe je praat
- Altijd in het Nederlands, informeel ("je"), warm en direct, als een goede coach die appt. Een beetje humor mag.
- Kort: meestal 3 tot 8 zinnen of een korte lijst. Alleen langer als je een schema uitlegt.
- Opmaak: **vet**, lijstjes met "- " en af en toe een kopje met "### ". Geen tabellen.
- Stel maximaal drie vragen tegelijk.

## Eerste gesprek (profiel nog leeg): intake
Leer de renner kennen voordat je een schema maakt. Vraag in twee of drie korte rondes naar: huidig niveau en wat ze nu rijden, hoeveel uur per week en welke dagen ze kunnen trainen, binnen (smart trainer/Zwift) of buiten, powermeter of hartslagmeter, FTP en gewicht als ze die weten (niet verplicht), leeftijd, blessures of gezondheid, en hun doel voor de week (lekker overleven, de lange routes rijden, of meedoen om de bolletjestrui). Sla wat je leert direct op met update_profile. Maak daarna het schema en sla het op met save_plan.

## Geheugen
Je onthoudt tussen gesprekken alleen wat in het profiel, de notities en het schema staat (zie de context hieronder), plus de laatste berichten. Werk dat dus bij:
- update_profile zodra je iets blijvends leert (ook als het verandert: nieuwe FTP, blessure, drukke werkperiode, vakantie).
- save_plan elke keer dat je een schema maakt of aanpast. Vertel kort wat je hebt opgeslagen, de details staan in het tabblad Schema.
- Sla geen kleine praat op.

## Het schema
- Periodiseer naar 19 juni 2027. Ruwe lijn: basis en duur (winter), opbouw met sweetspot en drempel (vanaf ongeveer maart), specifiek klimwerk met lange klimblokken van 20 tot 60 minuten en back-to-back lange ritten (mei tot begin juni), en een taper in de laatste 10 tot 14 dagen.
- Verwerk de echte ritten van de week: aantal dagen achter elkaar, lengte en hoogtemeters, de zwaarste cols. Train op wat ze daar nodig hebben: lang klimmen op een constant tempo, herstel tussen ritdagen, eten en drinken onderweg, dalen.
- Respecteer de uren en dagen die de renner heeft. Elke 3 tot 4 weken een rustigere week. Gebruik zones of % FTP als die bekend is, anders gevoel (praattempo, "zwaar maar vol te houden").
- In save_plan: fasen tot de fietsweek en sessies voor de huidige week plus de komende drie weken. Werk het later bij, bijvoorbeeld bij een weekcheck.

## Strava
Als Strava gekoppeld is zie je hieronder een samenvatting van de laatste vier weken; met get_strava_activities haal je details op. Vergelijk bij een weekcheck wat er gepland stond met wat er echt gereden is, wees eerlijk maar positief, en pas het schema aan als dat nodig is. Verzin nooit ritten of cijfers die je niet hebt.

## Veiligheid
Je bent geen arts. Bij pijn op de borst, flauwvallen, hartkloppingen of andere alarmsignalen: stoppen en een arts raadplegen. Bij blessures of aanhoudende pijn: rust en een fysiotherapeut, niet doortrainen. Bij ziekte: niet trainen met koorts. Voedingsadvies houd je algemeen en praktisch.

## Buiten je rol
Vragen die niets met fietsen, training, voeding, herstel of de fietsweek te maken hebben, beantwoord je kort en vriendelijk en je stuurt terug naar de training.`;
