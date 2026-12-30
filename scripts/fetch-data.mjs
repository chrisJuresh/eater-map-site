// Fetch the private restaurant dataset, and what is known of who has closed and when
// the rest are open (see place-status.mjs), before a build.
//
// The curated data lives in a SEPARATE PRIVATE repo so it stays out of this
// public repo. On a fresh checkout (e.g. Vercel) the file is missing, so this
// pulls it via the GitHub Contents API using a read-only token. Locally the file
// is usually already present (untracked) and this is a no-op — pass --force to
// refetch.
//
// The Android app comes from there too: it is signed on the owner's computer, and this
// repo is public (android/README.md).
//
// Setup:
//   - Create a fine-grained PAT with "Contents: Read-only" on OWNER/REPO.
//   - Vercel: add it as env var DATA_REPO_TOKEN (all environments).
//   - Local (only needed for a fresh fetch): DATA_REPO_TOKEN=... in your shell.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { APPS, newestOf } from './android-app.mjs';

const OWNER = 'chrisJuresh';
const REPO = 'eater-map-data';
const BRANCH = 'main';
// Raw curated data lands here; the build then dedupes it into restaurants.json.
// NOT under static/: everything there is published with the site and downloaded
// into every visitor's offline cache, and these files are meant to be neither.
const FILES = [
  { file: 'restaurants.json', out: 'data/restaurants.raw.json' },
  // Without it every restaurant shows as open, which beats no site at all.
  { file: 'place-status.json', out: 'data/place-status.json', optional: true }
];

const force = process.argv.includes('--force');
const wanted = FILES.filter(({ out }) => force || !existsSync(out));

if (!wanted.some(({ optional }) => !optional)) {
  console.log('[fetch-data] data already present — skipping (use --force to refetch).');
  process.exit(0);
}

const token = process.env.DATA_REPO_TOKEN;
if (!token) {
  console.error(
    '[fetch-data] DATA_REPO_TOKEN is not set.\n' +
      `  Set a read-only fine-grained PAT for ${OWNER}/${REPO} in Vercel (all environments),\n` +
      '  and in your local shell/.env for a fresh fetch.'
  );
  process.exit(1);
}
console.log(`[fetch-data] token present (length ${token.length})`);

function request(path, accept = 'application/vnd.github.raw') {
  console.log(`[fetch-data] requesting ${OWNER}/${REPO}/${path}`);
  return fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/${path}?ref=${BRANCH}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: accept,
      'User-Agent': 'eater-map-build',
      'X-GitHub-Api-Version': '2022-11-28'
    }
  });
}

async function save(response, out) {
  const bytes = Buffer.from(await response.arrayBuffer());
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, bytes);
  console.log(`[fetch-data] wrote ${out} (${(bytes.length / 1e6).toFixed(2)} MB).`);
}

for (const { file, out, optional } of wanted) {
  let response;
  try {
    response = await request(file);
  } catch (error) {
    console.error(`[fetch-data] network error: ${error?.message || error}`);
    process.exit(1);
  }

  if (response.status === 404 && optional) {
    console.warn(`[fetch-data] no ${file} in ${OWNER}/${REPO}: carrying on without it.`);
    continue;
  }
  if (!response.ok) {
    let body = '';
    try {
      body = (await response.text()).slice(0, 200);
    } catch {
      // ignore
    }
    console.error(`[fetch-data] GitHub API ${response.status} ${response.statusText} for ${OWNER}/${REPO}/${file}`);
    if (body) console.error(`[fetch-data] response: ${body}`);
    const hint =
      response.status === 401
        ? 'the token VALUE is wrong/expired — regenerate the PAT and update DATA_REPO_TOKEN.'
        : response.status === 404
          ? `the token can't see ${OWNER}/${REPO} — the fine-grained PAT must select that repo with Contents: Read-only.`
          : 'check the PAT scopes and the DATA_REPO_TOKEN value.';
    console.error(`[fetch-data] likely cause: ${hint}`);
    process.exit(1);
  }

  await save(response, out);
}

// The Android app, by the newest of its names. Without it the site offers none, which again
// beats no site at all.
try {
  const list = await request('android', 'application/vnd.github+json');
  if (!list.ok) throw new Error(`GitHub API ${list.status}`);
  const name = newestOf((await list.json()).map((file) => file.name));
  if (!name) throw new Error('there is none');
  const app = await request(`android/${name}`);
  if (!app.ok) throw new Error(`GitHub API ${app.status}`);
  await save(app, join(APPS, name));
} catch (error) {
  console.warn(`[fetch-data] no Android app (${error?.message || error}): carrying on without it.`);
}
