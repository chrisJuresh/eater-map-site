// The page's half of the Android app (android/README.md), which shows this same site in a
// window of its own. In a browser there is none of it, installed from Chrome or not.
//
// The app keeps the offline map itself and answers the page from it, in the service worker's
// place: it can download with no page open. Apps are older than the site, so nothing here
// may be missed if the one around the page does not have it.

/** What the app offers the page (`Page` in android/src/…/Shell.java), or null. */
export const androidApp = globalThis.eaterApp ?? null;

/** Where the site has the app to download, if it does (scripts/android-app.mjs). */
export const APK = '/eater-map.apk';

/** The version of that, or 0 for none. */
const OFFERED = typeof __ANDROID_APP__ === 'undefined' ? 0 : __ANDROID_APP__;

/** The Android it needs, MIN_SDK in android/build.py. */
export const NEEDS_ANDROID = 14;

/** Whether to offer the app to whoever is here: in a browser, on an Android that takes it. */
export async function offersAndroidApp({ app = androidApp, offered = OFFERED, navigator }) {
  if (app || !offered) return false;
  const { userAgent = '', userAgentData: hints } = navigator;
  if (hints ? hints.platform !== 'Android' : !/Android/.test(userAgent)) return false;
  // Chrome says Android 10 to everybody, and the truth if it is asked.
  const told = hints ? await hints.getHighEntropyValues(['platformVersion']).catch(() => null) : null;
  const version = hints ? told?.platformVersion : / Android 10; K\)/.test(` ${userAgent}`) ? '' : /Android (\d+)/.exec(userAgent)?.[1];
  return !(parseInt(version) < NEEDS_ANDROID); // one that does not say is offered it
}

/** Whether the site has a later version than the app around the page. The first could not say. */
export function hasNewerApp({ app = androidApp, offered = OFFERED } = {}) {
  return Boolean(app) && offered > (app.version?.() ?? 1);
}

/** What there is to tap in the app for its updates: 'allow', for it to install them itself, which Android wants
 * allowed once, or 'newer', where it is too old for that, or missed one and so seems not to manage. */
export function appUpdates({ app = androidApp, offered = OFFERED } = {}) {
  if (app?.updates && !app.updates()) return 'allow';
  if (app?.updates) return offered > app.version() + 1 ? 'newer' : null;
  return hasNewerApp({ app, offered }) ? 'newer' : null;
}

/** Opens Android's page on which that is allowed. */
export const allowAppUpdates = ({ app = androidApp } = {}) => app.allow();

/** The download from inside the app, which does none itself: the phone's browser is given it. */
export const newerAppLink = ({ host }) => `intent://${host}${APK}#Intent;scheme=https;end`;

/** Gives the page what Chrome would, and the app what Chrome reads off the page itself. */
export function joinAndroidApp({ app = androidApp, navigator, document, MutationObserver } = {}) {
  if (!app) return;
  // A WebView has no share sheet of its own.
  if (app.share && !navigator.share) navigator.share = async ({ title = '', url = '' }) => app.share(title, url);
  // The bars above and below the page are the app's to colour.
  const theme = document.querySelector('meta[name="theme-color"]');
  if (!theme || !app.color) return;
  const tell = () => app.color(theme.content);
  tell();
  new MutationObserver(tell).observe(theme, { attributes: true, attributeFilter: ['content'] });
}

/** Has the app bring its copy of the map up to date, once `settled` resolves. */
export function requestAppDownload({ app = androidApp, settled }) {
  settled.then(() => app?.keep?.());
}
