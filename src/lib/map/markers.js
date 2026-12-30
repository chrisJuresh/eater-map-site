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
//
// All of this runs on every frame of a pan or a pinch, for thousands of dots, on a phone.
// So what holds for a while is kept in columns (`Dots`), where dots are is worked out
// with plain arithmetic (`flatCamera`), dots that look alike share one answer (`kinds`),
// a pan only shifts what is already on the graphics card (`arrange`), and the sizes a
// pinch goes through are drawn beforehand (`warm`).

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
import { TILE_SIZE, fanExtent, layoutFan, stackOffset, stackScale, worldOf, worldX, worldY } from './fan.js';
import { GlPainter, createSprite } from './glPainter.js';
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

const LOOK_NAMES = Object.keys(LOOKS);

/** The layers of dots at rest, bottom to top. The first three share a group. */
const LAYERS = ['far', 'gone', 'closed', 'check', 'regular', 'listed'];
const LISTED = LAYERS.indexOf('listed');
const LAYER_OF_LOOK = { open: 'regular', check: 'check', late: 'check', closed: 'closed', paused: 'closed', gone: 'gone' };

const restRadius = (look, radius) => (look === 'gone' ? Math.max(GONE_MIN_RADIUS, radius * GONE_SCALE) : radius * LOOKS[look].scale);

/** …and how big it is for how far off it is (see `nearnessOf`). */
const atNearness = (radius, nearness) => lerp(Math.min(radius, Math.max(FAR_MIN_RADIUS, radius * FAR_SCALE)), radius, nearness);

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

const same = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);

/** Two places a good way apart, to see from the map how it projects. */
const HERE = [-0.1, 51.5];
const THERE = [4.9, 47];
const HERE_AT = { x: worldX(HERE[0]), y: worldY(HERE[1]) };
const THERE_AT = { x: worldX(THERE[0]), y: worldY(THERE[1]) };

/** The map's camera as a scale and a shift, which put any spot in the world (0–1) on
 *  screen: `map.project` for the price of two of them. Null if the map is turned or
 *  tilted, when it is not that simple. */
export function flatCamera(map) {
  const scale = TILE_SIZE * 2 ** map.getZoom();
  const here = map.project(HERE);
  const there = map.project(THERE);
  const dx = (THERE_AT.x - HERE_AT.x) * scale;
  const dy = (THERE_AT.y - HERE_AT.y) * scale;
  const out = Math.hypot(there.x - here.x - dx, there.y - here.y - dy);
  if (!(out <= Math.hypot(dx, dy) * 1e-9)) return null;
  return { scale, x: here.x - HERE_AT.x * scale, y: here.y - HERE_AT.y * scale };
}

/**
 * A list of restaurants as columns of plain numbers, in the list's order: where each is in
 * the world and on screen, and which `kind` of dot it has. There are thousands of
 * restaurants but only a dozen or so kinds: all that a dot at rest can look like at any
 * one zoom.
 */
class Dots {
  constructor(restaurants) {
    const { length } = restaurants;
    this.restaurants = restaurants;
    this.length = length;
    this.world = worldOf(restaurants);
    this.offsetX = Float64Array.from(restaurants, (r) => r.offsetX || 0);
    this.offsetY = Float64Array.from(restaurants, (r) => r.offsetY || 0);
    /** Where each is on screen, before any fan moves it. */
    this.x = new Float64Array(length);
    this.y = new Float64Array(length);
    this.zoom = NaN;
    /** The camera they were last placed by. */
    this.camera = null;
    /** North to south, as they are drawn. */
    this.order = Int32Array.from(restaurants.keys()).sort((a, b) => this.world.y[a] - this.world.y[b] || a - b);
    this.sorted = false;
    /** 1 for the ones in a fan or selected, which are drawn on their own; 2 if in sight. */
    this.raised = new Uint8Array(length);
    this.kinds = [];
    this.kindOf = new Uint16Array(length);
    this.faded = new Uint8Array(length);
    this.minutes = null;
  }

