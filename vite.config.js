import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import { appVersion } from './scripts/android-app.mjs';

export default defineConfig({
  plugins: [sveltekit()],
  // Of the Android app that this build has (src/lib/offline/android.js).
  define: { __ANDROID_APP__: appVersion() },
  server: {
    host: '127.0.0.1'
  },
  preview: {
    host: '127.0.0.1'
  },
  build: {
    // maplibre-gl is a single large (legitimate) chunk; silence the default nag.
    chunkSizeWarningLimit: 1600,
    // The generated data stays in files of its own, however small: written into the
    // scripts, every visit would wait for all of it.
    assetsInlineLimit: (file) => (file.includes('/lib/generated/') ? false : undefined)
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.js', 'data-pipeline/**/*.test.mjs', 'scripts/**/*.test.mjs', 'android/**/*.test.mjs']
  }
});
