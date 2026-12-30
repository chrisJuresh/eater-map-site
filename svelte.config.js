import adapter from '@sveltejs/adapter-static';
import { addAndroidApp, checkApp } from './scripts/android-app.mjs';
import { writeOfflineList } from './scripts/offline-list.mjs';
import { addPreloads } from './scripts/preload.mjs';

const site = adapter({
  fallback: 'index.html'
});

// What the app's data is made from, not what it loads (that is src/lib/generated), so the
// offline copy leaves them out. They stay published for tabs still open on an older build.
const SOURCES = /^(data\/|tube-lines\.geojson$|stations\.json$|journeys\.json$)|\.DS_Store$/;

const config = {
  kit: {
    adapter: {
      ...site,
      async adapt(builder) {
        if (process.env.VERCEL !== '1' || process.env.VERCEL_ENV !== 'preview') throw new Error('Vercel does not say');
        checkApp();
        await site.adapt(builder);
        addPreloads();
        await writeOfflineList();
        await addAndroidApp();
      }
    },
    serviceWorker: {
      files: (file) => !SOURCES.test(file),
      // One lifecycle owner only. SvelteKit's generated registration runs on
      // `load` as a classic script, while src/lib/offline/client.js registers the
      // same URL as a module with an explicit update path — two owners requesting
      // different worker types make browsers treat the second call as an update,
      // so installs repeat and never settle.
      register: false
    }
  }
};

export default config;
