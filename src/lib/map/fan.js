// The fan: how a pile of overlapping dots opens into separate, tappable ones.
//
// Pure geometry, no canvas and no map. Everything is in CSS px relative to the
// fan's anchor (the dot that was tapped), so panning cannot affect it. It is worked
// out on every frame of a pinch, each time starting from the layout before it:
// starting afresh, a tiny zoom can settle into a quite different arrangement, and
// the dots hop about under your fingers.
//
// The anchor stays exactly where it is and its neighbours are pushed off it, and
// off each other, just far enough to be pressed. A dot that already has room does
// not move. So as you zoom in and the real positions spread out, every dot slides
// home on its own and the fan ends at the moment it stops being needed.

import {
  FAN_CLEARANCE,
  FAN_GAP,
  FAN_MAX,
  FAN_MAX_SLACK,
  FAN_OPEN_SLACK,
  markerRadius
} from '../constants.js';

const TILE_SIZE = 512; // MapLibre's world is 512px wide at zoom 0
const REACH = 280; // px around the anchor worth considering at all
const RELAX_STEPS = 90;
const SETTLE_STEPS = 60; // collisions only, so the final spacing is exact

const worldCache = new WeakMap();

/** Web Mercator position, 0–1 on both axes. */
function world(restaurant) {
  let point = worldCache.get(restaurant);
  if (!point) {
    const sin = Math.sin((restaurant.lat * Math.PI) / 180);
    point = {
      x: (restaurant.lon + 180) / 360,
      y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)
    };
    worldCache.set(restaurant, point);
  }
  return point;
}

/** Restaurants at one address are drawn slightly apart. That offset scales with
 *  the dot, or a pair would sit several dot-widths apart when zoomed out. */
export function stackOffset(restaurant, zoom) {
  const scale = markerRadius(zoom) / markerRadius(Infinity);
  return { x: (restaurant.offsetX || 0) * scale, y: (restaurant.offsetY || 0) * scale };
}

/** Everything near the anchor, at its undisturbed position. */
function neighbours(anchor, restaurants, zoom) {
  const scale = TILE_SIZE * 2 ** zoom;
  const origin = world(anchor);
  const originOffset = stackOffset(anchor, zoom);
  const found = [];
  for (const restaurant of restaurants) {
    const point = world(restaurant);
    const trueX = (point.x - origin.x) * scale;
    const trueY = (point.y - origin.y) * scale;
    if (Math.abs(trueX) > REACH || Math.abs(trueY) > REACH) continue;
    const offset = stackOffset(restaurant, zoom);
    const homeX = trueX + offset.x - originOffset.x;
    const homeY = trueY + offset.y - originOffset.y;
    found.push({ restaurant, homeX, homeY, x: homeX, y: homeY, distance: Math.hypot(homeX, homeY) });
  }
  return found;
}

/** Push members (anchor first, and pinned) apart until each pair has its gap,
 *  while a fading pull home keeps every dot as near its real spot as it can be.
 *  `shifts` is how far from home each dot (by id) already is. */
function separate(members, shifts, gap = FAN_GAP) {
  members.forEach((m, i) => {
    // A hair of deterministic spread, so coincident dots have a direction to go.
    const angle = i * 2.399963;
    const shift = shifts.get(m.restaurant.id) ?? { x: Math.cos(angle) * 0.5, y: Math.sin(angle) * 0.5 };
    m.x = m.homeX + (i ? shift.x : 0);
    m.y = m.homeY + (i ? shift.y : 0);
  });
  const closeEnough = (gap - 0.1) ** 2;
  for (let step = 0; step < RELAX_STEPS + SETTLE_STEPS; step++) {
    const pull = step < RELAX_STEPS ? 0.08 * (1 - step / RELAX_STEPS) : 0;
    if (pull) {
      for (let i = 1; i < members.length; i++) {
        members[i].x += (members[i].homeX - members[i].x) * pull;
        members[i].y += (members[i].homeY - members[i].y) * pull;
      }
    }
    let moved = false;
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const a = members[i];
        const b = members[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        // Squares first: this runs on every frame of a pinch, and most pairs are
        // already clear of each other.
        const squared = dx * dx + dy * dy;
        if (squared >= closeEnough) continue;
        const distance = Math.sqrt(squared) || 0.001;
        moved = true;
        const push = (gap - distance) / distance;
        const share = i === 0 ? 0 : 0.5; // the anchor never gives way
        a.x -= dx * push * share;
        a.y -= dy * push * share;
        b.x += dx * push * (1 - share);
        b.y += dy * push * (1 - share);
      }
    }
    if (!pull && !moved) break;
  }
  return members;
}