  /** Put them on screen as `map` is now. */
  place(map) {
    const { restaurants, world, offsetX, offsetY, x, y } = this;
    const zoom = map.getZoom();
    const camera = flatCamera(map);
    const last = this.camera;
    if (camera && last && camera.scale === last.scale && camera.x === last.x && camera.y === last.y) return;
    // Panning keeps them in order. Zooming does not quite: the offset of those at one
    // address does not grow with the map.
    if (!camera || !last || zoom !== this.zoom) this.sorted = false;
    this.camera = camera;
    this.zoom = zoom;
    const spread = stackScale(zoom);
    if (camera) {
      const { scale, x: shiftX, y: shiftY } = camera;
      for (let i = 0; i < this.length; i++) {
        x[i] = world.x[i] * scale + shiftX + offsetX[i] * spread;
        y[i] = world.y[i] * scale + shiftY + offsetY[i] * spread;
      }
      return;
    }
    for (let i = 0; i < this.length; i++) {
      const point = map.project([restaurants[i].lon, restaurants[i].lat]);
      x[i] = point.x + offsetX[i] * spread;
      y[i] = point.y + offsetY[i] * spread;
    }
  }

  /** Bring `order` up to date. It is nearly right already, so each has only a step or two
   *  to go. Level ones stay in the list's order. */
  sort() {
    if (this.sorted) return;
    this.sorted = true;
    const { order, y } = this;
    for (let k = 1; k < order.length; k++) {
      const i = order[k];
      let j = k - 1;
      for (; j >= 0; j--) {
        const other = order[j];
        if (y[other] < y[i] || (y[other] === y[i] && other < i)) break;
        order[j + 1] = other;
      }
      order[j + 1] = i;
    }
  }

  /** Work out the kind of each, if that can have changed. */
  classify(statuses, anyTime) {
    if (this.kinds.length && this.statuses === statuses && this.anyTime === anyTime) return;
    this.statuses = statuses;
    this.anyTime = anyTime;
    this.kinds = [];
    const found = new Map();
    this.restaurants.forEach((restaurant, i) => {
      const status = statuses?.get(restaurant) ?? OPEN;
      const look = lookOf(status, restaurant, anyTime);
      const listed = inEater38(restaurant);
      const key = listed ? `${look} ${restaurant.priceRange}` : look;
      let index = found.get(key);
      if (index === undefined) {
        index = this.kinds.length;
        found.set(key, index);
        const layer = LAYERS.indexOf(restLayer(look, listed, 1));
        // The sprites are for the zoom now: within the travel time asked for, and further off.
        this.kinds.push({ look, listed, priceRange: restaurant.priceRange, layer, sprite: null, farSprite: null, opacity: 1 });
      }
      this.kindOf[i] = index;
      this.faded[i] = status.faded ? 1 : 0;
    });
    this.kindsKey = [...found.keys()].sort().join();
  }

  /** How many minutes away each is. */
  time(journeys) {
    if (this.minutes && this.journeys === journeys) return;
    this.journeys = journeys;
    this.minutes = Float64Array.from(this.restaurants, (r) => journeys?.get(r)?.minutes ?? Infinity);
  }

  indexOf(id) {
    this.indices ??= new Map(this.restaurants.map((r, i) => [r.id, i]));
    return this.indices.get(id);
  }
}

