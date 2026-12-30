/// <reference lib="webworker" />
// Offline service worker. Two cache generations, two tiers:
//
//   eater-shell-<version>  the app shell — HTML, `_app` assets, icons, manifest.
//                          Installed synchronously and verified; install fails if
//                          any of it fails, so a broken build never replaces a
//                          working one.
//   eater-pack-<version>   the offline map — restaurant data, rail geometry, and
//                          the basemap (PMTiles + fonts + sprites), ~108 MB.
//                          Downloaded in the background once a client asks.
//
// Splitting them is what lets a new deploy win: `install` no longer waits on ~85
// MB, so an update activates in seconds instead of never finishing on a slow
// connection. Navigations are network-first for the same reason — a cache-first
// shell serves stale HTML that re-registers this worker on every load, and no
// amount of reloading escapes it.
//
// PMTiles are read via HTTP Range requests, which the Cache API does not satisfy
// on its own, so we slice them out of the cached copy here.

import { base, build, files, prerendered, version } from '$service-worker';
import {
  META_CACHE,
  META_KEY,
  SHELL_KEY,
  TILE_CACHE,
  TILE_CACHE_MAX,
  TILE_FRESH_MS,
  appPath,
  cacheNames,
  cachesToDelete,
  dataName,
  ignoresSearch,
  isAllowedRuntimeCache,
  isCacheableResponse,
  isImmutableAsset,
  isUnchanged,
  keepVersions,
  navigationPlan,
  orderCachesForLookup,
  partitionPrecache,
  rememberVersion,
  strategyFor
} from '$lib/offline/cache-policy.js';

const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));

const { shell: SHELL_CACHE, pack: PACK_CACHE } = cacheNames(version);
const { shell: SHELL_URLS, pack: PACK_URLS } = partitionPrecache({ build, files, prerendered }, { base });

// The canonical key every navigation response is stored under.
const SHELL_URL = `${base}${SHELL_KEY}`;

// Policy rules are written against app-relative paths.
const pathOf = (url) => appPath(new URL(url, sw.location.origin).pathname, base);

async function broadcast(message) {
  const clients = await sw.clients.matchAll({ includeUncontrolled: true, type: 'window' });
  for (const client of clients) client.postMessage(message);
}

// ---- version bookkeeping -------------------------------------------------------
// Recorded in a cache rather than derived from cache names: `kit.version.name` is
// a build timestamp by default but may be any string, so it is not orderable.

async function readVersions() {
  try {
    const cache = await caches.open(META_CACHE);
    const response = await cache.match(META_KEY);
    if (!response) return [];
    const data = await response.json();
    return Array.isArray(data?.versions) ? data.versions : [];
  } catch {
    return [];
  }
}

async function writeVersions(versions) {
  const cache = await caches.open(META_CACHE);
  await cache.put(
    META_KEY,
    new Response(JSON.stringify({ versions }), { headers: { 'content-type': 'application/json' } })
  );
}

// ---- lookup across generations --------------------------------------------------

// This version's own caches, opened once: nothing deletes them while it runs.
const opened = new Map();
function ownCache(name) {
  if (!opened.has(name)) opened.set(name, caches.open(name));
  return opened.get(name);
}

// Consult this version's caches first, then the retained previous generation. An
// old tab claimed by a new worker still resolves its hashed chunks this way; the
// server no longer has them.
async function matchAcross(request, { path } = {}) {
  const target = path || pathOf(typeof request === 'string' ? request : request.url);
  // Our files are the same whoever asks. A server that says `Vary: Origin` would otherwise
  // hide them: the page's requests for code and fonts carry an Origin, ours did not.
  const options = { ignoreSearch: ignoresSearch(target), ignoreVary: true };

  // Nearly always here. The full search below costs a phone a few ms for every file.
  const own = (await (await ownCache(SHELL_CACHE)).match(request, options)) || (await (await ownCache(PACK_CACHE)).match(request, options));
  if (own) return own;

  for (const key of orderCachesForLookup(await caches.keys(), version)) {
    const cache = await caches.open(key);
    const hit = await cache.match(request, options);
    if (hit) return hit;
  }
  return undefined;
}

