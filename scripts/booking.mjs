// Which booking links are worth showing.
//
// Eater attaches these automatically and matches them loosely: some lead to a
// same-named restaurant in Florida or Boston, some to an unrelated London one, and
// some to a page that has gone. A Book button that reserves a table at the wrong
// restaurant is worse than none, so a link has to earn its place.

/** Venues that no longer exist on SevenRooms (404 when checked, December 2026). */
const GONE = new Set([
  'brawn', 'bouchonracinefarringdon', 'thecloveclublondon', 'berberandq', 'casafofo', 'chezbruce', 'daterralondon',
  'darjeelingexpress', 'homeslicenealsyard', 'latrompette', 'oren', 'legare', 'carousellondon', 'twolightscloveclub'
]);

/** Links that pass the name test but lead elsewhere: [venue, part of the address they are wrong for]. */
const WRONG = [
  ['theconnaughtcigarmerchants', ''], // The Connaught's cigar shop, given for its bar
  ['francomancawimbledon', 'Bedford Hill'], // another branch
  ['nandinechurchstreet', 'Vestry R'], // another branch
  ['linastoressoho', 'Brewer St'], // the Greek Street restaurant, given for the deli
  ['forzawine', 'Copeland'] // Forza Win's sister restaurant
];

// Words that say what or where a place is rather than which one it is.
const GENERIC = new Set(
  ('the and restaurant restaurants bar cafe grill kitchen pub dining room rooms london uk house wine pizzeria pizza ' +
    'soho mayfair shoreditch chelsea borough market covent garden kings cross marylebone islington hackney brixton ' +
    'camberwell clapton maison hotel').split(' ')
);

const plain = (text) =>
  String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/\bbrothers\b/g, 'bros');
const squash = (text) => plain(text).replace(/[^a-z0-9]/g, '');

/** The part of a booking URL that names the venue, or '' if we do not trust the site. */
export function bookingVenue(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return '';
  }
  const host = parsed.hostname.replace(/^www\./, '');
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (host === 'sevenrooms.com' && /^(explore|reservations)$/.test(parts[0])) return squash(parts[1]);
  // The .co.uk site only: every opentable.com link in the data is an American namesake.
  if (host === 'opentable.co.uk') return squash(parts[0] === 'r' ? parts[1] : parts[0]);
  return '';
}

/** Does the venue in the link go by this restaurant's name? */
export function venueMatches(venue, name) {
  const words = plain(name).split(/[^a-z0-9]+/).filter(Boolean);
  if (!venue || !words.length) return false;
  const telling = words.filter((word) => !GENERIC.has(word) && (word.length > 2 || /\d/.test(word)));
  // "The Garden Cafe" has no telling word, so all of it has to be there.
  if (!telling.length) return venue.includes(squash(name).replace(/^the/, ''));
  const found = telling.filter((word) => venue.includes(word));
  if (!found.length) return false;
  // Most of the name is in the link ("Bao Borough" / baoborough)...
  if (found.join('').length / telling.join('').length >= 0.6) return true;
  // ...or most of the link is in the name ("Mamuska! Polish Kitchen and Bar" / mamuska).
  let rest = venue;
  for (const word of [...found, ...GENERIC].sort((a, b) => b.length - a.length)) rest = rest.replace(word, '');
  return rest.length / venue.length <= 0.4;
}

/**
 * The distinct, trustworthy booking links of one merged restaurant, each named after
 * the entry it came from so two of them can be told apart.
 * @param {Array<{name:string, address?:string, bookingUrl?:string}>} entries
 * @returns {Array<{name:string, url:string}>}
 */
export function bookingLinks(entries) {
  // "Dish @ Restaurant" and "Restaurant at Hotel": either half may be the one that takes
  // bookings. Any entry's name will do, as guides word the same place differently.
  const names = entries.flatMap(({ name }) => [name, ...String(name).split(/\s+(?:@|at)\s+/i)]);
  const byVenue = new Map();
  for (const { name, address, bookingUrl } of entries) {
    const venue = bookingVenue(bookingUrl);
    if (!venue || byVenue.has(venue) || GONE.has(venue)) continue;
    if (WRONG.some(([slug, where]) => slug === venue && String(address).includes(where))) continue;
    if (names.some((candidate) => venueMatches(venue, candidate))) {
      byVenue.set(venue, { name, url: bookingUrl.replace(/^http:/, 'https:') });
    }
  }
  return [...byVenue.values()];
}
