#!/usr/bin/env node
// Builds static/journeys.json: London's rail network as a graph of travel times,
// which src/lib/journey.js searches on the device to say how long it takes to get
// to every restaurant at once, offline.
//
// From TfL's open API (free, no key), which has two ways in:
//   * Tube, DLR and trams publish whole timetables, read from each place trains start.
//   * The Overground, Elizabeth line and National Rail publish only their routes, so
//     the journey planner is asked for the next few trains between each pair of
//     neighbouring stops, once per pair: the trains back take as long.
// What is kept is not the timetable but what it amounts to, so it ages slowly:
//   * hops   from one stop to the next on a line: minutes, and trains an hour
//   * hours  how busy each line is through a weekday, Saturday and Sunday, against
//            its weekday middle of the day; 0 is not running
//
// Takes about fifteen minutes the first time: TfL asks anonymous callers to keep under
// 50 requests a minute. Answers are kept in data-pipeline/.cache/tfl, so a second run
// is instant; delete that folder to refresh. Worth doing about once a year.
// Usage: node data-pipeline/scripts/build-journeys.mjs

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CACHE = join(ROOT, 'data-pipeline', '.cache', 'tfl');
const OUT = join(ROOT, 'static', 'journeys.json');

const TIMETABLED = [
  'bakerloo', 'central', 'circle', 'district', 'hammersmith-city', 'jubilee', 'metropolitan', 'northern',
  'piccadilly', 'victoria', 'waterloo-city', 'dlr', 'tram'
];
const PLANNED = [
  'elizabeth', 'liberty', 'lioness', 'mildmay', 'suffragette', 'weaver', 'windrush',
  'c2c', 'chiltern-railways', 'greater-anglia', 'great-northern', 'great-western-railway', 'southeastern',
  'southern', 'south-western-railway', 'thameslink', 'west-midlands-trains'
];
/** Greater London and a little over: the same box stations.json covers. */
const BOX = { south: 51.25, north: 51.72, west: -0.56, east: 0.31 };
const REQUEST_GAP_MS = 1300; // 46 a minute
/** The middle of a weekday, which `hours` is measured against. */
const MIDDAY = [10, 11, 12, 13, 14, 15];
/** An ordinary Tuesday to ask the planner about; it knows a few weeks ahead. */
const PLANNER_DATE = process.env.PLANNER_DATE ?? '20270112';
/** No timetable, no hours: a typical day on these lines, which wind down before
 *  midnight and start late on a Sunday. */
const PLANNED_HOURS = [
  [0.3, 0, 0, 0, 0, 0.4, 0.9, ...Array(15).fill(1), 0.9, 0.7],
  [0.3, 0, 0, 0, 0, 0.4, 0.8, ...Array(15).fill(1), 0.9, 0.7],
  [0.3, 0, 0, 0, 0, 0, 0.1, 0.4, ...Array(14).fill(0.8), 0.7, 0.5]
];
const DAYS = [/monday|tuesday|weekday/i, /saturday/i, /sunday/i];

// ---- Fetching ----------------------------------------------------------------

let nextAt = 0;
async function get(path, pick = (body) => body) {
  const file = join(CACHE, `${path.replace(/[^\w-]+/g, '_')}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  for (let attempt = 1; ; attempt++) {
    nextAt = Math.max(Date.now(), nextAt + REQUEST_GAP_MS);
    await new Promise((done) => setTimeout(done, nextAt - Date.now()));
    try {
      const res = await fetch(`https://api.tfl.gov.uk/${path}`, { signal: AbortSignal.timeout(60000) });
      // 404 is an answer: nothing starts there, or no way between the two. So is 300:
      // the planner does not know a stop by that id.
      if (!res.ok && res.status !== 404 && res.status !== 300) throw new Error(`HTTP ${res.status}`);
      const body = res.ok ? pick(await res.json()) : null;
      writeFileSync(file, JSON.stringify(body));
      return body;
    } catch (err) {
      if (attempt === 4) throw new Error(`${path}: ${err.message}`);
    }
  }
}

