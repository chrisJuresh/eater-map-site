// Street tiles from the copy of the map on this phone, with or without a connection. Nearly
// everyone who opens the app has all of it downloaded, and it is the same map the tile
// server has, down to zoom 14: over a weak signal that is the difference between a map at
// once and none for half a minute. Only what is not in it comes from the server: closer up,
// where every building is drawn, and anywhere we have no restaurants.

import { zxyToTileId } from 'pmtiles';
import { ONLINE_TILE_URL } from '../constants.js';
import { SAVED_ZOOM } from '../offline/savedMap.js';

/**
 * Which tiles are saved: for the country only the zooms furthest out, and closer in London and
 * wherever there are restaurants. Says none until the archives' own lists have been read.
 * @param {import('pmtiles').PMTiles[]} archives
 * @returns {(z: number, x: number, y: number) => boolean}
 */
export function coverage(archives) {
  const held = new Set();
  const read = async ({ source, cache }) => {
    const header = await cache.getHeader(source);
    const list = async (offset, length) => {
      for (const entry of await cache.getDirectory(source, offset, length, header)) {
        // One of no length is a list of its own, and one tile can be there for a run of them.
        if (!entry.runLength) await list(header.leafDirectoryOffset + entry.offset, entry.length);
        for (let i = 0; i < entry.runLength; i++) held.add(entry.tileId + i);
      }
    };
    await list(header.rootDirectoryOffset, header.rootDirectoryLength);
  };
  for (const archive of archives) read(archive).catch(() => {});
  return (z, x, y) => held.has(zxyToTileId(z, x, y));
}

/**
 * The handler for `streets://z/x/y`.
 * @param {{ getZxy: (z: number, x: number, y: number, signal?: AbortSignal) => Promise<{ data: ArrayBuffer } | undefined> }[]} archives
 *   the saved map, as in `ARCHIVES`
 */
export function streetProtocol(archives, { online = ONLINE_TILE_URL, fetch = globalThis.fetch } = {}) {
  return async ({ url }, { signal } = {}) => {
    const [z, x, y] = url.replace('streets://', '').split('/').map(Number);
    for (const archive of z <= SAVED_ZOOM ? archives : []) {
      // One that cannot be read, say because the browser has cleared it, is no reason to draw nothing.
      const tile = await archive.getZxy(z, x, y, signal).catch(() => null);
      signal?.throwIfAborted();
      if (tile) return { data: tile.data };
    }
    const response = await fetch(online.replace('{z}', z).replace('{x}', x).replace('{y}', y), { signal });
    if (!response.ok) throw Object.assign(new Error(`Street tile ${z}/${x}/${y}: ${response.status}`), { status: response.status });
    return {
      data: await response.arrayBuffer(),
      cacheControl: response.headers.get('cache-control'),
      expires: response.headers.get('expires')
    };
  };
}
