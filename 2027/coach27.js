/* Vogezen 2027 — personal trainer ("Coach").
 *
 * View #/trainer in the route book. Each rider picks their name, chooses a
 * 4-digit PIN once, and chats with their own coach. The coach lives in the
 * KOM worker (/coach/*) which calls Claude and keeps per-rider memory:
 * profile, notes, the training plan and the recent chat.
 *
 * Hooks used from app27.js: window.RB27 (trip data helpers) and
 * Coach27.render() / Coach27.bind() from its render().
 */
(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } },
    set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };
  const TRIP_START = '2027-06-19';
  const DAYS = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
  const DAY_LONG = { ma: 'maandag', di: 'dinsdag', wo: 'woensdag', do: 'donderdag', vr: 'vrijdag', za: 'zaterdag', zo: 'zondag' };
  const MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
  const TYPE_COLORS = {
    rust: '#6b7280', herstel: '#3ccf8e', duur: '#3fb8ff', tempo: '#ffd400', sweetspot: '#ff8a1f', drempel: '#ff5a36',
    vo2max: '#e5322d', klimmen: '#b48cff', lang: '#2fd39a', kracht: '#ff7ac8', test: '#f5a524', anders: '#8d939b'
  };
  const PROFILE_LABELS = [
    ['level', 'Niveau'], ['weekly_hours', 'Uren per week'], ['training_days', 'Trainingsdagen'], ['ftp_w', 'FTP (watt)'],
    ['weight_kg', 'Gewicht (kg)'], ['age', 'Leeftijd'], ['max_hr', 'Max hartslag'], ['equipment', 'Materiaal'],
    ['goal', 'Doel voor de week'], ['health', 'Gezondheid / blessures'], ['other', 'Overig']
  ];
  const QUICK = [
    ['Maak mijn schema', 'Maak een trainingsschema voor me richting de Vogezen.'],
    ['Wat doe ik vandaag?', 'Wat staat er vandaag op het programma en hoe pak ik het aan?'],
    ['Weekcheck', 'Weekcheck: hoe ging mijn afgelopen week ten opzichte van het schema? Pas aan waar nodig.'],
    ['Ik heb weinig tijd', 'Ik heb deze week minder tijd dan gepland. Hoe pas ik het schema aan?'],
    ['Ziek of geblesseerd', 'Ik ben ziek of heb last van een blessure. Wat moet ik doen met mijn training?'],
    ['Eten op lange ritten', 'Wat moet ik eten en drinken op een lange klimrit?']
  ];

  const C = {
    riders: null, ridersErr: null, picked: null, pin: '', pin1: null, loginErr: null, busy: false,
    session: store.get('rb27-coach'), state: null, tab: 'coach', sending: false, pending: null, err: null, loadedState: false,
    editing: false
  };
  const api = () => ((window.RB27 && RB27.S.trip && RB27.S.trip.backendUrl) || 'https://kom-sync.mennoog.workers.dev').replace(/\/$/, '');
  const active = () => location.hash.replace(/^#\/?/, '').split('/')[0] === 'trainer';

  async function call(path, body, auth = true) {
    const headers = { 'content-type': 'application/json' };
    if (auth && C.session) headers.authorization = 'Bearer ' + C.session.token;
    let r;
    try { r = await fetch(api() + path, { method: 'POST', headers, body: JSON.stringify(body || {}) }); }
    catch (e) { throw new Error(navigator.onLine ? 'De trainer is niet bereikbaar.' : 'Je bent offline. De trainer heeft internet nodig.'); }
    let data = {};
    try { data = await r.json(); } catch (e) {}
    if (r.status === 401 && auth && data.error === 'login') { logoutLocal(); throw new Error('Je sessie is verlopen. Log opnieuw in.'); }
    if (!r.ok) throw new Error(data.error || `Fout ${r.status}`);
    return data;
  }
  function logoutLocal() { C.session = null; C.state = null; C.loadedState = false; store.set('rb27-coach', null); }
  function rerender() {
    if (!active()) return;
    const panel = $('#panel'); if (!panel) return;
    const keep = panel.scrollTop, atBottom = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 80;
    panel.innerHTML = render();
    bind(panel);
    panel.scrollTop = (C.tab === 'coach' && C.session && (atBottom || C._scrollEnd)) ? panel.scrollHeight : keep;
    C._scrollEnd = false;
  }

  // ── trip summary sent along as context ─────────────────────────────────
  function tripSummary() {
    const R = window.RB27; if (!R || !R.S.trip) return null;
    const t = R.S.trip, days = t.days || [];
    const rides = [];
    days.forEach((d, i) => {
      if (!d.longRoute && !d.shortRoute) return;
      const one = rt => {
        const r = rt === 'short' ? d.shortRoute : d.longRoute; if (!r) return null;
        let climbs = [];
        try { climbs = R.climbsOf(i, rt).sort((a, b) => (b.lengthKm * b.avgGrad) - (a.lengthKm * a.avgGrad)).slice(0, 4).map(c => `${c.name} ${(+c.lengthKm).toFixed(1)} km à ${(+c.avgGrad).toFixed(1)}% (top ${Math.round(c.topEle)} m, cat ${c.cat})`); } catch (e) {}
        return { naam: r.name || '', km: Math.round(r.km || 0), hm: Math.round(r.hm || 0), klimmen: climbs };
      };
      rides.push({ dag: d.label || '', datum: d.date || '', lang: one('long'), kort: d.shortRoute && d.longRoute ? one('short') : null });
    });
    return { bestemming: t.destination || 'Vogezen', start: t.start || TRIP_START, ritten: rides };
  }

  // ── tiny markdown ──────────────────────────────────────────────────────
  function md(text) {
    const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>');
    const out = []; let list = null;
    String(text || '').split('\n').forEach(line => {
      const l = line.trimEnd();
      const li = l.match(/^\s*(?:[-•*]|\d+[.)])\s+(.*)$/);
      if (li) { if (!list) { list = []; } list.push(`<li>${inline(li[1])}</li>`); return; }
      if (list) { out.push(`<ul>${list.join('')}</ul>`); list = null; }
      const h = l.match(/^#{1,4}\s+(.*)$/);
      if (h) out.push(`<h4>${inline(h[1])}</h4>`);
      else if (l.trim()) out.push(`<p>${inline(l)}</p>`);
    });
    if (list) out.push(`<ul>${list.join('')}</ul>`);
    return out.join('');
  }

  // ── dates ──────────────────────────────────────────────────────────────
  const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const dObj = iso => new Date(iso + 'T12:00:00');
  const fmtShort = iso => { const d = dObj(iso); return `${d.getDate()} ${MONTHS[d.getMonth()]}`; };
  const daysLeft = () => Math.max(0, Math.ceil((dObj(TRIP_START) - dObj(isoToday())) / 86400e3));
  const mondayOf = iso => { const d = dObj(iso); const dow = (d.getDay() + 6) % 7; d.setDate(d.getDate() - dow); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const todayCode = () => DAYS[(new Date().getDay() + 6) % 7];

  // ── views ──────────────────────────────────────────────────────────────
  function render() {
    document.body.classList.add('coach-mode');
    if (!C.session) return renderLogin();
    if (!C.loadedState) { loadState(); }
    const s = C.state, name = (s && s.name) || C.session.name;
    const tabs = [['coach', 'Coach'], ['schema', 'Schema'], ['profiel', 'Profiel']];
    return `<div class="panel-inner coach">
      <section class="co-head">
        <div class="co-id"><i>${esc(name.slice(0, 1))}</i><div><div class="kicker">Jouw trainer</div><b>${esc(name)}</b></div></div>
        <div class="co-count"><b>${daysLeft()}</b><span>dagen tot<br>de Vogezen</span></div>
      </section>
      <nav class="co-tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" data-tab="${k}" class="${C.tab === k ? 'on' : ''}" aria-selected="${C.tab === k}">${l}</button>`).join('')}</nav>
      ${s && !s.enabled ? `<div class="notice" style="margin-bottom:14px"><b>De trainer staat nog niet aan.</b> Menno moet de API-sleutel nog in de worker zetten. Je kunt je profiel alvast invullen.</div>` : ''}
      ${C.tab === 'schema' ? renderPlan() : C.tab === 'profiel' ? renderProfile() : renderChat()}
    </div>`;
  }

  function renderLogin() {
    if (!C.riders && !C.ridersErr) loadRiders();
    const intro = `<section class="hero co-hero">
      <div class="kicker">Gierende Banden · persoonlijke coach</div>
      <h1 class="mega">Trainer</h1>
      <p class="fun">Je eigen coach richting de Vogezen. Hij kent de ritten, onthoudt wat je vertelt, maakt een schema op maat en kijkt mee in je Strava.</p>
      <div class="countdown"><b>${daysLeft()}</b><span>dagen tot het vertrek op 19 juni</span></div>
    </section>`;
    if (C.picked) {
      const r = C.picked, first = !r.hasPin;
      const title = first ? (C.pin1 ? 'Herhaal je pincode' : 'Kies een pincode') : 'Je pincode';
      return `<div class="panel-inner coach">${intro}
        <div class="pin-card">
          <button class="pin-back" data-act="back" aria-label="Terug">←</button>
          <div class="co-id big"><i>${esc(r.name.slice(0, 1))}</i><div><div class="kicker">${esc(title)}</div><b>${esc(r.name)}</b></div></div>
          ${first ? '<p class="pin-hint">4 cijfers. Hiermee log je voortaan in, ook op een ander toestel.</p>' : ''}
          <div class="pin-dots" aria-live="polite">${[0, 1, 2, 3].map(k => `<span class="${k < C.pin.length ? 'on' : ''}"></span>`).join('')}</div>
          ${C.loginErr ? `<div class="pin-err">${esc(C.loginErr)}</div>` : ''}
          <div class="pin-pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9, '', 0, '⌫'].map(k => k === '' ? '<span></span>' : `<button data-key="${k}"${C.busy ? ' disabled' : ''}>${k}</button>`).join('')}</div>
          ${!first ? '<p class="pin-hint">Pincode vergeten? Vraag Menno om hem te resetten.</p>' : ''}
        </div></div>`;
    }
    const list = C.riders ? C.riders.map(r => `<button class="rider" data-id="${esc(r.id)}"><i>${esc(r.name.slice(0, 1))}</i><span>${esc(r.name)}</span>${r.strava ? '<em title="Strava gekoppeld"></em>' : ''}</button>`).join('')
      : C.ridersErr ? `<div class="notice">${esc(C.ridersErr)} <button class="btn" data-act="retry" style="margin-top:10px">Opnieuw</button></div>`
      : '<div class="sk" style="height:120px"></div>';
    return `<div class="panel-inner coach">${intro}
      <div class="sec-title"><h2>Wie ben jij?</h2><span>kies je naam</span></div>
      <div class="riders">${list}</div></div>`;
  }

  function renderChat() {
    const s = C.state;
    const hist = s ? s.history : [];
    const msgs = hist.map(m => bubble(m.role, m.text)).join('');
    const pending = C.pending ? bubble('user', C.pending) + `<div class="bubble coach typing"><span></span><span></span><span></span></div>` : '';
    const welcome = !hist.length && !C.pending ? bubble('assistant', `Hoi ${(s && s.name) || C.session.name}! Ik ben je trainer voor de Vogezen. Nog **${daysLeft()} dagen**, dus tijd genoeg om er sterk te staan.\n\nVertel eens: wat rijd je nu zo per week, en hoeveel tijd heb je om te trainen? Dan maak ik daarna een schema dat bij je past.`) : '';
    const left = s ? Math.max(0, s.usage.limit - s.usage.today) : null;
    return `<div class="chat">${welcome}${msgs}${pending}
      ${C.err ? `<div class="pin-err">${esc(C.err)}</div>` : ''}</div>
      <div class="composer">
        <div class="quick">${QUICK.map(([l, q], k) => `<button data-q="${k}"${C.sending ? ' disabled' : ''}>${esc(l)}</button>`).join('')}</div>
        <form class="co-form" autocomplete="off">
          <textarea id="co-input" rows="1" placeholder="Vraag je trainer iets…" maxlength="4000"${C.sending ? ' disabled' : ''}>${esc(C.draft || '')}</textarea>
          <button type="submit" class="co-send" aria-label="Verstuur"${C.sending ? ' disabled' : ''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button>
        </form>
        ${left != null && left <= 5 ? `<div class="co-left">Nog ${left} berichten vandaag.</div>` : ''}
      </div>`;
  }
  const bubble = (role, text) => `<div class="bubble ${role === 'assistant' ? 'coach' : 'me'}">${role === 'assistant' ? md(text) : esc(text).replace(/\n/g, '<br>')}</div>`;

  function renderPlan() {
    const s = C.state, plan = s && s.plan;
    if (!plan) return `<div class="notice"><b>Nog geen schema.</b> Vertel je trainer wat je nu rijdt en hoeveel tijd je hebt, dan maakt hij er een. <button class="btn primary" data-goto="coach" style="margin-top:12px">Naar de coach</button></div>`;
    const tIso = isoToday(), thisMon = mondayOf(tIso), tc = todayCode();
    // phase timeline from today (or first phase) to the trip
    let timeline = '';
    const phases = (plan.phases || []).filter(p => p.from && p.to);
    if (phases.length) {
      const a = Math.min(dObj(phases[0].from), dObj(tIso)), b = dObj(TRIP_START), span = Math.max(1, b - a);
      const pos = iso => Math.max(0, Math.min(100, (dObj(iso) - a) / span * 100));
      const cols = ['#3fb8ff', '#ffd400', '#ff8a1f', '#b48cff', '#2fd39a', '#ff5a36'];
      timeline = `<div class="phase-bar">${phases.map((p, k) => `<div class="ph" style="left:${pos(p.from)}%;width:${Math.max(2, pos(p.to) - pos(p.from))}%;background:${cols[k % cols.length]}" title="${esc(p.name)}"></div>`).join('')}
        <div class="ph-now" style="left:${pos(tIso)}%"><span>nu</span></div><div class="ph-goal">🏔</div></div>
        <div class="phase-list">${phases.map((p, k) => `<div class="pl${tIso >= p.from && tIso <= p.to ? ' on' : ''}"><i style="background:${cols[k % cols.length]}"></i><div><b>${esc(p.name)}</b> <span>${fmtShort(p.from)} – ${fmtShort(p.to)}${p.hours_per_week ? ` · ${esc(p.hours_per_week)} u/week` : ''}</span><p>${esc(p.focus)}</p></div></div>`).join('')}</div>`;
    }
    const weeks = (plan.weeks || []).slice().sort((x, y) => String(x.week_start).localeCompare(String(y.week_start)))
      .filter(w => String(w.week_start) >= mondayOf(new Date(Date.now() - 7 * 86400e3).toISOString().slice(0, 10)) || (plan.weeks || []).length <= 2);
    const weekHtml = weeks.map(w => {
      const cur = w.week_start === thisMon;
      const ss = (w.sessions || []).slice().sort((x, y) => DAYS.indexOf(x.day) - DAYS.indexOf(y.day));
      const total = ss.reduce((n, x) => n + (+x.minutes || 0), 0);
      return `<article class="wk${cur ? ' cur' : ''}">
        <header><div><div class="kicker">${cur ? 'Deze week' : 'Week van ' + fmtShort(w.week_start)}</div><b>${esc(w.theme || '')}</b></div>
        <span>${w.target_hours ? `${w.target_hours} u` : total ? `${Math.round(total / 6) / 10} u` : ''}</span></header>
        ${ss.map(x => `<div class="sess${cur && x.day === tc ? ' today' : ''}">
          <div class="sd">${esc(x.day)}</div>
          <i class="st" style="background:${TYPE_COLORS[x.type] || '#8d939b'}"></i>
          <div class="sb"><b>${esc(x.title)}</b>${x.minutes ? `<span>${x.minutes >= 60 ? (x.minutes % 60 ? Math.floor(x.minutes / 60) + 'u' + String(x.minutes % 60).padStart(2, '0') : x.minutes / 60 + ' uur') : x.minutes + ' min'} · ${esc(x.type)}</span>` : `<span>${esc(x.type)}</span>`}${x.details ? `<p>${esc(x.details)}</p>` : ''}</div>
        </div>`).join('')}
      </article>`;
    }).join('');
    return `<section class="plan">
      <p class="plan-sum">${esc(plan.summary || '')}</p>
      ${timeline}
      <div class="sec-title"><h2>Weken</h2><span>bijgewerkt ${plan.savedAt ? fmtShort(plan.savedAt.slice(0, 10)) : ''}</span></div>
      ${weekHtml || '<div class="notice">Geen weken meer in het schema. Vraag je trainer om de volgende weken.</div>'}
      <div class="actions" style="margin-top:16px"><button class="btn" data-ask="Plan de komende weken verder uit.">Volgende weken plannen</button><button class="btn" data-ask="Ik wil mijn schema aanpassen.">Aanpassen</button></div>
    </section>`;
  }

  function renderProfile() {
    const s = C.state; if (!s) return '<div class="sk" style="height:160px"></div>';
    const p = s.profile || {};
    const rows = PROFILE_LABELS.map(([k, l]) => C.editing
      ? `<label class="pf"><span>${l}</span><input name="${k}" value="${esc(p[k] ?? '')}" ${['weekly_hours', 'ftp_w', 'weight_kg', 'age', 'max_hr'].includes(k) ? 'inputmode="decimal"' : ''}></label>`
      : `<div class="pf"><span>${l}</span><b>${p[k] != null && p[k] !== '' ? esc(p[k]) : '<em>—</em>'}</b></div>`).join('');
    const strava = s.strava
      ? `<div class="notice"><b>Strava gekoppeld.</b> Je trainer kijkt mee naar je echte ritten.</div>`
      : `<div class="notice"><b>Strava niet gekoppeld.</b> Koppel hem, dan ziet je trainer wat je echt rijdt. Gebruik hetzelfde Strava-account als in de rennerslijst.<div style="margin-top:10px"><a class="btn strava" href="${esc(api())}/auth/start" target="_blank" rel="noopener">Koppel met Strava</a></div></div>`;
    return `<section class="profile">
      <div class="sec-title"><h2>Wat je trainer weet</h2><span>${C.editing ? '' : '<button class="link" data-act="edit">Bewerken</button>'}</span></div>
      <form class="pf-grid" id="pf-form">${rows}${C.editing ? '<div class="actions" style="grid-column:1/-1;margin-top:6px"><button class="btn primary" type="submit">Opslaan</button><button class="btn" type="button" data-act="cancel">Annuleren</button></div>' : ''}</form>
      <div class="sec-title"><h2>Notities</h2><span>${(s.notes || []).length}</span></div>
      ${(s.notes || []).length ? `<ul class="notes">${s.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : '<p class="fun">Nog niets. Je trainer schrijft hier dingen op die hij moet onthouden.</p>'}
      <div class="sec-title"><h2>Strava</h2></div>${strava}
      <div class="sec-title"><h2>Geheugen wissen</h2></div>
      <div class="actions"><button class="btn" data-forget="chat">Gesprek</button><button class="btn" data-forget="plan">Schema</button><button class="btn" data-forget="notes">Notities</button><button class="btn danger" data-forget="all">Alles</button></div>
      <div class="actions" style="margin-top:24px"><button class="btn" data-act="logout">Uitloggen</button></div>
    </section>`;
  }

  // ── data ───────────────────────────────────────────────────────────────
  async function loadRiders() {
    try { C.riders = (await call('/coach/riders', {}, false)).riders; C.ridersErr = null; }
    catch (e) { C.ridersErr = e.message; }
    rerender();
  }
  async function loadState() {
    C.loadedState = true;
    try { C.state = await call('/coach/state'); C._scrollEnd = true; }
    catch (e) { C.err = e.message; }
    rerender();
  }
  async function send(text) {
    text = String(text || '').trim();
    if (!text || C.sending) return;
    C.sending = true; C.pending = text; C.err = null; C.draft = ''; C.tab = 'coach'; C._scrollEnd = true;
    rerender();
    try {
      const res = await call('/coach/chat', { message: text, trip: tripSummary() });
      C.state = res;
      if (res.changed && res.changed.plan) C.planFresh = true;
    } catch (e) { C.err = e.message; C.draft = text; }
    C.sending = false; C.pending = null; C._scrollEnd = true;
    rerender();
  }
  async function pressKey(k) {
    if (C.busy) return;
    C.loginErr = null;
    if (k === '⌫') C.pin = C.pin.slice(0, -1);
    else if (C.pin.length < 4) C.pin += k;
    rerender();
    if (C.pin.length < 4) return;
    const r = C.picked;
    if (!r.hasPin && !C.pin1) { C.pin1 = C.pin; C.pin = ''; setTimeout(rerender, 120); return; }
    if (!r.hasPin && C.pin1 !== C.pin) { C.loginErr = 'De pincodes zijn niet gelijk. Probeer opnieuw.'; C.pin1 = null; C.pin = ''; rerender(); return; }
    C.busy = true; rerender();
    try {
      const res = await call('/coach/login', { id: r.id, pin: C.pin }, false);
      C.session = { token: res.token, id: res.id, name: res.name };
      store.set('rb27-coach', C.session);
      C.picked = null; C.pin = ''; C.pin1 = null; C.tab = 'coach';
    } catch (e) { C.loginErr = e.message; C.pin = ''; }
    C.busy = false;
    rerender();
  }

  // ── events ─────────────────────────────────────────────────────────────
  function bind(panel) {
    $$('.rider', panel).forEach(b => b.onclick = () => { C.picked = C.riders.find(r => r.id === b.dataset.id); C.pin = ''; C.pin1 = null; C.loginErr = null; rerender(); });
    $$('.pin-pad button', panel).forEach(b => b.onclick = () => pressKey(b.dataset.key));
    $$('[data-act]', panel).forEach(b => b.onclick = async e => {
      const a = b.dataset.act;
      if (a === 'back') { C.picked = null; C.pin = ''; C.pin1 = null; }
      if (a === 'retry') { C.ridersErr = null; C.riders = null; }
      if (a === 'edit') C.editing = true;
      if (a === 'cancel') C.editing = false;
      if (a === 'logout') { try { await call('/coach/logout'); } catch (e2) {} logoutLocal(); C.riders = null; }
      rerender();
    });
    $$('.co-tabs button', panel).forEach(b => b.onclick = () => { C.tab = b.dataset.tab; C.editing = false; C._scrollEnd = C.tab === 'coach'; rerender(); });
    $$('[data-goto]', panel).forEach(b => b.onclick = () => { C.tab = b.dataset.goto; C._scrollEnd = true; rerender(); });
    $$('[data-q]', panel).forEach(b => b.onclick = () => send(QUICK[+b.dataset.q][1]));
    $$('[data-ask]', panel).forEach(b => b.onclick = () => send(b.dataset.ask));
    $$('[data-forget]', panel).forEach(b => b.onclick = async () => {
      const w = b.dataset.forget;
      if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Zeker? Tik nog eens'; setTimeout(() => { if (b.isConnected) { b.dataset.armed = ''; rerender(); } }, 3000); return; }
      try { C.state = await call('/coach/forget', { what: w }); } catch (e) { C.err = e.message; }
      rerender();
    });
    const pf = $('#pf-form', panel);
    if (pf && C.editing) pf.onsubmit = async e => {
      e.preventDefault();
      const profile = {};
      PROFILE_LABELS.forEach(([k]) => { const v = pf.elements[k].value.trim(); profile[k] = v; });
      try { C.state = await call('/coach/profile', { profile }); C.editing = false; } catch (err) { C.err = err.message; }
      rerender();
    };
    const form = $('.co-form', panel), ta = $('#co-input', panel);
    if (form && ta) {
      const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(160, ta.scrollHeight) + 'px'; };
      grow();
      ta.oninput = () => { C.draft = ta.value; grow(); };
      ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !isTouch()) { e.preventDefault(); send(ta.value); } };
      form.onsubmit = e => { e.preventDefault(); send(ta.value); };
    }
  }
  const isTouch = () => matchMedia('(pointer: coarse)').matches;

  // leave coach mode when navigating away
  addEventListener('hashchange', () => { if (!active()) document.body.classList.remove('coach-mode'); });

  window.Coach27 = { render, bind, _state: C };
})();
