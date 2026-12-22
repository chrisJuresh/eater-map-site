// MapLibre style construction: local (offline pmtiles) and online (Protomaps API)
// basemaps in a calm flavour (soft land, white roads, no POI icons) with a dark
// counterpart, and the colour-coded, cased rail overlay. All values are hand-tuned — see
// docs/ARCHITECTURE.md before changing anything here.

import { layers, namedFlavor } from '@protomaps/basemaps';
import { BASEMAP_HANDOFF_ZOOM, ONLINE_TILE_URL } from '../constants.js';
import { RAIL_LAYER, RAIL_MAX_ZOOM } from './railPacks.js';
import { isDark, lineColorOnDark, toHex, toRgb } from '../theme.js';

function assetUrl(path) {
  const origin = typeof location !== 'undefined' ? location.origin : '';
  return `${origin}${path}`;
}

// The land colour, which label halos match so text sits in the map.
const LAND = '#f5f3ef';
const DARK_LAND = '#23262b';

const ATTRIBUTION =
  '<a href="https://protomaps.com" target="_blank" rel="noreferrer">Protomaps</a> &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>';

// All rail, from static/tube-lines.geojson: a navy base of every passenger track
// (complete coverage), plus colour-coded Tube/DLR/Overground/Elizabeth/rail
// routes on top. Always visible so the whole network shows even at low zoom
// (Protomaps omits most rail from low-zoom tiles and never colour-codes it).
// Cut into tiles at build time (see railPacks.js); MapView registers the protocol.
const TUBE_SOURCE = { type: 'vector', tiles: ['rail://{z}/{x}/{y}'], maxzoom: RAIL_MAX_ZOOM };
// Lines are at RAIL_OPACITY; where several share a track they are drawn as bands
// side by side rather than stacked, so no line has to show through another. The builder
// bakes two numbers on each shared feature (data-pipeline/scripts/rail-stack.mjs):
// `wf` is that line's 1/N share of the full width, and `oi` is which band it is,
// counted in band widths out from the track centre. Both are absent on the vast
// majority of the network, which is a single line running full width down the
// middle.
//
// A band never goes below MIN_BAND: at low zoom the whole stroke is only a pixel
// or two, and a quarter of that renders as a smear the colour cannot be read from
// — the point of the split is lost exactly where the most lines are sharing. Under
// that floor the stack widens instead of each band thinning, which is why the
// offset is measured in bands rather than baked as a fraction of the stroke. The
// floor is keyed off `wf`, so a line running alone keeps its tuned width.
const MIN_BAND = 1.25;
const BAND_WIDTH = ['coalesce', ['get', 'wf'], 1];
const BAND_INDEX = ['coalesce', ['get', 'oi'], 0];
const BAND_FLOOR = ['case', ['has', 'wf'], MIN_BAND, 0];
// The zoom interpolate must be the OUTERMOST expression (MapLibre forbids nesting
// a zoom curve inside another), so the band maths is repeated in every stop.
const railBand = (px) => ['max', ['*', px, BAND_WIDTH], BAND_FLOOR];
const RAIL_ZOOMS = [6, 10, 13, 16];
const RAIL_WIDTHS = [0.9, 1.8, 3, 4.8];
// White casing, px added on EACH side of a band at the same zooms, so a TfL line
// crossing a National Rail one is cased off from it.
const CASING_PX = [0.35, 0.8, 1.1, 1.5];
const railCurve = (stop) => ['interpolate', ['linear'], ['zoom'], ...RAIL_ZOOMS.flatMap((z, i) => [z, stop(RAIL_WIDTHS[i], i)])];
const LINE_WIDTH = railCurve((px) => railBand(px));
const LINE_OFFSET = railCurve((px) => ['*', railBand(px), BAND_INDEX]);
const CASING_WIDTH = railCurve((px, i) => ['+', railBand(px), 2 * CASING_PX[i]]);
// Every rail line layer (lines, their casings and the grey base) at this share
// of its own opacity, so the map shows through the network.
export const RAIL_OPACITY = 0.7;
// `scale` is 1 everywhere in the app — the dev-only /tune page is the only caller
// that moves it, so the curves are built rather than stated as constants.
const lineOpacity = (scale = 1) => Math.min(1, RAIL_OPACITY * scale);
const baseOpacity = (scale = 1) => [
  'interpolate',
  ['linear'],
  ['zoom'],
  10,
  Math.min(1, 0.32 * RAIL_OPACITY * scale),
  16,
  Math.min(1, 0.5 * RAIL_OPACITY * scale)
];
const LINE_OPACITY = lineOpacity();
const BASE_OPACITY = baseOpacity();

