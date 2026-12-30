// Every tuned constant in one place. These values were hand-calibrated with the
// user across many sessions — do not "tidy" them without a visual check.

// ---- Camera / zoom -----------------------------------------------------------
export const MAX_ZOOM = 18;
export const MIN_ZOOM_ONLINE = 2;
export const MIN_ZOOM_OFFLINE_FLOOR = 4;
export const LOCATION_ZOOM = 14;
export const SEARCH_ZOOM = 15;
/** Zoom where coarse GB tiles hand off to the detailed tiles (London and restaurant areas). */
export const BASEMAP_HANDOFF_ZOOM = 9;
export const HOME_VIEW_PADDING = 32;
export const HOME_MAX_ZOOM = 11;
/** The 820px CSS breakpoint in JS: below it the chrome stacks OVER the map
 *  (search dropdown on top, details as a bottom sheet) instead of beside it. */
export const MOBILE_LAYOUT_MAX_WIDTH = 820;
/** Gap between the chrome above (search dropdown, else the top bar) and a
 *  jumped-to restaurant. Centring the marker buries it — and the stations popup
 *  hanging off it — under the mobile sheet, so a jump lands it just below the
 *  panel it came from: results, restaurant, stations, details, top to bottom. */
export const JUMP_MARKER_TOP_GAP = 26;

// ---- Search / lists ----------------------------------------------------------
export const SEARCH_LIMIT = 80;
export const IN_VIEW_LIST_LIMIT = 120;
export const DESCRIPTION_VISIBLE_LINES = 4;
export const MOBILE_SEARCH_VISIBLE_RESULTS = 4;

// ---- External apps -----------------------------------------------------------
export const CITYMAPPER_ANDROID_PACKAGE = 'com.citymapper.app.release';
export const CITYMAPPER_ANDROID_STORE_URL = `https://play.google.com/store/apps/details?id=${CITYMAPPER_ANDROID_PACKAGE}`;

// ---- Online basemap ----------------------------------------------------------
// This key is domain-restricted (CORS-locked to *.chrisj.uk), so it is safe to
// ship in the client bundle — it only works from our own origins. Override via
// VITE_PROTOMAPS_KEY in .env / Vercel to rotate.
export const PROTOMAPS_KEY = import.meta.env.VITE_PROTOMAPS_KEY || 'db63a88f9891fd92';
export const ONLINE_TILE_URL = PROTOMAPS_KEY
  ? `https://api.protomaps.com/tiles/v4/{z}/{x}/{y}.mvt?key=${PROTOMAPS_KEY}`
  : '';

// ---- Geography ---------------------------------------------------------------
/** Offline pan limit (GB + margin): zoom out to the whole country, no empty void. */
export const OFFLINE_MAX_BOUNDS = [
  [-8.5, 48.6],
  [4.5, 57.6]
];
/** Data extent used to compute the offline min zoom so every restaurant fits. */
export const GB_FIT_BOUNDS = [
  [-5.55, 50.08],
  [1.4, 55.97]
];
export const LONDON_BOUNDS = {
  minLat: 51.2868,
  maxLat: 51.6919,
  minLon: -0.5103,
  maxLon: 0.334
};
/** Charing Cross — the traditional centre of London, used to sort the entries list. */
export const CENTRAL_LONDON = { lat: 51.5074, lon: -0.1278 };

// ---- Stations popup ----------------------------------------------------------
/** Half-size of the box queried for rail lines under a tap/cursor (screen px).
 *  Only decides WHETHER a tap on the bare map opens the popup — what it lists is
 *  worked out from the root point, not from this hit. */
export const LINES_HIT_PX = 6;
/** Desktop hover: how long the cursor has to rest on rail before the stations
 *  open there. Long enough that crossing the map opens nothing. */
export const HOVER_REST_MS = 120;
/** …how long they stay once it has left, so a slip off a thin line costs nothing. */
export const HOVER_LINGER_MS = 220;
/** …and how far it can wander from where they opened before they are out of date. */
export const HOVER_HOLD_PX = 24;
/** The stations pane fades between places rather than jumping. */
export const POPUP_FADE_MS = 130;
/** The walk the popup covers: every station you could reach on foot in this long. */
export const WALK_MINUTES_MAX = 20;
/** Unhurried pace, ~4.8 km/h. */
export const WALK_METRES_PER_MINUTE = 80;
/** Streets are not crow-flies. Straight-line distance × this ≈ the walk:
 *  checked against TfL's walking routes (docs/ARCHITECTURE.md). */
