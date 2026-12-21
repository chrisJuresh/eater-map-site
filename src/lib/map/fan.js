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
  FAN_MIN_ZOOM,
  FAN_OPEN_PX,
  FAN_RIM_GAP,
  FAN_ZOOM_HYSTERESIS,
  markerRadius
} from '../constants.js';

const TILE_SIZE = 512; // MapLibre's world is 512px wide at zoom 0
const REACH = 280; // px around the anchor worth considering at all
const RELAX_STEPS = 90;
const SETTLE_STEPS = 60; // collisions only, so the final spacing is exact
const ROOM_PULL = 0.15;
const ROOM_PULL_STEPS = 20;
const ROOM_STEPS = 240; // at most; nearly always done in far fewer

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

const touches = (dot, members) =>
  members.some((m) => (m.x - dot.homeX) ** 2 + (m.y - dot.homeY) ** 2 < FAN_CLEARANCE ** 2);

/**
 * The fan around `anchor` at `zoom`, or null when nothing there needs one.
 *
 * A pushed-out dot must not land on somebody else, so whatever it would cover
 * joins the fan too, until the fan has clear ground all round. Only when it is
 * full (FAN_MAX) is anything left underneath, and that is moved out to its edge:
 * no dot is ever covered or hidden. Those, and any they nudge along in turn, are
 * returned as `moved`.
 *
 * @param {any} anchor
 * @param {any[]} restaurants
 * @param {number} zoom
 * @param {{ wasOpen?: boolean, keepId?: any, from?: any }} [options] `wasOpen` holds
 *   an open fan until its dots have truly parted; `keepId` always gets a place;
 *   `from` is the layout to carry on from.
 */
export function layoutFan(anchor, restaurants, zoom, { wasOpen = false, keepId = null, from = null } = {}) {
  if (zoom < FAN_MIN_ZOOM - (wasOpen ? FAN_ZOOM_HYSTERESIS : 0)) return null;
  const near = neighbours(anchor, restaurants, zoom);
  if (near[0]?.restaurant.id !== anchor.id || near.length < 2) return null;
  if (near[1].distance >= (wasOpen ? FAN_GAP : FAN_OPEN_PX)) return null;

  const kept = near.find((dot) => dot.restaurant.id === keepId);
  const seat = (dots) => {
    const seated = dots.slice(0, FAN_MAX);
    return !kept || seated.includes(kept) ? seated : [...seated.slice(0, FAN_MAX - 1), kept];
  };
  const shifts = new Map();
  for (const m of from ? [...from.members, ...from.moved] : []) {
    shifts.set(m.restaurant.id, { x: m.x - m.homeX, y: m.y - m.homeY });
  }
  const seatedBefore = new Set(from?.members.map((m) => m.restaurant.id));
  let members = seat(near.filter((dot) => dot.distance < FAN_GAP || seatedBefore.has(dot.restaurant.id)));
  separate(members, shifts);
  // Whoever has got home, with room all round, is no longer part of it.
  members = members.filter(
    (m) =>
      m.distance < FAN_GAP ||
      m === kept ||
      Math.hypot(m.x - m.homeX, m.y - m.homeY) > 1 ||
      members.some((o) => o !== m && Math.hypot(m.x - o.x, m.y - o.y) < FAN_GAP + 1)
  );
  while (members.length < FAN_MAX) {
    const joining = near.filter((dot) => !members.includes(dot) && touches(dot, members));
    if (!joining.length) break;
    members = [...members, ...joining.slice(0, FAN_MAX - members.length)];
    separate(members, shifts);
  }

  if (members.length === FAN_MAX && near.some((dot) => !members.includes(dot) && touches(dot, members))) {
    // Too many for one fan: it is the nearest ones, whichever joined first. Zooming
    // never changes which those are, so a pinch does not keep swapping them over.
    members = seat(near);
    separate(members, shifts);
  }
  const others = near.filter((dot) => !members.includes(dot));
  for (const dot of others) {
    dot.x = dot.homeX; // it may have been tried in the fan and left out again
    dot.y = dot.homeY;
  }
  return { members, moved: makeRoom(members, others, shifts, FAN_RIM_GAP * markerRadius(zoom)) };
}

/** Clear `others` out from under a fan. Each is drawn straight out from the middle
 *  to the fan's edge, and they jostle until no two are closer than `gap`, taking
 *  along any dot already standing there. Returns the ones that had to move. */
