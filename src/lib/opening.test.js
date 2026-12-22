import { describe, expect, it } from 'vitest';
import {
  clockText, durationText, holidayCaveat, laterTime, londonClock, londonInput, londonTime, openingStatus, serviceTime, statusText, weekHours, whenText
} from './opening.js';

// Monday first: shut Monday; lunch and dinner Tue–Thu; late Fri and Sat; Sunday lunch.
const split = [[720, 900], [1050, 1350]];
const place = {
  lat: 51.5, lon: -0.1,
  hours: [[], split, split, split, [[1080, 1500]], [[1080, 1500]], [[720, 1080]]]
};
const always = { ...place, hours: Array(7).fill([[0, 1440]]) };
const status = (when, restaurant = place, extra = {}) => openingStatus(restaurant, { now: londonTime(when), ...extra });
const say = (...args) => {
  const { lead, rest } = statusText(status(...args));
  return rest ? `${lead} · ${rest}` : lead;
};

describe('London time', () => {
  it('keeps to London whatever the season', () => {
    expect(new Date(londonTime('2026-12-22T19:30')).toISOString()).toBe('2026-12-22T19:30:00.000Z');
    expect(new Date(londonTime('2026-07-01T19:30')).toISOString()).toBe('2026-07-01T18:30:00.000Z');
    expect(londonInput(londonTime('2026-07-01T19:30'))).toBe('2026-07-01T19:30');
    expect(londonClock(londonTime('2026-07-01T00:10')).minute).toBe(10);
    expect(londonTime('')).toBeNull();
  });
});

describe('open or closed at this hour', () => {
  it('follows the week', () => {
    expect(say('2026-12-22T13:00')).toBe('Open · until 15:00');
    expect(say('2026-12-22T16:00')).toBe('Closed · opens 17:30');
    expect(say('2026-12-22T23:00')).toBe('Closed · opens tomorrow 12:00');
    expect(say('2026-12-21T13:00')).toBe('Closed · opens tomorrow 12:00'); // Monday
    expect(say('2026-12-27T19:00')).toBe('Closed · opens Tue 12:00'); // Sunday night
  });

  it('counts the small hours as the night before', () => {
    expect(say('2026-12-19T00:15')).toBe('Open · until 01:00');
    expect(status('2026-12-19T01:30').state).toBe('shut');
  });

  it('is too late with under half an hour to go', () => {
    expect(status('2026-12-22T22:00').state).toBe('open');
    expect(say('2026-12-22T22:01')).toBe('Closes 22:30 · too late to eat');
    expect(status('2026-12-22T22:01').faded).toBe(true);
  });

  it('lets you in a few minutes before it opens', () => {
    expect(status('2026-12-22T17:15').faded).toBe(false);
    expect(status('2026-12-22T17:14').faded).toBe(true);
  });

  it('knows round the clock', () => {
    expect(say('2026-12-22T23:50', always)).toBe('Open · 24 hours');
  });

  it('puts special days before the usual ones', () => {
    const xmas = { ...place, special: { '2026-12-23': [] } };
    expect(status('2026-12-23T13:00', xmas).state).toBe('shut');
    expect(status('2026-12-23T13:00').state).toBe('open');
  });

  it('survives a week that never opens', () => {
    expect(say('2026-12-22T13:00', { ...place, hours: Array(7).fill([]) })).toBe('Closed');
  });
});

it('says how long something takes', () => {
  expect([0, 34, 60, 80].map(durationText)).toEqual(['1 min', '34 min', '1 hr', '1 hr 20']);
});

