// "How long does it take to get there from here?"
//
// Door to door by foot, rail and bus, to every restaurant at once, worked out on the
// device so it needs no network and tells nobody where you are. static/journeys.json
// (data-pipeline/scripts/build-journeys.mjs) holds London's rail lines as hops: from
// one stop to the next, the minutes, and how many trains an hour. One search from
// where you stand gives the time to every station; a restaurant is then the best of
// walking, a bus, and getting out at any station near it.
//
// Buses have no graph: there are 20,000 stops, and by distance alone they come out
// about right, because nearly everywhere in London has one going roughly your way.
//
// The numbers in constants.js were fitted to TfL's own journey planner; see
// docs/ARCHITECTURE.md for how close it comes.

import {
  BUS_BASE_MINUTES,
  BUS_MINUTES_PER_KM,
  JOURNEY_ROUTE_FACTOR,
  RAIL_BOARD_MINUTES,
  RAIL_CHANGE_MINUTES,
  RAIL_EXIT_MINUTES,
  RAIL_WAIT_MAX_MINUTES,
  ROUGH_BASE_MINUTES,
  ROUGH_MINUTES_PER_KM,
  WALK_METRES_PER_MINUTE
} from './constants.js';
import { assetUrl } from './assets.js';
import { metresBetween } from './stations.js';

export const JOURNEYS_URL = assetUrl('journeys.json');

const TUNING = {
  board: RAIL_BOARD_MINUTES,
  change: RAIL_CHANGE_MINUTES,
  exit: RAIL_EXIT_MINUTES,
  waitMax: RAIL_WAIT_MAX_MINUTES,
  busBase: BUS_BASE_MINUTES,
  busPerKm: BUS_MINUTES_PER_KM,
  walkSpeed: WALK_METRES_PER_MINUTE / JOURNEY_ROUTE_FACTOR
};

/** Without any rail: on foot, or by bus once that is quicker. */
export function streetMinutes(metres, t = TUNING) {
  return Math.min(metres / t.walkSpeed, t.busBase + (metres / 1000) * t.busPerKm);
}

const flatten = ({ lat, lon }) => ({ x: lon * 111320 * Math.cos((51.5 * Math.PI) / 180), y: lat * 110574 });

/** The graph ready to search. A node is a station's street door (0…n-1) or a line's
 *  platforms at a station (n…), and `out[node]` lists the hops leaving it. */
export function buildNetwork({ stations, lines }) {
  const doors = stations.map(([lat, lon]) => ({ lat, lon }));
  const platforms = doors.map(() => []); // door -> its platform nodes
  const out = [];
  const doorOf = [];
  lines.forEach(({ hops }, line) => {
    const nodes = new Map();
    const nodeAt = (station) => {
      if (!nodes.has(station)) {
        nodes.set(station, doors.length + doorOf.push(station) - 1);
        platforms[station].push(nodes.get(station));
        out.push([]);
      }
      return nodes.get(station);
    };
    for (let i = 0; i < hops.length; i += 4) {
      const from = nodeAt(hops[i]);
      out[from - doors.length].push({ to: nodeAt(hops[i + 1]), minutes: hops[i + 2], perHour: hops[i + 3], line });
    }
  });
  // Stations close enough to change between on foot (Bank and Monument, say).
  const nearby = doors.map((a, i) =>
    doors.flatMap((b, j) => {
      const metres = i === j ? Infinity : metresBetween(a, b);
      return metres < 800 ? [{ to: j, metres }] : [];
    })
  );
  const lats = doors.map((door) => door.lat);
  const lons = doors.map((door) => door.lon);
  const box = { south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lons), east: Math.max(...lons) };
  // Metres on a flat London, for the inner loop of minutesTo.
  const flat = doors.map(flatten);
  const xs = Float64Array.from(flat, (at) => at.x);
  const ys = Float64Array.from(flat, (at) => at.y);
  return { doors, platforms, out, doorOf, nearby, box, xs, ys, hours: lines.map((line) => line.hours) };
}

/** A small binary heap of [minutes, node]. */
class Queue {
  #heap = [];
  get size() {
    return this.#heap.length;
  }
  push(item) {
    const heap = this.#heap;
    let i = heap.push(item) - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent][0] <= item[0]) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = item;
  }
  pop() {
    const heap = this.#heap;
    const top = heap[0];
    const last = heap.pop();
    if (!heap.length) return top;
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= heap.length) break;
      if (child + 1 < heap.length && heap[child + 1][0] < heap[child][0]) child++;
      if (heap[child][0] >= last[0]) break;
      heap[i] = heap[child];
      i = child;
    }
    heap[i] = last;
    return top;
  }
}

