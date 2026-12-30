// The order of the in-view list (pure, tested).

import { CENTRAL_LONDON, hasCoordinates } from './constants.js';
import { closedRank, distanceMeters } from './data.js';

const PRICE_RANK = { $$: 0, $: 1, $$$: 2, $$$$: 3 };
const priceRank = (r) => (r.priceRange in PRICE_RANK ? PRICE_RANK[r.priceRange] : 4);

// Restaurants do not move, and the list is sorted again after every move of the map.
const distances = new WeakMap();
function fromCentre(restaurant) {
  let distance = distances.get(restaurant);
  if (distance === undefined) distances.set(restaurant, (distance = distanceMeters(CENTRAL_LONDON, restaurant)));
  return distance;
}

/** Places within the travel time asked for, if one is; open places before closed ones;
 *  then $$ first, then $, $$$, $$$$, then the unpriced rest — each group by distance from
 *  central London (Charing Cross), then by name. */
export function orderInView(restaurants, isFar, statuses) {
  // Each key once per restaurant, not at every comparison.
  return restaurants
    .filter((r) => hasCoordinates(r))
    .map((r) => ({ r, far: Number(isFar(r)), closed: closedRank(statuses.get(r)), price: priceRank(r), distance: fromCentre(r) }))
    .sort(
      (a, b) =>
        a.far - b.far || a.closed - b.closed || a.price - b.price || a.distance - b.distance || (a.r.name || '').localeCompare(b.r.name || '')
    )
    .map(({ r }) => r);
}
