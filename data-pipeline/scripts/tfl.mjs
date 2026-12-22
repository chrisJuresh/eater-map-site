// TfL's open API, for the scripts that build journey times: free, no key, and no more
// than 50 requests a minute for a caller without one. Answers are kept, cut down to
// what is used, so a run that stops half way carries on and a second one is instant.
// Delete data-pipeline/.cache/tfl to ask again.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CACHE = join(ROOT, 'data-pipeline', '.cache', 'tfl');
const REQUEST_GAP_MS = 1300; // 46 a minute

/** Greater London and a little over: the same box stations.json covers. */
export const BOX = { south: 51.25, north: 51.72, west: -0.56, east: 0.31 };
const within = (box) => ({ lat, lon }) => lat > box.south && lat < box.north && lon > box.west && lon < box.east;
export const inBox = within(BOX);
/** In Essex trains are followed on to Southend and Chelmsford. Cut off at the box, Grays had
 *  no station and its journeys were a guess from the distance. Kent's side is left out:
 *  thames.json ends at Gravesend, and past it you would seem to walk across the water. */
const ESSEX_BOX = { south: 51.455, north: 51.75, west: 0.3, east: 0.85 };
const inEssex = within(ESSEX_BOX);
export const hasTrains = (at) => inBox(at) || inEssex(at);

/** Which schedule is for a weekday, a Saturday, a Sunday. */
export const DAYS = [/monday|tuesday|weekday/i, /saturday/i, /sunday/i];

/** The answer kept under `name`, or a new one from `make`. */
export async function keep(name, make) {
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, `${name.replace(/[^\w-]+/g, '_')}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const answer = await make();
  writeFileSync(file, JSON.stringify(answer));
  return answer;
}

let nextAt = 0;
export const get = (path, pick = (body) => body) => keep(path, () => ask(path, pick));

async function ask(path, pick) {
  for (let attempt = 1; ; attempt++) {
    nextAt = Math.max(Date.now(), nextAt + REQUEST_GAP_MS);
    await new Promise((done) => setTimeout(done, nextAt - Date.now()));
    try {
      const res = await fetch(`https://api.tfl.gov.uk/${path}`, { signal: AbortSignal.timeout(60000) });
      // 404 is an answer: nothing starts there, or no way between the two. So are 300 and
      // 400: it does not know a stop by that id.
      if (!res.ok && ![300, 400, 404].includes(res.status)) throw new Error(`HTTP ${res.status}`);
      return res.ok ? pick(await res.json()) : null;
    } catch (err) {
      if (attempt === 4) throw new Error(`${path}: ${err.message}`);
    }
  }
}

/** A timetable cut down to { stops: [[id, lat, lon]], trips: [{ calls: [[id, minutes]],
 *  days: [[departures in each hour] × weekday, Saturday, Sunday] }] }. */
export function pickTimetable({ stops = [], timetable }) {
  if (!timetable?.routes?.length) return null;
  return {
    // By its own id, which is what the calls go by, not that of the pair it belongs to.
    stops: stops.map((stop) => [stop.id, stop.lat, stop.lon]),
    trips: timetable.routes.flatMap((route) =>
      route.stationIntervals.map(({ id, intervals }) => ({
        calls: [[timetable.departureStopId, 0], ...intervals.map((call) => [call.stopId, call.timeToArrival])],
        days: DAYS.map((pattern) => {
          const hours = Array(24).fill(0);
          const schedule = route.schedules.find((one) => pattern.test(one.name));
          for (const journey of schedule?.knownJourneys ?? []) {
            if (String(journey.intervalId) === String(id)) hours[Number(journey.hour) % 24]++;
          }
          return hours;
        })
      }))
    )
  };
}
