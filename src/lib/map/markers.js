// The restaurant dots, as a layer of the map itself.
// - drawn into the map's own WebGL canvas, so a dot and the street under it are always
//   the same picture. They used to be on a second canvas over the map, and phones
//   do not promise to show two canvases' frames together: the dots swam
// - every marker white-ringed, drawn north to south so each ring cuts the dot
//   behind it (a pile reads as scales, not a darker blot), and the whole layer
//   composited at a flat MARKER_LAYER_OPACITY (0.8) so overlaps never darken
// - a restaurant fades by how sure you are to eat there: open, then hours unknown,
//   then closed, each on a layer of its own UNDER the one before (`lookOf`). An icon
//   says why where it is worth knowing from the map: grey "?" for unknown, grey clock
//   for closing before you could eat, amber "!" for temporarily closed. Shut for good is
//   a cross, not a dot
// - asked for the places within a travel time, the ones further off shrink to specks on
//   the lowest layer. The edge between them is one number that eases to the time chosen,
//   so it sweeps across the map from where you are
// - the priced ("38 Best London") markers ON TOP of every regular one, even when closed:
//   ink with a gold edge and price, solid when open, but no bigger. While they are the only ones shown (`grown`)
//   the map fades back, and they are bigger, and named where there is room (geometry in
//   names.js)
// - the selected marker drawn above everything, larger, in a dark ring of its own
// - selecting a marker in a stack fans the stack open (geometry in fan.js)
//
// Nothing here snaps. A dot's size follows the zoom continuously, and anything
// that differs from its resting state (pushed aside by a fan, grown by selection) is
// an entry in `motion` that eases towards its target.

import {
  CHECK_LAYER_OPACITY,
  CHECK_SCALE,
  CLOSED_LAYER_OPACITY,
  CLOSED_SCALE,
  FAR_MIN_RADIUS,
  FAR_SCALE,
  FAN_CHECK_SCALE,
  FAN_CLOSED_SCALE,
  FAN_EDGE_PAD,
  FAN_FADE_RATE,
  FAN_GONE_SCALE,
  FAN_MARKER_RADIUS,
  FAN_PAUSED_SCALE,
  FAN_PLATE_OPACITY,
  FAN_PLATE_RADIUS,
  FAN_SPRING,
  GONE_MIN_RADIUS,
  GONE_SCALE,
  LIST_CHECK_OPACITY,
  LIST_CLOSED_OPACITY,
  LIST_COLORS,
  LIST_RADIUS_STOPS,
  LIST_VEIL_OPACITY,
  MARKER_COLOR,
  MARKER_LAYER_OPACITY,
  MARKER_PADDING,
  SELECTED_MARKER_RADIUS,
  SELECTED_RING,
  WITHIN_SWEEP_BAND,
  WITHIN_SWEEP_PACE,
  WITHIN_SWEEP_RATE,
  clamp,
  halfGrey,
  hasCoordinates,
  markerRadius
} from '../constants.js';
import { closedRank, inEater38 } from '../data.js';
import { fanExtent, layoutFan, stackOffset } from './fan.js';
import { GlPainter } from './glPainter.js';
import { nameBox, placeNames } from './names.js';

function markerPriority(restaurant) {
  return inEater38(restaurant) ? 1 : 0;
}

const LAYER_ID = 'restaurant-dots';

const OPEN = { state: 'open', faded: false };

/** What a marker says: 'open', 'check' (hours unknown, or signs it may have closed),
 *  'late' (open, but not for long enough to eat), 'closed' (at this hour), 'paused' (for now) or 'gone' (for good). With opening
 *  hours left out of it (`anyTime`), not knowing them is no reason to check. */
export function lookOf({ state, faded }, restaurant, anyTime = false) {
  if (state === 'gone' || state === 'paused') return state;
  if (faded) return state === 'late' ? 'late' : 'closed';
  return (state === 'unknown' && !anyTime) || restaurant?.mayHaveClosed ? 'check' : 'open';
}

/** Each look's size as a share of an open dot's, on the map and in a fan; the
 *  opacity of its layer; and how far it is washed out in a fan, where it has to
 *  stay solid. */
const LOOKS = {
  open: { scale: 1, fan: 1, opacity: MARKER_LAYER_OPACITY, wash: 0 },
  check: { scale: CHECK_SCALE, fan: FAN_CHECK_SCALE, opacity: CHECK_LAYER_OPACITY, wash: 0.35 },
  late: { scale: CHECK_SCALE, fan: FAN_CHECK_SCALE, opacity: CHECK_LAYER_OPACITY, wash: 0.35 },
  closed: { scale: CLOSED_SCALE, fan: FAN_CLOSED_SCALE, opacity: CLOSED_LAYER_OPACITY, wash: 0.55 },
  paused: { scale: CLOSED_SCALE, fan: FAN_PAUSED_SCALE, opacity: CLOSED_LAYER_OPACITY, wash: 0.55 },
  gone: { scale: GONE_SCALE, fan: FAN_GONE_SCALE, opacity: CLOSED_LAYER_OPACITY, wash: 0 }
};

const restRadius = (look, radius) => (look === 'gone' ? Math.max(GONE_MIN_RADIUS, radius * GONE_SCALE) : radius * LOOKS[look].scale);

// Hit tolerance (px) added to a marker's radius. Coarse pointers (thumbs) get a
// much larger target than a mouse cursor.
const HIT_EXTRA = 8;
const TOUCH_HIT_EXTRA = 22;

/** Room around the selected dot's centre: the dot, its rings, and a margin. */
const SELECTED_PAD = SELECTED_MARKER_RADIUS + SELECTED_RING + FAN_EDGE_PAD;

/** How far anything drawn for a raised dot gets from its centre: the fan's plate, or
 *  the selected dot with its rings and shadow. */
const RAISED_REACH = Math.max(FAN_PLATE_RADIUS, SELECTED_PAD + 7);

const NAME_FONT = "600 13px -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif";
const NAME_LINE = 15;
/** A name longer than this goes on two lines (px). */
const NAME_WRAP = 104;
/** Room round the letters for their pale edge. */
const NAME_EDGE = 3;

