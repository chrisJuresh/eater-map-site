// "How long does it take to get there from here?"
//
// Door to door by foot, rail and bus, to every restaurant at once, worked out on the
// device so it needs no network and tells nobody where you are. static/journeys.json
// (data-pipeline/scripts/build-journeys.mjs) holds London's rail lines and its buses.
// One search from where you stand gives the time to every station and
// bus stop; a restaurant is then the best of those near it and walking all the way.
//
// It runs in a worker (journeyWorker.js), and nothing here knows there is a page.
//
// Nothing here knows the timetable, only how often things run, so waiting is half the
// gap between them: right on average, a few minutes out on the day.
//
// The numbers in constants.js were fitted to TfL's own journey planner; see
// docs/ARCHITECTURE.md for how close it comes.

import {
  BUS_BOARD_MINUTES,
  BUS_WAIT_MAX_MINUTES,
  RAIL_BOARD_MINUTES,
  RAIL_CHANGE_MINUTES,
  RAIL_EXIT_MINUTES,
  RAIL_WAIT_MAX_MINUTES,
  ROUGH_BASE_MINUTES,
  ROUGH_FAR_BASE_MINUTES,
  ROUGH_FAR_MINUTES_PER_ROOT_KM,
  ROUGH_MINUTES_PER_KM,
  WALK_METRES_PER_MINUTE,
  WALK_ROUTE_FACTOR
} from './constants.js';
import { flatten, metresAcross, onSouthBank } from './river.js';

export const TUNING = {
  board: RAIL_BOARD_MINUTES,
  change: RAIL_CHANGE_MINUTES,
  exit: RAIL_EXIT_MINUTES,
  waitMax: RAIL_WAIT_MAX_MINUTES,
  busBoard: BUS_BOARD_MINUTES,
  busWaitMax: BUS_WAIT_MAX_MINUTES,
  walkSpeed: WALK_METRES_PER_MINUTE / WALK_ROUTE_FACTOR
};

/** What a journey is made of, as bits: neither is on foot. */
export const BUS = 1;
export const RAIL = 2;

/** How far to look for a stop, straight line metres: setting off, getting off, and
 *  changing from one to another. */
const REACH_FROM = 2500;
const REACH_TO = 1500;
const REACH_CHANGE = 400;

/** Undoes `steps` in build-journeys.mjs. */
function running(list) {
  let total = 0;
  return list.map((step) => (total += step));
}

/** Points on a grid of `size` metres, to find the few near one without trying them all. */
function gridOf(xs, ys, size) {
  const cells = new Map();
  const key = (cx, cy) => cx * 100003 + cy;
  for (let i = 0; i < xs.length; i++) {
    const at = key(Math.floor(xs[i] / size), Math.floor(ys[i] / size));
    if (!cells.has(at)) cells.set(at, []);
    cells.get(at).push(i);
  }
  return (x, y, reach, visit) => {
    const [x1, x2, y1, y2] = [x - reach, x + reach, y - reach, y + reach].map((n) => Math.floor(n / size));
    for (let cx = x1; cx <= x2; cx++) {
      for (let cy = y1; cy <= y2; cy++) {
        for (const i of cells.get(key(cx, cy)) ?? []) {
          const metres = Math.sqrt((xs[i] - x) ** 2 + (ys[i] - y) ** 2);
          if (metres <= reach) visit(i, metres);
        }
      }
    }
  };
}

/**
 * The graph ready to search. A node is a place on the street (stations first, then
 * bus stops) or, after those, a line's platforms at a station.
 */
