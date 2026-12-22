import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RAIL_LAYER } from '../src/lib/map/railPacks.js';
import { chunkFiles, preloadTags } from './preload.mjs';
import { railTiles, splitRestaurant } from './site-data.mjs';

describe('splitRestaurant', () => {
  it('keeps what the map needs apart from what the details show, and loses nothing', () => {
    const { place, details } = splitRestaurant({
      id: 'a', name: 'Alpha', lat: 51.5, lon: 0, priceRange: '$$', hours: ['x'], closed: null,
      description: 'Good', descriptions: [{ text: 'Good' }], phone: '1', phones: ['1'], websiteUrl: 'https://a.test', websiteUrls: []
    });
    expect(place).toEqual({ id: 'a', name: 'Alpha', lat: 51.5, lon: 0, priceRange: '$$', hours: ['x'] });
    // One website and no list of them: the single one has to survive.
    expect(details).toEqual({ descriptions: [{ text: 'Good' }], phones: ['1'], websiteUrl: 'https://a.test' });
  });

  it('keeps the rating for the lists, and what Google says for the details', () => {
    const google = { rating: 4.6, ratings: 765, kind: 'Indian', price: '$$', text: 'Long-running' };
    const { place, details } = splitRestaurant({ id: 'a', google });
    expect(place.google).toEqual({ rating: 4.6, ratings: 765, kind: 'Indian', price: '$$' });
    expect({ ...place, ...details }).toEqual({ id: 'a', google });
    expect(splitRestaurant({ id: 'b', google: { text: 'Only words' } }).place).toEqual({ id: 'b' });
  });
});

describe('railTiles', () => {
  const line = (properties, coordinates) => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates } });
  const near = (dx) => [[-0.5 + dx, 51.3], [-0.1 + dx, 51.5], [0.3 + dx, 51.7]]; // long enough to show on a world map
  const packs = railTiles({
    features: [
      ...[0, 1, 2, 3].map((lod) => line({ lod, line: `Level ${lod}`, tfl: true, color: `#0098D${lod}`, n: 2, oi: -0.5 }, near(0))),
      { type: 'Feature', properties: { station: true, name: 'Somewhere' }, geometry: { type: 'Point', coordinates: [-0.095, 51.502] } }
    ]
  });
  const text = (pack, key) => Buffer.from(packs.get(pack).get(key)).toString('latin1');

  it('has tiles from the whole world down to the closest zoom', () => {
    expect(packs.get('rail-low').has('0/0/0')).toBe(true);
    expect([...packs.values()].flatMap((tiles) => [...tiles.keys()]).some((key) => key.startsWith('15/'))).toBe(true);
    expect(text('rail-low', '0/0/0')).toContain(RAIL_LAYER);
  });

  it('puts in each tile only the detail its zoom shows', () => {
    const colours = (z) => {
      const found = [...packs.values()].flatMap((tiles) => [...tiles]).filter(([key]) => key.startsWith(`${z}/`));
      return new Set(found.flatMap(([, bytes]) => Buffer.from(bytes).toString('latin1').match(/#0098D\d/g)));
    };
    expect([0, 9, 10, 11, 12, 13, 14, 15].map((z) => [...colours(z)].join())).toEqual(
      ['#0098D0', '#0098D0', '#0098D1', '#0098D1', '#0098D2', '#0098D2', '#0098D3', '#0098D3']
    );
  });

  it('leaves stations out where they are never drawn', () => {
    expect(text('rail-home', '9/255/170')).not.toContain('Somewhere');
    expect(text('rail-10-511-340', '10/511/340')).toContain('Somewhere');
  });
});

describe('preloads', () => {
  it('follows imports without going round in circles', () => {
    const manifest = { a: { file: 'a.js', css: ['a.css'], imports: ['b'] }, b: { file: 'b.js', imports: ['a', 'gone'] } };
    expect(chunkFiles(manifest, 'a')).toEqual({ js: ['a.js', 'b.js'], css: ['a.css'] });
  });

  it('names fonts and sprites that exist', () => {
    const urls = preloadTags({ js: [], css: [] }).map((tag) => /href="([^"]+)"/.exec(tag)[1]);
    expect(urls.length).toBeGreaterThan(4);
    for (const url of urls) expect(readFileSync(`static${decodeURIComponent(url)}`).length).toBeGreaterThan(0);
  });
});
