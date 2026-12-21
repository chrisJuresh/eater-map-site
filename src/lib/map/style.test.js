import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrast } from '../theme.js';
import { buildLocalStyle, buildOnlineStyle } from './style.js';

const LAND = '#23262b';
const { features } = JSON.parse(readFileSync('static/tube-lines.geojson', 'utf8'));
const colorsWhere = (tfl) => [
  ...new Set(features.map((f) => f.properties).filter((p) => p.color && p.base === false && p.tfl === tfl).map((p) => p.color))
];
const layer = (style, id) => style.layers.find((l) => l.id === id);

describe('dark map', () => {
  it('has the same layers as the light one, in the same order', () => {
    for (const build of [buildLocalStyle, buildOnlineStyle]) {
      expect(build(true).layers.map((l) => l.id)).toEqual(build(false).layers.map((l) => l.id));
    }
  });

  it('draws every rail colour in the data so that it can be seen', () => {
    for (const [id, tfl] of [['rail-tfl', true], ['rail-nr', false]]) {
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
