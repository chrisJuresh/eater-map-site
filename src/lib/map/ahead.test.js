import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepAhead, standIn, tilesAhead } from './ahead.js';
import { mercator, tilesInView } from './firstTiles.js';

const phone = { width: 412, height: 915, zoom: 13.4, center: [0.49965, 0.3325] };
const names = (tiles) => tiles.map((t) => t.join('/'));

describe('what to have ready', () => {
  it('covers the view itself, and all round it', () => {
    const ahead = names(tilesAhead(phone));
    for (const tile of names(tilesInView(phone, phone))) expect(ahead).toContain(tile);
    const side = { ...phone, center: [phone.center[0] + 200 / (512 * 2 ** 13.4), phone.center[1]] };
    for (const tile of names(tilesInView(phone, side))) expect(ahead).toContain(tile);
  });

  it('has the next zoom out ready first, for the whole of the screen', () => {
    const ahead = tilesAhead(phone);
    expect(ahead[0][0]).toBe(12);
    const out = { ...phone, zoom: 12.4 };
    for (const tile of names(tilesInView(phone, out))) expect(names(ahead)).toContain(tile);
  });

  it('stays a modest number of tiles, within the zooms there are', () => {
    expect(tilesAhead(phone).length).toBeLessThan(60); // the cache on a phone
    const limited = tilesAhead({ ...phone, minZoom: 12, maxZoom: 13 });
    expect(new Set(limited.map(([z]) => z))).toEqual(new Set([12, 13]));
    expect(tilesAhead({ ...phone, zoom: 0 }).every(([z, x, y]) => z >= 0 && x < 2 ** z && y < 2 ** z)).toBe(true);
  });

  it('is only the view when the map is on its way there', () => {
    expect(names(tilesAhead(phone, 'arriving')).sort()).toEqual(names(tilesInView(phone, phone)).sort());
  });
});

// As much of MapLibre's as ahead.js touches.
class TileID {
  constructor(overscaledZ, wrap, z, x, y) {
    Object.assign(this, { overscaledZ, wrap, canonical: { z, x, y }, key: `${overscaledZ}/${z}/${x}/${y}` });
  }
  scaledTo(to) {
    const { z, x, y } = this.canonical;
    return to > z ? new TileID(to, 0, z, x, y) : new TileID(to, 0, to, x >> (z - to), y >> (z - to));
  }
  overscaleFactor() {
    return 2 ** (this.overscaledZ - this.canonical.z);
  }
}
class Tile {
  constructor(tileID) {
    this.tileID = tileID;
  }
  hasData() {
    return Boolean(this.loaded);
  }
  getExpiryTimeout() {}
}
function manager({ minzoom = 0, maxzoom = 15 } = {}) {
  const shown = new Map();
  const cached = new Map();
  return {
    id: 'world',
    shown,
    cached,
    loaded: () => true,
    _source: {
      type: 'vector',
      minzoom,
      maxzoom,
      tileSize: 512,
      loadTile: vi.fn(async (tile) => void (tile.loaded = true)),
      unloadTile: vi.fn(),
      abortTile: vi.fn(async () => {})
    },
    _inViewTiles: { getTileById: (key) => shown.get(key), getAllTiles: () => [...shown.values()] },
    _outOfViewCache: { max: 100, has: (id) => cached.has(id.key), add: (id, tile) => cached.set(id.key, tile) },
    _addTile(id) {
      const tile = cached.get(id.key) ?? new Tile(id);
      cached.delete(id.key);
      shown.set(id.key, tile);
      return tile;
    },
    _updateRetainedTiles(wanted) {
      return Object.fromEntries(wanted.map((id) => (this._addTile(id), [id.key, id])));
    }
  };
}
const held = (m, id) => m.cached.set(id.key, Object.assign(new Tile(id), { loaded: true }));

it('is a coarse picture of all round while the map moves', () => {
  const net = tilesAhead(phone, 'moving');
  expect(new Set(net.map(([z]) => z))).toEqual(new Set([11, 9]));
  expect(net.length).toBeLessThan(20);
  for (const tile of names(tilesInView(phone, { ...phone, zoom: 11.4 }))) expect(names(net)).toContain(tile);
});

