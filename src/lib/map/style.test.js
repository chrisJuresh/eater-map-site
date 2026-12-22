import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { contrast, toRgb } from '../theme.js';
import { STATION_ICON, STATION_LAYER, buildLocalStyle, buildOnlineStyle, stationIcon } from './style.js';

const LAND = '#23262b';
const { features } = JSON.parse(readFileSync('static/tube-lines.geojson', 'utf8'));
const colorsWhere = (tfl) => [
  ...new Set(features.map((f) => f.properties).filter((p) => p.line && p.tfl === tfl).map((p) => p.color))
];
// The value of a zoom curve (or a plain value) at a zoom.
const at = (value, zoom) => {
  if (!Array.isArray(value)) return value;
  const stops = value.slice(3);
  for (let i = 0; i < stops.length; i += 2) {
    if (zoom > stops[i] && i + 2 < stops.length) continue;
    if (i === 0 || zoom >= stops[i]) return stops[i + 1];
    const t = (zoom - stops[i - 2]) / (stops[i] - stops[i - 2]);
    return typeof stops[i] === 'number' && typeof stops[i + 1] === 'number' ? stops[i - 1] + (stops[i + 1] - stops[i - 1]) * t : stops[t < 0.5 ? i - 1 : i + 1];
  }
};
// How different two colours look: distance in OKLab, where about 2 is just noticeable.
const difference = (a, b) => {
  const lab = (hex) => {
    const [r, g, bl] = toRgb(hex).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    ];
  };
  const [p, q] = [lab(a), lab(b)];
  return 100 * Math.hypot(...p.map((v, i) => v - q[i]));
};
const layer = (style, id) => style.layers.find((l) => l.id === id);

// The app does not have MapLibre check them (MapView's `validateStyle`), so this does.
describe('every style', () => {
  it('is valid', () => {
    for (const build of [buildLocalStyle, buildOnlineStyle]) {
      for (const dark of [false, true]) {
        const style = JSON.parse(JSON.stringify(build(dark)));
        // Absolute in a browser; there is no address here to complete them with.
        style.glyphs = `https://example.test${style.glyphs}`;
        style.sprite = `https://example.test${style.sprite}`;
        expect(validateStyleMin(style).map((e) => e.message)).toEqual([]);
      }
    }
  });
});

describe('stations', () => {
  it('are squares, in an image that takes the theme\'s colours', () => {
    expect(layer(buildLocalStyle(), STATION_LAYER).layout['icon-image']).toBe(STATION_ICON);
    const { image, options } = stationIcon();
    const inside = (x, y) => image.data[(y * image.width + x) * 4 + 3] > 191; // the edge is at 0.75
    const mid = image.width / 2;
    const reach = 5 * options.pixelRatio;
    expect(options.sdf).toBe(true);
    expect(inside(mid, mid)).toBe(true);
    expect(inside(mid + reach, mid)).toBe(true);
    // Past where a circle of that size would end.
    expect(inside(mid + Math.round(reach * 0.9), mid + Math.round(reach * 0.9))).toBe(true);
    expect(inside(mid + 2 * reach, mid)).toBe(false);
  });
});

describe('finding your bearings', () => {
  const themes = [['light', false], ['dark', true]];

  it.each(themes)('sets water and parks off the land and each other at every zoom (%s)', (_, dark) => {
    const style = buildOnlineStyle(dark);
    const land = layer(style, 'earth').paint['fill-color'];
    const water = layer(style, 'water').paint['fill-color'];
    expect(difference(water, land)).toBeGreaterThan(10);
    expect(difference(layer(style, 'water_shore').paint['line-color'], water)).toBeGreaterThan(8);
    for (const zoom of [7, 9, 11, 13, 16]) {
      const { paint } = layer(style, 'landuse_green_park');
      expect(at(paint['fill-opacity'], zoom)).toBe(1);
      expect(difference(at(paint['fill-color'], zoom), land), `z${zoom}`).toBeGreaterThan(9);
      expect(difference(at(paint['fill-color'], zoom), water), `z${zoom}`).toBeGreaterThan(8);
    }
  });

  it('has the greens and canals that Protomaps leaves out, in both basemaps', () => {
    const ids = buildLocalStyle().layers.map((l) => l.id);
    for (const id of ['landuse_green_park', 'landuse_wood', 'water_canal', 'water_shore', 'park_labels', 'roads_rail']) {
      expect(ids).toContain(id);
      expect(ids).toContain(`detail_${id}`);
    }
    expect(JSON.stringify(layer(buildOnlineStyle(), 'landuse_green_park').filter)).toMatch(/garden.*recreation_ground/);
  });

  it('draws rivers under the water they run through', () => {
    const ids = buildOnlineStyle().layers.map((l) => l.id);
    expect(ids.indexOf('water_river')).toBeLessThan(ids.indexOf('water'));
    expect(ids.indexOf('water_shore')).toBeGreaterThan(ids.indexOf('water'));
  });

  it('draws National Rail as wide as the Tube, and both solid when zoomed out', () => {
    const { layers } = buildOnlineStyle();
    const [nr, tfl] = ['rail-nr', 'rail-tfl'].map((id) => layers.find((l) => l.id === id).paint);
    expect(nr['line-width']).toEqual(tfl['line-width']);
    expect(at(tfl['line-opacity'], 9)).toBeGreaterThan(0.9);
    expect(at(tfl['line-opacity'], 17)).toBe(0.7);
  });

  it('draws every line at every level of detail', () => {
    const lines = features.filter((f) => f.properties.line);
    const names = new Set(lines.map((f) => f.properties.line));
    expect(names.size).toBeGreaterThan(35);
    for (const lod of [0, 1, 2, 3]) {
      expect(new Set(lines.filter((f) => f.properties.lod === lod).map((f) => f.properties.line))).toEqual(names);
    }
  });
});

