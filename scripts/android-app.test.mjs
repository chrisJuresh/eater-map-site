import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { APK } from '../src/lib/offline/android.js';
import { addAndroidApp, appVersion, checkApp, isLive, parts, versionNow } from './android-app.mjs';

const of = { version: 10, parts: 'a'.repeat(64) };
const apk = (version, parts = of.parts) => `PK\0 eater-map ${version} ${parts}\0`;
const has = (file) => async () => new Response(file);
let root, dir, site;
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  root = mkdtempSync(join(tmpdir(), 'eater-app-'));
  [dir, site] = [join(root, 'apps'), join(root, 'site')];
  mkdirSync(site);
  mkdirSync(dir);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true });
});

// If this fails: `python android/build.py --record`, and send that version (android/README.md).
it('is a new version whenever the app has changed', () => expect(() => checkApp()).not.toThrow());

it('sees a change to the app, and none in how its lines end', () => {
  for (const path of ['android/AndroidManifest.xml', 'android/build.py', 'android/src', 'android/res', 'static/icons']) cpSync(path, join(root, path), { recursive: true });
  const before = parts(root);
  expect(before).toBe(parts());
  const shell = join(root, 'android/src/uk/chrisj/eater/Shell.java');
  const code = readFileSync(shell, 'utf8').replaceAll('\r\n', '\n');
  writeFileSync(shell, code.replaceAll('\n', '\r\n'));
  expect(parts(root)).toBe(before);
  writeFileSync(shell, `${code}//`);
  expect(parts(root)).not.toBe(before);
  writeFileSync(join(root, 'android/made.json'), JSON.stringify({ version: 1, parts: before }));
  expect(() => checkApp(root)).toThrow('--record');
});

it('offers the version that is made of what is here, and no other', async () => {
  for (const version of [9, 10, 11]) writeFileSync(join(dir, `eater-map-${version}.apk`), apk(version));
  expect(appVersion(dir, of)).toBe(10);
  await addAndroidApp({ site, dir, of, live: true, network: has(apk(9)) });
  expect(readFileSync(join(site, APK), 'utf8')).toBe(apk(10));
});

it('keeps the live site as it is for want of the version it was made with', async () => {
  const network = has(apk(9));
  writeFileSync(join(dir, 'eater-map-9.apk'), apk(9));
  await expect(addAndroidApp({ site, dir, of, live: true, network })).rejects.toThrow('eater-map-10.apk');
  for (const other of [apk(10, 'b'.repeat(64)), apk(9), 'PK']) {
    writeFileSync(join(dir, 'eater-map-10.apk'), other);
    await expect(addAndroidApp({ site, dir, of, live: true, network })).rejects.toThrow('not made of');
  }
});

it('does not go back to an earlier version, which no phone would take', async () => {
  writeFileSync(join(dir, 'eater-map-10.apk'), apk(10));
  await expect(addAndroidApp({ site, dir, of, live: true, network: has(apk(11)) })).rejects.toThrow('go back');
  expect(existsSync(join(site, APK))).toBe(false);
  await addAndroidApp({ site, dir, of, live: true, network: has(apk(10)) });
});

it('takes no answer about that for none', async () => {
  expect(await versionNow(has('<!doctype html>'))).toBe(0);
  expect(await versionNow(async () => new Response(apk(3), { status: 500 }))).toBe(0);
  expect(await versionNow(() => Promise.reject(new Error('no network')))).toBe(0);
});

it('has all it is checked by where Vercel builds', () => {
  const left = readFileSync('.vercelignore', 'utf8').split(/\r?\n/).filter((line) => /android|scripts|static/.test(line));
  expect(left).toEqual(['/android/test/']);
});

it('takes a build of Vercel for the live site unless it is told otherwise', () => {
  expect([{ VERCEL: '1', VERCEL_ENV: 'production' }, { VERCEL: '1' }].map(isLive)).toEqual([true, true]);
  expect([{ VERCEL: '1', VERCEL_ENV: 'preview' }, {}].map(isLive)).toEqual([false, false]);
});

it('is a site without one elsewhere, where there is none to have', async () => {
  expect(appVersion(dir, of)).toBe(0);
  await addAndroidApp({ site, dir, of, live: false });
  expect(existsSync(join(site, APK))).toBe(false);
});

it('is served as what a phone installs', () => {
  const { headers } = JSON.parse(readFileSync('vercel.json', 'utf8'));
  const { headers: ours } = headers.find(({ source }) => source === APK);
  expect(ours).toContainEqual({ key: 'Content-Type', value: 'application/vnd.android.package-archive' });
});