/** Which layer a dot at rest belongs on. */
function restLayer(look, listed, nearness) {
  if (nearness < 0.5) return 'far';
  return listed ? 'listed' : LAYER_OF_LOOK[look];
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

/** By where it is drawn, and in the list's order where level. */
const northFirst = (a, b) => a.y - b.y || a.index - b.index;

/** Dots are drawn at so many sizes to the pixel: fine enough that a growing dot looks
 *  continuous, coarse enough that they are nearly always there already. */
const STEPS = 5;

const hasBadge = (kind) => kind === 'paused' || kind === 'check' || kind === 'late';

/** How wide a dot's picture is: just enough margin for the ring and shadow. Zoomed out
 *  there are well over a thousand of these per frame, and blank margin costs as much as ink. */
function spriteSize(kind, radius, look = markerLook(radius)) {
  const badge = hasBadge(kind) ? radius * BADGE_SCALE : 0;
  return Math.max(radius + look.stroke / 2 + look.shadowBlur + look.shadowY + 1, radius * 0.7 + badge + 1) * 2;
}

/** Minutes: where the edge waits while no time is asked for. */
const EVERYWHERE = Infinity;

/** How far off screen dots are loaded (px), and so how far a pan goes before it has to
 *  load them again. */
const LOAD_MARGIN = 400;

/** The most pictures to keep of dots of one price, or of none. A long session needs only
 *  some hundreds. */
const SPRITES_MAX = 1500;
/** Of an idle moment, how much to leave free (ms); and how long to draw for where the
 *  browser does not say when it is idle. */
const WARM_SPARE = 3;
const WARM_SLICE = 6;
const WARM_AT_ONCE = 4;

const NO_SIDES = new Map();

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
    /** Pictures of dots and names, for one theme and screen (see `sheet`). */
    this.sheetNow = null;
    /** The columns of the restaurants on the map (see `dots`). */
    this.dotsNow = null;
    /** Columns to sort the dots into for the painter, used again and again (see `load`). */
    this.picked = null;
    this.seen = null;
    /** The dots as the painter has them: where the camera was, and which are in which group. */
    this.loaded = null;
    /** What is being drawn ahead (see `warm`). */
    this.warming = null;
    /** The restaurants on screen. A new array whenever they change. */
    this.lastVisible = [];
    /** The open fan: { anchor, members }, or null. */
    this.fan = null;
    this.fanInputs = null;
    this.settledZoom = 0; // zoom when the current selection was made
    /** id → where a dot is on its way to and from (see RESTING). */
    this.motion = new Map();
    /** How far the Eater 38 have grown to the size they are on their own, 0 to 1. */
    this.grown = 0;
    /** How far the first dots have faded in, 0 to 1. Only ever done once. */
    this.arrived = 0;
    /** id → { side, alpha } of every name that is showing, coming or going. */
    this.names = new Map();
    this.nameSizes = new Map();
    /** The last answer of `nameSides`, what from, and whether every name had come to rest. */
    this.sides = null;
    this.sidesInputs = [];
    this.namesStill = false;
    /** Minutes away the edge of the travel time is now; at EVERYWHERE there is none. */
    this.edge = EVERYWHERE;
    /** …and where it is going: on its way to EVERYWHERE, just past the furthest dot in sight. */
    this.edgeGoal = EVERYWHERE;
    this.lastTick = 0;
    this.calm = null; // whether the device asks for less motion
    this.painter = null;
    /** What `paint` puts on the map, worked out by `prepare`, and what from. */
    this.scene = null;
    this.sceneInputs = [];
    this.sceneAt = [];
    /** The app's state for the length of a frame (see `view`). */
    this.frameView = null;
  }

  /** The app's state. Read once a frame rather than once a dot: there are thousands. */
  get view() {
    return this.frameView ?? this.read();
  }

  /** Do something with the app's state read just once. */
  withView(run) {
    if (this.frameView) return run();
    this.frameView = this.read();
    try {
      return run();
    } finally {
      this.frameView = null;
    }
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
      onAdd: (_, gl) => {
        // Here and not in `onRemove`, which MapLibre skips when the whole style goes.
        this.painter?.destroy();
        this.painter = new GlPainter(gl);
      },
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
    this.stopWarming();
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
    this.calm ??= globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)');
    const instant = this.calm?.matches;
    const fade = instant ? 1 : 1 - Math.exp(-FAN_FADE_RATE * seconds);
    const { speed, damping } = FAN_SPRING;
    let moving = false;
    const grown = this.view.eater38 ? 1 : 0;
    this.grown += (grown - this.grown) * fade;
    if (Math.abs(grown - this.grown) < 0.01) this.grown = grown;
    else moving = true;
    if (this.arrived < 1 && this.view.restaurants.length) {
      this.arrived += (1 - this.arrived) * fade;
      if (this.arrived > 0.99) this.arrived = 1;
      else moving = true;
    }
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
    if (!sides.size && !this.names.size) {
      this.namesStill = true;
      return false;
    }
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
    this.namesStill = !moving;
    return moving;
  }

  /** id → side for the names there is room for: the selected restaurant's first, then
   *  those of the places that are open. A dot in a fan has none: they are too close. Nor
   *  does one too far off, which is only a speck. */
  nameSides() {
    const { restaurants, selected, eater38, statuses, anyTime, within, journeys } = this.view;
    if (!eater38) {
      this.sides = null;
      return NO_SIDES;
    }
    // Panning changes nothing, unless the map is turned or tilted, and a name at rest is
    // where this put it.
    const flat = this.dots().camera;
    const inputs = [restaurants, selected, statuses, anyTime, within, journeys, this.fan, this.map.getZoom()];
    if (flat && this.sides && this.namesStill && same(inputs, this.sidesInputs)) return this.sides;
    const fanned = new Set(this.fan?.members.map((m) => m.restaurant.id));
    const rank = (r) => (r === selected ? -1 : closedRank(this.statusOf(r)));
    const dots = this.placeMarkers()
      .sort(({ restaurant: a }, { restaurant: b }) => rank(a) - rank(b) || String(a.id).localeCompare(String(b.id)))
      .map(({ restaurant, home }) => ({
        id: restaurant.id,
        ...home,
        radius: this.nameReach(restaurant),
        ...(inEater38(restaurant) && !fanned.has(restaurant.id) && (restaurant === selected || !this.isFar(restaurant)) ? this.nameSize(restaurant) : {})
      }));
    this.sidesInputs = flat ? inputs : [];
    this.sides = placeNames(dots, new Map([...this.names].map(([id, { side }]) => [id, side])));
    return this.sides;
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
    const { dpr } = this.sheet;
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
    const { dpr, names } = this.sheet;
    const { lines, width, height } = this.nameSize(restaurant);
    const align = lines.length === 1 || side === 'right' ? 'left' : side === 'left' ? 'right' : 'center';
    const quiet = this.statusOf(restaurant).faded;
    const key = `${align}-${quiet}-${restaurant.id}`;
    const cached = names.get(key);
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
    const sprite = createSprite(canvas, canvas.width / dpr, canvas.height / dpr);
    names.set(key, sprite);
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
    return this.edge === EVERYWHERE ? 1 : this.nearnessAt(this.view.journeys?.get(restaurant)?.minutes ?? Infinity);
  }

  nearnessAt(minutes) {
    if (this.edge === EVERYWHERE) return 1;
    const band = Math.min(WITHIN_SWEEP_BAND, Math.abs(this.edgeGoal - this.edge));
    return band ? clamp((this.edge - minutes) / band + 0.5, 0, 1) : Number(minutes <= this.edge);
  }

  /** Radius of a marker at rest, for what it says and how far off it is. */
  restRadiusOf(restaurant) {
    return this.restRadiusAs(this.lookOf(restaurant), inEater38(restaurant), this.nearnessOf(restaurant));
  }

  restRadiusAs(look, listed, nearness) {
    return atNearness(restRadius(look, this.openRadius(listed)), nearness);
  }

  /** Which layer a marker belongs on, bottom to top: 'far', 'gone', 'closed',
   *  'check', 'regular', 'listed' for any of the Eater 38, or 'raised' for one in a fan or
   *  selected. */
  layerOf({ restaurant, motion }) {
    if (motion && (motion.open > 0 || motion.active > 0)) return 'raised';
    return restLayer(this.lookOf(restaurant), inEater38(restaurant), this.nearnessOf(restaurant));
  }

  /** Opacity of one of the Eater 38. They share a layer, so each brings its own. */
  listedOpacity(restaurant) {
    return this.listedOpacityAs(this.lookOf(restaurant));
  }

  listedOpacityAs(look) {
    const { opacity } = LOOKS[look];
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
    return this.openRadius(inEater38(restaurant));
  }

  openRadius(listed) {
    const zoom = this.map.getZoom();
    const radius = markerRadius(zoom);
    return this.grown && listed ? lerp(radius, markerRadius(zoom, LIST_RADIUS_STOPS), this.grown) : radius;
  }

  /** A marker's own spot on screen, before any fan moves it. */
  homePx(restaurant) {
    const point = this.map.project([restaurant.lon, restaurant.lat]);
    const offset = stackOffset(restaurant, this.map.getZoom());
    return { x: point.x + offset.x, y: point.y + offset.y };
  }

  /** The columns of the restaurants on the map, where the camera has them now. Shared by
   *  drawing and hit testing, so what you press is always what you see. */
  dots() {
    const { restaurants } = this.view;
    if (this.dotsNow?.restaurants !== restaurants) this.dotsNow = new Dots(restaurants);
    this.dotsNow.place(this.map);
    return this.dotsNow;
  }

  /** One of them, as `dots` has it, where it currently is on screen. */
  markerAt(dots, index, motion = this.motion.get(dots.restaurants[index].id) ?? null) {
    const home = { x: dots.x[index], y: dots.y[index] };
    return { restaurant: dots.restaurants[index], index, home, motion, x: home.x + (motion?.x ?? 0), y: home.y + (motion?.y ?? 0) };
  }

  /** Every marker where it currently is on screen. */
  placeMarkers() {
    const dots = this.dots();
    return dots.restaurants.map((_, index) => this.markerAt(dots, index));
  }

  /** The markers that `entries` (id → …) are about, leaving out any not on the map. */
  markersOf(dots, entries) {
    const markers = [];
    for (const id of entries.keys()) {
      const index = dots.indexOf(id);
      if (index !== undefined) markers.push(this.markerAt(dots, index));
    }
    return markers;
  }

  /** First half of a frame, before the map paints: move the dots on, and draw the
   *  ones at rest off screen. */
  prepare() {
    if (!this.map || !this.host || !this.painter) return;
    this.withView(() => this.arrange());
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
    const { restaurants, statuses, anyTime, selected, dark, eater38, within, journeys } = this.view;
    const { lng, lat } = map.getCenter();
    const { drawingBufferWidth, drawingBufferHeight } = painter.gl;
    const zoom = map.getZoom();
    const at = [lng, lat, eater38 && map.isMoving()];
    const inputs = [
      zoom, map.getBearing(), map.getPitch(),
      painter, width, height, drawingBufferWidth, drawingBufferHeight, window.devicePixelRatio,
      restaurants, statuses, anyTime, selected, dark, eater38, within, journeys
    ];
    const alike = same(inputs, this.sceneInputs);
    if (this.scene && alike && !this.lastTick && same(at, this.sceneAt)) {
      if (!map.isMoving()) this.warm(this.dotsNow);
      return;
    }
    this.sceneInputs = inputs;
    this.sceneAt = at;

    // Coming from rest there is no meaningful "time since the last frame".
    const now = performance.now();
    const seconds = this.lastTick ? Math.min(0.05, (now - this.lastTick) / 1000) : 1 / 60;
    // Nothing has changed since the last frame but where the map is…
    let panned = alike && !this.lastTick;
    this.updateFan();
    const moving = this.step(seconds);
    // …and nothing is about to.
    if (moving) panned = false;
    this.lastTick = moving ? now : 0;

    const dots = this.dots();
    dots.classify(statuses, anyTime);
    const inSight = ({ x, y }) =>
      x >= -MARKER_PADDING && x <= width + MARKER_PADDING && y >= -MARKER_PADDING && y <= height + MARKER_PADDING;
    const raised = this.markersOf(dots, this.motion).filter(({ motion }) => motion.open > 0 || motion.active > 0);
    const shown = raised.filter((marker) => inSight(marker.home) || inSight(marker));
    for (const { index } of raised) dots.raised[index] = 1;
    for (const { index } of shown) dots.raised[index] = 2;
    this.look(dots, width, height);

    painter.begin(width, height);
    const names = this.names.size
      ? this.nameItems(this.markersOf(dots, this.names).filter((marker) => inSight(marker.home) || inSight(marker)).sort(northFirst), !map.isMoving())
      : [];
    if (names.length) painter.seatAll(names.map(({ sprite }) => sprite));
    // On a pan the dots only shift, all together: the painter has them already, and some
    // way beyond the screen.
    const { loaded } = this;
    const shiftX = panned && dots.camera && loaded?.camera ? dots.camera.x - loaded.camera.x : Infinity;
    const shiftY = panned && dots.camera && loaded?.camera ? dots.camera.y - loaded.camera.y : Infinity;
    const slides = Math.abs(shiftX) <= LOAD_MARGIN && Math.abs(shiftY) <= LOAD_MARGIN && painter.holds(painter.dots);
    if (!slides) this.load(dots, width, height, names);
    const [x, y] = slides ? [shiftX, shiftY] : [0, 0];
    for (const { index } of raised) dots.raised[index] = 0;

    // Each group off screen, to go on the map at one flat opacity, so overlapping
    // dots do not darken each other.
    const { groups } = this.loaded;
    const { picked } = this;
    for (let i = 0; i < groups.length; i++) {
      const { from, to, above } = groups[i];
      // A group is as big as the screen, so it is worth knowing that none of it would show.
      let k = from;
      while (k < to && !inSight({ x: picked.x[k] + x, y: picked.y[k] + y })) k += 1;
      painter.prepareGroup(i, painter.dots, k < to ? from : to, to, above, x, y);
    }
    if (names.length) {
      const column = (key) => names.map((item) => item[key]);
      painter.load(painter.names, names.length, column('x'), column('y'), column('sprite'), column('alpha'));
    }
    painter.prepareGroup(groups.length, painter.names, 0, names.length);

    this.scene = { width, height, clusters: clusterRaised(shown.sort(northFirst)) };
    if (moving) this.schedule();
    else if (!map.isMoving()) this.warm(dots);
  }

  /** Note which dots are in sight, and count those that are open. */
  look({ restaurants, length, x, y, raised, faded }, width, height) {
    const right = width + MARKER_PADDING;
    const bottom = height + MARKER_PADDING;
    this.seen = this.seen?.length >= length ? this.seen : new Int32Array(length);
    const { seen, lastVisible } = this;
    let count = 0;
    let open = 0;
    let changed = false;
    for (let i = 0; i < length; i++) {
      const inSight = raised[i] ? raised[i] === 2 : x[i] >= -MARKER_PADDING && x[i] <= right && y[i] >= -MARKER_PADDING && y[i] <= bottom;
      if (!inSight) continue;
      if (lastVisible[count] !== restaurants[i]) changed = true;
      seen[count++] = i;
      if (!faded[i]) open += 1;
    }
    if (changed || count !== lastVisible.length) {
      const visible = new Array(count);
      for (let k = 0; k < count; k++) visible[k] = restaurants[seen[k]];
      this.lastVisible = visible;
    }
    this.onVisibleCount?.(open);
  }

  /** Send the dots at rest to the painter: layer by layer from the bottom, and north first
   *  in each, so each dot overlaps the one behind it (up the screen) the same way: a
   *  consistent scale pattern instead of arbitrary stacking. */
  load(dots, width, height, names) {
    const { painter } = this;
    const { x, y, order, raised, kinds, kindOf, length } = dots;
    const sweeping = this.edge !== EVERYWHERE;
    dots.sort();
    if (sweeping) dots.time(this.view.journeys);
    for (const kind of kinds) {
      kind.sprite = kind.farSprite = null;
      kind.opacity = kind.listed ? this.listedOpacityAs(kind.look) : 1;
    }

    // The Eater 38 go in twice: solid, to be cut out of what is below them, and as they
    // are drawn.
    if (!(this.picked?.index.length >= length)) {
      this.picked = {
        // north to south
        index: new Int32Array(length),
        layer: new Uint8Array(length),
        inOrder: [], // the sprite of each
        // layer by layer, as the painter gets them
        x: new Float64Array(2 * length),
        y: new Float64Array(2 * length),
        alpha: new Float32Array(2 * length),
        sprite: []
      };
    }
    const { picked } = this;
    const seats = names.map(({ sprite }) => sprite);
    const draw = (kind, nearness) => {
      const sprite = this.restSprite(kind, nearness);
      seats.push(sprite);
      return sprite;
    };
    const counts = new Int32Array(LAYERS.length + 1);
    const reach = MARKER_PADDING + LOAD_MARGIN;
    const right = width + reach;
    const bottom = height + reach;
    let count = 0;
    for (let k = 0; k < length; k++) {
      const i = order[k];
      if (raised[i] || !(x[i] >= -reach && x[i] <= right && y[i] >= -reach && y[i] <= bottom)) continue;
      const kind = kinds[kindOf[i]];
      const nearness = sweeping ? this.nearnessAt(dots.minutes[i]) : 1;
      const layer = nearness < 0.5 ? 0 : kind.layer;
      let sprite;
      if (nearness === 1) sprite = kind.sprite ??= draw(kind, 1);
      else if (nearness === 0) sprite = kind.farSprite ??= draw(kind, 0);
      else sprite = draw(kind, nearness);
      picked.index[count] = i;
      picked.layer[count] = layer;
      picked.inOrder[count++] = sprite;
      counts[layer + 1] += 1;
    }

    for (let layer = 1; layer < counts.length; layer++) counts[layer] += counts[layer - 1];
    const starts = Array.from(counts);
    const listed = [];
    for (let k = 0; k < count; k++) {
      const layer = picked.layer[k];
      const i = picked.index[k];
      if (layer === LISTED) {
        listed.push({ i, sprite: picked.inOrder[k], opacity: kinds[kindOf[i]].opacity });
        continue;
      }
      const at = counts[layer]++;
      picked.x[at] = x[i];
      picked.y[at] = y[i];
      picked.sprite[at] = picked.inOrder[k];
      picked.alpha[at] = 1;
    }
    listed.sort((a, b) => a.opacity - b.opacity);
    listed.forEach(({ i, sprite, opacity }, k) => {
      for (const at of [starts[LISTED] + k, count + k]) {
        picked.x[at] = x[i];
        picked.y[at] = y[i];
        picked.sprite[at] = sprite;
        picked.alpha[at] = at < count ? 1 : opacity;
      }
    });

    const total = count + listed.length;
    painter.seatAll(seats);
    painter.load(painter.dots, total, picked.x, picked.y, picked.sprite, picked.alpha);
    const [, , , check, regular, solid] = starts;
    this.loaded = {
      camera: dots.camera,
      groups: [
        { from: 0, to: check, above: count },
        { from: check, to: regular, above: count },
        { from: regular, to: solid, above: count },
        { from: count, to: total, above: total }
      ]
    };
  }

  /** The picture of a kind of dot at rest. */
  restSprite({ look, listed, priceRange }, nearness) {
    return this.getSprite(priceRange, this.restRadiusAs(look, listed, nearness), look);
  }

  // ---- Drawing ahead ------------------------------------------------------------

  /**
   * Draw every size a pinch could need while nothing is moving, a few in each idle moment.
   * A dot takes 2D canvas calls and a shadow to draw, and each fifth of a pixel is a new
   * one: too slow for the middle of a gesture.
   */
  warm(dots) {
    const { eater38, within } = this.view;
    const { painter, sheet, warming } = this;
    const key = [painter, sheet, dots.kindsKey, Boolean(eater38), within != null];
    // A pinch that filled the atlas emptied it of what was put there.
    const holds = !warming?.done || warming.atlas === painter.atlas.sheet || !painter.fits(warming.area);
    if (warming && holds && same(key, warming.key)) return;
    this.stopWarming();
    this.warming = { key, dots, wanted: null, area: 0, queue: null, done: false, atlas: null, cancel: null };
    this.warmSoon();
  }

  /** Every size of every kind of dot, the furthest from the size on screen first. */
  planWarming(warming) {
    const { eater38, within } = this.view;
    const wanted = new Map();
    for (const { look, listed, priceRange } of warming.dots.kinds) {
      const stops = eater38 && listed ? LIST_RADIUS_STOPS : undefined;
      for (const nearness of within == null ? [1] : [1, 0]) {
        const size = (open) => atNearness(restRadius(look, open), nearness);
        const now = size(this.openRadius(listed));
        const last = Math.round(size(markerRadius(Infinity, stops)) * STEPS);
        for (let step = Math.round(size(markerRadius(-Infinity, stops)) * STEPS); step <= last; step++) {
          const key = `${look} ${priceRange || ''} ${step}`;
          if (wanted.has(key)) continue;
          const radius = step / STEPS;
          wanted.set(key, { look, priceRange, radius, off: Math.abs(radius - now) });
          warming.area += (Math.ceil(spriteSize(look, radius) * this.sheet.dpr) + 1) ** 2;
        }
      }
    }
    warming.wanted = [...wanted.values()].sort((a, b) => b.off - a.off);
    warming.queue = [...warming.wanted];
  }

  warmSoon() {
    const { warming } = this;
    if (globalThis.requestIdleCallback) {
      const id = requestIdleCallback((deadline) => this.warmSome(() => deadline.timeRemaining() > WARM_SPARE));
      warming.cancel = () => cancelIdleCallback(id);
    } else {
      const id = setTimeout(() => {
        const end = performance.now() + WARM_SLICE;
        this.warmSome(() => performance.now() < end);
      }, 50);
      warming.cancel = () => clearTimeout(id);
    }
  }

  warmSome(more) {
    const { warming, map, painter } = this;
    if (!warming || !map || !painter) return;
    warming.cancel = null;
    this.withView(() => {
      // Another time: `arrange` asks again when the map comes to rest.
      if (map.isMoving() || this.lastTick || this.sheet !== warming.key[1]) {
        this.warming = null;
        return;
      }
      if (!warming.queue) this.planWarming(warming);
      while (warming.queue.length && more()) {
        const few = warming.queue.splice(-WARM_AT_ONCE).map(({ look, priceRange, radius }) => this.getSprite(priceRange, radius, look));
        if (painter.seatAhead(few, warming.area)) warming.queue = [...warming.wanted];
      }
      if (warming.queue.length) {
        this.warmSoon();
        return;
      }
      warming.done = true;
      warming.atlas = painter.atlas.sheet;
      warming.wanted = warming.dots = null;
    });
  }

  stopWarming() {
    this.warming?.cancel?.();
    this.warming = null;
  }

  /** Second half: everything onto the map, bottom to top. */
  paint() {
    if (!this.map || !this.painter || !this.scene) return;
    this.withView(() => this.compose());
  }

  compose() {
    const { map, painter, scene } = this;
    const { width, height, clusters } = scene;
    const { dpr } = this.sheet;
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
    ['closed', 'check', 'open'].forEach((look, index) => painter.drawGroup(index, LOOKS[look].opacity * this.arrived));
    painter.drawGroup(3, this.arrived); // the Eater 38
    painter.drawGroup(4, this.arrived); // the names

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

  /** The pictures drawn for this theme and screen. Those for another are let go. */
  get sheet() {
    const dark = Boolean(this.view.dark);
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    if (this.sheetNow?.dark !== dark || this.sheetNow.dpr !== dpr) this.sheetNow = { dark, dpr, dots: new Map(), names: new Map() };
    return this.sheetNow;
  }

  getSprite(priceRange, exactRadius, kind = 'open', washed = false) {
    const { dpr, dots } = this.sheet;
    const step = Math.round(exactRadius * STEPS);
    // Its price, then a number for the rest: this is asked for every kind of dot on every frame.
    let priced = dots.get(priceRange || '');
    if (!priced) dots.set(priceRange || '', (priced = new Map()));
    const key = (step * LOOK_NAMES.length + LOOK_NAMES.indexOf(kind)) * 2 + Number(washed);
    const cached = priced.get(key);
    if (cached) return cached;
    if (priced.size > SPRITES_MAX) priced.clear();

    const radius = step / STEPS;
    const look = markerLook(radius);
    const badgeSize = hasBadge(kind) ? radius * BADGE_SCALE : 0;
    const size = spriteSize(kind, radius, look);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(size * dpr);
    canvas.height = Math.ceil(size * dpr);
    const ctx = canvas.getContext('2d');
    const center = size / 2;

    // Not plain `dpr`: the canvas is rounded up to whole pixels, and the sprite is
    // later drawn at exactly `size`.
    ctx.scale(canvas.width / size, canvas.height / size);
    const sprite = createSprite(canvas, size);
    priced.set(key, sprite);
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
    return this.withView(() => this.dotUnder(point, touch) ?? this.nameUnder(point));
  }

  dotUnder(point, touch) {
    const extra = touch ? TOUCH_HIT_EXTRA : HIT_EXTRA;
    const { selected } = this.view;
    const dots = this.dots();
    const candidates = [];
    const consider = ({ restaurant, index, x, y }) => {
      const distance = Math.hypot(point.x - x, point.y - y);
      const radius = restaurant.id === selected?.id ? 17 : 13;
      if (distance <= radius + extra) candidates.push({ restaurant, index, distance });
    };
    // This runs whenever the mouse moves, so most are ruled out by a glance.
    const reach = 17 + extra;
    for (let i = 0; i < dots.length; i++) {
      if (Math.abs(dots.x[i] - point.x) > reach || Math.abs(dots.y[i] - point.y) > reach) continue;
      if (!this.motion.has(dots.restaurants[i].id)) consider(this.markerAt(dots, i, null));
    }
    if (this.motion.size) {
      this.markersOf(dots, this.motion).forEach(consider);
      candidates.sort((a, b) => a.index - b.index); // near ties go by the order they come in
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
    return candidates[0]?.restaurant ?? null;
  }

  /** The restaurant whose name is under a point. */
  nameUnder(point) {
    if (!this.names.size) return null;
    const markers = this.markersOf(this.dots(), this.names).sort((a, b) => a.index - b.index);
    for (const { restaurant, x, y } of markers) {
      const name = this.names.get(restaurant.id);
      if (name.alpha < 0.5) continue;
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
