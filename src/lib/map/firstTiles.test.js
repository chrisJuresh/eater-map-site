import { describe, expect, it } from 'vitest';
import { mapSize, openingView, tilesInView } from './firstTiles.js';

describe('the tiles the map opens on', () => {
  const phone = mapSize(390, 844);

  it('is the whole of London on a phone', () => {
    expect(phone).toEqual({ width: 390, height: 844 });
    expect(tilesInView(phone, openingView(phone))).toEqual([[8, 127, 84], [8, 127, 85], [8, 128, 84], [8, 128, 85]]);
  });

  it('leaves out the panel beside the map on a computer', () => {
    expect(mapSize(1440, 900)).toEqual({ width: 1040, height: 900 });
    expect(mapSize(1000, 900).width).toBeCloseTo(680, 5);
  });

  it('is where a shared link points', () => {
    const tiles = tilesInView(phone, openingView(phone, { zoom: 15.4, lat: 51.5136, lon: -0.1365 }));
    expect(tiles).toContainEqual([15, 16371, 10895]);
    expect(tiles.length).toBeLessThanOrEqual(6);
  });

  it('stops at the edge of the world and at the deepest tiles there are', () => {
    expect(tilesInView(phone, { zoom: 0, center: [0.5, 0.5] })).toEqual([[0, 0, 0]]);
    expect(tilesInView(phone, { zoom: 18, center: [0.5, 0.5] })[0][0]).toBe(15);
  });
});