/** Layers queried (top-first) for the "which lines are here?" popup. */
export const LINE_QUERY_LAYERS = ['rail-tfl', 'rail-nr', 'rail-base'];
/** Station dots — queried for the station that heads the lines popup. */
export const STATION_LAYER = 'rail-stations';

// National Rail operator colours, each taken a little toward grey and white so
// the TfL network (its own colours, untouched) reads first. Anything not listed
// (a line added to the data later) keeps its own colour.
const NR_COLORS = [
  '#FF5AA4', '#003DA5', '#0A493E', '#00A1DE', '#D70E35', '#FF8300', '#004354', '#189CD5',
  '#24398C', '#8CC63E', '#D70428', '#6E2C6B', '#1D1D1B', '#B7007C', '#2D2D6E'
];
function softenNr(hex) {
  const rgb = toRgb(hex);
  const grey = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  return toHex(rgb.map((v) => v + (grey - v) * 0.15).map((v) => v + (255 - v) * 0.12));
}
const OWN_COLOUR = ['coalesce', ['get', 'color'], '#666666'];
const NR_COLOUR = ['match', ['get', 'color'], ...NR_COLORS.flatMap((hex) => [hex, softenNr(hex)]), OWN_COLOUR];
// TfL's own colours, listed only because the dark map has to lighten some of them
// (the black Northern line would vanish). style.test.js checks nothing is missing.
const TFL_COLORS = [
  '#e21836', '#95CDBA', '#000000', '#E32017', '#FFD300', '#00782A', '#B36305', '#A0A5A9', '#9B0056', '#F3A9BB',
  '#003688', '#606667', '#84B817', '#5BA763', '#D22730', '#EF9600', '#6950A1', '#0098D4', '#2774AE', '#00A4A7',
  '#893B67'
];
const onDark = (colors, soften = (hex) => hex) => [
  'match',
  ['get', 'color'],
  ...colors.flatMap((hex) => [hex, lineColorOnDark(soften(hex))]),
  OWN_COLOUR
];

const NR_FILTER = ['all', ['==', ['get', 'base'], false], ['==', ['get', 'tfl'], false]];
const TFL_FILTER = ['all', ['==', ['get', 'base'], false], ['==', ['get', 'tfl'], true]];
const railLine = (id, filter, paint) => ({
  id,
  type: 'line',
  source: 'tube',
  'source-layer': RAIL_LAYER,
  filter,
  layout: { 'line-join': 'round', 'line-cap': 'round' },
  paint
});
const casing = (id, filter, color) =>
  railLine(id, filter, { 'line-color': color, 'line-width': CASING_WIDTH, 'line-offset': LINE_OFFSET, 'line-opacity': LINE_OPACITY });

const railLayers = (dark) => [
  // Every passenger track (grey) — complete coverage.
  railLine('rail-base', ['==', ['get', 'base'], true], {
    'line-color': '#8a8f9c',
    'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.4, 12, 1, 14, 1.6, 16, 2.4],
    'line-opacity': BASE_OPACITY
  }),
  // National Rail (below TfL so Overground/Tube/Elizabeth stay on top), then
  // Tube / DLR / Overground / Elizabeth / Tram / Cable car, each over its casing.
  casing('rail-nr-casing', NR_FILTER, dark ? '#16181c' : '#ffffff'),
  railLine('rail-nr', NR_FILTER, { 'line-color': dark ? onDark(NR_COLORS, softenNr) : NR_COLOUR, 'line-width': LINE_WIDTH, 'line-offset': LINE_OFFSET, 'line-opacity': LINE_OPACITY }),
  casing('rail-tfl-casing', TFL_FILTER, dark ? '#16181c' : '#ffffff'),
  railLine('rail-tfl', TFL_FILTER, { 'line-color': dark ? onDark(TFL_COLORS) : OWN_COLOUR, 'line-width': LINE_WIDTH, 'line-offset': LINE_OFFSET, 'line-opacity': LINE_OPACITY })
];

/**
 * Rebuild every rail line layer's opacity at `scale` (1 = the tuned values).
 * Only the dev-only /tune page calls this; it is dropped from production builds
 * along with that page. Re-apply after a `setStyle` — the swap rebuilds the paint.
 */