/** A name on one line, or on two as near the same length as its words allow. */
export function wrapName(name, measure) {
  const words = name.split(' ');
  if (words.length < 2 || measure(name) <= NAME_WRAP) return [name];
  let best = null;
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
    const width = Math.max(...lines.map(measure));
    if (!best || width < best.width) best = { lines, width };
  }
  return best.lines;
}

/** Size of the letters of a price, as a share of its dot's radius: as big as that many
 *  signs can be and stay inside its edge. */
const PRICE_SIZES = { $: 1.15, $$: 0.97, $$$: 0.74, $$$$: 0.58 };

const lerp = (a, b, t) => a + (b - a) * t;

/** Value at `x` on a line through [x, value] stops, flat beyond the ends. */
function along(stops, x) {
  if (x <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) {
      const [x0, v0] = stops[i - 1];
      const [x1, v1] = stops[i];
      return lerp(v0, v1, (x - x0) / (x1 - x0));
    }
  }
  return stops[stops.length - 1][1];
}

/** Everything about a dot's look follows from its radius. No shadow on the
 *  smallest dots: at that size it only muddies the edge. */
function markerLook(radius) {
  return {
    stroke: along([[3.6, 1], [6, 1.5], [10, 2], [15, 3]], radius),
    shadowBlur: along([[3.6, 0], [6, 2], [10, 6], [15, 12]], radius),
    shadowY: along([[3.6, 0], [6, 1], [10, 2], [15, 4]], radius),
    shadowAlpha: along([[3.6, 0], [6, 0.18], [10, 0.22], [15, 0.34]], radius),
    label: along([[7.5, 0], [9, 1]], radius)
  };
}

/** Radius of a badge, as a share of its dot's. */
const BADGE_SCALE = 0.58;
/** Smallest badge whose mark can be read (px). */
const BADGE_READABLE = 3.2;

/** The icon on a dot's shoulder: an amber "!" when it is shut for now, a grey "?" when
 *  nobody knows, a grey clock when you would get there too late. Too small to read, the amber stays as a speck, being rare and a
 *  colour of its own; hundreds of grey ones would only be grit. */
