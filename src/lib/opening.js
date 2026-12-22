// "Will it be open when I get there?"
//
// One question covers every way a restaurant can be closed to you: shut for good,
// shut for now, shut at this hour, or open now but not by the time you arrive. It
// is asked of the ARRIVAL time, not the clock, so a place that opens while you are
// on your way counts as open, and one about to close does not.
//
// Hours come with the data (scripts/place-status.mjs), so this works offline.
// `hours` is seven lists of [opens, closes], Monday first, in minutes after
// midnight; closing past midnight runs over 1440. `special` replaces a whole day
// by date ("2026-12-25": []). Every restaurant is in Great Britain, so times are
// London's whatever the phone is set to.

import {
  EARLY_ENTRY_MINUTES,
  LAST_ENTRY_MINUTES,
  TRAVEL_IGNORE_MINUTES,
  TRANSIT_BASE_MINUTES,
  TRANSIT_MINUTES_PER_KM,
  WALK_METRES_PER_MINUTE,
  WALK_ROUTE_FACTOR
} from './constants.js';
import { metresBetween } from './stations.js';

const DAY = 1440;
const DAY_MS = 86400000;
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const londonParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});

/** London wall clock: `day` counts days since 1970, `minute` is since midnight. */
export function londonClock(ms) {
  const p = Object.fromEntries(londonParts.formatToParts(ms).map(({ type, value }) => [type, Number(value)]));
  return { day: Date.UTC(p.year, p.month - 1, p.day) / DAY_MS, minute: p.hour * 60 + p.minute };
}

/** The moment a London date and time ("2026-12-24T19:00") names. */
export function londonTime(text) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(text)) return null;
  const wall = Date.parse(`${text}:00Z`);
  if (!Number.isFinite(wall)) return null;
  const { day, minute } = londonClock(wall);
  return wall - (day * DAY_MS + minute * 60000 - wall);
}

/** The reverse, in the form a datetime-local input takes. */
export function londonInput(ms) {
  const { day, minute } = londonClock(ms);
  return new Date(day * DAY_MS + minute * 60000).toISOString().slice(0, 16);
}

const isoDate = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);
const weekday = (day) => (((day + 3) % 7) + 7) % 7; // 1 January 1970 was a Thursday; Monday is 0

const sessionsOn = (restaurant, day) => restaurant.special?.[isoDate(day)] ?? restaurant.hours[weekday(day)] ?? [];

/** Door-to-door minutes: on foot when that is quicker, otherwise public transport.
 *  A rough figure from the distance alone, so it needs no network. */
export function travelMinutes(from, to) {
  const metres = metresBetween(from, to);
  const walk = (metres * WALK_ROUTE_FACTOR) / WALK_METRES_PER_MINUTE;
  return Math.round(Math.min(walk, TRANSIT_BASE_MINUTES + (metres / 1000) * TRANSIT_MINUTES_PER_KM));
}

/** The session under way at `minute` of `day`, running from the night before if
 *  need be, with its end in minutes from that moment. */
function sessionAt(restaurant, day, minute) {
  for (const back of [0, 1]) {
    for (const [opens, closes] of sessionsOn(restaurant, day - back)) {
      const at = minute + back * DAY;
      if (at < opens || at >= closes) continue;
      let left = closes - at;
      // Open round the clock, or straight on past midnight: follow it into the next day.
      for (let next = day - back + 1; closes === DAY && left < 7 * DAY; next++) {
        const on = sessionsOn(restaurant, next).find(([start]) => start === 0);
        if (!on) break;
        left += on[1];
        if (on[1] !== DAY) break;
      }
      return { closesIn: left };
    }
  }
  return null;
}

/** Minutes until it next opens, within a week. */
function nextOpening(restaurant, day, minute) {
  for (let ahead = 0; ahead <= 7; ahead++) {
    for (const [opens] of sessionsOn(restaurant, day + ahead)) {
      const wait = ahead * DAY + opens - minute;
      if (wait > 0) return wait;
    }
  }
  return null;
}

/**
 * Where a restaurant stands for someone setting off from `from` at `now`.
 *
 * `state`: 'gone' (shut for good) · 'paused' (shut for now) · 'shut' (closed then) ·
 * 'late' (open, but you would arrive as it closes) · 'open' · 'unknown' (no hours).
 * All but the last two are faded on the map.
 *
 * @param {any} restaurant
 * @param {{ now: number, at?: number | null, from?: {lat:number,lon:number} | null }} moment
 *   `at` is a chosen arrival time; without one it is now plus the journey.
 */