// Offline with this build's data not saved yet: an earlier build's will do.
async function earlierData(path) {
  const wanted = dataName(path);
  if (!wanted) return undefined;
  for (const key of orderCachesForLookup(await caches.keys(), version)) {
    const cache = await caches.open(key);
    const request = (await cache.keys()).find((held) => dataName(pathOf(held.url)) === wanted);
    if (request) return cache.match(request);
  }
  return undefined;
}

async function cachedShell() {
  return (
    (await matchAcross(SHELL_URL, { path: SHELL_KEY })) ||
    (await matchAcross(`${base}/index.html`, { path: '/index.html' }))
  );
}

// ---- install: the shell, verified ----------------------------------------------

// `cache: 'reload'` keeps the HTTP cache out of the precache: without it we can
// persist bytes that were already stale before this worker existed. Not where the name
// says what is in it: the page has just downloaded those.
async function fetchForCache(url) {
  const response = await fetch(url, { cache: isImmutableAsset(pathOf(url)) ? 'default' : 'reload' });
  if (!isCacheableResponse(response, { pathname: pathOf(url) })) {
    throw new Error(`Refusing to cache ${url} (status ${response.status}, type ${response.headers.get('content-type')})`);
  }
  return response;
}

// The pack is ~108 MB, nearly all of it a map that most builds do not touch: carry
// over what the last generation already has, so new opening hours cost a phone a few
// MB and not the whole map again.
async function carriedOver(url) {
  try {
    for (const key of orderCachesForLookup(await caches.keys(), version)) {
      if (key === PACK_CACHE || !key.startsWith('eater-pack-')) continue;
      const held = await (await caches.open(key)).match(url, { ignoreSearch: true, ignoreVary: true });
      if (held && isUnchanged(held, await fetch(url, { method: 'HEAD', cache: 'no-store' }))) return held;
    }
  } catch {
    // Fall through to downloading it.
  }
  return null;
}

async function installShell() {
  const cache = await caches.open(SHELL_CACHE);
  const urls = [...new Set(SHELL_URLS)];

  // The shell is small; fetch it concurrently. Any failure rejects, which fails
  // install and leaves the previous worker in charge — a half-installed build must
  // never take over. One retry, because a single flaky asset failing the install
  // would otherwise keep a client on the old build until its next navigation.
  try {
    await Promise.all(
      urls.map(async (url) => {
        let response;
        try {
          response = await fetchForCache(url);
        } catch {
          response = await fetchForCache(url);
        }
        await cache.put(url, response);
      })
    );
  } catch (error) {
    // Don't leave a partial generation occupying quota; the next attempt starts clean.
    opened.delete(SHELL_CACHE);
    await caches.delete(SHELL_CACHE);
    throw error;
  }
}

// ---- background pack ------------------------------------------------------------

let packJob = null;

// Chrome stops the whole worker once one event has taken 5 minutes, and the biggest file of
// the pack, which would then start over, takes longer than that on a slow line. So each time
// the page asks (`ASK_AGAIN_MS`, in $lib/offline/client.js) holds the worker for less.
const HOLD_MS = 4 * 60_000;

// Compared through `URL` on both sides: the basemap font directories contain
// spaces, so a cached request's pathname is percent-encoded while the manifest
// entry is not. A raw string compare would report every font permanently missing.
async function packState() {
  const cache = await caches.open(PACK_CACHE);
  const present = new Set((await cache.keys()).map((request) => new URL(request.url).pathname));
  const missing = PACK_URLS.filter((url) => !present.has(new URL(url, sw.location.origin).pathname));
  return { ready: missing.length === 0, missing };
}

