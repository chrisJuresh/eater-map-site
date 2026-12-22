// Place/address geocoding via Nominatim (OpenStreetMap). Online only.

/** Exact query shape is tuned: GB-limited, London-biased viewbox. */
export function buildNominatimUrl(q) {
  const params = new URLSearchParams({
    format: 'jsonv2',
    limit: '1',
    countrycodes: 'gb',
    'accept-language': 'en',
    viewbox: '-0.62,51.75,0.35,51.25', // bias toward London
    q
  });
  return `https://nominatim.openstreetmap.org/search?${params}`;
}

/** Somewhere to go, as against a shop or a pub that happens to share the name. */
const AREAS = new Set(['place', 'boundary', 'highway', 'railway', 'landuse', 'natural', 'waterway']);
export const isArea = (place) => AREAS.has(place?.category);

/** Long enough for a poor signal; after that you would rather be told. */
const TIMEOUT_MS = 8000;

export async function geocodePlace(q, fetchFn = fetch) {
  const response = await fetchFn(buildNominatimUrl(q), {
    headers: { Accept: 'application/json' },
    signal: globalThis.AbortSignal?.timeout?.(TIMEOUT_MS)
  });
  if (!response.ok) throw new Error(`Geocode failed with ${response.status}`);
  const data = await response.json();
  return Array.isArray(data) && data.length ? data[0] : null;
}
