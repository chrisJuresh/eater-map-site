// The stations strip scrolls sideways. These two say where in it you are and where a
// tap on its arrow goes, in px along the row. `starts` is where each station begins,
// `view` the width on screen, `total` the whole row.

/** How much of the row its left edge, and the arrow on its right, fade out. */
export const STRIP_FADE = 28;
export const STRIP_ARROW = 64;

const furthest = (view, total) => Math.max(0, total - view);

/** The station you are at: the last to have reached the left edge. The ones too near the
 *  end ever to get there share out what is left of the way, or they would have no turn. */
export function stationAt(x, { starts, view, total }) {
  const max = furthest(view, total);
  if (max <= 0) return 0;
  const stops = starts.map((start) => Math.max(0, start - STRIP_FADE));
  const near = stops.findIndex((stop) => stop >= max);
  if (near > 0) {
    const from = stops[near - 1];
    const left = stops.length - near;
    for (let i = 0; i < left; i++) stops[near + i] = from + ((max - from) * (i + 1)) / left;
  }
  return Math.max(0, stops.findLastIndex((stop) => stop <= x + 2));
}

/** Where the arrow goes: the next station, or only as far as has been seen when the one
 *  you are at has more lines than fit on the screen. */
export function nextStop(x, { starts, view, total }) {
  const max = furthest(view, total);
  const unseen = x + view - STRIP_ARROW - STRIP_FADE;
  const station = starts.map((start) => start - STRIP_FADE).find((start) => start > x + 4) ?? Infinity;
  const stop = Math.min(station, Math.max(unseen, x + 40));
  return max - stop < 40 ? max : stop; // no sliver left over for one more tap
}
