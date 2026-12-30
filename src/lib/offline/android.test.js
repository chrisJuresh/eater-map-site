import { describe, expect, it, vi } from 'vitest';
import { allowAppUpdates, androidApp, appUpdates, hasNewerApp, installAppUpdate, installsUpdates, joinAndroidApp, offersAndroidApp, requestAppDownload } from './android.js';

function page() {
  const theme = { content: '#f2f2f7' };
  let changed;
  class MutationObserver {
    constructor(callback) {
      changed = callback;
    }
    observe() {}
  }
  const document = { querySelector: () => theme };
  return { navigator: {}, document, MutationObserver, repaint: (content) => ((theme.content = content), changed()) };
}

describe('in the Android app', () => {
  it('shares through the app, where the browser cannot', async () => {
    const app = { share: vi.fn() };
    const { navigator, ...rest } = page();
    joinAndroidApp({ app, navigator, ...rest });
    await navigator.share({ title: 'A place', url: 'https://site.test/?r=1' });
    expect(app.share).toHaveBeenCalledWith('A place', 'https://site.test/?r=1');
  });

  it('says what colour the page is, and again when that changes', () => {
    const app = { color: vi.fn() };
    const { repaint, ...rest } = page();
    joinAndroidApp({ app, ...rest });
    repaint('#1c1c1e');
    expect(app.color.mock.calls).toEqual([['#f2f2f7'], ['#1c1c1e']]);
  });

  it('asks for the download once the map is drawn', async () => {
    const app = { keep: vi.fn() };
    let draw;
    requestAppDownload({ app, settled: new Promise((resolve) => (draw = resolve)) });
    await Promise.resolve();
    expect(app.keep).not.toHaveBeenCalled();
    draw();
    await vi.waitFor(() => expect(app.keep).toHaveBeenCalledOnce());
  });

  it('gets by with an app that is older than all of this', async () => {
    const { navigator, ...rest } = page();
    joinAndroidApp({ app: {}, navigator, ...rest });
    expect(navigator.share).toBeUndefined();
    requestAppDownload({ app: {}, settled: Promise.resolve() });
    await Promise.resolve();
  });
});

describe('a later version of the app', () => {
  it('is told of in the app that is older', () => {
    expect(hasNewerApp({ app: { version: () => 2 }, offered: 3 })).toBe(true);
    expect(hasNewerApp({ app: {}, offered: 2 })).toBe(true); // the first, which does not say
  });

  it('is not told of in the newest app, in one newer than the site has, or in a browser', () => {
    for (const offered of [0, 1, 2]) expect(hasNewerApp({ app: { version: () => 2 }, offered })).toBe(false);
    expect(hasNewerApp({ app: null, offered: 3 })).toBe(false);
  });
});

describe('the updates of the app', () => {
  const app = (allowed, version = 3) => ({ version: () => version, updates: () => allowed, allow: vi.fn() });

  it('are there to tap while there is one, and at no other time', () => {
    for (const allowed of [true, false]) expect(appUpdates({ app: app(allowed), offered: 4 })).toBe('newer');
    for (const offered of [0, 2, 3]) expect(appUpdates({ app: app(true), offered })).toBeNull();
  });

  it('are installed by the app where it can', () => {
    expect(installsUpdates({ app: app(true) })).toBe(false);
    for (const asks of [true, false]) {
      const window = new EventTarget();
      const said = { done: vi.fn(), failed: vi.fn() };
      const able = { ...app(true, 4), update: vi.fn() };
      expect(installsUpdates({ app: able })).toBe(true);
      installAppUpdate({ app: able, window, ...said });
      expect(able.update).toHaveBeenCalledOnce();
      for (let i = 0; i < 2; i++) window.dispatchEvent(Object.assign(new Event('eaterupdate'), { detail: asks }));
      expect([said.done.mock.calls.length, said.failed.mock.calls.length]).toEqual(asks ? [1, 0] : [0, 1]);
    }
  });

  it('are allowed once, and then nothing is asked', () => {
    for (const offered of [0, 3]) {
      expect(appUpdates({ app: app(false), offered })).toBe('allow');
      expect(appUpdates({ app: app(true), offered })).toBeNull();
    }
    const asks = app(false);
    allowAppUpdates({ app: asks });
    expect(asks.allow).toHaveBeenCalledOnce();
  });

  it('are fetched by hand in a version that cannot do it', () => {
    expect(appUpdates({ app: { version: () => 2 }, offered: 3 })).toBe('newer');
    expect(appUpdates({ app: {}, offered: 3 })).toBe('newer');
    expect(appUpdates({ app: { version: () => 2 }, offered: 2 })).toBeNull();
  });

  it('are nothing in a browser', () => expect(appUpdates({ app: null, offered: 3 })).toBeNull());
});

describe('the offer of the app', () => {
  const chrome = (platform, platformVersion) => ({
    userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
    userAgentData: { platform, getHighEntropyValues: async () => ({ platformVersion }) }
  });
  const offers = (navigator, rest) => offersAndroidApp({ app: null, offered: 2, navigator, ...rest });

  it('is made on an Android that takes it', async () => {
    expect(await offers(chrome('Android', '14.0.0'))).toBe(true);
    expect(await offers(chrome('Android', '16.0.0'))).toBe(true);
    expect(await offers({ userAgent: 'Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0' })).toBe(true);
  });

  it('is made where Android does not say which it is', async () => {
    const { userAgent } = chrome();
    expect(await offers({ userAgent })).toBe(true);
    expect(await offers({ userAgentData: { platform: 'Android', getHighEntropyValues: () => Promise.reject(new Error('no')) } })).toBe(true);
  });

  it('is not made on an older Android, an iPhone or a computer', async () => {
    expect(await offers(chrome('Android', '13.0.0'))).toBe(false);
    expect(await offers({ userAgent: 'Mozilla/5.0 (Android 10; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0' })).toBe(false);
    expect(await offers({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15' })).toBe(false);
    expect(await offers(chrome('Windows', '15.0.0'))).toBe(false);
  });

  it('is not made in the app, or by a site that has none', async () => {
    expect(await offers(chrome('Android', '16.0.0'), { app: {} })).toBe(false);
    expect(await offers(chrome('Android', '16.0.0'), { offered: 0 })).toBe(false);
  });
});

describe('in a browser', () => {
  it('is nothing at all', () => {
    const { navigator, ...rest } = page();
    joinAndroidApp({ navigator, ...rest });
    expect(androidApp).toBeNull();
    expect(navigator).toEqual({});
  });
});
