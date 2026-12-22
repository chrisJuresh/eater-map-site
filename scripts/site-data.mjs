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

// Which of the network's levels of detail (LEVELS in data-pipeline/scripts/rail-network.mjs)
// each zoom shows.
const levelAt = (z) => (z < 10 ? 0 : z < 12 ? 1 : z < 14 ? 2 : 3);

/** Pack name → its tiles, `z/x/y` → bytes. */
export function railTiles({ features }) {
  const stations = features.filter((f) => f.properties.station);
  const levels = [0, 1, 2, 3].map((level) => {
    // What only the tests and build-stations.mjs read stays behind.
    const drawn = features
      .filter((f) => f.properties.lod === level)
      .map(({ properties: { lod, line, tfl, ...properties }, ...feature }) => ({ ...feature, properties }));
    return new GeoJSONVT(
      // Stations are only drawn from zoom 10 (see style.js).
      { type: 'FeatureCollection', features: level ? [...drawn, ...stations] : drawn },
      { buffer: 128 * UNITS_PER_PX, tolerance: 0.375 * UNITS_PER_PX, extent: EXTENT, maxZoom: RAIL_MAX_ZOOM }
    );
  });
  const packs = new Map();
  // Down from the whole world, only where there is something: the lines are long and thin.
  const visit = (z, x, y) => {
    const tile = levels[levelAt(z)].getTile(z, x, y);
    // Counted before the ones too small to show at this zoom are left out.
    if (!tile?.numFeatures) return;
    if (tile.features.length) {
      const bytes = fromGeojsonVt({ [RAIL_LAYER]: tile }, { version: 2, extent: EXTENT });
      const name = packName(z, x, y);
      if (!packs.has(name)) packs.set(name, new Map());
      packs.get(name).set(`${z}/${x}/${y}`, bytes);
    }
    if (z === RAIL_MAX_ZOOM) return;
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) visit(z + 1, 2 * x + dx, 2 * y + dy);
  };
  visit(0, 0, 0);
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
