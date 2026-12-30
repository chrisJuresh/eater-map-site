// Tiles before they are needed. MapLibre asks for a tile once it is on the screen, and
// until it arrives there is bare ground, most of all when zooming out. So:
// - whenever the map comes to rest, the tiles just outside the view, those of the zooms
//   you would pass through going out, and the middle of the next two in, are loaded into
//   its own cache of tiles out of view
// - a tile that is not in yet is stood in for by whichever larger one the cache holds.
//   Left alone, MapLibre only uses larger ones that are on the screen already
//
// Reaches into MapLibre's TileManager, which has no public way to do either. Whatever is
// not there as expected is left as MapLibre does it: ahead.test.js says if an update
// moves something.

import { mercator } from './firstTiles.js';

const TILE_PX = 512;
/** Loads at a time: enough to be done in a second or two, few enough that the tiles of a
 *  new view are not stuck behind them. */
const AT_ONCE = 3;
/** Zooms out to have ready. Not every one, as each does for those in from it. */
const ZOOMS_OUT = [1, 2, 4, 7];
/** How far past each edge of the view to have ready, as a share of it. */
const MARGIN = 0.5;
/** While it moves, only a coarse picture of all round, for whatever is not in yet: these
 *  zooms out, a load or two at a time, looked at again this often (ms). The coarsest first:
 *  a few of those are something to show wherever you go next. */
const NET_ZOOMS = [4, 2];
const NET_AT_ONCE = 2;
const NET_EVERY = 250;

/** Every tile of zoom `z` under a box as [x, y], nearest the middle first. */
function cover(z, [cx, cy], halfWidth, halfHeight) {
  const count = 2 ** z;
  const range = (middle, half) => {
    const at = (v) => Math.min(count - 1, Math.max(0, Math.floor(v * count)));
    return [at(middle - half), at(middle + half)];
  };
  const [x0, x1] = range(cx, halfWidth);
  const [y0, y1] = range(cy, halfHeight);
  const tiles = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tiles.push([x, y]);
  const far = ([x, y]) => Math.hypot((x + 0.5) / count - cx, (y + 0.5) / count - cy);
  return tiles.sort((a, b) => far(a) - far(b));
}

/**
 * What to have ready around a view, as [z, x, y], the likeliest wanted first. `z` can be
 * past the source's own last zoom: those are its last tiles, laid out again for closer up.
 * @param {{ width: number, height: number, zoom: number, center: number[], minZoom?: number, maxZoom?: number }} view
 *   `center` across the world, 0 to 1
 * @param {'still' | 'moving' | 'arriving'} [map] 'arriving' is on its way there by itself,
 *   so only the view itself
 */
export function tilesAhead({ width, height, zoom, center, minZoom = 0, maxZoom = 22 }, map = 'still') {
  const here = Math.floor(zoom);
  const world = TILE_PX * 2 ** zoom;
  const [w, h] = [width / world / 2, height / world / 2];
  const at = (z, share) => (z < minZoom || z > maxZoom ? [] : cover(z, center, w * share, h * share).map(([x, y]) => [z, x, y]));
  if (map === 'arriving') return at(here, 1);
  if (map === 'moving') return NET_ZOOMS.flatMap((out) => at(here - out, 2 ** out));
  const [next, ...further] = ZOOMS_OUT;
  return [
    ...at(here - next, 2 ** next),
    ...at(here + 1, 1 / 2),
    ...at(here, 1 + 2 * MARGIN),
    ...further.flatMap((out) => at(here - out, 2 ** out)),
    ...at(here + 2, 1 / 4)
  ];
}

/** The zooms at which anything is drawn from a source: offline, one hands over to another. */
function zoomsOf(style, source) {
  let [from, to] = [Infinity, 0];
  for (const { source: of, minzoom = 0, maxzoom = 24 } of style.layers) {
    if (of !== source) continue;
    from = Math.min(from, minzoom);
    to = Math.max(to, maxzoom);
  }
  return [from, Math.ceil(to) - 1];
}

/** Is everything used below there? */
const isFamiliar = (manager) =>
  ['_updateRetainedTiles', '_addTile'].every((name) => typeof manager[name] === 'function') &&
  ['has', 'add'].every((name) => typeof manager._outOfViewCache?.[name] === 'function') &&
  typeof manager._inViewTiles?.getTileById === 'function';

/** Do smaller tiles on the screen already make up all of this one? */
function isMadeUp(manager, id, kept) {
  let share = 0;
  for (const other of Object.values(kept)) {
    if (other.overscaledZ <= id.overscaledZ || other.scaledTo(id.overscaledZ).key !== id.key) continue;
    if (manager._inViewTiles.getTileById(other.key)?.hasData()) share += 4 ** (id.canonical.z - other.canonical.z);
  }
  return share >= 1;
}

/** Have a larger tile from the cache stand in for one that is not in yet. */
export function standIn(manager) {
  if (manager.standsIn || !isFamiliar(manager)) return;
  manager.standsIn = true;
  const original = manager._updateRetainedTiles;
  manager._updateRetainedTiles = function (wanted, zoom) {
    const kept = original.call(this, wanted, zoom);
    const least = this._source.minzoom;
    for (const id of wanted) {
      if (this._inViewTiles.getTileById(id.key)?.hasData() || isMadeUp(this, id, kept)) continue;
      for (let z = id.overscaledZ - 1; z >= least; z--) {
        const larger = id.scaledTo(z);
        const shown = this._inViewTiles.getTileById(larger.key);
        if (!shown?.hasData() && !this._outOfViewCache.has(larger)) continue;
        if (!shown) this._addTile(larger);
        kept[larger.key] = larger;
        break;
      }
    }
    return kept;
  };
}

