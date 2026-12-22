// Canvas marker overlay.
// - every marker white-ringed, drawn north to south so each ring cuts the dot
//   behind it (a pile reads as scales, not a darker blot), and the whole layer
//   composited at a flat MARKER_LAYER_OPACITY (0.8) so overlaps never darken
// - four looks, one per answer to "can I eat there?" (`lookOf`): solid = yes,
//   pale = nobody knows, small and faint = not then, a cross = shut for good. WHY
//   it is closed is for the details sheet: on the map it changes nothing.
// - the priced ("38 Best London") markers ON TOP of the regular ones
// - the selected marker drawn above everything, larger, in a dark ring of its own
// - selecting a marker in a stack fans the stack open (geometry in fan.js)
//
// Nothing here snaps. A dot's size follows the zoom continuously, and anything
// that differs from its resting state (pushed aside by a fan, grown by selection) is
// an entry in `motion` that eases towards its target.

import {
  CLOSED_LAYER_OPACITY,
  FAN_CLOSED_SCALE,
  FAN_EDGE_PAD,
  FAN_FADE_RATE,
  FAN_GONE_SCALE,
  FAN_MARKER_RADIUS,
  FAN_PAUSED_SCALE,
  FAN_PLATE_OPACITY,
  FAN_PLATE_RADIUS,
  FAN_SPRING,
  CLOSED_SCALE,
  GONE_SCALE,
  GONE_ZOOM,
  MARKER_LAYER_OPACITY,
  MARKER_PADDING,
  SELECTED_MARKER_RADIUS,
  SELECTED_RING,
  clamp,
  closedColor,
  hasCoordinates,
  markerColor,
  markerRadius
} from '../constants.js';
import { closedRank } from '../data.js';
import { fanExtent, layoutFan, stackOffset } from './fan.js';

function markerPriority(restaurant) {
  return restaurant?.priceRange ? 1 : 0;
}

const OPEN = { state: 'open', faded: false };

/** What a dot says: 'open', 'check' (hours unknown, or signs it may have closed),
 *  'closed' (for whatever reason) or 'gone' (for good). */
export function lookOf({ state, faded }, restaurant, anyTime = false) {
  if (state === 'gone') return 'gone';
  if (faded) return 'closed';
  return (state === 'unknown' && !anyTime) || restaurant?.mayHaveClosed ? 'check' : 'open';
}

const LOOK_SCALE = { open: 1, check: 1, closed: CLOSED_SCALE, gone: GONE_SCALE };

// Hit tolerance (px) added to a marker's radius. Coarse pointers (thumbs) get a
// much larger target than a mouse cursor.
const HIT_EXTRA = 8;
const TOUCH_HIT_EXTRA = 22;

/** Size in a fan, as a share of an open restaurant's. */
function fanScale({ state, faded }) {
  if (state === 'gone') return FAN_GONE_SCALE;
  if (state === 'paused') return FAN_PAUSED_SCALE;
  return faded ? FAN_CLOSED_SCALE : 1;
}

/** Room around the selected dot's centre: the dot, its rings, and a margin. */
const SELECTED_PAD = SELECTED_MARKER_RADIUS + SELECTED_RING + FAN_EDGE_PAD;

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

function metersPerPixel(lat, z) {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;
}

/** The overlay's own inks. In dark the ring is the map's ground rather than white: it
 *  still cuts each dot out of the one behind, without a thousand bright circles. */
const INKS = {
  light: {
    ring: '#ffffff',
    plate: '255, 255, 255',
    leg: '60, 60, 67',
    selected: '#1c1c1e',
    rootFill: '#ffffff',
    rootStroke: 'rgba(60, 60, 67, 0.85)'
  },
  dark: {
    ring: '#16181c',
    plate: '92, 96, 106',
    leg: '235, 235, 245',
    selected: '#ffffff',
    rootFill: '#16181c',
    rootStroke: 'rgba(235, 235, 245, 0.9)'
  }
};

const RESTING = { x: 0, y: 0, open: 0, active: 0 };

export class MarkerRenderer {
  /**
   * @param {object} opts
   * @param {import('maplibre-gl').Map} opts.map
   * @param {HTMLCanvasElement} opts.canvas
   * @param {HTMLElement} opts.host - element whose size defines the viewport
   * @param {() => {restaurants: any[], selected: any, userLocation: any, root?: any, dark?: boolean, statuses?: Map<any, any>}} opts.read
   *   `statuses` maps a restaurant to its opening status; one that is missing is open.
   *   `root` is a tapped point on the rail network, pinned while its stations show
   * @param {(count: number) => void} [opts.onVisibleCount]
   */
  constructor({ map, canvas, host, read, onVisibleCount }) {
    this.map = map;
    this.canvas = canvas;
    this.host = host;
    this.read = read;
    this.onVisibleCount = onVisibleCount;
    this.frame = 0;
    this.spriteCache = new Map();
    this.lastVisible = [];
    /** The open fan: { anchor, members }, or null. */
    this.fan = null;
    this.fanInputs = null;
    this.settledZoom = 0; // zoom when the current selection was made
    /** id → where a dot is on its way to and from (see RESTING). */
    this.motion = new Map();
    this.lastTick = 0;
  }

