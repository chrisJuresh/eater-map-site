// Runs before the page's own code has arrived: see firstTiles.js. The answers are only
// for the browser's cache, where the map then finds them.

import { dev } from '$app/environment';
import { assetUrl } from '$lib/assets.js';
import { ONLINE_TILE_URL } from '$lib/constants.js';
import { mapSize, openingView, tilesInView } from '$lib/map/firstTiles.js';
import { packName } from '$lib/map/railPacks.js';
import { SAVED_ZOOM, savedMap } from '$lib/offline/savedMap.js';
import { parseUrlState } from '$lib/urlState.js';

if (!dev && navigator.onLine && ONLINE_TILE_URL) {
  const size = mapSize(window.innerWidth, window.innerHeight);
  const tiles = tilesInView(size, openingView(size, parseUrlState(window.location.href).view));
  // Read to the end, or the browser may stop part way and keep nothing.
  const ask = (urls) => {
    for (const url of new Set(urls)) if (url) fetch(url).then((response) => response.arrayBuffer()).catch(() => {});
  };
  ask(tiles.map((tile) => assetUrl(`${packName(...tile)}.bin`)));
  savedMap().then((saved) => {
    const wanted = saved ? tiles.filter(([z]) => z > SAVED_ZOOM) : tiles;
    ask(wanted.map(([z, x, y]) => ONLINE_TILE_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y)));
  });
}
