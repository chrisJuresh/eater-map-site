import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FAN_CLEARANCE, FAN_GAP, FAN_MAX, FAN_OPEN_SLACK, MAX_ZOOM, markerRadius } from '../constants.js';
import { layoutFan, stackOffset, worldOf } from './fan.js';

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
    const data = [at('a', 0, 0), at('b', 2 * markerRadius(16) + FAN_OPEN_SLACK + 4, 0)];
    expect(layoutFan(data[0], data, 16)).toBeNull();
    expect(layoutFan(data[0], [data[0]], 16)).toBeNull();
  });

  it('opens a small pile at any zoom, however far out', () => {
    const data = [at('a', 0, 0), at('b', 3, 0), at('c', 0, 4), at('d', 6, 6)];
    for (let zoom = 5; zoom <= 16; zoom++) expect(layoutFan(data[0], data, zoom).members).toHaveLength(4);
  });

  it('stays shut on a pile with too many for one fan, until zooming in thins it out', () => {
    // Pairs, 25px from the next: all one crowd at 16, and 100px apart at 18.
    const data = Array.from({ length: 40 }, (_, i) => at(`r${i}`, (i % 5) * 25, Math.floor((i % 20) / 5) * 25 + (i < 20 ? 0 : 3)));
    expect(layoutFan(data[7], data, 16)).toBeNull();
    expect(ids(layoutFan(data[7], data, 18))).toEqual(['r27', 'r7']);
  });

  it('is not put off by a crowd that is nowhere near', () => {
    const crowd = Array.from({ length: 49 }, (_, i) => at(`r${i}`, 150 + (i % 7) * 9, Math.floor(i / 7) * 9));
    const data = [at('a', 0, 0), at('b', 5, 0), ...crowd];
    expect(ids(layoutFan(data[0], data, 16))).toEqual(['a', 'b']);
  });

  it('holds an open fan a little past the limit, so a pinch cannot flap it', () => {
    const data = Array.from({ length: FAN_MAX + 2 }, (_, i) => at(`r${i}`, i % 4, Math.floor(i / 4)));
    const open = layoutFan(data[0], data.slice(0, FAN_MAX), 16);
    expect(layoutFan(data[0], data, 16)).toBeNull();
    expect(layoutFan(data[0], data, 16, { from: open }).members).toHaveLength(FAN_MAX + 2);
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
  });

  it('keeps a seat for the selected dot after it has parted from the rest', () => {
    const data = [at('a', 0, 0), at('b', 10, 0), at('c', 90, 0)];
    expect(ids(layoutFan(data[0], data, 16))).toEqual(['a', 'b']);
    expect(ids(layoutFan(data[0], data, 16, { keepId: 'c' }))).toEqual(['a', 'b', 'c']);
  });

  it('eases back to the real positions as you zoom in, ending with nothing to undo', () => {
    const data = [at('a', 0, 0), at('b', 12, 0)];
    let fan = layoutFan(data[0], data, 15);
    const shift = (zoom) => {
      fan &&= layoutFan(data[0], data, zoom, { from: fan });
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

describe('worldOf', () => {
  it('is Web Mercator, worked out once for a list', () => {
    const data = [at('a', 0, 0), { id: 'b', lon: 180, lat: 0 }, { id: 'c', lon: -180, lat: 85.0511287798 }];
    const { x, y } = worldOf(data);
    expect(x[0]).toBeCloseTo((LON + 180) / 360, 14);
    expect([x[1], y[1], x[2]]).toEqual([1, 0.5, 0]);
    expect(y[2]).toBeCloseTo(0, 9);
    expect(worldOf(data).x).toBe(x);
    expect(worldOf([...data]).x).not.toBe(x);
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
  const load = async () => {
    const { annotateRestaurants } = await import('../data.js');
    return annotateRestaurants(JSON.parse(readFileSync(DATA, 'utf8')).restaurants);
  };

  it('never covers a dot with a fan', async () => {
    const all = await load();
    const world = all.map((r) => {
      const sin = Math.sin((r.lat * Math.PI) / 180);
      return [(r.lon + 180) / 360, 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)];
    });
    for (const zoom of [10, 12, 14, 15.3, 16.5]) {
      const scale = 512 * 2 ** zoom;
      for (let a = 0; a < all.length; a += 9) {
        const fan = layoutFan(all[a], all, zoom);
        if (!fan) continue;
        expect(fan.members.length).toBeLessThanOrEqual(FAN_MAX);
        expect(tightest(fan.members)).toBeGreaterThan(FAN_GAP - 3);
        const from = stackOffset(all[a], zoom);
        const inFan = new Set(ids(fan));
        all.forEach((r, i) => {
          if (inFan.has(r.id)) return;
          const offset = stackOffset(r, zoom);
          const x = (world[i][0] - world[a][0]) * scale + offset.x - from.x;
          const y = (world[i][1] - world[a][1]) * scale + offset.y - from.y;
          const nearest = Math.min(...fan.members.map((m) => Math.hypot(m.x - x, m.y - y)));
          if (nearest < markerRadius(zoom) + FAN_CLEARANCE - 0.1) throw new Error(`${r.name} is under the fan of ${all[a].name} at ${zoom}`);
        });
      }
    }
  });

  it('leaves nobody too crowded to open once you are zoomed right in', async () => {
    const all = await load();
    for (const r of all) {
      if (layoutFan(r, all, MAX_ZOOM)) continue;
      // Shut, so it must be because it stands alone, not because there are too many.
      expect(all.filter((o) => o !== r && layoutFan(r, [r, o], MAX_ZOOM)).map((o) => o.name)).toEqual([]);
    }
  });
});
