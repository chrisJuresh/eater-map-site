import { describe, expect, it } from 'vitest';
import { STRIP_ARROW, STRIP_FADE, nextStop, stationAt } from './strip.js';

// Farringdon's lines are wider than the screen; the three after it share one.
const row = { starts: [0, 660, 800, 930], view: 366, total: 1101 };
const max = row.total - row.view;

describe('stationAt', () => {
  it('starts at the first station and ends at the last', () => {
    expect(stationAt(0, row)).toBe(0);
    expect(stationAt(max, row)).toBe(3);
  });

  it('gives every station its turn, in order', () => {
    const seen = [];
    for (let x = 0; x <= max; x++) seen.push(stationAt(x, row));
    expect([...new Set(seen)]).toEqual([0, 1, 2, 3]);
    expect(seen).toEqual([...seen].sort());
  });

  it('does not light a station that is still out of sight', () => {
    for (let x = 0; x <= max; x++) expect(row.starts[stationAt(x, row)]).toBeLessThan(x + row.view - STRIP_ARROW);
  });

  it('holds still when pulled past either end, or when everything fits', () => {
    expect(stationAt(-40, row)).toBe(0);
    expect(stationAt(max + 40, row)).toBe(3);
    expect(stationAt(0, { starts: [0, 120], view: 366, total: 366 })).toBe(0);
  });
});

describe('nextStop', () => {
  it('never passes over anything that has not been on screen, and gets to the end', () => {
    let x = 0;
    let taps = 0;
    while (x < max) {
      const to = nextStop(x, row);
      expect(to).toBeGreaterThan(x);
      expect(to + STRIP_FADE).toBeLessThanOrEqual(x + row.view - STRIP_ARROW + 40);
      x = to;
      expect(++taps).toBeLessThan(10);
    }
    expect(x).toBe(max);
  });

  it('stops at the next station when that is nearer, clear of the fade', () => {
    expect(nextStop(0, { starts: [0, 200, 420], view: 366, total: 1200 })).toBe(200 - STRIP_FADE);
  });
});
