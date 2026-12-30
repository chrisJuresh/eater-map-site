<script>
  import { onMount, tick as settled, untrack } from 'svelte';
  import { pushState, replaceState } from '$app/navigation';
  import { MOBILE_LAYOUT_MAX_WIDTH, MOBILE_SEARCH_VISIBLE_RESULTS } from '$lib/constants.js';
  import { addDetails, loadDetails, loadPlaces } from '$lib/data.js';
  import { androidApp, offersAndroidApp, requestAppDownload } from '$lib/offline/android.js';
  import { requestOfflinePack } from '$lib/offline/client.js';
  import { whenMapSettled } from '$lib/settled.js';
  import { geocodePlace, isArea } from '$lib/geocode.js';
  import { buildAppUrl, parseUrlState, serializeView } from '$lib/urlState.js';
  import { startFinder } from '$lib/journeyFinder.js';
  import { loadService, sameService, SERVICE_EVERY_MS } from '$lib/service.js';
  import { AppState } from '$lib/state.svelte.js';
  import { watchTheme } from '$lib/theme.js';
  import TopBar from '$lib/ui/TopBar.svelte';
  import SearchResults from '$lib/ui/SearchResults.svelte';
  import ZoomControls from '$lib/ui/ZoomControls.svelte';
  import OpenFilter from '$lib/ui/OpenFilter.svelte';
  import ListToggle from '$lib/ui/ListToggle.svelte';
  import TravelFilter from '$lib/ui/TravelFilter.svelte';
  import Notice from '$lib/ui/Notice.svelte';
  import MapCredit from '$lib/ui/MapCredit.svelte';
  import LinesPopup from '$lib/ui/LinesPopup.svelte';
  import Sidebar from '$lib/ui/Sidebar.svelte';
  import InstallHelp from '$lib/ui/InstallHelp.svelte';

  const app = new AppState();
  // The map's code is most of the app. It comes once the search bar and buttons are on the
  // screen, or they would wait for it (the page asks for the file early: preload.mjs).
  let MapView = $state.raw(null);
  let mapView = $state.raw();
  let mapCode = null;
  const loadMap = () =>
    (mapCode ??= (async () => {
      await new Promise((resolve) => {
        requestAnimationFrame(() => setTimeout(resolve));
        setTimeout(resolve, 200); // no frames are drawn in a tab opened in the background
      });
      MapView = (await import('$lib/map/MapView.svelte')).default;
      await settled();
    })().catch((error) => {
      mapCode = null; // so that trying again does
      throw error;
    }));
  let topBar;

  // Deep link (?r=<id> and #zoom/lat/lon) — parsed before the map is created so a
  // shared view/restaurant wins over the automatic home view. Client-only app
  // (ssr=false), but guard anyway.
  const urlState = typeof window !== 'undefined' ? parseUrlState(window.location.href) : { restaurantId: null, view: null };
  let viewHash = urlState.view ? serializeView(urlState.view.zoom, urlState.view.lat, urlState.view.lon) : '';
  let pendingRestaurantId = urlState.restaurantId;
  let deferredInstallPrompt = null;

  // The one place the 820px breakpoint is read in JS: the components that float
  // over the map on this layout report what they cover, and the camera keeps a
  // jumped-to restaurant clear of it.
  const mobileLayoutQuery =
    typeof window !== 'undefined' ? window.matchMedia(`(max-width: ${MOBILE_LAYOUT_MAX_WIDTH}px)`) : null;

  if (typeof navigator !== 'undefined') {
    app.mobileLayout = mobileLayoutQuery?.matches ?? false;
    app.isAndroid = /Android/i.test(navigator.userAgent || '');
    app.isIos = /iPad|iPhone|iPod/i.test(navigator.userAgent || '') && !window.MSStream;
    app.isStandalone =
      window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true || Boolean(androidApp);
    app.online = navigator.onLine;
  }

  onMount(() => {
    const stopTheme = watchTheme((dark) => (app.dark = dark));
    const onConnectivityChange = () => (app.online = navigator.onLine);
    const onLayoutChange = (event) => (app.mobileLayout = event.matches);
    const onBeforeInstallPrompt = (event) => {
      event.preventDefault();
      deferredInstallPrompt = event;
      app.canInstall = true;
    };
    const onAppInstalled = () => {
      app.canInstall = false;
      app.isStandalone = true;
    };
    const onServiceWorkerMessage = (event) => {
      const data = event.data || {};
      if (data.type === 'precache-progress') {
        app.offlineState = data.loaded >= data.total && data.total > 0 ? 'ready' : 'downloading';
        app.downloadLoaded = data.loaded || 0;
        app.downloadTotal = data.total || 0;
      } else if (data.type === 'precache-done') {
        app.offlineState = 'ready';
        if (data.total) {
          app.downloadLoaded = data.total;
          app.downloadTotal = data.total;
        }
      } else if (data.type === 'precache-idle') {
        if (app.offlineState === 'unknown') app.offlineState = 'idle';
      }
    };
    const onKeyDown = (event) => {
      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.target.closest?.('input, dialog')) {
        event.preventDefault();
        topBar?.focus();
        return;
      }
      if (event.key !== 'Escape' || app.showInstallHelp) return; // the dialog closes itself
      if (app.linesPopup || app.hoverLines) {
        app.linesPopup = null;
        app.hoverLines = null;
      } else if (app.selected) app.closeDetails();
    };

    window.addEventListener('online', onConnectivityChange);
    window.addEventListener('offline', onConnectivityChange);
    mobileLayoutQuery?.addEventListener('change', onLayoutChange);
    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('popstate', onPopState);
    let stopAskingForPack = () => {};
    // The offline map is ~85 MB. Started now, it would be competing with this one.
    if (androidApp) requestAppDownload({ settled: whenMapSettled });
    else if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onServiceWorkerMessage);
      stopAskingForPack = requestOfflinePack({ serviceWorker: navigator.serviceWorker, settled: whenMapSettled });
    }

    // What is open changes with the clock. Phones freeze timers in the background, so
    // coming back to the app checks it too.
    const tick = () => {
      app.now = Date.now();
      // The app can sit in the background for days: a dinner that has been is not "later".
      if (app.when === 'later' && app.plannedAt < app.now) app.when = 'now';
    };
    const clock = setInterval(tick, 30000);
    document.addEventListener('visibilitychange', tick);

    offersAndroidApp({ navigator }).then((offers) => (app.offersAndroidApp = offers));

    loaded = load();

    return () => {
      clearInterval(clock);
      document.removeEventListener('visibilitychange', tick);
      stopTheme();
      stopAskingForPack();
      window.removeEventListener('online', onConnectivityChange);
      window.removeEventListener('offline', onConnectivityChange);
      mobileLayoutQuery?.removeEventListener('change', onLayoutChange);
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('popstate', onPopState);
      if ('serviceWorker' in navigator) navigator.serviceWorker.removeEventListener('message', onServiceWorkerMessage);
    };
  });

  const located = $derived(Boolean(app.origin));
  // How long it takes to get to everywhere: worked out once we know where from, and not
  // before the dots are up, which it would delay.
  let findJourneys = $state.raw(null);
  $effect(() => {
    if (located && !app.loading) untrack(() => (findJourneys ??= startFinder()));
  });
  $effect(() => {
    const question = app.journeyQuestion;
    if (!question) return;
    findJourneys?.then((ask) => {
      if (ask) ask(question, (found) => (app.found = found));
      else app.onlyGuesses = true;
    });
  });

  // Which lines are running, once there is a journey to make: asked again every five
  // minutes while someone is looking.
  $effect(() => {
    if (!located || !app.online) return;
    let askedAt = -Infinity;
    const ask = async () => {
      if (document.hidden || performance.now() - askedAt < SERVICE_EVERY_MS - 1000) return;
      askedAt = performance.now();
      const service = await loadService();
      // The same news as last time should not have every journey worked out again.
      if (sameService(service, untrack(() => app.service))) return;
      app.service = service;
    };
    ask();
    const timer = setInterval(ask, SERVICE_EVERY_MS);
    document.addEventListener('visibilitychange', ask);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', ask);
    };
  });

  let loaded = Promise.resolve(); // settles when the restaurants are in, or have failed

  async function load() {
    app.loading = true;
    app.loadError = '';
    try {
      const map = loadMap();
      map.catch(() => {}); // dealt with below
      const { restaurants, stats } = await loadPlaces();
      app.setRestaurants(restaurants, stats);
      await map;
      mapView?.applyFallbackHomeView();
      app.loading = false;
      await fillIn();
      if (pendingRestaurantId) {
        const restaurant = app.byId.get(pendingRestaurantId);
        pendingRestaurantId = null;
        if (restaurant) {
          linked = restaurant;
          app.select(restaurant);
          // A shared view hash wins; otherwise jump straight to the restaurant.
          if (!urlState.view) mapView?.flyToRestaurant(restaurant, { jump: true });
        } else {
          writeUrl(); // unknown id: drop it from the URL
          app.notify('That restaurant is no longer on the map');
        }
      }
    } catch (error) {
      app.loadError = error instanceof Error ? error.message : String(error);
    } finally {
      app.loading = false;
    }
  }

  /** The descriptions and links, which come after the dots. */
  async function fillIn() {
    try {
      addDetails(app.restaurants, await loadDetails());
      app.detailed = true;
    } catch {
      app.notify('The descriptions didn’t load', { label: 'Try again', run: () => (loaded = fillIn()) });
    }
  }

  // ---- URL sync (replaceState — no history spam, works offline) -----------------
  // The one entry that is added: on a phone, opening the details adds one, so that Back
  // closes them. Closing them any other way goes back too, so it never leaves a spare.
  const isSheetEntry = (state) => Boolean(state?.['sveltekit:states']?.sheet);
  let onSheetEntry = typeof window !== 'undefined' && isSheetEntry(window.history.state); // true after a reload
  let goingBack = false;
  let linked = null; // opened by the link itself: Back belongs to wherever that was

  function writeUrl() {
    if (goingBack) return; // onPopState writes it, on the entry it lands on
    try {
      // pendingRestaurantId keeps a shared ?r= alive while the data is still
      // loading (the home-view moveend fires before the data arrives).
      const id = app.selected?.id ?? pendingRestaurantId ?? null;
      const url = buildAppUrl({ restaurantId: id, viewHash });
      if (app.selected !== linked) linked = null;
      if (app.selected && app.mobileLayout && !onSheetEntry && !linked) {
        pushState(url, { sheet: true });
        onSheetEntry = true;
      } else if (!id && onSheetEntry) {
        goingBack = true;
        window.history.back();
      } else {
        replaceState(url, onSheetEntry ? { sheet: true } : {});
      }
    } catch {
      // router not ready yet — the next moveend/selection will retry
    }
  }

  $effect(() => {
    app.selected;
    // The router's own address is reactive: tracked, this would write halfway through a Back.
    untrack(writeUrl);
  });

  function onPopState({ state }) {
    if (!state) return; // someone edited the address
    // The router hears this event too, and has to have finished with it first.
    setTimeout(() => {
      const mine = goingBack;
      goingBack = false;
      onSheetEntry = isSheetEntry(state);
      if (!mine && !onSheetEntry && app.selected) return app.closeDetails();
      if (!mine && onSheetEntry && !app.selected) {
        const restaurant = app.byId.get(parseUrlState(window.location.href).restaurantId);
        if (restaurant) {
          app.select(restaurant);
          if (!app.inView.includes(restaurant)) mapView?.flyToRestaurant(restaurant);
          return;
        }
      }
      writeUrl();
    });
  }

  function onViewChange({ zoom, lat, lon }) {
    viewHash = serializeView(zoom, lat, lon);
    writeUrl();
  }

  // ---- Actions -------------------------------------------------------------------
  async function selectFromSearch(restaurant) {
    app.select(restaurant);
    blurOnPhone();
    await settled(); // the sheet is up and the list has shrunk: land between them
    mapView?.flyToRestaurant(restaurant);
  }

  function selectFromList(restaurant) {
    app.select(restaurant);
  }

  // Enter. A restaurant's own name opens it; anything else may be a place or an
  // address, so go there (online), or failing that to the top match.
  async function goToSearch() {
    const q = app.searchText;
    if (!q) return;
    await loaded; // asked before the restaurants arrived, it could only be a place
    if (q !== app.searchText) return;
    const named = app.searchResults.find((r) => [r.name, r.nameCore, r.nowCalled].some((name) => name?.toLowerCase() === q));
    if (named) return selectFromSearch(named);
    if (await goToPlace({ orMatch: app.searchResults.length > 0 })) return;
    if (app.searchResults.length) selectFromSearch(app.searchResults[0]);
  }

  // One lookup counts, the latest. Choosing a restaurant or moving the map while it is
  // out calls it off: a late answer must not take the map from under you.
  let lookup = 0;
  function cancelLookup() {
    lookup += 1;
    app.findingPlace = false;
  }

  $effect(() => {
    app.selected;
    app.query;
    cancelLookup();
  });

  function onUserMove() {
    cancelLookup();
    // On a phone the list covers the map's buttons. Moving the map is done with it;
    // the words stay, and the field brings it back.
    if (app.mobileLayout && !app.selected && app.searchText) {
      app.resultsHidden = true;
      blurOnPhone();
    }
  }

  /** Fly to the place the search names. True when there is nothing left to do: it is
   *  there, or it was called off. `orMatch`: some restaurant matches too, so only a real
   *  area will do, and not finding one needs no message. */
  async function goToPlace({ orMatch = false } = {}) {
    const q = app.query.trim();
    if (!q) return false;
    let problem = `Couldn’t find a place called “${q}”`;
    if (navigator.onLine) {
      const mine = ++lookup;
      app.findingPlace = true;
      try {
        const place = await geocodePlace(q);
        if (mine !== lookup) return true;
        if (place && (!orMatch || isArea(place))) {
          // The words were a place, not a filter: left in, they would hide every
          // restaurant there that does not happen to contain them.
          app.query = '';
          app.closeDetails();
          blurOnPhone();
          mapView?.flyToPlace(place);
          return true;
        }
      } catch {
        if (mine !== lookup) return true;
        problem = 'Couldn’t look up places just now. Try again in a moment.';
      } finally {
        if (mine === lookup) app.findingPlace = false;
      }
    } else {
      problem = 'Looking up places needs the internet';
    }
    if (!orMatch) {
      blurOnPhone(); // the message is where the keyboard would be
      app.notify(problem);
    }
    return false;
  }

  function showAllOnMap() {
    app.closeDetails();
    app.resultsHidden = true;
    app.activeResult = -1;
    blurOnPhone();
    // Not the ones shut for good: they would only widen the view.
    const going = app.filtered.filter((r) => app.statuses.get(r)?.state !== 'gone');
    mapView?.flyToAll(going.length ? going : app.filtered);
  }

  /** The keyboard covers half a phone, so put it away once a search has an answer. */
  function blurOnPhone() {
    if (app.mobileLayout) document.activeElement?.blur?.();
  }

  function install() {
    // With the Android app on offer there are two to choose from.
    if (deferredInstallPrompt && !app.offersAndroidApp) installFromBrowser();
    else app.showInstallHelp = true;
  }

  async function installFromBrowser() {
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    app.canInstall = false;
  }
