import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FAN_CLEARANCE, FAN_GAP, FAN_MAX, FAN_MIN_ZOOM, FAN_OPEN_PX, markerRadius } from '../constants.js';
import { layoutFan, stackOffset } from './fan.js';

// Restaurants placed by px offset from Charing Cross, as they stand at zoom 16.
const LAT = 51.5074;
const LON = -0.1278;
const WORLD = 512 * 2 ** 16;
const at = (id, px, py) => ({
  id,
  lon: LON + (px / WORLD) * 360,
  lat: LAT - (py / WORLD) * 360 * Math.cos((LAT * Math.PI) / 180),
  offsetX: 0,
  offsetY: 0
});

/** Closest two dots in a layout. */
function tightest(members) {
  let min = Infinity;
  members.forEach((a, i) =>
    members.slice(i + 1).forEach((b) => (min = Math.min(min, Math.hypot(a.x - b.x, a.y - b.y))))
  );
  return min;
}
const ids = (fan) => fan.members.map((m) => m.restaurant.id).sort();

describe('layoutFan', () => {
  it('leaves a dot with room around it alone', () => {
    const data = [at('a', 0, 0), at('b', FAN_OPEN_PX + 4, 0)];
    expect(layoutFan(data[0], data, 16)).toBeNull();
    expect(layoutFan(data[0], [data[0]], 16)).toBeNull();
  });

  it('does not open below the zoom gate, but an open one survives a little past it', () => {
    const data = [at('a', 0, 0), at('b', 1, 0)];
    expect(layoutFan(data[0], data, FAN_MIN_ZOOM - 0.2)).toBeNull();
    expect(layoutFan(data[0], data, FAN_MIN_ZOOM - 0.2, { wasOpen: true })).not.toBeNull();
    expect(layoutFan(data[0], data, FAN_MIN_ZOOM - 1, { wasOpen: true })).toBeNull();
  });

  it('keeps the tapped dot where it is and gives every pair its gap', () => {
    for (const n of [2, 3, 5, 8, 14]) {
      const data = Array.from({ length: n }, (_, i) => at(`r${i}`, (i % 4) * 3, i * 2));
      const fan = layoutFan(data[0], data, 16);
      expect(fan.members).toHaveLength(n);
      expect(Math.hypot(fan.members[0].x, fan.members[0].y)).toBe(0);
      expect(tightest(fan.members)).toBeGreaterThan(FAN_GAP - 1);
    }
  });

  it('separates dots at the very same point', () => {
    const data = Array.from({ length: 6 }, (_, i) => at(`r${i}`, 0, 0));
    expect(tightest(layoutFan(data[0], data, 16).members)).toBeGreaterThan(FAN_GAP - 1);
  });

  it('takes in whatever it would otherwise land on', () => {
    // c is clear of a, but b is pushed to 40px and would sit on it.
    const data = [at('a', 0, 0), at('b', 10, 0), at('c', 55, 0), at('far', 200, 0)];
    const fan = layoutFan(data[0], data, 16);
    expect(ids(fan)).toEqual(['a', 'b', 'c']);
    expect(fan.covered).toEqual([]);
  });

  it('caps a huge stack and reports what is left underneath', () => {
    const data = Array.from({ length: 40 }, (_, i) => at(`r${i}`, (i % 7) * 4, Math.floor(i / 7) * 4));
    const fan = layoutFan(data[0], data, 16);
    expect(fan.members).toHaveLength(FAN_MAX);
    expect(fan.covered.length).toBeGreaterThan(0);
    const shown = new Set(fan.members.map((m) => m.restaurant.id));
    expect(fan.covered.some((r) => shown.has(r.id))).toBe(false);
  });

  it('always keeps a seat for the selected dot', () => {
    const data = Array.from({ length: 40 }, (_, i) => at(`r${i}`, i, 0));
    const fan = layoutFan(data[0], data, 16, { keepId: 'r39' });
    expect(fan.members).toHaveLength(FAN_MAX);
    expect(ids(fan)).toContain('r39');
  });

  it('eases back to the real positions as you zoom in, ending with nothing to undo', () => {
    const data = [at('a', 0, 0), at('b', 12, 0)];
    const shift = (zoom) => {
      const fan = layoutFan(data[0], data, zoom, { wasOpen: true });
      return fan ? Math.hypot(fan.members[1].x - fan.members[1].homeX, fan.members[1].y - fan.members[1].homeY) : 0;
    };
    let previous = shift(15);
    for (let zoom = 15.02; zoom < 18; zoom += 0.02) {
      const now = shift(zoom);
      expect(now).toBeLessThanOrEqual(previous + 0.05); // only ever inwards
      expect(previous - now).toBeLessThan(1.5); // and never in a jump
      previous = now;
    }
    expect(previous).toBe(0);
  });
});

describe('markerRadius', () => {
  it('grows smoothly with zoom and never jumps', () => {
    for (let zoom = 5; zoom < 18; zoom += 0.05) {
      const growth = markerRadius(zoom + 0.05) - markerRadius(zoom);
      expect(growth).toBeGreaterThanOrEqual(0);
      expect(growth).toBeLessThan(0.15);
    }
  });
});

// The real map, when the (private, git-ignored) data is on this machine.
const DATA = 'static/data/restaurants.json';
describe.skipIf(!existsSync(DATA))('layoutFan on the real data', () => {
  it('never leaves a dot showing under a fan', async () => {
    const { annotateRestaurants } = await import('../data.js');
    const all = annotateRestaurants(JSON.parse(readFileSync(DATA, 'utf8')).restaurants);
    const world = all.map((r) => {
      const sin = Math.sin((r.lat * Math.PI) / 180);
      return [(r.lon + 180) / 360, 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)];
    });
    for (const zoom of [14, 15.3, 16.5]) {
      const scale = 512 * 2 ** zoom;
      for (let a = 0; a < all.length; a += 9) {
        const fan = layoutFan(all[a], all, zoom);
        if (!fan) continue;
        expect(tightest(fan.members)).toBeGreaterThan(FAN_GAP - 3);
        const accounted = new Set([...ids(fan), ...fan.covered.map((r) => r.id)]);
        const from = stackOffset(all[a], zoom);
        all.forEach((r, i) => {
          if (accounted.has(r.id)) return;
          const offset = stackOffset(r, zoom);
          const x = (world[i][0] - world[a][0]) * scale + offset.x - from.x;
          const y = (world[i][1] - world[a][1]) * scale + offset.y - from.y;
          const nearest = Math.min(...fan.members.map((m) => Math.hypot(m.x - x, m.y - y)));
          if (nearest < FAN_CLEARANCE - 0.01) throw new Error(`${r.name} shows under the fan of ${all[a].name} at ${zoom}`);
        });
      }
    }
  });
});
