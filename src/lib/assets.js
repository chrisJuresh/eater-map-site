// Where the generated files (scripts/site-data.mjs) ended up, hash and all. A glob, so
// that a checkout without them still builds and tests.
const urls = import.meta.glob('./generated/*', { query: '?url', import: 'default', eager: true });

export const assetUrl = (name) => urls[`./generated/${name}`];
