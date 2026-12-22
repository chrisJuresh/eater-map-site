// Restaurant data loading, annotation, and filtering. Pure where possible.

import { assetUrl } from './assets.js';

/**
 * Spread markers that share the exact same coordinate into small rings so they
 * remain individually clickable.
 */
export function markerOffset(index, count) {
  if (count <= 1) return { x: 0, y: 0 };
  const ring = Math.floor(index / 8) + 1;
  const inRing = Math.min(8, count - Math.floor(index / 8) * 8); // spread evenly: a pair sits opposite
  const angle = ((index % 8) / inRing) * Math.PI * 2;
  const radius = Math.min(24, 6 + ring * 5);
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
}

/** Eater's price, which it gives for 38 places, or else Google's. For showing and
 *  searching only: `priceRange` is what marks the Eater 38, and must stay Eater's. */
export const priceTier = (restaurant) => restaurant.priceRange || restaurant.google?.price || '';

/** The search text, from whatever of a restaurant has loaded so far. */
function searchFields(item) {
  // Deduped records carry descriptions[]/sources[]; fall back to single fields.
  const descriptionTexts = item.descriptions?.length ? item.descriptions.map((d) => d.text) : [item.description];
  const sourceTitles = item.sources?.length ? item.sources.map((s) => s.pageTitle) : [item.pageTitle];
  // Guides spell a name differently ("Duck Soup", "Ducksoup"), and either must find it.
  const sourceNames = item.sources?.map((s) => s.name) ?? [];
  return {
    searchText: [item.name, item.nowCalled, item.address, priceTier(item), item.openFor, item.bestFor, item.google?.kind, item.google?.text, ...descriptionTexts, ...sourceTitles, ...sourceNames]
      .filter(Boolean)
      .join(' ')
      .toLowerCase(),
    // Ranking only: which part of searchText a query hit.
    nameText: [item.name, item.nowCalled].filter(Boolean).join(' ').toLowerCase(),
    guideText: [...sourceTitles, item.google?.kind].filter(Boolean).join(' ').toLowerCase()
  };
}

/** Annotate raw entries with numeric coords, ring offsets, and search text. */
export function annotateRestaurants(items) {
  const duplicateCounts = new Map();
  const duplicateSeen = new Map();
  for (const item of items) {
    const key = `${Number(item.lat).toFixed(6)},${Number(item.lon).toFixed(6)}`;
    duplicateCounts.set(key, (duplicateCounts.get(key) || 0) + 1);
  }
  return items.map((item) => {
    const key = `${Number(item.lat).toFixed(6)},${Number(item.lon).toFixed(6)}`;
    const duplicateIndex = duplicateSeen.get(key) || 0;
    duplicateSeen.set(key, duplicateIndex + 1);
    const offset = markerOffset(duplicateIndex, duplicateCounts.get(key) || 1);
    return {
      ...item,
      lat: Number(item.lat),
      lon: Number(item.lon),
      offsetX: offset.x,
      offsetY: offset.y,
      ...searchFields(item)
    };
  });
}

/** One of "The 38 Best London Restaurants". No other Eater guide gives a price, so
 *  having one is what tells them apart. */
export function inEater38(restaurant) {
  return Boolean(restaurant?.priceRange);
}

/** The filter used by search, markers, and the in-view list: the text, and whether
 *  to keep to the Eater 38. */
export function filterRestaurants(restaurants, searchText, eater38 = false) {
  return restaurants.filter((restaurant) => {
    if (eater38 && !inEater38(restaurant)) return false;
    if (!searchText) return true;
    return restaurant.searchText.includes(searchText);
  });
}

/**
 * Order matches for the capped search dropdown: name hits, then restaurants
 * from a guide whose title matches ("chinese" → every restaurant in a Chinese
 * guide) or that Google calls that kind of place, then hits elsewhere in the text. Within each tier closed restaurants
 * come last, and only within it: a restaurant searched for by name must turn up
 * however closed it is. Otherwise stable.
 *
 * @param {(restaurant: any) => number} [closedness] see `closedRank`
 */
export function rankSearchResults(restaurants, searchText, closedness = () => 0) {
  const tier = (r) => (r.nameText.includes(searchText) ? 0 : r.guideText.includes(searchText) ? 1 : 2);
  return restaurants
    .map((restaurant) => ({ restaurant, tier: tier(restaurant), closed: closedness(restaurant) }))
    .sort((a, b) => a.tier - b.tier || a.closed - b.closed)
    .map(({ restaurant }) => restaurant);
}

/** Sort key for an opening status: open, then closed, then shut for good. */
export const closedRank = (status) => (status?.state === 'gone' ? 2 : status?.faded ? 1 : 0);

/** Great-circle distance in metres (for the in-view list's distance sort). */
export function distanceMeters(a, b) {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const la = (a.lat * Math.PI) / 180;
  const lb = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la) * Math.cos(lb) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function fetchJson(name, fetchFn) {
  const response = await fetchFn(assetUrl(name));
  if (!response.ok) throw new Error(`Data request failed with ${response.status}`);
  return response.json();
}

/** Every restaurant, without its descriptions and links (see scripts/site-data.mjs):
 *  all the map needs to draw, in a seventh of the bytes. */
export async function loadPlaces(fetchFn = fetch) {
  const payload = await fetchJson('places.json', fetchFn);
  return {
    restaurants: annotateRestaurants(payload.restaurants || []),
    stats: payload.stats || null
  };
}

export const loadDetails = (fetchFn = fetch) => fetchJson('details.json', fetchFn);

/** Fill in the descriptions and links, on the same objects: the map knows a restaurant
 *  by identity, and it may already be selected. */
export function addDetails(restaurants, details) {
  for (const restaurant of restaurants) {
    Object.assign(restaurant, details[restaurant.id]);
    Object.assign(restaurant, searchFields(restaurant));
  }
}

/** Both halves at once, for the dev pages. */
export async function loadRestaurants(fetchFn = fetch) {
  const [places, details] = await Promise.all([loadPlaces(fetchFn), loadDetails(fetchFn)]);
  addDetails(places.restaurants, details);
  return places;
}
