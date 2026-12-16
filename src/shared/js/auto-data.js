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
import { GPXParser } from './gpx-parser.js';

export const AutoData = {
  OVERPASS: ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'],
  DAY_MS: 864e5,

  attach(app) {
    const trip = app.trip;
    if (!trip || !trip.useRouteTracks || trip._autoAttached) return;
    trip._autoAttached = true;
    const refresh = kind => { if (app.trip === trip) app._autoRefresh(kind); };
    this.locateBase(trip, app.gpxCache);
    this.loadTracks(trip, app.gpxCache, () => {
      if (this.locateBase(trip, app.gpxCache)) refresh('base');
      this.describe(trip, app.gpxCache);
      refresh('tracks');
    }).then(async () => {
      const named = () => { this.describe(trip, app.gpxCache); refresh('cols'); };
      await this.nameCols(trip, app.gpxCache, named).catch(() => {});
      this.describe(trip, app.gpxCache);
      refresh('cols');
    });
    this.weather(trip).then(ok => { if (ok) refresh('weather'); }).catch(() => {});
    this.describe(trip, app.gpxCache);
  },

  // ── where we stay ───────────────────────────────────────────────────────
  // The address in the sheet is geocoded by the GitHub Action (ROUTEBOOK_GEO
  // in osm.js). Until that has run: the spot where the routes start, if they
  // share one near the town, else the town itself. Returns true when it moved.
  locateBase(trip, cache) {
    if (!trip.address) return false;
    const prev = trip.base, key = trip.address.trim().toLowerCase();
    const g = (trip.bundled?.geo || {})[key];
    let base = g ? { lat: g[0], lng: g[1], how: 'adres' } : null;
    if (!base) {
      const town = (trip.basecamp || '').toLowerCase();
      const tn = (trip.bundled?.osm || []).find(n => n.kind === 'place' && n.name.toLowerCase() === town);
      const starts = this._routes(trip).map(x => cache && cache[x.key] && cache[x.key].points[0]).filter(Boolean);
      const shared = starts.filter(a => starts.filter(b => this._km(a.lat, a.lng, b.lat, b.lng) < 0.3).length >= Math.max(2, starts.length / 2));
      if (shared.length && (!tn || this._km(shared[0].lat, shared[0].lng, tn.lat, tn.lng) < 6)) base = { lat: shared[0].lat, lng: shared[0].lng, how: 'start' };
      else if (tn) base = { lat: tn.lat, lng: tn.lng, how: 'dorp' };
    }
    if (!base) return false;
    base.address = trip.address;
    trip.base = base;
    trip.center = [base.lng, base.lat];   // weather, sun times and the first map view
    return !prev || prev.lat !== base.lat || prev.lng !== base.lng;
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
    const bundled = trip.bundled?.tracks || {};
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
  async nameCols(trip, cache, onUpdate) {
    this._home = trip.base ? { lat: trip.base.lat, lng: trip.base.lng, street: this.street(trip.address) } : null;
    const routes = this._routes(trip).filter(x => cache[x.key]);
    if (!routes.length) return;
    let s = 90, w = 180, n = -90, e = -180;
    routes.forEach(({ key }) => cache[key].points.forEach(p => {
      if (p.lat < s) s = p.lat; if (p.lat > n) n = p.lat; if (p.lng < w) w = p.lng; if (p.lng > e) e = p.lng;
    }));
    const bb = [s - .02, w - .02, n + .02, e + .02].map(v => v.toFixed(2));
    const inBox = x => x.lat >= +bb[0] && x.lat <= +bb[2] && x.lng >= +bb[1] && x.lng <= +bb[3];
    // 1) the OSM extract bundled with the trip (refreshed by a GitHub Action): names show at once
    const bundled = (trip.bundled?.osm || []).filter(inBox);
    if (bundled.length) { this._matchCols(routes, cache, bundled); if (onUpdate) onUpdate(); }
    // 2) live Overpass for anything newer, cached for a month
    const ck = 'osm-cols4-' + bb.join(',');
    let live = null;
    try { const c = JSON.parse(localStorage.getItem(ck) || 'null'); if (c && Date.now() - c.at < 30 * this.DAY_MS) live = c.nodes; } catch (err) {}
    if (!live) {
      const box = bb.join(',');
      const q = `[out:json][timeout:25];(node["mountain_pass"="yes"]["name"](${box});node["natural"="saddle"]["name"](${box});node["natural"="peak"]["name"](${box});node["tourism"="viewpoint"]["name"]["ele"](${box});node["place"~"^(village|town|hamlet|locality|isolated_dwelling)$"]["name"](${box}););out body;`;
      for (const ep of this.OVERPASS) {   // public mirrors: try the next one on an error or a hang
        const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 15000);
        try {
          const res = await fetch(ep, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: ctl.signal });
          const txt = await res.text();
          if (res.ok && txt.trim().startsWith('{')) { live = (JSON.parse(txt).elements || []).map(el => this._osmNode(el)).filter(x => x.name); break; }
        } catch (err) {} finally { clearTimeout(t); }
      }
      if (live && live.length) { try { localStorage.setItem(ck, JSON.stringify({ at: Date.now(), nodes: live })); } catch (err) {} }
    }
    if (!live || !live.length) return;
    const seen = new Set(live.map(x => x.name + '|' + x.lat.toFixed(3) + '|' + x.lng.toFixed(3)));
    this._matchCols(routes, cache, live.concat(bundled.filter(x => !seen.has(x.name + '|' + x.lat.toFixed(3) + '|' + x.lng.toFixed(3)))));
  },

  _matchCols(routes, cache, nodes) {
    // Tiers, best first: a col or summit at the top, a summit the road passes
    // just below, a pass nearby, then a Tour-style "Côte de <place>".
    const maxD = { pass: 0.35, peak: 0.45, view: 0.15 };
    const mountain = nodes.filter(nd => nd.kind !== 'place');
    const places = nodes.filter(nd => nd.kind === 'place');
    routes.forEach(({ r, key }) => {
      if (r.cols.some(c => c.fromSheet)) return;
      const gpx = cache[key];
      const cols = [];
      const used = nd => cols.some(x => x.osmName === nd.name);
      const pick = (list, test, score) => {
        let best = null, bs = 1e9;
        list.forEach(nd => { if (used(nd)) return; const v = test(nd); if (v == null) return; const sc = score(nd, v); if (sc < bs) { bs = sc; best = nd; } });
        return best;
      };
      gpx.climbs.forEach(c => {
        const tr = this.tailRange(gpx, c), top = gpx.points[tr.top], topEle = tr.topEle;
        const dRange = nd => this._distToRange(gpx, tr, nd), dTop = nd => this._km(top.lat, top.lng, nd.lat, nd.lng);
        let best = pick(mountain, nd => {
          if (nd.ele && Math.abs(nd.ele - topEle) > 90) return null;
          const d = dRange(nd); return d <= maxD[nd.kind] ? d : null;
        }, (nd, d) => d + (nd.kind === 'pass' ? 0 : nd.kind === 'peak' ? 0.15 : 0.2));
        let via = 'top';
        if (!best) {   // the road tops out just below a summit (Ballon de Servance, Grand Ventron)
          best = pick(mountain.filter(nd => nd.kind === 'peak' && nd.ele), nd => {
            const d = dTop(nd); return d <= 1.2 && nd.ele >= topEle - 40 && nd.ele <= topEle + 180 ? d : null;
          }, (nd, d) => d + (nd.ele - topEle) / 400);
          via = 'below';
        }
        if (!best) {
          best = pick(mountain.filter(nd => nd.kind === 'pass'), nd => {
            const d = dTop(nd); return d <= 0.8 && (!nd.ele || Math.abs(nd.ele - topEle) <= 60) ? d : null;
          }, (nd, d) => d);
          via = 'near';
        }
        if (best) {
          // a summit or pass next to the road is placed at the road's top, so the climb finds it
          const at = via === 'top' ? best : top;
          cols.push({ name: best.name, osmName: best.name, summitEle: via === 'below' ? Math.round(topEle) : (best.ele || Math.round(topEle)), lat: at.lat, lng: at.lng, peakLat: best.lat, peakLng: best.lng, cyclingcolsUrl: best.wiki, wikidata: best.wikidata, kind: best.kind, via, osm: true });
          return;
        }
        // the climb up to the house: named after its street ("Chemin du Frenat" → "Côte du Frenat")
        const home = this._home;
        if (home && home.street && dTop(home) < 0.8) {
          const nm = this.cote(home.street);
          if (!cols.some(x => x.name === nm)) { cols.push({ name: nm, osmName: 'home:' + home.street, summitEle: Math.round(topEle), lat: top.lat, lng: top.lng, cyclingcolsUrl: null, kind: 'cote', via: 'home', osm: true }); return; }
        }
        // no col: name it after a hamlet at the top, else the nearest village,
        // else a named spot (lieu-dit); boundary stones are skipped
        const near = (re, km) => pick(places.filter(nd => re.test(nd.place) && !/^borne\b/i.test(nd.name)), nd => { const d = dTop(nd); return d <= km ? d : null; }, (nd, d) => d);
        const pl = near(/hamlet|isolated_dwelling/, 0.8) || near(/village|town/, 2.5) || near(/locality/, 0.6) || near(/village|town/, 5);
        if (pl) cols.push({ name: this.cote(pl.name), osmName: pl.name, summitEle: Math.round(topEle), lat: top.lat, lng: top.lng, cyclingcolsUrl: null, kind: 'cote', via: 'place', osm: true });
      });
      // Named passes the road goes straight over, even if no big climb ends there
      nodes.forEach(nd => {
        if (nd.kind !== 'pass' || cols.some(x => x.osmName === nd.name)) return;
        let bi = -1, bd = 0.08;
        gpx.points.forEach((p, i) => { const d = this._km(p.lat, p.lng, nd.lat, nd.lng); if (d < bd) { bd = d; bi = i; } });
        if (bi < 0 || (nd.ele && Math.abs(nd.ele - gpx.points[bi].ele) > 50) || (nd.ele || gpx.points[bi].ele) < 500) return;
        cols.push({ name: nd.name, summitEle: nd.ele || Math.round(gpx.points[bi].ele), lat: nd.lat, lng: nd.lng, cyclingcolsUrl: nd.wiki, wikidata: nd.wikidata, kind: nd.kind, osmName: nd.name, osm: true, minor: true });
      });
      const pos = c => { let bi = 0, bd = 99; gpx.points.forEach((p, i) => { const d = this._km(p.lat, p.lng, c.lat, c.lng); if (d < bd) { bd = d; bi = i; } }); return bi; };
      cols.forEach(c => c.km = Math.round(gpx.points[pos(c)].cumDist / 100) / 10);
      cols.sort((a, b) => a.km - b.km);
      r.cols = cols;
    });
  },
  _osmNode(el) {
    const t = el.tags || {};
    return {
      name: String(t.name || '').replace(/[<>]/g, ''), lat: el.lat, lng: el.lon,
      ele: parseFloat(t.ele) || null,
      kind: t.mountain_pass === 'yes' || t.natural === 'saddle' ? 'pass' : t.natural === 'peak' ? 'peak' : t.place ? 'place' : 'view',
      place: t.place || null,
      wikidata: t.wikidata || null,
      wiki: t.wikipedia ? 'https://' + t.wikipedia.split(':')[0] + '.wikipedia.org/wiki/' + encodeURIComponent(t.wikipedia.split(':').slice(1).join(':')) : null
    };
  },
  // "6 Bis Chem. du Frenat, 88160 …" → "Le Frenat"; null when there is no street name
  street(addr) {
    const first = String(addr || '').split(',')[0].replace(/^\s*\d+\s*(bis|ter|[a-z])?\s+/i, '').trim();
    const m = first.match(/^(?:chem\.?|chemin|rue|route|rte\.?|impasse|imp\.?|allée|all\.?|avenue|av\.?|place|pl\.?|lieu-dit|ld)\s+(.+)$/i);
    if (!m) return null;
    let rest = m[1].trim();
    const art = rest.match(/^(du|de la|des|de l['’]|de|d['’])\s*(.+)$/i);
    if (art) rest = ({ 'du': 'Le ', 'de la': 'La ', 'des': 'Les ' }[art[1].toLowerCase()] || '') + art[2];
    return rest;
  },
  // Tour-style name for a climb without a col: "Côte de Ternuay", "Côte du Thillot"
  cote(name) {
    let m = name.match(/^(Le|La|Les)\s+(.+)$/);
    if (m) return 'Côte ' + { Le: 'du ', La: 'de la ', Les: 'des ' }[m[1]] + m[2];
    m = name.match(/^L['’](.+)$/);
    if (m) return "Côte de l'" + m[1];
    return /^[AEIOUYÉÈÊÂÎÔ]/i.test(name) ? "Côte d'" + name : 'Côte de ' + name;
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
  // A route in the sheet with only a Strava link (typical for a new short
  // variant) gets its distance and climbing from the track.
  fillStats(trip, cache) {
    this._routes(trip).forEach(({ r, key }) => {
      const g = cache[key]; if (!g) return;
      if (r.km == null || r.autoKm) { r.km = Math.round(g.totalDistM / 100) / 10; r.autoKm = true; }
      if (r.hm == null || r.autoHm) { r.hm = Math.round(g.totalGain / 10) * 10; r.autoHm = true; }
      if (r.km && r.hm && (r.hmPerKm == null || r.autoKm || r.autoHm)) r.hmPerKm = Math.round(r.hm / r.km * 10) / 10;
    });
  },

  describe(trip, cache) {
    this.fillStats(trip, cache);
    const riding = trip.days.map((d, i) => ({ d, i })).filter(x => x.d.longRoute);
    const hardest = riding.slice().sort((a, b) => (b.d.longRoute.hm || 0) - (a.d.longRoute.hm || 0))[0];
    trip.days.forEach((d, i) => {
      const auto = d.autoText || (d.autoText = {});
      const set = (f, v) => { if (!d[f] || auto[f]) { d[f] = v; auto[f] = true; } };
      const L = d.longRoute;
      if (!L) { set('theme', 'Rustdag'); set('emoji', '😴'); return; }
      const gpx = cache[`${i}-long`];
      const named = (L.cols || []).map(c => c.name);
      const isHard = hardest && hardest.i === i && riding.length > 2;
      set('theme', isHard ? 'Koninginnenetappe' : (L.hmPerKm || 0) >= 24 ? 'Klimdag' : 'Bergdag');
      set('emoji', isHard ? '👑' : (L.hmPerKm || 0) >= 24 ? '⛰️' : '🚴');
      // the stage is named after its real cols; a day of only côtes keeps the route's name
      const real = (L.cols || []).filter(c => !c.minor && c.kind !== 'cote').map(c => c.name);
      set('funName', real.slice(0, 2).join(' & ') || L.name);
      const bits = this._story(L, gpx);
      if (d.provisional) bits.push('Nog niet aan een dag gekoppeld in het sheet.');
      set('description', bits.join(' '));
      d.descriptionShort = d.shortRoute ? this._story(d.shortRoute, cache[`${i}-short`]).join(' ') : null;
    });
  },
  _story(R, gpx) {
    const climbs = gpx ? gpx.climbs.slice().sort((a, b) => b.gain * b.avgGrad - a.gain * a.avgGrad) : [];
    const named = (R.cols || []).map(c => c.name);
    const bits = [R.km != null ? `${String(R.km).replace('.', ',')} km met ${(R.hm || 0).toLocaleString('nl-NL')} hoogtemeters.` : ''];
    if (climbs.length) {
      const q = climbs[0];
      const nm = this._nameFor(R, gpx, q) || `de klim bij km ${Math.round(q.startDistKm)}`;
      bits.push(`Hoofdgerecht: ${nm}, ${q.lengthKm.toFixed(1).replace('.', ',')} km aan ${String(q.avgGrad).replace('.', ',')}% met stukken tot ${String(q.maxGrad).replace('.', ',')}%.`);
      if (climbs.length > 1) bits.push(`In totaal ${climbs.length} klimmen${named.length > 1 ? ', onder meer ' + named.slice(0, 3).join(', ') : ''}.`);
    }
    return bits.filter(Boolean);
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
