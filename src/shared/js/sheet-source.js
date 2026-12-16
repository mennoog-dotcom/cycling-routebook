/* Sheet source — builds a trip from the planning Google Sheet.
 *
 * The sheet is the single source of truth. Swapping a route = typing another
 * route number (or name) next to a day in the sheet; the site follows on the
 * next page load. No trip.js, no "bake edits" step.
 *
 * Read order: live sheet (xlsx export, all tabs) → live sheet per tab (gviz
 * CSV) → bundled snapshot. Recognised tabs (names are case-insensitive):
 *
 *   Rittenschema  top: day table (Dag | Rit | Kms | HM | … | Strava | Comments |
 *                 segment link | Korte route | … ), below "INPUT": the route
 *                 library (nr | naam | km | hm | … | strava | comments | segment
 *                 link | korte route …). A day can point to a library route by
 *                 number or name.
 *   Sheet9 / Renners   name | strava athlete URL, plus "Daily segments" rows.
 *   Trip     (optional) key | value: titel, bestemming, basis, start (date)
 *   Schema   (optional) Dag | Thema | Titel | Beschrijving | Alternatief | Notitie
 *   Stops    (optional) Rit | Km | Type (koffie/lunch/water/foto) | Naam | Notitie
 *   Cols     (optional) Rit | Naam | Top (m) | Link — overrides auto col names
 */
import { SOURCES } from '../trips/index.js';

