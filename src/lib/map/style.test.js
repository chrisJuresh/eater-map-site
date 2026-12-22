import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { contrast } from '../theme.js';
import { STATION_ICON, STATION_LAYER, buildLocalStyle, buildOnlineStyle, stationIcon } from './style.js';

const LAND = '#23262b';
const { features } = JSON.parse(readFileSync('static/tube-lines.geojson', 'utf8'));
const colorsWhere = (tfl) => [
  ...new Set(features.map((f) => f.properties).filter((p) => p.color && p.base === false && p.tfl === tfl).map((p) => p.color))
];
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
        expect(copies.length).toBeGreaterThanOrEqual(4);
        for (const night of copies) {
          const day = layer(style, night.id.replace(/-dark$/, ''));
          const opacity = `${day.type}-opacity`;
          expect((dark ? day : night).paint[opacity], night.id).toBe(0);
          expect((dark ? night : day).paint[opacity], night.id).not.toBe(0);
        }
      }
    }
  });

  it('draws every rail colour in the data so that it can be seen', () => {
    for (const [id, tfl] of [['rail-tfl-dark', true], ['rail-nr-dark', false]]) {
      const match = layer(buildLocalStyle(true), id).paint['line-color'];
      const drawn = new Map();
      for (let i = 2; i < match.length - 1; i += 2) drawn.set(match[i], match[i + 1]);
      const colors = colorsWhere(tfl);
      expect(colors.length).toBeGreaterThan(10);
      for (const color of colors) {
        expect(drawn.has(color), `${id} ${color} is not listed in style.js`).toBe(true);
        expect(contrast(drawn.get(color), LAND), color).toBeGreaterThan(3);
      }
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
