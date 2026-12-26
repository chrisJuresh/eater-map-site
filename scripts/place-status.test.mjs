import { describe, expect, it, vi } from 'vitest';
import { formatHours, indexStatus, parseHours, parseSessions, placeFor, statusFields } from './place-status.mjs';

const WEEK = 'Mo off; Tu-Th 12:00-15:00,17:30-22:30; Fr-Sa 18:00-01:00; Su 12:00-18:00';

describe('parseHours', () => {
  it('reads days, split services and closing past midnight', () => {
    const week = parseHours(WEEK);
    expect(week[0]).toEqual([]);
    expect(week[2]).toEqual([[720, 900], [1050, 1350]]);
    expect(week[5]).toEqual([[1080, 1500]]);
  });

  it('round-trips', () => {
    expect(formatHours(parseHours(WEEK))).toBe(WEEK);
    expect(formatHours(parseHours('Mo-Su 00:00-24:00'))).toBe('Mo-Su 00:00-24:00');
    expect(formatHours(parseHours('Mo-Su 17:00-00:00'))).toBe('Mo-Su 17:00-00:00');
  });

  it('reads lists of days and ranges that wrap the weekend', () => {
    const week = parseHours('Fr-Mo 09:00-17:00; Tu,We,Th off');
    expect(week.map((d) => d.length)).toEqual([1, 0, 0, 0, 1, 1, 1]);
  });

  it('joins sessions that overlap', () => {
    expect(parseSessions('18:00-23:00,17:00-22:00')).toEqual([[1020, 1380]]);
  });

  it('refuses what it cannot read rather than guess', () => {
    for (const bad of ['Mo-Fr 12-3', 'Mo-Su late', 'Mo-Fr 12:00-15:00', 'weekdays 12:00-15:00', 'Mo-Su 25:00-26:00', 'Mo-Su off']) {
      expect(() => parseHours(bad), bad).toThrow();
    }
  });
});

describe('choosing a record', () => {
  const place = (extra) => ({ ids: ['a', 'b'], name: 'X', ...extra });

  it('finds a restaurant by any of its guide entries', () => {
    const byId = indexStatus({ places: [place({ closed: 'permanent' })] });
    expect(placeFor(byId, ['z', 'b']).closed).toBe('permanent');
    expect(placeFor(byId, ['z'])).toBeNull();
    expect(placeFor(indexStatus(null), ['a'])).toBeNull();
  });

  it('prefers a correction made by hand, then the latest check', () => {
    const hand = place({ by: 'hand', checked: '2026-01-01' });
    const old = place({ checked: '2026-02-01' });
    const recent = place({ checked: '2026-03-01' });
    expect(indexStatus({ places: [old, recent] }).get('a')).toBe(recent);
    expect(indexStatus({ places: [hand, recent] }).get('a')).toBe(hand);
    expect(indexStatus({ places: [recent, hand] }).get('a')).toBe(hand);
  });
});

describe('statusFields', () => {
  it('leaves the hours off a closed place', () => {
    const fields = statusFields({ name: 'X', closed: 'permanent', note: 'Gone.', source: 'https://e.com', hours: WEEK, checked: '2026-12-21' });
    expect(fields).toEqual({ closed: 'permanent', closedNote: 'Gone.', closedSource: 'https://e.com', checked: '2026-12-21' });
  });

  it('only links to a real web page', () => {
    expect(statusFields({ name: 'X', closed: 'permanent', source: 'javascript:alert(1)' })).toEqual({ closed: 'permanent' });
  });

  it('keeps the hours of a place that is only shut until a date', () => {
    const fields = statusFields({ name: 'X', closed: 'temporary', until: '2027-01-07', hours: WEEK });
    expect(fields).toMatchObject({ closed: 'temporary', closedUntil: '2027-01-07' });
    expect(fields.hours).toHaveLength(7);
  });

  it('carries what Google says, unless the place is gone', () => {
    const google = { rating: 4.6, ratings: 765 };
    expect(statusFields({ name: 'X', google })).toEqual({ google });
    expect(statusFields({ name: 'X', google: { ...google, website: 'https://x.test', phone: '1' } })).toEqual({ google });
    expect(statusFields({ name: 'X', google: { phone: '1' } })).toEqual({});
    expect(statusFields({ name: 'X', closed: 'temporary', google })).toEqual({ closed: 'temporary', google });
    expect(statusFields({ name: 'X', closed: 'permanent', google })).toEqual({ closed: 'permanent' });
  });

  it('carries special days', () => {
    expect(statusFields({ name: 'X', hours: WEEK, special: { '2026-12-25': 'off' } }).special).toEqual({ '2026-12-25': [] });
  });

  it('says what a renamed place is called now, and which may have closed', () => {
    expect(statusFields({ name: 'X', nowCalled: 'Y', note: 'Same owners.' })).toEqual({ nowCalled: 'Y', renameNote: 'Same owners.' });
    expect(statusFields({ name: 'X', doubt: true })).toEqual({ mayHaveClosed: true });
  });

  it('drops hours with a typo and says so', () => {
    const warn = vi.fn();
    expect(statusFields({ name: 'X', hours: 'Mo-Su 12-3', checked: '2026-12-21' }, warn)).toEqual({ checked: '2026-12-21' });
    expect(warn).toHaveBeenCalledOnce();
  });
});