export function buildNetwork({ stations, lines, stops = { lat: [], lon: [] }, routes = [] }) {
  const places = stations.map(([lat, lon]) => flatten({ lat, lon }));
  const lats = running(stops.lat);
  const lons = running(stops.lon);
  lats.forEach((lat, i) => places.push(flatten({ lat: lat / 1e5, lon: lons[i] / 1e5 })));
  const n = places.length;
  const xs = Float64Array.from(places, (at) => at.x);
  const ys = Float64Array.from(places, (at) => at.y);
  const near = gridOf(xs, ys, 500);
  const south = places.map(onSouthBank);
  const walk = (from, fromSouth, i, metres) => (fromSouth === south[i] ? metres : metresAcross(from, places[i]));

  // Rail: `out[platform - n]` lists the hops leaving a platform.
  const platforms = stations.map(() => []);
  const out = [];
  const stationOf = [];
  lines.forEach(({ hops }, line) => {
    const nodes = new Map();
    const nodeAt = (station) => {
      if (!nodes.has(station)) {
        nodes.set(station, n + stationOf.push(station) - 1);
        platforms[station].push(nodes.get(station));
        out.push([]);
      }
      return nodes.get(station);
    };
    for (let i = 0; i < hops.length; i += 4) {
      const from = nodeAt(hops[i]);
      out[from - n].push({ to: nodeAt(hops[i + 1]), minutes: hops[i + 2], perHour: hops[i + 3], line });
    }
  });

  // Buses: which routes call at a place, and where along them it is.
  const buses = routes.map(([name, at, minutes, runs]) => ({
    name,
    at: Int32Array.from(running(at), (stop) => stop + stations.length),
    minutes: Uint16Array.from(running(minutes)),
    runs: Uint8Array.from(runs, (digit) => parseInt(digit, 36))
  }));
  const calls = places.map(() => []);
  buses.forEach((bus, r) => bus.at.forEach((place, i) => i < bus.at.length - 1 && calls[place].push(r, i)));

  const links = places.map((from, i) => {
    const to = [];
    near(from.x, from.y, REACH_CHANGE, (j, straight) => {
      if (i === j) return;
      const metres = walk(from, south[i], j, straight);
      if (metres <= REACH_CHANGE) to.push(j, metres);
    });
    return to;
  });

  return {
    n,
    near,
    walk,
    platforms,
    out,
    stationOf,
    buses,
    calls,
    links,
    hours: lines.map((line) => line.hours),
    lineIds: lines.map((line) => line.id),
    idsOf: stations.map((station) => station.slice(2))
  };
}

/** A small binary heap of nodes by the minutes to them. */
class Queue {
  #minutes = [];
  #nodes = [];
  get size() {
    return this.#nodes.length;
  }
  push(minutes, node) {
    let i = this.#nodes.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.#minutes[parent] <= minutes) break;
      this.#minutes[i] = this.#minutes[parent];
      this.#nodes[i] = this.#nodes[parent];
      i = parent;
    }
    this.#minutes[i] = minutes;
    this.#nodes[i] = node;
  }
  /** Takes the nearest off, leaving its time in `at`. */
  pop() {
    const [minutes, nodes] = [this.#minutes, this.#nodes];
    const top = nodes[0];
    this.at = minutes[0];
    const lastMinutes = minutes.pop();
    const lastNode = nodes.pop();
    const size = nodes.length;
    if (!size) return top;
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= size) break;
      if (child + 1 < size && minutes[child + 1] < minutes[child]) child++;
      if (minutes[child] >= lastMinutes) break;
      minutes[i] = minutes[child];
      nodes[i] = nodes[child];
      i = child;
    }
    minutes[i] = lastMinutes;
    nodes[i] = lastNode;
    return top;
  }
}

/**
 * Minutes from `from` to every place, setting off at `minute` past midnight on a
 * weekday (`dayType` 0), Saturday (1) or Sunday (2), and what each journey is made of.
 *
 * Trains: the wait is paid for the rarest stretch of the ride, not the first. At a
 * branch you wait for a train that goes your way, so whatever that adds to the wait
 * already paid is added there.
 *
 * Buses: from a stop, every place a bus goes without a change. Where several routes go
 * there you take whichever comes first, so they are counted as one that runs as often
 * as all of them, unless one is so slow that you would let it pass.
 *
 * `trouble` is what `troubleOn` (service.js) makes of the lines today.
 */