export function setRailOpacityScale(map, scale) {
  // Only the copy that is showing (see `themed`).
  const shown = isDark() ? DARK_COPY : '';
  const builders = {
    'rail-base': baseOpacity,
    'rail-nr-casing': lineOpacity,
    [`rail-nr${shown}`]: lineOpacity,
    'rail-tfl-casing': lineOpacity,
    [`rail-tfl${shown}`]: lineOpacity
  };
  for (const [id, build] of Object.entries(builders)) {
    if (map?.getLayer(id)) map.setPaintProperty(id, 'line-opacity', build(scale));
  }
}

// Stations (bundled), fading in from z10 so the zoomed-out network is lines. Squares,
// because a circle on this map is somewhere to eat.
export const STATION_ICON = 'station-square';
const STATION_HALF = 6; // half the square's side in the image, px

/** The square as a distance field, which is what lets one image take either theme's
 *  colours and a crisp edge at any size: 0.75 at the edge, falling by 1/8 per px. */
export function stationIcon(ratio = 2) {
  const size = 28 * ratio;
  const corner = 2.2;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [dx, dy] = [x, y].map((v) => Math.abs((v + 0.5) / ratio - 14) - (STATION_HALF - corner));
      const distance = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - corner;
      data[(y * size + x) * 4 + 3] = 255 * (0.75 - (distance * ratio) / 8);
    }
  }
  return { image: { width: size, height: size, data }, options: { sdf: true, pixelRatio: ratio } };
}

const stationDotLayer = (dark) => ({
  id: STATION_LAYER,
  type: 'symbol',
  source: 'tube',
  'source-layer': RAIL_LAYER,
  minzoom: 10,
  filter: ['==', ['get', 'station'], true],
  layout: {
    'icon-image': STATION_ICON,
    'icon-size': ['interpolate', ['linear'], ['zoom'], ...[10, 1.5, 12, 2.2, 14, 3.1, 16, 4].map((v, i) => (i % 2 ? v / STATION_HALF : v))],
    'icon-allow-overlap': true,
    'icon-ignore-placement': true
  },
  paint: {
    'icon-color': dark ? '#e5e5ea' : '#ffffff',
    'icon-halo-color': dark ? '#16181c' : '#1c1c1e',
    'icon-halo-width': ['interpolate', ['linear'], ['zoom'], 10, 0.9, 12, 1.3, 16, 2],
    'icon-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0, 11, 1]
  }
});
const stationLabelLayer = (dark) => ({
  id: 'rail-station-labels',
  type: 'symbol',
  source: 'tube',
  'source-layer': RAIL_LAYER,
  minzoom: 13.5,
  filter: ['==', ['get', 'station'], true],
  layout: {
    'text-field': ['get', 'name'],
    'text-font': ['Noto Sans Medium'],
    'text-size': 11,
    'text-offset': [0, 0.9],
    'text-anchor': 'top',
    'text-optional': true
  },
  paint: {
    'text-color': dark ? '#e5e5ea' : '#3a3a3c',
    'text-halo-color': dark ? DARK_LAND : LAND,
    'text-halo-width': 1.6
  }
});

// ---- Basemap flavour -----------------------------------------------------------
// Protomaps flavours are flat colour tables; these override `light` and `dark`. Casing and
// road keys are grouped so the table states intent ("all casings this colour")
// rather than forty hexes.

const CASING_KEYS = [
  'minor_service_casing', 'minor_casing', 'link_casing', 'major_casing_late', 'highway_casing_late',
  'major_casing_early', 'highway_casing_early', 'bridges_other_casing', 'bridges_minor_casing',
  'bridges_link_casing', 'bridges_major_casing', 'bridges_highway_casing'
];
const TUNNEL_KEYS = ['tunnel_other', 'tunnel_minor', 'tunnel_link', 'tunnel_major', 'tunnel_highway'];
const ROAD_KEYS = [
  'other', 'minor_service', 'minor_a', 'minor_b', 'bridges_other', 'bridges_minor',
  'link', 'major', 'bridges_link', 'bridges_major', 'highway', 'bridges_highway', 'pier'
];
const spread = (keys, value) => Object.fromEntries(keys.map((k) => [k, value]));

