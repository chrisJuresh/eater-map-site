import { describe, expect, it } from 'vitest';
import {
  annotateRestaurants,
  closedRank,
  distanceMeters,
  filterRestaurants,
  markerOffset,
  priceTier,
  rankSearchResults
} from './data.js';

const raw = [
  { id: 'a', name: 'Alpha', address: '1 St', lat: '51.5', lon: '-0.1', priceRange: '$$', openFor: 'Dinner' },
  { id: 'b', name: 'Beta', address: '2 St', lat: 51.6, lon: -0.2, pageTitle: 'Best Brunch' },
  { id: 'c', name: 'Gamma', address: '3 St', lat: 51.5, lon: -0.1 } // duplicate coordinate of a
];

describe('what Google says', () => {
  const [eater, google, neither] = annotateRestaurants([
    { id: 'e', name: 'E', lat: 1, lon: 1, priceRange: '$$', google: { price: '$$$' } },
    { id: 'g', name: 'G', lat: 2, lon: 2, google: { price: '$', kind: 'Korean', text: 'Fried chicken.' } },
    { id: 'n', name: 'N', lat: 3, lon: 3 }
  ]);

  it('fills in a price where Eater gives none, for the filter too', () => {
    expect([eater, google, neither].map(priceTier)).toEqual(['$$', '$', '']);
    expect(filterRestaurants([eater, google, neither], '', '$')).toEqual([google]);
    expect(filterRestaurants([eater, google, neither], '', '$$$')).toEqual([]);
  });

  it('can be searched', () => {
    expect(filterRestaurants([eater, google, neither], 'korean', 'all')).toEqual([google]);
    expect(filterRestaurants([eater, google, neither], 'fried chicken', 'all')).toEqual([google]);
  });
});

describe('annotateRestaurants', () => {
  const annotated = annotateRestaurants(raw);

  it('coerces coordinates to numbers', () => {
    expect(annotated[0].lat).toBe(51.5);
    expect(annotated[0].lon).toBe(-0.1);
  });

  it('builds lowercase search text from the tuned field list', () => {
    expect(annotated[1].searchText).toContain('beta');
    expect(annotated[1].searchText).toContain('best brunch');
    expect(annotated[0].searchText).toContain('$$');
    expect(annotated[0].searchText).toContain('dinner');
  });

  it('finds a merged restaurant by any spelling its guides used', () => {
    const [merged] = annotateRestaurants([
      { ...raw[0], name: 'Ducksoup', sources: [{ name: 'Ducksoup' }, { name: 'Duck Soup' }] }
    ]);
    expect(filterRestaurants([merged], 'duck soup', 'all')).toEqual([merged]);
    expect(filterRestaurants([merged], 'ducksoup', 'all')).toEqual([merged]);
  });

  it('spreads exact-duplicate coordinates into a ring (all members offset)', () => {
    const a = annotated[0];
    const c = annotated[2];
    // both duplicates get ring offsets (index 0 included) at distinct angles
    expect(Math.hypot(a.offsetX, a.offsetY)).toBeCloseTo(11, 5);
    expect(Math.hypot(c.offsetX, c.offsetY)).toBeCloseTo(11, 5);
    expect(Math.hypot(a.offsetX - c.offsetX, a.offsetY - c.offsetY)).toBeGreaterThan(1);
  });

  it('gives unique markers no offset', () => {
    expect(annotated[1].offsetX).toBe(0);
    expect(annotated[1].offsetY).toBe(0);
  });
});

describe('markerOffset', () => {
  it('rings grow with index and cap at 24px', () => {
    const r1 = Math.hypot(markerOffset(1, 9).x, markerOffset(1, 9).y);
    const r9 = Math.hypot(markerOffset(9, 20).x, markerOffset(9, 20).y);
    expect(r1).toBeCloseTo(11, 5);
    expect(r9).toBeLessThanOrEqual(24);
  });
});

describe('filterRestaurants', () => {
  const annotated = annotateRestaurants(raw);

  it('matches text across the search fields', () => {
    expect(filterRestaurants(annotated, 'brunch', 'all').map((r) => r.id)).toEqual(['b']);
  });

  it('filters by exact price tier', () => {
    expect(filterRestaurants(annotated, '', '$$').map((r) => r.id)).toEqual(['a']);
    expect(filterRestaurants(annotated, '', '$').length).toBe(0);
  });

  it('combines price and text', () => {
    expect(filterRestaurants(annotated, 'alpha', '$$').map((r) => r.id)).toEqual(['a']);
    expect(filterRestaurants(annotated, 'gamma', '$$').length).toBe(0);
  });
});

describe('rankSearchResults', () => {
  const annotated = annotateRestaurants([
    { id: 'desc', name: 'Wok Inn', lat: 51.5, lon: -0.1, description: 'Great Chinese dumplings' },
    {
      id: 'guide',
      name: 'Golden Bowl',
      lat: 51.51,
      lon: -0.1,
      sources: [{ pageTitle: 'Best Brunch' }, { pageTitle: 'Where to Eat Chinese Food in London' }]
    },
    { id: 'name', name: 'Chinese Laundry', lat: 51.52, lon: -0.1, pageTitle: 'Best Brunch' }
  ]);

  it('ranks name hits, then guide-title hits, then other text', () => {
    const hits = filterRestaurants(annotated, 'chinese', 'all');
    expect(hits.map((r) => r.id)).toEqual(['desc', 'guide', 'name']);
    expect(rankSearchResults(hits, 'chinese').map((r) => r.id)).toEqual(['name', 'guide', 'desc']);
  });

  it('keeps data order within a tier', () => {
    const hits = filterRestaurants(annotated, 'brunch', 'all');
    expect(rankSearchResults(hits, 'brunch').map((r) => r.id)).toEqual(['guide', 'name']);
  });

  it('puts closed restaurants last, but never below a weaker kind of match', () => {
    const hits = filterRestaurants(annotated, 'brunch', 'all');
    const closed = { guide: { state: 'gone', faded: true }, name: { state: 'shut', faded: true } };
    const rank = (r) => closedRank(closed[r.id]);
    expect(rankSearchResults(hits, 'brunch', rank).map((r) => r.id)).toEqual(['name', 'guide']);
    const chinese = filterRestaurants(annotated, 'chinese', 'all');
    expect(rankSearchResults(chinese, 'chinese', (r) => (r.id === 'name' ? 2 : 0))[0].id).toBe('name');
  });

  it('finds a renamed restaurant by its new name', () => {
    const renamed = annotateRestaurants([{ id: 'x', name: 'P Franco', nowCalled: '107 Wine Shop', lat: 51.5, lon: -0.1 }]);
    expect(filterRestaurants(renamed, '107 wine', 'all')).toHaveLength(1);
    expect(filterRestaurants(renamed, 'p franco', 'all')).toHaveLength(1);
  });
});

describe('distance helpers', () => {
  it('computes a plausible London distance', () => {
    // ~London Bridge to ~Trafalgar Square is roughly 3km
    const d = distanceMeters({ lat: 51.5079, lon: -0.0877 }, { lat: 51.508, lon: -0.128 });
    expect(d).toBeGreaterThan(2000);
    expect(d).toBeLessThan(4000);
  });
});
