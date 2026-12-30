#!/usr/bin/env node
// Builds the OFFLINE vector basemap assets under static/basemap/.
//
// Needs internet ONCE (to download the pmtiles CLI, extract the region tiles,
// and fetch the Protomaps font/sprite assets). The shipped app never needs it.
//
// Produces:
//   static/basemap/detail.pmtiles   high-detail tiles (z0-DETAIL_MAXZOOM) for
//                                    Greater London, out to Grays, and wherever
//                                    else there are restaurants
//   static/basemap/gb.pmtiles       coarse Great Britain tiles (z0-GB_MAXZOOM)
//   static/basemap/region.geojson   the extraction region (LONDON + buffered restaurants)
//   static/basemap/sprites/*        MapLibre sprite sheet (self-hosted)
//   static/basemap/fonts/*          Noto Sans glyph ranges (self-hosted, Latin)
//
// Offline the map uses coarse GB at low zooms + detailed tiles at high zooms
// (London, and where restaurants are). Online the app switches to OpenFreeMap for
// full global coverage. See src/routes/+page.svelte.
//
// Usage:  node data-pipeline/scripts/build-basemap.mjs [--detail]
//   --detail   only region.geojson and detail.pmtiles. Every phone downloads a changed
//              file again, whole, so leave the others alone unless they need it.
//
// Env knobs:
//   DETAIL_MAXZOOM (default 14)  detail/size of the detail tiles
//   GB_MAXZOOM     (default 9)   detail/size of the country context tiles
//   BUILD_DATE     (default: latest available YYYYMMDD on build.protomaps.com)

import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync, statSync, readFileSync, writeFileSync, createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOOLS = join(ROOT, '.local-tools');
const OUT = join(ROOT, 'static', 'basemap');
const RESTAURANTS = join(ROOT, 'static', 'data', 'restaurants.json');

// Great Britain data bounds (from static/data/restaurants.json stats.bounds)
const GB_BBOX = '-5.55,50.08,1.40,55.97';

// z14 keeps the file under GitHub's 100 MB limit; buildings are present from z11
// in the tiles, so they still render (overzoomed) when you zoom right in.
const DETAIL_MAXZOOM = Number(process.env.DETAIL_MAXZOOM ?? 14);
const GB_MAXZOOM = Number(process.env.GB_MAXZOOM ?? 9);

// Greater London with a small margin, and the north bank of the Thames out to Grays:
// streets here whether or not there is a restaurant near. Cut to the shape, not a
// rectangle, which would add 7 MB of fields. All of the M25 would make the file 92 MB.
const LONDON = [
  [-0.52, 51.42], [-0.34, 51.32], [-0.17, 51.28], [0.18, 51.28], [0.24, 51.44], [0.42, 51.44],
  [0.42, 51.55], [0.24, 51.65], [0.03, 51.7], [-0.2, 51.7], [-0.52, 51.64], [-0.52, 51.42]
];

// How far around each restaurant to keep high-detail tiles (degrees).
const CELL = 0.02; // grid snap (~2 km) so nearby restaurants share coverage
const HALF = 0.02; // half-size of each emitted square (~4 km span, overlaps neighbours)

const PMTILES_VERSION = '1.30.3';
const PMTILES_EXE = join(TOOLS, process.platform === 'win32' ? 'pmtiles.exe' : 'pmtiles');

const ASSETS_BASE = 'https://protomaps.github.io/basemaps-assets';
const SPRITE_FILES = ['light.json', 'light.png', 'light@2x.json', 'light@2x.png'];
const FONT_STACKS = ['Noto Sans Regular', 'Noto Sans Medium', 'Noto Sans Italic'];
const FONT_RANGES = ['0-255', '256-511', '512-767', '768-1023', '7680-7935', '8192-8447'];

const mb = (bytes) => (bytes / 1048576).toFixed(1) + ' MB';

async function download(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  mkdirSync(dirname(dest), { recursive: true });
  await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
}

async function ensurePmtilesCli() {
  if (existsSync(PMTILES_EXE)) return;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  const os = { win32: 'Windows', darwin: 'Darwin', linux: 'Linux' }[process.platform];
  if (!os) throw new Error(`Unsupported platform ${process.platform}; download the pmtiles CLI manually into ${TOOLS}`);
  const zip = `go-pmtiles_${PMTILES_VERSION}_${os}_${arch}.zip`;
  const url = `https://github.com/protomaps/go-pmtiles/releases/download/v${PMTILES_VERSION}/${zip}`;
  console.log(`Downloading pmtiles CLI: ${url}`);
  const zipPath = join(TOOLS, zip);
  await download(url, zipPath);
  const unzip = spawnSync('unzip', ['-o', zipPath, '-d', TOOLS], { stdio: 'inherit' });
  if (unzip.status !== 0) throw new Error('Failed to unzip pmtiles CLI; extract it manually.');
  await rm(zipPath, { force: true });
}

