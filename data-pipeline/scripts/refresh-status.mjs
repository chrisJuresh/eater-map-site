// Re-check which restaurants have closed, and when the rest open, against Google
// Places, and bring back what Google says of each: rating, kind of food, price, a line
// of description, website and phone. Made to run every day on a few restaurants: at the
// default limits it gets round all of them about once a month.
//
//   node data-pipeline/scripts/refresh-status.mjs \
//     --restaurants static/data/restaurants.json --status place-status.json --usage usage.json
//
// It must never cost anything, so three things stand between it and a bill:
//   1. the daily quotas set on the key in Google Cloud, which Google enforces;
//   2. MONTHLY_CAP here, under the 1,000 calls a month Google gives away, counted
//      in the usage file, which is written BEFORE each call so a crash cannot lose
//      count;
//   3. it never retries, and stops at the first refusal.
// Do not add a field to the masks below without looking up what it costs: one dear
// field reprices the whole call. The description (`editorialSummary`) already puts
// every call in the dearest tier, "Enterprise + Atmosphere". That is still free: it has
// 1,000 a month of its own for each method (checked 2026-12-22), the same as the tier
// below, so all of it comes with the calls the hours need anyway.
//
// A record marked "by": "hand" is never touched.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { formatHours, formatSessions, parseHours, parseSessions } from '../../scripts/place-status.mjs';

/** Calls a month to each method. Google's free allowance is 1,000 of each. */
export const MONTHLY_CAP = 930;
const DAILY = 30; // of each method
const MATCH_METRES = 150;
const GONE_RECHECK_DAYS = 180; // the odd closed place does come back

const API = 'https://places.googleapis.com/v1/places';
const FIELDS = ['id', 'displayName', 'location', 'businessStatus', 'regularOpeningHours.periods', 'currentOpeningHours.periods', 'currentOpeningHours.specialDays',
  'types', 'primaryType', 'primaryTypeDisplayName', 'rating', 'userRatingCount', 'priceLevel', 'priceRange', 'editorialSummary',
  'websiteUri', 'nationalPhoneNumber'];
const LANGUAGE = { languageCode: 'en-GB', regionCode: 'GB' };

/** Google counts its months, and its days, in California. */
export const billingMonth = (now) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit' }).format(now).slice(0, 7);

/** Counts calls against the cap; `take` is false once there are none left. */
export class Budget {
  constructor(usage, { now = Date.now(), daily = DAILY, save = () => {} } = {}) {
    const month = billingMonth(now);
    this.usage = usage?.month === month ? { search: 0, details: 0, ...usage } : { month, search: 0, details: 0 };
    this.left = { search: daily, details: daily };
    this.save = save;
  }

  take(method) {
    if (this.left[method] <= 0 || this.usage[method] >= MONTHLY_CAP) return false;
    this.left[method] -= 1;
    this.usage[method] += 1;
    this.save(this.usage);
    return true;
  }
}

const GENERIC = new Set(
  'the and at restaurant restaurants bar cafe grill kitchen pub dining room rooms london uk house wine food shop market'.split(' ')
);
const words = (name) =>
  String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’.]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Do two names mean the same place? Every telling word of the shorter is in the longer. */
export function sameName(a, b) {
  const [x, y] = [a, b].map((name) => {
    const all = words(name);
    const telling = all.filter((w) => !GENERIC.has(w));
    return telling.length ? telling : all;
  });
  if (!x.length || !y.length) return false;
  if (x.join('') === y.join('')) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.join('').length > 2 && short.every((w) => long.includes(w));
}

const metres = (a, b) => {
  const k = Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot((a.lat - b.lat) * 110574, (a.lon - b.lon) * 111320 * k);
};

