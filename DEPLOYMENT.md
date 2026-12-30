# Deployment Notes

## Offline Basemap + PWA

The app is a static, offline-first PWA (`@sveltejs/adapter-static`). `pnpm build` writes the self-contained site to `build/`. `vercel.json` points Vercel at that output directory. The `*.pmtiles` files are committed as regular Git binaries (NOT Git LFS — Vercel serves LFS pointer stubs, which breaks the deployed map).

Basemap sources (swapped on the browser's online/offline events):

- **Online** — full global Protomaps via the Protomaps API (all cities, all labels, zoom 15), free-roaming.
- **Offline** — the bundled Protomaps tiles in `static/basemap/` (built with `pnpm build:basemap`, see README), constrained to Great Britain with enough zoom-out to see the whole country.

Current generated (offline) basemap sizes:

- `static/basemap/detail.pmtiles` (Greater London out to Grays, and restaurant areas elsewhere, zoom 14): ~77 MB
- `static/basemap/gb.pmtiles` (Great Britain, zoom 9): ~14 MB
- `static/basemap/fonts/` + `sprites/`: ~2 MB

To change what `detail.pmtiles` covers, edit `LONDON` in `build-basemap.mjs` and run `pnpm build:basemap --detail`, which leaves the other files alone: every phone downloads a changed file again, whole.

Offline detail is capped at zoom 14 so `detail.pmtiles` stays under **GitHub's 100 MB per-file limit** (zoom 15 is ~130 MB and gets rejected). Buildings render from zoom 11 in the tiles, so they still show when you zoom in. Online has no such limit (API-served).

### Protomaps API key

Online tiles come from `https://api.protomaps.com/tiles/v4/{z}/{x}/{y}.mvt?key=…`. The key is read from `VITE_PROTOMAPS_KEY` (with a domain-restricted key committed as a fallback in `src/lib/constants.js`). To rotate, set `VITE_PROTOMAPS_KEY` in `.env` (local) and in the Vercel project's Environment Variables.

The key's **CORS origins** (set in the Protomaps dashboard) must include the app's domains:

- `https://*.chrisj.uk` — covers `eater.chrisj.uk`, `dev.eater.chrisj.uk` and `eater.dev.chrisj.uk`
- `http://localhost:5173` — for `pnpm dev` (and `http://localhost:4173` for `pnpm preview`)
- `https://*.vercel.app` — optional, for Vercel preview deployments

Note on iOS: Safari PWAs can evict Cache Storage under memory pressure; ~77 MB is comfortable. Android requests persistent storage automatically.

## Data Build

The rich scrape database stays outside the hosted app. To rebuild the small public database and the JSON used by the website, run:

```powershell
pnpm export:data
```

Current generated sizes:

- Source scrape DB: `113,598,464` bytes
- Public DB: `4,833,280` bytes at `data/eater-map-public.sqlite`
- Exported JSON: `4,408,106` bytes. This is the raw list; it belongs in the private data repo as `restaurants.json`, and the build fetches it into `data/restaurants.raw.json` and publishes only the deduplicated result.

## Vercel

Production deployment:

- Project: `chrisjureshs-projects/eater-map-site`
- Git repository: `chrisJuresh/eater-map-site`
- Root directory: repository root
- Vercel URL: `https://eater-map-site.vercel.app`
- Custom domain: `https://eater.chrisj.uk`
- Development branch: `https://dev.eater.chrisj.uk` and `https://eater.dev.chrisj.uk` (both serve the latest `development` deployment, behind Vercel Authentication)

**Before a release that changes the Android app** (`android/`, or the site's icon), send the new version with `python android/build.py --send`. Phones update themselves from the site, and the live site does not build without it: see `android/README.md`.

GitHub is connected to Vercel, so pushes to `main` should create deployments automatically. Manual redeploy from the repository root (on the Hobby plan the Vercel CLI refuses more than 100 MB of source files, and the repository is about 98 MB):

```powershell
pnpm dlx vercel@latest --prod --yes
```

## Custom Domains

All three domains are added to the Vercel project: `eater.chrisj.uk` on Production, and the two development domains on Preview with the `development` branch. DNS for `chrisj.uk` is on Cloudflare (DNS -> Records), one record per subdomain, with the proxy off ("DNS only"):

| Type | Name | Target | Proxy | TTL |
| --- | --- | --- | --- | --- |
| CNAME | `eater` | `d9bb154d7e9f83d9.vercel-dns-017.com` | DNS only | Auto |
| CNAME | `dev.eater` | `d9bb154d7e9f83d9.vercel-dns-017.com` | DNS only | Auto |
| CNAME | `eater.dev` | `d9bb154d7e9f83d9.vercel-dns-017.com` | DNS only | Auto |

After saving, re-check with:

```powershell
pnpm dlx vercel@latest domains verify eater.chrisj.uk
```
