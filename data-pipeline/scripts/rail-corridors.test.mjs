import { describe, expect, it } from 'vitest';
import { alignChains, corridors, joinPaths, orderLines, pathLength, relax, simplify, toChains, toStrokes } from './rail-corridors.mjs';

// All in metres. A straight run along y = `y`, bending is not what is being tested.
const along = (y, from = 0, to = 3000) => [[from, y], [to, y]];
const total = (chains, line) => chains.filter((c) => c.lines.includes(line)).reduce((sum, c) => sum + pathLength(c.path), 0);
const draw = (items, reach, options) => {
  const chains = toChains(corridors(items, reach, options));
  return toStrokes(alignChains(orderLines(chains)));
};

describe('corridors', () => {
  it('draws the two tracks of a line as one stroke, midway', () => {
    const chains = toChains(corridors([along(0), along(20).reverse()].map((path) => ({ line: 0, path })), 60));
    expect(chains).toHaveLength(1);
    expect(total(chains, 0)).toBeGreaterThan(2900);
    expect(total(chains, 0)).toBeLessThan(3100);
    for (const [, y] of chains[0].path) expect(Math.abs(y - 10)).toBeLessThan(11);
  });

  it('draws the many tracks into a terminal as one stroke', () => {
    const fan = [-60, -40, -20, 0, 20, 40, 60].map((y) => [[0, 0], [2500, 0], [2700, y], [3000, y]]);
    const chains = toChains(corridors(fan.map((path) => ({ line: 0, path })), 60, { stub: 500 }));
    expect(total(chains, 0)).toBeLessThan(3200);
  });

  it('keeps a branch', () => {
    const branch = [[1500, 0], [1800, 300], [1800, 3000]];
    const chains = toChains(corridors([along(0), branch].map((path) => ({ line: 0, path })), 60, { stub: 500 }));
    expect(total(chains, 0)).toBeGreaterThan(5700);
  });

  it('puts lines on neighbouring tracks side by side', () => {
    const { strokes, casings } = draw([{ line: 0, path: along(0) }, { line: 1, path: along(20) }], 28);
    expect(strokes.map((s) => s.n)).toEqual([2, 2]);
    expect(strokes.map((s) => Math.abs(s.oi))).toEqual([0.5, 0.5]);
    expect(casings).toHaveLength(1);
    // Opposite sides, whichever way round each is stored.
    const side = ({ oi, path }) => oi * Math.sign(path[path.length - 1][0] - path[0][0]);
    expect(side(strokes[0])).toBe(-side(strokes[1]));
  });

  it('leaves apart lines that only cross, however slanting', () => {
    const slant = [[0, -600], [3000, 600]];
    const { strokes } = draw([{ line: 0, path: along(0) }, { line: 1, path: slant }], 28, { least: 196 });
    expect(strokes.map((s) => s.n)).toEqual([1, 1]);
    for (const { line, path } of strokes) if (line === 0) for (const [, y] of path) expect(Math.abs(y)).toBeLessThan(1);
  });

  it('keeps a line straight where another joins it', () => {
    const joins = [[1000, -1000], [1400, -100], [1600, 0], [3000, 0]];
    const { strokes } = draw([{ line: 0, path: along(0) }, { line: 1, path: joins }], 28);
    const own = strokes.filter((s) => s.line === 0);
    // Alone and shared, the line sits the same number of bands from the track.
    const right = ({ oi, path }) => oi * Math.sign(path[path.length - 1][0] - path[0][0]);
    expect(new Set(own.map(right)).size).toBe(1);
  });
});

describe('meeting again', () => {
  it('leaves no gap where one path of a line ends on another', () => {
    // A branch off at right angles, and a neighbour whose track pulls the main line over.
    const items = [
      { line: 0, path: along(0) },
      { line: 1, path: along(18) },
      { line: 0, path: [[1500, 0], [1500, 200], [1500, 1200]] }
    ];
    items[0].path = [...items[0].path, [1500, 0]].sort((a, b) => a[0] - b[0]);
    const own = toChains(corridors(items, 28)).filter((chain) => chain.lines.includes(0));
    const ends = new Map();
    for (const { from, to } of own) for (const end of [from, to]) ends.set(end, (ends.get(end) ?? 0) + 1);
    // Three loose ends: both of the main line's and the far one of the branch.
    expect([...ends.values()].filter((count) => count === 1)).toHaveLength(3);
  });
});

