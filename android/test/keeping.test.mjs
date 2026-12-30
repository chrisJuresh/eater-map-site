// How the Android app keeps the site, which is plain Java and runs here, and that it and the
// site agree on what is kept. What Android itself does with it (the jobs, the window) is not
// covered: android/README.md says how that was tried.

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LIST, listOf, savedByWorker } from '../../scripts/offline-list.mjs';
import { APK, NEEDS_ANDROID } from '../../src/lib/offline/android.js';
import { NAVIGATION_TIMEOUT_MS } from '../../src/lib/offline/cache-policy.js';

const JAVA = 'android/src/uk/chrisj/eater';
const PLENTY = 1e12;

/** The service worker as a build makes it, of a site with these files. */
async function workerOf({ code, files }) {
  const { output } = await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: { $lib: join(process.cwd(), 'src/lib') } },
    plugins: [
      {
        name: 'made-up-site',
        resolveId: (id) => (id === '$service-worker' ? '\0site' : null),
        load: (id) =>
          id === '\0site'
            ? `export const base = ''; export const version = '1'; export const prerendered = ['/'];
               export const build = ${JSON.stringify(code)}; export const files = ${JSON.stringify(files)};`
            : null
      }
    ],
    build: { write: false, minify: false, rollupOptions: { input: 'src/service-worker.js', output: { format: 'iife' } } }
  });
  return output[0].code;
}

/** Writes a site, its files by their paths, and returns its list. */
function writeSite(dir, files) {
  for (const [path, body] of Object.entries(files)) {
    const file = join(dir, path === '/' ? 'index.html' : decodeURIComponent(path));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  const list = listOf(dir, Object.keys(files));
  writeFileSync(join(dir, LIST), list);
  return list;
}

const HASHED = '/_app/immutable/assets/places.AbCdEf12.json';
const SITE = {
  '/': '<!doctype html><p>first',
  '/_app/immutable/chunks/one.js': 'one()',
  [HASHED]: '["a place"]',
  '/basemap/fonts/Noto%20Sans%20Regular/0-255.pbf': 'letters',
  '/icons/icon-192.png': 'icon',
  '/manifest.webmanifest': '{}',
  '/basemap/detail.pmtiles': 'streets '.repeat(40000)
};

describe('what is kept', () => {
  it('is for the app what the service worker saves for a browser, down to the last file', async () => {
    const files = Object.keys(SITE).filter((path) => path !== '/' && !path.startsWith('/_app/')).map(decodeURIComponent);
    const code = Object.keys(SITE).filter((path) => path.startsWith('/_app/'));
    const saved = await savedByWorker(await workerOf({ code, files }), (path) => ['/', ...code, ...files].includes(path));
    expect(saved.sort()).toEqual(Object.keys(SITE).sort());
  });

  it('is no list at all when the worker could not save something', async () => {
    const worker = await workerOf({ code: ['/_app/immutable/chunks/gone.js'], files: [] });
    await expect(savedByWorker(worker, (path) => path === '/')).rejects.toThrow('gone.js');
    const later = await workerOf({ code: [], files: ['/basemap/gone.pmtiles'] });
    await expect(savedByWorker(later, (path) => path === '/')).rejects.toThrow('gone.pmtiles');
  });

  it('may not be put where the app would miss it', async () => {
    const worker = `self.addEventListener('install', (e) => e.waitUntil(caches.open('eater-new-1').then((c) => c.put('/more', new Response('.')))));
      self.addEventListener('message', () => {});`;
    await expect(savedByWorker(worker, () => true)).rejects.toThrow('eater-new-1');
  });

  it('says what each file is', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eater-'));
    writeFileSync(join(dir, 'a.odd'), '');
    expect(() => listOf(dir, ['/a.odd'])).toThrow('/a.odd');
    const first = writeSite(dir, { '/a.json': '{}' });
    expect(first).toBe(`${createHash('sha256').update('{}').digest('hex')} 2 application/json;charset=utf-8 /a.json\n`);
    rmSync(dir, { recursive: true });
  });
});

