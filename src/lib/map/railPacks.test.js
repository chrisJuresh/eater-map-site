import { describe, expect, it, vi } from 'vitest';
import { decodePack, encodePack, packName, railProtocol } from './railPacks.js';

const bytes = (...values) => new Uint8Array(values);
const read = (buffer) => [...new Uint8Array(buffer)];

describe('packName', () => {
  it('keeps every zoomed-out tile together, and splits the rest by area', () => {
    expect(packName(0, 0, 0)).toBe('rail-low');
    expect(packName(7, 63, 42)).toBe('rail-low');
    expect(packName(9, 255, 170)).toBe('rail-home');
    expect(packName(9, 253, 168)).toBe('rail-low');
    expect(packName(10, 511, 340)).toBe('rail-10-511-340');
    expect(packName(12, 2046, 1361)).toBe('rail-10-511-340');
    expect(packName(13, 4092, 2723)).toBe('rail-12-2046-1361');
    expect(packName(15, 16375, 10895)).toBe('rail-12-2046-1361');
  });

  it('needs few files for the rest of the country', () => {
    // Birmingham, at three zooms.
    expect(packName(10, 506, 336)).toBe('rail-8-126-84');
    expect(packName(13, 4053, 2693)).toBe('rail-8-126-84');
    expect(packName(15, 16213, 10772)).toBe('rail-8-126-84');
  });
});

describe('a pack', () => {
  const pack = encodePack(new Map([['10/1/2', bytes(1, 2, 3)], ['11/2/4', bytes(4, 5)]]));

  it('gives back each tile, and nothing for one with no rail in it', () => {
    const tile = decodePack(pack.buffer);
    expect(read(tile('10/1/2'))).toEqual([1, 2, 3]);
    expect(read(tile('11/2/4'))).toEqual([4, 5]);
    expect(read(tile('11/9/9'))).toEqual([]);
  });

  it('is fetched once for all its tiles', async () => {
    const fetchFn = vi.fn(async () => ({ ok: true, arrayBuffer: async () => pack.buffer }));
    const tile = railProtocol((name) => `/${name}.bin`, fetchFn);
    const [a, b] = await Promise.all([tile({ url: 'rail://10/1/2' }), tile({ url: 'rail://11/2/4' })]);
    expect(read(a.data)).toEqual([1, 2, 3]);
    expect(read(b.data)).toEqual([4, 5]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith('/rail-10-1-2.bin');
  });

  it('is asked for again after a failure, and not at all where there is no rail', async () => {
    const fetchFn = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ ok: true, arrayBuffer: async () => pack.buffer });
    const tile = railProtocol((name) => (name === 'rail-10-1-2' ? '/x.bin' : undefined), fetchFn);
    await expect(tile({ url: 'rail://10/1/2' })).rejects.toThrow('offline');
    expect(read((await tile({ url: 'rail://10/1/2' })).data)).toEqual([1, 2, 3]);
    expect(read((await tile({ url: 'rail://10/900/900' })).data)).toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});
