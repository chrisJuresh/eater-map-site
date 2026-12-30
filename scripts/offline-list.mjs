// What the map needs offline, as a list for the Android app (android/README.md), which
// downloads it with the app closed. Nobody writes that list: the service worker just built is
// run here on the site just built, and what it saves for a browser is what the list has. So
// the two cannot come to differ, and a worker that could not install fails the build. Run
// from svelte.config.js after each build.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import vm from 'node:vm';
import { isOurAssetCache, parseCacheName } from '../src/lib/offline/cache-policy.js';

export const LIST = 'offline.txt';

// The app answers the page with these, so a kind of file that is new to the site needs no
// new app. No spaces: they part the fields.
const TYPES = {
  '.html': 'text/html;charset=utf-8',
  '.js': 'text/javascript;charset=utf-8',
  '.css': 'text/css;charset=utf-8',
  '.json': 'application/json;charset=utf-8',
  '.geojson': 'application/geo+json;charset=utf-8',
  '.webmanifest': 'application/manifest+json;charset=utf-8',
  '.txt': 'text/plain;charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.pbf': 'application/x-protobuf',
  '.bin': 'application/octet-stream',
  '.pmtiles': 'application/octet-stream'
};

const ORIGIN = 'https://site.test';

/** The file that a path of the site is served from. */
const fileOf = (site, path) => join(site, path.endsWith('/') ? `${path}index.html` : path);

/** The paths a worker saves, by having it install and download on a pretend browser. */
export async function savedByWorker(code, exists) {
  const stores = new Map();
  const heard = {};
  const said = [];
  const keyOf = (request) => new URL(request.url ?? request, ORIGIN).pathname;
  const open = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      put: async (request, response) => void store.set(keyOf(request), await response.clone().text()),
      match: async (request) => (store.has(keyOf(request)) ? new Response(store.get(keyOf(request))) : undefined),
      keys: async () => [...store.keys()].map((path) => ({ url: ORIGIN + path }))
    };
  };
  const location = new URL(`${ORIGIN}/service-worker.js`);
  const client = { postMessage: (message) => said.push(message) };
  const self = {
    location,
    registration: {},
    navigator: { onLine: true },
    clients: { matchAll: async () => [client], claim: async () => {} },
    skipWaiting: async () => {},
    addEventListener: (type, listener) => (heard[type] = listener)
  };
  const globals = {
    self,
    location,
    caches: { open: async (name) => open(name), keys: async () => [...stores.keys()], delete: async (name) => stores.delete(name) },
    fetch: async (request) => {
      const path = decodeURIComponent(keyOf(request));
      if (!exists(path)) return new Response('', { status: 404 });
      return new Response('.', { headers: { 'content-type': path.endsWith('/') ? 'text/html' : 'application/octet-stream' } });
    },
    ...{ Response, URL, Blob, console, setTimeout, clearTimeout }
  };
  vm.runInNewContext(code, globals, { filename: 'service-worker.js' });

  const tell = async (type, event = {}) => {
    const waits = [];
    heard[type]({ ...event, waitUntil: (promise) => waits.push(promise) });
    await Promise.all(waits);
  };
  await tell('install');
  await tell('message', { data: { type: 'get-status' }, source: client });
  const missing = said.find(({ type }) => type === 'precache-error')?.missing;
  if (missing) throw new Error(`[offline-list] the worker could not save ${missing.join(', ')}`);
  // One that is neither of the two would be kept in a browser and not in the app.
  const other = [...stores.keys()].find((name) => !isOurAssetCache(name) && parseCacheName(name)?.family !== 'meta');
  if (other) throw new Error(`[offline-list] the worker saves to ${other}, which is not on the list`);
  return [...new Set([...stores].filter(([name]) => isOurAssetCache(name)).flatMap(([, store]) => [...store.keys()]))];
}

/** A line for each file: its SHA-256, bytes, type and path. The smallest first, so that a
 *  download cut short leaves as much as it can. An app that is older reads these four and no
 *  further, so anything more goes after them. */
export function listOf(site, paths) {
  return paths
    .map((path) => {
      const file = fileOf(site, decodeURIComponent(path));
      const type = TYPES[extname(file)];
      if (!type) throw new Error(`[offline-list] say in TYPES what ${path} is`);
      return { path, type, bytes: statSync(file).size, sum: createHash('sha256').update(readFileSync(file)).digest('hex') };
    })
    .sort((a, b) => a.bytes - b.bytes || (a.path < b.path ? -1 : 1))
    .map(({ sum, bytes, type, path }) => `${sum} ${bytes} ${type} ${path}\n`)
    .join('');
}

export async function writeOfflineList(site = 'build') {
  const worker = readFileSync(join(site, 'service-worker.js'), 'utf8');
  const paths = await savedByWorker(worker, (path) => existsSync(fileOf(site, path)));
  writeFileSync(join(site, LIST), listOf(site, paths));
  console.log(`[offline-list] ${paths.length} files in ${site}/${LIST}`);
}