it('has the saved tiles behind closer ones there first', () => {
  const near = { ...phone, zoom: 16.2, savedTo: 14 };
  const under = names(tilesInView(phone, near, 14));
  for (const when of ['still', 'moving', 'arriving']) {
    const tiles = tilesAhead(near, when);
    expect(tiles[0][0]).toBe(14);
    for (const tile of under) expect(names(tiles)).toContain(tile);
  }
  expect(tilesAhead({ ...phone, savedTo: 14 })).toEqual(tilesAhead(phone)); // no closer than them
});

describe('standing in for a tile that is not in yet', () => {
  const wanted = new TileID(13, 0, 13, 4092, 2723);

  it('uses the nearest larger one the cache holds', () => {
    const m = manager();
    standIn(m);
    held(m, wanted.scaledTo(9));
    held(m, wanted.scaledTo(11));
    const kept = m._updateRetainedTiles([wanted], 13);
    expect(Object.keys(kept).sort()).toEqual([wanted.scaledTo(11).key, wanted.key].sort());
    expect(m.shown.get(wanted.scaledTo(11).key).hasData()).toBe(true);
  });

  it('asks for nothing itself, and leaves a tile that is in alone', () => {
    const m = manager();
    standIn(m);
    expect(Object.keys(m._updateRetainedTiles([wanted], 13))).toEqual([wanted.key]);
    expect(m.shown.size).toBe(1);
    m._addTile = () => {}; // the map has it already
    m.shown.get(wanted.key).loaded = true;
    held(m, wanted.scaledTo(12));
    expect(Object.keys(m._updateRetainedTiles([wanted], 13))).toEqual([wanted.key]);
  });

  it('is not needed where smaller ones already make up the tile', () => {
    const children = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([dx, dy]) => new TileID(14, 0, 14, 2 * 4092 + dx, 2 * 2723 + dy));
    const count = (shown) => {
      const m = manager();
      const plain = m._updateRetainedTiles;
      m._updateRetainedTiles = function (...args) {
        for (const id of shown) this._addTile(id).loaded = true;
        return Object.assign(plain.apply(this, args), Object.fromEntries(shown.map((id) => [id.key, id])));
      };
      standIn(m);
      held(m, wanted.scaledTo(12));
      return Object.keys(m._updateRetainedTiles([wanted], 13)).includes(wanted.scaledTo(12).key);
    };
    expect(count(children)).toBe(false);
    expect(count(children.slice(1))).toBe(true);
  });

  it('leaves alone a MapLibre it does not know', () => {
    const strange = { _source: {}, _updateRetainedTiles: () => 'as it was' };
    standIn(strange);
    expect(strange._updateRetainedTiles()).toBe('as it was');
  });
});