/**
 * What each file weighs, by path: from the list that the build makes for the Android app
 * (scripts/offline-list.mjs). The server cannot be asked, as Vercel says no size for a file
 * it compresses, and that is nearly all of them.
 */
async function listedSizes() {
  const response = await fetch(`${base}/offline.txt`, { cache: 'no-store' });
  const lines = response.ok ? (await response.text()).matchAll(/^[0-9a-f]{64} (\d+) \S+ (\S+)/gm) : [];
  return new Map([...lines].map(([, bytes, path]) => [path, Number(bytes)]));
}

async function countBody(body, onBytes) {
  if (!body) return;
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onBytes(value.length);
  }
}

/**
 * Download the offline pack for this version, resuming from whatever is already
 * cached. Only promotes (drops the previous generation) once every required entry
 * verifies, so an interrupted or partly failed download leaves the last
 * known-good pack in place and never reports `ready`.
 */
async function ensurePack() {
  if (packJob) return packJob;

  packJob = (async () => {
    const cache = await caches.open(PACK_CACHE);
    const { ready, missing } = await packState();
    if (ready) {
      await promotePack();
      await broadcast({ type: 'precache-done', version });
      return true;
    }

    let total = 0; // not known yet
    let loaded = 0;
    let lastReport = 0;
    const report = async (done = false) => {
      if (done || loaded - lastReport >= 512 * 1024) {
        lastReport = loaded;
        await broadcast({ type: 'precache-progress', loaded, total, version });
      }
    };
    await report(true);

    // Only the progress bar needs the sizes, so the download does not wait for them. What is
    // saved already counts too, or a download taken up again would seem to start over.
    listedSizes()
      .then((sizes) => {
        const sum = (urls) => urls.reduce((bytes, url) => bytes + (sizes.get(new URL(url, sw.location.origin).pathname) ?? 0), 0);
        loaded += sum(PACK_URLS.filter((url) => !missing.includes(url)));
        total = sum(PACK_URLS);
        return report(true);
      })
      .catch(() => {});

    const failed = [];
    for (const url of missing) {
      try {
        const response = (await carriedOver(url)) ?? (await fetchForCache(url));
        // Stream a clone to Cache Storage while counting the other branch, so we
        // never hold a whole 77 MB archive as one Blob just to report progress.
        const counted = response.clone();
        const stored = cache.put(url, response);
        await countBody(counted.body, (bytes) => {
          loaded += bytes;
          void report();
        });
        await stored;
      } catch (error) {
        failed.push({ url, message: error instanceof Error ? error.message : String(error) });
      }
    }

    const after = await packState();
    if (!after.ready) {
      // Honest failure: the previous pack (if any) is still the offline map.
      await broadcast({ type: 'precache-error', loaded, total, missing: after.missing, failed, version });
      return false;
    }

    await promotePack();
    await broadcast({ type: 'precache-done', loaded, total, version });
    return true;
  })().finally(() => {
    packJob = null;
  });

  return packJob;
}

// Once this version's pack is complete, the previous generation is no longer
// needed as a fallback.
async function promotePack() {
  await writeVersions([version]);
  for (const key of cachesToDelete(await caches.keys(), { keep: [version] })) {
    await caches.delete(key);
  }
}

// ---- lifecycle ------------------------------------------------------------------

sw.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      await installShell();
      await writeVersions(rememberVersion(await readVersions(), version));
      // Deliberate: paired with the client's one-shot reload on controllerchange
      // (src/lib/offline/client.js), this is what makes a new deploy take effect
      // without waiting for every tab to close.
      await sw.skipWaiting();
    })()
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = keepVersions(await readVersions(), version);
      // Scoped to this app's prefix — never other applications sharing the origin.
      for (const key of cachesToDelete(await caches.keys(), { keep })) {
        await caches.delete(key);
      }
      // The browser asks for the page while this worker is still waking up.
      await sw.registration.navigationPreload?.enable();
      await sw.clients.claim();
      await broadcast({ type: 'sw-activated', version });
      // The pack is deliberately not awaited here: activation must not block on a
      // ~90 MB download. Clients kick it off with `get-status`.
    })()
  );
});

