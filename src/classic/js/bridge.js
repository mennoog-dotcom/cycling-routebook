// Temporary: hands the ES modules to the classic scripts, until those are modules too.
import { GPXParser } from '../../shared/js/gpx-parser.js';
import { RaceStyle } from '../../shared/js/race-style.js';
import { SheetSource } from '../../shared/js/sheet-source.js';
import { AutoData } from '../../shared/js/auto-data.js';
import trip2026 from '../trips/2026-annecy/trip.js';
import gpxBundle from '../trips/2026-annecy/gpx-bundle.js';
import competition2026 from '../trips/2026-annecy/competition.js';

Object.assign(window, { GPXParser, RaceStyle, SheetSource, AutoData, TRIP_2026: trip2026, GPX_BUNDLE: gpxBundle, COMPETITION_2026: competition2026 });