const readRoutes = async (line) =>
  (await Promise.all(['outbound', 'inbound'].map((way) => get(`Line/${line}/Route/Sequence/${way}`))))
    .map((sequence, i) => ({ way: ['outbound', 'inbound'][i], sequence }))
    .filter((one) => one.sequence);

const stopsOf = (routes) => routes.flatMap(({ sequence }) => sequence.stopPointSequences.flatMap((one) => one.stopPoint));

async function readTimetables(line) {
  const routes = await readRoutes(line);
  const answers = await Promise.all(
    routes.flatMap(({ way, sequence }) =>
      [...new Set(sequence.orderedLineRoutes.map((route) => route.naptanIds[0]))].map((id) =>
        get(`Line/${line}/Timetable/${id}?direction=${way}`)
      )
    )
  );
  return { line, stops: stopsOf(routes), timetables: answers.filter((one) => one?.timetable?.routes?.length) };
}

/** The next trains from one stop to its neighbour, without a stop between:
 *  { line, leaves, minutes }. */
const directTrains = ({ journeys = [] }) =>
  journeys
    .filter(({ legs }) => legs.length === 1 && legs[0].mode.id !== 'walking' && legs[0].path.stopPoints.length === 1)
    .map(({ legs: [leg] }) => ({
      line: leg.routeOptions[0].name,
      leaves: Date.parse(leg.departureTime) / 60000,
      minutes: leg.duration
    }));

// ---- Timetables → hops -------------------------------------------------------

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

/** Every departure on a line, once each: a train is in the timetable of the place it
 *  starts and again in that of any later place another train starts. */
function departures({ timetables }, stationOf) {
  const hops = new Map(); // "from>to" -> { minutes: [], days: [Set, Set, Set] }
  for (const { timetable } of timetables) {
    for (const route of timetable.routes) {
      const trips = new Map(
        route.stationIntervals.map(({ id, intervals }) => {
          const calls = [{ stopId: timetable.departureStopId, timeToArrival: 0 }, ...intervals]
            .map((call) => ({ station: stationOf(call.stopId), at: call.timeToArrival }))
            .filter((call) => call.station !== undefined);
          return [String(id), calls];
        })
      );
      DAYS.forEach((pattern, day) => {
        const schedule = route.schedules.find((one) => pattern.test(one.name));
        for (const { hour, minute, intervalId } of schedule?.knownJourneys ?? []) {
          const calls = trips.get(String(intervalId)) ?? [];
          for (let i = 1; i < calls.length; i++) {
            const [from, to] = [calls[i - 1], calls[i]];
            if (from.station === to.station || to.at < from.at) continue;
            const key = `${from.station}>${to.station}`;
            if (!hops.has(key)) hops.set(key, { minutes: [], days: DAYS.map(() => new Set()) });
            const hop = hops.get(key);
            hop.minutes.push(to.at - from.at);
            hop.days[day].add((Number(hour) * 60 + Number(minute) + from.at) % 1440);
          }
        }
      });
    }
  }
  return hops;
}

const inHour = (times, hour) => [...times].filter((t) => Math.floor(t / 60) === hour).length;

// ---- Put together ------------------------------------------------------------

mkdirSync(CACHE, { recursive: true });
const [timetabled, planned] = await Promise.all([
  Promise.all(TIMETABLED.map(readTimetables)),
  Promise.all(PLANNED.map(readRoutes))
]);

const stations = []; // [lat, lon] by index
const indexByHub = new Map();
const indexByStop = new Map();
const otherId = new Map();
for (const stop of [...timetabled.flatMap((one) => one.stops), ...planned.flatMap(stopsOf)]) {
  const id = stop.stationId ?? stop.id;
  if (indexByStop.has(id) || stop.lat < BOX.south || stop.lat > BOX.north || stop.lon < BOX.west || stop.lon > BOX.east) continue;
  // An interchange is one place under several ids, tied together by its hub.
  const hub = stop.topMostParentId ?? id;
  if (!indexByHub.has(hub)) indexByHub.set(hub, stations.push([]) - 1);
  stations[indexByHub.get(hub)].push([stop.lat, stop.lon]);
  indexByStop.set(id, indexByHub.get(hub));
  otherId.set(id, stop.icsId);
}
const mean = (list) => Number((list.reduce((sum, n) => sum + n, 0) / list.length).toFixed(5));