sw.addEventListener('message', (event) => {
  const data = event.data || {};
  const reply = async (message) => {
    const target = event.source || (await sw.clients.matchAll({ includeUncontrolled: true, type: 'window' }))[0];
    target?.postMessage(message);
  };

  if (data.type === 'skip-waiting') {
    event.waitUntil(sw.skipWaiting());
    return;
  }

  if (data.type === 'get-version') {
    event.waitUntil(reply({ type: 'version', version }));
    return;
  }

  if (data.type === 'get-status') {
    event.waitUntil(
      (async () => {
        const { ready } = await packState();
        await reply({ type: ready ? 'precache-done' : 'precache-idle', version });
        // Keeping the worker alive for the download is tied to a live client.
        if (data.download === false) return;
        let timer; // cleared, or it keeps the build waiting, which runs this too (scripts/offline-list.mjs)
        const held = new Promise((resolve) => (timer = setTimeout(resolve, HOLD_MS)));
        await Promise.race([ensurePack(), held]).finally(() => clearTimeout(timer));
      })()
    );
  }
});

// ---- PMTiles Range serving ------------------------------------------------------

// Keep large PMTiles bodies as in-memory Blobs so each Range request slices
// cheaply instead of re-reading the whole file from Cache Storage every time.
// Single-flighted: concurrent first requests would otherwise each pull the full
// archive. (Bounded random-access storage is review action A18.)
const blobCache = new Map();

function getArchiveBlob(url) {
  if (blobCache.has(url)) return blobCache.get(url);

  const job = (async () => {
    const response = await matchAcross(url, { path: pathOf(url) });
    if (!response) blobCache.delete(url); // it may be here next time
    if (!response) return null;
    const blob = await response.blob();
    // By this the map sees that a file it has read a part of is now another one, and starts
    // over with it. One marked as weak it would not go by.
    return { blob, etag: response.headers.get('etag')?.replace(/^W\//, '') || `"${version}-${blob.size}"` };
  })().catch((error) => {
    blobCache.delete(url);
    throw error;
  });

  blobCache.set(url, job);
  return job;
}

async function handleRange(request) {
  const rangeHeader = request.headers.get('range');
  if (!rangeHeader) {
    return (await matchAcross(request)) || fetch(request);
  }

  const held = await getArchiveBlob(request.url);
  // Not saved yet: a few KB from the server now, not 60 MB first. The pack saves it.
  if (!held) return fetch(request);
  const { blob, etag } = held;
  const size = blob.size;
  const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
  let start = match && match[1] ? parseInt(match[1], 10) : 0;
  let end = match && match[2] ? parseInt(match[2], 10) : size - 1;
  if (Number.isNaN(start)) start = 0;
  if (Number.isNaN(end) || end >= size) end = size - 1;

  const body = blob.slice(start, end + 1);
  return new Response(body, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      ETag: etag
    }
  });
}

// ---- fetch strategies -----------------------------------------------------------

function storeShell(event, response, path) {
  if (!isCacheableResponse(response, { pathname: path, navigation: true })) return;
  const copy = response.clone();
  // Stored under the shell root so `?r=<id>` deep links cannot each pin a copy.
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.put(SHELL_URL, copy)));
}

/**
 * Network-first with a bounded wait, used for navigations and any other HTML.
 * The network answer always wins when it arrives in time, so a reload reaches the
 * new deploy immediately — before the worker update has even finished.
 */
