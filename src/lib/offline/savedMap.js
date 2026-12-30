// Is the whole map on this phone? The page needs to know before it has a map, so nothing here
// may bring in the code that reads one (map/savedTiles.js).

import { androidApp } from './android.js';

/** The closest zoom that is saved. */
export const SAVED_ZOOM = 14;

/** The one with the most in it first. */
export const ARCHIVES = ['/basemap/detail.pmtiles', '/basemap/gb.pmtiles'];

/** Longest to wait to hear whether the map is saved (ms). It takes a few, and somewhat more in
 *  an Android app that is just waking up. */
const PATIENCE = 1000;

/**
 * Is the whole map on this phone, where asking for a part of it costs no connection?
 * In a browser that is the service worker's copy; the Android app has its own, and marks
 * what it answers with the SHA-256 of the file.
 */
export async function findSavedMap({ app = androidApp, caches = globalThis.caches, serviceWorker = globalThis.navigator?.serviceWorker, fetch = globalThis.fetch } = {}) {
  const has = app
    ? async (url) => /^"[0-9a-f]{64}"$/.test((await fetch(url, { headers: { range: 'bytes=0-0' } })).headers.get('etag') ?? '')
    : async (url) => Boolean(await caches.match(url, { ignoreSearch: true, ignoreVary: true }));
  if (!app && !(serviceWorker?.controller && caches)) return false; // nobody to answer from it
  const look = Promise.all(ARCHIVES.map(has)).then((found) => found.every(Boolean));
  const late = new Promise((resolve) => setTimeout(resolve, PATIENCE, false));
  return Promise.race([look, late]).catch(() => false);
}

let found = null;
/** The same, looked up once: the first tiles and the map have to agree. */
export const savedMap = () => (found ??= findSavedMap());
