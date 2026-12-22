// The Thames, for walking: which bank a place is on, and where you can cross on foot.
// From OpenStreetMap: the river's centre line, and every walkable bridge or tunnel
// that crosses it.

import { BOX, keep } from './tfl.mjs';
import { overpass } from './rail-lines.mjs';

const area = `${BOX.south},${BOX.west - 0.05},${BOX.north},${BOX.east + 0.05}`;
const QUERY = `[out:json][timeout:120];
way["waterway"="river"]["name"="River Thames"](${area})->.river;
way(around.river:60)["highway"]["highway"!~"motorway|trunk_link|construction|proposed"]["foot"!~"no|private"]["access"!~"no|private"]["name"!~"Rotherhithe"](if: is_tag("bridge") || is_tag("tunnel"));
out geom;
.river out geom;`;

const round = (n) => Number(n.toFixed(5));

/** Drops points that sit within `slack` degrees of the line without them. */
function simplify(points, slack = 0.0002) {
  if (points.length < 3) return points;
  const [a, b] = [points[0], points.at(-1)];
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
  let [far, at] = [0, 0];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const off = Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / length;
    if (off > far) [far, at] = [off, i];
  }
  if (far < slack) return [a, b];
  return [...simplify(points.slice(0, at + 1), slack).slice(0, -1), ...simplify(points.slice(at), slack)];
}

/** Where segments a→b and c→d cross, or null. Points are [lat, lon]. */
function meet(a, b, c, d) {
  const [rx, ry, sx, sy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
  const across = rx * sy - ry * sx;
  if (!across) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / across;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / across;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [a[0] + t * rx, a[1] + t * ry] : null;
}

/** { line: [[lat, lon]] west to east, crossings: [[lat, lon]] } */
export async function readRiver() {
  const { elements } = await keep('thames', () => overpass(QUERY));
  const points = (way) => way.geometry.map((at) => [at.lat, at.lon]);
  const ways = elements.filter((one) => one.tags.waterway).map(points);
  // The main stream runs downstream way to way; side channels round islands do not join on.
  const key = (p) => p.join();
  const from = new Map();
  for (const way of ways) from.set(key(way[0]), [...(from.get(key(way[0])) ?? []), way]);
  const ends = new Set(ways.map((way) => key(way.at(-1))));
  const chains = ways
    .filter((way) => !ends.has(key(way[0])))
    .map((start) => {
      const chain = [...start];
      for (let next; (next = from.get(key(chain.at(-1)))); ) {
        const longest = next.reduce((a, b) => (b.length > a.length ? b : a));
        from.delete(key(chain.at(-1)));
        chain.push(...longest.slice(1));
      }
      return chain;
    });
  const span = (chain) => chain.at(-1)[1] - chain[0][1];
  const line = chains.reduce((a, b) => (span(b) > span(a) ? b : a));

  const crossings = [];
  for (const path of elements.filter((one) => one.tags.highway).map(points)) {
    for (let i = 1; i < path.length; i++) {
      for (let j = 1; j < line.length; j++) {
        const at = meet(path[i - 1], path[i], line[j - 1], line[j]);
        // A bridge is many ways, one a lane and one a pavement.
        if (at && !crossings.some((one) => Math.hypot(one[0] - at[0], (one[1] - at[1]) * 0.62) < 0.0007)) crossings.push(at);
      }
    }
  }
  return { line: simplify(line).map((at) => at.map(round)), crossings: crossings.map((at) => at.map(round)).sort((a, b) => a[1] - b[1]) };
}