  get inks() {
    return this.read().dark ? INKS.dark : INKS.light;
  }

  schedule() {
    if (!this.canvas || !this.map || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  /** Draw a pending frame now. Called as the map finishes painting, so the dots
   *  move in the same frame as the streets under them instead of one behind. */
  flush() {
    if (!this.frame) return;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.draw();
  }

  destroy() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.fan = null;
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
    const { selected } = this.read();
    const restaurants = this.shown();
    const zoom = this.map.getZoom();
    const last = this.fanInputs;
    const reselected = last?.selected !== selected;
    if (last && !reselected && last.zoom === zoom && last.restaurants === restaurants) return;
    this.fanInputs = { restaurants, selected, zoom };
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
      if (!zoomed || layoutFan(anchor, [anchor, selected], zoom, { from: wasOpen })) {
        const layout = layoutFan(anchor, restaurants, zoom, { keepId: selected.id, from: wasOpen });
        if (layout) {
          this.fan = { anchor, ...layout };
          return;
        }
      }
    }
    const layout = layoutFan(selected, restaurants, zoom, { from: seat ? wasOpen : null });
    if (layout) this.fan = { anchor: selected, ...layout };
  }

  /** Room `restaurant` will take up at `zoom` once selected, around its own
   *  position: its whole fan if it opens one, otherwise just the dot. */
  extentAt(restaurant, zoom) {
    const layout = layoutFan(restaurant, this.shown(), zoom);
    return fanExtent(layout?.members ?? [{ x: 0, y: 0 }], SELECTED_PAD);
  }

