/* Vogezen 2027 — immersive route book.
 *
 * Data comes from the planning sheet (SheetSource) and public sources
 * (AutoData: route tracks, OSM col names, Open-Meteo). This file adds:
 *   - a custom 3D terrain map (OpenFreeMap vectors + AWS terrain, optional
 *     Sentinel-2 imagery) that stays in view behind everything
 *   - week view: hero, countdown, week profile strip, stage cards
 *   - stage view: scroll through the stage; the camera follows each climb
 *   - flyover: the camera rides the route with race-style title cards
 *   - Wikipedia photo + intro per col, wind along the route, sun times,
 *     passing times
 */
(() => {
  'use strict';

  // ── helpers ─────────────────────────────────────────────────────────────
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nl = n => Math.round(n || 0).toLocaleString('nl-NL');
  const dec = (n, d = 1) => (+n || 0).toLocaleString('nl-NL', { minimumFractionDigits: d, maximumFractionDigits: d });
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isMobile = () => innerWidth <= 820;

  const DAY_COLORS = ['#ffd400', '#3fb8ff', '#ff5a36', '#b48cff', '#2fd39a', '#ff7ac8', '#f5a524'];
  const CAT_COLORS = { HC: '#a855f7', 1: '#ef4444', 2: '#f97316', 3: '#d4a106', 4: '#22a35a' };
  const DAY_SHORT = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];
  const MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
  const WIND_DIRS = ['N', 'NO', 'O', 'ZO', 'Z', 'ZW', 'W', 'NW'];

  const gradeColor = g => g < -2 ? '#7d93b2' : g < 3 ? '#3ccf8e' : g < 6 ? '#ffd400' : g < 9 ? '#ff8a1f' : g < 12 ? '#ff3b30' : '#c0176b';
  const categorize = c => {
    if (!c || !c.lengthKm || !c.avgGrad) return null;
    const s = c.lengthKm * c.avgGrad * c.avgGrad;
    return s >= 900 ? 'HC' : s >= 500 ? '1' : s >= 250 ? '2' : s >= 100 ? '3' : s >= 30 ? '4' : null;
  };
  const catBadge = cat => cat ? `<span class="cat cat-${cat}">${cat}</span>` : '';
  const fmtClock = m => { m = Math.round(m); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(((m % 60) + 60) % 60).padStart(2, '0')}`; };
  const fmtDur = h => `${Math.floor(h)}u${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;
  const dateObj = iso => new Date(iso + 'T12:00:00');
  const fmtDate = iso => { const d = dateObj(iso); return `${DAY_SHORT[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`; };
  const haversine = (a, b, c, d) => AutoData._km(a, b, c, d);
  const bearing = (a, b) => {
    const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
    const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
    return (deg(Math.atan2(y, x)) + 360) % 360;
  };

  // ── state ───────────────────────────────────────────────────────────────
  const S = {
    trip: null, gpx: {}, map: null, styleReady: false,
    view: null, day: null, rt: 'long',
    imagery: store.get('rb27-imagery') === true,
    markers: [], hover: null, hi: null,
    orbit: null, fly: null, chObs: null, activeCh: null,
    wiki: {}, wind: {}, renderedKey: null
  };
  const shim = { get trip() { return S.trip; }, gpxCache: S.gpx, _autoRefresh: kind => onData(kind) };

  const days = () => (S.trip ? S.trip.days : []);
  const routeOf = (i, rt = S.rt) => { const d = days()[i]; if (!d) return null; return (rt === 'short' && d.shortRoute) ? d.shortRoute : (d.longRoute || d.shortRoute); };
  const keyOf = (i, rt = S.rt) => { const d = days()[i]; if (!d) return null; return `${i}-${(rt === 'short' && d.shortRoute) || !d.longRoute ? 'short' : 'long'}`; };
  const gpxOf = (i, rt = S.rt) => (i == null ? null : S.gpx[keyOf(i, rt)] || null);
  const riding = () => days().map((d, i) => ({ d, i })).filter(x => x.d.longRoute || x.d.shortRoute);
  const stageNo = i => riding().findIndex(x => x.i === i) + 1;
  const colorOf = i => DAY_COLORS[i % DAY_COLORS.length];

  // climbs of a route with category, matched col and display name
  function climbsOf(i, rt = S.rt) {
    const gpx = gpxOf(i, rt), r = routeOf(i, rt);
    if (!gpx || !r) return [];
    const cols = (r.cols || []).filter(c => c.lat != null);
    return gpx.climbs.map((c, n) => {
      const cat = categorize(c);
      const tr = AutoData.tailRange(gpx, c);
      let col = null, bd = 9;
      cols.forEach(cl => {
        const d = AutoData._distToRange(gpx, tr, cl);
        const lim = cl.minor ? 0.12 : 0.4;
        const score = d + (cl.minor ? 0.2 : 0);
        if (d < lim && score < bd) { bd = score; col = cl; }
      });
      const fromSheet = (r.cols || []).find(cl => cl.fromSheet && cl.summitEle && Math.abs(cl.summitEle - c.endEle) < 60);
      col = col || fromSheet || null;
      const top = gpx.points[c.endIdx];
      return { ...c, n, cat, col, name: col ? col.name : `Klim bij km ${Math.round(c.startDistKm)}`, named: !!col, top, topEle: col && col.summitEle ? col.summitEle : c.endEle };
    }).filter(c => c.cat);
  }

  function pointAt(gpx, dM) {
    const P = gpx.points; dM = clamp(dM, 0, gpx.totalDistM);
    let lo = 0, hi = P.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (P[m].cumDist < dM) lo = m; else hi = m; }
    const a = P[lo], b = P[hi], t = b.cumDist > a.cumDist ? (dM - a.cumDist) / (b.cumDist - a.cumDist) : 0;
    return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t, ele: a.ele + (b.ele - a.ele) * t, idx: lo, cumDist: dM };
  }
  function segments(gpx, stepM = 250) {
    const P = gpx.points, out = [];
    let i0 = 0;
    for (let i = 1; i < P.length; i++) {
      if (P[i].cumDist - P[i0].cumDist >= stepM || i === P.length - 1) {
        const d = P[i].cumDist - P[i0].cumDist;
        out.push({ i0, i1: i, d0: P[i0].cumDist, d1: P[i].cumDist, e0: P[i0].ele, e1: P[i].ele, g: d > 0 ? (P[i].ele - P[i0].ele) / d * 100 : 0 });
        i0 = i;
      }
    }
    return out;
  }
  const paces = () => RaceStyle.PACES;
  const hoursCache = new WeakMap();
  function hoursOf(gpx, k = 1) {
    let h = hoursCache.get(gpx);
    if (!h) { h = paces().map(p => RaceStyle._hours(gpx, p)); hoursCache.set(gpx, h); }
    return h[k];
  }
  const startMin = () => RaceStyle._startMinutes(S.trip && S.trip.startTime);

  // ── map style ───────────────────────────────────────────────────────────
  const theme = () => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  function buildStyle() {
    const dark = theme() === 'dark', sat = S.imagery;
    const c = dark
      ? { bg: '#0e1116', water: '#0d2433', wood: '#132019', road: '#3a414b', roadMinor: '#252a31', label: '#d3d6da', halo: '#0e1116', shadow: '#000000', light: '#3d4652', accent: '#151a20', sky: '#0b1220', horizon: '#2b3d55', fog: '#0e1116' }
      : { bg: '#ece5d6', water: '#b5d0de', wood: '#d3dbc0', road: '#ffffff', roadMinor: '#f6f1e7', label: '#3a3833', halo: '#ece5d6', shadow: '#5d5244', light: '#ffffff', accent: '#d9cfbd', sky: '#a7cdee', horizon: '#eef1f3', fog: '#ece5d6' };
    const font = ['Noto Sans Regular'], fontB = ['Noto Sans Bold'], fontI = ['Noto Sans Italic'];
    const layers = [{ id: 'bg', type: 'background', paint: { 'background-color': c.bg } }];
    if (sat) {
      layers.push({ id: 's2', type: 'raster', source: 's2', paint: { 'raster-saturation': -0.1, 'raster-contrast': 0.08, 'raster-brightness-max': dark ? 0.85 : 1 } });
    } else {
      layers.push(
        { id: 'wood', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'wood'], paint: { 'fill-color': c.wood, 'fill-opacity': 0.8 } },
        { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': c.water } },
        { id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway', minzoom: 10, paint: { 'line-color': c.water, 'line-width': 1 } }
      );
    }
    layers.push({ id: 'hillshade', type: 'hillshade', source: 'dem-shade', paint: { 'hillshade-exaggeration': sat ? 0.18 : (dark ? 0.62 : 0.55), 'hillshade-shadow-color': c.shadow, 'hillshade-highlight-color': c.light, 'hillshade-accent-color': c.accent, 'hillshade-illumination-direction': 315 } });
    if (!sat) {
      layers.push(
        { id: 'road-minor', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 11, filter: ['in', ['get', 'class'], ['literal', ['minor', 'service', 'track']]], paint: { 'line-color': c.roadMinor, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.4, 15, 2] } },
        { id: 'road-mid', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 9, filter: ['in', ['get', 'class'], ['literal', ['secondary', 'tertiary']]], paint: { 'line-color': c.road, 'line-opacity': 0.75, 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.5, 15, 3] } },
        { id: 'road-major', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary']]], paint: { 'line-color': c.road, 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.6, 15, 4] } }
      );
    }
    layers.push(
      { id: 'peaks', type: 'symbol', source: 'omt', 'source-layer': 'mountain_peak', minzoom: 11, filter: ['has', 'ele'],
        layout: { 'text-field': ['concat', ['get', 'name'], '\n', ['to-string', ['get', 'ele']], ' m'], 'text-font': fontI, 'text-size': 10.5, 'text-offset': [0, 0.6], 'text-anchor': 'top', 'icon-allow-overlap': false },
        paint: { 'text-color': sat ? '#fff' : c.label, 'text-halo-color': sat ? 'rgba(0,0,0,.7)' : c.halo, 'text-halo-width': 1.4, 'text-opacity': 0.85 } },
      { id: 'places', type: 'symbol', source: 'omt', 'source-layer': 'place', filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'village']]],
        layout: { 'text-field': ['get', 'name'], 'text-font': ['match', ['get', 'class'], 'village', ['literal', font], ['literal', fontB]], 'text-size': ['match', ['get', 'class'], 'city', 14, 'town', 12.5, 11], 'text-transform': 'none', 'text-max-width': 8 },
        paint: { 'text-color': sat ? '#fff' : c.label, 'text-halo-color': sat ? 'rgba(0,0,0,.75)' : c.halo, 'text-halo-width': 1.6 } }
    );
    const dem = { type: 'raster-dem', tiles: ['https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png'], tileSize: 256, encoding: 'terrarium', maxzoom: 14, attribution: 'Terrein: <a href="https://registry.opendata.aws/terrain-tiles/">AWS Terrain Tiles</a>' };
    return {
      version: 8,
      glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
      sources: {
        omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
        dem: dem,
        'dem-shade': (({ attribution, ...rest }) => rest)(dem),
        s2: { type: 'raster', tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg'], tileSize: 256, maxzoom: 15, attribution: '<a href="https://s2maps.eu">Sentinel-2 cloudless</a> by EOX (Copernicus Sentinel data 2020)' }
      },
      sky: { 'sky-color': c.sky, 'horizon-color': c.horizon, 'fog-color': c.fog, 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.75, 'atmosphere-blend': 0.6 },
      layers
    };
  }

  function initMap() {
    const cfg = (window.ROUTEBOOK_SOURCES || []).find(s => s.year === 2027) || {};
    S.map = new maplibregl.Map({
      container: 'map', style: buildStyle(), center: cfg.center || [6.92, 47.92], zoom: 9.3, pitch: 52, bearing: -16,
      maxPitch: 78, attributionControl: { compact: true }, fadeDuration: 200
    });
    S.map.on('style.load', () => {
      S.map.setTerrain({ source: 'dem', exaggeration: 1.4 });
      S.styleReady = true;
      addDataLayers();
      applyView(false);
    });
    ['mousedown', 'touchstart', 'wheel', 'dragstart'].forEach(ev => S.map.on(ev, () => stopOrbit()));
    S.map.on('error', e => { if (window.RB27_DEBUG) console.warn('map', e.error && e.error.message); }); // tile hiccups are not fatal
  }

  function addDataLayers() {
    const m = S.map;
    m.addSource('routes', { type: 'geojson', data: routesFC() });
    m.addLayer({ id: 'routes-glow', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 12, 'line-blur': 8, 'line-opacity': 0.35 } });
    m.addLayer({ id: 'routes-casing', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': theme() === 'dark' ? '#000' : '#fff', 'line-width': 5.5, 'line-opacity': 0.55 } });
    m.addLayer({ id: 'routes-line', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 3.2 } });
    // the other variant of the day (long vs short), dashed under the stage line
    m.addSource('alt', { type: 'geojson', data: emptyFC() });
    m.addLayer({ id: 'alt-line', type: 'line', source: 'alt', layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': theme() === 'dark' ? '#ffffff' : '#141209', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 2, 14, 4], 'line-opacity': 0.55, 'line-dasharray': [1.5, 1.5] } });
    m.addSource('stage', { type: 'geojson', lineMetrics: true, data: emptyFC() });
    m.addLayer({ id: 'stage-casing', type: 'line', source: 'stage', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': theme() === 'dark' ? '#05070a' : '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 5, 14, 11] } });
    m.addLayer({ id: 'stage-line', type: 'line', source: 'stage', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 3, 14, 7], 'line-color': '#ffd400' } });
    m.addSource('trail', { type: 'geojson', data: emptyFC() });
    m.addLayer({ id: 'trail', type: 'line', source: 'trail', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 2, 14, 4], 'line-opacity': 0.9 } });
    m.on('mousemove', 'routes-line', e => { if (S.view === 'week' && e.features[0]) spotlight(e.features[0].properties.i); m.getCanvas().style.cursor = 'pointer'; });
    m.on('mouseleave', 'routes-line', () => { if (S.view === 'week') spotlight(null); m.getCanvas().style.cursor = ''; });
    m.on('click', 'routes-line', e => { if (S.view === 'week' && e.features[0]) location.hash = `#/etappe/${stageNo(e.features[0].properties.i)}`; });
  }
  const emptyFC = () => ({ type: 'FeatureCollection', features: [] });
  function lineCoords(gpx, max = 700) {
    const P = gpx.points, step = Math.max(1, Math.floor(P.length / max)), out = [];
    for (let k = 0; k < P.length; k += step) out.push([P[k].lng, P[k].lat]);
    const last = P[P.length - 1]; out.push([last.lng, last.lat]);
    return out;
  }
  function routesFC() {
    return { type: 'FeatureCollection', features: riding().filter(x => gpxOf(x.i, 'long')).map(({ i }) => ({ type: 'Feature', properties: { i, color: colorOf(i) }, geometry: { type: 'LineString', coordinates: lineCoords(gpxOf(i, 'long')) } })) };
  }
  function stageFC(i) {
    const gpx = gpxOf(i); if (!gpx) return emptyFC();
    return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: gpx.points.map(p => [p.lng, p.lat]) } }] };
  }
  function gradientExpr(gpx) {
    const segs = segments(gpx, 300), total = gpx.totalDistM;
    const expr = ['step', ['line-progress'], gradeColor(segs[0] ? segs[0].g : 0)];
    let last = 0;
    segs.slice(1).forEach(s => { const p = s.d0 / total; if (p > last + 1e-6 && p < 1) { expr.push(p, gradeColor(s.g)); last = p; } });
    return expr;
  }
  function setSrc(id, data) { const s = S.map && S.styleReady && S.map.getSource(id); if (s) s.setData(data); }

  // ── camera ──────────────────────────────────────────────────────────────
  const panelW = () => isMobile() ? 0 : ($('#panel').getBoundingClientRect().width || 468);
  function pad(extraBottom = 0) {
    if (isMobile()) return { top: 70, bottom: 30 + extraBottom, left: 24, right: 24 };
    return { top: 90, bottom: 60 + extraBottom, left: panelW() + 50, right: 70 };
  }
  function boundsOf(gpxList) {
    const b = new maplibregl.LngLatBounds();
    gpxList.forEach(g => g.points.forEach((p, k) => { if (k % 4 === 0) b.extend([p.lng, p.lat]); }));
    return b;
  }
  function fitWeek(animate = true) {
    const list = riding().map(x => gpxOf(x.i, 'long')).filter(Boolean);
    if (!list.length || !S.map) return;
    S.map.fitBounds(boundsOf(list), { padding: pad(), pitch: 54, bearing: -14, duration: animate && !reduceMotion ? 2200 : 0, maxZoom: 11.5 });
    S.map.once('moveend', () => { if (S.view === 'week') startOrbit(); });
  }
  function fitStage(i, bearingDeg = -18) {
    const gpx = gpxOf(i); if (!gpx || !S.map) return;
    S.map.fitBounds(boundsOf([gpx]), { padding: pad(isMobile() ? 100 : 180), pitch: 56, bearing: bearingDeg, duration: reduceMotion ? 0 : 2000, maxZoom: 12.6 });
  }
  function flyToClimb(c) {
    const gpx = gpxOf(S.day); if (!gpx || !S.map) return;
    const a = gpx.points[c.startIdx], b = gpx.points[c.endIdx];
    const mid = pointAt(gpx, (a.cumDist + b.cumDist) / 2 + (b.cumDist - a.cumDist) * 0.1);
    const len = c.lengthKm;
    S.map.flyTo({ center: [mid.lng, mid.lat], zoom: clamp(14.6 - Math.log2(Math.max(1, len)) * 0.75, 11.6, 14), pitch: 66, bearing: northish(bearing(a, b) - 10), padding: pad(isMobile() ? 100 : 180), duration: reduceMotion ? 0 : 2600, essential: true, curve: 1.3 });
  }
  // keep north roughly up: any camera angle is limited to ±35° from north
  const northish = b => clamp(((b + 540) % 360) - 180, -35, 35);
  function startOrbit() {
    if (reduceMotion || S.orbit || S.view !== 'week' || !S.map) return;
    // sway slowly between two angles around north instead of turning all the way round
    const mid = -8, amp = 22, period = 48000;
    const b0 = ((S.map.getBearing() + 540) % 360) - 180;
    let phase = Math.asin(clamp((b0 - mid) / amp, -1, 1)), last = null;
    const step = ts => {
      if (!S.orbit) return;
      if (last != null) { phase += (ts - last) / period * 2 * Math.PI; S.map.setBearing(mid + amp * Math.sin(phase)); }
      last = ts; S.orbit = requestAnimationFrame(step);
    };
    S.orbit = requestAnimationFrame(step);
  }
  function stopOrbit() { if (S.orbit) cancelAnimationFrame(S.orbit); S.orbit = null; }

  // ── markers ─────────────────────────────────────────────────────────────
  function clearMarkers() { S.markers.forEach(m => m.remove()); S.markers = []; }
  function addMarker(el, lngLat, anchor = 'bottom') {
    const m = new maplibregl.Marker({ element: el, anchor }).setLngLat(lngLat).addTo(S.map);
    S.markers.push(m); return m;
  }
  // the house we stay in, from the address in the sheet
  function homeMarker() {
    const b = S.trip && S.trip.base; if (!b) return;
    const el = document.createElement('div'); el.className = 'mk-wrap mk-homew';
    el.innerHTML = `<div class="mk-home" title="${esc(b.address || 'Ons huis')}"><span class="ico">🏠</span><span class="lab">Huis</span></div>`;
    addMarker(el, [b.lng, b.lat], 'bottom');
  }
  const nearHome = (p, km = 1) => { const b = S.trip && S.trip.base; return !!(b && p && haversine(b.lat, b.lng, p.lat, p.lng) < km); };
  function weekMarkers() {
    clearMarkers();
    homeMarker();
    riding().forEach(({ i }) => {
      const gpx = gpxOf(i, 'long'); if (!gpx) return;
      let top = gpx.points[0]; gpx.points.forEach(p => { if (p.ele > top.ele) top = p; });
      const el = document.createElement('button');
      el.className = 'mk-wrap'; el.dataset.n = stageNo(i);
      el.innerHTML = `<span class="mk-num" style="--c:${colorOf(i)}">${stageNo(i)}</span>`;
      el.setAttribute('aria-label', `Etappe ${stageNo(i)}`);
      el.onmouseenter = () => spotlight(i); el.onmouseleave = () => spotlight(null);
      el.onclick = () => { location.hash = `#/etappe/${stageNo(i)}`; };
      addMarker(el, [top.lng, top.lat], 'center');
    });
  }
  function stageMarkers(i) {
    clearMarkers();
    const gpx = gpxOf(i); if (!gpx) return;
    homeMarker();
    const p0 = gpx.points[0];
    if (!nearHome(p0, 0.4)) { const st = document.createElement('div'); st.className = 'mk-start'; st.title = 'Start'; addMarker(st, [p0.lng, p0.lat], 'center'); }
    climbsOf(i).forEach((c, k) => {
      const el = document.createElement('div');
      el.className = 'mk-wrap mk-colw'; el.dataset.ch = 'c' + k;
      el.innerHTML = `<div class="mk-col${c.named ? '' : ' compact'}" style="animation-delay:${k * 90}ms"><div class="lab">${catBadge(c.cat)}${c.named ? esc(c.name) + ' ' : ''}<small>${nl(c.topEle)} m</small></div><div class="stem"></div></div>`;
      el.onclick = () => scrollToChapter('c' + k);
      addMarker(el, [c.top.lng, c.top.lat]);
    });
    const r = routeOf(i);
    (r.stops || []).forEach(s => {
      const p = pointAt(gpx, s.km * 1000);
      const el = document.createElement('div'); el.className = 'mk-stop';
      el.textContent = /lunch|eten/.test(s.type || '') ? '🍽️' : '☕'; el.title = s.name || s.type || 'Stop';
      addMarker(el, [p.lng, p.lat]);
    });
  }
  function spotlight(i) {
    if (S.hi === i) return; S.hi = i;
    $$('.stage-card, .strip-cell').forEach(el => el.classList.toggle('hi', i != null && +el.dataset.i === i));
    $$('.mk-wrap[data-n]').forEach(el => el.firstElementChild.classList.toggle('hi', i != null && +el.dataset.n === stageNo(i)));
    if (!S.styleReady || S.view !== 'week') return;
    const op = i == null ? 0.95 : ['case', ['==', ['get', 'i'], i], 1, 0.16];
    S.map.setPaintProperty('routes-line', 'line-opacity', op);
    S.map.setPaintProperty('routes-glow', 'line-opacity', i == null ? 0.35 : ['case', ['==', ['get', 'i'], i], 0.7, 0.05]);
    S.map.setPaintProperty('routes-casing', 'line-opacity', i == null ? 0.55 : ['case', ['==', ['get', 'i'], i], 0.7, 0.12]);
  }

  // ── view switching ──────────────────────────────────────────────────────
  function parseHash() {
    const h = location.hash.replace(/^#\/?/, '').split('/');
    if (h[0] === 'etappe') {
      const n = +h[1] || 1, x = riding()[n - 1];
      return { view: 'stage', day: x ? x.i : (riding()[0] || {}).i, rt: h[2] === 'kort' ? 'short' : 'long' };
    }
    if (h[0] === 'klassement') return { view: 'kom' };
    if (h[0] === 'trainer') return { view: 'trainer' };
    return { view: 'week' };
  }
  function route() {
    if (!S.trip) return;
    if (S.fly) stopFly(false);
    const r = parseHash();
    const changed = r.view !== S.view || r.day !== S.day || (r.rt || 'long') !== S.rt;
    S.view = r.view; S.day = r.day ?? null; S.rt = r.rt || 'long';
    if (S.view === 'stage' && S.day == null) { S.view = 'week'; }
    render(changed);
    applyView(changed);
  }
  function render(resetScroll) {
    const panel = $('#panel');
    const keep = panel.scrollTop;
    if (S.view === 'week') panel.innerHTML = renderWeek();
    else if (S.view === 'stage') panel.innerHTML = renderStage(S.day);
    else if (S.view === 'trainer' && window.Coach27) panel.innerHTML = Coach27.render();
    else panel.innerHTML = renderKom();
    document.body.classList.toggle('coach-mode', S.view === 'trainer');
    panel.scrollTop = resetScroll ? 0 : keep;
    $('#nav-week').classList.toggle('on', S.view === 'week');
    $('#nav-kom').classList.toggle('on', S.view === 'kom');
    $('#nav-coach').classList.toggle('on', S.view === 'trainer');
    if (S.view === 'trainer') { if (window.Coach27) { Coach27.bind(panel); if (resetScroll && Coach27._state.tab === 'coach') panel.scrollTop = panel.scrollHeight; } }
    else bindPanel();
    if (S.view === 'week') bindAppCard();
    document.title = S.view === 'trainer' ? 'Trainer · Vogezen 2027' : S.view === 'stage' ? `Etappe ${stageNo(S.day)} · ${days()[S.day].funName || ''} · Vogezen 2027` : 'Vogezen 2027 · Fietsweek';
  }
  function applyView(moveCamera) {
    if (!S.map || !S.styleReady || !S.trip) return;
    const m = S.map, week = S.view !== 'stage';
    setSrc('routes', routesFC());
    m.setLayoutProperty('stage-casing', 'visibility', week ? 'none' : 'visible');
    m.setLayoutProperty('stage-line', 'visibility', week ? 'none' : 'visible');
    S.hi = undefined; spotlight(null);
    if (week) {
      setSrc('stage', emptyFC());
      setSrc('alt', emptyFC());
      ['routes-line', 'routes-glow', 'routes-casing'].forEach(id => m.setLayoutProperty(id, 'visibility', 'visible'));
      weekMarkers();
      $('#dock').hidden = true;
      if (moveCamera) fitWeek();
    } else {
      stopOrbit();
      const gpx = gpxOf(S.day);
      m.setPaintProperty('routes-line', 'line-opacity', ['case', ['==', ['get', 'i'], S.day], 0, 0.14]);
      m.setPaintProperty('routes-glow', 'line-opacity', 0);
      m.setPaintProperty('routes-casing', 'line-opacity', 0);
      setSrc('stage', stageFC(S.day));
      const dd = days()[S.day], altG = dd.longRoute && dd.shortRoute ? S.gpx[`${S.day}-${S.rt === 'short' ? 'long' : 'short'}`] : null;
      setSrc('alt', altG ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: altG.points.map(p => [p.lng, p.lat]) } }] } : emptyFC());
      if (gpx) m.setPaintProperty('stage-line', 'line-gradient', gradientExpr(gpx));
      stageMarkers(S.day);
      renderDock();
      if (moveCamera) fitStage(S.day);
    }
  }

  // ── data refresh from AutoData ──────────────────────────────────────────
  function onData(kind) {
    if (!S.view) return;
    if (kind === 'weather') { refreshConditions(); return; }
    if (S.view === 'trainer') { applyView(false); return; } // don't redraw the chat while typing
    render(false);
    applyView(kind === 'tracks' && !S._fittedOnce);
    if (kind === 'tracks') S._fittedOnce = true;
  }

  // ── week view ───────────────────────────────────────────────────────────
  function difficulty() {
    const sc = riding().map(({ i }) => { const r = routeOf(i, 'long'); return { i, s: (r.hm || 0) + (r.km || 0) * 8 }; });
    const max = Math.max(1, ...sc.map(x => x.s));
    const out = {}; sc.forEach(x => out[x.i] = clamp(Math.round(x.s / max * 5), 1, 5));
    return out;
  }
  const meter = (n, c) => `<span class="meter" style="--c:${c}" aria-label="Zwaarte ${n} van 5">${[1, 2, 3, 4, 5].map(k => `<i class="${k <= n ? 'on' : ''}"></i>`).join('')}</span>`;
  function miniProfile(gpx, color, w = 300, h = 38, maxEle, minEle, maxKm) {
    if (!gpx) return `<svg class="sc-profile" viewBox="0 0 ${w} ${h}"></svg>`;
    const P = gpx.points, step = Math.max(1, Math.floor(P.length / 140));
    const lo = minEle ?? Math.min(...P.map(p => p.ele)), hi = maxEle ?? Math.max(...P.map(p => p.ele));
    const kmMax = maxKm || gpx.totalDistM / 1000;
    const x = p => p.cumDist / 1000 / kmMax * w, y = p => h - 2 - (p.ele - lo) / Math.max(1, hi - lo) * (h - 6);
    let d = ''; for (let k = 0; k < P.length; k += step) d += `${k ? 'L' : 'M'}${x(P[k]).toFixed(1)} ${y(P[k]).toFixed(1)}`;
    d += `L${x(P[P.length - 1]).toFixed(1)} ${y(P[P.length - 1]).toFixed(1)}`;
    const id = 'g' + Math.random().toString(36).slice(2, 8);
    return `<svg class="sc-profile" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".55"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
      <path d="${d}L${x(P[P.length - 1]).toFixed(1)} ${h}L0 ${h}Z" fill="url(#${id})"/><path d="${d}" fill="none" stroke="${color}" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>`;
  }
  function weekStats() {
    let km = 0, hm = 0, cols = 0, roof = null;
    riding().forEach(({ i }) => {
      const r = routeOf(i, 'long'); km += r.km || 0; hm += r.hm || 0;
      climbsOf(i, 'long').forEach(c => { cols++; if (!roof || c.topEle > roof.topEle) roof = c; });
    });
    return { km, hm, cols, roof };
  }
  function renderWeek() {
    const t = S.trip, ride = riding(), st = weekStats(), diff = difficulty();
    const place = (t.destination || 'Vogezen').split(',')[0];
    const first = days()[0], last = days()[days().length - 1];
    let dates = 'Zomer 2027', count = '';
    if (first && first.date) {
      const a = dateObj(first.date), b = dateObj(t.end || last.date);
      dates = `${a.getDate()}${a.getMonth() !== b.getMonth() ? ' ' + MONTHS[a.getMonth()] : ''} – ${b.getDate()} ${MONTHS[b.getMonth()]} ${b.getFullYear()}`;
      const dd = Math.ceil((a - new Date()) / 864e5);
      if (dd > 0) count = `<div class="countdown"><b>${nl(dd)}</b><span>dagen tot we vertrekken${t.startEstimated ? ', als het weer de derde week van juli wordt' : ''}</span></div>`;
      else if (dd > -7) count = `<div class="countdown"><b>Nu</b><span>we zijn onderweg</span></div>`;
    }
    const fun = st.hm >= 4000 ? `${nl(st.hm)} hoogtemeters is <b>${nl(st.hm / 8849 * 100)}% van de Mount Everest</b>.` : `${nl(st.hm)} hoogtemeters is <b>${nl(st.hm / 330)}× de Eiffeltoren</b>.`;
    const all = ride.map(x => gpxOf(x.i, 'long')).filter(Boolean);
    const maxEle = all.length ? Math.max(...all.map(g => Math.max(...g.points.map(p => p.ele)))) : 0;
    const minEle = all.length ? Math.min(...all.map(g => Math.min(...g.points.map(p => p.ele)))) : 0;
    const maxKm = all.length ? Math.max(...all.map(g => g.totalDistM / 1000)) : 0;
    const strip = days().map((d, i) => {
      const lab = d.short || String(d.label).slice(0, 2);
      if (!(d.longRoute || d.shortRoute)) return `<div class="strip-cell rest" title="Rustdag"><div class="d">${esc(lab)}</div><div class="m" style="margin-top:16px">rust</div></div>`;
      const r = routeOf(i, 'long');
      return `<a class="strip-cell" data-i="${i}" href="#/etappe/${stageNo(i)}" style="--c:${colorOf(i)}"><div class="d" style="color:${colorOf(i)}">${esc(lab)}</div>${miniProfile(gpxOf(i, 'long'), colorOf(i), 100, 46, maxEle, minEle, maxKm).replace('class="sc-profile"', '')}<div class="m">${nl(r.km)} km · ${nl(r.hm)} hm</div></a>`;
    }).join('');
    const cards = ride.map(({ d, i }) => {
      const r = routeOf(i, 'long'), cl = climbsOf(i, 'long'), type = RaceStyle.stageType(r, gpxOf(i, 'long'));
      const named = cl.filter(c => c.named);
      return `<a class="stage-card" data-i="${i}" href="#/etappe/${stageNo(i)}" style="--c:${colorOf(i)}">
        <div class="sc-num">${stageNo(i)}</div>
        <div>
          <div class="sc-meta"><span>${esc(d.date ? fmtDate(d.date) : d.label)}</span>${RaceStyle.pictogram(type, 18)}<span>${esc(type.label)}</span>${meter(diff[i], colorOf(i))}${wxChip(d)}${d.provisional ? '<span class="tag">voorlopig</span>' : ''}</div>
          <h3 class="sc-title">${esc(d.funName || r.name)}</h3>
          <div class="sc-route">${esc(r.name)}${d.longRoute ? '' : ' <span class="tag">alleen kort</span>'}</div>
          ${d.shortRoute && d.longRoute ? `<div class="sc-alt"><span class="tag">kort</span>${esc(d.shortRoute.name)}${d.shortRoute.km ? ` · ${nl(d.shortRoute.km)} km` : ''}${d.shortRoute.hm ? ` · ${nl(d.shortRoute.hm)} hm` : ''}</div>` : ''}
          ${miniProfile(gpxOf(i, 'long'), colorOf(i))}
          <div class="sc-stats"><span><b>${nl(r.km)}</b>km</span><span><b>${nl(r.hm)}</b>hm</span><span><b>${cl.length}</b>${cl.length === 1 ? 'col' : 'cols'}</span><span><b>${fmtDur(gpxOf(i, 'long') ? hoursOf(gpxOf(i, 'long')).at(-1) : (r.km || 0) / 22)}</b>rijden</span></div>
          ${named.length ? `<div class="sc-cols">${named.slice(0, 4).map(c => `<span class="chip">${catBadge(c.cat)}${esc(c.name)}</span>`).join('')}</div>` : ''}
        </div></a>`;
    }).join('');
    const rest = days().filter(d => !(d.longRoute || d.shortRoute));
    return `<div class="panel-inner">
      <section class="hero">
        <div class="kicker">Fietsweek <b>2027</b>${t.riders && t.riders.length ? ` · ${t.riders.length} renners` : ''}</div>
        <h1 class="mega">${esc(place)}</h1>
        <div class="hero-dates"><span>${esc(dates)}</span>${t.startEstimated ? '<span class="tag" title="Datum geschat op basis van vorig jaar">geschat</span>' : ''}${t.basecamp ? `<span>· ${esc(t.basecamp)}</span>` : ''}</div>
        ${count}
        <div class="hero-stats">
          <div class="hs"><b>${ride.length}</b><span>etappes</span></div>
          <div class="hs"><b>${nl(st.km)}</b><span>km</span></div>
          <div class="hs"><b>${nl(st.hm)}</b><span>hoogtemeters</span></div>
          <div class="hs"><b>${st.cols}</b><span>cols</span></div>
        </div>
        <p class="fun">${fun}${st.roof && st.roof.named ? ` Het dak van de week: <b>${esc(st.roof.name)}</b> (${nl(st.roof.topEle)} m).` : ''}</p>
      </section>
      <div class="sec-title"><h2>De week in profiel</h2><span>zelfde schaal</span></div>
      <div class="strip">${strip}</div>
      <div class="sec-title"><h2>Etappes</h2><span>${t.planned ? '' : 'voorlopige volgorde'}</span></div>
      <div class="cards">${cards}</div>
      ${rest.length ? `<div class="rest-row" style="margin-top:10px">${rest.map(d => `<span>${esc(d.label)} · rustdag</span>`).join('')}</div>` : ''}
      ${appCard()}
      <footer class="src">
        <span>${t.sourceMode === 'live' ? `Live uit het <a href="https://docs.google.com/spreadsheets/d/${esc(t.sheetId)}/edit" target="_blank" rel="noopener">planningssheet</a>. Wijzig het sheet en deze pagina past zich aan.` : `Offline kopie van het sheet (${esc((t.sourceMode || '').split(':')[1] || '')}).`}</span>
        <span>Cols en kaart: OpenStreetMap · weer: Open-Meteo · foto's: Wikipedia</span>
        <span><a href="../index.html?trip=2027&classic=1">Klassieke weergave</a> · <a href="../index.html">Eerdere edities</a></span>
      </footer>
    </div>`;
  }
  function wxChip(d) {
    const w = d.weather; if (!w || w.tmax == null) return '';
    return `<span class="wx" title="${w.kind === 'forecast' ? 'Verwachting' : 'Zelfde datum vorig jaar'}">${AutoData.wxIcon(w.code)} ${Math.round(w.tmax)}°</span>`;
  }

  // ── stage view ──────────────────────────────────────────────────────────
  function renderStage(i) {
    const d = days()[i], r = routeOf(i), gpx = gpxOf(i), c = colorOf(i), n = stageNo(i);
    const cl = climbsOf(i), type = RaceStyle.stageType(r, gpx);
    const hrs = gpx ? paces().map((p, k) => hoursOf(gpx, k).at(-1)) : null;
    const nav = riding().map(x => `<a class="nav-day${x.i === i ? ' on' : ''}" style="--c:${colorOf(x.i)}" href="#/etappe/${stageNo(x.i)}" aria-label="Etappe ${stageNo(x.i)}">${stageNo(x.i)}</a>`).join('');
    const both = d.longRoute && d.shortRoute;
    const intro = `<section class="chapter intro active" data-ch="intro">
      <div class="kicker" style="color:${c}">Etappe ${n} · ${esc(d.label)}${d.date ? ' ' + esc(fmtDate(d.date).split(' ').slice(1).join(' ')) : ''}${d.provisional ? ' <span class="tag">voorlopig</span>' : ''}</div>
      <h1 class="stage-title">${esc(d.funName || r.name)}</h1>
      <div class="stage-sub">${esc(r.name)}</div>
      <div class="type-line">${RaceStyle.pictogram(type, 22)}<span>${esc(type.label)}${d.theme ? ' · ' + esc(d.theme) : ''}</span></div>
      ${gpx && S.trip.base ? homeLine(gpx) : ''}
      <div class="big-stats">
        <div class="bs"><b>${nl(r.km)}</b><span>km</span></div>
        <div class="bs"><b>${nl(r.hm)}</b><span>hoogtemeters</span></div>
        <div class="bs"><b>${dec(r.hmPerKm || (r.hm / r.km), 1)}</b><span>hm per km</span></div>
        <div class="bs"><b>${hrs ? fmtDur(hrs[1]) : '–'}</b><span>rijtijd</span></div>
      </div>
      <div class="actions">
        ${gpx ? '<button class="btn primary" id="btn-fly"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z"/></svg>Vlieg de etappe</button>' : ''}
        ${r.strava ? `<a class="btn strava" href="${esc(r.strava)}" target="_blank" rel="noopener">Strava ↗</a>` : ''}
        ${both ? `<span class="seg"><a href="#/etappe/${n}" class="${S.rt === 'long' ? 'on' : ''}">Lang ${nl(d.longRoute.km)}</a><a href="#/etappe/${n}/kort" class="${S.rt === 'short' ? 'on' : ''}">Kort ${nl(d.shortRoute.km)}</a></span>` : ''}
      </div>
      <div class="cond" id="cond">${conditionsHtml(i)}</div>
      ${(S.rt === 'short' && d.longRoute && d.descriptionShort) || d.description ? `<p class="desc">${esc((S.rt === 'short' && d.longRoute && d.descriptionShort) || d.description)}</p>` : ''}
      ${cl.length ? '<div class="scroll-hint"><i></i>Scroll en volg de etappe col voor col</div>' : ''}
    </section>`;
    // chapters: climbs and stops in route order
    const items = cl.map((x, k) => ({ km: x.endDistKm, html: climbChapter(i, x, k) }));
    (r.stops || []).forEach((s, k) => items.push({ km: s.km, html: stopChapter(i, s, k) }));
    items.sort((a, b) => a.km - b.km);
    const next = riding().find(x => x.i > i);
    const finish = `<section class="chapter" data-ch="finish">
      <div class="ch-km">km ${nl(r.km)} · finish</div>
      <div class="ch-head"><span style="font-size:30px">🏁</span><h2>Doorkomsttijden</h2></div>
      ${gpx ? timetable(i) : '<p class="tt-note">Zodra de route geladen is verschijnen hier de tijden.</p>'}
      ${d.timedSegment ? `<p class="ch-eta" style="margin-top:14px">⏱️ KOM-segment van vandaag: <a href="${esc(d.timedSegment.stravaUrl)}" target="_blank" rel="noopener">bekijk op Strava</a></p>` : ''}
      ${next ? `<a class="next-card" href="#/etappe/${stageNo(next.i)}" style="--c:${colorOf(next.i)}"><div><span>Volgende · etappe ${stageNo(next.i)} · ${esc(next.d.label)}</span><b>${esc(next.d.funName || routeOf(next.i).name)}</b></div><span class="arr">→</span></a>` : `<a class="next-card" href="#/"><div><span>Dat was de laatste etappe</span><b>Terug naar de week</b></div><span class="arr">↺</span></a>`}
    </section>`;
    return `<div class="panel-inner" style="--c:${c}">
      <nav class="stage-nav"><a class="nav-back" href="#/"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M15 18l-6-6 6-6"/></svg>Week</a><div class="nav-days">${nav}</div></nav>
      ${intro}${items.map(x => x.html).join('')}${finish}
    </div>`;
  }
  function homeLine(gpx) {
    const a = nearHome(gpx.points[0], 0.6), z = nearHome(gpx.points[gpx.points.length - 1], 0.6);
    const t = a && z ? 'Start en finish bij het huis' : a ? 'Start bij het huis' : z ? 'Finish bij het huis' : '';
    return t ? `<div class="home-line">🏠 ${t}${S.trip.basecamp ? ` · ${esc(S.trip.basecamp)}` : ''}</div>` : '';
  }
  function climbChapter(i, c, k) {
    const gpx = gpxOf(i), pace = k => fmtClock(startMin() + hoursOf(gpx, k)[c.endIdx] * 60 + pauseBefore(i, c.endDistKm));
    const w = S.wiki[c.col && c.col.name];
    return `<section class="chapter" data-ch="c${k}">
      <div class="ch-km">km ${dec(c.startDistKm)} – ${dec(c.endDistKm)}${c.col && c.col.kind === 'peak' ? ' · top' : ''}${nearHome(c.top, 0.8) ? ' · 🏠 klim naar huis' : ''}</div>
      <div class="ch-head">${catBadge(c.cat)}<h2>${esc(c.name)}</h2></div>
      <figure class="ch-photo${w && w.img ? ' has' : ''}" data-wiki="${esc(c.col ? c.col.name : '')}">${w && w.img ? photoHtml(w) : ''}</figure>
      <div class="ch-stats">
        <div><b>${dec(c.lengthKm)}</b><span>km</span></div>
        <div><b>${dec(c.avgGrad)}%</b><span>gem.</span></div>
        <div><b>${dec(c.maxGrad, 0)}%</b><span>max</span></div>
        <div><b>${nl(c.gain)}</b><span>hm</span></div>
        <div><b>${nl(c.topEle)}</b><span>top m</span></div>
      </div>
      ${gradSvg(c)}
      <p class="ch-eta">Boven rond <b>${pace(1)}</b> in gemiddeld tempo · rustig ${pace(0)} · snel ${pace(2)}</p>
      <div class="ch-text" data-wikitext="${esc(c.col ? c.col.name : '')}">${w && w.extract ? wikiText(w) : ''}</div>
    </section>`;
  }
  function stopChapter(i, s, k) {
    const gpx = gpxOf(i); const p = gpx ? pointAt(gpx, s.km * 1000) : null;
    const eta = gpx ? fmtClock(startMin() + hoursOf(gpx)[p.idx] * 60 + pauseBefore(i, s.km - 0.01)) : '';
    return `<section class="chapter" data-ch="s${k}" data-km="${s.km}">
      <div class="ch-km">km ${dec(s.km)} · ${esc(s.type || 'stop')}</div>
      <div class="ch-head"><span class="stop-ico">${/lunch|eten/.test(s.type || '') ? '🍽️' : '☕'}</span><h2>${esc(s.name || 'Pauze')}</h2></div>
      ${s.note ? `<p class="ch-text">${esc(s.note)}</p>` : ''}
      ${eta ? `<p class="ch-eta">Aankomst rond <b>${eta}</b> in gemiddeld tempo</p>` : ''}
    </section>`;
  }
  function pauseBefore(i, km) {
    const r = routeOf(i);
    return (r.stops || []).filter(s => s.km < km).reduce((t, s) => t + (RaceStyle.STOP_MIN[(s.type || '').toLowerCase()] ?? 20), 0);
  }
  function gradSvg(c) {
    const raw = c.gradProfile || []; if (!raw.length) return '';
    // aggregate to whole kilometres, like a race road book
    const prof = []; let acc = null;
    raw.forEach(p => {
      if (!acc) acc = { widthKm: 0, rise: 0 };
      acc.widthKm += p.widthKm; acc.rise += p.grad / 100 * p.widthKm * 1000;
      if (acc.widthKm >= 0.98) { prof.push({ widthKm: acc.widthKm, grad: acc.rise / acc.widthKm / 10 }); acc = null; }
    });
    if (acc && acc.widthKm > 0.05) prof.push({ widthKm: acc.widthKm, grad: acc.rise / acc.widthKm / 10 });
    const W = 400, H = 120, top = 18, base = H - 16;
    const total = prof.reduce((s, p) => s + p.widthKm, 0);
    let ele = c.startEle, x = 0;
    const rise = c.endEle - c.startEle || 1;
    const yOf = e => base - (e - c.startEle) / rise * (base - top);
    const bars = prof.map(p => {
      const w = p.widthKm / total * W, e1 = ele + p.grad / 100 * p.widthKm * 1000;
      const y0 = yOf(ele), y1 = yOf(e1);
      const s = `<path d="M${x.toFixed(1)} ${base}L${x.toFixed(1)} ${y0.toFixed(1)}L${(x + w).toFixed(1)} ${y1.toFixed(1)}L${(x + w).toFixed(1)} ${base}Z" fill="${gradeColor(p.grad)}" stroke="var(--panel-solid)" stroke-width="1"/>`
        + (w > 26 ? `<text x="${(x + w / 2).toFixed(1)}" y="${(Math.min(y0, y1) - 5).toFixed(1)}" text-anchor="middle">${dec(p.grad, 1)}</text>` : '');
      x += w; ele = e1; return s;
    }).join('');
    const ticks = []; for (let k = 1; k < total; k++) ticks.push(`<text class="ax" x="${(k / total * W).toFixed(1)}" y="${H - 2}" text-anchor="middle">${k}</text>`);
    return `<svg class="ch-grad" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Stijgingspercentage per kilometer">${bars}${ticks.join('')}<text class="ax" x="0" y="${H - 2}">${nl(c.startEle)} m</text><text class="ax" x="${W}" y="${H - 2}" text-anchor="end">${nl(c.endEle)} m</text></svg>`;
  }
  function timetable(i) {
    const gpx = gpxOf(i), r = routeOf(i), P = gpx.points;
    const rows = [{ idx: 0, name: 'Vertrek', ico: '🚩', km: 0 }];
    climbsOf(i).forEach(c => rows.push({ idx: c.endIdx, name: c.name, cat: c.cat, km: c.endDistKm }));
    (r.stops || []).forEach(s => { const p = pointAt(gpx, s.km * 1000); rows.push({ idx: p.idx, name: s.name || s.type || 'Stop', ico: /lunch|eten/.test(s.type || '') ? '🍽️' : '☕', km: s.km }); });
    const end = gpx.totalDistM / 1000;
    const kept = rows.filter(x => !(x.cat && end - x.km < 0.3));
    kept.push({ idx: P.length - 1, name: 'Finish', ico: '🏁', km: end });
    kept.sort((a, b) => a.km - b.km);
    const body = kept.map(x => `<tr><td class="k">${dec(x.km)}</td><td class="n">${x.cat ? catBadge(x.cat) + ' ' : (x.ico || '') + ' '}${esc(x.name)}</td>${paces().map((p, k) => `<td class="${k === 1 ? 'g' : ''}">${fmtClock(startMin() + hoursOf(gpx, k)[x.idx] * 60 + pauseBefore(i, x.km - 0.001))}</td>`).join('')}</tr>`).join('');
    return `<table class="tt"><thead><tr><th>km</th><th></th>${paces().map(p => `<th title="vlak ${p.flat} km/u · klimmen ${p.vam} m/u">${p.label}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>
      <p class="tt-note">Vertrek ${fmtClock(startMin())}${S.trip.startTime ? '' : ' (zet een starttijd in het tabblad Trip)'} · geschat uit het profiel: vlak, klimmen in meters per uur en afdalen, pauzes uit het sheet meegeteld.</p>`;
  }

  // conditions: weather, summit temperature, wind, sun
  function conditionsHtml(i) {
    const d = days()[i], gpx = gpxOf(i), w = d.weather, out = [];
    if (w && w.tmax != null) {
      let top = '';
      if (gpx && S.trip.weatherElevation != null) {
        const maxEle = Math.max(...gpx.points.map(p => p.ele));
        top = ` · boven ±${Math.round(w.tmax - 6.5 * (maxEle - S.trip.weatherElevation) / 1000)}°`;
      }
      out.push(`<div class="cond-card"><span class="ico">${AutoData.wxIcon(w.code)}</span><div><b>${Math.round(w.tmax)}° / ${Math.round(w.tmin)}°</b><small>${w.kind === 'forecast' ? 'Verwachting' : 'Zelfde dag vorig jaar'}${top}${w.rain ? ` · ${dec(w.rain)} mm` : ''}</small></div></div>`);
    }
    const wa = S.wind[`${i}-${S.rt}`];
    if (wa && wa.ok) {
      out.push(`<div class="cond-card">${compass(wa.dir)}<div><b>${nl(wa.speed)} km/u ${WIND_DIRS[Math.round(wa.dir / 45) % 8]}</b><small>${nl(wa.head)}% tegenwind · ${nl(wa.tail)}% mee${wa.kind === 'forecast' ? '' : ' (vorig jaar)'}</small></div></div>`);
    }
    if (d.date) {
      const [lng, lat] = S.trip.center, s = sunTimes(d.date, lat, lng);
      if (s) out.push(`<div class="cond-card"><span class="ico">🌅</span><div><b>${s.rise} – ${s.set}</b><small>Zon op en onder${S.trip.startEstimated ? ' (geschatte datum)' : ''}</small></div></div>`);
    }
    return out.join('');
  }
  function refreshConditions() {
    if (S.view === 'stage') { const el = $('#cond'); if (el) el.innerHTML = conditionsHtml(S.day); }
    else if (S.view === 'week') render(false);
  }
  const compass = dir => `<svg class="compass" viewBox="-20 -20 40 40" aria-label="Wind uit ${WIND_DIRS[Math.round(dir / 45) % 8]}"><circle r="18" fill="none" stroke="var(--line)" stroke-width="2"/><text y="-11" text-anchor="middle" font-size="7" fill="var(--muted)" font-weight="700">N</text><g transform="rotate(${dir + 180})"><path d="M0 -13 L5 4 L0 1 L-5 4 Z" fill="var(--accent)"/></g></svg>`;

  // NOAA sunrise/sunset, local time Europe/Paris
  function sunTimes(iso, lat, lng) {
    const J = Date.parse(iso + 'T12:00:00Z') / 864e5 + 2440587.5;
    const n = Math.round(J - 2451545 + 0.0008), Js = n - lng / 360;
    const M = (357.5291 + 0.98560028 * Js) % 360, Mr = rad(M);
    const C = 1.9148 * Math.sin(Mr) + 0.02 * Math.sin(2 * Mr) + 0.0003 * Math.sin(3 * Mr);
    const L = rad((M + C + 180 + 102.9372) % 360);
    const Jt = 2451545 + Js + 0.0053 * Math.sin(Mr) - 0.0069 * Math.sin(2 * L);
    const dl = Math.asin(Math.sin(L) * Math.sin(rad(23.44)));
    const cw = (Math.sin(rad(-0.833)) - Math.sin(rad(lat)) * Math.sin(dl)) / (Math.cos(rad(lat)) * Math.cos(dl));
    if (cw < -1 || cw > 1) return null;
    const w = deg(Math.acos(cw));
    const f = j => new Date((j - 2440587.5) * 864e5).toLocaleTimeString('nl-NL', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });
    return { rise: f(Jt - w / 360), set: f(Jt + w / 360) };
  }

  // wind along the route from Open-Meteo hourly data
  async function loadWind(i, rt) {
    const key = `${i}-${rt}`, d = days()[i], gpx = gpxOf(i, rt);
    if (!d.date || !gpx || S.wind[key]) return;
    S.wind[key] = { ok: false };
    const [lng, lat] = S.trip.center;
    const until = (dateObj(d.date) - new Date()) / 864e5;
    const kind = until <= 15 ? 'forecast' : 'lastyear';
    const date = kind === 'forecast' ? d.date : (+d.date.slice(0, 4) - 1) + d.date.slice(4);
    const ck = `rb27-wind-${date}-${lat}-${lng}`;
    let data = store.get(ck);
    if (!data || (kind === 'forecast' && Date.now() - data.at > 3 * 3600e3)) {
      const base = kind === 'forecast' ? 'https://api.open-meteo.com/v1/forecast' : 'https://archive-api.open-meteo.com/v1/archive';
      try {
        const res = await fetch(`${base}?latitude=${lat}&longitude=${lng}&hourly=wind_speed_10m,wind_direction_10m&timezone=Europe%2FParis&start_date=${date}&end_date=${date}`);
        if (!res.ok) return;
        const j = await res.json();
        data = { at: Date.now(), speed: j.hourly.wind_speed_10m, dir: j.hourly.wind_direction_10m };
        store.set(ck, data);
      } catch (e) { return; }
    }
    const hrs = hoursOf(gpx), P = gpx.points, t0 = startMin() / 60;
    let head = 0, tail = 0, tot = 0, sx = 0, sy = 0, sp = 0, n = 0;
    for (let k = 4; k < P.length; k += 4) {
      const seg = (P[k].cumDist - P[k - 4].cumDist); if (seg <= 0) continue;
      const h = clamp(Math.floor(t0 + hrs[k]), 0, 23), ws = data.speed[h], wd = data.dir[h];
      if (ws == null || wd == null) continue;
      const comp = ws * Math.cos(rad(wd - bearing(P[k - 4], P[k])));
      if (comp > 4) head += seg; else if (comp < -4) tail += seg;
      tot += seg; sx += Math.sin(rad(wd)) * ws; sy += Math.cos(rad(wd)) * ws; sp += ws; n++;
    }
    if (!tot) return;
    S.wind[key] = { ok: true, kind, head: head / tot * 100, tail: tail / tot * 100, speed: sp / n, dir: (deg(Math.atan2(sx, sy)) + 360) % 360 };
    if (S.view === 'stage' && S.day === i && S.rt === rt) refreshConditions();
  }

  // ── Wikipedia: photo and intro per col ──────────────────────────────────
  async function wikiSummary(lang, title) {
    const res = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`);
    if (!res.ok) return null;
    const j = await res.json();
    return j.type === 'standard' ? j : null;
  }
  async function nlTitle(lang, title) {
    try {
      const res = await fetch(`https://${lang}.wikipedia.org/w/api.php?action=query&prop=langlinks&lllang=nl&format=json&origin=*&titles=${encodeURIComponent(title)}`);
      const j = await res.json(), pg = Object.values(j.query.pages)[0];
      return pg.langlinks && pg.langlinks[0] ? pg.langlinks[0]['*'] : null;
    } catch (e) { return null; }
  }
  async function loadWiki(col) {
    if (!col || !col.name || col.kind === 'cote' || S.wiki[col.name] !== undefined) return;
    S.wiki[col.name] = null;
    const ck = 'rb27-wiki-' + col.name, cached = store.get(ck);
    if (cached && Date.now() - cached.at < 30 * 864e5) { S.wiki[col.name] = cached.v; patchWiki(col.name); return; }
    const tries = [];
    const m = String(col.cyclingcolsUrl || '').match(/^https:\/\/([a-z-]+)\.wikipedia\.org\/wiki\/(.+)$/);
    if (m) {
      const t = decodeURIComponent(m[2]);
      if (m[1] !== 'nl') { const n = await nlTitle(m[1], t); if (n) tries.push(['nl', n, true]); }
      tries.push([m[1], t, true]);
    }
    tries.push(['nl', col.name, false], ['fr', col.name, false], ['en', col.name, false]);
    let v = null;
    for (const [lang, title, trusted] of tries) {
      try {
        const j = await wikiSummary(lang, title); if (!j) continue;
        const near = j.coordinates ? haversine(col.peakLat ?? col.lat, col.peakLng ?? col.lng, j.coordinates.lat, j.coordinates.lon) < 6 : trusted;
        if (!near) continue;
        let img = null;
        if (j.thumbnail && j.thumbnail.source) {
          const want = Math.min(960, (j.originalimage && j.originalimage.width) || 960);
          img = j.thumbnail.source.replace(/\/(\d+)px-/, `/${want}px-`);
        }
        v = { title: j.title, extract: j.extract, img, url: j.content_urls && j.content_urls.desktop.page, lang };
        break;
      } catch (e) { /* offline or blocked */ }
    }
    S.wiki[col.name] = v;
    store.set(ck, { at: Date.now(), v });
    patchWiki(col.name);
  }
  const photoHtml = w => `<img src="${esc(w.img)}" alt="${esc(w.title)}" loading="lazy" referrerpolicy="no-referrer"><figcaption>Foto via <a href="${esc(w.url)}" target="_blank" rel="noopener">Wikipedia</a></figcaption>`;
  function wikiText(w) {
    let t = String(w.extract || '');
    const parts = t.split(/(?<=\.)\s+/); t = parts.slice(0, 3).join(' ');
    return `${esc(t)} <a href="${esc(w.url)}" target="_blank" rel="noopener">Wikipedia${w.lang !== 'nl' ? ' (' + esc(w.lang) + ')' : ''} ↗</a>`;
  }
  function patchWiki(name) {
    const w = S.wiki[name]; if (!w) return;
    $$('[data-wiki]').forEach(f => { if (f.dataset.wiki === name && w.img && !f.classList.contains('has')) { f.innerHTML = photoHtml(w); f.classList.add('has'); f.querySelector('img').onerror = () => f.classList.remove('has'); } });
    $$('[data-wikitext]').forEach(el => { if (el.dataset.wikitext === name && w.extract && !el.innerHTML) el.innerHTML = wikiText(w); });
  }

  // ── panel bindings and scrollytelling ───────────────────────────────────
  function bindPanel() {
    $$('.stage-card, .strip-cell[data-i]').forEach(el => {
      el.addEventListener('mouseenter', () => spotlight(+el.dataset.i));
      el.addEventListener('mouseleave', () => spotlight(null));
    });
    const fb = $('#btn-fly'); if (fb) fb.onclick = () => startFly();
    if (S.chObs) S.chObs.disconnect();
    if (S.view !== 'stage') return;
    climbsOf(S.day).forEach(c => loadWiki(c.col));
    loadWind(S.day, S.rt);
    const panel = $('#panel');
    S.activeCh = 'intro';
    S.chObs = new IntersectionObserver(entries => {
      const vis = entries.filter(e => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      if (vis) activateChapter(vis.target.dataset.ch);
    }, { root: panel, rootMargin: '-35% 0px -45% 0px', threshold: [0, 0.25, 0.5] });
    $$('.chapter', panel).forEach(el => S.chObs.observe(el));
  }
  function activateChapter(ch) {
    if (!ch || ch === S.activeCh || S.fly) return;
    S.activeCh = ch;
    $$('.chapter').forEach(el => el.classList.toggle('active', el.dataset.ch === ch));
    $$('.mk-colw').forEach(el => el.firstElementChild.classList.toggle('active', el.dataset.ch === ch));
    const cl = climbsOf(S.day);
    if (ch === 'intro') fitStage(S.day);
    else if (ch === 'finish') fitStage(S.day, 160);
    else if (ch[0] === 'c') { const c = cl[+ch.slice(1)]; if (c) { flyToClimb(c); markProfile(c); } }
    else if (ch[0] === 's') {
      const el = $(`.chapter[data-ch="${ch}"]`), gpx = gpxOf(S.day);
      if (el && gpx) { const p = pointAt(gpx, +el.dataset.km * 1000); S.map.flyTo({ center: [p.lng, p.lat], zoom: 14, pitch: 60, padding: pad(180), duration: 2000 }); }
    }
    if (ch === 'intro' || ch === 'finish') markProfile(null);
  }
  function scrollToChapter(ch) { const el = $(`.chapter[data-ch="${ch}"]`); if (el) el.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' }); }

  // ── profile dock ────────────────────────────────────────────────────────
  let dockGeo = null;
  function renderDock() {
    const dock = $('#dock'), svg = $('#profile'), gpx = gpxOf(S.day);
    if (S.view !== 'stage' || !gpx) { dock.hidden = true; return; }
    dock.hidden = false;
    $('#dock-title').textContent = `Etappe ${stageNo(S.day)} · profiel`;
    const W = Math.max(200, svg.clientWidth || 800), H = Math.max(60, svg.clientHeight || 110);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const P = gpx.points, total = gpx.totalDistM;
    const lo = Math.min(...P.map(p => p.ele)), hi = Math.max(...P.map(p => p.ele));
    const padT = 22, padB = 16, base = Math.floor((lo - 60) / 100) * 100;
    const x = dM => dM / total * W, y = e => H - padB - (e - base) / Math.max(1, hi - base) * (H - padB - padT);
    dockGeo = { W, H, x, y, total, gpx };
    const segs = segments(gpx, Math.max(150, total / 260));
    const fills = segs.map(s => `<path d="M${x(s.d0).toFixed(1)} ${H - padB}L${x(s.d0).toFixed(1)} ${y(s.e0).toFixed(1)}L${x(s.d1).toFixed(1)} ${y(s.e1).toFixed(1)}L${x(s.d1).toFixed(1)} ${H - padB}Z" fill="${gradeColor(s.g)}" fill-opacity="${s.g < -2 ? 0.25 : 0.8}"/>`).join('');
    let line = ''; const step = Math.max(1, Math.floor(P.length / 600));
    for (let k = 0; k < P.length; k += step) line += `${k ? 'L' : 'M'}${x(P[k].cumDist).toFixed(1)} ${y(P[k].ele).toFixed(1)}`;
    const ticks = []; const every = total > 120000 ? 20 : 10;
    for (let k = every; k * 1000 < total; k += every) ticks.push(`<line x1="${x(k * 1000)}" x2="${x(k * 1000)}" y1="${H - padB}" y2="${H - padB + 4}" stroke="var(--muted)"/><text x="${x(k * 1000)}" y="${H - 2}" text-anchor="middle">${k}</text>`);
    const cls = climbsOf(S.day);
    const labels = cls.map((c, k) => {
      const cx = x(c.top.cumDist), cy = y(c.top.ele);
      const nextX = k + 1 < cls.length ? x(cls[k + 1].top.cumDist) : W + 40;
      let nm = c.named ? c.name.replace(/^Col (du |de la |de l'|des |de |d')/, '') : '';
      const room = Math.floor((nextX - cx - 30) / 6.2);
      if (room < 5) nm = ''; else if (nm.length > room) nm = nm.slice(0, room - 1) + '…';
      if (cx + 12 + nm.length * 6.2 > W) nm = '';
      const show = !!nm;
      return `<g class="clab" data-c="${c.n}"><line x1="${cx}" x2="${cx}" y1="${cy - 3}" y2="${padT - 6}" stroke="var(--ink)" stroke-opacity=".35" stroke-dasharray="2 2"/><rect x="${cx - 9}" y="${padT - 20}" width="18" height="13" rx="3" fill="${CAT_COLORS[c.cat]}"/><text x="${cx}" y="${padT - 10}" text-anchor="middle" fill="#fff" style="font-weight:800;fill:#fff">${c.cat}</text>${show ? `<text class="lbl" x="${cx + 12}" y="${padT - 10}">${esc(nm)}</text>` : ''}</g>`;
    }).join('');
    svg.innerHTML = `<rect id="pf-mark" x="0" y="0" width="0" height="${H - padB}" fill="var(--accent)" fill-opacity=".12"/>${fills}<path d="${line}" fill="none" stroke="var(--ink)" stroke-width="1.6" stroke-linejoin="round"/>${ticks.join('')}${labels}
      <text x="2" y="${y(hi) - 4}" style="font-weight:700">${nl(hi)} m</text>
      <g id="pf-cursor" style="display:none"><line y1="${padT - 6}" y2="${H - padB}" stroke="var(--accent)" stroke-width="2"/><circle r="4.5" fill="var(--accent)" stroke="var(--bg)" stroke-width="2"/></g>`;
    updateHud(null);
  }
  function markProfile(c) {
    const r = $('#pf-mark'); if (!r || !dockGeo) return;
    if (!c) { r.setAttribute('width', 0); return; }
    const x0 = dockGeo.x(c.startDistKm * 1000), x1 = dockGeo.x(c.endDistKm * 1000);
    r.setAttribute('x', x0); r.setAttribute('width', Math.max(2, x1 - x0));
  }
  function cursorAt(dM) {
    const g = $('#pf-cursor'); if (!g || !dockGeo) return;
    const p = pointAt(dockGeo.gpx, dM), cx = dockGeo.x(dM), cy = dockGeo.y(p.ele);
    g.style.display = ''; g.querySelector('line').setAttribute('x1', cx); g.querySelector('line').setAttribute('x2', cx);
    g.querySelector('circle').setAttribute('cx', cx); g.querySelector('circle').setAttribute('cy', cy);
    return p;
  }
  function gradeAt(gpx, dM) { const a = pointAt(gpx, dM - 150), b = pointAt(gpx, dM + 150); return (b.ele - a.ele) / Math.max(1, b.cumDist - a.cumDist) * 100; }
  function updateHud(dM) {
    const hud = $('#hud'), gpx = gpxOf(S.day); if (!hud || !gpx) return;
    if (dM == null) { const r = routeOf(S.day); hud.innerHTML = `<span><b>${nl(r.km)}</b>km</span><span><b>${nl(r.hm)}</b>hm</span>`; return; }
    const p = pointAt(gpx, dM), g = gradeAt(gpx, dM);
    const clock = fmtClock(startMin() + hoursOf(gpx)[p.idx] * 60 + pauseBefore(S.day, dM / 1000));
    hud.innerHTML = `<span><b>${dec(dM / 1000)}</b>km</span><span><b>${nl(p.ele)}</b>m</span><span><b style="color:${gradeColor(g)}">${dec(g, 1)}%</b></span><span><b>${clock}</b></span>`;
  }
  function bindDock() {
    const svg = $('#profile');
    const toD = e => { if (!dockGeo) return null; const r = svg.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1) * dockGeo.total; };
    let dragging = false;
    svg.addEventListener('pointermove', e => {
      const d = toD(e); if (d == null) return;
      if (S.fly && dragging) { S.fly.d = d; return; }
      if (S.fly) return;
      const p = cursorAt(d); updateHud(d);
      if (!S.hover) { const el = document.createElement('div'); el.className = 'mk-hover'; S.hover = new maplibregl.Marker({ element: el }).setLngLat([p.lng, p.lat]).addTo(S.map); }
      else S.hover.setLngLat([p.lng, p.lat]);
    });
    svg.addEventListener('pointerleave', () => { if (S.fly) return; if (S.hover) { S.hover.remove(); S.hover = null; } const g = $('#pf-cursor'); if (g) g.style.display = 'none'; updateHud(null); });
    svg.addEventListener('pointerdown', e => {
      const d = toD(e); if (d == null) return;
      if (S.fly) { dragging = true; svg.setPointerCapture(e.pointerId); S.fly.d = d; return; }
      const gpx = gpxOf(S.day), p = pointAt(gpx, d), q = pointAt(gpx, d + 600);
      stopOrbit();
      S.map.flyTo({ center: [p.lng, p.lat], zoom: 13.6, pitch: 64, bearing: northish(bearing(p, q)), padding: pad(180), duration: reduceMotion ? 0 : 1600 });
    });
    svg.addEventListener('pointerup', () => { dragging = false; });
  }

  // ── flyover ─────────────────────────────────────────────────────────────
  function startFly() {
    const gpx = gpxOf(S.day); if (!gpx || S.fly) return;
    stopOrbit();
    const cl = climbsOf(S.day);
    const events = [];
    cl.forEach(c => {
      events.push({ d: c.startDistKm * 1000, k: c.cat === 'HC' ? 'Buiten categorie' : `Klim · categorie ${c.cat}`, t: c.name, s: `${dec(c.lengthKm)} km aan ${dec(c.avgGrad)}% · ${nl(c.gain)} hm` });
      events.push({ d: c.top.cumDist, k: 'Top', t: c.name, s: `${nl(c.topEle)} m${c.col && S.wiki[c.col.name] ? '' : ''}` });
    });
    events.push({ d: gpx.totalDistM - 30, k: 'Finish', t: days()[S.day].funName || routeOf(S.day).name, s: `${nl(routeOf(S.day).km)} km · ${nl(routeOf(S.day).hm)} hm` });
    events.sort((a, b) => a.d - b.d);
    const el = document.createElement('div'); el.className = 'mk-rider';
    const start = gpx.points[0];
    const rider = new maplibregl.Marker({ element: el }).setLngLat([start.lng, start.lat]).addTo(S.map);
    S.fly = { gpx, d: 0, speed: 1, playing: true, last: null, brg: null, rider, events, ev: 0, frame: 0, cardT: null };
    if (S.hover) { S.hover.remove(); S.hover = null; }
    document.body.classList.add('flying');
    $$('.fc[data-speed]').forEach(b => b.classList.toggle('on', +b.dataset.speed === 1));
    $('#fc-play').textContent = '❚❚';
    showCard({ k: `Etappe ${stageNo(S.day)}`, t: days()[S.day].funName || routeOf(S.day).name, s: `${nl(routeOf(S.day).km)} km · ${nl(routeOf(S.day).hm)} hm` });
    S.map.easeTo({ center: [start.lng, start.lat], zoom: 13.4, pitch: 64, bearing: bearing(start, pointAt(gpx, 800)), padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: reduceMotion ? 0 : 2200 });
    setTimeout(() => { if (S.fly) requestAnimationFrame(flyFrame); }, reduceMotion ? 0 : 2300);
  }
  function flyFrame(ts) {
    const f = S.fly; if (!f) return;
    const dt = f.last == null ? 16 : Math.min(64, ts - f.last); f.last = ts;
    const msPerKm = 820;
    if (f.playing) f.d = Math.min(f.gpx.totalDistM, f.d + dt / msPerKm * 1000 * f.speed);
    const p = pointAt(f.gpx, f.d), ahead = pointAt(f.gpx, f.d + 700);
    const target = bearing(p, ahead);
    if (f.brg == null) f.brg = target;
    const diff = ((target - f.brg + 540) % 360) - 180;
    f.brg = (f.brg + diff * (1 - Math.pow(0.965, dt / 16)) + 360) % 360;
    const lookAt = pointAt(f.gpx, f.d + 250);
    S.map.jumpTo({ center: [lookAt.lng, lookAt.lat], bearing: f.brg, pitch: 63, zoom: isMobile() ? 13 : 13.5 });
    f.rider.setLngLat([p.lng, p.lat]);
    if (++f.frame % 3 === 0) {
      const P = f.gpx.points, coords = [];
      const step = Math.max(1, Math.floor(p.idx / 500));
      for (let k = 0; k <= p.idx; k += step) coords.push([P[k].lng, P[k].lat]);
      coords.push([p.lng, p.lat]);
      setSrc('trail', { type: 'FeatureCollection', features: coords.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } }] : [] });
      cursorAt(f.d); updateHud(f.d);
    }
    while (f.ev < f.events.length && f.events[f.ev].d <= f.d) { if (f.d - f.events[f.ev].d < 2500) showCard(f.events[f.ev]); f.ev++; }
    if (f.d < (f.events[f.ev - 1] || { d: 0 }).d) f.ev = f.events.findIndex(e => e.d > f.d); // seeked back
    if (f.ev < 0) f.ev = f.events.length;
    if (f.d >= f.gpx.totalDistM && f.playing) { f.playing = false; $('#fc-play').textContent = '↺'; }
    requestAnimationFrame(flyFrame);
  }
  function showCard(e) {
    const el = $('#flycard');
    el.innerHTML = `<span class="fk">${esc(e.k)}</span><h3>${esc(e.t)}</h3><p>${esc(e.s)}</p>`;
    el.classList.add('show');
    if (S.fly) { clearTimeout(S.fly.cardT); S.fly.cardT = setTimeout(() => el.classList.remove('show'), 3400); }
    else setTimeout(() => el.classList.remove('show'), 3400);
  }
  function stopFly(refit = true) {
    const f = S.fly; if (!f) return;
    f.rider.remove(); clearTimeout(f.cardT); S.fly = null;
    $('#flycard').classList.remove('show');
    setSrc('trail', emptyFC());
    document.body.classList.remove('flying');
    if (refit) fitStage(S.day);
  }
  function bindFlyControls() {
    $('#fc-play').onclick = () => {
      const f = S.fly; if (!f) return;
      if (f.d >= f.gpx.totalDistM) { f.d = 0; f.ev = 0; f.playing = true; }
      else f.playing = !f.playing;
      $('#fc-play').textContent = f.playing ? '❚❚' : '▶';
    };
    $$('.fc[data-speed]').forEach(b => b.onclick = () => { if (!S.fly) return; S.fly.speed = +b.dataset.speed; $$('.fc[data-speed]').forEach(x => x.classList.toggle('on', x === b)); });
    $('#fc-exit').onclick = () => stopFly();
  }

  // ── klassement ──────────────────────────────────────────────────────────
  function renderKom() {
    const t = S.trip, comp = window.COMPETITION_2027, riders = t.riders || [];
    const worker = (t.backendUrl || '').replace(/\/$/, '');
    let standings = '';
    if (comp && S.standings && S.standings.stageResults) {
      const pts = {}, scale = comp.pointsScale || [10, 8, 6, 5, 4, 3, 2, 1];
      Object.values(S.standings.stageResults).forEach(list => {
        ['long', 'short'].forEach(kind => {
          list.filter(x => x[kind] != null).sort((a, b) => a[kind] - b[kind]).forEach((x, k) => { pts[x.riderId] = (pts[x.riderId] || 0) + (scale[k] || 0); });
        });
      });
      const rows = Object.entries(pts).sort((a, b) => b[1] - a[1]);
      if (rows.length) standings = `<table class="rank">${rows.map(([id, p], k) => `<tr><td>${k + 1}</td><td>${esc((riders.find(r => r.id === id) || {}).name || id)}</td><td>${p} pt</td></tr>`).join('')}</table>`;
    }
    const segs = comp ? comp.stages.map(s => `<li>${esc(days()[s.slot] ? days()[s.slot].label : s.date)}: <a href="https://www.strava.com/segments/${s.segLong}" target="_blank" rel="noopener">segment lang</a>${s.segShort && s.segShort !== s.segLong ? ` · <a href="https://www.strava.com/segments/${s.segShort}" target="_blank" rel="noopener">kort</a>` : ''}</li>`).join('') : '';
    return `<div class="panel-inner">
      <section class="hero"><div class="kicker">Bolletjestrui</div><h1 class="mega" style="font-size:88px">Klassement</h1>
      <p class="fun">Elke dag één KOM-segment. Je tijd telt automatisch zodra je Strava gekoppeld is.</p></section>
      <div class="sec-title"><h2>Stand</h2><span>${S.standings && S.standings.updatedAt ? 'bijgewerkt ' + new Date(S.standings.updatedAt).toLocaleString('nl-NL', { dateStyle: 'short', timeStyle: 'short' }) : ''}</span></div>
      ${standings || `<div class="notice">${comp ? 'Nog geen tijden. Die komen binnen tijdens de week.' : '<b>Nog geen segmenten ingepland.</b> Vul in het sheet bij Sheet9 onder "Daily segments" per dag een Strava-segment in, dan staat het klassement hier vanzelf klaar.'}</div>`}
      ${segs ? `<div class="sec-title"><h2>Segmenten</h2></div><ul style="padding-left:18px;font-size:14px;line-height:1.9">${segs}</ul>` : ''}
      <div class="sec-title"><h2>Renners</h2><span>${riders.length}</span></div>
      <div class="roster">${riders.map(r => `<a href="https://www.strava.com/athletes/${esc(r.id)}" target="_blank" rel="noopener"><i>${esc(r.name.slice(0, 1))}</i>${esc(r.name)}</a>`).join('')}</div>
      ${worker ? `<p class="fun" style="margin-top:16px">Nog niet gekoppeld? <a href="${esc(worker)}/" target="_blank" rel="noopener">Koppel je Strava</a> (eenmalig).</p>` : ''}
    </div>`;
  }
  async function loadStandings() {
    const t = S.trip; if (!t || !t.backendUrl || !window.COMPETITION_2027) return;
    try { const r = await fetch(`${t.backendUrl.replace(/\/$/, '')}/standings?year=2027`); if (r.ok) { S.standings = await r.json(); if (S.view === 'kom') render(false); } } catch (e) {}
  }

  // ── global controls ─────────────────────────────────────────────────────
  function bindGlobal() {
    $('#btn-theme').onclick = () => {
      const t = theme() === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = t;
      try { localStorage.setItem('rb27-theme', t); } catch (e) {}
      restyle();
    };
    const ib = $('#btn-imagery');
    ib.classList.toggle('on', S.imagery); ib.setAttribute('aria-pressed', S.imagery);
    ib.onclick = () => { S.imagery = !S.imagery; store.set('rb27-imagery', S.imagery); ib.classList.toggle('on', S.imagery); ib.setAttribute('aria-pressed', S.imagery); restyle(); };
    addEventListener('hashchange', route);
    addEventListener('keydown', e => {
      if (e.target.closest && e.target.closest('input, textarea')) return;
      if (e.key === 'Escape') { if (S.fly) stopFly(); else if (S.view !== 'week') location.hash = '#/'; }
      if (S.view === 'stage' && !S.fly && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        const list = riding(), k = list.findIndex(x => x.i === S.day) + (e.key === 'ArrowRight' ? 1 : -1);
        if (list[k]) location.hash = `#/etappe/${k + 1}`;
      }
      if (e.key === ' ' && S.view === 'stage') { e.preventDefault(); if (S.fly) $('#fc-play').click(); else startFly(); }
    });
    let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (S.view === 'stage') renderDock(); }, 150); });
    bindDock(); bindFlyControls();
    let rq; new ResizeObserver(() => { cancelAnimationFrame(rq); rq = requestAnimationFrame(() => { if (S.view === 'stage') renderDock(); }); }).observe($('#profile'));
  }
  function restyle() {
    if (!S.map) return;
    S.styleReady = false;
    document.querySelector('meta[name="theme-color"]').content = theme() === 'dark' ? '#0c0e12' : '#efe9dd';
    S.map.setStyle(buildStyle(), { diff: false });
  }

  // ── phone app: install + offline ────────────────────────────────────────
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function appCard() {
    const saved = store.get('rb27-offline-at');
    const canInstall = !standalone() && (S.installEvt || isIOS());
    return `<section class="app-card" id="app-card">
      <div class="ac-head"><img src="icons/gb-icon-192.png" alt="" width="52" height="52"><div><b>${standalone() ? 'Mee de bergen in' : 'Neem het routeboek mee'}</b>
        <span>${standalone() ? 'Je gebruikt de app. Bewaar de kaarten van alle etappes, dan werkt alles ook zonder bereik.' : 'Zet het als app op je telefoon en bewaar de kaarten, dan werkt het ook zonder bereik op de col.'}</span></div></div>
      <div class="ac-actions">
        ${canInstall ? `<button class="btn primary" id="btn-install">${isIOS() ? 'Zet op beginscherm' : 'Installeer app'}</button>` : ''}
        ${'serviceWorker' in navigator ? `<button class="btn${S.offline ? ' busy' : ''}" id="btn-offline"${S.offline ? ` disabled style="--prog:${S.offline.done / S.offline.total * 100}%"` : ''}>${saved ? 'Offline kaarten bijwerken' : 'Bewaar offline'}</button>` : ''}
      </div>
      <div class="ac-note" id="ac-note">${S.offline ? `Kaarten opslaan… ${Math.round(S.offline.done / S.offline.total * 100)}%` : S.offlineMsg ? esc(S.offlineMsg) : saved ? `Offline bewaard op ${esc(fmtDate(saved.slice(0, 10)))}.` : 'Kaarten van alle etappes, ongeveer 30 MB. Doe het op wifi.'}</div>
    </section>`;
  }
  function bindAppCard() {
    const ib = $('#btn-install'), ob = $('#btn-offline'), note = $('#ac-note');
    if (ib) ib.onclick = async () => {
      if (S.installEvt) { S.installEvt.prompt(); const r = await S.installEvt.userChoice.catch(() => null); S.installEvt = null; if (r && r.outcome === 'accepted') ib.remove(); return; }
      note.innerHTML = 'Open deze pagina in <b>Safari</b>, tik op <b>Deel</b> <span aria-hidden="true">⎙</span> en kies <b>Zet op beginscherm</b>.';
    };
    if (ob) ob.onclick = () => saveOffline(ob, note);
  }
  function tileXY(lat, lng, z) {
    const n = 2 ** z, x = Math.floor((lng + 180) / 360 * n), r = lat * Math.PI / 180;
    return [x, Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n)];
  }
  async function saveOffline(btn, note) {
    const reg = await navigator.serviceWorker.ready.catch(() => null);
    if (!reg || !reg.active) { note.textContent = 'Nog even geduld, de app wordt klaargezet. Probeer het zo opnieuw.'; return; }
    btn.disabled = true; note.textContent = 'Kaarten verzamelen…'; S.offlineMsg = null;
    const urls = new Set(), gpxs = riding().flatMap(({ i }) => [gpxOf(i, 'long'), gpxOf(i, 'short')]).filter(Boolean);
    let vt = null;
    try { const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json(); vt = tj.tiles && tj.tiles[0]; } catch (e) {}
    const dem = 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png';
    const add = (tpl, z, x, y) => { if (tpl) urls.add(tpl.replace('{z}', z).replace('{x}', x).replace('{y}', y)); };
    let s = 90, w = 180, n = -90, e = -180;
    gpxs.forEach(g => g.points.forEach(p => { s = Math.min(s, p.lat); n = Math.max(n, p.lat); w = Math.min(w, p.lng); e = Math.max(e, p.lng); }));
    for (let z = 6; z <= 12; z++) {   // the whole area, overview zooms
      const [x0, y0] = tileXY(n + .02, w - .03, z), [x1, y1] = tileXY(s - .02, e + .03, z);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { add(vt, z, x, y); add(dem, z, x, y); }
    }
    gpxs.forEach(g => g.points.forEach((p, k) => {   // close to the road: stage view and flyover
      if (k % 4) return;
      const [x, y] = tileXY(p.lat, p.lng, 13); add(vt, 13, x, y); add(dem, 13, x, y);
      const [a, b] = tileXY(p.lat, p.lng, 14); add(dem, 14, a, b);
    }));
    ['Noto Sans Regular', 'Noto Sans Bold', 'Noto Sans Italic'].forEach(f => ['0-255', '256-511', '8192-8447'].forEach(r => urls.add(`https://tiles.openfreemap.org/fonts/${encodeURIComponent(f)}/${r}.pbf`)));
    // photos of the named cols
    const cols = riding().flatMap(({ i }) => climbsOf(i, 'long')).filter(c => c.named && c.col);
    for (const c of cols) { await loadWiki(c.col).catch(() => {}); const v = S.wiki[c.col.name]; if (v && v.img) urls.add(v.img); }
    const list = [...urls];
    const ch = new MessageChannel();
    ch.port1.onmessage = ev => {
      const { done, total, failed } = ev.data;
      S.offline = done === total ? null : ev.data;
      const b = $('#btn-offline'), nt = $('#ac-note');   // looked up each time: the panel may have re-rendered
      if (done === total) {
        store.set('rb27-offline-at', new Date().toISOString());
        S.offlineMsg = failed > total * 0.2 ? `Deels gelukt (${total - failed} van ${total}). Probeer het later nog eens.` : 'Klaar. Alle etappes werken nu ook zonder bereik.';
      }
      if (b) { b.disabled = !!S.offline; b.classList.toggle('busy', !!S.offline); b.style.setProperty('--prog', (done / total * 100) + '%'); if (!S.offline) b.textContent = 'Offline kaarten bijwerken'; }
      if (nt) nt.textContent = S.offline ? `Kaarten opslaan… ${Math.round(done / total * 100)}%` : S.offlineMsg;
    };
    reg.active.postMessage({ type: 'prefetch', urls: list }, [ch.port2]);
  }
  function initApp() {
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      const hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
        reg.update().catch(() => {});
        // look for a new version whenever the app comes back to the foreground
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
      }).catch(() => {});
      // a new version took over: reload once so the new page, icons and data show at once
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded && !S.fly) { reloaded = true; location.reload(); } });
    }
    addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.installEvt = e; if (S.view === 'week') render(false); });
    addEventListener('appinstalled', () => { S.installEvt = null; if (S.view === 'week') render(false); });
    const net = () => document.body.classList.toggle('is-offline', !navigator.onLine);
    addEventListener('online', net); addEventListener('offline', net); net();
  }

  // ── boot ────────────────────────────────────────────────────────────────
  async function boot() {
    bindGlobal();
    initApp();
    initMap();
    await SheetSource.loadAll();
    S.trip = window.TRIP_2027 || null;
    if (!S.trip) { $('#panel').innerHTML = '<div class="panel-inner"><h1 class="mega" style="font-size:64px">Even geduld</h1><p class="fun">Het planningssheet kon niet gelezen worden. Probeer het later opnieuw.</p></div>'; return; }
    AutoData.attach(shim);
    if (S.trip.center) S.map.jumpTo({ center: S.trip.center });
    route();
    loadStandings();
  }
  boot();

  // exposed for debugging and tests
  window.RB27 = { S, climbsOf, startFly, stopFly, route, render };
})();
