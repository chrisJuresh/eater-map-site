// Where the names of the Eater 38 go while they are on their own.
//
// Pure geometry, in px. Every dot is always drawn; a name is drawn only where it covers
// no dot and no other name, so the closer in, the more of them there are. What fits
// depends on how far apart the dots are and not on where the screen is, so panning
// changes nothing.

/** Gap between a dot's edge and its name, and between a name and anything else. */
const GAP = 4;
const CLEAR = 3;

export const SIDES = ['right', 'left', 'below', 'above'];

/** The box of a name `width` × `height` on `side` of a dot. */
export function nameBox({ x, y, radius, width, height }, side) {
  const reach = radius + GAP;
  const left = side === 'right' ? x + reach : side === 'left' ? x - reach - width : x - width / 2;
  const top = side === 'below' ? y + reach - 2 : side === 'above' ? y - reach + 2 - height : y - height / 2;
  return { left, top, right: left + width, bottom: top + height };
}

const overlap = (a, b, clear) =>
  a.left < b.right + clear && b.left < a.right + clear && a.top < b.bottom + clear && b.top < a.bottom + clear;

/**
 * Which side of its dot each name goes on. A dot with no room for its name is left out.
 *
 * @param {{id: any, x: number, y: number, radius: number, width?: number, height?: number}[]} dots
 *   the ones whose names matter most first; one with no `width` has no name, but is
 *   still in the way of the others
 * @param {Map<any, string>} [last] the sides as they were. One that still works is kept, so
 *   names do not hop about during a pinch
 * @returns {Map<any, string>}
 */
export function placeNames(dots, last = new Map()) {
  const taken = dots.map(({ id, x, y, radius }) => ({ id, left: x - radius, right: x + radius, top: y - radius, bottom: y + radius }));
  const sides = new Map();
  for (const dot of dots) {
    if (!dot.width) continue;
    const before = last.get(dot.id);
    for (const side of before ? [before, ...SIDES.filter((s) => s !== before)] : SIDES) {
      const box = nameBox(dot, side);
      if (taken.some((other) => other.id !== dot.id && overlap(box, other, CLEAR))) continue;
      sides.set(dot.id, side);
      taken.push(box);
      break;
    }
  }
  return sides;
}
