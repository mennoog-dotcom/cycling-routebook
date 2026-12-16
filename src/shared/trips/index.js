/* The sheet-driven trips, each with its config and the data bundled for it.
 * A new sheet-driven trip is added here. */
import config2027 from './2027-vogezen/config.js';
import tracks2027 from './2027-vogezen/routes.js';
import { OSM_FALLBACK, ROUTEBOOK_GEO } from './2027-vogezen/osm.js';

export const SOURCES = [
  { ...config2027, bundled: { tracks: tracks2027, osm: OSM_FALLBACK, geo: ROUTEBOOK_GEO } }
];