function drawBadge(ctx, x, y, radius, ring, kind) {
  if (kind !== 'paused' && radius < BADGE_READABLE) return;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = kind === 'paused' ? '#ff9500' : '#5b606b';
  ctx.fill();
  ctx.lineWidth = Math.min(1.5, radius * 0.3);
  ctx.strokeStyle = ring;
  ctx.stroke();
  if (radius < BADGE_READABLE) return;
  ctx.fillStyle = '#ffffff';
  if (kind === 'late') {
    // Hands only: the badge is the clock face.
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = radius * 0.25;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y - radius * 0.56);
    ctx.lineTo(x, y + radius * 0.06);
    ctx.lineTo(x + radius * 0.42, y + radius * 0.3);
    ctx.stroke();
    return;
  }
  if (kind === 'check') {
    // Drawn rather than typed: a font's "?" goes soft at this size.
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = radius * 0.27;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.arc(x, y - radius * 0.24, radius * 0.32, Math.PI * 1.05, Math.PI * 2.3);
    ctx.quadraticCurveTo(x, y + radius * 0.08, x, y + radius * 0.2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y + radius * 0.58, radius * 0.16, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.fillRect(x - radius * 0.13, y - radius * 0.58, radius * 0.26, radius * 0.68);
  ctx.fillRect(x - radius * 0.13, y + radius * 0.28, radius * 0.26, radius * 0.26);
}

function metersPerPixel(lat, z) {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;
}

/** How far out the user's position could be, in px; 0 if it does not say. */
function accuracyRadius({ accuracy, lat }, z) {
  return accuracy ? clamp(accuracy / metersPerPixel(lat, z), 10, 90) : 0;
}

const boxAround = ({ x, y }, reach) => ({ left: x - reach, right: x + reach, top: y - reach, bottom: y + reach });

/** The layer's own inks. In dark the ring is the map's ground rather than white: it
 *  still cuts each dot out of the one behind, without a thousand bright circles. */
const INKS = {
  light: {
    ring: '#ffffff',
    veil: '#f6f5f2',
    name: '#1c1c1e',
    quietName: '#6d6d74',
    plate: '255, 255, 255',
    leg: '60, 60, 67',
    selected: '#1c1c1e',
    rootFill: '#ffffff',
    rootStroke: 'rgba(60, 60, 67, 0.85)'
  },
  dark: {
    ring: '#16181c',
    veil: '#1b1d22',
    name: '#ffffff',
    quietName: '#a5a5ad',
    plate: '92, 96, 106',
    leg: '235, 235, 245',
    selected: '#ffffff',
    rootFill: '#16181c',
    rootStroke: 'rgba(235, 235, 245, 0.9)'
  }
};

/**
 * Raised markers in groups that do not touch each other, each with the box it is
 * drawn in. One picture per group: when the selection jumps across the screen, the dot
 * settling and the dot growing do not need everything between them redrawn.
 */
export function clusterRaised(markers, reach = RAISED_REACH) {
  const clusters = [];
  for (const marker of markers) {
    const { x, y, home } = marker;
    let merged = {
      markers: [marker],
      box: {
        left: Math.min(x, home.x) - reach,
        right: Math.max(x, home.x) + reach,
        top: Math.min(y, home.y) - reach,
        bottom: Math.max(y, home.y) + reach
      }
    };
    // Again from the start after each merge: the bigger box may reach another.
    for (let i = 0; i < clusters.length; ) {
      const { box, markers: others } = clusters[i];
      const apart =
        box.right <= merged.box.left || box.left >= merged.box.right || box.bottom <= merged.box.top || box.top >= merged.box.bottom;
      if (apart) {
        i += 1;
        continue;
      }
      merged = {
        markers: [...others, ...merged.markers],
        box: {
          left: Math.min(box.left, merged.box.left),
          right: Math.max(box.right, merged.box.right),
          top: Math.min(box.top, merged.box.top),
          bottom: Math.max(box.bottom, merged.box.bottom)
        }
      };
      clusters.splice(i, 1);
      i = 0;
    }
    clusters.push(merged);
  }
  return clusters;
}

/** Minutes: where the edge waits while no time is asked for. */
const EVERYWHERE = Infinity;

const RESTING = { x: 0, y: 0, open: 0, active: 0 };

export class MarkerRenderer {
  /**
   * @param {object} opts
   * @param {import('maplibre-gl').Map} opts.map
   * @param {HTMLElement} opts.host - element whose size defines the viewport
   * @param {() => {restaurants: any[], selected: any, userLocation: any, root?: any, dark?: boolean, eater38?: boolean, statuses?: Map<any, any>, within?: number | null, journeys?: Map<any, {minutes: number}> | null}} opts.read
   *   `statuses` maps a restaurant to its opening status; one that is missing is open.
   *   `root` is a tapped point on the rail network, pinned while its stations show
   * @param {(count: number) => void} [opts.onVisibleCount]
   */
  constructor({ map, host, read, onVisibleCount }) {
    this.map = map;
    this.host = host;
    this.read = read;
    this.onVisibleCount = onVisibleCount;
    this.spriteCache = new Map();
    this.lastVisible = [];
    /** The open fan: { anchor, members }, or null. */
    this.fan = null;
    this.fanInputs = null;
    this.settledZoom = 0; // zoom when the current selection was made
    /** id → where a dot is on its way to and from (see RESTING). */
    this.motion = new Map();
    /** How far the Eater 38 have grown to the size they are on their own, 0 to 1. */
    this.grown = 0;
    /** id → { side, alpha } of every name that is showing, coming or going. */
    this.names = new Map();
    this.nameSizes = new Map();
    /** Minutes away the edge of the travel time is now; at EVERYWHERE there is none. */
    this.edge = EVERYWHERE;
    /** …and where it is going: on its way to EVERYWHERE, just past the furthest dot in sight. */
    this.edgeGoal = EVERYWHERE;
    this.lastTick = 0;
    this.painter = null;
    /** What `paint` puts on the map, worked out by `prepare`, and what from. */
    this.scene = null;
    this.sceneInputs = [];
    /** The app's state for the length of a frame (see `view`). */
    this.frameView = null;
  }

  /** The app's state. Read once a frame rather than once a dot: there are thousands. */
  get view() {
    return this.frameView ?? this.read();
  }

  get inks() {
    return this.view.dark ? INKS.dark : INKS.light;
  }

  /** Put the dots on top of the map's current style. Call whenever a style loads:
   *  a new one arrives without them, and one that was patched may have put layers
   *  over them. */
  attach() {
    const { map } = this;
    if (!map) return;
    if (map.getLayer(LAYER_ID)) {
      map.moveLayer(LAYER_ID);
      return;
    }
    map.addLayer({
      id: LAYER_ID,
      type: 'custom',
      // Also runs after a lost context, when everything made in the old one is gone.
      onAdd: (_, gl) => (this.painter = new GlPainter(gl)),
      prerender: () => this.prepare(),
      render: () => this.paint()
    });
  }

  /** Ask for a frame. Not needed while the camera moves, since the map paints those
   *  anyway; but once more when it stops, to draw everything sharp. */
  schedule() {
    this.map?.triggerRepaint();
  }

  destroy() {
    this.fan = null;
    this.painter = null;
    this.map = null;
  }

  // ---- Fan ----------------------------------------------------------------------

  isFanOpen() {
    return !!this.fan;
  }

  /**
   * Bring the fan in line with the selection, the zoom and the filter. Cheap to
   * call when none of them changed.
   *
   * Choosing another dot inside an open fan leaves the fan alone: tapping through
   * the options must not reshuffle them. Once the zoom changes, a chosen dot that
   * has parted from the old anchor becomes the anchor itself.
   */
  updateFan() {
    if (!this.map) return;
    const { restaurants, selected, eater38 } = this.view;
    const zoom = this.map.getZoom();
    const radius = this.settledRadius(zoom);
    const last = this.fanInputs;
    const reselected = last?.selected !== selected;
    if (last && !reselected && last.zoom === zoom && last.restaurants === restaurants && last.eater38 === eater38) return;
    this.fanInputs = { restaurants, selected, zoom, eater38 };
    if (reselected) this.settledZoom = zoom;

    const wasOpen = this.fan;
    this.fan = null;
    if (!selected || !restaurants.includes(selected)) return;

    const seat = wasOpen?.members.find((m) => m.restaurant.id === selected.id);
    if (seat && restaurants.includes(wasOpen.anchor)) {
      if (reselected && last.zoom === zoom && last.restaurants === restaurants) {
        this.fan = wasOpen;
        return;
      }
      const zoomed = Math.abs(zoom - this.settledZoom) > 0.1;
      const anchor = wasOpen.anchor;
      if (!zoomed || layoutFan(anchor, [anchor, selected], zoom, { from: wasOpen, radius })) {
        const layout = layoutFan(anchor, restaurants, zoom, { keepId: selected.id, from: wasOpen, radius });
        if (layout) {
          this.fan = { anchor, ...layout };
          return;
        }
      }
    }
    const layout = layoutFan(selected, restaurants, zoom, { from: seat ? wasOpen : null, radius });
    if (layout) this.fan = { anchor: selected, ...layout };
  }

  /** Room `restaurant` will take up at `zoom` once selected, around its own
   *  position: its whole fan if it opens one, otherwise just the dot. */
  extentAt(restaurant, zoom) {
    const layout = layoutFan(restaurant, this.view.restaurants, zoom, { radius: this.settledRadius(zoom) });
    return fanExtent(layout?.members ?? [{ x: 0, y: 0 }], SELECTED_PAD);
  }

  /** Screen box of the selected dot, with its fan if one is open; null if nothing
   *  is selected. */
  selectionBox() {
    if (!this.map) return null;
    this.updateFan();
    const { selected } = this.view;
    if (!selected) return null;
    const origin = this.homePx(this.fan?.anchor ?? selected);
    const extent = fanExtent(this.fan?.members ?? [{ x: 0, y: 0 }], SELECTED_PAD);
    return {
      left: origin.x + extent.left,
      right: origin.x + extent.right,
      top: origin.y + extent.top,
      bottom: origin.y + extent.bottom
    };
  }

  // ---- Motion -------------------------------------------------------------------

  /** Where every displaced or selected dot should end up. */
  motionTargets() {
    const targets = new Map();
    const { selected } = this.view;
    if (this.fan) {
      for (const m of this.fan.members) {
        targets.set(m.restaurant.id, { ...RESTING, x: m.x - m.homeX, y: m.y - m.homeY, open: 1 });
      }
    }
    if (selected) targets.set(selected.id, { ...(targets.get(selected.id) ?? RESTING), active: 1 });
    return targets;
  }

  /** Advance every dot by `seconds`; true while anything is still moving. */
  step(seconds) {
    const targets = this.motionTargets();
    for (const id of targets.keys()) {
      if (!this.motion.has(id)) this.motion.set(id, { ...RESTING, vx: 0, vy: 0 });
    }
    const instant = globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    const fade = instant ? 1 : 1 - Math.exp(-FAN_FADE_RATE * seconds);
    const { speed, damping } = FAN_SPRING;
    let moving = false;
    const grown = this.view.eater38 ? 1 : 0;
    this.grown += (grown - this.grown) * fade;
    if (Math.abs(grown - this.grown) < 0.01) this.grown = grown;
    else moving = true;
    if (this.stepNames(fade)) moving = true;
    if (this.stepEdge(seconds, instant)) moving = true;
    for (const [id, dot] of this.motion) {
      const target = targets.get(id) ?? RESTING;
      if (instant) {
        dot.x = target.x;
        dot.y = target.y;
        dot.vx = dot.vy = 0;
      } else {
        // Small fixed steps keep the spring stable whatever the frame rate.
        for (let left = seconds; left > 1e-6; left -= 1 / 240) {
          const dt = Math.min(left, 1 / 240);
          dot.vx += (speed * speed * (target.x - dot.x) - 2 * damping * speed * dot.vx) * dt;
          dot.vy += (speed * speed * (target.y - dot.y) - 2 * damping * speed * dot.vy) * dt;
          dot.x += dot.vx * dt;
          dot.y += dot.vy * dt;
        }
      }
      for (const key of ['open', 'active']) dot[key] += (target[key] - dot[key]) * fade;

      const settled =
        Math.hypot(target.x - dot.x, target.y - dot.y) < 0.1 &&
        Math.hypot(dot.vx, dot.vy) < 2 &&
        ['open', 'active'].every((key) => Math.abs(target[key] - dot[key]) < 0.01);
      if (!settled) moving = true;
      else if (targets.has(id)) Object.assign(dot, target, { vx: 0, vy: 0 });
      else this.motion.delete(id);
    }
    return moving;
  }

  // ---- Names --------------------------------------------------------------------

  /** Bring every name nearer to where it should be; true while any is on its way. One
   *  that changes sides fades out on the old side first. */
  stepNames(fade) {
    const sides = this.nameSides();
    for (const id of sides.keys()) if (!this.names.has(id)) this.names.set(id, { side: sides.get(id), alpha: 0 });
    let moving = false;
    for (const [id, name] of this.names) {
      const side = sides.get(id);
      const target = side === name.side ? 1 : 0;
      name.alpha += (target - name.alpha) * fade;
      if (Math.abs(target - name.alpha) >= 0.01) {
        moving = true;
        continue;
      }
      name.alpha = target;
      if (target) continue;
      if (side) {
        name.side = side;
        moving = true;
      } else this.names.delete(id);
    }
    return moving;
  }

  /** id → side for the names there is room for: the selected restaurant's first, then
   *  those of the places that are open. A dot in a fan has none: they are too close. Nor
   *  does one too far off, which is only a speck. */
  nameSides() {
    const { restaurants, selected, eater38 } = this.view;
    if (!eater38) return new Map();
    const fanned = new Set(this.fan?.members.map((m) => m.restaurant.id));
    const rank = (r) => (r === selected ? -1 : closedRank(this.statusOf(r)));
    const dots = [...restaurants]
      .sort((a, b) => rank(a) - rank(b) || String(a.id).localeCompare(String(b.id)))
      .map((restaurant) => ({
        id: restaurant.id,
        ...this.homePx(restaurant),
        radius: this.nameReach(restaurant),
        ...(inEater38(restaurant) && !fanned.has(restaurant.id) && (restaurant === selected || !this.isFar(restaurant)) ? this.nameSize(restaurant) : {})
      }));
    return placeNames(dots, new Map([...this.names].map(([id, { side }]) => [id, side])));
  }

  /** How far a name starts from the middle of its dot. */
  nameReach(restaurant) {
    if (restaurant === this.view.selected) return SELECTED_MARKER_RADIUS + SELECTED_RING;
    return restRadius(this.lookOf(restaurant), this.settledRadius(this.map.getZoom()));
  }

  /** { lines, width, height } of a name, measured once. */
  nameSize(restaurant) {
    let size = this.nameSizes.get(restaurant.id);
    if (!size) {
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.font = NAME_FONT;
      const measure = (text) => ctx.measureText(text).width;
      const lines = wrapName(restaurant.nameCore || restaurant.name || '', measure);
      size = { lines, width: Math.max(...lines.map(measure)), height: lines.length * NAME_LINE };
      this.nameSizes.set(restaurant.id, size);
    }
    return size;
  }

  /** The names as they are now, for the painter. On whole pixels once the map is still,
   *  or the letters go soft. */
  nameItems(markers, still) {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const snap = (value) => (still ? Math.round(value * dpr) / dpr : value);
    const items = [];
    for (const { restaurant, x, y } of markers) {
      const name = this.names.get(restaurant.id);
      if (!name?.alpha) continue;
      const sprite = this.getName(restaurant, name.side);
      const { width, height } = this.nameSize(restaurant);
      const box = nameBox({ x, y, radius: this.nameReach(restaurant), width, height }, name.side);
      const left = snap(box.left - NAME_EDGE);
      const top = snap(box.top - NAME_EDGE);
      items.push({ sprite, x: left + sprite.size / 2, y: top + sprite.height / 2, alpha: name.alpha });
    }
    return items;
  }

  getName(restaurant, side) {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const { lines, width, height } = this.nameSize(restaurant);
    const align = lines.length === 1 || side === 'right' ? 'left' : side === 'left' ? 'right' : 'center';
    const quiet = this.statusOf(restaurant).faded;
    const key = `name-${restaurant.id}-${Boolean(this.view.dark)}-${align}-${quiet}-${dpr}`;
    const cached = this.spriteCache.get(key);
    if (cached) return cached;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil((width + NAME_EDGE * 2) * dpr);
    canvas.height = Math.ceil((height + NAME_EDGE * 2) * dpr);
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.font = NAME_FONT;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = NAME_EDGE * 2 - 1;
    ctx.strokeStyle = this.inks.veil;
    ctx.fillStyle = quiet ? this.inks.quietName : this.inks.name;
    const x = NAME_EDGE + { left: 0, center: width / 2, right: width }[align];
    for (const draw of ['strokeText', 'fillText']) lines.forEach((line, i) => ctx[draw](line, x, NAME_EDGE + (i + 0.5) * NAME_LINE));
    const sprite = { canvas, size: canvas.width / dpr, height: canvas.height / dpr };
    this.spriteCache.set(key, sprite);
    return sprite;
  }

  // ---- Drawing ------------------------------------------------------------------

  statusOf(restaurant) {
    return this.view.statuses?.get(restaurant) ?? OPEN;
  }

  lookOf(restaurant) {
    return lookOf(this.statusOf(restaurant), restaurant, this.view.anyTime);
  }

  /** Move the edge of the travel time towards the one asked for. True while it is still
   *  going. Out to everywhere, it has to pass over each dot in sight on the way, and back
   *  in it starts from the furthest of them, or the ones beyond it would change at once. */
  stepEdge(seconds, instant) {
    const within = this.view.within ?? null;
    if (within === null && this.edge === EVERYWHERE) return false;
    let furthest = 0;
    if (within === null || this.edge === EVERYWHERE) {
      for (const restaurant of this.lastVisible) {
        const minutes = this.view.journeys?.get(restaurant)?.minutes;
        if (minutes > furthest && minutes < Infinity) furthest = minutes;
      }
    }
    if (this.edge === EVERYWHERE) this.edge = Math.max(within, furthest + WITHIN_SWEEP_BAND);
    this.edgeGoal = within ?? Math.max(this.edge, furthest + WITHIN_SWEEP_BAND);
    const most = WITHIN_SWEEP_PACE * seconds;
    this.edge += clamp((this.edgeGoal - this.edge) * (1 - Math.exp(-WITHIN_SWEEP_RATE * seconds)), -most, most);
    if (!instant && Math.abs(this.edgeGoal - this.edge) >= 0.2) return true;
    this.edge = within ?? EVERYWHERE;
    return false;
  }

  /** Further off than the travel time asked for, if one is. */
  isFar(restaurant) {
    const { within, journeys } = this.view;
    return within != null && !(journeys?.get(restaurant)?.minutes <= within);
  }

  /** 1 for a place within the travel time asked for, 0 for one further off, and in
   *  between only while the edge is passing over it. */
  nearnessOf(restaurant) {
    if (this.edge === EVERYWHERE) return 1;
    const minutes = this.view.journeys?.get(restaurant)?.minutes ?? Infinity;
    const band = Math.min(WITHIN_SWEEP_BAND, Math.abs(this.edgeGoal - this.edge));
    return band ? clamp((this.edge - minutes) / band + 0.5, 0, 1) : Number(minutes <= this.edge);
  }

  /** Radius of a marker at rest, for what it says and how far off it is. */
  restRadiusOf(restaurant) {
    const radius = restRadius(this.lookOf(restaurant), this.radiusOf(restaurant));
    return lerp(Math.min(radius, Math.max(FAR_MIN_RADIUS, radius * FAR_SCALE)), radius, this.nearnessOf(restaurant));
  }

  /** Which layer a marker belongs on, bottom to top: 'far', 'gone', 'closed',
   *  'check', 'regular', 'listed' for any of the Eater 38, or 'raised' for one in a fan or
   *  selected. */
  layerOf({ restaurant, motion }) {
    if (motion && (motion.open > 0 || motion.active > 0)) return 'raised';
    if (this.nearnessOf(restaurant) < 0.5) return 'far';
    if (inEater38(restaurant)) return 'listed';
    const look = this.lookOf(restaurant);
    return { open: 'regular', paused: 'closed', late: 'check' }[look] ?? look;
  }

  /** Opacity of one of the Eater 38. They share a layer, so each brings its own. */
  listedOpacity(restaurant) {
    const { opacity } = LOOKS[this.lookOf(restaurant)];
    if (opacity === MARKER_LAYER_OPACITY) return 1;
    return lerp(opacity, opacity === CHECK_LAYER_OPACITY ? LIST_CHECK_OPACITY : LIST_CLOSED_OPACITY, this.grown);
  }

  /** Radius of an open dot at rest, once the switch to or from the Eater 38 is done. */
  settledRadius(zoom) {
    return markerRadius(zoom, this.view.eater38 ? LIST_RADIUS_STOPS : undefined);
  }

  /** …and as it is now. Only the 38 themselves ever change: going back, the other
   *  thousands arrive at their usual size. */
  radiusOf(restaurant) {
    const zoom = this.map.getZoom();
    const radius = markerRadius(zoom);
    return this.grown && inEater38(restaurant) ? lerp(radius, markerRadius(zoom, LIST_RADIUS_STOPS), this.grown) : radius;
  }

  /** A marker's own spot on screen, before any fan moves it. */
  homePx(restaurant) {
    const point = this.map.project([restaurant.lon, restaurant.lat]);
    const offset = stackOffset(restaurant, this.map.getZoom());
    return { x: point.x + offset.x, y: point.y + offset.y };
  }

  /** Every marker where it currently is on screen. Shared by drawing and hit
   *  testing, so what you press is always what you see. */
  placeMarkers() {
    const { restaurants } = this.view;
    return restaurants.map((restaurant) => {
      const home = this.homePx(restaurant);
      const motion = this.motion.get(restaurant.id) ?? null;
      return { restaurant, home, motion, x: home.x + (motion?.x ?? 0), y: home.y + (motion?.y ?? 0) };
    });
  }

  /** First half of a frame, before the map paints: move the dots on, and draw the
   *  ones at rest off screen. */
  prepare() {
    if (!this.map || !this.host || !this.painter) return;
    this.frameView = this.read();
    try {
      this.arrange();
    } finally {
      this.frameView = null;
    }
  }

  arrange() {
    const { map, host, painter } = this;
    const width = host.clientWidth;
    const height = host.clientHeight;
    if (!width || !height) {
      this.scene = null;
      return;
    }

    // The map also paints when no dot has changed, as its own tiles and labels fade
    // in: most frames, on a slow connection. What was drawn for the last one still holds.
    const { restaurants, statuses, selected, dark, eater38, within, journeys } = this.view;
    const { lng, lat } = map.getCenter();
    const camera = [map.getZoom(), lng, lat, map.getBearing(), map.getPitch()];
    const { drawingBufferWidth, drawingBufferHeight } = painter.gl;
    const screen = [painter, width, height, drawingBufferWidth, drawingBufferHeight, window.devicePixelRatio];
    const inputs = [...camera, ...screen, restaurants, statuses, selected, dark, eater38, within, journeys, eater38 && map.isMoving()];
    const same = inputs.every((input, i) => input === this.sceneInputs[i]);
    if (this.scene && same && !this.lastTick) return;
    this.sceneInputs = inputs;

    // Coming from rest there is no meaningful "time since the last frame".
    const now = performance.now();
    const seconds = this.lastTick ? Math.min(0.05, (now - this.lastTick) / 1000) : 1 / 60;
    this.updateFan();
    const moving = this.step(seconds);
    this.lastTick = moving ? now : 0;

    const onScreen = ({ x, y }) =>
      x >= -MARKER_PADDING && x <= width + MARKER_PADDING && y >= -MARKER_PADDING && y <= height + MARKER_PADDING;
    const markers = this.placeMarkers().filter((marker) => onScreen(marker.home) || onScreen(marker));
    this.lastVisible = markers.map((m) => m.restaurant);
    this.onVisibleCount?.(markers.filter((m) => !this.statusOf(m.restaurant).faded).length);
    // North first, so each dot overlaps the one behind it (up the screen) the
    // same way: a consistent scale pattern instead of arbitrary stacking.
    markers.sort((a, b) => a.y - b.y);

    const layers = { far: [], gone: [], closed: [], check: [], regular: [], listed: [], raised: [] };
    for (const marker of markers) layers[this.layerOf(marker)].push(marker);
    layers.listed.sort((a, b) => this.listedOpacity(a.restaurant) - this.listedOpacity(b.restaurant));

    // Each group off screen, to go on the map at one flat opacity, so overlapping
    // dots do not darken each other.
    painter.begin(width, height);
    const groups = [[...layers.far, ...layers.gone, ...layers.closed], layers.check, layers.regular, layers.listed].map((group) =>
      group.map((marker) => {
        const sprite = this.spriteOf(marker, this.restRadiusOf(marker.restaurant));
        return { sprite, x: marker.x, y: marker.y, alpha: 1 };
      })
    );
    groups.forEach((items, index) => {
      const listed = index === groups.length - 1;
      const own = listed ? items.map((item, i) => ({ ...item, alpha: this.listedOpacity(layers.listed[i].restaurant) })) : items;
      painter.prepareGroup(index, own, groups.slice(index + 1).flat());
    });
    painter.prepareGroup(groups.length, this.nameItems(markers, !map.isMoving()));

    this.scene = { width, height, clusters: clusterRaised(layers.raised) };
    if (moving) this.schedule();
  }

  /** Second half: everything onto the map, bottom to top. */
  paint() {
    if (!this.map || !this.painter || !this.scene) return;
    this.frameView = this.read();
    try {
      this.compose();
    } finally {
      this.frameView = null;
    }
  }

  compose() {
    const { map, painter, scene } = this;
    const { width, height, clusters } = scene;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const { userLocation, root, dark } = this.view;
    const theme = dark ? 'dark' : 'light';
    const settled = !map.isMoving();
    painter.begin(width, height);

    if (this.grown) painter.drawVeil(this.inks.veil, LIST_VEIL_OPACITY * this.grown);

    const keys = clusters.map((cluster) => `${theme}|${this.clusterKey(cluster)}`);
    clusters.forEach(({ markers, box }, i) => {
      // First, so it never dims a dot beside it.
      if (!markers.some(({ motion }) => motion.open)) return;
      painter.drawPatch(`plate-${i}`, { box, key: keys[i], paint: (ctx) => this.drawPlate(ctx, markers) }, dpr, settled);
    });
    ['closed', 'check', 'open'].forEach((look, index) => painter.drawGroup(index, LOOKS[look].opacity));
    painter.drawGroup(3, 1); // the Eater 38
    painter.drawGroup(4, 1); // the names

    if (userLocation && hasCoordinates(userLocation)) {
      const at = map.project([userLocation.lon, userLocation.lat]);
      const accuracy = accuracyRadius(userLocation, map.getZoom());
      const patch = {
        box: boxAround(at, Math.max(accuracy + 1, 24)),
        key: accuracy.toFixed(1),
        paint: (ctx) => this.drawUserLocation(ctx, at, accuracy)
      };
      painter.drawPatch('user', patch, dpr, settled);
    }
    if (root) {
      const at = map.project([root.lng, root.lat]);
      painter.drawPatch('root', { box: boxAround(at, 8), key: theme, paint: (ctx) => this.drawRoot(ctx, at) }, dpr, settled);
    }
    clusters.forEach(({ markers, box }, i) => {
      painter.drawPatch(`raised-${i}`, { box, key: keys[i], paint: (ctx) => this.drawRaised(ctx, markers) }, dpr, settled);
    });
  }

  /** Everything a cluster's picture depends on, apart from where on screen it is. */
  clusterKey({ markers, box }) {
    return markers
      .map(({ restaurant, x, y, home, motion }) => {
        const numbers = [x - box.left, y - box.top, home.x - box.left, home.y - box.top, motion.open, motion.active, this.restRadiusOf(restaurant)];
        return [restaurant.id, this.lookOf(restaurant), ...numbers.map((n) => n.toFixed(2))].join();
      })
      .join(';');
  }

  /** The fanned and selected dots, with their lines. */
  drawRaised(ctx, markers) {
    this.drawLegs(ctx, markers);
    const ordered = [...markers].sort((a, b) => a.motion.active - b.motion.active || a.y - b.y);
    for (const marker of ordered) {
      const { open, active } = marker.motion;
      const look = this.lookOf(marker.restaurant);
      const { fan: scale, opacity: rest } = LOOKS[look];
      // A closed one is smaller when selected too, but only half as much.
      const size = lerp(lerp(this.restRadiusOf(marker.restaurant), FAN_MARKER_RADIUS * scale, open), SELECTED_MARKER_RADIUS * lerp(1, scale, 0.5), active);
      if (active) {
        this.drawPointer(ctx, marker, size);
        this.drawHalo(ctx, marker, size);
      }
      ctx.globalAlpha = lerp(rest, 1, Math.max(open, active));
      const sprite = this.spriteOf(marker, size);
      ctx.drawImage(sprite.canvas, marker.x - sprite.size / 2, marker.y - sprite.size / 2, sprite.size, sprite.size);
    }
    ctx.globalAlpha = 1;
  }

  /** A pale plate joined up behind the fanned dots, so they read as one group laid
   *  over the map. One path, so its circles merge into a single even tone. */
  drawPlate(ctx, markers) {
    ctx.beginPath();
    for (const { x, y, motion } of markers) {
      if (!motion.open) continue;
      const radius = FAN_PLATE_RADIUS * motion.open;
      ctx.moveTo(x + radius, y);
      ctx.arc(x, y, radius, 0, Math.PI * 2);
    }
    ctx.fillStyle = `rgba(${this.inks.plate}, ${FAN_PLATE_OPACITY})`;
    ctx.fill();
  }

  /** A thin line from each displaced dot back to where the restaurant really is,
   *  under the dots. Fades out as the dot nears home, where it would only be a stub.
   *  The selected dot's is drawn by `drawPointer` instead. */
  drawLegs(ctx, markers) {
    const { leg } = this.inks;
    ctx.save();
    ctx.lineCap = 'round';
    for (const { restaurant, x, y, home, motion } of markers) {
      const strength = clamp((Math.hypot(motion.x, motion.y) - this.radiusOf(restaurant)) / 10, 0, 1) * motion.open * (1 - motion.active);
      if (!strength) continue;
      ctx.globalAlpha = strength;
      ctx.beginPath();
      ctx.moveTo(home.x, home.y);
      ctx.lineTo(x, y);
      ctx.strokeStyle = `rgba(${leg}, 0.45)`;
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(home.x, home.y, 2, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${leg}, 0.7)`;
      ctx.fill();
    }
    ctx.restore();
  }

  /** The selected dot's own line to its real spot, over every other dot, so that the
   *  one place you are asking about is never covered. */
  drawPointer(ctx, { restaurant, x, y, home, motion }, radius) {
    const length = Math.hypot(motion.x, motion.y);
    const edge = radius + SELECTED_RING;
    const strength = clamp((length - edge) / 6, 0, 1) * motion.open * motion.active;
    if (!strength) return;
    const { ring, selected } = this.inks;
    ctx.save();
    ctx.globalAlpha = strength;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(home.x, home.y);
    for (const [color, width] of [[ring, 3.5], [selected, 1.5]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    }
    for (const [color, size] of [[ring, 5.5], [selected, 4], [this.colorOf(restaurant), 2.5]]) {
      ctx.beginPath();
      ctx.arc(home.x, home.y, size, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
    ctx.restore();
  }

  /** The dark ring round the selected dot, with a pale edge to lift it off dark rail
   *  lines. The dot's own white ring fills the gap between. */
  drawHalo(ctx, { x, y, motion }, radius) {
    const { ring, selected } = this.inks;
    ctx.save();
    ctx.globalAlpha = motion.active;
    for (const [color, reach] of [[ring, SELECTED_RING], [selected, SELECTED_RING - 1], [ring, 1.5]]) {
      ctx.beginPath();
      ctx.arc(x, y, radius + reach * motion.active, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
    ctx.restore();
  }

  colorOf(restaurant) {
    return this.inkFor(restaurant.priceRange, this.statusOf(restaurant).faded);
  }

  inkFor(priceRange, faded) {
    const color = priceRange ? LIST_COLORS.ink : MARKER_COLOR;
    return faded ? halfGrey(color) : color;
  }

  /** The tapped point a docked stations strip is measured from. */
  drawRoot(ctx, { x, y }) {
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fillStyle = this.inks.rootFill;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = this.inks.rootStroke;
    ctx.stroke();
  }

  spriteOf({ restaurant, motion }, radius) {
    return this.getSprite(restaurant.priceRange, radius, this.lookOf(restaurant), Boolean(motion && motion.open > motion.active));
  }

  /** Sprites are cut at every fifth of a pixel: fine enough that a growing dot
   *  looks continuous, coarse enough that they are nearly always cached. */
  getSprite(priceRange, exactRadius, kind = 'open', washed = false) {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const step = Math.round(exactRadius * 5);
    const key = `${this.view.dark ? 'dark' : 'light'}-${priceRange || 'none'}-${step}-${dpr}-${kind}-${washed}`;
    const cached = this.spriteCache.get(key);
    if (cached) return cached;

    const radius = step / 5;
    const look = markerLook(radius);
    // Just enough margin for the ring and shadow. Zoomed out there are well over a
    // thousand of these per frame, and blank margin costs as much as ink.
    const badgeSize = ['paused', 'check', 'late'].includes(kind) ? radius * BADGE_SCALE : 0;
    const size = Math.max(radius + look.stroke / 2 + look.shadowBlur + look.shadowY + 1, radius * 0.7 + badgeSize + 1) * 2;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(size * dpr);
    canvas.height = Math.ceil(size * dpr);
    const ctx = canvas.getContext('2d');
    const center = size / 2;

    // Not plain `dpr`: the canvas is rounded up to whole pixels, and the sprite is
    // later drawn at exactly `size`.
    ctx.scale(canvas.width / size, canvas.height / size);
    const sprite = { canvas, size };
    this.spriteCache.set(key, sprite);
    if (kind === 'gone') {
      this.drawCross(ctx, center, radius, washed ? 0.5 : 1);
      return sprite;
    }
    if (look.shadowAlpha) {
      ctx.shadowColor = `rgba(20, 24, 30, ${look.shadowAlpha})`;
      ctx.shadowBlur = look.shadowBlur;
      ctx.shadowOffsetY = look.shadowY;
    }
    ctx.beginPath();
    ctx.arc(center, center, radius, 0, Math.PI * 2);
    const faded = kind === 'closed' || kind === 'paused';
    ctx.fillStyle = this.inkFor(priceRange, faded);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = look.stroke;
    ctx.strokeStyle = this.inks.ring;
    ctx.stroke();

    if (priceRange) {
      const gold = faded ? halfGrey(LIST_COLORS.gold) : LIST_COLORS.gold;
      // Inside the dot, so it is no bigger than its neighbours.
      const edge = Math.max(1, radius * 0.15);
      ctx.beginPath();
      ctx.arc(center, center, radius - edge / 2, 0, Math.PI * 2);
      ctx.lineWidth = edge;
      ctx.strokeStyle = gold;
      ctx.stroke();
      ctx.globalAlpha = look.label;
      ctx.fillStyle = gold;
      ctx.font = `800 ${PRICE_SIZES[priceRange] * radius}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(priceRange, center, center + 0.5);
    }

    // In a fan the dot has to stay solid, or its leg would show through it: wash it
    // out with the ground colour instead of making it transparent.
    if (washed && LOOKS[kind].wash) {
      ctx.globalAlpha = LOOKS[kind].wash;
      ctx.beginPath();
      ctx.arc(center, center, radius, 0, Math.PI * 2);
      ctx.fillStyle = this.inks.ring;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (badgeSize >= 1) drawBadge(ctx, center + radius * 0.7, center - radius * 0.7, badgeSize, this.inks.ring, kind);
    return sprite;
  }

  /** Shut for good. No disc behind it, only a pale edge: a pale disc is a station. */
  drawCross(ctx, center, radius, ink) {
    const arm = radius * 0.62;
    const width = Math.max(1.1, radius * 0.34);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(center - arm, center - arm);
    ctx.lineTo(center + arm, center + arm);
    ctx.moveTo(center + arm, center - arm);
    ctx.lineTo(center - arm, center + arm);
    for (const [color, w] of [[this.inks.ring, width + Math.min(2, radius * 0.5)], [`rgba(${this.inks.leg}, ${ink})`, width]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      ctx.stroke();
    }
  }

  drawUserLocation(ctx, { x, y }, accuracy) {
    ctx.save();
    if (accuracy) {
      ctx.beginPath();
      ctx.arc(x, y, accuracy, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(37, 99, 235, 0.16)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.28)';
      ctx.stroke();
    }
    ctx.shadowColor = 'rgba(27, 31, 28, 0.28)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 3;
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#2563eb';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();
  }

  // ---- Interaction ------------------------------------------------------------

  /** Non-mutating: the restaurant under a point (or null). A fanned dot is pressed
   *  where it has moved to. */
  hitTest(point, touch = false) {
    if (!this.map) return null;
    const extra = touch ? TOUCH_HIT_EXTRA : HIT_EXTRA;
    const { selected } = this.view;
    const candidates = [];
    for (const { restaurant, x, y } of this.placeMarkers()) {
      const distance = Math.hypot(point.x - x, point.y - y);
      const radius = restaurant.id === selected?.id ? 17 : 13;
      if (distance <= radius + extra) candidates.push({ restaurant, distance });
    }
    candidates.sort((a, b) => {
      const distanceDifference = a.distance - b.distance;
      if (Math.abs(distanceDifference) > 4) return distanceDifference;
      return (
        // The same order as they are drawn in.
        Math.round(this.nearnessOf(b.restaurant)) - Math.round(this.nearnessOf(a.restaurant)) ||
        markerPriority(b.restaurant) - markerPriority(a.restaurant) ||
        closedRank(this.statusOf(a.restaurant)) - closedRank(this.statusOf(b.restaurant)) ||
        distanceDifference ||
        String(a.restaurant.id).localeCompare(String(b.restaurant.id))
      );
    });
    return candidates[0]?.restaurant ?? this.nameUnder(point);
  }

  /** The restaurant whose name is under a point. */
  nameUnder(point) {
    if (!this.names.size) return null;
    for (const { restaurant, x, y } of this.placeMarkers()) {
      const name = this.names.get(restaurant.id);
      if (!name || name.alpha < 0.5) continue;
      const box = nameBox({ x, y, radius: this.nameReach(restaurant), ...this.nameSize(restaurant) }, name.side);
      if (point.x >= box.left && point.x <= box.right && point.y >= box.top - 4 && point.y <= box.bottom + 4) return restaurant;
    }
    return null;
  }

  /**
   * Resolve a tap/click into a selection. Returns:
   *  - { type: 'select', restaurant }  → open its details (its fan follows)
   *  - { type: 'lines' }               → show the rail/tube lines popup
   *
   * Clicking never zooms: a far-zoom tap just selects the nearest marker.
   */
  activate(point, { touch = false } = {}) {
    if (!this.map) return null;
    const restaurant = this.hitTest(point, touch);
    return restaurant ? { type: 'select', restaurant } : { type: 'lines' };
  }
}
