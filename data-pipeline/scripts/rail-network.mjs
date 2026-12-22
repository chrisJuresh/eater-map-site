// From OpenStreetMap's routes to what the map draws: every line once, lines that run
// together side by side, at three levels of detail. The geometry is rail-corridors.mjs.
//
// The levels exist because lines are drawn in screen pixels and corridors are measured
// in metres. Two railways 100 m apart are one stroke wide of each other from far out and
// a street apart from close up, so what counts as "together" depends on the zoom.

import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { alignChains, corridors, joinPaths, orderLines, resample, simplify, toChains, toStrokes } from './rail-corridors.mjs';
import { resolveLine } from './rail-lines.mjs';

/**
 * `track`: metres within which a line's own tracks are one line. `beside`: metres within
 * which two lines share a corridor. `band`: how wide a line is there. `simplify`: how far a drawn line may stray from it.
 * scripts/site-data.mjs picks the level by zoom (levelAt); a pixel is 95 m at z9, 24 m at z11, 6 m
 * at z13 and 1.5 m at z15.
 */
export const LEVELS = [
  { track: 260, beside: 240, band: 85, simplify: 45 },
  { track: 110, beside: 80, band: 36, simplify: 9 },
  { track: 60, beside: 28, band: 12, simplify: 3 },
  { track: 60, beside: 12, band: 3.5, simplify: 1.5 }
];
/** The furthest a corridor is moved to smooth it. More cuts the corner off a tight hook, such
 *  as the DLR's at Gallions Reach. */
const GIVE = 80;
/** Shorter than this and off the end of a line that carries on, it is a platform. */
const PLATFORM = 500;

// Flat metres, true at London's latitude and near enough over the rest of the country.
const KX = 111320 * Math.cos((51.5 * Math.PI) / 180);
const KY = 110574;
export const toMetres = ([lon, lat]) => [lon * KX, lat * KY];
// Greater London. Outside it lines are drawn four times more loosely, to save the bytes.
const [WEST, SOUTH] = toMetres([-0.6, 51.2]);
const [EAST, NORTH] = toMetres([0.35, 51.75]);
const inLondon = ([x, y]) => x > WEST && x < EAST && y > SOUTH && y < NORTH;
const round = (n) => Math.round(n * 1e5) / 1e5;
const toDegrees = ([x, y]) => [round(x / KX), round(y / KY)];

// Eurostar goes on to Paris. The map does not: stop where the tunnel leaves the coast.
const abroad = (p) => p.lon > 1.8 || (p.lon > 1.17 && p.lat < 51.075);

/** Each line's tracks, every track once: [{ name, color, tfl, tracks }]. */
export function gatherLines(relations) {
  const lines = new Map();
  for (const relation of relations) {
    const line = resolveLine(relation.tags ?? {}, relation.tags?.route);
    if (!line) continue;
    if (!lines.has(line.name)) lines.set(line.name, { ...line, ways: new Map() });
    const { ways } = lines.get(line.name);
    for (const member of relation.members ?? []) {
      if (member.type !== 'way' || !member.geometry || /platform/.test(member.role) || ways.has(member.ref)) continue;
      const runs = [[]];
      for (const p of member.geometry) {
        if (p && !abroad(p)) runs[runs.length - 1].push(toMetres([p.lon, p.lat]));
        else if (runs[runs.length - 1].length) runs.push([]);
      }
      ways.set(member.ref, runs.filter((run) => run.length > 1));
    }
  }
  return [...lines.values()].map(({ ways, ...line }) => ({ ...line, tracks: [...ways.values()].flat() })).filter((line) => line.tracks.length);
}

/** One line's tracks as single strokes, at each level, finest first so that each starts
 *  from the one before. Slow, so it runs a line to a thread. */
export function mergeTracks(tracks) {
  let paths = joinPaths(tracks);
  const levels = [];
  for (let level = LEVELS.length - 1; level >= 0; level--) {
    if (LEVELS[level].track !== LEVELS[level + 1]?.track) {
      const { track } = LEVELS[level];
      const graph = corridors(paths.map((path) => ({ line: 0, path })), track, { stub: Math.max(PLATFORM, 2.5 * track) });
      paths = joinPaths(toChains(graph).map((chain) => chain.path));
    }
    levels[level] = paths;
  }
  return levels;
}

