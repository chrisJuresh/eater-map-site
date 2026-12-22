// The rail network as map tiles, many tiles to a file: one for London
// zoomed out, which is what the map opens on; one for the rest of the country zoomed out;
// then around London one per zoom-10 tile for the zooms from there, and one per zoom-12
// tile for close up. The lines run on to Penzance and Edinburgh, and out there one file
// per zoom-8 tile does for every zoom. A view needs one or two of them.
// Written by scripts/site-data.mjs, which shares the naming and the format with this.

export const RAIL_LAYER = 'rail';
/** Tiles are cut to here, and drawn larger beyond. */
export const RAIL_MAX_ZOOM = 15;

// The zoom-10 tiles from Watford to Gatwick, and Slough to Dartford.
const isLondon = (x, y) => x >= 510 && x <= 512 && y >= 339 && y <= 341;

/** The pack a tile is in. */
export function packName(z, x, y) {
  if (z < 8) return 'rail-low';
  if (z < 10) {
    const [col, row] = [x, y].map((v) => Math.floor(v / 2 ** (z - 8)));
    return (col === 127 || col === 128) && (row === 84 || row === 85) ? 'rail-home' : 'rail-low';
  }
  const near = 2 ** (z - 10);
  const parent = !isLondon(Math.floor(x / near), Math.floor(y / near)) ? 8 : z < 13 ? 10 : 12;
  const up = 2 ** (z - parent);
  return `rail-${parent}-${Math.floor(x / up)}-${Math.floor(y / up)}`;
}

/** Index length (uint32), index as JSON (`z/x/y` → [start, end]), then the tiles. */
export function encodePack(tiles) {
  const index = {};
  let at = 0;
  for (const [key, bytes] of tiles) {
    index[key] = [at, at + bytes.length];
    at += bytes.length;
  }
  const head = new TextEncoder().encode(JSON.stringify(index));
  const out = new Uint8Array(4 + head.length + at);
  new DataView(out.buffer).setUint32(0, head.length, true);
  out.set(head, 4);
  let offset = 4 + head.length;
  for (const bytes of tiles.values()) {
    out.set(bytes, offset);
    offset += bytes.length;
  }
  return out;
}

/** @returns {(key: string) => ArrayBuffer} empty for a tile with no rail in it */
export function decodePack(buffer) {
  const headLength = new DataView(buffer).getUint32(0, true);
  const index = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headLength)));
  const start = 4 + headLength;
  return (key) => (index[key] ? buffer.slice(start + index[key][0], start + index[key][1]) : new ArrayBuffer(0));
}

/** The handler for `rail://z/x/y`. `urlOf` names a pack's file, or nothing if there is none. */
export function railProtocol(urlOf, fetchFn = (...args) => fetch(...args)) {
  const packs = new Map();
  const load = (name) => {
    if (!packs.has(name)) {
      const url = urlOf(name);
      const job = url
        ? fetchFn(url)
            .then((response) => {
              if (!response.ok) throw new Error(`${name} -> ${response.status}`);
              return response.arrayBuffer();
            })
            .then(decodePack)
        : Promise.resolve(() => new ArrayBuffer(0));
      packs.set(name, job);
      job.catch(() => packs.delete(name)); // the next tile to want it tries again
    }
    return packs.get(name);
  };
  return async ({ url }) => {
    const key = url.replace('rail://', '');
    const tile = await load(packName(...key.split('/').map(Number)));
    return { data: tile(key) };
  };
}