/**
 * Start keeping ahead of `map`.
 * @param {import('maplibre-gl').Map} map
 * @returns {{ expect: (camera: { center?: any, zoom?: number, offset?: number[] }) => void, stop: () => void }}
 *   `expect`: the map is about to go there by itself
 */
export function keepAhead(map) {
  let queue = [];
  let atOnce = AT_ONCE;
  let netAt = -Infinity;
  /** What is on its way → whose. */
  const loading = new Map();
  let stopped = false;
  const sparing = Boolean(globalThis.navigator?.connection?.saveData);

  const managers = () => Object.values(map.style?.tileManagers ?? {}).filter((m) => m._source?.type === 'vector' && isFamiliar(m));

  function plan(when, zoom, center, [dx, dy] = [0, 0]) {
    if (!map.style) return; // between losing the graphics context and getting it back
    atOnce = when === 'moving' ? NET_AT_ONCE : AT_ONCE;
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    const world = TILE_PX * 2 ** zoom;
    const [x, y] = mercator(center.lng, center.lat);
    const middle = [x - dx / world, y - dy / world];
    const style = { layers: Object.values(map.style._layers) };
    const plans = managers().map((manager) => {
      const [from, to] = zoomsOf(style, manager.id);
      const minZoom = Math.max(from, manager._source.minzoom, Math.floor(map.getMinZoom()));
      const tiles = tilesAhead({ width, height, zoom, center: middle, minZoom, maxZoom: Math.min(to, map.getMaxZoom()) }, when);
      // Past the source's last zoom several are the same tile. And no more than there is
      // room for: the last would push out the first, the likeliest, every time over.
      const over = (z) => Math.max(0, z - manager._source.maxzoom);
      const each = new Map(tiles.map(([z, x, y]) => [`${z}/${x >> over(z)}/${y >> over(z)}`, { manager, tile: [z, x, y] }]));
      return [...each.values()].slice(0, manager._outOfViewCache.max);
    });
    // A tile of each source in turn, so that streets do not come without their railways.
    queue = [];
    for (let i = 0; plans.some((p) => i < p.length); i++) for (const p of plans) if (i < p.length) queue.push(p[i]);
    pump();
  }

  const isCurrent = (manager) => map.style?.tileManagers?.[manager.id] === manager;

  function pump() {
    // Loads for a style that has gone, as when the graphics context is lost, may never end.
    for (const [name, manager] of loading) if (!isCurrent(manager)) loading.delete(name);
    while (!stopped && loading.size < atOnce && queue.length) start(queue.shift());
  }

  /** Load one, unless we have it. Never touches what is on the screen. */
  function start({ manager, tile: [z, x, y] }) {
    const source = manager._source;
    // MapLibre does not export these classes. Any source's will do: offline, the one for
    // further out has no tile on the screen until you are there.
    const sample = managers().map((m) => m._inViewTiles.getAllTiles()[0]).find(Boolean);
    if (!sample) return;
    const over = Math.max(0, z - source.maxzoom);
    const TileID = sample.tileID.constructor;
    const id = new TileID(z, 0, z - over, x >> over, y >> over);
    const have = () => manager._inViewTiles.getTileById(id.key) || manager._outOfViewCache.has(id);
    const name = `${manager.id} ${id.key}`;
    if (loading.has(name) || have() || (source.hasTile && !source.hasTile(id))) return;
    loading.set(name, manager);
    const tile = new sample.constructor(id, source.tileSize * id.overscaleFactor());
    source
      .loadTile(tile)
      .then(() => {
        // The map may have wanted it meanwhile, and fetched its own, or changed style.
        if (!stopped && isCurrent(manager) && tile.hasData() && !have()) manager._outOfViewCache.add(id, tile, tile.getExpiryTimeout());
        else source.unloadTile(tile);
      })
      .catch(() => source.unloadTile(tile)) // the map asks for it itself if it is ever needed
      .catch(() => {})
      .finally(() => {
        if (loading.get(name) === manager) loading.delete(name);
        pump();
      });
  }

  const attach = () => managers().forEach(standIn);
  const rest = () => {
    if (!sparing && !map.isMoving()) plan('still', map.getZoom(), map.getCenter());
  };
  // What is under way is let finish, but a map in someone's hands has better things to do.
  // Moving by itself it is off to where `expect` was told, and those are wanted.
  let ours = false;
  const setOff = (event) => {
    ours = !event?.originalEvent;
    if (!ours) queue = [];
  };
  const move = () => {
    if (sparing || (ours && queue.length) || performance.now() - netAt < NET_EVERY) return;
    netAt = performance.now();
    plan('moving', map.getZoom(), map.getCenter());
  };
  map.on('style.load', attach);
  map.on('idle', rest);
  map.on('movestart', setOff);
  map.on('move', move);

  return {
    expect({ center, zoom, offset } = {}) {
      if (!map.style || !center) return;
      const [lng, lat] = Array.isArray(center) ? center : [center.lng, center.lat];
      plan('arriving', zoom ?? map.getZoom(), { lng, lat }, offset);
    },
    stop() {
      stopped = true;
      queue = [];
      map.off('style.load', attach);
      map.off('idle', rest);
      map.off('movestart', setOff);
      map.off('move', move);
    }
  };
}