export const WALK_ROUTE_FACTOR = 1.3;
/** Central London has ~14 stations inside the radius — list the nearest few. */
export const STATION_LIST_MAX = 6;
// How far the list reaches, given the walk to the NEAREST station: the closer
// that first station, the less a long walk is worth against it. First band whose
// `under` the nearest walk falls below wins, so keep them in ascending order and
// leave the last one open-ended. A band caps the walk either absolutely
// (`ceiling`) or relative to the nearest station (`delta`).
export const STATION_REACH_BANDS = [
  { under: 5, delta: 5 }, // nearest 4 min → nothing over 9
  { under: 10, ceiling: 15 }, // nearest 6 min → nothing over 15
  { under: Infinity, delta: 6 } // nearest 12 min → nothing over 18
];
/** But always reach at least this far: a station on the doorstep should not
 *  hide one a few minutes on, only a genuinely long walk. */
export const STATION_MINUTES_FLOOR = 9;
/** Mobile: the stations sit in a strip docked above the details sheet, where they
 *  cannot cover a dot. Fixed height, so the free band is known before it draws. */
export const STATION_DOCK_HEIGHT = 54;
export const STATION_DOCK_GAP = 8;
/** No strip unless this much map is still free above it (search results open over
 *  the sheet leave very little). */
export const STATION_DOCK_MIN_BAND = 110;
/** Keep the popup this far inside the free band's edges once measured. */
export const POPUP_EDGE_PAD = 10;
/** Gap between the popup and the dot (or fan) it belongs to. */
export const POPUP_GAP = 14;
/** Height of the bottom row of map controls, with its margin. */
export const BOTTOM_CONTROLS = 60;

// ---- Opening hours -------------------------------------------------------------
/** Arriving with less than this left before closing is arriving too late to eat. */
export const LAST_ENTRY_MINUTES = 30;
/** Arriving this long before it opens is near enough to count as open. */
export const EARLY_ENTRY_MINUTES = 15;
/** By bus, on top of the ride and the wait (journey.js), and the longest wait counted. */
export const BUS_BOARD_MINUTES = 1;
export const BUS_WAIT_MAX_MINUTES = 18;
/** By rail, on top of the ride and the wait: street to platform, platform to
 *  platform, and platform to street. No wait is longer than the last of these,
 *  because for a train that rare you would look it up first. */
export const RAIL_BOARD_MINUTES = 3;
export const RAIL_CHANGE_MINUTES = 4;
export const RAIL_EXIT_MINUTES = 6;
export const RAIL_WAIT_MAX_MINUTES = 6;
/** Outside London, where there is no rail graph: getting going, then minutes per
 *  straight-line km by whatever public transport there is. */
export const ROUGH_BASE_MINUTES = 10;
export const ROUGH_MINUTES_PER_KM = 3.5;
/** From further out a fast train does most of it, so each km costs less than the last:
 *  these minutes, then this many times the square root of the km, once that is quicker. */
export const ROUGH_FAR_BASE_MINUTES = 20;
export const ROUGH_FAR_MINUTES_PER_ROOT_KM = 10;
/** Further away than this and you are planning, not setting off: whether a place is open
 *  goes by the time now. How long it takes is shown however far it is. */
export const TRAVEL_IGNORE_MINUTES = 120;

// ---- Within a travel time --------------------------------------------------------
/** Minutes: where the dial starts and ends, its step, and what it opens on. */
export const WITHIN_MIN = 10;
export const WITHIN_MAX = 90;
export const WITHIN_STEP = 5;
export const WITHIN_START = 30;
/** Further than that, a dot keeps its colour but is only a speck, on the lowest layer:
 *  smaller than a closed one, which is grey, so the two are not taken for each other. */
export const FAR_SCALE = 0.5;
export const FAR_MIN_RADIUS = 2;
/** How quickly the edge moves to a new time (per second), and how many minutes wide the
 *  band of half-sized dots along it is while it does. */
export const WITHIN_SWEEP_RATE = 7;
/** …and the most minutes it covers in a second, so that a long way is a wave and not a pop. */
export const WITHIN_SWEEP_PACE = 140;
export const WITHIN_SWEEP_BAND = 12;

// ---- Canvas markers ----------------------------------------------------------
export const MARKER_PADDING = 48;
/** Flat opacity over the whole marker layer (the selected marker stays opaque).
 *  Composited as one layer, so a pile of dots is no darker than one. */
export const MARKER_LAYER_OPACITY = 0.8;
/** Restaurants you would find closed: their own layer, under every open one, at
 *  this opacity and half their colour. */
export const CLOSED_LAYER_OPACITY = 0.4;
export const CLOSED_SCALE = 0.8;
/** Hours unknown, or it may have closed: between the two, so it never outshines a
 *  place that is known to be open. */