const lines = [];
for (const one of timetabled) {
  const hops = departures(one, (id) => indexByStop.get(id));
  if (!hops.size) continue;
  const all = [...hops.values()];
  const total = (day, hour) => all.reduce((sum, hop) => sum + inHour(hop.days[day], hour), 0);
  const usual = MIDDAY.reduce((sum, hour) => sum + total(0, hour), 0) / MIDDAY.length;
  if (!usual) continue;
  lines.push({
    name: one.line,
    hours: DAYS.map((_, day) => Array.from({ length: 24 }, (_, hour) => Number((total(day, hour) / usual).toFixed(2)))),
    // [from, to, minutes, trains an hour], flattened
    hops: [...hops]
      .map(([key, hop]) => {
        const perHour = MIDDAY.reduce((sum, hour) => sum + inHour(hop.days[0], hour), 0) / MIDDAY.length;
        return [...key.split('>').map(Number), Math.max(1, median(hop.minutes)), Number(perHour.toFixed(1))];
      })
      .filter((hop) => hop[3] >= 0.5)
      .flat()
  });
}

// Neighbours on any route, once each.
const pairs = new Map();
for (const { sequence } of planned.flat()) {
  for (const { naptanIds } of sequence.orderedLineRoutes) {
    const calls = naptanIds.filter((id) => indexByStop.has(id));
    for (let i = 1; i < calls.length; i++) {
      const pair = [calls[i - 1], calls[i]].sort();
      if (indexByStop.get(pair[0]) !== indexByStop.get(pair[1])) pairs.set(pair.join('>'), pair);
    }
  }
}
console.log(`asking the planner about ${pairs.size} pairs of stops`);
const byLine = new Map();
await Promise.all(
  [...pairs.values()].map(async ([from, to]) => {
    const query = `date=${PLANNER_DATE}&time=1230&mode=overground,national-rail,elizabeth-line`;
    const ask = (a, b) => get(`Journey/JourneyResults/${a}/to/${b}?${query}`, directTrains);
    const trains = (await ask(from, to)) ?? (await ask(otherId.get(from), otherId.get(to))) ?? [];
    if (!trains.length) return;
    const leaves = [...new Set(trains.map((train) => train.leaves))].sort((a, b) => a - b);
    // Only one before the planner turned to other ways of going: one an hour.
    const perHour = leaves.length > 1 ? (60 * (leaves.length - 1)) / (leaves.at(-1) - leaves[0]) : 1;
    for (const line of new Set(trains.map((train) => train.line))) {
      const own = trains.filter((train) => train.line === line);
      const hop = [Math.max(1, median(own.map((train) => train.minutes))), Number(((perHour * own.length) / trains.length).toFixed(1))];
      if (!byLine.has(line)) byLine.set(line, []);
      const [a, b] = [indexByStop.get(from), indexByStop.get(to)];
      byLine.get(line).push([a, b, ...hop], [b, a, ...hop]);
    }
  })
);
for (const [name, hops] of byLine) lines.push({ name, hours: PLANNED_HOURS, hops: hops.flat() });

writeFileSync(
  OUT,
  JSON.stringify({ stations: stations.map((at) => [mean(at.map((p) => p[0])), mean(at.map((p) => p[1]))]), lines })
);
for (const { name, hops, hours } of lines) console.log(name.padEnd(24), String(hops.length / 4).padStart(4), 'hops', 'busiest', Math.max(...hops.filter((_, i) => i % 4 === 3)), 'Sun 13h', hours[2][13], '23h', hours[0][23]);
console.log(`${stations.length} stations, ${lines.length} lines -> ${OUT}`);