describe('lane changes', () => {
  it('ease a line from one band to another instead of stepping', () => {
    // 0 runs with 1, then with 2 and 3 on the other side of it: its band has to move.
    const items = [
      { line: 0, path: along(0) },
      { line: 1, path: along(10, 0, 1500) },
      { line: 2, path: along(-10, 1500, 3000) },
      { line: 3, path: along(-20, 1500, 3000) }
    ];
    const chains = alignChains(orderLines(toChains(corridors(items, 28))));
    // Where the middle of the stroke is drawn, at the zoom a band is 12 m.
    const drawn = (band) => {
      const points = toStrokes(chains, { band }).strokes
        .filter((s) => s.line === 0)
        .flatMap(({ oi, path }) => path.map(([x, y]) => [x, y - oi * 12 * Math.sign(path[path.length - 1][0] - path[0][0])]))
        .sort((a, b) => a[0] - b[0]);
      return Math.max(...points.slice(1).map((p, i) => (p[0] - points[i][0] < 1 ? Math.abs(p[1] - points[i][1]) : 0)));
    };
    expect(drawn(12)).toBeLessThan(3);
    expect(drawn(12)).toBeLessThanOrEqual(drawn(0));
  });
});

describe('orderLines', () => {
  it('puts a line on the side it leaves by', () => {
    const items = [
      { line: 0, path: [[0, 0], [1500, 0], [1800, -300], [1800, -2000]] },
      { line: 1, path: along(0) },
      { line: 2, path: [[0, 0], [1500, 0], [1800, 300], [1800, 2000]] }
    ];
    for (const rename of [[0, 1, 2], [2, 0, 1], [1, 2, 0]]) {
      const { strokes } = draw(items.map(({ line, path }) => ({ line: rename[line], path })), 28);
      const height = (line) => {
        const { oi, path } = strokes.find((s) => s.line === rename[line] && s.n === 3);
        return -oi * Math.sign(path[path.length - 1][0] - path[0][0]); // right of an eastward line is south
      };
      expect(height(0)).toBeLessThan(height(1));
      expect(height(1)).toBeLessThan(height(2));
    }
  });
});

describe('paths', () => {
  it('joins ways end to end, whichever way each was drawn', () => {
    const joined = joinPaths([along(0, 0, 100), along(0, 100, 200).reverse(), along(0, 200, 300)]);
    expect(joined).toHaveLength(1);
    expect(pathLength(joined[0])).toBeCloseTo(300);
  });

  it('does not join on round a sharp corner', () => {
    expect(joinPaths([along(0, 0, 100), [[100, 0], [20, 30]]])).toHaveLength(2);
  });

  it('simplifies more where it is told it may', () => {
    const wiggle = Array.from({ length: 41 }, (_, i) => [i * 10, i % 2 ? 2 : 0]);
    const out = simplify(wiggle, ([x]) => (x < 200 ? 1 : 5));
    expect(out.filter(([x]) => x < 200).length).toBeGreaterThan(15);
    expect(out.filter(([x]) => x > 210).length).toBeLessThan(5);
  });

  it('eases out a jog without moving anything far', () => {
    const jog = [[0, 0], [1000, 0], [1010, 25], [1200, 25], [1210, 0], [2200, 0]];
    const graph = corridors([{ line: 0, path: jog }], 28);
    const before = graph.nodes.map((node) => node.p);
    relax(graph, 10, 50);
    graph.nodes.forEach((node, i) => expect(Math.hypot(node.p[0] - before[i][0], node.p[1] - before[i][1])).toBeLessThan(10.01));
  });
});
