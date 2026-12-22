// Shared rail vocabulary for the two builders: the Overpass client, the London
// bounding box, and the rules that turn an OSM route relation into a brand
// colour + label. build-tube.mjs draws the lines with these; build-stations.mjs
// works out which of them serve each station — both must agree, so the tables
// live here rather than in either script.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CACHE = join(dirname(fileURLToPath(import.meta.url)), '..', '.cache', 'osm');

// south,west,north,east — Greater London.
export const S = 51.26,
  W = -0.55,
  N = 51.71,
  E = 0.3;
export const BBOX = `${S},${W},${N},${E}`;

export const CABLE_CAR = { name: 'IFS Cloud Cable Car', color: '#e21836', tfl: true };

// TfL's lines: what the route's NAME must contain, then what we call it and its colour.
// Specific keys precede general.
const LINE_RULES = [
  ['lioness', 'Lioness line', '#EF9600'],
  ['mildmay', 'Mildmay line', '#2774AE'],
  ['windrush', 'Windrush line', '#D22730'],
  ['weaver', 'Weaver line', '#893B67'],
  ['suffragette', 'Suffragette line', '#5BA763'],
  ['liberty', 'Liberty line', '#606667'],
  ['elizabeth', 'Elizabeth line', '#6950A1'],
  ['docklands', 'DLR', '#00A4A7'],
  ['dlr', 'DLR', '#00A4A7'],
  ['tram', 'London Trams', '#84B817'],
  ['hammersmith', 'Hammersmith & City line', '#F3A9BB'],
  ['waterloo & city', 'Waterloo & City line', '#95CDBA'],
  ['waterloo and city', 'Waterloo & City line', '#95CDBA'],
  ['bakerloo', 'Bakerloo line', '#B36305'],
  ['central', 'Central line', '#E32017'],
  ['circle', 'Circle line', '#FFD300'],
  ['district', 'District line', '#00782A'],
  ['jubilee', 'Jubilee line', '#A0A5A9'],
  ['metropolitan', 'Metropolitan line', '#9B0056'],
  ['piccadilly', 'Piccadilly line', '#003688'],
  ['victoria', 'Victoria line', '#0098D4'],
  ['northern', 'Northern line', '#000000']
];

// A TfL line identified by its route NAME, for lines whose operator/network tags
// do not say TfL: the Elizabeth line's relations are now tagged
// operator="GTS Rail Operations", network="National Rail", route=train, so the
// operator test below never sees them. Only the full "<Line> line" wording
// counts, anchored at the start of the name — a bare word would drag in National
// Rail routes named after their destinations ("London Victoria → Sutton").
const TFL_LINE_NAME =
  /^(elizabeth|lioness|mildmay|windrush|weaver|suffragette|liberty)\s+line\b|^(london overground|docklands light rail)/;

// National Rail: who runs it. Matched against the brand first, because one company runs
// Thameslink, Southern, Great Northern and the Gatwick Express, and they are four
// different trains to anyone catching one. Then whatever comes before the colon in the
// route's name, then the operator. The rest of a name is destinations, which collide with
// tube lines, so it is never looked at.
const OPERATOR_RULES = [
  ['gatwick express', 'Gatwick Express', '#EA1D22'],
  ['heathrow express', 'Heathrow Express', '#B5509C'],
  ['great northern', 'Great Northern', '#0072A8'],
  ['south eastern', 'Southeastern', '#189CD5'],
  ['southeastern', 'Southeastern', '#189CD5'],
  ['southern', 'Southern', '#8CC63E'],
  ['thameslink', 'Thameslink', '#FF5AA4'],
  ['south western', 'South Western Railway', '#24398C'],
  ['great western', 'Great Western Railway', '#0A493E'],
  ['greater anglia', 'Greater Anglia', '#D70428'],
  ['stansted express', 'Greater Anglia', '#D70428'],
  ['c2c', 'c2c', '#B7007C'],
  ['chiltern', 'Chiltern Railways', '#00A1DE'],
  ['london northwestern', 'London Northwestern Railway', '#00BF6F'],
  ['london north eastern', 'LNER', '#D70E35'],
  ['avanti', 'Avanti West Coast', '#004354'],
  ['crosscountry', 'CrossCountry', '#660F21'],
  ['east midlands', 'East Midlands Railway', '#6E2C6B'],
  ['west midlands', 'West Midlands Railway', '#FF8300'],
  ['eurostar', 'Eurostar', '#003DA5'],
  ['lumo', 'Lumo', '#2D2D6E'],
  ['grand central', 'Grand Central', '#1D1D1B'],
  ['hull trains', 'Hull Trains', '#E4308F']
];

// Routes that no train you could catch runs along, and one left behind by its operator.
const NOT_A_SERVICE = /sidings|heritage|virgin trains/i;

// All passenger route relations (no colour filter — we colour by operator).
export const ROUTES_QUERY = `[out:json][timeout:180];
relation["route"~"^(subway|light_rail|tram|train|monorail|funicular)$"](${BBOX});
out geom;`;

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter'
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// These servers are shared and often full. A full one may answer 200 with a page of HTML,
// or with a `remark` and half the data. Answers are kept in data-pipeline/.cache/osm, as
// both builders ask for the routes (80 MB); delete that folder for fresh ones.
export async function overpass(query) {
  const file = join(CACHE, `${createHash('sha1').update(query).digest('hex').slice(0, 12)}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  let lastErr;
  for (let attempt = 0; attempt < 5; attempt++) {
    for (const url of ENDPOINTS) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'rail-map-builder/1.0' },
          body: 'data=' + encodeURIComponent(query)
        });
        if (!res.ok) throw new Error(`${url} -> ${res.status}`);
        const answer = await res.json();
        if (answer.remark) throw new Error(`${url} -> ${answer.remark}`);
        mkdirSync(CACHE, { recursive: true });
        writeFileSync(file, JSON.stringify(answer));
        return answer;
      } catch (err) {
        console.warn('Overpass failed:', err.message);
        lastErr = err;
      }
    }
    await sleep(8000 * 2 ** attempt);
  }
  throw lastErr;
}

/** The line a route relation belongs to, { name, color, tfl }, or null for one that is
 *  not drawn (sleepers, heritage railways, airport shuttles, ways with no operator). */
export function resolveLine(tags, route) {
  if (NOT_A_SERVICE.test(`${tags.name} ${tags.railway} ${tags.operator}`)) return null;
  const op = `${tags.operator || ''} ${tags.network || ''}`.toLowerCase();
  const [before, ...after] = (tags.name || tags.ref || '').toLowerCase().split(':');
  const lineName = before.trim();
  const isTfl =
    route === 'subway' ||
    route === 'light_rail' ||
    route === 'tram' ||
    route === 'monorail' ||
    /overground|underground|elizabeth|docklands|tramlink|\bdlr\b|transport for london|\btfl\b/.test(op) ||
    TFL_LINE_NAME.test(lineName);

  const find = (rules, text, tfl) => {
    const rule = rules.find(([needle]) => text.includes(needle));
    return rule ? { name: rule[1], color: rule[2], tfl } : null;
  };
  if (isTfl) return find(LINE_RULES, lineName, true);
  // The one Great Western route with neither brand nor operator.
  if (lineName === 'paddington - greenford') return find(OPERATOR_RULES, 'great western', false);
  for (const text of [tags.brand || '', after.length ? lineName : '', op]) {
    const line = find(OPERATOR_RULES, text.toLowerCase(), false);
    if (line) return line;
  }
  return null;
}
