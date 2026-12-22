#!/usr/bin/env node
// Builds static/journeys.json: London's public transport as a graph of travel times,
// which src/lib/journey.js searches on the device to say how long it takes to get
// to every restaurant at once, offline.
//
// From TfL's open API (free, no key), and the Thames from OpenStreetMap:
//   * Tube, DLR and trams publish whole timetables, read from each place trains start.
//   * The Overground, Elizabeth line and National Rail publish only their routes, so
//     the journey planner is asked for the next few trains between each pair of
//     neighbouring stops, once per pair: the trains back take as long. One pair a line
//     is asked again through the evening and the weekend.
//   * Buses (journeys-bus.mjs) publish whole timetables.
// The Thames goes to src/lib/thames.json, for anything to do with walking.
// What is kept is not the timetable but what it amounts to, so it ages slowly:
//   * hops   from one stop to the next on a rail line: minutes, and trains an hour
//   * hours  how busy each line is through a weekday, Saturday and Sunday, against
//            its weekday middle of the day; 0 is not running
//   * routes every bus: its stops, the minutes to each, and buses an hour
//
// Takes about fifty minutes the first time (see tfl.mjs), and nothing after that.
// Worth doing about once a year. PLANNER_DATE has to be an ordinary Tuesday, with an
// ordinary weekend after it, no more than a few weeks ahead; engineering works that weekend are allowed for.
// Usage: PLANNER_DATE=20270112 node data-pipeline/scripts/build-journeys.mjs

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBuses } from './journeys-bus.mjs';
import { readRiver } from './journeys-river.mjs';
import { DAYS, get, hasTrains, ROOT } from './tfl.mjs';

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
/** Neighbours that TfL's routes leave out though trains run between them: Upminster to
 *  Barking, without which c2c's main line has no way into London. */
const UNLISTED = [['910GBARKING', '910GUPMNSTR']];
/** The middle of a weekday, which `hours` is measured against. */
const MIDDAY = [10, 11, 12, 13, 14, 15];
const PLANNER_DATE = process.env.PLANNER_DATE ?? '20270112';
/** When to ask how often a planned line runs, by kind of day. In between is drawn as a
 *  straight line, and none run from 1 to 4. */
const PLANNED_HOURS = [
  [0, 5, 7, 12, 20, 23],
  [0, 5, 8, 13, 20, 23],
  [0, 6, 9, 13, 20, 23]
];

// ---- Fetching ----------------------------------------------------------------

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

// ---- Planned lines -----------------------------------------------------------

/** The date of the weekday, Saturday or Sunday to ask about, as the planner wants it. */
function plannerDate(day) {
  const date = new Date(`${PLANNER_DATE.slice(0, 4)}-${PLANNER_DATE.slice(4, 6)}-${PLANNER_DATE.slice(6)}T12:00Z`);
  date.setUTCDate(date.getUTCDate() + [0, 4, 5][day]);
  return date.toISOString().slice(0, 10).replaceAll('-', '');
}

async function trainsBetween([from, to], day = 0, time = '1230') {
  const query = `date=${plannerDate(day)}&time=${time}&mode=overground,national-rail,elizabeth-line`;
  const ask = (a, b) => get(`Journey/JourneyResults/${a}/to/${b}?${query}`, directTrains);
  return (await ask(from, to)) ?? (await ask(otherId.get(from), otherId.get(to))) ?? [];
}

/** Trains an hour, from when the next few leave. `asked` is the minute it was asked for:
 *  if none leaves within the hour, none are running. */
function frequency(trains, asked = null) {
  const leaves = [...new Set(trains.map((train) => train.leaves))].sort((a, b) => a - b);
  if (!leaves.length || (asked !== null && leaves[0] - asked > 60)) return 0;
  // Only one before the planner turned to other ways of going: one an hour.
  return leaves.length > 1 ? (60 * (leaves.length - 1)) / (leaves.at(-1) - leaves[0]) : 1;
}

/** Trains an hour at each of PLANNED_HOURS against `midday`, from a pair of stops that a
 *  line has to itself: so whatever name the planner gives a train there, it is one. */
