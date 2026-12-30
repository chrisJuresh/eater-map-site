import { describe, expect, it, vi } from 'vitest';
import { androidApp, joinAndroidApp, requestAppDownload } from './android.js';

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

describe('in a browser', () => {
  it('is nothing at all', () => {
    const { navigator, ...rest } = page();
    joinAndroidApp({ navigator, ...rest });
    expect(androidApp).toBeNull();
    expect(navigator).toEqual({});
  });
});