/**
 * Minutes from `from` to the street outside every station, setting off at `hour` on
 * a weekday (`dayType` 0), Saturday (1) or Sunday (2).
 *
 * Waiting is half the gap between trains. It is paid for the rarest stretch of the
 * ride, not the first: at a branch you wait for a train that goes your way, so
 * whatever that adds to the wait already paid is added there.
 */
export function stationTimes(network, from, { hour = 12, dayType = 0 } = {}, t = TUNING) {
  const { doors, platforms, out, doorOf, nearby, hours } = network;
  const n = doors.length;
  const best = new Float64Array(n + out.length).fill(Infinity);
  const paid = new Float64Array(n + out.length);
  const queue = new Queue();
  const reach = (node, minutes, waited = 0) => {
    if (minutes >= best[node]) return;
    best[node] = minutes;
    paid[node] = waited;
    queue.push([minutes, node]);
  };
  const service = hours.map((days) => days[dayType][hour]);
  doors.forEach((door, i) => reach(i, streetMinutes(metresBetween(from, door), t)));

  while (queue.size) {
    const [minutes, node] = queue.pop();
    if (minutes > best[node]) continue;
    if (node < n) {
      for (const { to, metres } of nearby[node]) reach(to, minutes + metres / t.walkSpeed);
      for (const platform of platforms[node]) ride(platform, minutes + t.board, 0);
    } else {
      ride(node, minutes, paid[node]);
      reach(doorOf[node - n], minutes + t.exit);
      // Changing inside the station, without going up to the street and back.
      for (const platform of platforms[doorOf[node - n]]) if (platform !== node) ride(platform, minutes + t.change, 0);
    }
  }
  return best.subarray(0, n);

  function ride(platform, minutes, waited) {
    for (const hop of out[platform - n]) {
      const perHour = hop.perHour * service[hop.line];
      if (perHour < 0.5) continue;
      const wait = Math.max(waited, Math.min(30 / perHour, t.waitMax));
      reach(hop.to, minutes + wait - waited + hop.minutes, wait);
    }
  }
}

/** Minutes from `from` to `to`, given `times` from stationTimes. Run for thousands of
 *  restaurants against every station, so it only does arithmetic. */
export function minutesTo({ xs, ys }, times, from, to, t = TUNING) {
  const { x, y } = flatten(to);
  const { walkSpeed, busBase } = t;
  const busPerMetre = t.busPerKm / 1000;
  let best = streetMinutes(metresBetween(from, to), t);
  for (let i = 0; i < times.length; i++) {
    const spare = best - times[i];
    if (spare <= 0) continue;
    const metres = Math.sqrt((xs[i] - x) ** 2 + (ys[i] - y) ** 2);
    const minutes = Math.min(metres / walkSpeed, busBase + metres * busPerMetre);
    if (minutes < spare) best = times[i] + minutes;
  }
  return best;
}

const inside = ({ south, north, west, east }, at) => at.lat > south && at.lat < north && at.lon > west && at.lon < east;

/** Minutes from `from` to each of `places`, in their order. Until the graph has
 *  landed, and outside the part of the country it covers, a guess from the distance. */
export function journeyMinutes(network, from, places, moment) {
  const covered = network && inside(network.box, from);
  const times = covered ? stationTimes(network, from, moment) : null;
  return places.map((place) => {
    if (covered && inside(network.box, place)) return minutesTo(network, times, from, place);
    const metres = metresBetween(from, place);
    return Math.min(metres / TUNING.walkSpeed, ROUGH_BASE_MINUTES + (metres / 1000) * ROUGH_MINUTES_PER_KM);
  });
}

/** The graph, or null if it cannot be had: journeys are then guessed from the distance. */
export async function loadNetwork(fetcher = fetch) {
  try {
    const res = await fetcher(JOURNEYS_URL);
    if (!res.ok) throw new Error(`journeys.json -> ${res.status}`);
    return buildNetwork(await res.json());
  } catch (err) {
    console.warn('Journey times unavailable:', err?.message || err);
    return null;
  }
}
