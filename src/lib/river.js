// Walking in London means walking round the Thames: which bank a point is on, and how
// far it is on foot to the other. thames.json is the river's course, west to east, and
// every bridge and foot tunnel, from OpenStreetMap
// (data-pipeline/scripts/journeys-river.mjs).

import thames from './thames.json';

/** Metres on a flat London: { lat, lon } to { x, y }. */
export const flatten = ({ lat, lon }) => ({ x: lon * 111320 * Math.cos((51.5 * Math.PI) / 180), y: lat * 110574 });

const flat = (points) => points.map(([lat, lon]) => flatten({ lat, lon }));
const course = flat(thames.line);
const crossings = flat(thames.crossings);

/** Going due north from the south bank you cross the river an odd number of times. */
export function onSouthBank({ x, y }) {
  let south = false;
  for (let i = 1; i < course.length; i++) {
    const a = course[i - 1];
    const b = course[i];
    if (a.x > x === b.x > x) continue;
    if (a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y) > y) south = !south;
  }
  return south;
}

/** Straight-line metres by way of the best crossing, between points on opposite banks. */
export function metresAcross(a, b) {
  let best = Infinity;
  for (const at of crossings) best = Math.min(best, Math.hypot(a.x - at.x, a.y - at.y) + Math.hypot(b.x - at.x, b.y - at.y));
  return best;
}
