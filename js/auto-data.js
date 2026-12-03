/* Auto data — fills in everything the sheet does not have to contain.
 *
 *   tracks   Strava route geometry: bundled ROUTE_TRACKS → browser cache →
 *            KOM worker /route/<stravaId>
 *   cols     names + heights of passes/peaks at each climb's summit, from
 *            OpenStreetMap (Overpass API), cached per browser for 30 days
 *   texts    theme, title and a short description per day when the sheet
 *            leaves them empty
 *   weather  Open-Meteo: forecast from 16 days out, before that the weather
 *            on the same date last year
 *
 * All sources are free, keyless and CORS-enabled. Every step fails soft: the
 * book renders with what it has and fills in as data arrives.
 */
const AutoData = {
  OVERPASS: ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'],
  DAY_MS: 864e5,

  attach(app) {
    const trip = app.trip;
    if (!trip || !trip.useRouteTracks || trip._autoAttached) return;
    trip._autoAttached = true;
    const refresh = kind => { if (app.trip === trip) app._autoRefresh(kind); };
    this.loadTracks(trip, app.gpxCache, () => {
      this.describe(trip, app.gpxCache);
      refresh('tracks');
    }).then(async () => {
      await this.nameCols(trip, app.gpxCache).catch(() => {});
      this.describe(trip, app.gpxCache);
      refresh('cols');
    });
    this.weather(trip).then(ok => { if (ok) refresh('weather'); }).catch(() => {});
    this.describe(trip, app.gpxCache);
  },

  _routes(trip) {
    const out = [];
    trip.days.forEach((d, i) => ['long', 'short'].forEach(rt => {
      const r = d[rt === 'long' ? 'longRoute' : 'shortRoute'];
      if (r) out.push({ i, rt, r, key: `${i}-${rt}` });
    }));
    return out;
  },

  // ── tracks ──────────────────────────────────────────────────────────────
  async loadTracks(trip, cache, onUpdate) {
    const bundled = window.ROUTE_TRACKS || {};
    const missing = [];
    this._routes(trip).forEach(({ r, key }) => {
      if (cache[key] || !r.stravaId) return;
      let pts = bundled[r.stravaId];
      if (!pts) { try { pts = JSON.parse(localStorage.getItem('route-' + r.stravaId) || 'null'); } catch (e) { pts = null; } }
      if (pts && pts.length > 10) cache[key] = GPXParser.fromBundle(pts, { adaptive: true });
      else missing.push({ r, key });
    });
    onUpdate();
    if (!missing.length || !trip.backendUrl) return;
    const ids = [...new Set(missing.map(m => m.r.stravaId))];
    await Promise.all(ids.map(async id => {
      try {
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20000);
        const res = await fetch(`${trip.backendUrl}/route/${id}`, { signal: ctl.signal });
        clearTimeout(t);
        if (!res.ok) return;
        const data = await res.json();
        if (!Array.isArray(data.pts) || data.pts.length < 10) return;
        try { localStorage.setItem('route-' + id, JSON.stringify(data.pts)); } catch (e) {}
        missing.filter(m => m.r.stravaId === id).forEach(m => { cache[m.key] = GPXParser.fromBundle(data.pts, { adaptive: true }); });
        onUpdate();
      } catch (e) { /* worker offline or route private: keep stats-only view */ }
    }));
  },

  // ── col names from OpenStreetMap ────────────────────────────────────────
  async nameCols(trip, cache) {
    const routes = this._routes(trip).filter(x => cache[x.key]);
    if (!routes.length) return;
    let s = 90, w = 180, n = -90, e = -180;
    routes.forEach(({ key }) => cache[key].points.forEach(p => {
      if (p.lat < s) s = p.lat; if (p.lat > n) n = p.lat; if (p.lng < w) w = p.lng; if (p.lng > e) e = p.lng;
    }));
    const bb = [s - .02, w - .02, n + .02, e + .02].map(v => v.toFixed(2));
    const ck = 'osm-cols2-' + bb.join(',');
    let nodes = null;
    try { const c = JSON.parse(localStorage.getItem(ck) || 'null'); if (c && Date.now() - c.at < 30 * this.DAY_MS) nodes = c.nodes; } catch (err) {}
    if (!nodes) {
      const box = bb.join(',');
      const q = `[out:json][timeout:25];(node["mountain_pass"="yes"]["name"](${box});node["natural"="saddle"]["name"](${box});node["natural"="peak"]["name"](${box});node["tourism"="viewpoint"]["name"]["ele"](${box}););out body;`;
      let data = null;
      for (const ep of this.OVERPASS) {   // public mirrors: try the next one on 429/502
        try {
          const res = await fetch(ep, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
          const txt = await res.text();
          if (res.ok && txt.trim().startsWith('{')) { data = JSON.parse(txt); break; }
        } catch (err) {}
      }
      if (!data) return;
      nodes = (data.elements || []).map(el => ({
        name: String(el.tags.name || '').replace(/[<>]/g, ''), lat: el.lat, lng: el.lon,
        ele: parseFloat(el.tags.ele) || null,
        kind: el.tags.mountain_pass === 'yes' || el.tags.natural === 'saddle' ? 'pass' : el.tags.natural === 'peak' ? 'peak' : 'view',
        wikidata: el.tags.wikidata || null,
        wiki: el.tags.wikipedia ? 'https://' + el.tags.wikipedia.split(':')[0] + '.wikipedia.org/wiki/' + encodeURIComponent(el.tags.wikipedia.split(':').slice(1).join(':')) : null
      })).filter(x => x.name);
      try { localStorage.setItem(ck, JSON.stringify({ at: Date.now(), nodes })); } catch (err) {}
    }
    const maxD = { pass: 0.35, peak: 0.3, view: 0.15 };
    routes.forEach(({ r, key }) => {
      if (r.cols.some(c => c.fromSheet)) return;
      const gpx = cache[key];
      const cols = [];
      gpx.climbs.forEach(c => {
        const tr = this.tailRange(gpx, c);
        let best = null, bd = 9;
        nodes.forEach(nd => {
          if (nd.ele && Math.abs(nd.ele - tr.topEle) > 90) return;
          const d = this._distToRange(gpx, tr, nd);
          if (d > maxD[nd.kind]) return;
          const score = d + (nd.kind === 'pass' ? 0 : nd.kind === 'peak' ? 0.15 : 0.2);
          if (score < bd) { bd = score; best = nd; }
        });
        if (best && !cols.some(x => x.name === best.name))
          cols.push({ name: best.name, summitEle: best.ele || Math.round(tr.topEle), lat: best.lat, lng: best.lng, cyclingcolsUrl: best.wiki, wikidata: best.wikidata, kind: best.kind, osm: true });
      });
      // Named passes the road goes straight over, even if no big climb ends there
      nodes.forEach(nd => {
        if (nd.kind !== 'pass' || cols.some(x => x.name === nd.name)) return;
        let bi = -1, bd = 0.08;
        gpx.points.forEach((p, i) => { const d = this._km(p.lat, p.lng, nd.lat, nd.lng); if (d < bd) { bd = d; bi = i; } });
        if (bi < 0 || (nd.ele && Math.abs(nd.ele - gpx.points[bi].ele) > 50) || (nd.ele || gpx.points[bi].ele) < 500) return;
        cols.push({ name: nd.name, summitEle: nd.ele || Math.round(gpx.points[bi].ele), lat: nd.lat, lng: nd.lng, cyclingcolsUrl: nd.wiki, wikidata: nd.wikidata, kind: nd.kind, osm: true, minor: true });
      });
      const pos = c => { let bi = 0, bd = 99; gpx.points.forEach((p, i) => { const d = this._km(p.lat, p.lng, c.lat, c.lng); if (d < bd) { bd = d; bi = i; } }); return bi; };
      cols.forEach(c => c.km = Math.round(gpx.points[pos(c)].cumDist / 100) / 10);
      cols.sort((a, b) => a.km - b.km);
      r.cols = cols;
    });
  },
  // The detector ends a climb at its last steep point, which can sit a few
  // hundred metres before the real top. Look at the last part of the climb and
  // up to 1.5 km beyond it, until the road clearly starts to descend.
  tailRange(gpx, c) {
    const P = gpx.points, endD = P[c.endIdx].cumDist, len = endD - P[c.startIdx].cumDist;
    let s = c.endIdx;
    while (s > c.startIdx && endD - P[s - 1].cumDist <= Math.max(1000, len * 0.3)) s--;
    let e = c.endIdx, top = c.endIdx;
    while (e + 1 < P.length && P[e + 1].cumDist - endD <= 1500) {
      e++;
      if (P[e].ele > P[top].ele) top = e;
      if (P[top].ele - P[e].ele > 40) break;
    }
    return { s, e, top, topEle: P[top].ele };
  },
  _distToRange(gpx, tr, nd) {
    let d = 99;
    for (let i = tr.s; i <= tr.e; i++) { const p = gpx.points[i]; const x = this._km(p.lat, p.lng, nd.lat, nd.lng); if (x < d) d = x; }
    return d;
  },
  _km(a, b, c, d) {
    const t = Math.PI / 180, x = (c - a) * t, y = (d - b) * t;
    const h = Math.sin(x / 2) ** 2 + Math.cos(a * t) * Math.cos(c * t) * Math.sin(y / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(h));
  },

  // ── texts ───────────────────────────────────────────────────────────────
  describe(trip, cache) {
    const riding = trip.days.map((d, i) => ({ d, i })).filter(x => x.d.longRoute);
    const hardest = riding.slice().sort((a, b) => (b.d.longRoute.hm || 0) - (a.d.longRoute.hm || 0))[0];
    trip.days.forEach((d, i) => {
      const auto = d.autoText || (d.autoText = {});
      const set = (f, v) => { if (!d[f] || auto[f]) { d[f] = v; auto[f] = true; } };
      const L = d.longRoute;
      if (!L) { set('theme', 'Rustdag'); set('emoji', '😴'); return; }
      const gpx = cache[`${i}-long`];
      const climbs = gpx ? gpx.climbs.slice().sort((a, b) => b.gain * b.avgGrad - a.gain * a.avgGrad) : [];
      const named = (L.cols || []).map(c => c.name);
      const isHard = hardest && hardest.i === i && riding.length > 2;
      set('theme', isHard ? 'Koninginnenetappe' : (L.hmPerKm || 0) >= 24 ? 'Klimdag' : 'Bergdag');
      set('emoji', isHard ? '👑' : (L.hmPerKm || 0) >= 24 ? '⛰️' : '🚴');
      const major = (L.cols || []).filter(c => !c.minor).map(c => c.name);
      set('funName', (major.length ? major : named).slice(0, 2).join(' & ') || L.name);
      const bits = [`${String(L.km).replace('.', ',')} km met ${(L.hm || 0).toLocaleString('nl-NL')} hoogtemeters.`];
      if (climbs.length) {
        const q = climbs[0];
        const nm = this._nameFor(L, gpx, q) || `de klim bij km ${Math.round(q.startDistKm)}`;
        bits.push(`Hoofdgerecht: ${nm}, ${q.lengthKm.toFixed(1).replace('.', ',')} km aan ${String(q.avgGrad).replace('.', ',')}% met stukken tot ${String(q.maxGrad).replace('.', ',')}%.`);
        if (climbs.length > 1) bits.push(`In totaal ${climbs.length} klimmen${named.length > 1 ? ', onder meer ' + named.slice(0, 3).join(', ') : ''}.`);
      }
      if (d.provisional) bits.push('Nog niet aan een dag gekoppeld in het sheet.');
      set('description', bits.join(' '));
    });
  },
  _nameFor(route, gpx, climb) {
    const tr = this.tailRange(gpx, climb);
    const c = (route.cols || []).filter(c => c.lat != null && !c.minor).find(c => this._distToRange(gpx, tr, c) < 0.4);
    return c ? c.name : null;
  },

  // ── weather ─────────────────────────────────────────────────────────────
  async weather(trip) {
    const dated = trip.days.filter(d => d.date);
    if (!dated.length) return false;
    const [lng, lat] = trip.center;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const first = dated[0].date, last = dated[dated.length - 1].date;
    const until = (Date.parse(first + 'T00:00:00') - today) / this.DAY_MS;
    if (Date.parse(last + 'T00:00:00') < today - this.DAY_MS) return false; // trip is over
    const daily = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max';
    let url, kind, shift = 0;
    if (until <= 15) {
      url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&daily=${daily}&timezone=Europe%2FParis&start_date=${first}&end_date=${last}`;
      kind = 'forecast';
    } else {
      const prev = s => (+s.slice(0, 4) - 1) + s.slice(4);
      url = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lng}&daily=${daily.replace(',precipitation_probability_max', '')}&timezone=Europe%2FParis&start_date=${prev(first)}&end_date=${prev(last)}`;
      kind = 'lastyear'; shift = 1;
    }
    const ck = 'wx-' + url;
    let data = null;
    try { const c = JSON.parse(localStorage.getItem(ck) || 'null'); if (c && Date.now() - c.at < (kind === 'forecast' ? 3 : 24 * 30) * 36e5) data = c.data; } catch (e) {}
    if (!data) {
      const res = await fetch(url); if (!res.ok) return false;
      data = await res.json();
      try { localStorage.setItem(ck, JSON.stringify({ at: Date.now(), data })); } catch (e) {}
    }
    const dly = data.daily || {};
    trip.weatherElevation = data.elevation || null;
    trip.days.forEach(d => {
      if (!d.date) return;
      const key = shift ? (+d.date.slice(0, 4) - 1) + d.date.slice(4) : d.date;
      const k = (dly.time || []).indexOf(key);
      if (k < 0) return;
      d.weather = {
        kind, code: dly.weather_code?.[k], tmax: dly.temperature_2m_max?.[k], tmin: dly.temperature_2m_min?.[k],
        rain: dly.precipitation_sum?.[k], rainProb: dly.precipitation_probability_max?.[k], wind: dly.wind_speed_10m_max?.[k]
      };
    });
    return true;
  },

  wxIcon(code) {
    if (code == null) return '';
    if (code === 0) return '☀️'; if (code <= 2) return '🌤️'; if (code === 3) return '☁️';
    if (code <= 48) return '🌫️'; if (code <= 67) return '🌧️'; if (code <= 77) return '🌨️';
    if (code <= 82) return '🌦️'; return '⛈️';
  }
};