function lightFlavor() {
  const base = namedFlavor('light');
  return {
    ...base,
    background: LAND,
    earth: LAND,
    park_a: '#dcecd2',
    park_b: '#c5e2b6',
    wood_a: '#d6e9cc',
    wood_b: '#bfddae',
    scrub_a: '#deecd4',
    scrub_b: '#cae4bc',
    hospital: '#f3e8e7',
    industrial: '#edebe7',
    school: '#f2ede4',
    pedestrian: '#f1eee8',
    beach: '#f4edd8',
    sand: '#f2ebda',
    aerodrome: '#ebeaee',
    runway: '#dedde2',
    zoo: '#dcecd2',
    military: '#ecebe6',
    glacier: '#ffffff',
    water: '#aad4f0',
    buildings: '#e9e5df',
    railway: '#d2cdc5',
    boundaries: '#b8b3ab',
    ...spread(CASING_KEYS, '#e3ded6'),
    ...spread(TUNNEL_KEYS, '#efece7'),
    ...spread(TUNNEL_KEYS.map((k) => `${k}_casing`), '#e6e2db'),
    ...spread(ROAD_KEYS, '#ffffff'),
    roads_label_minor: '#8e8e93',
    roads_label_minor_halo: '#ffffff',
    roads_label_major: '#7c7c80',
    roads_label_major_halo: '#ffffff',
    ocean_label: '#5a8bb8',
    subplace_label: '#6d6d72',
    subplace_label_halo: LAND,
    city_label: '#2c2c2e',
    city_label_halo: LAND,
    state_label: '#a1a1a6',
    state_label_halo: LAND,
    country_label: '#8e8e93',
    address_label: '#8e8e93',
    address_label_halo: '#ffffff',
    landcover: {
      ...base.landcover,
      grassland: '#dcecd0',
      farmland: '#e3eed7',
      forest: '#cde5c1',
      scrub: '#e5ecd4',
      urban_area: '#ece9e4',
      barren: '#f3eee2',
      glacier: '#ffffff'
    }
  };
}

// The same map at night: land just off the panels' grey, roads lighter than it and
// stepping up with importance (white ones would glare), water and parks kept as hues.
function darkFlavor() {
  const base = namedFlavor('dark');
  const minor = '#363a42';
  const major = '#454a54';
  const highway = '#555b67';
  const label = '#b4b8c1';
  return {
    ...base,
    background: DARK_LAND,
    earth: DARK_LAND,
    park_a: '#21352a',
    park_b: '#243d2e',
    wood_a: '#20332a',
    wood_b: '#22392c',
    scrub_a: '#223329',
    scrub_b: '#24382c',
    hospital: '#30282c',
    industrial: '#272a2f',
    school: '#2b2a2c',
    pedestrian: '#2a2d33',
    beach: '#35322a',
    sand: '#35322a',
    aerodrome: '#282a31',
    runway: '#363942',
    zoo: '#21352a',
    military: '#282a2c',
    glacier: '#3a3f47',
    water: '#16303f',
    buildings: '#2c3036',
    railway: '#4a4e57',
    boundaries: '#6b707b',
    ...spread(CASING_KEYS, '#1b1d21'),
    ...spread(TUNNEL_KEYS, '#2c2f35'),
    ...spread(TUNNEL_KEYS.map((k) => `${k}_casing`), '#1f2125'),
    ...spread(ROAD_KEYS, minor),
    ...spread(['link', 'major', 'bridges_link', 'bridges_major'], major),
    ...spread(['highway', 'bridges_highway'], highway),
    roads_label_minor: '#a3a7b1',
    roads_label_minor_halo: DARK_LAND,
    roads_label_major: label,
    roads_label_major_halo: DARK_LAND,
    ocean_label: '#86b6d9',
    subplace_label: label,
    subplace_label_halo: DARK_LAND,
    city_label: '#f2f2f7',
    city_label_halo: DARK_LAND,
    state_label: '#9599a3',
    state_label_halo: DARK_LAND,
    country_label: '#a9adb7',
    address_label: '#9599a3',
    address_label_halo: DARK_LAND,
    landcover: {
      ...base.landcover,
      grassland: '#22342a',
      farmland: '#25322b',
      forest: '#20372a',
      scrub: '#273229',
      urban_area: '#292c32',
      barren: '#312f2b',
      glacier: '#3a3f47'
    }
  };
}

const buildFlavor = (dark) => (dark ? darkFlavor() : lightFlavor());

