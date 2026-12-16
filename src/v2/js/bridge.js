// Temporary: hands the ES modules to app.js, until that is a module too.
import { GPXParser } from '../../shared/js/gpx-parser.js';
import { RaceStyle } from '../../shared/js/race-style.js';
import { SheetSource } from '../../shared/js/sheet-source.js';
import { AutoData } from '../../shared/js/auto-data.js';
import { SOURCES } from '../../shared/trips/index.js';

Object.assign(window, { GPXParser, RaceStyle, SheetSource, AutoData, SOURCES });
