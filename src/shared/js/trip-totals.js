/* Trip totals (riding days, km, hm) for the trip cards on the landing page.
 * Km and hm count the long route of each day. */
const TripTotals = {
  of(trip) {
    const days = trip && Array.isArray(trip.days) ? trip.days : [];
    return {
      riding: days.filter((d) => d.longRoute || d.shortRoute).length,
      km: days.reduce((s, d) => s + (d.longRoute?.km || 0), 0),
      hm: days.reduce((s, d) => s + (d.longRoute?.hm || 0), 0),
    };
  },

  // "6 ritdagen · 504 km · 13.863 hm" as spans, or '' when the trip has no riding days (yet)
  html(trip) {
    const t = this.of(trip);
    if (!t.riding) return "";
    return `<span>${t.riding} ritdagen</span><span>${Math.round(t.km)} km</span><span>${t.hm.toLocaleString("nl-NL")} hm</span>`;
  },

  // Fill every <… class="totals" data-trip="<year>"> element from window.TRIP_<year>
  show(year) {
    const trip = window[`TRIP_${year}`];
    document.querySelectorAll(`.totals[data-trip="${year}"]`).forEach((el) => {
      el.innerHTML = this.html(trip);
    });
  },
};
