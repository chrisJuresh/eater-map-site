import { expect, it } from 'vitest';
import { CENTRAL_LONDON, hasCoordinates } from './constants.js';
import { closedRank, distanceMeters } from './data.js';
import { orderInView } from './inViewOrder.js';

// The comparator the list used to sort with, which worked everything out as it went.
function asBefore(restaurants, isFar, statuses) {
  const ranks = { $$: 0, $: 1, $$$: 2, $$$$: 3 };
  const priceRank = (r) => (r.priceRange in ranks ? ranks[r.priceRange] : 4);
  return restaurants
    .filter((r) => hasCoordinates(r))
    .sort((a, b) => {
      const rank = isFar(a) - isFar(b) || closedRank(statuses.get(a)) - closedRank(statuses.get(b)) || priceRank(a) - priceRank(b);
      if (rank) return rank;
      const distance = distanceMeters(CENTRAL_LONDON, a) - distanceMeters(CENTRAL_LONDON, b);
      if (distance) return distance;
      return (a.name || '').localeCompare(b.name || '');
    });
}

it('orders the list as the old comparator did, ties and all', () => {
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pick = (values) => values[Math.floor(random() * values.length)];
  for (let round = 0; round < 50; round += 1) {
    const statuses = new Map();
    // So few values that many tie on every key, where only the order given is left.
    const restaurants = Array.from({ length: 200 }, (_, id) => {
      const r = {
        id,
        lat: pick([51.5, 51.51, 51.52, NaN]),
        lon: pick([-0.12, -0.13]),
        priceRange: pick(['$', '$$', '$$$', '$$$$', '', undefined]),
        name: pick(['Abc', 'abc', 'Åbc', 'Zed', '', undefined]),
        far: random() < 0.3
      };
      const status = pick([undefined, { state: 'open' }, { state: 'shut', faded: true }, { state: 'gone', faded: true }]);
      if (status) statuses.set(r, status);
      return r;
    });
    const isFar = (r) => r.far;
    const ids = (list) => list.map((r) => r.id);
    expect(ids(orderInView(restaurants, isFar, statuses))).toEqual(ids(asBefore(restaurants, isFar, statuses)));
  }
});
