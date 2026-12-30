import { openSync, readSync } from 'node:fs';
import { PMTiles } from 'pmtiles';
import { describe, expect, it, vi } from 'vitest';
import { ARCHIVES } from '../offline/savedMap.js';
import { coverage, streetProtocol } from './savedTiles.js';

it('knows which tiles the real map has', async () => {
  const archives = ARCHIVES.map((path) => {
    const file = openSync(`static${path}`);
    const getBytes = async (offset, length) => {
      const bytes = new Uint8Array(length);
      return { data: bytes.buffer.slice(0, readSync(file, bytes, 0, length, offset)) };
    };
    return new PMTiles({ getKey: () => path, getBytes });
  });
  const covers = coverage(archives);
  const at = (z, lon, lat) => {
    const y = 0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI);
    return [z, Math.floor(((lon + 180) / 360) * 2 ** z), Math.floor(y * 2 ** z)];
  };
  await vi.waitFor(() => expect(covers(...at(9, -1.8, 51.8)) && covers(...at(14, -0.13, 51.513))).toBe(true)); // Cotswolds, Soho
  for (const [z, ...where] of [[14, -0.13, 51.513], [13, 0.32, 51.48], [9, -1.8, 51.8], [12, -1.8, 51.8], [15, -0.13, 51.513], [8, 2.35, 48.86]]) {
    const tile = at(z, ...where);
    const held = (await Promise.all(archives.map((archive) => archive.getZxy(...tile)))).some(Boolean);
    expect(covers(...tile), tile.join('/')).toBe(held);
  }
  expect(covers(...at(12, -1.8, 51.8))).toBe(false);
  expect(covers(...at(15, -0.13, 51.513))).toBe(false);
});

describe('a street tile', () => {
  const online = 'https://tiles.test/{z}/{x}/{y}';
  const bytes = (n) => new Uint8Array([n]).buffer;
  const archive = (held) => ({ getZxy: vi.fn(async (z, x, y) => (held[`${z}/${x}/${y}`] ? { data: held[`${z}/${x}/${y}`] } : undefined)) });
  const setup = (...archives) => {
    const fetch = vi.fn(async () => new Response(bytes(9), { headers: { 'cache-control': 'max-age=60' } }));
    const load = streetProtocol(archives, { online, fetch });
    return { fetch, load: (tile, abort) => load({ url: `streets://${tile}` }, abort) };
  };

  it('comes from the phone wherever it is there, asking nobody', async () => {
    const { load, fetch } = setup(archive({ '14/1/2': bytes(1) }), archive({ '9/1/2': bytes(2) }));
    expect((await load('14/1/2')).data).toEqual(bytes(1));
    expect((await load('9/1/2')).data).toEqual(bytes(2));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('comes from the server closer in, where that has more, and where the phone has none', async () => {
    const saved = archive({ '14/1/2': bytes(1) });
    const { load, fetch } = setup(saved);
    expect((await load('15/2/4')).cacheControl).toBe('max-age=60');
    expect(saved.getZxy).not.toHaveBeenCalled();
    await load('14/5/5');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://tiles.test/15/2/4', 'https://tiles.test/14/5/5']);
  });

  it('comes from the server if the saved map cannot be read', async () => {
    const { load, fetch } = setup({ getZxy: async () => { throw new Error('cleared'); } });
    expect((await load('10/1/2')).data).toEqual(bytes(9));
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('is given up once the map no longer wants it, and says what went wrong otherwise', async () => {
    const { load, fetch } = setup(archive({}));
    await expect(load('10/1/2', { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValue(new Response('', { status: 404 }));
    await expect(load('10/1/2')).rejects.toMatchObject({ status: 404 }); // MapLibre takes that for an empty tile
  });
});