const touches = (dot, members, clearance) =>
  members.some((m) => (m.x - dot.homeX) ** 2 + (m.y - dot.homeY) ** 2 < clearance ** 2);

/**
 * The fan around `anchor` at `zoom`, or null when nothing there needs one or there
 * is too much there for one.
 *
 * A pushed-out dot must not land on somebody else, so whatever it would cover
 * joins the fan too, until the fan has clear ground all round. What decides whether
 * it opens is therefore how crowded the spot is, not how far in the map is zoomed:
 * four places in a village open from any distance, while a whole neighbourhood that
 * would need more than FAN_MAX seats stays shut until you are closer. So an open
 * fan never covers a dot, and never leaves one out.
 *
 * @param {any} anchor
 * @param {any[]} restaurants
 * @param {number} zoom
 * @param {{ keepId?: any, from?: any, radius?: number }} [options] `keepId` always gets a place.
 *   `from` is the open fan to carry on from: it is held until its dots have truly
 *   parted, or well and truly outgrown it.
 *   `radius` is how big the dots are drawn there.
 */
export function layoutFan(anchor, restaurants, zoom, { keepId = null, from = null, radius = markerRadius(zoom) } = {}) {
  const near = neighbours(anchor, restaurants, zoom);
  const isAnchor = (dot) => dot.restaurant.id === anchor.id;
  if (!near.some(isAnchor)) return null;
  // Dots shrink as you zoom out, and count as piled up, or in the way, by their size.
  const pile = from ? FAN_GAP : 2 * radius + FAN_OPEN_SLACK;
  if (!near.some((dot) => dot.distance < pile && !isAnchor(dot))) return null;
  const clearance = radius + FAN_CLEARANCE;

  const seats = FAN_MAX + (from ? FAN_MAX_SLACK : 0);
  const shifts = new Map(from?.members.map((m) => [m.restaurant.id, { x: m.x - m.homeX, y: m.y - m.homeY }]));
  const isKept = (dot) => dot.restaurant.id === keepId;
  let members = near.filter((dot) => dot.distance < clearance || shifts.has(dot.restaurant.id) || isKept(dot));
  if (members.length > seats) return null;
  members.sort(
    (a, b) =>
      isAnchor(b) - isAnchor(a) || a.distance - b.distance || String(a.restaurant.id).localeCompare(String(b.restaurant.id))
  );
  separate(members, shifts);
  // Whoever has got home, with room all round, is no longer part of it.
  members = members.filter(
    (m) =>
      isKept(m) ||
      Math.hypot(m.x - m.homeX, m.y - m.homeY) > 1 ||
      members.some((o) => o !== m && Math.hypot(m.x - o.x, m.y - o.y) < FAN_GAP + 1)
  );
  for (;;) {
    const joining = near.filter((dot) => !members.includes(dot) && touches(dot, members, clearance));
    if (!joining.length) return members.length > 1 ? { members } : null;
    members = [...members, ...joining];
    if (members.length > seats) return null;
    separate(members, shifts);
  }
}

/** Extent of the fan around its anchor, `pad` px beyond the dots' centres. */
export function fanExtent(members, pad) {
  const xs = members.map((m) => m.x);
  const ys = members.map((m) => m.y);
  return {
    left: Math.min(...xs) - pad,
    right: Math.max(...xs) + pad,
    top: Math.min(...ys) - pad,
    bottom: Math.max(...ys) + pad
  };
}
