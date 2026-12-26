import { describe, expect, it, vi } from 'vitest';
import {
  MONTHLY_CAP, Budget, aboutPlace, applyPlace, billingMonth, hoursFromPeriods, matchPlace, queue, refresh, sameName, specialFromCurrent
} from './refresh-status.mjs';

const NOW = Date.parse('2026-12-21T12:00:00Z');
const at = (day, hour, minute = 0) => ({ day, hour, minute });
const kiln = { id: 'k', name: 'Kiln', nameCore: 'Kiln', address: '58 Brewer St', lat: 51.5115, lon: -0.1361 };
const found = (extra = {}) => ({
  id: 'G1', displayName: { text: 'Kiln' }, location: { latitude: 51.5115, longitude: -0.1361 }, businessStatus: 'OPERATIONAL', ...extra
});
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const quiet = () => {};

describe('never costing anything', () => {
  it('stays under the free allowance even in the longest month', () => {
    expect(MONTHLY_CAP).toBeLessThan(1000);
    expect(30 * 31).toBeLessThanOrEqual(MONTHLY_CAP);
  });

  it('counts a call before making it, and stops at the cap', () => {
    const saved = [];
    const budget = new Budget({ month: '2026-12', search: MONTHLY_CAP - 1, details: 0 }, { now: NOW, save: (u) => saved.push(u.search) });
    expect(budget.take('search')).toBe(true);
    expect(saved).toEqual([MONTHLY_CAP]);
    expect(budget.take('search')).toBe(false);
    expect(budget.take('details')).toBe(true);
  });

  it('starts a new count with the month in California, not in London', () => {
    const newYear = Date.parse('2027-01-01T03:00:00Z');
    expect(billingMonth(newYear)).toBe('2026-12');
    expect(new Budget({ month: '2026-12', search: 5, details: 5 }, { now: newYear }).usage.search).toBe(5);
    expect(new Budget({ month: '2026-11', search: 5, details: 5 }, { now: NOW }).usage.search).toBe(0);
  });

  it('stops at the first refusal and never retries', async () => {
    const call = vi.fn(async () => ({ ok: false, status: 429 }));
    const file = { places: [] };
    await refresh({ restaurants: [kiln, { ...kiln, id: 'k2' }], file, budget: new Budget(null, { now: NOW }), key: 'x', fetch: call, now: NOW, log: quiet });
    expect(call).toHaveBeenCalledOnce();
    expect(file.places).toEqual([]);
  });

  it('makes no more than the daily number of calls', async () => {
    const call = vi.fn(async () => ok({ places: [] }));
    const many = Array.from({ length: 50 }, (_, i) => ({ ...kiln, id: `k${i}` }));
    await refresh({ restaurants: many, file: { places: [] }, budget: new Budget(null, { now: NOW, daily: 4 }), key: 'x', fetch: call, now: NOW, log: quiet });
    expect(call).toHaveBeenCalledTimes(4);
  });

  it('never prints the key', async () => {
    const lines = [];
    await refresh({
      restaurants: [kiln], file: { places: [] }, budget: new Budget(null, { now: NOW }), key: 'SECRET', now: NOW,
      fetch: async () => { throw new Error('failed with SECRET'); }, log: (line) => lines.push(line)
    });
    expect(lines.join()).not.toContain('SECRET');
  });
});

describe('hours', () => {
  it('turns Google periods into a week, Sunday first to Monday first', () => {
    const periods = [
      { open: at(0, 12), close: at(0, 18) },
      { open: at(5, 18), close: at(6, 1) },
      { open: at(6, 18), close: at(0, 0) }
    ];
    expect(hoursFromPeriods(periods)).toBe('Mo-Th off; Fr 18:00-01:00; Sa 18:00-00:00; Su 12:00-18:00');
  });

  it('knows round the clock from no hours at all', () => {
    expect(hoursFromPeriods([{ open: at(0, 0) }])).toBe('Mo-Su 00:00-24:00');
    expect(hoursFromPeriods(undefined)).toBeNull();
  });

  it('reads special days, open and shut', () => {
    const date = (day) => ({ year: 2026, month: 12, day });
    const current = {
      specialDays: [{ date: date(24) }, { date: date(25) }],
      periods: [{ open: { ...at(4, 12), date: date(24) }, close: { ...at(4, 16), date: date(24) } }]
    };
    expect(specialFromCurrent(current)).toEqual({ '2026-12-24': '12:00-16:00', '2026-12-25': 'off' });
  });
});

