import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('$service-worker', () => ({
  base: '',
  build: [],
  files: ['/basemap/detail.pmtiles', '/basemap/fonts/Noto Sans/0-255.pbf'],
  prerendered: [],
  version: '1'
}));

const ORIGIN = 'https://eater.test';
const LIST = `${'a'.repeat(64)} 9 application/x-protobuf /basemap/fonts/Noto%20Sans/0-255.pbf\n${'b'.repeat(64)} 11 application/octet-stream /basemap/detail.pmtiles\n`;
const BODIES = { '/basemap/detail.pmtiles': 'the streets', '/basemap/fonts/Noto%20Sans/0-255.pbf': 'the glyph' };
const pathOf = (request) => new URL(request.url ?? request, ORIGIN).pathname;

let heard;
let said;
let stores;

/** The worker, on a browser whose network is `answer`. */
async function wake(answer) {
  vi.stubGlobal('fetch', vi.fn(async (request, options = {}) => answer(pathOf(request), options.method ?? 'GET')));
  await import('./service-worker.js');
}
const download = () => {
  const waits = [];
  heard.message({ data: { type: 'get-status' }, source: { postMessage: () => {} }, waitUntil: (job) => waits.push(job) });
  return Promise.all(waits);
};
const file = (path) => new Response(BODIES[path], { headers: { 'content-type': 'application/octet-stream' } });

beforeEach(() => {
  vi.resetModules();
  heard = {};
  said = [];
  stores = new Map();
  vi.stubGlobal('self', {
    location: new URL(`${ORIGIN}/service-worker.js`),
    clients: { matchAll: async () => [{ postMessage: (message) => said.push(message) }] },
    addEventListener: (type, listener) => (heard[type] = listener)
  });
  vi.stubGlobal('caches', {
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    open: async (name) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        put: async (request, response) => void store.set(pathOf(request), await response.text()),
        match: async (request) => (store.has(pathOf(request)) ? new Response(store.get(pathOf(request))) : undefined),
        keys: async () => [...store.keys()].map((path) => ({ url: ORIGIN + path }))
      };
    }
  });
});
afterEach(() => vi.unstubAllGlobals());

it('saves the map though nobody says how big it is', async () => {
  const never = new Promise(() => {});
  await wake((path, method) => (method === 'HEAD' || path === '/offline.txt' ? never : file(path)));
  await download();
  expect(said.at(-1).type).toBe('precache-done');
  expect(Object.fromEntries(stores.get('eater-pack-1'))).toEqual(BODIES);
});

it('counts towards the size that the build wrote down, not the one the server leaves out', async () => {
  let release;
  const listed = new Promise((resolve) => (release = resolve));
  await wake(async (path) => {
    if (path === '/offline.txt') return new Response(LIST);
    await listed;
    return file(path);
  });
  const job = download();
  await vi.waitFor(() => expect(said.at(-1)).toMatchObject({ type: 'precache-progress', loaded: 0, total: 20 }));
  release();
  await job;
  expect(said.at(-1)).toMatchObject({ type: 'precache-done', loaded: 20, total: 20 });
});

it('goes on with a slow download without one request from the page lasting 5 minutes', async () => {
  vi.useFakeTimers();
  try {
    let arrive;
    const slow = new Promise((resolve) => (arrive = resolve));
    await wake(async (path) => (await slow, file(path)));
    let held = true;
    download().then(() => (held = false));
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
    expect(held).toBe(false);
    const next = download();
    arrive();
    await next;
    expect(said.at(-1).type).toBe('precache-done');
  } finally {
    vi.useRealTimers();
  }
});

it('counts what is saved already', async () => {
  stores.set('eater-pack-1', new Map([['/basemap/fonts/Noto%20Sans/0-255.pbf', 'the glyph']]));
  const never = new Promise(() => {});
  await wake((path) => (path === '/offline.txt' ? new Response(LIST) : never));
  download();
  await vi.waitFor(() => expect(said.at(-1)).toMatchObject({ type: 'precache-progress', loaded: 9, total: 20 }));
});

it('says which build a part of the map is of, so that nobody reads half of one and half of another', async () => {
  await wake((path) => (path === '/offline.txt' ? new Response(LIST) : file(path)));
  await download();
  let answer;
  const url = `${ORIGIN}/basemap/detail.pmtiles`;
  heard.fetch({ request: { url, method: 'GET', headers: new Headers({ range: 'bytes=4-10' }) }, respondWith: (response) => (answer = response), waitUntil: () => {} });
  const response = await answer;
  expect([response.status, await response.text()]).toEqual([206, 'streets']);
  expect(response.headers.get('etag')).toBe('"1-11"');
});