async function networkFirst(event) {
  const { request } = event;
  const path = pathOf(request.url);
  const online = sw.navigator?.onLine !== false;
  // Asked for before looking for the fallback, so that looking costs nothing.
  const answer = (async () => (await event.preloadResponse?.catch(() => null)) || fetch(request))();
  answer.catch(() => {});
  const fallback = await cachedShell();
  const plan = navigationPlan({ online, hasCachedShell: Boolean(fallback) });

  if (plan.mode === 'cache-only') return fallback;

  const network = answer.then((response) => {
    storeShell(event, response, path);
    return response;
  });

  if (plan.mode === 'network-only') return network.catch(() => Response.error());

  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), plan.timeoutMs);
  });

  try {
    const winner = await Promise.race([network.catch(() => null), timeout]);
    if (winner) return winner;
    // Serve the cached shell now, but let the network settle so the next load is
    // fresh. This tab is one reload behind, not permanently pinned.
    event.waitUntil(network.catch(() => {}));
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

async function cacheFirst(event) {
  const { request } = event;
  const path = pathOf(request.url);

  const cached = await matchAcross(request, { path });
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (isAllowedRuntimeCache(path) && isCacheableResponse(response, { pathname: path })) {
      const copy = response.clone();
      // Awaited via the event so a terminated worker cannot abandon the write.
      event.waitUntil(caches.open(PACK_CACHE).then((cache) => cache.put(request, copy)));
    }
    return response;
  } catch (error) {
    if (request.mode === 'navigate') return (await cachedShell()) || Response.error();
    const earlier = await earlierData(path);
    if (earlier) return earlier;
    throw error;
  }
}

// ---- online street tiles ----------------------------------------------------------

const SAVED_AT = 'x-saved-at';
const tileRequests = new Map(); // the page asks early (hooks.client.js), then the map does
let tilesSaved = 0;

async function fetchTile(event, key) {
  const response = await fetch(event.request);
  if (response.status !== 200) return { status: response.status, body: null, headers: {} };
  const body = await response.arrayBuffer();
  const headers = { 'content-type': response.headers.get('content-type') || 'application/x-protobuf' };
  const save = async () => {
    const cache = await ownCache(TILE_CACHE);
    await cache.put(key, new Response(body, { headers: { ...headers, [SAVED_AT]: String(Date.now()) } }));
    if (tilesSaved++ % 50) return;
    const held = await cache.keys(); // oldest first
    for (const old of held.slice(0, Math.max(0, held.length - TILE_CACHE_MAX))) await cache.delete(old);
  };
  event.waitUntil(save().catch(() => {})); // no room is no reason to draw nothing
  return { status: 200, body, headers };
}

/** The copy we have at once, and a newer one for next time if it is getting old. */
async function savedTile(event) {
  const url = new URL(event.request.url);
  const key = url.origin + url.pathname; // without the API key
  const fromNetwork = async () => {
    if (!tileRequests.has(key)) tileRequests.set(key, fetchTile(event, key).finally(() => tileRequests.delete(key)));
    const { status, body, headers } = await tileRequests.get(key);
    return new Response(body, { status, headers });
  };
  const held = await (await ownCache(TILE_CACHE)).match(key).catch(() => null);
  if (!held) return fromNetwork();
  if (Date.now() - Number(held.headers.get(SAVED_AT)) > TILE_FRESH_MS) event.waitUntil(fromNetwork().catch(() => {}));
  return held;
}

sw.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === sw.location.origin;
  const strategy = strategyFor({
    pathname: sameOrigin ? appPath(url.pathname, base) : url.pathname,
    mode: request.mode,
    destination: request.destination,
    sameOrigin,
    host: url.host
  });

  // Anything else cross-origin (Google, Citymapper, place lookups) passes straight through.
  if (strategy === 'passthrough') return;
  if (strategy === 'tile') {
    event.respondWith(savedTile(event));
    return;
  }
  if (strategy === 'range') {
    event.respondWith(handleRange(request));
    return;
  }
  if (strategy === 'network-first') {
    event.respondWith(networkFirst(event));
    return;
  }
  event.respondWith(cacheFirst(event));
});
