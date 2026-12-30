// Puts the Android app on the site, for a phone to download (android/README.md). It is signed
// on the owner's computer and kept in the private data repo, from where fetch-data.mjs brings
// it. Not in static/: that is what the service worker saves, and so what the app does.

import { copyFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { APK } from '../src/lib/offline/android.js';

/** Where fetch-data.mjs leaves it, by a name that says its version. */
export const APPS = 'data/android';

/** The version in a file's name, or 0 for another file. */
export const versionOf = (name) => Number(/^eater-map-(\d+)\.apk$/.exec(name)?.[1] ?? 0);

/** The newest of these names, or undefined. */
export const newestOf = (names) => names.filter(versionOf).sort((a, b) => versionOf(b) - versionOf(a))[0];

const newest = (dir) => (existsSync(dir) ? newestOf(readdirSync(dir)) : undefined);

/** The version the site is to offer: 0 for none, and then it says nothing of an app. */
export const appVersion = (dir = APPS) => versionOf(newest(dir) ?? '');

export function addAndroidApp(site = 'build', dir = APPS) {
  const name = newest(dir);
  if (name) copyFileSync(join(dir, name), join(site, APK));
  console.log(name ? `[android-app] ${name} is ${APK}` : `[android-app] none in ${dir}: the site offers none`);
}
