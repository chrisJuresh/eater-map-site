# The Android app

The map (https://eater.chrisj.uk) in an app of its own. It shows the site in a `WebView`, so a deployment
reaches it without a new version of the app. What it adds is what a web app cannot do: it fetches the offline
map with the app closed, on Wi-Fi only, and keeps it in its own storage and not in Chrome's.

- `Shell` is the window: links, sharing, the back gesture, location. `App` is what goes on without it: when to
  fetch, and the notifications. `Work` is what Android starts, once there is Wi-Fi.
- `Keeper` fetches what is missing, `Site` asks the site for it, and `Kept` is the files, which answer the page
  in the server's place. These are plain Java, which `test/keeping.test.mjs` runs against a made-up site.
- The page's half is `src/lib/offline/android.js`. In a browser it is nothing.

It needs Android 14. It has no libraries, no Gradle, and no permission it does not ask for.

## One site, and one list

The website, the web app that Chrome installs and this app are the same pages from the same build. What they
keep offline is one list too: each build runs the service worker it has just made, and writes down what that
saves (`scripts/offline-list.mjs` → `offline.txt`: SHA-256, bytes, type and path). The app fetches that. So a
change to what is kept offline needs nothing done here. The build fails if the worker could not save something,
or saves it where the list would miss it, and the tests fail if the page and the app stop agreeing.

The app on a phone is older than the site. So `offline.txt` may gain fields at the end of a line, but the four
it has stay as they are, and so do the names in `Page` in `Shell.java`, which the page calls.

## Why the service worker does not do it

It was tried (WebView 133, on an emulator). It does run in a `WebView`, even in one with no window that Android
starts with the app closed. But it can only save a whole file: when Wi-Fi went at 45 of the 63 MB, all 45 were
lost. And it went straight on over mobile data. So in the app there is no service worker, `Kept` answers
instead, and the page is asked of the site first for 1.2 seconds, as the worker does it.

A `WebView` answers a request for part of a file oddly: it skips to the start of the part by itself, and then
does not stop at its end. `Kept.Part` is for that.

## Building

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File android\tools.ps1
python android/build.py
```

The first is needed once. It fetches a JDK and Google's Android SDK into `%USERPROFILE%\Android` and asks you to
accept Google's terms. The second writes `android/build/eater.apk`, which git ignores. The icon is the site's
own, as it is when you build.

## Giving it to the site

The site offers the app to download, at https://eater.chrisj.uk/eater-map.apk. In a browser on Android 14 or later,
"Install" has it beside the web app. For a new version:

1. Raise `VERSION` in `build.py`, build, and try it.
2. `python android/build.py --send`. That puts `eater-map-<version>.apk` in the private data repository, under
   `android/`. It needs `gh` signed in as the owner. A version that is there already is refused.
3. Release the site. Its build fetches the newest one (`scripts/fetch-data.mjs`) and puts it on the site
   (`scripts/android-app.mjs`).

Vercel cannot build the app, as it does not have the key, and this repository is public, so neither the file nor the
key goes in it. The file is in no copy kept offline: it is added after `offline.txt` is made, and the service worker
leaves it alone.

An app that is older than the one the site has shows "Update" at the top, which downloads it in the phone's browser.
Anybody can fetch the file, so it may hold nothing private.

**The signing key is not in the repository.** It is two files, `eater.p12` and `password`, in
`Documents\Eater Map signing key`. Android takes a later version only if the same key signed it. Without both
files the app has to be removed first, and it downloads the map again. If there is neither, `build.py` makes a
new key.

## Trying it

Serve a build over https with a certificate of your own, and build an app that believes it, which gets a
throwaway key:

```powershell
python android/build.py --try https://10.0.2.2:8443 --trust ca.pem --out <scratchpad>\eater.apk
```

`tools.ps1 -Emulator` adds a phone to run it on. The street tiles of the online map only come to the real site.
Worth trying after a change: closing the app in the middle of the download, Wi-Fi off with mobile data on, a
restart, no connection at all, one that never answers, and a new build while the app is closed
(`adb shell cmd jobscheduler run -f uk.chrisj.eater 2` looks at once). "Force stop" in Android's settings ends
the downloads until the app is next opened. That is Android's rule for every app.