// POI icons and road shields read as a second set of markers competing with the
// restaurants, so they go.
const DROPPED_LAYERS = /(^|_)(pois|roads_shields)$/;

// Stack bottom→top: basemap fills/lines -> rail lines -> station dots ->
// basemap labels (place names, so they stay readable over the lines) ->
// station labels.
function composeTransit(baseLayers, dark) {
  const kept = baseLayers.filter((l) => !DROPPED_LAYERS.test(l.id));
  const symbols = kept.filter((l) => l.type === 'symbol');
  const nonSymbols = kept.filter((l) => l.type !== 'symbol');
  return [...nonSymbols, ...railLayers(dark), stationDotLayer(dark), ...symbols, stationLabelLayer(dark)];
}

// ---- Switching theme without a wait ---------------------------------------------
// MapLibre changes a plain colour on the next frame, but one that is read from the
// feature (parks by kind, rail lines by operator) is baked into every tile, and
// changing it rebuilds them all: on a phone the parks turned long after the rest. So
// each of those layers is in the style twice, once per theme, and only the opacity
// differs. Both are baked when a tile loads, and a layer at 0 is not drawn.
const DARK_COPY = '-dark';
const READS_FEATURE = /"(get|has|geometry-type)"/;

function themed(buildLayers, dark) {
  const night = buildLayers(true);
  return buildLayers(false).flatMap((day, i) => {
    const baked = Object.keys(day.paint ?? {}).some((key) => {
      const [a, b] = [day, night[i]].map((l) => JSON.stringify(l.paint[key]));
      return a !== b && READS_FEATURE.test(a + b);
    });
    if (!baked) return dark ? night[i] : day;
    const opacity = `${day.type}-opacity`;
    const copy = (layer, id, shown) => ({ ...layer, id, paint: { ...layer.paint, [opacity]: shown ? (layer.paint[opacity] ?? 1) : 0 } });
    return [copy(day, day.id, !dark), copy(night[i], day.id + DARK_COPY, dark)];
  });
}

function localLayers(dark) {
  const flavor = buildFlavor(dark);
  // Coarse whole-country tiles below the handoff zoom; detailed restaurant-area
  // tiles at/above it. Namespacing keeps the two layer sets' ids unique.
  const gbLayers = layers('gb', flavor, { lang: 'en' }).map((layer) => ({
    ...layer,
    maxzoom: BASEMAP_HANDOFF_ZOOM
  }));
  const detailLayers = layers('detail', flavor, { lang: 'en' }).map((layer) => ({
    ...layer,
    id: `detail_${layer.id}`,
    minzoom: Math.max(layer.minzoom ?? 0, BASEMAP_HANDOFF_ZOOM)
  }));
  // Drop the opaque background layer so undownloaded voids stay transparent
  // and reveal the "offline" watermark on the map container behind the canvas.
  return composeTransit([...gbLayers, ...detailLayers].filter((l) => !/(^|_)background$/.test(l.id)), dark);
}

const onlineLayers = (dark) => composeTransit(layers('world', buildFlavor(dark), { lang: 'en' }), dark);

/** Offline: bundled GB tiles (coarse country + detailed restaurant areas). */
export function buildLocalStyle(dark = false) {
  return {
    version: 8,
    glyphs: assetUrl('/basemap/fonts/{fontstack}/{range}.pbf'),
    sprite: assetUrl('/basemap/sprites/light'),
    sources: {
      gb: {
        type: 'vector',
        url: `pmtiles://${assetUrl('/basemap/gb.pmtiles')}`,
        attribution: ATTRIBUTION
      },
      detail: {
        type: 'vector',
        url: `pmtiles://${assetUrl('/basemap/detail.pmtiles')}`
      },
      tube: TUBE_SOURCE
    },
    layers: themed(localLayers, dark)
  };
}

/** Online: full global Protomaps (all cities, all labels, max zoom) via the API. */
export function buildOnlineStyle(dark = false) {
  return {
    version: 8,
    glyphs: assetUrl('/basemap/fonts/{fontstack}/{range}.pbf'),
    sprite: assetUrl('/basemap/sprites/light'),
    sources: {
      world: {
        type: 'vector',
        tiles: [ONLINE_TILE_URL],
        maxzoom: 15,
        attribution: ATTRIBUTION
      },
      tube: TUBE_SOURCE
    },
    layers: themed(onlineLayers, dark)
  };
}