export function openingStatus(restaurant, { now, at = null, from = null }) {
  if (restaurant.closed === 'permanent') return { state: 'gone', faded: true };
  // Shut for now, unless that is over by the time in question.
  if (restaurant.closed && !(restaurant.closedUntil < isoDate(londonClock(at ?? now).day))) return { state: 'paused', faded: true, until: restaurant.closedUntil };
  if (!restaurant.hours) return { state: 'unknown', faded: false };

  let travel = 0;
  if (at === null && from) {
    const minutes = travelMinutes(from, restaurant);
    // Looking at London from the other end of the country is planning, not setting off.
    if (minutes <= TRAVEL_IGNORE_MINUTES) travel = minutes;
  }
  const start = at ?? now;
  const { day, minute } = londonClock(start + travel * 60000);
  const session = sessionAt(restaurant, day, minute);
  const base = { travel, day, minute, planned: at !== null };
  if (!session) {
    const wait = nextOpening(restaurant, day, minute);
    if (wait !== null && wait <= EARLY_ENTRY_MINUTES) return { ...base, state: 'open', faded: false, opens: minute + wait };
    const present = travel ? londonClock(start) : null;
    const openNow = present ? sessionAt(restaurant, present.day, present.minute) : null;
    // Open as you set off and shut when you get there: closing time is the news.
    if (openNow) return { ...base, state: 'late', faded: true, closes: present.minute + openNow.closesIn };
    return { ...base, state: 'shut', faded: true, opensIn: wait };
  }
  const closes = minute + session.closesIn;
  if (session.closesIn < LAST_ENTRY_MINUTES) return { ...base, state: 'late', faded: true, closes };
  const openAlready = !travel || Boolean(sessionAt(restaurant, ...Object.values(londonClock(start))));
  return { ...base, state: 'open', faded: false, closes, closesIn: session.closesIn, openAlready };
}

/** When "later" starts out: dinner tonight, then whatever is left of the evening on the
 *  half hour, then dinner tomorrow. */
export function laterTime(now) {
  const HALF_HOUR = 1800000;
  const tonight = londonTime(`${londonInput(now).slice(0, 10)}T19:30`);
  if (tonight - now >= HALF_HOUR) return tonight;
  const next = Math.ceil((now + HALF_HOUR) / HALF_HOUR) * HALF_HOUR;
  return next <= tonight + 4 * HALF_HOUR ? next : londonTime(`${londonInput(now + DAY_MS).slice(0, 10)}T19:30`);
}

export function clockText(minutes) {
  const m = ((minutes % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

const dateText = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** The one line the details sheet opens with: `lead` is bold, `rest` follows it. */
export function statusText(status) {
  const { state } = status;
  if (state === 'gone') return { lead: 'Permanently closed', rest: '' };
  if (state === 'paused') return { lead: 'Temporarily closed', rest: status.until ? `until ${dateText(status.until)}` : '' };
  if (state === 'unknown') return { lead: 'Opening hours unknown', rest: '' };
  const away = status.travel ? `you’d arrive about ${clockText(status.minute)}` : '';
  if (state === 'late') return { lead: `Closes ${clockText(status.closes)}`, rest: away || 'too late to eat' };
  if (state === 'shut') {
    const { opensIn, day, minute } = status;
    const lead = status.planned ? 'Closed then' : 'Closed';
    if (opensIn === null) return { lead, rest: '' };
    const opens = minute + opensIn;
    const ahead = Math.floor(opens / DAY);
    const when = ahead === 0 ? '' : ahead === 1 && !status.planned ? 'tomorrow ' : `${DAY_NAMES[weekday(day + ahead)].slice(0, 3)} `;
    return { lead, rest: `opens ${when}${clockText(opens)}` };
  }
  if (status.opens !== undefined) return { lead: `Opens ${clockText(status.opens)}`, rest: away && 'just after you’d arrive' };
  const allDay = status.closesIn >= DAY;
  if (!status.openAlready) return { lead: 'Open when you arrive', rest: allDay ? '' : `until ${clockText(status.closes)}` };
  return { lead: status.planned ? 'Open then' : 'Open', rest: allDay ? '24 hours' : `until ${clockText(status.closes)}` };
}

/** A chosen time, as briefly as it can be said: "19:30", "tomorrow 19:30", "Sat 13:00". */
export function whenText(at, now) {
  const { day, minute } = londonClock(at);
  const ahead = day - londonClock(now).day;
  const name = ahead === 0 ? '' : ahead === 1 ? 'tomorrow ' : ahead < 7 ? `${DAY_NAMES[weekday(day)].slice(0, 3)} ` : `${isoDate(day).slice(8)}/${isoDate(day).slice(5, 7)} `;
  return `${name}${clockText(minute)}`;
}

/** The week from `now`, today first, with any special days in place. */
export function weekHours(restaurant, now) {
  if (!restaurant.hours) return [];
  const { day } = londonClock(now);
  return Array.from({ length: 7 }, (_, i) => ({
    name: DAY_NAMES[weekday(day + i)],
    today: i === 0,
    special: Boolean(restaurant.special?.[isoDate(day + i)]),
    text:
      sessionsOn(restaurant, day + i)
        .map(([opens, closes]) => (closes - opens >= DAY ? '24 hours' : `${clockText(opens)}–${clockText(closes)}`))
        .join(', ') || 'Closed'
  }));
}

/** Christmas and New Year, when the usual hours are a poor guide. Easter and the
 *  other bank holidays mostly keep them. */
export function holidayName(day) {
  const date = isoDate(day).slice(5);
  return { '12-24': 'Christmas Eve', '12-25': 'Christmas Day', '12-26': 'Boxing Day', '12-31': 'New Year’s Eve', '01-01': 'New Year’s Day' }[date] ?? '';
}

/** Whether the hours used for `status` are only the usual ones on such a day. */
export function holidayCaveat(restaurant, status) {
  if (!restaurant.hours || status.day === undefined || restaurant.special?.[isoDate(status.day)]) return '';
  return holidayName(status.day);
}