/** Google's weekly periods as our hours string, or null if it gives none. */
export function hoursFromPeriods(periods) {
  if (!periods?.length) return null;
  if (periods.length === 1 && !periods[0].close) return 'Mo-Su 00:00-24:00';
  const week = Array.from({ length: 7 }, () => []);
  for (const { open, close } of periods) {
    if (!close) return null;
    const from = (open.hour || 0) * 60 + (open.minute || 0);
    const days = (close.day - open.day + 7) % 7;
    let to = days * 1440 + (close.hour || 0) * 60 + (close.minute || 0);
    if (to <= from) to += 7 * 1440;
    if (to - from > 1440) return null; // more than a day in one stretch: not worth guessing at
    week[(open.day + 6) % 7].push([from, to]); // Google's Sunday is 0; our Monday is
  }
  return formatHours(week.map((day) => day.sort((a, b) => a[0] - b[0])));
}

const iso = (d) => `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;

/** Hours for the special days (Christmas, bank holidays) in Google's coming week. */
export function specialFromCurrent(current) {
  const out = {};
  for (const { date } of current?.specialDays ?? []) {
    if (!date) continue;
    const day = iso(date);
    const sessions = [];
    for (const { open, close } of current.periods ?? []) {
      if (!open?.date || iso(open.date) !== day || !close) continue;
      const from = (open.hour || 0) * 60 + (open.minute || 0);
      const overnight = close.date && iso(close.date) !== day;
      const to = (overnight ? 1440 : 0) + (close.hour || 0) * 60 + (close.minute || 0);
      if (to > from) sessions.push([from, to]);
    }
    out[day] = formatSessions(sessions.sort((a, b) => a[0] - b[0]));
  }
  return out;
}

const TIERS = { PRICE_LEVEL_INEXPENSIVE: '$', PRICE_LEVEL_MODERATE: '$$', PRICE_LEVEL_EXPENSIVE: '$$$', PRICE_LEVEL_VERY_EXPENSIVE: '$$$$' };
const SOMEWHERE_TO_EAT = ['food', 'restaurant', 'bar', 'cafe', 'pub', 'market', 'lodging'];
const NOT_A_CUISINE = new Set(['breakfast_restaurant', 'brunch_restaurant', 'buffet_restaurant', 'family_restaurant', 'fast_food_restaurant']);

/** "Indian restaurant" → "Indian"; "Coffee Shop" → "Coffee shop". */
function kindOf({ primaryType, primaryTypeDisplayName, types = [] }) {
  const name = primaryTypeDisplayName?.text;
  if (name && primaryType !== 'restaurant') {
    const cuisine = name.replace(/\s+restaurant$/i, '');
    return cuisine !== name ? cuisine : name[0] + name.slice(1).toLowerCase();
  }
  // Just "Restaurant", which says nothing here: the cuisine may be among its other types.
  const type = types.find((t) => t.endsWith('_restaurant') && !NOT_A_CUISINE.has(t));
  return type?.replace(/_restaurant$/, '').replace('afghani', 'afghan').replace(/(^|_)([a-z])/g, (_, gap, letter) => (gap ? ' ' : '') + letter.toUpperCase());
}

/** What people spend each, "£20–30" or "£100+". */
function spendOf(range) {
  const from = Number(range?.startPrice?.units ?? NaN);
  const to = Number(range?.endPrice?.units ?? NaN);
  if (range?.startPrice?.currencyCode !== 'GBP' || !(from > 0)) return undefined;
  return to > from ? `£${from}–${to}` : `£${from}+`;
}

/** Google's rating, kind of food, price, description, website and phone, or null if it has none. */
export function aboutPlace(place) {
  // An id can turn out to be the building, or a nursery of the same name.
  if (!place.types?.some((t) => SOMEWHERE_TO_EAT.includes(t))) return null;
  const about = {
    rating: place.userRatingCount > 0 ? place.rating : undefined,
    ratings: place.rating ? place.userRatingCount : undefined,
    kind: kindOf(place),
    price: TIERS[place.priceLevel],
    spend: spendOf(place.priceRange),
    text: place.editorialSummary?.text,
    website: place.websiteUri,
    phone: place.nationalPhoneNumber
  };
  for (const key of Object.keys(about)) if (!about[key]) delete about[key];
  return Object.keys(about).length ? about : null;
}

const valid = (parse, text) => {
  try {
    parse(text);
    return true;
  } catch {
    return false;
  }
};

/** What Google's answer makes of a record. */
export function applyPlace(record, place, today) {
  const { closed, since, note, source, until, hours, hoursFrom, special, doubt, tried, nowCalled, google, ...kept } = record;
  const next = { ...kept, googleId: place.id, checked: today };
  const about = place.businessStatus === 'CLOSED_PERMANENTLY' ? null : aboutPlace(place);
  if (about) next.google = about;
  const known = nowCalled || record.name;
  if (nowCalled) Object.assign(next, { nowCalled, ...(note ? { note } : {}), ...(source ? { source } : {}) });
  const state = place.businessStatus;
  if (state === 'CLOSED_PERMANENTLY' || state === 'CLOSED_TEMPORARILY') {
    const kind = state === 'CLOSED_PERMANENTLY' ? 'permanent' : 'temporary';
    // Same news as before: keep the fuller account of it.
    if (closed === kind) return { ...next, closed, ...(until && until >= today ? { until, ...(hours ? { hours } : {}) } : {}), ...(since ? { since } : {}), ...(note ? { note } : {}), ...(source ? { source } : {}) };
    // Only a place Google had already shown us open can be said to have closed just now.
    return { ...next, closed: kind, ...(record.googleId ? { since: today.slice(0, 7) } : {}) };
  }
  // Found by its id under another name: it has been renamed where it stands.
  const name = place.displayName?.text;
  if (record.googleId === place.id && name && !sameName(name, known) && !sameName(name, record.name)) {
    next.nowCalled = name;
    delete next.note;
    delete next.source;
  }
  const fresh = hoursFromPeriods(place.regularOpeningHours?.periods);
  const week = fresh && valid(parseHours, fresh) ? fresh : hours;
  if (week) next.hours = week;
  if (week && week !== fresh && hoursFrom) next.hoursFrom = hoursFrom;
  const days = Object.fromEntries(
    Object.entries({ ...special, ...specialFromCurrent(place.currentOpeningHours) }).filter(([d, text]) => d >= today && valid(parseSessions, text))
  );
  if (Object.keys(days).length) next.special = days;
  // Few places tell Google about a winter break. One announced with an end date stands
  // until then; the hours just learned are for afterwards.
  if (closed === 'temporary' && until >= today) {
    Object.assign(next, { closed, until }, since && { since }, note && { note }, source && { source });
  }
  return next;
}

/** The search result that is this restaurant, if any is. */
export const matchPlace = (restaurant, places) =>
  (places ?? []).find(
    (p) =>
      p.location &&
      metres(restaurant, { lat: p.location.latitude, lon: p.location.longitude }) <= MATCH_METRES &&
      [restaurant.name, restaurant.nameCore].some((name) => sameName(name, p.displayName?.text))
  ) ?? null;

/** Closed on circumstantial evidence only: no article or notice, and Google not yet asked. */
const unproven = (p) => p?.closed === 'permanent' && !p.source && !p.googleId;

/** Restaurants to check, those that have waited longest first. */
export function queue(restaurants, places, now) {
  const byId = new Map(places.flatMap((p) => p.ids.map((id) => [id, p])));
  const goneSince = new Date(now - GONE_RECHECK_DAYS * 86400000).toISOString().slice(0, 10);
  const last = (p) => [p?.checked, p?.tried].filter(Boolean).sort().at(-1) ?? '';
  return restaurants
    .map((restaurant) => {
      const ids = [restaurant.id, ...(restaurant.aliases ?? [])];
      return { restaurant, ids, record: ids.map((id) => byId.get(id)).find(Boolean) ?? null };
    })
    .filter(({ record }) => record?.by !== 'hand' && !(record?.closed === 'permanent' && !(unproven(record) && !record.tried) && last(record) > goneSince))
    // Never seen by Google, or in doubt, goes ahead of a routine re-check. A wrong
    // closure hides somewhere open, so an unproven one counts as in doubt.
    .map((item) => ({ ...item, key: `${item.record?.googleId || item.record?.tried ? 1 : 0}${item.record?.doubt || unproven(item.record) ? 0 : 1}${last(item.record)}` }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Stops the run: Google said no, or the budget is spent. */
class Stop extends Error {}

export async function refresh({ restaurants, file, budget, key, fetch: call = fetch, now = Date.now(), log = console.log }) {
  const today = new Date(now).toISOString().slice(0, 10);
  const places = file.places;
  const changes = [];

  const ask = async (method, url, options, mask) => {
    const response = await call(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': mask }
    });
    if (response.status === 404 && method === 'details') return null; // the id has been retired
    if (!response.ok) throw new Stop(`Google answered ${response.status}`);
    return response.json();
  };

  let checked = 0;
  try {
    for (const { restaurant, ids, record } of queue(restaurants, places, now)) {
      const method = record?.googleId ? 'details' : 'search';
      if (!budget.take(method)) {
        if (!budget.left.search && !budget.left.details) break;
        if (budget.usage.search >= MONTHLY_CAP && budget.usage.details >= MONTHLY_CAP) break;
        continue;
      }
      const base = record ?? { ids, name: restaurant.name };
      let place;
      if (method === 'details') {
        place = await ask(method, `${API}/${encodeURIComponent(record.googleId)}?${new URLSearchParams(LANGUAGE)}`, { method: 'GET' }, FIELDS.join(','));
      } else {
        const body = {
          textQuery: `${restaurant.nameCore || restaurant.name}, ${restaurant.address}`,
          pageSize: 5,
          ...LANGUAGE,
          locationBias: { circle: { center: { latitude: restaurant.lat, longitude: restaurant.lon }, radius: 300 } }
        };
        const answer = await ask(method, `${API}:searchText`, { method: 'POST', body: JSON.stringify(body) }, FIELDS.map((f) => `places.${f}`).join(','));
        place = matchPlace(restaurant, answer.places);
      }
      checked += 1;
      let next;
      if (place) next = applyPlace(base, place, today);
      else {
        // Not finding it proves nothing. Leave what is known, and go to the back.
        next = { ...base, tried: today };
        if (method === 'details') delete next.googleId;
      }
      next.ids = [...new Set([...base.ids, ...ids])];
      if ((base.closed || '') !== (next.closed || '') || (base.nowCalled || '') !== (next.nowCalled || '')) {
        changes.push(`${restaurant.name}: ${base.closed || 'open'} → ${next.closed || 'open'}${next.nowCalled ? ` (now ${next.nowCalled})` : ''}`);
      }
      const at = record ? places.indexOf(record) : -1;
      if (at >= 0) places[at] = next;
      else places.push(next);
    }
  } catch (error) {
    // Anything at all: stop asking, keep what has been learned.
    log(`[refresh] stopped: ${error instanceof Stop ? error.message : error.name}`);
  }
  log(`[refresh] checked ${checked}; ${budget.usage.search} searches and ${budget.usage.details} lookups so far in ${budget.usage.month}`);
  for (const change of changes) log(`[refresh]   ${change}`);
  return { checked, changes };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const flag = (name, fallback) => {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : fallback;
  };
  const key = process.env.GOOGLE_PLACES_KEY;
  if (!key) {
    console.error('[refresh] GOOGLE_PLACES_KEY is not set');
    process.exit(1);
  }
  const statusPath = flag('--status', 'data/place-status.json');
  const usagePath = flag('--usage', 'data/google-usage.json');
  const read = (path, fallback) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback);
  // Through a temporary file, so being killed half way cannot leave half a file.
  const write = (path, value) => {
    writeFileSync(`${path}.tmp`, `${JSON.stringify(value, null, 1)}\n`);
    renameSync(`${path}.tmp`, path);
  };
  const daily = Number(flag('--daily', DAILY));
  if (!Number.isInteger(daily) || daily < 1) throw new Error('--daily takes a whole number');
  const { restaurants } = read(flag('--restaurants', 'static/data/restaurants.json'));
  const file = read(statusPath, { places: [] });
  const budget = new Budget(read(usagePath, null), { daily, save: (usage) => write(usagePath, usage) });
  await refresh({ restaurants, file, budget, key });
  write(statusPath, file);
}
