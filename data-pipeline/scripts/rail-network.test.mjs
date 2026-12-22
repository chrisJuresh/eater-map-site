import { describe, expect, it } from 'vitest';
import { gatherLines, stationsAlong, stopsOf } from './rail-network.mjs';

const at = (lon, lat) => ({ lon, lat });
const route = (name, members, operator = 'Southern') => ({ tags: { name, operator, route: 'train' }, members });
const way = (ref, ...geometry) => ({ type: 'way', ref, role: '', geometry });

describe('gatherLines', () => {
  it('takes each track once, however many routes use it, and no platforms', () => {
    const track = way(1, at(-0.1, 51.4), at(-0.1, 51.5));
    const platform = { ...way(2, at(-0.1, 51.4), at(-0.1, 51.41)), role: 'platform' };
    const lines = gatherLines([route('A → B', [track, platform]), route('B → A', [track])]);
    expect(lines.map((line) => [line.name, line.tracks.length])).toEqual([['Southern', 1]]);
  });

  it('stops at the Channel', () => {
    const [line] = gatherLines([route('Eurostar: London → Paris', [way(1, at(1.1, 51.1), at(1.15, 51.09), at(1.3, 51.05), at(1.8, 50.9))], 'Eurostar')]);
    expect(line.tracks[0]).toHaveLength(2);
  });
});

describe('stationsAlong', () => {
  const network = [
    { properties: { line: 'Southern', lod: 3 }, geometry: { coordinates: [[[-0.1, 51.5], [-0.1, 51.3]]] } },
    { properties: { line: 'Southern', lod: 3 }, geometry: { coordinates: [[[-0.1, 50.9], [-0.1, 50.8]]] } }
  ];
  const names = (nodes, stops = []) => stationsAlong(network, nodes, stops).map((f) => f.properties.name);
  const node = (name, lon, lat) => ({ lon, lat, tags: { name } });

  it('marks what is on a line, and not what is elsewhere', () => {
    expect(names([node('On it', -0.1, 51.4), node('Miniature railway', -0.2, 51.4)])).toEqual(['On it']);
  });

  it('beyond London, marks only where the trains stop', () => {
    const called = { type: 'node', role: 'stop', ...at(-0.1, 50.85) };
    expect(names([node('Halt', -0.1, 50.88), node('Town', -0.1, 50.85)], stopsOf([route('A → B', [called])]))).toEqual(['Town']);
  });

  it('marks a tram stop once for its two platforms', () => {
    expect(names([node('Arena', -0.1, 51.4), node('Arena', -0.1003, 51.4003), node('Arena', -0.1, 51.35)])).toEqual(['Arena', 'Arena']);
  });
});