async function latestBuildDate() {
  if (process.env.BUILD_DATE) return process.env.BUILD_DATE;
  const d = new Date();
  for (let i = 0; i < 14; i++) {
    const day = new Date(d.getTime() - i * 86400000);
    const stamp = day.toISOString().slice(0, 10).replace(/-/g, '');
    const res = await fetch(`https://build.protomaps.com/${stamp}.pmtiles`, {
      method: 'GET',
      headers: { Range: 'bytes=0-0' }
    });
    if (res.ok) return stamp;
  }
  throw new Error('No recent Protomaps daily build found on build.protomaps.com');
}

// Build a MultiPolygon of London and a buffer around every restaurant, so the detail
// extract leaves out the rest of the country.
function generateRegion() {
  const data = JSON.parse(readFileSync(RESTAURANTS, 'utf8'));
  const cells = new Set();
  for (const r of data.restaurants || []) {
    const lat = Number(r.lat);
    const lon = Number(r.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    cells.add(`${Math.round(lat / CELL)},${Math.round(lon / CELL)}`);
  }
  const polygons = [[LONDON]];
  for (const key of cells) {
    const [cy, cx] = key.split(',').map(Number);
    const clat = cy * CELL;
    const clon = cx * CELL;
    const s = clat - HALF;
    const n = clat + HALF;
    const w = clon - HALF;
    const e = clon + HALF;
    polygons.push([[[w, s], [e, s], [e, n], [w, n], [w, s]]]);
  }
  const geojson = { type: 'MultiPolygon', coordinates: polygons };
  const dest = join(OUT, 'region.geojson');
  mkdirSync(OUT, { recursive: true });
  writeFileSync(dest, JSON.stringify(geojson));
  console.log(`Region: London and ${cells.size} squares around restaurants -> ${dest}`);
  return dest;
}

function extractBbox(sourceUrl, outFile, bbox, maxzoom) {
  console.log(`\nExtracting ${outFile}  bbox=${bbox} maxzoom=${maxzoom}`);
  run([sourceUrl, outFile, `--bbox=${bbox}`, `--maxzoom=${maxzoom}`], outFile);
}

function extractRegion(sourceUrl, outFile, regionFile, maxzoom) {
  console.log(`\nExtracting ${outFile}  region=${regionFile} maxzoom=${maxzoom}`);
  run([sourceUrl, outFile, `--region=${regionFile}`, `--maxzoom=${maxzoom}`], outFile);
}

function run(args, outFile) {
  const res = spawnSync(PMTILES_EXE, ['extract', ...args], { stdio: ['ignore', 'inherit', 'inherit'] });
  if (res.status !== 0) throw new Error(`pmtiles extract failed for ${outFile}`);
  console.log(`  -> ${outFile} ${mb(statSync(outFile).size)}`);
}

async function downloadAssets() {
  console.log('\nDownloading sprites...');
  for (const f of SPRITE_FILES) {
    await download(`${ASSETS_BASE}/sprites/v4/${f}`, join(OUT, 'sprites', f));
  }
  console.log('Downloading fonts...');
  for (const stack of FONT_STACKS) {
    for (const range of FONT_RANGES) {
      await download(
        `${ASSETS_BASE}/fonts/${encodeURIComponent(stack)}/${range}.pbf`,
        join(OUT, 'fonts', stack, `${range}.pbf`)
      );
    }
  }
}

async function main() {
  mkdirSync(TOOLS, { recursive: true });
  mkdirSync(OUT, { recursive: true });
  await ensurePmtilesCli();
  const region = generateRegion();
  const date = await latestBuildDate();
  const source = `https://build.protomaps.com/${date}.pmtiles`;
  console.log(`Using Protomaps daily build: ${source}`);
  extractRegion(source, join(OUT, 'detail.pmtiles'), region, DETAIL_MAXZOOM);
  if (process.argv.includes('--detail')) return;
  extractBbox(source, join(OUT, 'gb.pmtiles'), GB_BBOX, GB_MAXZOOM);
  await downloadAssets();
  console.log('\nBasemap build complete: static/basemap/');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
