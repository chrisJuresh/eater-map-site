// The fan: how a pile of overlapping dots opens into separate, tappable ones.
//
// Pure geometry, no canvas and no map. Everything is in CSS px relative to the
// fan's anchor (the dot that was tapped), so panning cannot affect it, and it is
// worked out afresh from the zoom alone, so the same view always gives the same
// fan however you got there.
//
// The anchor stays exactly where it is and its neighbours are pushed off it, and
// off each other, just far enough to be pressed. A dot that already has room does
// not move. So as you zoom in and the real positions spread out, every dot slides
// home on its own and the fan ends at the moment it stops being needed.

import {
  FAN_CLEARANCE,
  FAN_GAP,
  FAN_MAX,
  FAN_MIN_ZOOM,
  FAN_OPEN_PX,
  FAN_ZOOM_HYSTERESIS,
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

/** Everything near the anchor, nearest first, at its undisturbed position. */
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
  found.sort(
    (a, b) =>
      (a.restaurant.id === anchor.id ? -1 : 0) - (b.restaurant.id === anchor.id ? -1 : 0) ||
      a.distance - b.distance ||
      String(a.restaurant.id).localeCompare(String(b.restaurant.id))
  );
  return found;
}

/** Push members (anchor first, and pinned) apart until each pair has its gap,
 *  while a fading pull home keeps every dot as near its real spot as it can be. */
export function separate(members, gap = FAN_GAP) {
  members.forEach((m, i) => {
    // A hair of deterministic spread, so coincident dots have a direction to go.
    const angle = i * 2.399963;
    m.x = m.homeX + (i ? Math.cos(angle) * 0.5 : 0);
    m.y = m.homeY + (i ? Math.sin(angle) * 0.5 : 0);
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

const touches = (dot, members) =>
  members.some((m) => (m.x - dot.homeX) ** 2 + (m.y - dot.homeY) ** 2 < FAN_CLEARANCE ** 2);

/**
 * The fan around `anchor` at `zoom`, or null when nothing there needs one.
 *
 * A pushed-out dot must not land on somebody else, so whatever it would cover
 * joins the fan too, until the fan has clear ground all round. Only when it is
 * full (FAN_MAX) is anything left underneath; those are returned as `covered`, to
 * be hidden while the fan is open rather than showing through it.
 *
 * @param {any} anchor
 * @param {any[]} restaurants
 * @param {number} zoom
 * @param {{ wasOpen?: boolean, keepId?: any }} [options] `wasOpen` holds an open
 *   fan until its dots have truly parted; `keepId` always gets a place.
 */
export function layoutFan(anchor, restaurants, zoom, { wasOpen = false, keepId = null } = {}) {
  if (zoom < FAN_MIN_ZOOM - (wasOpen ? FAN_ZOOM_HYSTERESIS : 0)) return null;
  const near = neighbours(anchor, restaurants, zoom);
  if (near[0]?.restaurant.id !== anchor.id || near.length < 2) return null;
  if (near[1].distance >= (wasOpen ? FAN_GAP : FAN_OPEN_PX)) return null;

  let members = near.filter((dot) => dot.distance < FAN_GAP).slice(0, FAN_MAX);
  const kept = near.find((dot) => dot.restaurant.id === keepId);
  if (kept && !members.includes(kept)) members = [...members.slice(0, FAN_MAX - 1), kept];
  separate(members);
  while (members.length < FAN_MAX) {
    const joining = near.filter((dot) => !members.includes(dot) && touches(dot, members));
    if (!joining.length) break;
    members = [...members, ...joining.slice(0, FAN_MAX - members.length)];
    separate(members);
  }

  const covered = near.filter((dot) => !members.includes(dot) && touches(dot, members));
  return { members, covered: covered.map((dot) => dot.restaurant) };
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