function strokesAt(lines, level) {
  const { beside, band, simplify: tolerance } = LEVELS[level];
  // `apart` is tighter than for one line's own tracks: another line's corridor a few
  // streets over is not this line's (the Central line at Bank, seen from far out).
  const chains = toChains(corridors(lines.flatMap(({ merged }, line) => merged[level].map((path) => ({ line, path }))), beside, { least: 7 * beside, apart: 1.2, give: Math.min(beside, GIVE) }));
  // TfL's together, then by name: the same order wherever nothing else decides it.
  const rank = lines.map((line, i) => [i, `${line.tfl ? 0 : 1}${line.name}`]).sort((a, b) => (a[1] < b[1] ? -1 : 1));
  const place = new Map(rank.map(([line], i) => [line, i]));
  const look = 3 * beside;
  alignChains(orderLines(chains, { look, rank: (line) => place.get(line) }), { look });
  const { strokes, casings } = toStrokes(chains, { band, look });
  const slack = (p) => (inLondon(p) ? tolerance : 4 * tolerance);
  const shape = (pieces) => ({ type: 'MultiLineString', coordinates: pieces.map((path) => simplify(path, slack).map(toDegrees)) });
  const group = (items, properties) => {
    const groups = new Map();
    for (const item of items) {
      const made = { ...properties(item), lod: level };
      if (item.n > 1) made.n = item.n;
      if (item.oi) made.oi = item.oi;
      const key = JSON.stringify(made);
      if (!groups.has(key)) groups.set(key, { made, pieces: [] });
      groups.get(key).pieces.push(item.path);
    }
    return [...groups.values()].map(({ made, pieces }) => ({ type: 'Feature', properties: made, geometry: shape(pieces) }));
  };
  // A corridor with any TfL line in it is drawn over the ones with none, whole.
  const over = (set) => (set.some((line) => lines[line].tfl) ? { over: true } : {});
  return {
    casings: group(casings, ({ lines: set }) => ({ casing: true, ...over(set) })),
    strokes: group(strokes, ({ line, lines: set }) => ({ line: lines[line].name, color: lines[line].color, tfl: lines[line].tfl, ...over(set) }))
  };
}

const spread = (jobs, run) => {
  const queue = [...jobs.entries()];
  const results = [];
  const hands = Math.min(jobs.length, Math.max(1, availableParallelism() - 4), 10);
  const hand = async () => {
    while (queue.length) {
      const [i, job] = queue.shift();
      results[i] = await run(job);
    }
  };
  return Promise.all(Array.from({ length: hands }, hand)).then(() => results);
};
const inThread = (job) =>
  new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { railJob: job } });
    worker.once('message', resolve).once('error', reject);
  });

/** Features for every line, in draw order. */
export async function buildNetwork(lines) {
  const order = [...lines].sort((a, b) => b.tracks.length - a.tracks.length);
  const merged = await spread(order, (line) => inThread({ tracks: line.tracks }));
  const ready = order.map((line, i) => ({ ...line, merged: merged[i] })).sort((a, b) => (a.name < b.name ? -1 : 1));
  const plain = ready.map(({ tracks, ...line }) => line);
  const drawn = await Promise.all(LEVELS.map((_, level) => inThread({ level, lines: plain })));
  return drawn.flatMap(({ casings, strokes }) => [...casings, ...strokes]);
}

/** Where the lines' trains stop, in metres. */
export function stopsOf(relations) {
  return relations
    .filter((relation) => resolveLine(relation.tags ?? {}, relation.tags?.route))
    .flatMap((relation) => relation.members ?? [])
    .filter((member) => member.type === 'node' && /^stop/.test(member.role) && Number.isFinite(member.lat))
    .map((member) => toMetres([member.lon, member.lat]));
}

/** Stations, as features, that one of the lines passes: heritage and miniature railways
 *  have theirs in the same data. Beyond London a line passes many that only local trains
 *  serve, so there one of `stops` has to be near too. `nodes` are OpenStreetMap's. */
export function stationsAlong(network, nodes, stops, reach = 250) {
  const near = new Set();
  const called = new Set();
  const cell = ([x, y]) => [Math.floor(x / reach), Math.floor(y / reach)];
  for (const { properties, geometry } of network) {
    if (!properties.line || properties.lod !== LEVELS.length - 1) continue;
    for (const path of geometry.coordinates) {
      for (const p of resample(path.map(toMetres), reach / 2)) {
        const [cx, cy] = cell(p);
        for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) near.add(`${x},${y}`);
      }
    }
  }
  for (const p of stops) {
    const [cx, cy] = cell(p);
    for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) called.add(`${x},${y}`);
  }
  // A tram stop is a point for each platform: one mark will do.
  const places = new Map();
  for (const { lon, lat, tags } of nodes) {
    const p = toMetres([lon, lat]);
    const at = cell(p).join();
    if (!tags?.name || !near.has(at) || (!inLondon(p) && !called.has(at))) continue;
    if (!places.has(tags.name)) places.set(tags.name, []);
    const same = places.get(tags.name).find((stop) => Math.hypot(stop[0][0] - p[0], stop[0][1] - p[1]) < 120);
    if (same) same.push(p);
    else places.get(tags.name).push([p]);
  }
  const middle = (points) => [0, 1].map((axis) => points.reduce((sum, p) => sum + p[axis], 0) / points.length);
  return [...places].flatMap(([name, all]) =>
    all.map((points) => ({ type: 'Feature', properties: { station: true, name }, geometry: { type: 'Point', coordinates: toDegrees(middle(points)) } }))
  );
}

if (!isMainThread && workerData?.railJob) {
  const { tracks, level, lines } = workerData.railJob;
  parentPort.postMessage(tracks ? mergeTracks(tracks) : strokesAt(lines, level));
}
