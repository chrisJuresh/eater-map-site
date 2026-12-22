// Writes the files the site actually loads, into src/lib/generated/. Vite gives each a
// content hash in its name, so browsers can keep them for good.
//
//   places.json    every restaurant, with what the dots, filters and lists need
//   details.json   the rest of each one by id: descriptions, guides, links. Seven
//                  times the size, so it follows once the dots are up
//   stations.json, journeys.json  static/'s, as they are
//   rail-*.bin     static/tube-lines.geojson cut into map tiles. As GeoJSON, every phone
//                  parsed 6 MB and did this cutting itself on every visit. Same
//                  library and settings as MapLibre uses for GeoJSON, so it draws the same
//
//   node scripts/site-data.mjs     (run by `pnpm build` and `pnpm dev`)

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { RAIL_LAYER, RAIL_MAX_ZOOM, encodePack, packName } from '../src/lib/map/railPacks.js';

const OUT = 'src/lib/generated';
const DETAIL_FIELDS = ['descriptions', 'sources', 'websiteUrls', 'phones', 'bookings', 'googleMapsUrl'];
// Each is one of the list above over again, for data that has no list.
const SINGLES = { description: 'descriptions', pageTitle: 'sources', entryUrl: 'sources', websiteUrl: 'websiteUrls', phone: 'phones' };

const isEmpty = (value) => value == null || value === '' || (Array.isArray(value) && !value.length);

/** One restaurant in its two halves. */
export function splitRestaurant(restaurant) {
  const place = {};
  const details = {};
  for (const [key, value] of Object.entries(restaurant)) {
    if (isEmpty(value)) continue;
    if (key in SINGLES) {
      if (isEmpty(restaurant[SINGLES[key]])) details[key] = value;
    } else if (DETAIL_FIELDS.includes(key)) details[key] = value;
    else place[key] = value;
  }
  // Its rating, kind and price are in the lists; its line of text is only in the details.
  if (place.google?.text) {
    details.google = place.google;
    const { text, ...listed } = place.google;
    if (Object.keys(listed).length) place.google = listed;
    else delete place.google;
  }
  return { place, details };
}

const EXTENT = 8192; // MapLibre's own tile units
const UNITS_PER_PX = EXTENT / 512;

function tileRange(bounds, z) {
  const n = 2 ** z;
  const x = (lon) => Math.floor(((lon + 180) / 360) * n);
  const y = (lat) => {
    const sin = Math.sin((lat * Math.PI) / 180);
    return Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n);
  };
  const clamp = (v) => Math.min(n - 1, Math.max(0, v));
  // One further each way: a tile also holds what lies just outside it.
  return [clamp(x(bounds[0]) - 1), clamp(x(bounds[2]) + 1), clamp(y(bounds[3]) - 1), clamp(y(bounds[1]) + 1)];
}

function boundsOf(features) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const visit = (c) => {
    if (typeof c[0] !== 'number') return c.forEach(visit);
    b[0] = Math.min(b[0], c[0]);
    b[1] = Math.min(b[1], c[1]);
    b[2] = Math.max(b[2], c[0]);
    b[3] = Math.max(b[3], c[1]);
  };
  for (const feature of features) visit(feature.geometry.coordinates);
  return b;
}

/** Pack name → its tiles, `z/x/y` → bytes. */
export function railTiles({ features }) {
  const index = new GeoJSONVT(
    { type: 'FeatureCollection', features },
    { buffer: 128 * UNITS_PER_PX, tolerance: 0.375 * UNITS_PER_PX, extent: EXTENT, maxZoom: RAIL_MAX_ZOOM }
  );
  const bounds = boundsOf(features);
  const packs = new Map();
  for (let z = 0; z <= RAIL_MAX_ZOOM; z++) {
    const [x0, x1, y0, y1] = tileRange(bounds, z);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const tile = index.getTile(z, x, y);
        // Stations are only drawn from zoom 10 (see style.js).
        const all = (tile?.features ?? []).filter((f) => z >= 10 || !f.tags.station);
        if (!all.length) continue;
        // The grey base is thousands of two-point stubs, all alike: one feature does.
        const base = all.filter((f) => f.tags.base === true);
        const rest = all.filter((f) => f.tags.base !== true);
        const merged = base.length ? [{ type: 2, tags: { base: true }, geometry: base.flatMap((f) => f.geometry) }] : [];
        const bytes = fromGeojsonVt({ [RAIL_LAYER]: { ...tile, features: [...merged, ...rest] } }, { version: 2, extent: EXTENT });
        const name = packName(z, x, y);
        if (!packs.has(name)) packs.set(name, new Map());
        packs.get(name).set(`${z}/${x}/${y}`, bytes);
      }
    }
  }
  return packs;
}

function main() {
  const DATA = 'static/data/restaurants.json';
  rmSync(OUT, { recursive: true, force: true }); // only ever holds what is written below
  mkdirSync(OUT, { recursive: true });
  const write = (name, body) => writeFileSync(join(OUT, name), body);

  if (existsSync(DATA)) {
    const { stats, restaurants } = JSON.parse(readFileSync(DATA, 'utf8'));
    const halves = restaurants.map(splitRestaurant);
    write('places.json', JSON.stringify({ stats, restaurants: halves.map((h) => h.place) }));
    write('details.json', JSON.stringify(Object.fromEntries(halves.map((h) => [h.place.id, h.details]))));
  } else {
    console.warn(`[site-data] no ${DATA}: the map will have no restaurants. Run \`pnpm build\` once to make it.`);
  }

  for (const name of ['stations.json', 'journeys.json']) write(name, readFileSync(`static/${name}`));
  const packs = railTiles(JSON.parse(readFileSync('static/tube-lines.geojson', 'utf8')));
  for (const [name, tiles] of packs) write(`${name}.bin`, encodePack(tiles));
  console.log(`[site-data] wrote ${OUT}, with the rail network in ${packs.size} packs.`);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('scripts/site-data.mjs')) main();