export const CHECK_LAYER_OPACITY = 0.55;
export const CHECK_SCALE = 0.9;
/** Shut for good is a small cross rather than a dot, never smaller than this (px). */
export const GONE_SCALE = 0.5;
export const GONE_MIN_RADIUS = 2.6;
/** Dot radius by zoom, interpolated between these stops so a dot grows and
 *  shrinks with the pinch. It used to step at zoom 12 and 14, which snapped every
 *  dot on the map to a new size mid-gesture. */
export const MARKER_RADIUS_STOPS = [
  [11, 3.6],
  [13, 6.4],
  [15, 10]
];
/** The same for the Eater 38 shown on their own: so few that they can be big enough to
 *  find from across the city. Never bigger than a fanned dot, which they become. */
export const LIST_RADIUS_STOPS = [
  [11, 10],
  [15, 11.5]
];
/** How far the map fades back behind them. */
export const LIST_VEIL_OPACITY = 0.55;
/** Opacity of those that are closed, or whose hours are unknown, then: over a faded map
 *  they can be plainer than usual and still be the quieter ones. */
export const LIST_CLOSED_OPACITY = 0.5;
export const LIST_CHECK_OPACITY = 0.75;
export const SELECTED_MARKER_RADIUS = 14;
/** How far the selected dot's rings reach beyond its radius: its white one, then a
 *  dark one that no other dot has. */
export const SELECTED_RING = 5;

// ---- Fan (opening a stack of overlapping markers) -----------------------------
// Selecting a dot that overlaps others pushes its neighbours apart until each can
// be pressed. See map/fan.js for how, and docs/ARCHITECTURE.md for why.
/** Another dot's centre within the two dots' own radii plus this many px of the
 *  selected one opens a fan. */
export const FAN_OPEN_SLACK = 6;
/** Centre-to-centre spacing inside a fan. Taps go to the nearest dot, so this is
 *  also the width of each dot's touch target. */
export const FAN_GAP = 40;
/** A dot whose edge is this close to a fanned one's centre would be sat on, so it
 *  joins the fan. */
export const FAN_CLEARANCE = 20;
// ▼▼▼ A pile that needs more seats than this is too crowded for a fan: it stays
// shut until you zoom in. This, and not the zoom, is what decides. ▼▼▼
export const FAN_MAX = 14;
// ▲▲▲
/** An open fan survives this many more, so pinching about the limit does not flap
 *  it open and shut. */
export const FAN_MAX_SLACK = 4;
export const FAN_MARKER_RADIUS = 11.5;
/** In a fan, a restaurant is smaller by how little use it is: hours unknown, closed
 *  for now, for some weeks, for good. */
export const FAN_CHECK_SCALE = 0.92;
export const FAN_CLOSED_SCALE = 0.82;
export const FAN_PAUSED_SCALE = 0.74;
export const FAN_GONE_SCALE = 0.62;
/** The pale plate behind an open fan: opacity, and radius around each dot. */
export const FAN_PLATE_OPACITY = 0.6;
export const FAN_PLATE_RADIUS = 25;
/** Spring that carries dots in and out: speed (rad/s) and damping (1 = no
 *  overshoot). Settles in about a quarter of a second. */
export const FAN_SPRING = { speed: 22, damping: 0.8 };
/** Rate (1/s) of the plain fades: size and plate. */
export const FAN_FADE_RATE = 16;
/** Room kept between an open fan and whatever chrome is around it. */
export const FAN_EDGE_PAD = 12;

/** What a restaurant's dot is painted. The Eater 38 are ink with a gold edge and price,
 *  whatever that price: the tube has taken most colours, and between them these two stand
 *  off the land, light or dark. */
export const MARKER_COLOR = '#ef5a43';
export const LIST_COLORS = { ink: '#1f2430', gold: '#ffc233' };

/** A colour half way to its own grey, for a restaurant that is closed. */
export function halfGrey(hex) {
  const rgb = channels(hex);
  const grey = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  return toHex(rgb.map((c) => (c + grey) / 2));
}

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (rgb) => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** Dot radius at a zoom: straight lines between the stops. */
export function markerRadius(zoom, stops = MARKER_RADIUS_STOPS) {
  if (zoom <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [z0, r0] = stops[i - 1];
    const [z1, r1] = stops[i];
    if (zoom <= z1) return r0 + ((r1 - r0) * (zoom - z0)) / (z1 - z0);
  }
  return stops[stops.length - 1][1];
}

export function hasCoordinates(point) {
  return Number.isFinite(point?.lat) && Number.isFinite(point?.lon);
}