describe('the page and the app', () => {
  const java = (name) => readFileSync(`${JAVA}/${name}.java`, 'utf8');

  it('mean the same by what one calls of the other', () => {
    const page = readFileSync('src/lib/offline/android.js', 'utf8');
    const called = new Set([...page.matchAll(/(?<![-\w])app\??\.(\w+)/g)].map(([, name]) => name));
    const offered = [...java('Shell').matchAll(/@JavascriptInterface\s+public \w+ (\w+)\(/g)].map(([, name]) => name);
    expect([...called].sort()).toEqual(offered.sort());
    expect(page).toContain('globalThis.eaterApp');
    expect(java('Shell')).toContain('"eaterApp"');
  });

  // Android may put its question about it over whatever is on the screen, so none of it happens by itself.
  it('have a later version installed by nothing but a press', () => {
    expect(java('Update')).toContain(`"${APK}"`);
    expect(APK).not.toBe('/eater-map.apk'); // where version 3 looks by itself
    for (const [name, call] of [['Shell', 'app.install('], ['App', 'later.install(']]) expect(java(name).split(call).length).toBe(2);
    expect(java('Shell')).toMatch(/public void update\(\) \{\s+install\(\);/);
    expect(java('Shell').match(/\binstall\(\)/g)).toHaveLength(2); // that, and what it calls
    expect(java('Work')).not.toMatch(/update|install/i);
  });

  it('agree on the Android it takes', () => {
    const sdk = Number(/MIN_SDK, .* = (\d+)/.exec(readFileSync('android/build.py', 'utf8'))[1]);
    expect(sdk - 20).toBe(NEEDS_ANDROID); // 34 is Android 14, and so on
  });

  it('agree on the list, and on how long the page may keep one waiting', () => {
    expect(java('Keeper')).toContain(`"/${LIST}"`);
    expect(Number(/PAGE_PATIENCE = ([\d_]+)/.exec(java('App'))[1].replace('_', ''))).toBe(NAVIGATION_TIMEOUT_MS);
  });
});

/** The programs of a JDK that is new enough, which the Java on a computer's path often is not. */
function findJdk() {
  for (const home of [join(homedir(), 'Android/jdk'), process.env.JAVA_HOME_21_X64, process.env.JAVA_HOME]) {
    if (!home || !existsSync(join(home, 'release'))) continue;
    if (Number(/JAVA_VERSION="(\d+)/.exec(readFileSync(join(home, 'release'), 'utf8'))?.[1]) >= 17) return join(home, 'bin');
  }
  return null;
}

const JDK = findJdk();

describe.skipIf(!JDK)('a phone', () => {
  let classes, dir, site, server, origin, java, lines;
  let asked = []; // what the server was asked for: a path, and from where in it
  let upset = () => false; // answers in the server's place

  const ask = async (...words) => {
    java.stdin.write(`${words.join(' ')}\n`);
    const { value } = await lines.next();
    if (!value?.startsWith('= ')) throw new Error(value);
    return value.slice(2);
  };
  const run = ({ most = PLENTY, spare = 0, wifi = 1000 } = {}) => {
    asked = [];
    return ask('run', origin, most, spare, wifi);
  };
  const answer = async (path) => {
    const said = await ask('answer', path);
    return said === 'none' ? null : Buffer.from(said.split(' ')[1] ?? '', 'hex').toString();
  };
  const bytes = (files) => Object.values(files).reduce((sum, body) => sum + body.length, 0);

  beforeAll(() => {
    classes = mkdtempSync(join(tmpdir(), 'eater-classes-'));
    const sources = ['Kept', 'Keeper', 'Site', 'Halt'].map((name) => `${JAVA}/${name}.java`);
    execFileSync(join(JDK, 'javac'), ['-encoding', 'utf-8', '-d', classes, ...sources, 'android/test/Try.java']);
  }, 60000);
  afterAll(() => rmSync(classes, { recursive: true, force: true }));

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'eater-phone-'));
    site = join(dir, 'site');
    mkdirSync(join(dir, 'phone'));
    writeSite(site, SITE);
    upset = () => false;
    server = createServer((request, response) => {
      const from = Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0);
      asked.push(from ? `${request.url} ${from}` : request.url);
      if (upset(request, response)) return;
      const file = join(site, request.url === '/' ? 'index.html' : decodeURIComponent(request.url));
      if (!existsSync(file)) return response.writeHead(404).end();
      const body = readFileSync(file);
      if (from) response.writeHead(206, { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` });
      response.end(body.subarray(from));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
    java = spawn(join(JDK, 'java'), ['-cp', [classes].join(delimiter), 'uk.chrisj.eater.Try', join(dir, 'phone')], { stdio: ['pipe', 'pipe', 'inherit'] });
    lines = createInterface({ input: java.stdout })[Symbol.asyncIterator]();
  });
  afterEach(async () => {
    java.stdin.end();
    await new Promise((resolve) => java.once('exit', resolve));
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('has every file of the site after one download, and after a restart, and asks for none again', async () => {
    expect(await run()).toBe(`KEPT ${bytes(SITE)} ${bytes(SITE)}`);
    for (const again of [false, true]) {
      if (again) await ask('reopen');
      for (const [path, body] of Object.entries(SITE)) expect(await answer(path)).toBe(body);
      expect(await answer('/elsewhere')).toBeNull();
      expect((await run()).split(' ')[0]).toBe('KEPT');
      expect(asked).toEqual([`/${LIST}`]);
    }
    expect(await ask('answer', '/')).toMatch(/^text\/html;charset=utf-8 /);
  });

  it('answers with just the part of a file that is asked for', async () => {
    await run();
    const whole = SITE['/basemap/detail.pmtiles'];
    for (const skips of [true, false]) {
      expect(await ask('part', '/basemap/detail.pmtiles', 100000, 100009, skips)).toBe(whole.slice(100000, 100010));
      expect(await ask('part', '/basemap/detail.pmtiles', whole.length - 3, whole.length + 50, skips)).toBe(whole.slice(-3));
    }
  });

  it('goes on in the middle of a file that was cut short', async () => {
    const whole = SITE['/basemap/detail.pmtiles'];
    let cut = true;
    upset = (request, response) => {
      if (!cut || request.url !== '/basemap/detail.pmtiles') return false;
      cut = false;
      response.writeHead(200, { 'content-length': whole.length });
      response.write(whole.slice(0, 100000), () => response.destroy());
      return true;
    };
    expect(await run()).toBe(`KEPT ${bytes(SITE)} ${bytes(SITE)}`);
    const from = Number(asked.findLast((path) => path.startsWith('/basemap/detail.pmtiles')).split(' ')[1]);
    expect(from).toBeGreaterThan(0);
    expect(from).toBeLessThanOrEqual(100000);
    expect(await answer('/basemap/detail.pmtiles')).toBe(whole);
  });

  it('starts a file over where the server will not go on with it', async () => {
    const sum = createHash('sha256').update(SITE['/basemap/detail.pmtiles']).digest('hex');
    await ask('reopen'); // it has started, and made its folder
    writeFileSync(join(dir, 'phone/files', `${sum}.part`), 'streets ');
    upset = (request, response) => {
      if (!request.headers.range) return false;
      response.end(SITE['/basemap/detail.pmtiles']);
      return true;
    };
    expect(await run()).toBe(`KEPT ${bytes(SITE)} ${bytes(SITE)}`);
    expect(await answer('/basemap/detail.pmtiles')).toBe(SITE['/basemap/detail.pmtiles']);
  });

  it('stops when the Wi-Fi goes, and has the rest next time', async () => {
    expect((await run({ wifi: 4 })).split(' ')[0]).toBe('WIFI');
    expect(asked).toHaveLength(4);
    await ask('reopen');
    const before = asked;
    expect((await run()).split(' ')[0]).toBe('KEPT');
    expect(asked.filter((path) => before.includes(path))).toEqual([`/${LIST}`]);
  });

  it('has the page last, which is nothing without the rest', async () => {
    const all = Object.keys(SITE).length;
    expect((await run({ wifi: all })).split(' ')[0]).toBe('WIFI'); // the list, and all but one
    expect(await answer('/basemap/detail.pmtiles')).toBe(SITE['/basemap/detail.pmtiles']);
    expect(await answer('/')).toBeNull();
    await run();
    expect(asked).toEqual([`/${LIST}`, '/']);
    expect(await answer('/')).toBe(SITE['/']);
  });

  it('fetches only what a new build changed, and shows none of it by halves', async () => {
    await run();
    const changed = { ...SITE, '/': '<!doctype html><p>second', '/icons/icon-192.png': 'new icon', '/_app/immutable/chunks/two.js': 'two()' };
    delete changed['/_app/immutable/chunks/one.js'];
    writeSite(site, changed);
    expect((await run({ wifi: 3 })).split(' ')[0]).toBe('WIFI'); // the list and two of the three
    expect([await answer('/'), await answer('/icons/icon-192.png')]).toEqual([SITE['/'], 'icon']);
    await ask('reopen');
    expect([await answer('/'), await answer('/icons/icon-192.png')]).toEqual([SITE['/'], 'icon']);
    await run();
    expect(asked).toHaveLength(2);
    expect([await answer('/'), await answer('/icons/icon-192.png')]).toEqual([changed['/'], 'new icon']);
    // The page that is open may still ask for a piece of the last build. After it, that goes.
    expect(await answer('/_app/immutable/chunks/one.js')).toBe('one()');
    await ask('reopen');
    expect(await answer('/_app/immutable/chunks/one.js')).toBeNull();
    expect(readdirSync(join(dir, 'phone/files'))).toHaveLength(Object.keys(changed).length);
  });

  it('keeps nothing that is not what the list says, and loses nothing by it', async () => {
    await run();
    writeSite(site, { ...SITE, '/icons/icon-192.png': 'new icon' });
    upset = (request, response) => request.url.startsWith('/icons/') && Boolean(response.end('new ican'));
    expect((await run()).split(' ')[0]).toBe('OFFLINE');
    expect(await answer('/icons/icon-192.png')).toBe('icon');
    // A site with no list may answer with its page instead.
    upset = (request, response) => Boolean(response.end(SITE['/']));
    expect((await run()).split(' ')[0]).toBe('OFFLINE');
    await ask('reopen');
    for (const [path, body] of Object.entries(SITE)) expect(await answer(path)).toBe(body);
  });

  it('fetches nothing when it is too much for now, or when the phone is full', async () => {
    expect((await run({ most: 1000 })).split(' ')[0]).toBe('MORE');
    expect(asked).toEqual([`/${LIST}`]);
    expect((await run({ spare: 1e17 })).split(' ')[0]).toBe('FULL');
    expect(asked).toEqual([`/${LIST}`]);
  });

  it('reads the list of a later site, which may say more', async () => {
    const list = readFileSync(join(site, LIST), 'utf8');
    writeFileSync(join(site, LIST), list.replaceAll('\n', ' more and more\n'));
    expect((await run()).split(' ')[0]).toBe('KEPT');
    expect(await answer('/')).toBe(SITE['/']);
  });
});
