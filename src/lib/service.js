// "Is it running today?" TfL's line status, for the journey times: which rail lines are
// shut, part shut or delayed right now. One request that says nothing about you; without
// it, or offline, every line counts as running normally.

/** How often to ask again. */
export const SERVICE_EVERY_MS = 5 * 60000;
const STATUS_URL = 'https://api.tfl.gov.uk/Line/Mode/tube,dlr,overground,elizabeth-line,tram,national-rail/Status?detail=true';

/** TfL's severity codes: the share of the usual trains to expect. */
const RUNNING = {
  1: 0, // closed
  2: 0, // suspended
  3: 0, // part suspended
  4: 0, // planned closure
  5: 0, // part closure
  6: 0.4, // severe delays
  7: 0.6, // reduced service
  8: 0, // bus service instead
  9: 0.75, // minor delays
  11: 0, // part closed
  16: 0, // not running
  20: 0 // service closed
};
/** Only somewhere along the line: without knowing where, treat it as badly delayed. */
const IN_PART = new Set([3, 5, 11]);

/** TfL's answer cut down to what matters now: [{ line, share, stops }], `stops` being a
 *  Set of TfL ids, or null for the whole line. */
export function readService(lines, now = Date.now()) {
  const troubles = [];
  for (const { id, lineStatuses = [] } of lines ?? []) {
    for (const { statusSeverity, validityPeriods = [], disruption } of lineStatuses) {
      if (!(statusSeverity in RUNNING)) continue;
      const current = ({ fromDate, toDate }) => Date.parse(fromDate) <= now && now <= Date.parse(toDate);
      if (validityPeriods.length && !validityPeriods.some(current)) continue;
      const stops = new Set((disruption?.affectedStops ?? []).flatMap((stop) => [stop.stationNaptan, stop.naptanId, stop.id]).filter(Boolean));
      const share = IN_PART.has(statusSeverity) && !stops.size ? RUNNING[6] : RUNNING[statusSeverity];
      troubles.push({ line: id, share, stops: stops.size ? stops : null });
    }
  }
  return troubles;
}

/** What `search` in journey.js asks of each hop: the share of its usual trains running.
 *  Null when all is well. */
export function troubleOn(network, troubles) {
  if (!network || !troubles?.length) return null;
  const byLine = network.lineIds.map((id) =>
    troubles
      .filter((one) => one.line === id)
      .map(({ share, stops }) => ({ share, at: stops && network.idsOf.map((ids) => ids.some((stop) => stops.has(stop))) }))
  );
  if (!byLine.some((list) => list.length)) return null;
  return (line, from, to) => {
    let share = 1;
    // Between two stops that are both affected; the last good one still has its trains.
    for (const one of byLine[line]) if (!one.at || (one.at[from] && one.at[to])) share = Math.min(share, one.share);
    return share;
  };
}

export async function loadService(fetcher = fetch) {
  try {
    const res = await fetcher(STATUS_URL);
    return res.ok ? readService(await res.json()) : null;
  } catch {
    return null; // offline, or TfL is: as if all is well
  }
}

export function sameService(a, b) {
  const text = (troubles) => JSON.stringify((troubles ?? []).map((one) => [one.line, one.share, [...(one.stops ?? [])]]));
  return text(a) === text(b);
}
