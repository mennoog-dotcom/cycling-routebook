/* Race-style presentation, borrowed from how the Tour, Giro and Vuelta
 * present their stages:
 *   - stage-type pictogram (vlak / heuvelachtig / bergrit / aankomst bergop)
 *   - doorkomsttijden: expected passing times at each col and stop for three
 *     riding paces, like the "horaire" / "cronotabella" of a race road book
 * Everything is computed from the track; nothing to fill in.
 */
export const RaceStyle = {
  CAT_COLORS: { HC: '#7c3aed', 1: '#dc2626', 2: '#ea580c', 3: '#ca8a04', 4: '#16a34a' },

  // ── stage type ──────────────────────────────────────────────────────────
  stageType(route, gpx) {
    if (!route) return null;
    const hpk = route.hmPerKm || (route.km ? (route.hm || 0) / route.km : 0);
    let summitFinish = false;
    if (gpx && gpx.climbs.length) {
      const last = gpx.climbs[gpx.climbs.length - 1];
      summitFinish = gpx.totalDistM / 1000 - last.endDistKm < 1.5 && last.gain >= 300;
    }
    if (summitFinish) return { key: 'top', label: 'Aankomst bergop' };
    if (hpk >= 17) return { key: 'berg', label: 'Bergrit' };
    if (hpk >= 9) return { key: 'heuvel', label: 'Heuvelrit' };
    return { key: 'vlak', label: 'Vlakke rit' };
  },
  pictogram(type, size = 22) {
    if (!type) return '';
    const p = {
      vlak: 'M2 15 H30',
      heuvel: 'M2 15 Q7 9 11 13 T19 11 T30 15',
      berg: 'M2 16 L9 8 L13 12 L19 4 L25 12 L30 16',
      top: 'M2 16 L10 12 L16 13 L24 6 L28 3'
    }[type.key];
    const flag = type.key === 'top' ? '<path d="M28 3 V-2 L32 0 L28 1" fill="currentColor" stroke="none"/>' : '';
    return `<svg class="stage-picto" viewBox="0 -3 34 21" width="${size}" height="${Math.round(size * 0.62)}" aria-label="${type.label}" role="img"><path d="${p}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>${flag}</svg>`;
  },

  // ── passing times ───────────────────────────────────────────────────────
  PACES: [
    { key: 'rustig', label: 'Rustig', flat: 24, vam: 650, down: 32 },
    { key: 'gem', label: 'Gemiddeld', flat: 27, vam: 800, down: 36 },
    { key: 'snel', label: 'Snel', flat: 31, vam: 1000, down: 42 }
  ],
  STOP_MIN: { koffie: 20, lunch: 45, eten: 45, water: 5 },

  // hours from start at every track point for one pace
  _hours(gpx, pace) {
    const P = gpx.points, out = [0];
    for (let i = 1; i < P.length; i++) {
      const dk = (P[i].cumDist - P[i - 1].cumDist) / 1000;
      if (dk <= 0) { out.push(out[i - 1]); continue; }
      const g = (P[i].ele - P[i - 1].ele) / (dk * 1000);
      let v = pace.flat;
      if (g > 0.02) v = Math.min(pace.flat, pace.vam / 1000 / g);
      else if (g < -0.03) v = pace.down;
      out.push(out[i - 1] + dk / Math.max(6, v));
    }
    return out;
  },

  timetable(app, route, gpx, climbs) {
    if (!gpx || !route) return '';
    const P = gpx.points;
    const idxAt = km => { let k = 0; while (k < P.length - 1 && P[k].cumDist / 1000 < km) k++; return k; };
    const rows = [{ idx: 0, label: 'Vertrek', sub: app.trip.basecamp || '', icon: '🚩' }];
    (climbs || []).forEach((c, n) => {
      const cat = app._climbCategory(c);
      rows.push({ idx: c.endIdx, label: c.colName || `Klim ${n + 1}`, sub: `${Math.round(c.endEle)} m`, cat });
    });
    (route.stops || []).forEach(s => {
      const type = (s.type || '').toLowerCase();
      rows.push({ idx: idxAt(s.km), label: s.name || type || 'Stop', sub: s.note || '', icon: /lunch|eten/.test(type) ? '🍽️' : '☕', stopMin: this.STOP_MIN[type] ?? 20 });
    });
    const endKm = gpx.totalDistM / 1000;
    for (let k = rows.length - 1; k > 0; k--) if (rows[k].cat && endKm - P[rows[k].idx].cumDist / 1000 < 0.3) rows.splice(k, 1);
    rows.push({ idx: P.length - 1, label: 'Finish', sub: '', icon: '🏁' });
    rows.sort((a, b) => a.idx - b.idx);

    const start = this._startMinutes(app.trip.startTime);
    const hrs = this.PACES.map(p => this._hours(gpx, p));
    const fmt = m => { m = Math.round(m); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
    const body = rows.map(r => {
      const cells = this.PACES.map((p, k) => {
        const pause = rows.filter(x => x.stopMin && x.idx < r.idx).reduce((s, x) => s + x.stopMin, 0);
        return `<td>${fmt(start + hrs[k][r.idx] * 60 + pause)}</td>`;
      }).join('');
      const badge = r.cat ? `<span class="tt-cat cat-${r.cat}">${r.cat}</span>` : `<span class="tt-ico">${r.icon || ''}</span>`;
      return `<tr${r.cat ? ' class="tt-col"' : ''}><td class="tt-km">${(P[r.idx].cumDist / 1000).toFixed(1)}</td><td class="tt-name">${badge}${app._esc(r.label)}${r.sub ? `<small>${app._esc(r.sub)}</small>` : ''}</td>${cells}</tr>`;
    }).join('');
    const total = hrs.map(h => h[h.length - 1]);
    const dur = h => `${Math.floor(h)}u${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;
    return `<section class="day-section timetable">
      <h3>Doorkomsttijden</h3>
      <p class="tt-note">Vertrek ${fmt(start)}${app.trip.startTime ? '' : ' (standaard)'} · rijtijd ${total.map(dur).join(' / ')} · geschat uit het profiel, pauzes meegerekend</p>
      <div class="tt-scroll"><table class="tt"><thead><tr><th>km</th><th></th>${this.PACES.map(p => `<th title="vlak ${p.flat} km/u · klimmen ${p.vam} m/u">${p.label}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>
    </section>`;
  },
  _startMinutes(s) {
    const m = String(s || '').match(/(\d{1,2})[:.u](\d{2})/);
    return m ? +m[1] * 60 + +m[2] : 9 * 60 + 30;
  }
};
