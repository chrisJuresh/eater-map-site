// Which tiles the map will open on, worked out before there is a map. MapLibre is by far
// the biggest script and asks for tiles only once it is running, so src/hooks.client.js
// asks for the same ones while it is still on its way.

import { HOME_MAX_ZOOM, HOME_VIEW_PADDING, LONDON_BOUNDS, MOBILE_LAYOUT_MAX_WIDTH } from '../constants.js';

const TILE_PX = 512;

/** Longitude and latitude to 0–1 across the world. */
export function mercator(lon, lat) {
  const sin = Math.sin((lat * Math.PI) / 180);
  return [(lon + 180) / 360, 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)];
}

/** The map's share of the window: all of it on a phone, beside the panel otherwise
 *  (the grid in +page.svelte). */
export function mapSize(width, height) {
  return { width: width <= MOBILE_LAYOUT_MAX_WIDTH ? width : width - Math.min(400, width * 0.32), height };
}

/** Where the map opens: a shared link's view, or all of London. */
export function openingView({ width, height }, view = null) {
  if (view) return { zoom: view.zoom, center: mercator(view.lon, view.lat) };
  const [left, top] = mercator(LONDON_BOUNDS.minLon, LONDON_BOUNDS.maxLat);
  const [right, bottom] = mercator(LONDON_BOUNDS.maxLon, LONDON_BOUNDS.minLat);
  const room = (px) => Math.max(1, px - 2 * HOME_VIEW_PADDING) / TILE_PX;
  const zoom = Math.min(HOME_MAX_ZOOM, Math.log2(Math.min(room(width) / (right - left), room(height) / (bottom - top))));
  return { zoom, center: [(left + right) / 2, (top + bottom) / 2] };
}

/** Every tile in that view, as [z, x, y]. */
export function tilesInView({ width, height }, { zoom, center }, maxZoom = 15) {
  const z = Math.min(maxZoom, Math.max(0, Math.floor(zoom)));
  const count = 2 ** z;
  const world = TILE_PX * 2 ** zoom;
  const range = (middle, px) => {
    const at = (offset) => Math.min(count - 1, Math.max(0, Math.floor((middle + offset / world) * count)));
    return [at(-px / 2), at(px / 2)];
  };
  const [x0, x1] = range(center[0], width);
  const [y0, y1] = range(center[1], height);
  const tiles = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tiles.push([z, x, y]);
  return tiles;
}
