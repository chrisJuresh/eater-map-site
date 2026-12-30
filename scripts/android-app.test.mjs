import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { APK } from '../src/lib/offline/android.js';
import { addAndroidApp, appVersion } from './android-app.mjs';

let dir, apps, site;
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  dir = mkdtempSync(join(tmpdir(), 'eater-app-'));
  [apps, site] = [join(dir, 'apps'), join(dir, 'site')];
  mkdirSync(site);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true });
});

it('offers the newest version', () => {
  mkdirSync(apps);
  for (const name of ['eater-map-9.apk', 'eater-map-10.apk', 'eater-map-2.apk', 'notes-11.txt']) writeFileSync(join(apps, name), name);
  expect(appVersion(apps)).toBe(10);
  addAndroidApp(site, apps);
  expect(readFileSync(join(site, APK), 'utf8')).toBe('eater-map-10.apk');
});

it('is a site without one where there is none to have', () => {
  expect(appVersion(apps)).toBe(0);
  addAndroidApp(site, apps);
  expect(existsSync(join(site, APK))).toBe(false);
});

it('is served as what a phone installs', () => {
  const { headers } = JSON.parse(readFileSync('vercel.json', 'utf8'));
  const { headers: ours } = headers.find(({ source }) => source === APK);
  expect(ours).toContainEqual({ key: 'Content-Type', value: 'application/vnd.android.package-archive' });
});