describe('loading ahead', () => {
  function setup(options, savedTo) {
    const world = manager(options);
    const first = new TileID(13, 0, 13, 4092, 2723);
    world._addTile(first).loaded = true;
    const on = {};
    const map = {
      style: { tileManagers: { world }, _layers: { roads: { source: 'world' } } },
      getContainer: () => ({ clientWidth: 412, clientHeight: 915 }),
      getZoom: () => 13.4,
      getCenter: () => ({ lng: -0.126, lat: 51.513 }),
      getMinZoom: () => 2,
      getMaxZoom: () => 18,
      isMoving: () => false,
      on: (name, run) => (on[name] = run),
      off: vi.fn()
    };
    return { world, map, on, ahead: keepAhead(map, { saved: (_, z) => z <= (savedTo ?? -1) }) };
  }

  it('fills the cache once the map is still, and touches nothing on the screen', async () => {
    const { world, on } = setup();
    on.idle();
    await vi.waitFor(() => expect(world.cached.size).toBeGreaterThan(20));
    expect(world.shown.size).toBe(1);
    const count = world._source.loadTile.mock.calls.length;
    await new Promise((r) => setTimeout(r, 20));
    on.idle(); // the same view again: we have it all
    await new Promise((r) => setTimeout(r, 20));
    expect(world._source.loadTile.mock.calls.length).toBeGreaterThanOrEqual(count);
    expect(new Set(world._source.loadTile.mock.calls.map(([t]) => t.tileID.key)).size).toBe(world._source.loadTile.mock.calls.length);
  });

  it('stops asking as soon as the map moves', async () => {
    const { world, on } = setup();
    on.idle();
    on.movestart({ originalEvent: {} });
    await new Promise((r) => setTimeout(r, 20));
    expect(world._source.loadTile.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('loads a coarse picture a little at a time while the map moves', async () => {
    const { world, map, on } = setup();
    on.move();
    expect(world._source.loadTile).not.toHaveBeenCalled(); // before the first view is in
    map.isMoving = () => true;
    on.idle();
    on.movestart({ originalEvent: {} });
    await new Promise((r) => setTimeout(r, 260)); // looks again only so often
    on.move();
    expect(world._source.loadTile).toHaveBeenCalledTimes(2);
    on.move(); // the very next frame
    expect(world._source.loadTile).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(world.cached.size).toBeGreaterThan(5));
    expect([...world.cached.values()].every(({ tileID }) => tileID.overscaledZ < 13)).toBe(true);
  });

  it('goes on loading where the map is flying to once it has set off', async () => {
    const { world, on, ahead } = setup();
    const lng = (16336 / 2 ** 15) * 360 - 180; // where tiles meet
    ahead.expect({ center: [lng, 51.4], zoom: 15.05 });
    on.movestart({});
    on.move();
    const there = tilesInView(phone, { zoom: 15.05, center: mercator(lng, 51.4) });
    expect(there.length).toBeGreaterThan(3); // more than are loaded at a time
    await vi.waitFor(() => {
      const held = [...world.cached.values()].map(({ tileID: { canonical: c } }) => `${c.z}/${c.x}/${c.y}`);
      for (const tile of names(there)) expect(held).toContain(tile);
    });
  });

  it('lays the last tiles out again for closer up, rather than ask for ones that do not exist', async () => {
    const { world, ahead } = setup();
    ahead.expect({ center: [-0.126, 51.513], zoom: 17.2 });
    await vi.waitFor(() => expect(world.cached.size).toBeGreaterThan(0));
    for (const { tileID } of world.cached.values()) {
      expect(tileID.overscaledZ).toBe(17);
      expect(tileID.canonical.z).toBe(15);
    }
  });

  it('starts again after the graphics context is lost with loads under way', async () => {
    const { world, map, on } = setup();
    world._source.loadTile = vi.fn(() => new Promise(() => {})); // never heard of again
    on.idle();
    expect(world._source.loadTile).toHaveBeenCalledTimes(3);
    map.style = null;
    expect(() => on.move()).not.toThrow();
    const fresh = manager();
    fresh._addTile(new TileID(13, 0, 13, 4092, 2723)).loaded = true;
    map.style = { tileManagers: { world: fresh }, _layers: { roads: { source: 'world' } } };
    on.idle();
    await vi.waitFor(() => expect(fresh.cached.size).toBeGreaterThan(20));
  });

  describe('on a slow line', () => {
    const later = (ms) => vi.spyOn(performance, 'now').mockImplementation(() => ms);
    afterEach(() => vi.restoreAllMocks());

    it('loads one at a time, and gives way as soon as the map moves', async () => {
      later(1000);
      const { world, on } = setup();
      const waiting = [];
      // One that is called off never ends, as in MapLibre.
      world._source.loadTile = vi.fn((tile) => new Promise((resolve) => waiting.push(() => tile.aborted || resolve((tile.loaded = true)))));
      on.idle();
      expect(waiting.length).toBe(3); // nobody knows yet
      later(4000);
      waiting.splice(0).forEach((arrive) => arrive());
      await vi.waitFor(() => expect(waiting.length).toBe(1));
      later(8000);
      on.movestart({ originalEvent: {} });
      expect(world._source.abortTile).toHaveBeenCalledOnce();
      waiting.splice(0).forEach((arrive) => arrive());
      await new Promise((r) => setTimeout(r, 20));
      on.move();
      expect(waiting.length).toBe(0);
      expect(world.cached.size).toBe(3);
      expect(world._source.unloadTile).toHaveBeenCalledOnce();
      on.idle(); // and it does not stand in the way of the rest
      expect(waiting.length).toBe(1);
    });

    it('goes on loading what is on the phone, moving or not', async () => {
      later(1000);
      const { world, map, on } = setup({}, 14);
      const slowly = vi.fn(() => new Promise(() => {}));
      const atOnce = world._source.loadTile;
      world._source.loadTile = vi.fn((tile) => (tile.tileID.canonical.z > 14 ? slowly(tile) : atOnce(tile)));
      map.getZoom = () => 16.2;
      on.render(); // the first view, long before it is all in
      await vi.waitFor(() => expect(world.cached.size).toBeGreaterThan(0));
      expect([...world.cached.values()].every(({ tileID }) => tileID.canonical.z === 14)).toBe(true);
      const before = world.cached.size;
      later(9000);
      on.movestart({ originalEvent: {} });
      slowly.mockClear();
      map.getCenter = () => ({ lng: 0.1, lat: 51.4 });
      on.move();
      await vi.waitFor(() => expect(world.cached.size).toBeGreaterThan(before + 1));
      expect(slowly).not.toHaveBeenCalled();
    });

    it('lays something coarse under a first view that is not coming', async () => {
      vi.useFakeTimers();
      try {
        const { world, map, on } = setup();
        const held = () => [...world.cached.values()].map(({ tileID: { canonical: c } }) => [c.z, c.x, c.y]);
        world.loaded = () => false;
        on.render();
        on.movestart({ originalEvent: {} }); // nobody waits that long
        await vi.advanceTimersByTimeAsync(3000);
        expect(held()).toEqual([[6, 31, 21]]);
        map.getCenter = () => ({ lng: 0.3, lat: 51.4 }); // past Greenwich, where the next one begins
        on.moveend({});
        await vi.advanceTimersByTimeAsync(400);
        expect(held()).toEqual([[6, 31, 21], [6, 32, 21]]);
        const quick = setup();
        quick.on.render();
        quick.map.isMoving = () => true; // so that nothing else is loaded
        quick.on.idle();
        await vi.advanceTimersByTimeAsync(3000);
        expect(quick.world.cached.size).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('shows the country from the phone where the streets are not on it', async () => {
      const { world, map, on } = setup({}, 9);
      world._source.loadTile = vi.fn(async (tile) => {
        if (tile.tileID.canonical.z > 9) await new Promise(() => {});
        tile.loaded = true;
      });
      map.getZoom = () => 13.4;
      on.render();
      await vi.waitFor(() => expect(world.cached.size).toBeGreaterThan(0));
      expect([...world.cached.values()].every(({ tileID }) => tileID.canonical.z === 9)).toBe(true);
    });

    it('has the map look again when the tile it was missing comes', async () => {
      const { world, map, on } = setup({}, 14);
      map._update = vi.fn();
      world.loaded = () => false;
      on.render();
      await vi.waitFor(() => expect(map._update).toHaveBeenCalled());
    });
  });

  it('loads no more than there is room for', async () => {
    const { world, on } = setup();
    world._outOfViewCache.max = 12;
    on.idle();
    await new Promise((r) => setTimeout(r, 50));
    expect(world._source.loadTile.mock.calls.length).toBeLessThanOrEqual(12);
    expect(world._source.loadTile.mock.calls.length).toBeGreaterThan(8);
    expect(world._source.loadTile.mock.calls[0][0].tileID.overscaledZ).toBe(12); // the likeliest are among them
  });

  it('lets go of a tile that did not load', async () => {
    const { world, ahead } = setup();
    world._source.loadTile = vi.fn(async () => Promise.reject(new Error('offline')));
    ahead.expect({ center: [-0.126, 51.513], zoom: 13.4 });
    await vi.waitFor(() => expect(world._source.unloadTile).toHaveBeenCalled());
  });

  it('gives back a tile that the map has fetched for itself meanwhile', async () => {
    const { world, ahead } = setup();
    world._source.loadTile = vi.fn(async (tile) => {
      world._addTile(tile.tileID);
      tile.loaded = true;
    });
    ahead.expect({ center: [-0.126, 51.513], zoom: 13.4 });
    await vi.waitFor(() => expect(world._source.unloadTile).toHaveBeenCalled());
    expect(world.cached.size).toBe(0);
  });
});

it('MapLibre still has the insides it reaches into', () => {
  const code = readFileSync('node_modules/maplibre-gl/dist/maplibre-gl.js', 'utf8');
  for (const name of ['_updateRetainedTiles(', '_addTile(', '_outOfViewCache', '_inViewTiles', 'tileManagers', 'getTileById(', 'getAllTiles(', 'overscaleFactor(', 'scaledTo(', 'getExpiryTimeout(', 'unloadTile(']) {
    expect(code, name).toContain(name);
  }
});