function makeRoom(members, others, shifts, gap) {
  const under = others.filter((dot) => touches(dot, members));
  if (!under.length) return [];

  const middle = (values) => (Math.min(...values) + Math.max(...values)) / 2;
  const cx = middle(members.map((m) => m.x));
  const cy = middle(members.map((m) => m.y));
  const pushOut = (dot, i, keepOrder) => {
    let ux = dot.x - cx;
    let uy = dot.y - cy;
    const r = Math.hypot(ux, uy);
    if (r < 0.5) {
      ux = Math.cos(i * 2.399963);
      uy = Math.sin(i * 2.399963);
    } else {
      ux /= r;
      uy /= r;
    }
    let edge = 0; // how far out this way is past every fanned dot
    for (const m of members) edge = Math.max(edge, (m.x - cx) * ux + (m.y - cy) * uy);
    edge += FAN_CLEARANCE;
    // Those furthest in land a little further out, rather than all on one line.
    const to = edge + (keepOrder ? 0.3 * r * Math.max(0, 1 - r / edge) : 0);
    dot.x = cx + ux * to;
    dot.y = cy + uy * to;
  };
  const targets = new Map();
  under.forEach((dot, i) => {
    pushOut(dot, i, true);
    targets.set(dot, { x: dot.x, y: dot.y });
    const shift = shifts.get(dot.restaurant.id);
    if (!shift) return;
    dot.x = dot.homeX + shift.x;
    dot.y = dot.homeY + shift.y;
  });
  // Dots that are only jostled start from home every time, so they are let go as
  // soon as nothing pushes them.
  const moved = new Set(under);
  const tooClose = (gap - 0.1) ** 2;
  const onFan = (FAN_CLEARANCE - 0.05) ** 2;
  // Sorted into squares `gap` wide, so each dot is only checked against the few
  // around it: this runs on every frame of a pinch.
  const square = (x, y) => Math.floor(x / gap) * 4096 + Math.floor(y / gap);
  for (let step = 0; step < ROOM_STEPS; step++) {
    let busy = step < ROOM_PULL_STEPS;
    if (busy) {
      const pull = ROOM_PULL * (1 - step / ROOM_PULL_STEPS);
      for (const dot of moved) {
        const target = targets.get(dot);
        dot.x += ((target?.x ?? dot.homeX) - dot.x) * pull;
        dot.y += ((target?.y ?? dot.homeY) - dot.y) * pull;
      }
    }
    const squares = new Map();
    for (const dot of others) {
      const key = square(dot.x, dot.y);
      if (squares.has(key)) squares.get(key).push(dot);
      else squares.set(key, [dot]);
    }
    let i = 0;
    for (const a of moved) {
      i++;
      const key = square(a.x, a.y);
      for (const column of [-4096, 0, 4096]) {
        for (const row of [-1, 0, 1]) {
          for (const b of squares.get(key + column + row) ?? []) {
            if (a === b) continue;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const squared = dx * dx + dy * dy;
            if (squared >= tooClose) continue;
            const distance = Math.sqrt(squared);
            const push = (gap - distance) / 2;
            const ux = distance > 0.01 ? dx / distance : Math.cos(i);
            const uy = distance > 0.01 ? dy / distance : Math.sin(i);
            a.x -= ux * push;
            a.y -= uy * push;
            b.x += ux * push;
            b.y += uy * push;
            moved.add(b);
            busy = true;
          }
        }
      }
    }
    i = 0;
    for (const dot of moved) {
      i++;
      if (!members.some((m) => (m.x - dot.x) ** 2 + (m.y - dot.y) ** 2 < onFan)) continue;
      pushOut(dot, i, false);
      busy = true;
    }
    if (!busy) break;
  }
  return [...moved];
}

/** Extent of the fan around its anchor, with the dots it moved aside: `pad` px
 *  beyond the dots' centres. */
export function fanExtent({ members, moved = [] }, pad) {
  const xs = [...members, ...moved].map((m) => m.x);
  const ys = [...members, ...moved].map((m) => m.y);
  return {
    left: Math.min(...xs) - pad,
    right: Math.max(...xs) + pad,
    top: Math.min(...ys) - pad,
    bottom: Math.max(...ys) + pad
  };
}
