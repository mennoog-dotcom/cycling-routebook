/* Week strip: every day's profile side by side on one height scale, like the
 * route poster of a grand tour. */
import { RaceStyle } from '../../shared/js/race-style.js';
import { ChartView } from './chart-view.js';
import { MapView } from './map-view.js';

export const WeekStrip = {
  render(app, rt) {
    const days = app.trip.days;
    const items = days.map((d, i) => {
      const r = d[rt === 'short' ? 'shortRoute' : 'longRoute'] || d.longRoute;
      const key = `${i}-${r === d.shortRoute ? 'short' : 'long'}`;
      return { d, i, r, gpx: r ? app.gpxCache[key] : null };
    });
    const withGpx = items.filter(x => x.gpx);
    if (!withGpx.length) return '';
    const maxEle = Math.max(...withGpx.map(x => Math.max(...x.gpx.points.map(p => p.ele))));
    const minEle = Math.min(...withGpx.map(x => Math.min(...x.gpx.points.map(p => p.ele))));
    const maxKm = Math.max(...withGpx.map(x => x.gpx.totalDistM / 1000));
    const W = 120, H = 54, base = Math.max(0, Math.floor((minEle - 100) / 100) * 100);
    const y = e => H - 4 - (e - base) / (maxEle - base) * (H - 12);
    const cells = items.map(({ d, i, r, gpx }) => {
      const slot = days[i];
      const head = `<div class="ws-cell-head"><b>${slot.short || String(slot.label).slice(0, 2)}</b>${r ? ` ${RaceStyle.pictogram(RaceStyle.stageType(r, gpx), 16)}` : ''}</div>`;
      if (!r) return `<div class="ws-cell rest" title="Rustdag"><div class="ws-cell-head"><b>${slot.short || String(slot.label).slice(0, 2)}</b></div><div class="ws-rest">😴</div></div>`;
      let svg = '';
      if (gpx) {
        const km = gpx.totalDistM / 1000, w = W * km / maxKm;
        const step = Math.max(1, Math.floor(gpx.points.length / 160));
        let line = '';
        for (let k = 0; k < gpx.points.length; k += step) {
          const p = gpx.points[k];
          line += `${k ? 'L' : 'M'}${(p.cumDist / 1000 / maxKm * W).toFixed(1)} ${y(p.ele).toFixed(1)}`;
        }
        const color = MapView.DAY_COLORS[i] || '#FC4C02';
        const tops = gpx.climbs.map(c => {
          const cat = ChartView.categorize(c); if (!cat) return '';
          const t = gpx.points[c.endIdx];
          return `<circle cx="${(t.cumDist / 1000 / maxKm * W).toFixed(1)}" cy="${(y(t.ele) - 3).toFixed(1)}" r="2.6" fill="${RaceStyle.CAT_COLORS[cat]}"/>`;
        }).join('');
        svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="ws-svg" aria-hidden="true">
          <path d="${line} L${w.toFixed(1)} ${H} L0 ${H} Z" fill="${color}" fill-opacity=".28"/>
          <path d="${line}" fill="none" stroke="${color}" stroke-width="1.4" vector-effect="non-scaling-stroke"/>${tops}</svg>`;
      } else svg = `<div class="ws-rest">…</div>`;
      return `<button class="ws-cell" data-action="openDay" data-idx="${i}" data-rt="${r === d.shortRoute ? 'short' : 'long'}" title="${app._esc(r.name || '')}">${head}${svg}
        <div class="ws-cell-foot">${Math.round(r.km)} km<br>${(r.hm || 0).toLocaleString('nl-NL')} hm</div></button>`;
    }).join('');
    return `<div class="week-strip-wrap"><div class="ws-title">De week in profiel <span>zelfde schaal · ${base}–${Math.round(maxEle)} m</span></div><div class="week-strip">${cells}</div></div>`;
  }
};