  /** Screen box of the selected dot, with its fan if one is open; null if nothing
   *  is selected. */
  selectionBox() {
    if (!this.map) return null;
    this.updateFan();
    const { selected } = this.read();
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
    const { selected } = this.read();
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

  // ---- Drawing ------------------------------------------------------------------

  statusOf(restaurant) {
    return this.read().statuses?.get(restaurant) ?? OPEN;
  }

  lookOf(restaurant) {
    return lookOf(this.statusOf(restaurant), restaurant, this.read().anyTime);
  }

  /** The restaurants on the map: all but those shut for good, until you are close
   *  in. One you have searched for or selected always shows. The same array until
   *  something changes, because the fan is worked out again for a new one. */
  shown() {
    const { restaurants, statuses, selected, searching } = this.read();
    const all = searching || !statuses || this.map.getZoom() > GONE_ZOOM[0];
    const last = this.shownInputs;
    if (last && last.restaurants === restaurants && last.statuses === statuses && last.selected === selected && last.all === all) return this.shownList;
    this.shownInputs = { restaurants, statuses, selected, all };
    const list = all ? restaurants : restaurants.filter((r) => r === selected || this.lookOf(r) !== 'gone');
    if (!this.shownList || list.length !== this.shownList.length || list.some((r, i) => r !== this.shownList[i])) this.shownList = list;
    return this.shownList;
  }

  /** Which layer a marker belongs on, bottom to top: 'gone', 'closed', 'check',
   *  'regular', 'priced', or 'raised' for one in a fan or selected. */
  layerOf({ restaurant, motion }) {
    if (motion && (motion.open > 0 || motion.active > 0)) return 'raised';
    const look = this.lookOf(restaurant);
    if (look !== 'open') return look;
    return restaurant.priceRange ? 'priced' : 'regular';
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
    return this.shown().map((restaurant) => {
      const home = this.homePx(restaurant);
      const motion = this.motion.get(restaurant.id) ?? null;
      return { restaurant, home, motion, x: home.x + (motion?.x ?? 0), y: home.y + (motion?.y ?? 0) };
    });
  }

  draw() {
    const { map, canvas, host } = this;
    if (!map || !canvas || !host) return;
    const width = host.clientWidth;
    const height = host.clientHeight;
    if (!width || !height) return;

    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const targetWidth = Math.round(width * dpr);
    const targetHeight = Math.round(height * dpr);
    if (canvas.width !== targetWidth) canvas.width = targetWidth;
    if (canvas.height !== targetHeight) canvas.height = targetHeight;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // Coming from rest there is no meaningful "time since the last frame".
    const now = performance.now();
    const seconds = this.lastTick ? Math.min(0.05, (now - this.lastTick) / 1000) : 1 / 60;
    this.updateFan();
    const moving = this.step(seconds);
    this.lastTick = moving ? now : 0;

    const { userLocation, root } = this.read();
    const z = map.getZoom();
    const onScreen = ({ x, y }) =>
      x >= -MARKER_PADDING && x <= width + MARKER_PADDING && y >= -MARKER_PADDING && y <= height + MARKER_PADDING;
    const markers = this.placeMarkers().filter((marker) => onScreen(marker.home) || onScreen(marker));
    this.lastVisible = markers.map((m) => m.restaurant);
    this.onVisibleCount?.(markers.filter((m) => !this.statusOf(m.restaurant).faded).length);
    // North first, so each dot overlaps the one behind it (up the screen) the
    // same way: a consistent scale pattern instead of arbitrary stacking.
    markers.sort((a, b) => a.y - b.y);

    const layers = { gone: [], closed: [], check: [], regular: [], priced: [], raised: [] };
    for (const marker of markers) layers[this.layerOf(marker)].push(marker);
    const raisedMarkers = layers.raised;

    // Each group onto an offscreen layer, then that layer at one flat opacity, so
    // overlapping dots do not darken each other.
    if (!this.layerCanvas) this.layerCanvas = document.createElement('canvas');
    const layerCanvas = this.layerCanvas;
    if (layerCanvas.width !== targetWidth) layerCanvas.width = targetWidth;
    if (layerCanvas.height !== targetHeight) layerCanvas.height = targetHeight;
    const layerCtx = layerCanvas.getContext('2d');
    if (!layerCtx) return;
    const radius = markerRadius(z);
    this.drawPlate(ctx, raisedMarkers); // first, so it never dims a dot beside it
    const { searching } = this.read();
    const goneOpacity = MARKER_LAYER_OPACITY * (searching ? 1 : clamp((z - GONE_ZOOM[0]) / (GONE_ZOOM[1] - GONE_ZOOM[0]), 0, 1));
    for (const [group, opacity] of [
      [layers.gone, goneOpacity],
      [layers.closed, CLOSED_LAYER_OPACITY],
      [[...layers.check, ...layers.regular, ...layers.priced], MARKER_LAYER_OPACITY]
    ]) {
      if (!group.length) continue;
      layerCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      layerCtx.clearRect(0, 0, width, height);
      for (const marker of group) this.drawMarker(layerCtx, marker, radius * LOOK_SCALE[this.lookOf(marker.restaurant)]);
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.drawImage(layerCanvas, 0, 0, width, height);
      ctx.restore();
    }

    this.drawUserLocation(ctx, userLocation, z);
    if (root) this.drawRoot(ctx, map.project([root.lng, root.lat]));
    this.drawLegs(ctx, raisedMarkers, radius);
    raisedMarkers.sort((a, b) => a.motion.active - b.motion.active); // stable: still north to south
    for (const marker of raisedMarkers) {
      const { open, active } = marker.motion;
      const { faded, state } = this.statusOf(marker.restaurant);
      const look = this.lookOf(marker.restaurant);
      const rest = look === 'gone' ? goneOpacity : look === 'closed' ? CLOSED_LAYER_OPACITY : MARKER_LAYER_OPACITY;
      const restRadius = radius * LOOK_SCALE[look];
      const scale = fanScale({ state, faded });
      // A closed one is smaller when selected too, but only half as much.
      const size = lerp(lerp(restRadius, FAN_MARKER_RADIUS * scale, open), SELECTED_MARKER_RADIUS * lerp(1, scale, 0.5), active);
      if (active) {
        this.drawPointer(ctx, marker, size);
        this.drawHalo(ctx, marker, size);
      }
      ctx.globalAlpha = lerp(rest, 1, Math.max(open, active));
      this.drawMarker(ctx, marker, size);
    }
    ctx.globalAlpha = 1;

    if (moving) this.schedule();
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
  drawLegs(ctx, markers, radius) {
    const { leg } = this.inks;
    ctx.save();
    ctx.lineCap = 'round';
    for (const { x, y, home, motion } of markers) {
      const strength = clamp((Math.hypot(motion.x, motion.y) - radius) / 10, 0, 1) * motion.open * (1 - motion.active);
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
    const dark = Boolean(this.read().dark);
    const { priceRange } = restaurant;
    return this.statusOf(restaurant).faded ? closedColor(priceRange, dark) : markerColor(priceRange, dark);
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

  drawMarker(ctx, marker, radius) {
    const { restaurant, motion } = marker;
    const look = this.lookOf(restaurant);
    const sprite = this.getSprite(restaurant.priceRange, radius, {
      look,
      pale: look === 'closed' && Boolean(motion && motion.open > motion.active)
    });
    ctx.drawImage(sprite.canvas, marker.x - sprite.size / 2, marker.y - sprite.size / 2, sprite.size, sprite.size);
  }

  /** Sprites are cut at every fifth of a pixel: fine enough that a growing dot
   *  looks continuous, coarse enough that they are nearly always cached. */
  getSprite(priceRange, exactRadius, { look: kind = 'open', pale = false } = {}) {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const step = Math.round(exactRadius * 5);
    const dark = Boolean(this.read().dark);
    const key = `${dark ? 'dark' : 'light'}-${priceRange || 'none'}-${step}-${dpr}-${kind}-${pale}`;
    const cached = this.spriteCache.get(key);
    if (cached) return cached;

    const radius = step / 5;
    const look = markerLook(radius);
    // Just enough margin for the ring and shadow. Zoomed out there are well over a
    // thousand of these per frame, and blank margin costs as much as ink.
    const size = (radius + look.stroke / 2 + look.shadowBlur + look.shadowY + 1) * 2;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(size * dpr);
    canvas.height = Math.ceil(size * dpr);
    const ctx = canvas.getContext('2d');
    const center = size / 2;

    // Not plain `dpr`: the canvas is rounded up to whole pixels, and the sprite is
    // later drawn at exactly `size`.
    ctx.scale(canvas.width / size, canvas.height / size);
    if (look.shadowAlpha) {
      ctx.shadowColor = `rgba(20, 24, 30, ${look.shadowAlpha})`;
      ctx.shadowBlur = look.shadowBlur;
      ctx.shadowOffsetY = look.shadowY;
    }
    ctx.beginPath();
    ctx.arc(center, center, radius, 0, Math.PI * 2);
    const color = kind === 'open' || kind === 'check' ? markerColor(priceRange, dark) : closedColor(priceRange, dark);
    ctx.fillStyle = kind === 'gone' ? this.inks.ring : color;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = look.stroke;
    ctx.strokeStyle = this.inks.ring;
    ctx.stroke();
    if (kind === 'check') {
      // Washed out inside a thin outline. Never a white centre: that is a station.
      ctx.beginPath();
      ctx.arc(center, center, radius - look.stroke / 2 - Math.max(0.8, radius * 0.16), 0, Math.PI * 2);
      ctx.globalAlpha = 0.68;
      ctx.fillStyle = this.inks.ring;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    if (kind === 'gone') {
      const arm = radius * 0.5;
      ctx.beginPath();
      ctx.moveTo(center - arm, center - arm);
      ctx.lineTo(center + arm, center + arm);
      ctx.moveTo(center + arm, center - arm);
      ctx.lineTo(center - arm, center + arm);
      ctx.lineWidth = Math.max(1, radius * 0.28);
      ctx.lineCap = 'round';
      ctx.strokeStyle = `rgba(${this.inks.leg}, 0.75)`;
      ctx.stroke();
    }

    if (priceRange && look.label && kind !== 'gone') {
      const fontSize = (priceRange.length >= 4 ? 0.7 : 0.8) * Math.min(radius, 12);
      ctx.globalAlpha = look.label;
      ctx.fillStyle = kind === 'check' ? color : dark && priceRange === '$$$$' ? '#1c1c1e' : '#ffffff';
      ctx.font = `800 ${fontSize}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(priceRange, center, center + 0.5);
    }

    // In a fan the dot has to stay solid, or its leg would show through it: wash it
    // out with the ground colour instead of making it transparent.
    if (pale) {
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.arc(center, center, radius, 0, Math.PI * 2);
      ctx.fillStyle = this.inks.ring;
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    const sprite = { canvas, size };
    this.spriteCache.set(key, sprite);
    return sprite;
  }

  drawUserLocation(ctx, location, z) {
    if (!location || !hasCoordinates(location) || !this.map) return;
    const point = this.map.project([location.lon, location.lat]);
    const x = point.x;
    const y = point.y;

    const accuracyRadius = location.accuracy ? clamp(location.accuracy / metersPerPixel(location.lat, z), 10, 90) : 0;

    ctx.save();
    if (accuracyRadius) {
      ctx.beginPath();
      ctx.arc(x, y, accuracyRadius, 0, Math.PI * 2);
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
    const { selected } = this.read();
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
        closedRank(this.statusOf(a.restaurant)) - closedRank(this.statusOf(b.restaurant)) ||
        markerPriority(b.restaurant) - markerPriority(a.restaurant) ||
        distanceDifference ||
        String(a.restaurant.id).localeCompare(String(b.restaurant.id))
      );
    });
    return candidates[0]?.restaurant ?? null;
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
