#!/usr/bin/env node
// Builds static/tube-lines.geojson: every line that serves London, from OpenStreetMap,
// followed to where it ends, and the stations along them.
//
// Feature properties:
//   line, color, tfl   a line. OSM's own colour tags are not used: National Rail routes
//                      carry one per service. rail-lines.mjs has the names and colours.
//   casing:true        the edge drawn under a corridor
//   n, oi, over        how to draw either: see TUBE_SOURCE in src/lib/map/style.js
//   lod                its level of detail: see LEVELS in rail-network.mjs
//   station:true, name a station point
//
// Needs internet once, and takes a few minutes: the routes alone are 80 MB, and merging
// their tracks keeps every core busy. Then run build-stations.mjs, which reads the result.
// What it downloads is kept: delete data-pipeline/.cache/osm for a fresh map.
// Usage: node data-pipeline/scripts/build-tube.mjs

import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BBOX, CABLE_CAR, overpass, ROUTES_QUERY } from './rail-lines.mjs';
import { buildNetwork, gatherLines, stationsAlong, stopsOf, toMetres } from './rail-network.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'static', 'tube-lines.geojson');

const CABLE_QUERY = `[out:json][timeout:60];
way["aerialway"="gondola"](51.45,-0.05,51.55,0.1);
out geom;`;
// All of Great Britain: the lines run to Penzance and Edinburgh. Tram stops only here,
// or Manchester's and Birmingham's would be marked with no trams drawn.
const STATIONS_QUERY = `[out:json][timeout:120];
(
  node["railway"~"^(station|halt)$"](49.8,-6.5,59,2);
  node["railway"="tram_stop"](${BBOX});
);
out;`;

async function main() {
  // One at a time: the public servers turn away callers who ask for several at once.
  const routes = await overpass(ROUTES_QUERY);
  const cable = await overpass(CABLE_QUERY);
  const stops = await overpass(STATIONS_QUERY);

  const lines = gatherLines(routes.elements);
  lines.push({ ...CABLE_CAR, tracks: cable.elements.map((way) => way.geometry.map((p) => toMetres([p.lon, p.lat]))) });
  const network = await buildNetwork(lines);
  const stations = stationsAlong(network, stops.elements, stopsOf(routes.elements));

  const text = JSON.stringify({ type: 'FeatureCollection', features: [...network, ...stations] });
  writeFileSync(OUT, text);
  console.log(`Wrote ${lines.length} lines and ${stations.length} stations (${(Buffer.byteLength(text) / 1024).toFixed(0)} KB)`);
  console.log('Lines:', lines.map((line) => line.name).sort().join(' | '));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