const sampleHours = (pair, midday) =>
  Promise.all(
    PLANNED_HOURS.map((sampled, day) =>
      Promise.all(
        sampled.map(async (hour) => {
          const time = `${String(hour).padStart(2, '0')}10`;
          const date = plannerDate(day);
          const asked = Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T${time.slice(0, 2)}:${time.slice(2)}`) / 60000;
          return Math.min(1.5, frequency(await trainsBetween(pair, day, time), asked) / midday);
        })
      )
    )
  );

/** Less than this of its usual trains at an hour when every line runs is engineering
 *  works on the day asked about. They are not every week's: the app hears of them live. */
const DISRUPTED = 0.25;
const alwaysRuns = (hour) => hour >= 7;

/** All 24 hours of each kind of day, from the samples of one line. `typical` is the same
 *  for the lines as a whole, for a line with no samples of its own, or disrupted ones. */
const everyHour = (samples, typical) =>
  PLANNED_HOURS.map((sampled, day) => {
    const known = sampled.map((hour, i) => {
      const value = samples?.[day][i];
      return [hour, value === undefined || (alwaysRuns(hour) && value < DISRUPTED) ? typical[day][i] : value];
    });
    return Array.from({ length: 24 }, (_, hour) => {
      const exact = known.find(([at]) => at === hour);
      if (exact) return Number(exact[1].toFixed(2));
      const after = known.findIndex(([at]) => at > hour);
      const [[h1, v1], [h2, v2]] = [known[after - 1], known[after]];
      // Between midnight and the first of the morning there are none.
      return h1 === 0 ? 0 : Number((v1 + ((v2 - v1) * (hour - h1)) / (h2 - h1)).toFixed(2));
    });
  });

// ---- Put together ------------------------------------------------------------

const [timetabled, planned] = await Promise.all([
  Promise.all(TIMETABLED.map(readTimetables)),
  Promise.all(PLANNED.map(readRoutes))
]);

const stations = []; // [[lat, lon]] of every stop there, by index
const indexByHub = new Map();
const indexByStop = new Map();
const otherId = new Map(); // stop -> the planner's own code for it
const idsAt = []; // station -> its stops
for (const stop of [...timetabled.flatMap((one) => one.stops), ...planned.flatMap(stopsOf)]) {
  const id = stop.stationId ?? stop.id;
  if (indexByStop.has(id) || !hasTrains(stop)) continue;
  // An interchange is one place under several ids, tied together by its hub.
  const hub = stop.topMostParentId ?? id;
  if (!indexByHub.has(hub)) indexByHub.set(hub, stations.push([]) - 1);
  stations[indexByHub.get(hub)].push([stop.lat, stop.lon]);
  indexByStop.set(id, indexByHub.get(hub));
  (idsAt[indexByHub.get(hub)] ??= []).push(id);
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
    id: one.line,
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
const pairs = new Map(UNLISTED.map((pair) => [pair.join('>'), pair]));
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
const byLine = new Map(); // line -> { hops, busiest: { pair, perHour } }
await Promise.all(
  [...pairs.values()].map(async (pair) => {
    const trains = await trainsBetween(pair);
    const perHour = frequency(trains);
    const [a, b] = pair.map((id) => indexByStop.get(id));
    for (const line of new Set(trains.map((train) => train.line))) {
      const own = trains.filter((train) => train.line === line);
      const share = Number(((perHour * own.length) / trains.length).toFixed(1));
      const hop = [Math.max(1, median(own.map((train) => train.minutes))), share];
      if (!byLine.has(line)) byLine.set(line, { hops: [], busiest: { perHour: 0 } });
      const known = byLine.get(line);
      known.hops.push([a, b, ...hop], [b, a, ...hop]);
      // Alone on the track, or its trains cannot be told from the others' among the next three.
      if (own.length === trains.length && own.length > 1 && share > known.busiest.perHour) known.busiest = { pair, perHour: share };
    }
  })
);
const idOf = (name) => name.toLowerCase().replace(/ line$/, '').replaceAll(' ', '-');
const sampled = await Promise.all([...byLine.values()].map(({ busiest }) => busiest.pair && sampleHours(busiest.pair, busiest.perHour)));
const typical = PLANNED_HOURS.map((hours, day) =>
  hours.map((hour, i) => median(sampled.filter(Boolean).map((samples) => samples[day][i]).filter((share) => !alwaysRuns(hour) || share >= DISRUPTED)))
);
[...byLine].forEach(([name, { hops }], i) => lines.push({ id: idOf(name), hours: everyHour(sampled[i], typical), hops: hops.flat() }));

const { stops, routes } = await readBuses();
writeFileSync(join(ROOT, 'src', 'lib', 'thames.json'), `${JSON.stringify(await readRiver())}\n`);

/** Each number less the one before it, which is mostly small: half the size, zipped. */
const steps = (list) => list.map((n, i) => n - (list[i - 1] ?? 0));
const e5 = (n) => Math.round(n * 1e5);

writeFileSync(
  OUT,
  JSON.stringify({
    // [lat, lon, TfL's ids for it…]
    stations: stations.map((at, i) => [mean(at.map((p) => p[0])), mean(at.map((p) => p[1])), ...idsAt[i]]),
    lines,
    stops: { lat: steps(stops.map((at) => e5(at[0]))), lon: steps(stops.map((at) => e5(at[1]))) },
    routes: routes.map(({ name, at, minutes, runs }) => [name, steps(at), steps(minutes), runs])
  })
);
for (const { id, hops, hours } of lines) console.log(id.padEnd(24), String(hops.length / 4).padStart(4), 'hops', 'busiest', Math.max(...hops.filter((_, i) => i % 4 === 3)), 'weekday', hours[0].slice(20).join(), 'Sunday 13h', hours[2][13]);
console.log(`${stations.length} stations, ${lines.length} rail lines, ${stops.length} bus stops, ${routes.length} bus patterns -> ${OUT}`);