describe('by the time you get there', () => {
  it('knows which timetable the trains are running to', () => {
    expect(serviceTime(londonTime('2026-12-21T09:59'))).toEqual({ minute: 599, dayType: 0 }); // Monday
    expect(serviceTime(londonTime('2026-12-25T23:00'))).toEqual({ minute: 1380, dayType: 0 });
    expect(serviceTime(londonTime('2026-12-26T00:10'))).toEqual({ minute: 10, dayType: 1 });
    expect(serviceTime(londonTime('2026-12-27T13:00'))).toEqual({ minute: 780, dayType: 2 });
  });

  it('is closed if it shuts on your way', () => {
    // 45 minutes away: open at 14:30, shut at 15:00, there at 15:15.
    expect(say('2026-12-22T14:30', place, { journey: 45 })).toBe('Closes 15:00 · you’d arrive about 15:15');
    expect(status('2026-12-22T14:30', place, { journey: 45 }).faded).toBe(true);
    expect(status('2026-12-22T14:30').faded).toBe(false);
  });

  it('is open if it opens on your way', () => {
    expect(say('2026-12-22T17:00', place, { journey: 45 })).toBe('Open when you arrive · until 22:30');
  });

  it('ignores a journey too long to be setting off on', () => {
    expect(status('2026-12-22T14:00', place, { journey: 900 }).travel).toBe(0);
  });

  it('ignores the journey for a time you chose', () => {
    const then = status('2026-12-22T09:00', place, { at: londonTime('2026-12-25T19:00'), journey: 45 });
    expect(then).toMatchObject({ state: 'open', travel: 0 });
    expect(statusText(then)).toEqual({ lead: 'Open then', rest: 'until 01:00' });
  });
});

describe('closed for longer', () => {
  it('fades both kinds, whatever the hour', () => {
    expect(status('2026-12-22T13:00', { ...place, closed: 'permanent' })).toEqual({ state: 'gone', faded: true });
    expect(status('2026-12-22T13:00', { ...place, closed: 'temporary' })).toMatchObject({ state: 'paused', faded: true });
  });

  it('lets a break end by itself', () => {
    const xmas = { ...place, closed: 'temporary', closedUntil: '2026-12-27' };
    expect(say('2026-12-27T13:00', xmas)).toBe('Temporarily closed · until 27 Dec');
    expect(status('2026-12-29T13:00', xmas).state).toBe('open');
    expect(status('2026-12-27T13:00', xmas, { at: londonTime('2026-12-29T13:00') }).state).toBe('open');
  });

  it('never fades a place whose hours it does not know', () => {
    expect(status('2026-12-22T04:00', { lat: 51.5, lon: -0.1 })).toEqual({ state: 'unknown', faded: false });
  });
});

describe('wording', () => {
  it('names a time as briefly as it can', () => {
    const now = londonTime('2026-12-21T10:00');
    expect(whenText(londonTime('2026-12-21T19:30'), now)).toBe('19:30');
    expect(whenText(londonTime('2026-12-22T19:30'), now)).toBe('tomorrow 19:30');
    expect(whenText(londonTime('2026-12-26T13:00'), now)).toBe('Sat 13:00');
    expect(whenText(londonTime('2026-12-31T20:00'), now)).toBe('31/12 20:00');
    expect(clockText(1500)).toBe('01:00');
  });

  it('lists the week from today', () => {
    const week = weekHours({ ...place, special: { '2026-12-25': [] } }, londonTime('2026-12-22T13:00'));
    expect(week[0]).toEqual({ name: 'Tuesday', today: true, special: false, text: '12:00–15:00, 17:30–22:30' });
    expect(week[3]).toMatchObject({ name: 'Friday', special: true, text: 'Closed' });
    expect(weekHours({}, 0)).toEqual([]);
  });

  it('warns about usual hours at Christmas, unless it has the real ones', () => {
    expect(holidayCaveat(place, status('2026-12-24T13:00'))).toBe('Christmas Eve');
    expect(holidayCaveat(place, status('2026-12-22T13:00'))).toBe('');
    const known = { ...place, special: { '2026-12-24': [[720, 900]] } };
    expect(holidayCaveat(known, status('2026-12-24T13:00', known))).toBe('');
  });
});

describe('laterTime', () => {
  const later = (text) => londonInput(laterTime(londonTime(text)));
  it('is dinner tonight, then later tonight, then dinner tomorrow', () => {
    expect(later('2026-12-22T11:00')).toBe('2026-12-22T19:30');
    expect(later('2026-12-22T18:30')).toBe('2026-12-22T19:30');
    expect(later('2026-12-22T19:10')).toBe('2026-12-22T20:00');
    expect(later('2026-12-22T21:00')).toBe('2026-12-22T21:30');
    expect(later('2026-12-22T21:20')).toBe('2026-12-23T19:30');
  });
});