export function search(network, from, { minute = 720, dayType = 0, trouble = null } = {}, t = TUNING) {
  const { n, near, walk, platforms, out, stationOf, buses, calls, links, hours } = network;
  const best = new Float64Array(n + out.length).fill(Infinity);
  const paid = new Float64Array(n + out.length);
  const made = new Uint8Array(n + out.length);
  const queue = new Queue();
  const reach = (node, minutes, of, waited = 0) => {
    if (minutes >= best[node]) return;
    best[node] = minutes;
    paid[node] = waited;
    made[node] = of;
    queue.push(minutes, node);
  };
  const hourAt = (minutes) => Math.floor(((minute + minutes) % 1440) / 60);

  // Buses reached from the stop in hand: how often, and minutes of ride times that.
  const often = new Float64Array(n);
  const riding = new Float64Array(n);
  const wait = (perHour) => Math.min(30 / perHour, t.busWaitMax);

  const start = flatten(from);
  const startSouth = onSouthBank(start);
  const set = (i, straight) => reach(i, walk(start, startSouth, i, straight) / t.walkSpeed, 0);
  near(start.x, start.y, REACH_FROM, set);

  while (queue.size) {
    const node = queue.pop();
    const minutes = queue.at;
    if (minutes > best[node]) continue;
    if (node < n) {
      const link = links[node];
      for (let i = 0; i < link.length; i += 2) reach(link[i], minutes + link[i + 1] / t.walkSpeed, made[node]);
      if (node < platforms.length) for (const platform of platforms[node]) ride(platform, minutes + t.board, made[node], 0);
      board(node, minutes);
    } else {
      const station = stationOf[node - n];
      ride(node, minutes, made[node], paid[node]);
      reach(station, minutes + t.exit, made[node]);
      // Changing inside the station, without going up to the street and back.
      for (const platform of platforms[station]) if (platform !== node) ride(platform, minutes + t.change, made[node], 0);
    }
  }
  return { minutes: best.subarray(0, n), made: made.subarray(0, n) };

  function ride(platform, minutes, of, waited) {
    const hour = hourAt(minutes);
    for (const hop of out[platform - n]) {
      let perHour = hop.perHour * hours[hop.line][dayType][hour];
      if (trouble) perHour *= trouble(hop.line, stationOf[platform - n], stationOf[hop.to - n]);
      if (perHour < 0.5) continue;
      const wait = Math.max(waited, Math.min(30 / perHour, t.waitMax));
      reach(hop.to, minutes + wait - waited + hop.minutes, of | RAIL, wait);
    }
  }

  function board(place, minutes) {
    const call = calls[place];
    const reached = [];
    for (let c = 0; c < call.length; c += 2) {
      const bus = buses[call[c]];
      const i = call[c + 1];
      // Counted by the hour each set off from the start of its route.
      const [along, times] = [bus.at, bus.minutes];
      const perHour = bus.runs[dayType * 24 + hourAt(minutes - times[i] + 1440)];
      if (!perHour) continue;
      const boarded = minutes + t.busBoard - times[i];
      for (let j = i + 1; j < along.length; j++) {
        const to = along[j];
        // Too slow even if it were waiting at the stop, so not one you would take.
        if (boarded + times[j] >= best[to]) continue;
        const rides = times[j] - times[i];
        if (!often[to]) reached.push(to);
        else if (rides >= wait(often[to]) + riding[to] / often[to]) continue;
        often[to] += perHour;
        riding[to] += perHour * rides;
      }
    }
    for (const to of reached) {
      reach(to, minutes + t.busBoard + wait(often[to]) + riding[to] / often[to], made[place] | BUS);
      often[to] = riding[to] = 0;
    }
  }
}

// Which stops are near each restaurant never changes, so it is worked out once.
const nearTo = new WeakMap(); // network -> WeakMap(place -> [stop, metres, …])

function stopsNear(network, place) {
  let known = nearTo.get(network);
  if (!known) nearTo.set(network, (known = new WeakMap()));
  let stops = known.get(place);
  if (!stops) {
    stops = [];
    const at = flatten(place);
    const south = onSouthBank(at);
    network.near(at.x, at.y, REACH_TO, (i, straight) => stops.push(i, network.walk(at, south, i, straight)));
    known.set(place, stops);
  }
  return stops;
}

/** By whatever public transport there is, going by the distance alone. */
const roughMinutes = (km) =>
  Math.min(ROUGH_BASE_MINUTES + km * ROUGH_MINUTES_PER_KM, ROUGH_FAR_BASE_MINUTES + Math.sqrt(km) * ROUGH_FAR_MINUTES_PER_ROOT_KM);

/**
 * { minutes, made } from `from` to each of `places`, in their order. Until the graph
 * has landed, and outside the part of the country it covers, a guess from the distance.
 */
export function journeysTo(network, from, places, moment, t = TUNING) {
  const found = network && search(network, from, moment, t);
  const start = flatten(from);
  const south = onSouthBank(start);
  return places.map((place) => {
    const at = flatten(place);
    const metres = Math.hypot(at.x - start.x, at.y - start.y);
    const stops = found ? stopsNear(network, place) : [];
    let minutes = Infinity;
    let made = 0;
    for (let i = 0; i < stops.length; i += 2) {
      const total = found.minutes[stops[i]] + stops[i + 1] / t.walkSpeed;
      if (total < minutes) [minutes, made] = [total, found.made[stops[i]]];
    }
    if (minutes === Infinity) [minutes, made] = [roughMinutes(metres / 1000), RAIL];
    let walk = metres;
    if (metres / t.walkSpeed < minutes && onSouthBank(at) !== south) walk = metresAcross(start, at);
    if (walk / t.walkSpeed <= minutes) [minutes, made] = [walk / t.walkSpeed, 0];
    return { minutes: Math.round(minutes), made };
  });
}
