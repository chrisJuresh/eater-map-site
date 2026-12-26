// Which restaurants have closed, and when the others are open.
//
// Lives in place-status.json in the private data repo, apart from the scraped
// guides, because it is checked far more often (data-pipeline/scripts/
// refresh-status.mjs) and is meant to be corrected by hand:
//
//   { "places": [{
//       "ids": ["…"],                 every guide entry for the place
//       "name": "Kiln",               for the reader only
//       "closed": "permanent",        or "temporary"; absent when trading
//       "until": "2027-01-07",       a temporary closure that ends by itself
//       "since": "2024-05", "note": "…", "source": "https://…",
//       "hours": "Mo off; Tu-Sa 12:00-15:00,17:30-23:00; Su 12:00-21:00",
//       "hoursFrom": "osm",         from OpenStreetMap, so perhaps old
//       "special": { "2026-12-25": "off" },
//       "nowCalled": "…",             renamed where it stands by the same people
//       "doubt": true,              signs it may have closed, but no proof
//       "google": {                 what Google Maps says of it; every part optional
//         "rating": 4.6, "ratings": 765, "kind": "Indian",
//         "price": "$$", "spend": "£20–30", "text": "…",
//         "website": "https://…", "phone": "020 …" },   see contacts.mjs
//       "checked": "2026-12-21",
//       "by": "hand"                  never overwritten by a refresh
//   }] }
//
// Records are keyed by every guide entry of a restaurant, not by the merged one:
// a new scrape can change which entry a merge is named after.

const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

const minutes = (text) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m || Number(m[1]) > 24 || Number(m[2]) > 59) throw new Error(`bad time "${text}"`);
  return Number(m[1]) * 60 + Number(m[2]);
};

/** "12:00-15:00,18:00-01:00" → [[720, 900], [1080, 1500]]; "off" → []. */
export function parseSessions(text) {
  if (/^(off|closed)$/i.test(text.trim())) return [];
  const sessions = text
    .split(',')
    .map((range) => {
      const ends = range.split('-');
      if (ends.length !== 2) throw new Error(`bad range "${range}"`);
      const [opens, closes] = ends.map(minutes);
      if (opens >= 1440 || opens === closes) throw new Error(`bad range "${range}"`);
      return [opens, closes > opens ? closes : closes + 1440];
    })
    .sort((a, b) => a[0] - b[0]);
  // Two listings of one evening ("17:00-22:00,18:00-23:00") are one session.
  return sessions.reduce((out, [opens, closes]) => {
    const last = out.at(-1);
    if (last && opens <= last[1]) last[1] = Math.max(last[1], closes);
    else out.push([opens, closes]);
    return out;
  }, []);
}

/** A week in the form opening.js reads: seven lists of sessions, Monday first.
 *  Throws on anything it does not understand, and on a day left out. */
export function parseHours(text) {
  const week = Array(7).fill(null);
  for (const rule of text.split(';').map((r) => r.trim()).filter(Boolean)) {
    const m = /^([A-Z][a-z](?:[-,\s]*[A-Z][a-z])*)\s+(.+)$/.exec(rule);
    if (!m) throw new Error(`bad rule "${rule}"`);
    const sessions = parseSessions(m[2]);
    for (const part of m[1].split(',')) {
      const [from, to = from] = part.split('-').map((d) => DAYS.indexOf(d.trim()));
      if (from < 0 || to < 0) throw new Error(`bad days "${m[1]}"`);
      for (let d = from; ; d = (d + 1) % 7) {
        week[d] = sessions.map((s) => [...s]);
        if (d === to) break;
      }
    }
  }
  const missing = DAYS.filter((_, i) => !week[i]);
  if (missing.length) throw new Error(`no hours for ${missing.join(', ')}`);
  if (week.every((d) => !d.length)) throw new Error('never open');
  return week;
}

const clock = (m) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export const formatSessions = (sessions) =>
  sessions.map(([o, c]) => `${clock(o)}-${c === 1440 && o === 0 ? '24:00' : clock(c)}`).join(',') || 'off';

/** The reverse of `parseHours`, with runs of like days joined up. */
export function formatHours(week) {
  const text = week.map(formatSessions);
  const rules = [];
  for (let from = 0; from < 7; ) {
    let to = from;
    while (to < 6 && text[to + 1] === text[from]) to++;
    rules.push(`${DAYS[from]}${to > from ? `-${DAYS[to]}` : ''} ${text[from]}`);
    from = to + 1;
  }
  return rules.join('; ');
}

/** Which record speaks for a restaurant: one made by hand, else the latest. */
const better = (a, b) =>
  (a.by === 'hand') !== (b.by === 'hand') ? a.by === 'hand' : (a.checked || '') > (b.checked || '');

/** Index the file for `statusFields`. */
export function indexStatus(file) {
  const byId = new Map();
  for (const place of file?.places ?? []) {
    for (const id of place.ids) if (!byId.has(id) || better(place, byId.get(id))) byId.set(id, place);
  }
  return byId;
}

export const placeFor = (byId, ids) =>
  ids.map((id) => byId.get(id)).filter(Boolean).reduce((best, place) => (best && !better(place, best) ? best : place), null);

/** What a merged restaurant carries into the app. A record with hours that do not
 *  parse loses only its hours: a typo must not take the site down. */
export function statusFields(place, warn = console.warn) {
  if (!place) return {};
  const out = {};
  if (place.checked) out.checked = place.checked;
  if (place.google && place.closed !== 'permanent') {
    const { website, phone, ...google } = place.google; // contacts.mjs has used these
    if (Object.keys(google).length) out.google = google;
  }
  if (place.closed) {
    out.closed = place.closed;
    if (place.closed === 'temporary' && /^\d{4}-\d\d-\d\d$/.test(place.until || '')) out.closedUntil = place.until;
    if (place.note) out.closedNote = place.note;
    if (/^https?:\/\//.test(place.source || '')) out.closedSource = place.source;
    // One with an end needs its hours for afterwards.
    if (!out.closedUntil) return out;
  }
  if (place.nowCalled) {
    out.nowCalled = place.nowCalled;
    if (place.note) out.renameNote = place.note;
  }
  if (place.doubt) out.mayHaveClosed = true;
  if (!place.hours) return out;
  try {
    out.hours = parseHours(place.hours);
    if (place.hoursFrom === 'osm') out.hoursFromOsm = true;
    const special = Object.entries(place.special ?? {}).map(([date, text]) => [date, parseSessions(text)]);
    if (special.length) out.special = Object.fromEntries(special);
  } catch (error) {
    delete out.hours;
    warn(`[place-status] ${place.name}: ${error.message}`);
  }
  return out;
}