describe('matching', () => {
  it('wants the name and the place', () => {
    expect(matchPlace(kiln, [found()])?.id).toBe('G1');
    expect(matchPlace(kiln, [found({ location: { latitude: 51.52, longitude: -0.1361 } })])).toBeNull();
    expect(matchPlace(kiln, [found({ displayName: { text: 'Smoking Goat' } })])).toBeNull();
  });

  it('forgives accents, generic words and branches', () => {
    expect(sameName('Café Murano', 'Cafe Murano Covent Garden')).toBe(true);
    expect(sameName('The Kiln Restaurant', 'Kiln')).toBe(true);
    expect(sameName('Bao Bar', 'Mr Bar')).toBe(false);
    expect(sameName('麻辣', '麻辣')).toBe(true);
  });
});

describe('applyPlace', () => {
  const open = { ids: ['k'], name: 'Kiln', hours: 'Mo-Su 12:00-22:00', googleId: 'G1', doubt: true };

  it('marks a closure, and clears the doubt', () => {
    expect(applyPlace(open, found({ businessStatus: 'CLOSED_PERMANENTLY' }), '2026-12-21')).toEqual({
      ids: ['k'], name: 'Kiln', googleId: 'G1', checked: '2026-12-21', closed: 'permanent', since: '2026-12'
    });
  });

  it('does not claim to know when a place it had never seen open closed', () => {
    const { googleId, ...unseen } = open;
    expect(applyPlace(unseen, found({ businessStatus: 'CLOSED_PERMANENTLY' }), '2026-12-21').since).toBeUndefined();
  });

  it('keeps what we already knew about a closure', () => {
    const gone = { ids: ['k'], name: 'Kiln', closed: 'permanent', since: '2024-05', note: 'Lease ended.', source: 'https://e.com' };
    expect(applyPlace(gone, found({ businessStatus: 'CLOSED_PERMANENTLY' }), '2026-12-21')).toMatchObject({ since: '2024-05', note: 'Lease ended.' });
  });

  it('reopens a place, and keeps old hours when Google has none', () => {
    expect(applyPlace({ ...open, closed: 'temporary' }, found(), '2026-12-21')).toEqual({
      ids: ['k'], name: 'Kiln', googleId: 'G1', checked: '2026-12-21', hours: 'Mo-Su 12:00-22:00'
    });
  });

  it('keeps an announced break until its end date, whatever Google says', () => {
    const away = { ...open, doubt: undefined, closed: 'temporary', until: '2027-01-07', note: 'Winter break.', source: 'https://e.com' };
    expect(applyPlace(away, found(), '2026-12-22')).toMatchObject({ closed: 'temporary', until: '2027-01-07', note: 'Winter break.', source: 'https://e.com', hours: 'Mo-Su 12:00-22:00' });
    expect(applyPlace(away, found(), '2027-01-07').closed).toBe('temporary');
    expect(applyPlace(away, found(), '2027-01-08').closed).toBeUndefined();
    expect(applyPlace(away, found({ businessStatus: 'CLOSED_PERMANENTLY' }), '2026-12-22').closed).toBe('permanent');
  });

  it('spots a rename: the same listing under another name', () => {
    expect(applyPlace(open, found({ displayName: { text: 'Ember' } }), '2026-12-21').nowCalled).toBe('Ember');
    expect(applyPlace(open, found({ displayName: { text: 'Kiln Soho' } }), '2026-12-21').nowCalled).toBeUndefined();
  });
});