describe('dark map', () => {
  it('has the same layers as the light one, in the same order', () => {
    for (const build of [buildLocalStyle, buildOnlineStyle]) {
      expect(build(true).layers.map((l) => l.id)).toEqual(build(false).layers.map((l) => l.id));
    }
  });

  it('switches without rebuilding tiles: nothing read from the features may differ', () => {
    for (const build of [buildLocalStyle, buildOnlineStyle]) {
      const dark = build(true).layers;
      build(false).layers.forEach((day, i) => {
        const { paint, ...rest } = day;
        const { paint: darkPaint, ...darkRest } = dark[i];
        expect(darkRest).toEqual(rest);
        for (const key of new Set([...Object.keys(paint ?? {}), ...Object.keys(darkPaint ?? {})])) {
          const [a, b] = [paint[key], darkPaint[key]].map((v) => JSON.stringify(v) ?? '');
          if (a !== b) expect(a + b, `${day.id} ${key}`).not.toMatch(/"(get|has|geometry-type)"/);
        }
      });
    }
  });

  it('shows exactly one copy of each layer that is there once per theme', () => {
    for (const build of [buildLocalStyle, buildOnlineStyle]) {
      for (const dark of [false, true]) {
        const style = build(dark);
        const copies = style.layers.filter((l) => l.id.endsWith('-dark'));
        expect(copies.length).toBeGreaterThanOrEqual(3);
        for (const night of copies) {
          const day = layer(style, night.id.replace(/-dark$/, ''));
          const opacity = `${day.type}-opacity`;
          expect((dark ? day : night).paint[opacity], night.id).toBe(0);
          expect((dark ? night : day).paint[opacity], night.id).not.toBe(0);
        }
      }
    }
  });

  it.each([
    ['rail-tfl', true, false, 1.3],
    ['rail-nr', false, false, 1.3],
    ['rail-tfl-dark', true, true, 3],
    ['rail-nr-dark', false, true, 3]
  ])('draws every rail colour in the data so that it can be seen (%s)', (id, tfl, dark, least) => {
    const land = layer(buildLocalStyle(dark), 'earth').paint['fill-color'];
    const match = layer(buildLocalStyle(dark), id).paint['line-color'];
    const drawn = new Map();
    for (let i = 2; i < match.length - 1; i += 2) drawn.set(match[i], match[i + 1]);
    const colors = colorsWhere(tfl);
    expect(colors.length).toBeGreaterThan(10);
    for (const color of colors) {
      expect(drawn.has(color), `${id} ${color} is not listed in style.js`).toBe(true);
      expect(contrast(drawn.get(color), land), color).toBeGreaterThan(least);
    }
  });

  it('keeps map labels readable on the land', () => {
    const labels = buildLocalStyle(true).layers.filter((l) => l.type === 'symbol' && l.layout['text-field']);
    expect(labels.length).toBeGreaterThan(5);
    for (const { id, paint } of labels) {
      const colors = JSON.stringify(paint['text-color'] ?? null).match(/#[0-9a-f]{6}/gi) ?? [];
      for (const color of colors) expect(contrast(color, LAND), `${id} ${color}`).toBeGreaterThan(4.5);
    }
  });
});
