// The page's half of the Android app (android/README.md), which shows this same site in a
// window of its own. In a browser there is none of it, installed from Chrome or not.
//
// The app keeps the offline map itself and answers the page from it, in the service worker's
// place: it can download with no page open. Apps are older than the site, so nothing here
// may be missed if the one around the page does not have it.

/** What the app offers the page (`Page` in android/src/…/Shell.java), or null. */
export const androidApp = globalThis.eaterApp ?? null;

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