describe('aboutPlace', () => {
  const food = ['restaurant', 'food', 'point_of_interest'];
  const pounds = (from, to) => ({ startPrice: { currencyCode: 'GBP', units: from }, ...(to ? { endPrice: { currencyCode: 'GBP', units: to } } : {}) });

  it('takes the rating, kind of food, price and description', () => {
    expect(aboutPlace(found({
      types: ['thai_restaurant', ...food], primaryType: 'thai_restaurant', primaryTypeDisplayName: { text: 'Thai restaurant' },
      rating: 4.6, userRatingCount: 765, priceLevel: 'PRICE_LEVEL_MODERATE', priceRange: pounds('20', '30'), editorialSummary: { text: 'Clay pots.' }
    }))).toEqual({ rating: 4.6, ratings: 765, kind: 'Thai', price: '$$', spend: '£20–30', text: 'Clay pots.' });
  });

  it('writes a price with no top, and leaves out one it cannot read', () => {
    expect(aboutPlace({ types: food, priceRange: pounds('100') }).spend).toBe('£100+');
    expect(aboutPlace({ types: food, priceRange: { startPrice: { currencyCode: 'EUR', units: '10' } } })).toBeNull();
    expect(aboutPlace({ types: food })).toBeNull();
  });

  it('takes the website and phone', () => {
    expect(aboutPlace({ types: food, websiteUri: 'https://kiln.test/', nationalPhoneNumber: '020 7234 3456' })).toEqual({
      website: 'https://kiln.test/', phone: '020 7234 3456'
    });
  });

  it('looks past a plain "Restaurant" for the cuisine', () => {
    const plain = { primaryType: 'restaurant', primaryTypeDisplayName: { text: 'Restaurant' } };
    expect(aboutPlace({ ...plain, types: ['brunch_restaurant', 'middle_eastern_restaurant', ...food] }).kind).toBe('Middle Eastern');
    expect(aboutPlace({ ...plain, types: food })).toBeNull();
    expect(aboutPlace({ types: ['coffee_shop', 'food'], primaryType: 'coffee_shop', primaryTypeDisplayName: { text: 'Coffee Shop' } }).kind).toBe('Coffee shop');
  });

  it('says nothing of a building, or a nursery with the same name', () => {
    expect(aboutPlace({ types: ['premise', 'street_address'], rating: 5, userRatingCount: 1 })).toBeNull();
    expect(aboutPlace({ types: ['preschool', 'point_of_interest'], rating: 5, userRatingCount: 9 })).toBeNull();
  });

  it('is replaced at each check, and dropped once a place has closed for good', () => {
    const record = { ids: ['k'], name: 'Kiln', googleId: 'G1', google: { rating: 4.1, ratings: 10, text: 'Old.' } };
    const fresh = found({ types: food, rating: 4.4, userRatingCount: 12 });
    expect(applyPlace(record, fresh, '2026-12-21').google).toEqual({ rating: 4.4, ratings: 12 });
    expect(applyPlace(record, { ...fresh, businessStatus: 'CLOSED_PERMANENTLY' }, '2026-12-21').google).toBeUndefined();
  });
});

describe('queue', () => {
  it('goes by who has waited longest, and leaves hand-made records and old closures alone', () => {
    const r = (id) => ({ ...kiln, id });
    const places = [
      { ids: ['recent'], googleId: 'a', checked: '2026-12-20' },
      { ids: ['old'], googleId: 'b', checked: '2026-11-01' },
      { ids: ['hand'], by: 'hand' },
      { ids: ['gone'], closed: 'permanent', googleId: 'c', checked: '2026-12-01' },
      { ids: ['reported'], closed: 'permanent', source: 'https://e.com', checked: '2026-12-01' },
      { ids: ['unproven'], closed: 'permanent', checked: '2026-12-01' },
      { ids: ['asked'], closed: 'permanent', checked: '2026-12-01', tried: '2026-12-02' },
      { ids: ['doubt'], doubt: true, checked: '2026-12-21' },
      { ids: ['known'], checked: '2026-12-21' }
    ];
    expect(queue(['recent', 'old', 'hand', 'gone', 'reported', 'asked', 'known', 'doubt', 'unproven', 'new'].map(r), places, NOW).map((q) => q.restaurant.id)).toEqual([
      'unproven', 'doubt', 'new', 'known', 'old', 'recent'
    ]);
  });
});
