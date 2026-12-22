// London's buses, for journey times: every route from TfL's timetables, as the stops
// it calls at, the minutes to each, and how many set off in each hour.

import { get, inBox, pickTimetable } from './tfl.mjs';

/** Stops this close are one place to wait: the two sides of a road, a row of bays. */
const TOGETHER_M = 70;
/** Fewer buses a weekday than this is a school run, not a service. */
const FEWEST_RUNS = 4;

const pickRoutes = (lines) =>
  lines.map(({ id, routeSections }) => ({
    id,
    starts: [...new Set(routeSections.map((one) => `${one.direction}|${one.originator}`))]
  }));

const sum = (list) => list.reduce((total, n) => total + n, 0);
const metres = (a, b) => Math.hypot((a[0] - b[0]) * 110574, (a[1] - b[1]) * 69300);

/** Greedy grouping of [id, lat, lon] into places; a place stays where its first stop is. */
function groupStops(stops) {
  const places = [];
  const grid = new Map();
  const placeOf = new Map();
  const cell = (lat, lon, dy = 0, dx = 0) => `${Math.floor(lat / 0.001) + dy},${Math.floor(lon / 0.0015) + dx}`;
  for (const [id, lat, lon] of stops) {
    if (placeOf.has(id) || !inBox({ lat, lon })) continue;
    let nearest = -1;
    for (const dy of [-1, 0, 1]) {
      for (const dx of [-1, 0, 1]) {
        for (const i of grid.get(cell(lat, lon, dy, dx)) ?? []) {
          const away = metres(places[i], [lat, lon]);
          if (away <= TOGETHER_M && (nearest < 0 || away < metres(places[nearest], [lat, lon]))) nearest = i;
        }
      }
    }
    if (nearest < 0) {
      nearest = places.push([lat, lon]) - 1;
      grid.set(cell(lat, lon), [...(grid.get(cell(lat, lon)) ?? []), nearest]);
    }
    placeOf.set(id, nearest);
  }
  return { places, placeOf };
}

/** The timetable of a stop part way along lists buses from further back too, already
 *  counted from where they set off. Take those away, an hour on for each hour ridden. */
function uncount(trips) {
  for (const late of trips) {
    const start = late.calls[0][0];
    const tail = late.calls.map(([id]) => id).join();
    for (const early of trips) {
      const at = early.calls.findIndex(([id]) => id === start);
      if (at < 1 || early.calls.slice(at).map(([id]) => id).join() !== tail) continue;
      const shift = Math.round(early.calls[at][1] / 60);
      late.own ??= late.days.map((hours) => [...hours]);
      late.own.forEach((hours, day) => {
        for (let h = 0; h < 24; h++) hours[h] = Math.max(0, hours[h] - early.days[day][(h - shift + 24) % 24]);
      });
    }
  }
  return trips.map((trip) => ({ calls: trip.calls, days: trip.own ?? trip.days }));
}

/** { stops: [[lat, lon]], routes: [{ name, at: [stop], minutes: [from the first], runs }] },
 *  `runs` being 72 base-36 digits: buses an hour for a weekday, a Saturday, a Sunday. */
export async function readBuses() {
  const lines = await get('Line/Mode/bus/Route', pickRoutes);
  const read = await Promise.all(
    lines.map(async ({ id, starts }) => {
      const byWay = {};
      await Promise.all(
        starts.map(async (start) => {
          const [way, from] = start.split('|');
          const table = await get(`Line/${id}/Timetable/${from}?direction=${way}`, pickTimetable);
          if (table) (byWay[way] ??= []).push(table);
        })
      );
      const tables = Object.values(byWay);
      return { id, stops: tables.flat().flatMap((one) => one.stops), trips: tables.flatMap((way) => uncount(way.flatMap((one) => one.trips))) };
    })
  );
  const { places, placeOf } = groupStops(read.flatMap((one) => one.stops));

  const routes = [];
  for (const { id, trips } of read) {
    const patterns = new Map();
    for (const { calls, days } of trips) {
      const at = [];
      const minutes = [];
      for (const [stop, minute] of calls) {
        const place = placeOf.get(stop);
        if (place === undefined || place === at.at(-1)) continue;
        at.push(place);
        minutes.push(minute);
      }
      if (at.length < 2) continue;
      const key = at.join();
      const known = patterns.get(key);
      if (known) known.days = known.days.map((hours, d) => hours.map((n, h) => n + days[d][h]));
      else patterns.set(key, { at, minutes: minutes.map((n) => n - minutes[0]), days });
    }
    for (const { at, minutes, days } of patterns.values()) {
      if (Math.max(...days.map(sum)) < FEWEST_RUNS) continue;
      routes.push({ name: id, at, minutes, runs: days.flat().map((n) => Math.min(35, n).toString(36)).join('') });
    }
  }
  return { stops: places, routes };
}
