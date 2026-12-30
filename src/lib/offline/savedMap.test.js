import { describe, expect, it } from 'vitest';
import { ARCHIVES, findSavedMap } from './savedMap.js';

describe('whether the map is on this phone', () => {
  const holding = (...paths) => ({ match: async (url) => (paths.includes(url) ? {} : undefined) });
  const serviceWorker = { controller: {} };

  it('is a matter of both files, and of a worker to answer from them', async () => {
    expect(await findSavedMap({ app: null, caches: holding(...ARCHIVES), serviceWorker })).toBe(true);
    expect(await findSavedMap({ app: null, caches: holding(ARCHIVES[0]), serviceWorker })).toBe(false);
    expect(await findSavedMap({ app: null, caches: holding(...ARCHIVES), serviceWorker: { controller: null } })).toBe(false);
    expect(await findSavedMap({ app: null, caches: undefined, serviceWorker: undefined })).toBe(false);
  });

  it('is told from what the Android app answers with', async () => {
    const saying = (etag) => async () => ({ headers: new Headers(etag ? { etag } : {}) });
    const app = {};
    expect(await findSavedMap({ app, fetch: saying(`"${'0a'.repeat(32)}"`) })).toBe(true);
    expect(await findSavedMap({ app, fetch: saying(`"${'0a'.repeat(16)}"`) })).toBe(false); // the site itself
    expect(await findSavedMap({ app, fetch: saying(null) })).toBe(false);
    expect(await findSavedMap({ app, fetch: async () => { throw new Error('no line'); } })).toBe(false);
  });

  it('does not hold the map up', async () => {
    expect(await findSavedMap({ app: {}, fetch: () => new Promise(() => {}) })).toBe(false);
  });
});