</script>

<svelte:head>
  <title>Eater Restaurant Map</title>
  <meta name="description" content="Full map of restaurants featured in Eater map guides. Works offline." />
</svelte:head>

<main class="app-shell">
  {#if app.mobileLayout && !app.selected}<h1 class="sr-only">Eater Restaurant Map</h1>{/if}
  <section
    class="map"
    class:offline={!app.online}
    style={`--topbar-height: ${app.topbarHeight}px; --mobile-search-visible-results: ${MOBILE_SEARCH_VISIBLE_RESULTS};`}
  >
    {#if MapView}<MapView bind:this={mapView} {app} initialView={urlState.view} {onViewChange} {onUserMove} />{/if}

    {#if app.loading}
      <div class="state-pill" role="status"><span class="spinner" aria-hidden="true"></span>Loading restaurants</div>
    {:else if app.loadError}
      <div class="state-card" role="alert">
        <strong>The restaurants didn’t load</strong>
        <p>{app.online ? 'Something went wrong on the way.' : 'You are offline, and they are not saved on this device yet.'}</p>
        <button type="button" onclick={() => (loaded = load())}>Try again</button>
      </div>
    {/if}

    <TopBar bind:this={topBar} {app} onGoToSearch={goToSearch} onInstall={install} onSelect={selectFromSearch} />
    <SearchResults {app} onSelect={selectFromSearch} onGoToPlace={() => goToPlace()} onShowAll={showAllOnMap} />
    <ZoomControls {app} onZoom={(d) => mapView?.zoomBy(d)} onLocate={() => mapView?.locate({ restart: true })} />
    <div class="filters" class:taken={app.reachOpen}>
      <OpenFilter {app} />
      <TravelFilter {app} onLocate={() => mapView?.locate({ restart: true })} />
      <ListToggle {app} onMap={(r) => mapView?.isOnMap(r) ?? true} onShowAll={showAllOnMap} />
    </div>
    <LinesPopup {app} />

    <MapCredit {app} />
    <Notice {app} />
  </section>

  <Sidebar {app} onSelectFromList={selectFromList} />
</main>

<InstallHelp {app} onInstall={installFromBrowser} />

<style>
  .app-shell {
    display: grid;
    grid-template-columns: minmax(0, 1fr) min(400px, 32vw);
    width: 100vw;
    height: 100dvh;
    overflow: hidden;
  }

  .map {
    position: relative;
    min-width: 0;
    height: 100%;
    overflow: hidden;
    background: var(--map-void);
  }

  /* Offline: undownloaded areas are transparent (no basemap background layer),
     revealing this "offline" watermark on the container behind the map canvas. */
  .map.offline {
    background-image: url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='150'%20height='96'%3E%3Ctext%20x='6'%20y='54'%20font-family='sans-serif'%20font-size='17'%20fill='%23aab0a6'%20transform='rotate(-18%206%2054)'%3Eoffline%3C/text%3E%3C/svg%3E");
  }

  :global(:root[data-theme='dark']) .map.offline {
    background-image: url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='150'%20height='96'%3E%3Ctext%20x='6'%20y='54'%20font-family='sans-serif'%20font-size='17'%20fill='%23565a60'%20transform='rotate(-18%206%2054)'%3Eoffline%3C/text%3E%3C/svg%3E");
  }

  .state-pill {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    z-index: 20;
    padding: 11px 18px;
    border-radius: var(--r-full);
    color: var(--label);
    background: var(--glass-thick);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-2);
    font-size: var(--control-font);
    font-weight: var(--control-weight);
    display: flex;
    align-items: center;
    gap: 10px;
    white-space: nowrap;
    /* Not for a load that is over in a blink. */
    animation: appear 200ms ease 250ms backwards;
  }

  .spinner {
    width: 16px;
    height: 16px;
    border: 2px solid var(--fill-secondary);
    border-top-color: var(--blue);
    border-radius: 50%;
    animation: spin 800ms linear infinite;
  }

  @keyframes appear {
    from {
      opacity: 0;
    }
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  .state-card {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    z-index: 20;
    width: min(300px, calc(100% - 40px));
    padding: 20px;
    border-radius: var(--r-card);
    background: var(--glass-thick);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-2);
    text-align: center;
  }

  .state-card strong {
    font-size: 17px;
    font-weight: 600;
  }

  .state-card p {
    margin: 4px 0 16px;
    color: var(--label-secondary);
    font-size: 15px;
    line-height: 1.35;
  }

  .state-card button {
    min-height: var(--control-h-sm);
    padding: 0 24px;
    border: 0;
    border-radius: var(--r-full);
    color: #fff;
    background: var(--blue-solid);
    font-size: var(--control-font);
    font-weight: var(--control-weight);
    cursor: pointer;
  }

  .filters {
    position: absolute;
    left: 12px;
    bottom: max(12px, env(safe-area-inset-bottom));
    z-index: 11;
    display: flex;
    align-items: center;
    gap: 8px;
    pointer-events: none;
  }

  /* The travel time's dial has the whole row while it is open. */
  .filters > :global(*) {
    transition: opacity 160ms ease, visibility 0s;
  }

  .filters.taken > :global(:not(.travel-filter)) {
    opacity: 0;
    visibility: hidden;
    transition: opacity 120ms ease, visibility 0s 120ms;
  }

  @media (max-width: 820px) {
    .app-shell {
      display: block;
    }

    .map {
      height: 100dvh;
    }
  }
</style>
