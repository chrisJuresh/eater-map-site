// A restaurant's website, phone and Google Maps link: the guides' own, unless Google
// says different. The guides go back years, so where the two disagree Google's is used;
// where they agree the guides' stays, being often the deeper link.

/** Sites where the address says nothing until you know whose page it is. */
const SHARED = /(^|\.)(facebook|instagram|twitter|x|tiktok|linktr|google)\.[a-z.]+$/;

/** What makes two links the same website: its host, and on a shared one the page too. */
function siteKey(url) {
  try {
    const { hostname, pathname } = new URL(url);
    const host = hostname.toLowerCase().replace(/^(www|m|en-gb)\./, '');
    return SHARED.test(host) ? `${host}/${pathname.split('/').filter(Boolean).join('/').toLowerCase()}` : host;
  } catch {
    return null;
  }
}

/** "(+44) 020-7234 3456", "+44 (0)20 7234 3456" and "020 7234 3456" → "2072343456". */
const phoneKey = (phone) => String(phone).replace(/\D/g, '').replace(/^(00)?44/, '').replace(/^0+/, '');

/** Ours with the one Google agrees with first, or Google's alone if it agrees with none. */
function settle(ours, theirs, keyOf) {
  const key = theirs && keyOf(theirs);
  if (!key) return ours;
  const agreed = ours.filter((value) => keyOf(value) === key);
  return agreed.length ? [...agreed, ...ours.filter((value) => !agreed.includes(value))] : [theirs];
}

/** Without the tags that tell a restaurant its visitor came from Google. */
function untagged(url) {
  if (!/^https?:\/\//i.test(url || '') || !URL.canParse(url)) return null;
  const clean = new URL(url);
  const tags = [...clean.searchParams.keys()].filter((name) => /^(utm_|y_source$)/i.test(name));
  if (!tags.length) return url;
  for (const name of tags) clean.searchParams.delete(name);
  return clean.href;
}

/** `place` is the restaurant's record in place-status.json, if it has one. */
export function contactFields({ name, websiteUrls, phones, googleMapsUrl }, place) {
  // Nothing under `google` means it is shut for good, not asked about yet, or an id that
  // may be the building rather than the restaurant.
  const google = place?.closed === 'permanent' ? null : place?.google;
  const sites = settle(websiteUrls, untagged(google?.website), siteKey);
  const numbers = settle(phones, google?.phone, phoneKey);
  return {
    phone: numbers[0] || '',
    phones: numbers,
    websiteUrl: sites[0] || '',
    websiteUrls: sites,
    // The guides' is a search for the name and address, which can land on the wrong place.
    googleMapsUrl:
      google && place.googleId
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place.nowCalled || name)}&query_place_id=${encodeURIComponent(place.googleId)}`
        : googleMapsUrl
  };
}
