// Puts the Android app on the site, for a phone to download (android/README.md). It is signed
// on the owner's computer and kept in the private data repo, from where fetch-data.mjs brings
// it. Not in static/: that is what the service worker saves, and so what the app does.
//
// Phones update themselves from here, so a change to the app has to come here with the site.
// android/made.json says which version the source in this repo is, and a build fails where
// that is not so, or where the live site would not get that version, or would go back to an
// earlier one, which no phone takes.
//
//   node scripts/android-app.mjs     prints what the app is made of, for android/build.py

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { APK } from '../src/lib/offline/android.js';

/** Where fetch-data.mjs leaves it, by a name that says its version. */
export const APPS = 'data/android';

const SITE = 'https://eater.chrisj.uk';

export const nameOf = (version) => `eater-map-${version}.apk`;

/** The version the app in this repo is, and the `parts` it is of. */
export const made = (root = '.') => JSON.parse(readFileSync(join(root, 'android/made.json'), 'utf8'));

/** A digest of all that goes into the app, however its lines end. */
export function parts(root = '.') {
  const under = (dir) =>
    readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(join(root, 'a').length - 1).split(sep).join('/'));
  const paths = ['android/AndroidManifest.xml', 'android/build.py', 'static/icons/icon-maskable-512.png', ...under('android/src'), ...under('android/res')];
  const digest = createHash('sha256');
  for (const path of paths.sort()) {
    const body = readFileSync(join(root, path));
    digest.update(`${path}\0`).update(path.endsWith('.png') ? body : body.toString().replaceAll('\r\n', '\n')).update('\0');
  }
  return digest.digest('hex');
}

const LATER = 'Phones take nothing but a later version: run `python android/build.py --record`, then `--send` (android/README.md).';

/** Fails where the source is not the version it says it is. */
export function checkApp(root = '.') {
  if (parts(root) !== made(root).parts) throw new Error(`[android-app] The Android app has changed. ${LATER}`);
}

/** The version the site is to offer: 0 for none, and then it says nothing of an app. */
export const appVersion = (dir = APPS, { version } = made()) => (existsSync(join(dir, nameOf(version))) ? version : 0);

/** Which version a file is and what it was made of, as build.py writes it into the file, or null. */
export function madeOf(file) {
  const said = /eater-map (\d+) ([0-9a-f]{64})/.exec(file.toString('latin1'));
  return said && { version: Number(said[1]), parts: said[2] };
}

/** The version that phones can have by now, or 0 where the site does not say. */
export async function versionNow(network = fetch) {
  try {
    const response = await network(SITE + APK, { signal: AbortSignal.timeout(30_000) });
    return (response.ok && madeOf(Buffer.from(await response.arrayBuffer()))?.version) || 0;
  } catch {
    return 0;
  }
}

/** Whether this build is for the site people use, as far as Vercel says. */
export const isLive = ({ VERCEL, VERCEL_ENV } = process.env) => Boolean(VERCEL) && VERCEL_ENV !== 'preview';

/** The live site has to have the version it was made with. */
export async function addAndroidApp({ site = 'build', dir = APPS, live = isLive(), of = made(), network = fetch } = {}) {
  const name = nameOf(of.version);
  const here = existsSync(join(dir, name));
  const is = here && madeOf(readFileSync(join(dir, name)));
  if (here && (is?.version !== of.version || is.parts !== of.parts)) throw new Error(`[android-app] ${name} is not made of what is here. ${LATER}`);
  if (live && !here) throw new Error(`[android-app] There is no ${name} to put on the site. If it was sent, GitHub did not give it: build again. If not: ${LATER}`);
  const now = live ? await versionNow(network) : 0;
  if (now > of.version) throw new Error(`[android-app] The site has version ${now} already, and phones do not go back to ${of.version}. ${LATER}`);
  if (here) copyFileSync(join(dir, name), join(site, APK));
  console.log(here ? `[android-app] ${name} is ${APK}` : `[android-app] no ${name} in ${dir}: the site offers none`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) console.log(parts());