export const SheetSource = {
  DAY_NAMES: { za: 'Zaterdag', zo: 'Zondag', ma: 'Maandag', di: 'Dinsdag', wo: 'Woensdag', do: 'Donderdag', vr: 'Vrijdag', vrij: 'Vrijdag' },
  XLSX_URL: 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js',

  // { <year>: { trip, competition } } for every sheet-driven trip that could be read
  async loadAll() {
    const out = {};
    await Promise.all(SOURCES.map(async src => {
      let tabs = null, mode = 'live';
      try { tabs = await this._fetchXlsx(src.sheetId); } catch (e) { tabs = null; }
      if (!tabs) { try { tabs = await this._fetchGviz(src.sheetId); } catch (e) { tabs = null; } }
      if (!tabs) {
        const snap = src.snapshot;
        if (!snap) return;
        tabs = {}; Object.entries(snap.tabs).forEach(([k, v]) => tabs[k.toLowerCase()] = this.parseCsv(v));
        mode = 'snapshot:' + (snap.takenAt || '');
      }
      try {
        const { trip, competition } = this.build(src, tabs);
        trip.sourceMode = mode;
        trip.bundled = src.bundled;   // tracks, OSM names and geocoded address (see auto-data.js)
        out[src.year] = { trip, competition };
      } catch (e) { console.warn('Sheet kon niet gelezen worden', e); }
    }));
    return out;
  },

  // ── fetching ────────────────────────────────────────────────────────────
  async _fetchXlsx(id) {
    await this._loadScript(this.XLSX_URL, () => window.XLSX);
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`, { credentials: 'omit' });
    if (!r.ok) throw new Error('xlsx ' + r.status);
    const buf = await r.arrayBuffer();
    const head = new Uint8Array(buf.slice(0, 2));
    if (head[0] !== 0x50 || head[1] !== 0x4b) throw new Error('not a spreadsheet (sheet not shared?)');
    const wb = XLSX.read(buf, { type: 'array' });
    const tabs = {};
    wb.SheetNames.forEach(n => tabs[n.trim().toLowerCase()] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '', raw: true }));
    return tabs;
  },

  async _fetchGviz(id) {
    const names = ['Rittenschema', 'Sheet9', 'Renners', 'Trip', 'Schema', 'Stops', 'Cols'];
    const get = n => fetch(`https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&headers=0&sheet=${encodeURIComponent(n)}`, { credentials: 'omit' })
      .then(r => r.ok ? r.text() : null).catch(() => null);
    const texts = await Promise.all(names.map(get));
    if (!texts[0]) return null;
    const tabs = {};
    // gviz silently serves the FIRST tab for unknown names: drop duplicates of it
    names.forEach((n, i) => { if (texts[i] && (i === 0 || texts[i] !== texts[0])) tabs[n.toLowerCase()] = this.parseCsv(texts[i]); });
    return tabs;
  },

  _loadScript(url, ready) {
    if (ready()) return Promise.resolve();
    return new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = url; s.onload = res; s.onerror = rej;
      document.head.appendChild(s);
    });
  },

  parseCsv(text) {
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  },

  // ── helpers ─────────────────────────────────────────────────────────────
  clean(v) { return String(v ?? '').replace(/[<>]/g, '').trim(); },
  num(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return v;
    let s = String(v).trim().replace(/\s|m$|km$/gi, '');
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
    else if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(',', '.');
    const n = parseFloat(s); return isFinite(n) ? n : null;
  },
  // "6 Chem. du Frenat, 88160 Fresse-sur-Moselle, France" → "Fresse-sur-Moselle"
  town(addr) { const m = String(addr || '').match(/\b\d{4,5}\s+([^,\d]+?)\s*(,|$)/); return m ? m[1].trim() : ''; },
  url(v) { const s = String(v ?? '').trim(); return /^https:\/\//.test(s) ? s : ''; },
  stravaId(u) { const m = String(u || '').match(/routes\/(\d+)/); return m ? m[1] : null; },
  segmentId(v) { const s = String(v ?? '').trim(); const m = s.match(/segments\/(\d+)/); return m ? +m[1] : (/^\d{3,}$/.test(s) ? +s : null); },
  date(v) {
    if (typeof v === 'number' && v > 30000) return new Date(Math.round((v - 25569) * 864e5)).toISOString().slice(0, 10);
    const s = String(v ?? '').trim();
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return null;
  },
  addDays(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); },
  table(rows) {
    if (!rows) return [];
    const h = rows.findIndex(r => r.filter(c => String(c).trim()).length >= 2);
    if (h < 0) return [];
    const heads = rows[h].map(c => String(c).trim().toLowerCase());
    return rows.slice(h + 1).filter(r => r.some(c => String(c).trim())).map(r => {
      const o = {}; heads.forEach((k, i) => { if (k && !(k in o)) o[k] = r[i]; }); return o;
    });
  },
  pick(o, keys) { for (const k of keys) for (const h in o) if (h.startsWith(k) && String(o[h]).trim() !== '') return o[h]; return ''; },

  // ── build ───────────────────────────────────────────────────────────────
  build(src, tabs) {
    const C = this;
    const lib = [];
    const mk = (o, fallback) => {
      const strava = C.url(o.strava);
      // a short variant with only a Strava link is named after its long route
      const name = C.clean(o.name) || (strava && fallback ? fallback + ' (kort)' : ''); if (!name) return null;
      const km0 = C.num(o.km), km = km0 == null ? km0 : Math.round(km0 * 10) / 10, hm = C.num(o.hm);
      return { key: C.stravaId(strava) || 'r-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), id: C.clean(o.id), name, km, hm,
        hmPerKm: km && hm ? Math.round(hm / km * 10) / 10 : null, duration: C.clean(o.duur) || null, strava,
        stravaId: C.stravaId(strava), segment: C.segmentId(o.segment), comments: C.clean(o.text), type: o.type || 'lang', cols: [], stops: [] };
    };
    const add = r => { if (!r) return null; const ex = lib.find(x => x.key === r.key); if (ex) return ex; lib.push(r); return r; };
    const find = ref => {
      if (ref === '' || ref == null) return null;
      const s = String(ref).trim().toLowerCase(), id = C.stravaId(ref);
      return lib.find(r => (id && r.key === id) || r.id.toLowerCase() === s || r.name.toLowerCase() === s)
        || lib.find(r => s.length > 3 && r.name.toLowerCase().includes(s)) || null;
    };

    // Trip tab
    const kv = {};
    (tabs.trip || []).forEach(r => { const k = C.clean(r[0]).toLowerCase(); if (k) kv[k] = r[1]; });

    // Route library + schedule from Rittenschema
    const rs = tabs.rittenschema || [];
    const inp = rs.findIndex(r => C.clean(r[0]).toUpperCase() === 'INPUT');
    if (inp >= 0) for (const r of rs.slice(inp + 1)) {
      const L = add(mk({ id: r[0], name: r[1], km: r[2], hm: r[3], duur: r[5], strava: r[6], text: r[7], segment: r[8] }));
      const S = add(mk({ id: C.clean(r[0]) + 'k', name: r[9], km: r[10], hm: r[11], duur: r[13], strava: r[14], text: r[15], segment: r[16], type: 'kort' }, L && L.name));
      if (L && S) L.shortKey = S.key;
    }
    const sched = [];
    const dh = rs.findIndex(r => C.clean(r[0]).toLowerCase() === 'dag');
    if (dh >= 0) for (const r of rs.slice(dh + 1, inp >= 0 ? inp : undefined)) {
      const lab = C.clean(r[0]); if (!lab || /totaal/i.test(r[1])) break;
      const L = find(r[1]) || (C.url(r[6]) ? add(mk({ name: r[1], km: r[2], hm: r[3], duur: r[5], strava: r[6], text: r[7], segment: r[8] })) : null);
      const S = (C.stravaId(r[14]) && lib.find(x => x.key === C.stravaId(r[14]))) || find(r[9])
        || (C.url(r[14]) ? add(mk({ name: r[9], km: r[10], hm: r[11], duur: r[13], strava: r[14], text: r[15], segment: r[16], type: 'kort' }, L && L.name)) : null);
      sched.push({ label: lab, L, S: S || (L && L.shortKey ? lib.find(x => x.key === L.shortKey) : null),
        note: L ? C.clean(r[7]) : C.clean(r[1]), segLong: C.segmentId(r[8]), segShort: C.segmentId(r[16]) });
    }
    if (!sched.length) ['Za', 'Zo', 'Ma', 'Di', 'Wo', 'Do', 'Vrij'].forEach(l => sched.push({ label: l }));

    // Nothing planned yet → provisional order, so the book is useful from day one
    const planned = sched.some(d => d.L);
    if (!planned) {
      lib.filter(r => r.type !== 'kort').forEach((r, i) => {
        if (sched[i]) { sched[i].L = r; sched[i].S = r.shortKey ? lib.find(x => x.key === r.shortKey) : null; sched[i].provisional = true; }
      });
    }

    // Riders + daily segments (Sheet9 / Renners)
    const riders = [], segRows = {};
    let address = C.clean(kv.adres || kv.huisadres || kv.verblijf) || '';
    const rtab = tabs.renners || tabs.sheet9 || [];
    let inSeg = false;
    rtab.forEach(r => {
      const a = C.clean(r[0]), b = String(r[1] ?? '');
      const m = b.match(/strava\.com\/athletes\/(\d+)/);
      if (m && a) riders.push({ id: m[1], name: a });
      // "Huisadres | 6 Chemin …, 88160 Fresse-sur-Moselle": where we stay
      if (/^(huis|adres|verblijf|accommodatie|onderkomen|basis)/i.test(a) && C.clean(r[1]) && !address) { address = C.clean(r[1]); return; }
      if (/daily segments/i.test(a)) { inSeg = true; return; }
      if (inSeg && a) segRows[a.toLowerCase()] = { date: C.date(r[1]), long: C.segmentId(r[2]), short: C.segmentId(r[3]) };
    });

    // Dates: Trip tab "start", else daily-segment dates of this year
    // Trip tab start wins; else the date in the trip config; else last year's + 364 days
    let start = C.date(kv.start || kv.startdatum || kv.datum) || C.date(src.start), startEstimated = false;
    if (!start) {
      const first = segRows[sched[0].label.toLowerCase()];
      if (first && first.date && first.date.startsWith(String(src.year))) start = first.date;
      // Only last year's dates in the sheet: assume the same week (364 days =
      // same weekday) and flag it, so countdown and weather work from day one.
      else if (first && first.date && first.date.startsWith(String(src.year - 1))) { start = C.addDays(first.date, 364); startEstimated = true; }
    }

    // Optional tabs
    const schema = {};
    C.table(tabs.schema).forEach(o => { const d = C.clean(C.pick(o, ['dag'])).toLowerCase(); if (d) schema[d] = o; });
    C.table(tabs.stops).forEach(o => {
      const r = find(C.pick(o, ['rit', 'route'])), km = C.num(C.pick(o, ['km']));
      if (r && km != null) r.stops.push({ km, type: C.clean(C.pick(o, ['type'])).toLowerCase(), name: C.clean(C.pick(o, ['naam', 'plek'])), note: C.clean(C.pick(o, ['notitie', 'opmerking'])) });
    });
    C.table(tabs.cols).forEach(o => {
      const r = find(C.pick(o, ['rit', 'route'])), name = C.clean(C.pick(o, ['naam', 'col']));
      if (r && name) r.cols.push({ name, summitEle: C.num(C.pick(o, ['top', 'hoogte', 'ele'])), cyclingcolsUrl: C.url(C.pick(o, ['link', 'url'])) || null, fromSheet: true });
    });

    const route = r => r ? { ...r, cols: r.cols.slice(), stops: r.stops.slice() } : null;
    const days = sched.map((d, i) => {
      const id = d.label.toLowerCase();
      const ex = schema[id] || {};
      const L = route(d.L), S = route(d.S);
      const seg = segRows[id] || {};
      const segL = d.segLong || seg.long || (L && L.segment) || null, segS = d.segShort || seg.short || (S && S.segment) || segL;
      return {
        id, label: this.DAY_NAMES[id] || d.label, short: d.label, dayNum: i + 1,
        date: start ? C.addDays(start, i) : null,
        theme: C.clean(C.pick(ex, ['thema'])) || '',
        funName: C.clean(C.pick(ex, ['titel', 'naam'])) || '',
        emoji: '', description: C.clean(C.pick(ex, ['beschrijving', 'omschrijving'])) || '',
        alternative: C.clean(C.pick(ex, ['alternatief'])) || null,
        comments: C.clean(C.pick(ex, ['notitie'])) || d.note || (L ? '' : 'Rustdag'),
        longRoute: L, shortRoute: S && (!L || S.key !== L.key) ? S : null,
        timedSegment: segL ? { name: 'KOM-segment', stravaUrl: `https://www.strava.com/segments/${segL}` } : null,
        segLong: segL, segShort: segS, provisional: !!d.provisional, autoText: {}
      };
    });

    const trip = {
      year: src.year,
      destination: C.clean(kv.bestemming || kv.titel) || src.destination,
      basecamp: C.clean(kv.basis) || C.town(address) || src.basecamp,
      address: address || null,
      center: src.center, defaultZoom: src.defaultZoom,
      days, library: lib, riders, start, planned, startTime: C.clean(kv.starttijd || kv.vertrek || kv.vertrektijd) || null, startEstimated, end: C.date(kv.eind || kv.einddatum || kv.terug) || C.date(src.end) || null,
      useRouteTracks: true, backendUrl: src.backendUrl, sheetId: src.sheetId
    };

    let competition = null;
    const stages = days.map((d, i) => d.date && d.segLong ? { slot: i, date: d.date, label: d.funName || (d.longRoute && d.longRoute.name) || d.label, segLong: d.segLong, segShort: d.segShort } : null).filter(Boolean);
    if (stages.length && riders.length) competition = {
      tripStart: days[0].date, tripEnd: days[days.length - 1].date,
      pointsScale: [10, 8, 6, 5, 4, 3, 2, 1], backendUrl: src.backendUrl,
      stages, riders, fromSheet: true, standings: { sample: false, updatedAt: null, stageResults: {} }
    };
    return { trip, competition };
  }
};
