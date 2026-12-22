// MapLibre style construction: local (offline pmtiles) and online (Protomaps API)
// basemaps in a calm flavour (soft land, white roads, no POI icons) with a dark
// counterpart, and the colour-coded, cased rail overlay. All values are hand-tuned — see
// docs/ARCHITECTURE.md before changing anything here.

import { layers, namedFlavor } from '@protomaps/basemaps';
import { BASEMAP_HANDOFF_ZOOM, ONLINE_TILE_URL } from '../constants.js';
import { RAIL_LAYER, RAIL_MAX_ZOOM } from './railPacks.js';
import { isDark, lineColorOnDark, lineColorOnLight, toHex, toRgb } from '../theme.js';

function assetUrl(path) {
  const origin = typeof location !== 'undefined' ? location.origin : '';
  return `${origin}${path}`;
}

// The land colour, which label halos match so text sits in the map.
const LAND = '#f3f0ea';
const DARK_LAND = '#23262b';

const ATTRIBUTION =
  '<a href="https://protomaps.com" target="_blank" rel="noreferrer">Protomaps</a> &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>';

// All rail, from static/tube-lines.geojson: a navy base of every passenger track
// (complete coverage), plus colour-coded Tube/DLR/Overground/Elizabeth/rail
// routes on top. Always visible so the whole network shows even at low zoom
// (Protomaps omits most rail from low-zoom tiles and never colour-codes it).
// Cut into tiles at build time (see railPacks.js); MapView registers the protocol.
const TUBE_SOURCE = { type: 'vector', tiles: ['rail://{z}/{x}/{y}'], maxzoom: RAIL_MAX_ZOOM };
// Where several lines share a track they are drawn as bands side by side rather than
// stacked, so no line has to show through another. The builder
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
const RAIL_ZOOMS = [6, 8, 10, 13, 16];
const MIN_BAND = [0.8, 1.05, 1.25, 1.25, 1.25];
const BAND_WIDTH = ['coalesce', ['get', 'wf'], 1];
const BAND_INDEX = ['coalesce', ['get', 'oi'], 0];
// The zoom interpolate must be the OUTERMOST expression (MapLibre forbids nesting
// a zoom curve inside another), so the band maths is repeated in every stop.
const railBand = (px, i) => ['max', ['*', px, BAND_WIDTH], ['case', ['has', 'wf'], MIN_BAND[i], 0]];
const railCurve = (stop) => ['interpolate', ['linear'], ['zoom'], ...RAIL_ZOOMS.flatMap((z, i) => [z, stop(i)])];
// National Rail is thinner than TfL. At one width for both, the suburban lines were
// most of the ink on a zoomed-out London and the Tube was lost among them.
// `casing` is px added on EACH side of a band, so that crossing lines are cased
// off from each other.
const railWidths = (widths, casing) => ({
  line: railCurve((i) => railBand(widths[i], i)),
  offset: railCurve((i) => ['*', railBand(widths[i], i), BAND_INDEX]),
  casing: railCurve((i) => ['+', railBand(widths[i], i), 2 * casing[i]])
});
const TFL_WIDTHS = railWidths([1, 1.4, 2.1, 3.2, 5], [0.35, 0.55, 0.8, 1.1, 1.5]);
const NR_WIDTHS = railWidths([0.7, 0.9, 1.2, 2, 3.4], [0.25, 0.35, 0.5, 0.8, 1.2]);
// Zoomed out a line is a pixel or two and needs all of its colour to be told from its
// neighbours. Close up it is as wide as the street it runs along, so it lets the
// map show through: down to RAIL_OPACITY.
export const RAIL_OPACITY = 0.7;
export const RAIL_OPACITY_STOPS = [[9, 0.95], [12, 0.88], [15, RAIL_OPACITY]];
/** The grey base of every track. It is an underlay, so it stays faint. */
export const RAIL_BASE_OPACITY_STOPS = [[10, 0.22], [16, 0.35]];
// `scale` is 1 everywhere in the app — the dev-only /tune page is the only caller
// that moves it, so the curves are built rather than stated as constants.
const opacityCurve = (stops) => (scale = 1) => ['interpolate', ['linear'], ['zoom'], ...stops.flatMap(([z, v]) => [z, Math.min(1, v * scale)])];
const lineOpacity = opacityCurve(RAIL_OPACITY_STOPS);
const baseOpacity = opacityCurve(RAIL_BASE_OPACITY_STOPS);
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
// TfL's own colours, listed because each map has to shift a few of them: the black
// Northern line would vanish on the dark one, and the Circle's yellow nearly does on
// the light one. style.test.js checks nothing is missing.
const TFL_COLORS = [
  '#e21836', '#95CDBA', '#000000', '#E32017', '#FFD300', '#00782A', '#B36305', '#A0A5A9', '#9B0056', '#F3A9BB',
  '#003688', '#606667', '#84B817', '#5BA763', '#D22730', '#EF9600', '#6950A1', '#0098D4', '#2774AE', '#00A4A7',
  '#893B67'
];
const railColour = (colors, dark, soften = (hex) => hex) => [
  'match',
  ['get', 'color'],
  ...colors.flatMap((hex) => [hex, (dark ? lineColorOnDark : lineColorOnLight)(soften(hex))]),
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
const casing = (id, filter, widths, dark) =>
  railLine(id, filter, { 'line-color': dark ? '#16181c' : '#ffffff', 'line-width': widths.casing, 'line-offset': widths.offset, 'line-opacity': LINE_OPACITY });
const colours = (id, filter, widths, color) =>
  railLine(id, filter, { 'line-color': color, 'line-width': widths.line, 'line-offset': widths.offset, 'line-opacity': LINE_OPACITY });

const railLayers = (dark) => [
  // Every passenger track (grey) — complete coverage.
  railLine('rail-base', ['==', ['get', 'base'], true], {
    'line-color': '#8a8f9c',
    'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.4, 12, 1, 14, 1.6, 16, 2.4],
    'line-opacity': BASE_OPACITY
  }),
  // National Rail (below TfL so Overground/Tube/Elizabeth stay on top), then
  // Tube / DLR / Overground / Elizabeth / Tram / Cable car, each over its casing.
  casing('rail-nr-casing', NR_FILTER, NR_WIDTHS, dark),
  colours('rail-nr', NR_FILTER, NR_WIDTHS, railColour(NR_COLORS, dark, softenNr)),
  casing('rail-tfl-casing', TFL_FILTER, TFL_WIDTHS, dark),
  colours('rail-tfl', TFL_FILTER, TFL_WIDTHS, railColour(TFL_COLORS, dark))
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

// ---- Land and water --------------------------------------------------------------
// What you find your bearings by: which side of the river, which park, town or
// country. Protomaps draws these faintly, fades the greens out between zoom 7 and 11,
// and leaves out gardens (Kew), recreation grounds, meadows, canals and shorelines
// altogether, so these layers replace its own. Every colour here is the same for
// each feature of a layer, so that a theme switch costs nothing (see `themed`).
const NATURE = {
  light: {
    builtup: '#e8e4dd', wide: '#deead2', lawn: '#d5e7c7', parkFar: '#b5d7a0', park: '#c2deaf', wood: '#b0d29e',
    water: '#96c9ee', shore: '#6aa7d6', track: '#8f8c88', parkLabel: '#3a6e34', parkHalo: '#eaf3e2'
  },
  dark: {
    builtup: '#2d3036', wide: '#24342b', lawn: '#263a2d', parkFar: '#2c5038', park: '#294733', wood: '#2c5239',
    water: '#17425f', shore: '#33739c', track: '#7b808b', parkLabel: '#9bd0a6', parkHalo: '#1f3527'
  }
};
const BUILT_UP = ['residential', 'commercial', 'retail', 'industrial', 'railway'];
// Three strengths, so that somewhere to walk stands off a verge, and a whole
// national park does not swallow the towns inside it.
const WIDE_GREENS = ['national_park', 'protected_area', 'nature_reserve'];
const LAWNS = ['grass', 'grassland', 'meadow', 'scrub', 'heath', 'allotments', 'playground'];
const PARKS = ['park', 'garden', 'recreation_ground', 'golf_course', 'cemetery', 'village_green', 'common', 'zoo'];
const WOODS = ['wood', 'forest'];
const NAMED_GREENS = [...PARKS, ...WOODS, 'national_park', 'nature_reserve'];
// Protomaps' own greens layer is left with the kinds that are not green.
const OTHER_OPEN_LAND = ['glacier', 'sand', 'military', 'naval_base', 'airfield'];
// London's lost rivers run in sewers. The tiles do not say so, and a river that is
// not there is worse than none to steer by.
const BURIED = [
  'The Fleet', 'River Fleet', 'Fleet Sewer', 'Tyburn', 'River Tyburn', 'Tyburn Brook', 'Effra', 'River Effra', 'Walbrook',
  'River Walbrook', 'Neckinger', 'River Neckinger', 'River Westbourne', 'River Peck', "Counter's Creek", 'Hackney Brook'
];
const NAME = ['coalesce', ['get', 'name:en'], ['get', 'name'], ''];
const isKind = (...kinds) => ['in', ['get', 'kind'], ['literal', kinds]];
const IN_THE_OPEN = ['all', ['!', ['in', NAME, ['literal', BURIED]]], ['!', ['in', 'Tunnel', NAME]]];
// When a green may be named, and who wins the room. The tiles rate a garden square, a
// golf club or a sports ground as highly as the great park it is in or beside, so
// those wait until you are closer, and the residents' garden squares longer still.
const RATED = ['coalesce', ['get', 'min_zoom'], 14];
const PARK_NAME_ZOOM = [
  'case',
  ['any', isKind('golf_course', 'cemetery', 'recreation_ground'), ['in', 'Square', NAME], ['in', 'Club', NAME]],
  ['max', 14, RATED],
  ['all', isKind('garden'), ['>=', RATED, 14]],
  16,
  ['-', RATED, 0.5]
];
const byZoom = (...stops) => ['interpolate', ['linear'], ['zoom'], ...stops];
// The coloured network covers this box and every track in it, so the basemap's plain
// tracks are for everywhere else.
const RAIL_BOX = {
  type: 'Polygon',
  coordinates: [[[-0.62, 51.2], [0.36, 51.2], [0.36, 51.77], [-0.62, 51.77], [-0.62, 51.2]]]
};

/** A basemap's layers (`layers()` from Protomaps), with ours in place of its greens,
 *  rivers and railway. */
function withNature(base, dark) {
  const c = NATURE[dark ? 'dark' : 'light'];
  const { source } = base.find((l) => l.id === 'water');
  const pois = base.find((l) => l.id === 'pois');
  const waterway = base.find((l) => l.id === 'water_waterway_label');
  const fill = (id, kinds, color, opacity) => ({
    id, type: 'fill', source, 'source-layer': 'landuse', filter: isKind(...kinds), paint: { 'fill-color': color, 'fill-opacity': opacity }
  });
  const water = (id, filter, paint, minzoom = 0) => ({
    id, type: 'line', source, 'source-layer': 'water', minzoom, filter, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint
  });
  // They take over from the satellite-derived land cover, which the tiles stop at z7.
  const greenIn = byZoom(5.5, 0, 7, 1);
  const replaced = {
    landuse_park: (layer) => [
      fill('landuse_builtup', BUILT_UP, c.builtup, byZoom(5.5, 0, 7, 1, 10.5, 1, 12.5, 0)),
      { ...layer, filter: isKind(...OTHER_OPEN_LAND) },
      fill('landuse_green_wide', WIDE_GREENS, c.wide, greenIn),
      fill('landuse_green_lawn', LAWNS, c.lawn, greenIn),
      // Deeper from far off, where a park is a few pixels and has to survive them.
      fill('landuse_green_park', PARKS, byZoom(9, c.parkFar, 13, c.park), greenIn),
      fill('landuse_wood', WOODS, c.wood, greenIn)
    ],
    landuse_urban_green: () => [],
    landuse_zoo: () => [],
    water_stream: (layer) => [{ ...layer, filter: ['all', isKind('stream'), IN_THE_OPEN], paint: { ...layer.paint, 'line-width': byZoom(14, 0.7, 18, 3) } }],
    // Under the water's own fill, or a wide river has a line down the middle of it.
    water: (layer) => [
      water('water_canal', ['all', isKind('canal'), IN_THE_OPEN], { 'line-color': c.shore, 'line-width': byZoom(11, 0.7, 14, 1.6, 18, 5), 'line-opacity': byZoom(10.5, 0, 11.5, 0.8) }, 10),
      water('water_river', ['all', isKind('river'), IN_THE_OPEN], { 'line-color': c.shore, 'line-width': byZoom(9, 0.5, 11, 1, 14, 2.6, 18, 12) }, 9),
      layer
    ],
    water_river: () => [
      // The edge is what makes water read at a glance, and it keeps the Thames in one
      // piece when it is only a pixel wide.
      water('water_shore', ['==', ['geometry-type'], 'Polygon'], { 'line-color': c.shore, 'line-width': byZoom(5, 0.5, 9, 1.1, 14, 1.1, 18, 2), 'line-opacity': 0.85 })
    ],
    water_waterway_label: (layer) => [{ ...layer, minzoom: 13, filter: ['all', isKind('canal'), IN_THE_OPEN] }],
    // Rivers after the neighbourhoods, so ahead of them for room: the Thames lost every
    // spot on it to some other name, at every zoom.
    places_subplace: (layer) => [
      layer,
      { ...waterway, id: 'water_river_label', minzoom: 10.5, filter: ['all', isKind('river'), IN_THE_OPEN], layout: { ...waterway.layout, 'symbol-spacing': 400 } }
    ],
    // OSM's `locality` is a named spot where nobody lives (Bog Gate, King's Reach), and
    // here it was set as large as a town.
    places_locality: (layer) => [{ ...layer, filter: ['all', isKind('locality'), ['!=', ['get', 'kind_detail'], 'locality']] }],
    roads_rail: () => [{
      id: 'roads_rail',
      type: 'line',
      source,
      'source-layer': 'roads',
      filter: ['all', isKind('rail'), ['!', ['has', 'service']], ['!', ['in', ['get', 'kind_detail'], ['literal', ['yard', 'depot']]]], ['!', ['within', RAIL_BOX]]],
      paint: { 'line-color': c.track, 'line-width': byZoom(9, 0.7, 12, 1.2, 14, 1.8, 18, 4), 'line-opacity': 0.75 }
    }],
    // Names only: an icon would read as one more place to eat. Under the place
    // names in the stack, so they give way to them.
    roads_labels_major: (layer) => [{
      id: 'park_labels',
      type: 'symbol',
      source,
      'source-layer': 'pois',
      minzoom: 11,
      filter: ['all', isKind(...NAMED_GREENS), ['>=', ['zoom'], PARK_NAME_ZOOM]],
      layout: {
        'text-field': pois.layout['text-field'],
        'text-font': ['Noto Sans Medium'],
        'text-size': byZoom(11, 10, 15, 12.5),
        'text-max-width': 7,
        'text-padding': 6,
        'symbol-sort-key': PARK_NAME_ZOOM
      },
      paint: { 'text-color': c.parkLabel, 'text-halo-color': c.parkHalo, 'text-halo-width': 1.4 }
    }, layer]
  };
  return base.flatMap((layer) => replaced[layer.id]?.(layer) ?? [layer]);
}

// ---- Basemap flavour -----------------------------------------------------------
// Protomaps flavours are flat colour tables; these override `light` and `dark`. Casing and
// road keys are grouped so the table states intent ("all casings this colour")
// rather than forty hexes.

const CASING_KEYS = [
  'minor_service_casing', 'minor_casing', 'link_casing', 'major_casing_late', 'highway_casing_late',
  'major_casing_early', 'highway_casing_early', 'bridges_other_casing', 'bridges_minor_casing',
  'bridges_link_casing', 'bridges_major_casing', 'bridges_highway_casing'
];
const MAIN_CASING_KEYS = CASING_KEYS.filter((k) => /major|highway/.test(k));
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
    hospital: '#efe2e0',
    industrial: '#e6e2dc',
    school: '#ece6da',
    pedestrian: '#f1eee8',
    beach: '#f4edd8',
    sand: '#f2ebda',
    aerodrome: '#e0dfe7',
    runway: '#cecdd8',
    // Protomaps colours military land with its `zoo` key.
    zoo: '#e9e5dc',
    military: '#e9e5dc',
    glacier: '#ffffff',
    water: NATURE.light.water,
    buildings: '#d9d3c8',
    boundaries: '#b8b3ab',
    ...spread(CASING_KEYS, '#ddd7cd'),
    ...spread(MAIN_CASING_KEYS, '#d3ccc0'),
    ...spread(TUNNEL_KEYS, '#efece7'),
    ...spread(TUNNEL_KEYS.map((k) => `${k}_casing`), '#e6e2db'),
    ...spread(ROAD_KEYS, '#ffffff'),
    roads_label_minor: '#8e8e93',
    roads_label_minor_halo: '#ffffff',
    roads_label_major: '#7c7c80',
    roads_label_major_halo: '#ffffff',
    ocean_label: '#1f5583',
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
      grassland: '#d3e6c4',
      farmland: '#e2ecd6',
      forest: '#b9d8a8',
      scrub: '#dee9cc',
      urban_area: '#e3dfd7',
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
    hospital: '#372d31',
    industrial: '#2d3035',
    school: '#323033',
    pedestrian: '#2a2d33',
    beach: '#35322a',
    sand: '#35322a',
    aerodrome: '#31343d',
    runway: '#454956',
    zoo: '#2d3032',
    military: '#2d3032',
    glacier: '#3a3f47',
    water: NATURE.dark.water,
    buildings: '#353a42',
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
    ocean_label: '#a3cfee',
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
      grassland: '#263a2d',
      farmland: '#26332b',
      forest: '#2a4c35',
      scrub: '#28362b',
      urban_area: '#30333a',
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
  const gbLayers = withNature(layers('gb', flavor, { lang: 'en' }), dark).map((layer) => ({
    ...layer,
    maxzoom: BASEMAP_HANDOFF_ZOOM
  }));
  const detailLayers = withNature(layers('detail', flavor, { lang: 'en' }), dark).map((layer) => ({
    ...layer,
    id: `detail_${layer.id}`,
    minzoom: Math.max(layer.minzoom ?? 0, BASEMAP_HANDOFF_ZOOM)
  }));
  // Drop the opaque background layer so undownloaded voids stay transparent
  // and reveal the "offline" watermark on the map container behind the canvas.
  return composeTransit([...gbLayers, ...detailLayers].filter((l) => !/(^|_)background$/.test(l.id)), dark);
}

const onlineLayers = (dark) => composeTransit(withNature(layers('world', buildFlavor(dark), { lang: 'en' }), dark), dark);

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
