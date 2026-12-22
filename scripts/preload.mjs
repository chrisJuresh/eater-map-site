// The page as built names only the app's entry scripts: SvelteKit does not know which page
// a client-only shell is going to show. So the map's code was not asked for until the entry
// had run, and the data not until the map's code had. There is one page, so name the lot,
// and the browser fetches it all side by side. Run from svelte.config.js after each build.

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Every script and stylesheet a chunk pulls in. */
export function chunkFiles(manifest, key, seen = new Set()) {
  const files = { js: [], css: [] };
  const visit = (k) => {
    if (seen.has(k) || !manifest[k]) return;
    seen.add(k);
    const chunk = manifest[k];
    files.js.push(chunk.file);
    files.css.push(...(chunk.css ?? []));
    (chunk.imports ?? []).forEach(visit);
  };
  visit(key);
  return files;
}

export function preloadTags({ js, css, map = [], places }) {
  const data = 'as="fetch" crossorigin="anonymous"'; // how fetch() asks, or it is fetched twice
  const fonts = ['Regular', 'Medium', 'Italic'].map((f) => `/basemap/fonts/Noto%20Sans%20${f}/0-255.pbf`);
  const sprite = (name, media) =>
    ['json', 'png'].map((type) => `<link rel="preload" href="/basemap/sprites/${name}.${type}" ${data} media="${media}">`);
  return [
    ...css.map((file) => `<link rel="stylesheet" href="/${file}">`),
    ...js.map((file) => `<link rel="modulepreload" href="/${file}">`),
    // After the page's own, which draws the search bar and buttons.
    ...map.map((file) => `<link rel="modulepreload" href="/${file}" fetchpriority="low">`),
    ...(places ? [`<link rel="preload" href="/${places}" ${data}>`] : []),
    ...fonts.map((url) => `<link rel="preload" href="${url}" ${data}>`),
    ...sprite('light', '(max-resolution: 1dppx)'),
    ...sprite('light@2x', '(min-resolution: 1.001dppx)')
  ];
}

export function addPreloads({ client = '.svelte-kit/output/client', nodes = '.svelte-kit/generated/client-optimized/nodes', page = 'build/index.html' } = {}) {
  const manifest = JSON.parse(readFileSync(join(client, '.vite/manifest.json'), 'utf8'));
  const node = readdirSync(nodes).find((name) => readFileSync(join(nodes, name), 'utf8').includes('src/routes/+page.svelte'));
  const key = node && Object.keys(manifest).find((k) => k.endsWith(`/nodes/${node}`));
  if (!key) throw new Error('[preload] cannot find the map page in the build');

  const html = readFileSync(page, 'utf8');
  const { js, css } = chunkFiles(manifest, key);
  // The page's own imports are what it draws first; the one it makes later is the map.
  const map = { js: [], css: [] };
  for (const later of manifest[key].dynamicImports ?? []) {
    const files = chunkFiles(manifest, later);
    map.js.push(...files.js);
    map.css.push(...files.css);
  }
  if (!map.js.length) throw new Error('[preload] cannot find the map in the build');
  const notYet = (file) => !html.includes(file);
  const tags = preloadTags({
    js: js.filter(notYet),
    css: [...new Set([...css, ...map.css])].filter(notYet),
    map: map.js.filter((file) => notYet(file) && !js.includes(file)),
    // Not details.json: it is larger than all of these together, and would hold them up.
    places: manifest['src/lib/generated/places.json']?.file
  });
  writeFileSync(page, html.replace('</head>', `  ${tags.join('\n    ')}\n  </head>`));
  console.log(`[preload] added ${tags.length} tags to ${page}`);
}
