<script>
  import { onMount, untrack } from 'svelte';
  import maplibregl from 'maplibre-gl';
  import 'maplibre-gl/dist/maplibre-gl.css';
  import { PMTiles, Protocol } from 'pmtiles';
  import {
    BOTTOM_CONTROLS,
    GB_FIT_BOUNDS,
    HOME_MAX_ZOOM,
    HOME_VIEW_PADDING,
    HOVER_HOLD_PX,
    JUMP_MARKER_TOP_GAP,
    LINES_HIT_PX,
    LOCATION_ZOOM,
    LONDON_BOUNDS,
    MAX_ZOOM,
    MIN_ZOOM_OFFLINE_FLOOR,
    MIN_ZOOM_ONLINE,
    OFFLINE_MAX_BOUNDS,
    ONLINE_TILE_URL,
    POPUP_GAP,
    SEARCH_ZOOM,
    clamp,
    hasCoordinates
  } from '../constants.js';
  import { buildLocalStyle, buildOnlineStyle, LINE_QUERY_LAYERS, STATION_ICON, STATION_LAYER, stationIcon } from './style.js';
  import { keepAhead } from './ahead.js';
  import { createHoverIntent } from './hoverIntent.js';
  import { MarkerRenderer } from './markers.js';
  import { railProtocol } from './railPacks.js';
  import { coverage, streetProtocol } from './savedTiles.js';
  import { assetUrl } from '../assets.js';
  import { androidApp } from '../offline/android.js';
  import { ARCHIVES } from '../offline/savedMap.js';
  import { mapSettled } from '../settled.js';
  import { loadStations, stationsNow, stationsWithin } from '../stations.js';

  /**
   * @type {{ app: import('../state.svelte.js').AppState,
   *          initialView?: {zoom:number,lat:number,lon:number} | null,
   *          saved?: boolean, // whether the whole map is on this phone
   *          onViewChange?: (view: {zoom:number,lat:number,lon:number}) => void,
   *          onUserMove?: () => void }}
   */
  let { app, initialView = null, saved = false, onViewChange, onUserMove } = $props();

  const HOME_BOUNDS = [
    [LONDON_BOUNDS.minLon, LONDON_BOUNDS.minLat],
    [LONDON_BOUNDS.maxLon, LONDON_BOUNDS.maxLat]
  ];
  const HOME_FIT = { padding: HOME_VIEW_PADDING, maxZoom: HOME_MAX_ZOOM };

  let mapEl;
  let map;
  let mapReady = $state(false);
  let stationsLoaded = $state(0); // bumps when /stations.json lands, to re-derive open popups
  let renderer;
  let ahead; // loads tiles before they are needed
  let resizeObserver;
  let locationWatchId = null;
  let homeViewApplied = false;
  let mapWasInteractedWith = false;
  let touches = 0; // counts them, to tell whether there were any since
  let styleMode = ''; // 'online' | 'local'
  let styleDark = false; // the theme the current style was built for
  let settleFrame = 0;
  let userMove = false; // is the camera moving in the user's hands, or under ours?
  let keepClear = false; // hold the selection clear of the chrome until the user moves the map
  let sliding = false; // …by a slide that is under way
  let hover; // when the cursor gets to open the stations pane (see hoverIntent.js)
  let popupFit = 0; // generation of the popups' placement decision

  onMount(() => {
    const protocol = new Protocol();
    // The same readers for both, which remember where in the file each tile is.
    const archives = ARCHIVES.map((path) => new PMTiles(`${location.origin}${path}`));
    for (const archive of archives) protocol.add(archive);
    maplibregl.addProtocol('pmtiles', protocol.tile);
    maplibregl.addProtocol('streets', streetProtocol(archives));
    maplibregl.addProtocol('rail', railProtocol((name) => assetUrl(`${name}.bin`)));

    // Coarse pointers (thumbs) get a larger tap target + a more forgiving cycle
    // window so tapping through stacked markers doesn't demand pixel precision.
    const coarsePointer = window.matchMedia?.('(any-pointer: coarse)')?.matches ?? false;
    const isTouch = (event) => coarsePointer || event?.originalEvent?.pointerType === 'touch';
    // Hover is a fine-pointer affordance. A tap also emits one compatibility
    // mousemove, which would otherwise leave a hover popup stuck on screen with
    // no mouseout to clear it — so gate on hover capability, and on hybrids
    // swallow the single synthetic move a touch produces.
    const canHover = window.matchMedia?.('(hover: hover)')?.matches ?? true;
    let touchSyntheticMove = false;

    const startOnline = app.online && Boolean(ONLINE_TILE_URL);
    styleMode = startOnline ? 'online' : 'local';
    styleDark = app.dark;
    if (initialView) {
      // A shared/deep-linked view wins over the automatic home/location view.
      homeViewApplied = true;
      mapWasInteractedWith = true;
    }
    // Tiles are laid out off the page's thread, outside Safari on one worker unless told
    // otherwise: with two, a screenful is ready sooner. Few cores have none to spare.
    if (navigator.hardwareConcurrency >= 4) maplibregl.setWorkerCount(Math.max(2, maplibregl.getWorkerCount()));
    map = new maplibregl.Map({
      container: mapEl,
      style: startOnline ? buildOnlineStyle(app.dark, saved) : buildLocalStyle(app.dark),
      // Opens on the view it is going to show, or it would fetch tiles for another first.
      ...(initialView
        ? { center: [initialView.lon, initialView.lat], zoom: initialView.zoom }
        : { bounds: HOME_BOUNDS, fitBoundsOptions: HOME_FIT }),
      minZoom: startOnline ? MIN_ZOOM_ONLINE : MIN_ZOOM_OFFLINE_FLOOR,
      maxZoom: MAX_ZOOM,
      maxBounds: startOnline ? undefined : OFFLINE_MAX_BOUNDS,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      renderWorldCopies: false,
      maxTileCacheZoomLevels: navigator.deviceMemory < 4 ? 6 : 8, // room for what `ahead` loads
      validateStyle: import.meta.env.DEV // slow on a phone, and ours never vary (style.test.js checks them)
    });
    map.touchZoomRotate.disableRotation();
    const covers = saved ? coverage(archives) : () => false;
    ahead = keepAhead(map, {
      saved: (source, ...tile) => (source === 'world' ? covers(...tile) : saved || source !== 'tube')
    });

    renderer = new MarkerRenderer({
      map,
      host: mapEl,
      read: () => ({
        restaurants: app.filtered,
        statuses: app.statuses,
        selected: app.selected,
        userLocation: app.userLocation,
        dark: app.dark,
        anyTime: app.when === 'any',
        eater38: app.eater38,
        within: app.within,
        journeys: app.journeys,
        // Docked, the stations no longer sit at the point they are measured from,
        // so that point gets a mark of its own.
        root: app.stationsDocked ? app.linesPopup : null
      }),
      onVisibleCount: (count) => {
        if (app.visibleMarkerCount !== count) app.visibleMarkerCount = count;
      }
    });

    map.on('error', (event) => console.error('MapLibre error:', event.error?.message || event.error));
    map.on('styleimagemissing', ({ id }) => {
      if (id !== STATION_ICON || map.hasImage(id)) return;
      const { image, options } = stationIcon();
      map.addImage(id, image, options);
    });
    // Every time, not once: a new style (offline, a lost context) comes without the dots.
    map.on('style.load', () => renderer.attach());
    // Not 'load': that waits for every tile, and on a poor connection can wait until
    // the map is next moved. The dots need none of them.
    map.once('style.load', () => {
      mapReady = true;
      if (styleMode === 'local') updateOfflineMinZoom();
      // A cached geolocation fix can arrive before this (setLocationView is a
      // no-op until mapReady) — apply it now instead of stranding the default view.
      if (app.userLocation && !homeViewApplied && !mapWasInteractedWith) setLocationView(app.userLocation);
      else applyFallbackHomeView();
      renderer.schedule();
      settleSoon();
    });
    map.on('move', () => {
      // The popups are pinned to a place on the map, so re-project them every
      // frame of the camera move.
      replacePopups();
    });
    map.on('moveend', () => {
      sliding = false;
      renderer.schedule();
      settleSoon();
      // A fan that opened or closed on the way needs a different berth.
      if (app.selectionLines && fanKey() !== app.selectionLines.fanKey) app.selectionLines = placePopup(app.selectionLines);
      const center = map.getCenter();
      onViewChange?.({ zoom: map.getZoom(), lat: center.lat, lon: center.lng });
    });
    map.on('idle', () => settleSoon());
    map.once('idle', mapSettled);
    map.on('movestart', (event) => {
      // A move with an originalEvent is a drag, a pinch or a wheel: the user's
      // hands, so the open popups ride rather than re-fit until it ends.
      userMove = Boolean(event.originalEvent);
      if (event.originalEvent) {
        interacted();
        keepClear = false;
        onUserMove?.();
      }
    });
    // The popup is rooted where the tap landed: on the restaurant if one was
    // selected, otherwise on the point itself when that point is on the rail
    // network. Selecting therefore clears any tap-rooted popup — the new
    // selection owns the root. (The popup is pointer-events:none, so it never
    // eats the next tap.)
    map.on('click', (event) => {
      if (performance.now() - app.menuClosedAt < 500) return; // that press shut a menu
      interacted();
      const hovered = app.pinnedLines ? null : app.hoverLines;
      hover.clear();
      const action = renderer.activate(event.point, { touch: isTouch(event) });
      if (action?.type === 'select') {
        app.linesPopup = null;
        app.select(action.restaurant);
        revealSelection();
        return;
      }
      // Pressing the line whose stations are already showing keeps that pane,
      // rather than swapping it for one a few px away.
      const keep = hovered && Math.hypot(hovered.x - event.point.x, hovered.y - event.point.y) <= HOVER_HOLD_PX;
      app.linesPopup = railUnder(event.point) ? (keep ? hovered : stationsPopupAt(event.point)) : null;
    });
    // Desktop hover: the stations around wherever the cursor rests, until a press
    // pins some (touch devices rely on the tap above). hitTest is non-mutating, so
    // hovering never disturbs the tap-cycle state.
    hover = createHoverIntent({
      root: () => app.hoverLines,
      show: (point) => (app.hoverLines = stationsPopupAt(point)),
      hide: () => (app.hoverLines = null)
    });
    map.on('touchstart', () => {
      touchSyntheticMove = true;
      hover.clear(); // the tap owns the popup from here
    });
    map.on('mousemove', (event) => {
      if (!canHover) return;
      if (touchSyntheticMove) {
        touchSyntheticMove = false;
        return;
      }
      // Dragging the map: the pane rides along with it.
      if (event.originalEvent.buttons) {
        hover.hold();
        return;
      }
      // A restaurant and a line can share a point, and one must not hide the
      // other: rail under the cursor counts either way.
      const overRestaurant = Boolean(renderer.hitTest(event.point));
      // Not over an open fan, though: there the cursor is choosing between dots,
      // and a pane opening beside it would cover the ones it is choosing from.
      const overRail = !(renderer.isFanOpen() && overRestaurant) && railUnder(event.point);
      if (app.pinnedLines) hover.clear();
      else hover.move(event.point, overRail);
      map.getCanvas().style.cursor = overRestaurant || overRail ? 'pointer' : '';
    });
    map.on('mouseout', () => hover.leave());

    resizeObserver = new ResizeObserver(() => {
      map?.resize();
      if (styleMode === 'local') updateOfflineMinZoom();
      renderer?.schedule();
    });
    resizeObserver.observe(mapEl);

    // Walk distances need every station, including the ones off screen — a small
    // list of its own, fetched once alongside the map.
    loadStations().then((stations) => {
      if (stations.length) stationsLoaded += 1;
    });

    locate();

    return () => {
      hover.hold();
      resizeObserver?.disconnect();
      stopLocationTracking();
      if (settleFrame) cancelAnimationFrame(settleFrame);
      renderer?.destroy();
      ahead?.stop();
      map?.remove();
      maplibregl.removeProtocol('pmtiles');
      maplibregl.removeProtocol('streets');
    };
  });

  // Redraw when the filtered set, what is open, selection, or user location changes.
  $effect(() => {
    app.filtered;
    app.statuses;
    app.selected;
    app.userLocation;
    app.eater38;
    app.within;
    app.journeys;
    if (mapReady) {
      renderer?.schedule();
      settleSoon();
    }
  });

  // The chrome can take more of the map after the slide was worked out: the
  // stations arrive late on a slow connection, or a taller sheet opens.
  $effect(() => {
    app.mapBandTop;
    app.mapBandBottom;
    if (keepClear && app.selected) revealSelection();
  });

  // The mark at a tapped point comes and goes with its stations.
  $effect(() => {
    app.linesPopup;
    app.stationsDocked;
    if (mapReady) renderer?.schedule();
  });

  // A selected restaurant roots the popup on itself: the stations you could walk
  // to from its door, with what runs from each. Re-derived on every selection
  // change, and again once the station list has actually loaded.
  $effect(() => {
    const restaurant = app.selected;
    stationsLoaded;
    app.mapBandTop; // the room it is fitted into
    app.mapBandBottom;
    if (!mapReady) return;
    app.selectionLines = untrack(() =>
      restaurant && Number.isFinite(restaurant.lat) && Number.isFinite(restaurant.lon)
        ? stationsPopup({ lng: restaurant.lon, lat: restaurant.lat, title: restaurant.nameCore || restaurant.name })
        : null
    );
  });

  // Swap basemap when connectivity or the theme changes (after initial mount).
  $effect(() => {
    const wantOnline = app.online && Boolean(ONLINE_TILE_URL);
    const wantMode = wantOnline ? 'online' : 'local';
    const dark = app.dark;
    if (!map || !styleMode || (wantMode === styleMode && dark === styleDark)) return;
    const sameMode = wantMode === styleMode;
    styleMode = wantMode;
    styleDark = dark;
    if (sameMode) {
      map.setStyle(wantOnline ? buildOnlineStyle(dark, saved) : buildLocalStyle(dark));
    } else if (wantOnline) {
      map.setMaxBounds(null);
      map.setMinZoom(MIN_ZOOM_ONLINE);
      map.setStyle(buildOnlineStyle(dark, saved));
    } else {
      map.setStyle(buildLocalStyle(dark));
      map.setMaxBounds(OFFLINE_MAX_BOUNDS);
      updateOfflineMinZoom();
    }
    renderer?.schedule();
  });

  // The view is the user's from here: a location that turns up late must not take it.
  function interacted() {
    mapWasInteractedWith = true;
    touches += 1;
  }

  // Settle the in-view list once the camera/filters stop changing. Always
  // re-arm: a pending settle queued before a draw frame would otherwise publish
  // the PRE-change marker set (rAF callbacks run in queue order).
  function settleSoon() {
    if (settleFrame) cancelAnimationFrame(settleFrame);
    settleFrame = requestAnimationFrame(() => {
      settleFrame = 0;
      if (renderer) app.inView = renderer.lastVisible;
    });
  }

  // Zoom out far enough (offline) that the whole covered area fits with padding,
  // computed for the current viewport so it works on desktop and mobile.
  function updateOfflineMinZoom() {
    if (!map) return;
    const camera = map.cameraForBounds(GB_FIT_BOUNDS, { padding: 24 });
    if (camera && Number.isFinite(camera.zoom)) {
      map.setMinZoom(Math.max(MIN_ZOOM_OFFLINE_FLOOR - 1, camera.zoom - 0.25));
    }
  }

  // Is there rail under this screen point? Only decides WHETHER a tap on the
  // bare map opens the popup — what it lists comes from the root point, not from
  // the features hit here.
  function railUnder(point) {
    if (!map) return false;
    const layers = [...LINE_QUERY_LAYERS, STATION_LAYER].filter((id) => map.getLayer(id));
    if (!layers.length) return false;
    const box = [
      [point.x - LINES_HIT_PX, point.y - LINES_HIT_PX],
      [point.x + LINES_HIT_PX, point.y + LINES_HIT_PX]
    ];
    return map.queryRenderedFeatures(box, { layers }).length > 0;
  }

  // The popup for a root place: every station within a walk of it, each with the
  // lines that serve it. Anchored to the root's lng/lat, not to the screen point,
  // so it rides the map when panned or zoomed.
  function stationsPopup(root) {
    if (!map || !Number.isFinite(root?.lng) || !Number.isFinite(root?.lat)) return null;
    const near = stationsWithin({ lat: root.lat, lon: root.lng }, stationsNow());
    if (!near.length) return null;
    return placePopup({ ...root, stations: near });
  }

  function stationsPopupAt(point) {
    const anchor = map.unproject(point);
    return stationsPopup({ lng: anchor.lng, lat: anchor.lat });
  }

  // The strip of map nothing is covering, in container px. On mobile the chrome
  // floats over the map, so the popup and the jump target have to live between
  // the search dropdown (or the top bar) and the details sheet.
  function freeBand() {
    const h = map.getContainer().clientHeight;
    const top = clamp(app.mapBandTop, 0, h);
    return { top, bottom: Math.max(top + 1, app.mapBandBottom || h) };
  }

  // Screen placement for a map-anchored popup: which side of the root it opens
  // on, flipped so it stays inside the free band near the right/bottom edges. The
  // height depends on how many stations are listed, so estimate it rather than
  // assume one size; the popup nudges itself the last few px once it knows its
  // real size. `fit` marks the generation of that decision — LinesPopup re-fits
  // when it changes and holds the fit it has when it doesn't.
  //
  // None of it applies unless the root is inside the band. Fitting a pane whose
  // root is off screen would strand it against an edge, listing the stations
  // around a dot that is nowhere to be seen — it slides under the chrome instead
  // (the pane sits below every control in the stack; see LinesPopup's z-index).
  function placePopup(entry) {
    const { x, y } = map.project([entry.lng, entry.lat]);
    const container = map.getContainer();
    const w = container.clientWidth;
    const h = container.clientHeight;
    const band = freeBand();
    const height = 16 + (entry.title ? 14 : 0) + entry.stations.length * 44;
    const inBand = x >= 0 && x <= w && y >= band.top && y <= band.bottom;
    popupFit += 1;
    // Beside the whole fan rather than beside the dot, or it covers the fan.
    const isSelection = app.selected && entry.lng === app.selected.lon && entry.lat === app.selected.lat;
    const box = isSelection ? renderer?.selectionBox() : null;
    const fan = renderer?.isFanOpen() ? box : null;
    const flipX = x > w - 272 || Boolean(fan && w - fan.right < 272 && fan.left > w - fan.right);
    const gapX = fan ? Math.max(POPUP_GAP, flipX ? x - fan.left : fan.right - x) : POPUP_GAP;
    return {
      ...entry,
      x,
      y,
      w,
      h,
      gapX,
      inBand,
      fanKey: fanKey(),
      fit: popupFit,
      flipX,
      flipY: inBand && y > band.bottom - height
    };
  }

  // Which fan a popup was placed around.
  const fanKey = () => renderer?.fan?.anchor.id ?? null;

  // Same pane, new anchor: re-project it and change nothing else, so it rides the
  // map rigidly. A viewport that changed shape is not a ride — re-decide there.
  function ridePopup(entry) {
    const container = map.getContainer();
    if (container.clientWidth !== entry.w || container.clientHeight !== entry.h) return placePopup(entry);
    const { x, y } = map.project([entry.lng, entry.lat]);
    return { ...entry, x, y };
  }

  // Re-place every open popup: the camera moved, so their anchors did too. Under
  // OUR camera (a fly to a search result) they re-fit as they go; in the user's
  // hands they only ride. Re-fitting mid-drag is what made a pane crawl away from
  // its dot and cling to the band's edge after the dot had left the screen.
  function replacePopups() {
    const place = userMove ? ridePopup : placePopup;
    if (app.selectionLines) app.selectionLines = place(app.selectionLines);
    if (app.linesPopup) app.linesPopup = place(app.linesPopup);
    if (app.hoverLines) app.hoverLines = place(app.hoverLines);
  }

  // ---- Exported camera / location API -----------------------------------------

  /** The MapLibre instance, for callers that drive the map directly (see /tune). */
  export function getMap() {
    return map;
  }

  export function applyFallbackHomeView() {
    if (!mapReady || homeViewApplied || app.userLocation) return;
    map.fitBounds(HOME_BOUNDS, { ...HOME_FIT, animate: false });
    homeViewApplied = true;
  }

  // After a tap or a zoom button, slide the map just enough that the dot and its fan are clear of
  // everything floating over it: a fan that opens under the details sheet cannot
  // be used. Never zooms, and moves nothing that was already in the clear.
  // Two frames on, because the sheet has to be laid out before it can be measured.
  function revealSelection() {
    keepClear = true;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        // Already on the move (a second press of the zoom button, a drag): sliding
        // now would cancel that. Our own slide is fine to redirect.
        if (!map || !keepClear || (map.isMoving() && !sliding)) return;
        const box = renderer?.selectionBox();
        if (!box) return;
        const container = map.getContainer();
        const band = freeBand();
        const top = Math.max(band.top, app.topbarBottom);
        const bottom = band.bottom - (app.mapBandBottom ? 0 : BOTTOM_CONTROLS);
        const slideY = slideInto(box.top, box.bottom, top, bottom);
        const besideControls = box.top + slideY < app.zoomControls.bottom;
        const right = besideControls ? Math.min(container.clientWidth, app.zoomControls.left) : container.clientWidth;
        const slideX = slideInto(box.left, box.right, 0, right);
        if (Math.abs(slideX) < 1 && Math.abs(slideY) < 1) return;
        map.panBy([-slideX, -slideY], { duration: 320 });
        sliding = true; // after panBy: it ends any slide it replaces first
      })
    );
  }

  // How far to shift [from, to] to sit within [min, max]; centred if it is too big.
  function slideInto(from, to, min, max) {
    if (to - from > max - min) return (min + max - from - to) / 2;
    return from < min ? min - from : to > max ? max - to : 0;
  }

  // Where a jumped-to restaurant should land, as an offset from the container
  // centre. Dead centre is right where the mobile sheet is, which buries both the
  // marker and the stations popup hanging off it — so on that layout the marker
  // goes just under the panel above instead, leaving the rest of the band for the
  // popup. Never past the middle of the band, however little of it there is. A
  // restaurant that will open a fan when it lands is dropped lower, by the height
  // of the fan above it.
  function jumpOffset(restaurant, zoom) {
    if (!app.mobileLayout) return [0, 0];
    const band = freeBand();
    const gap = Math.max(JUMP_MARKER_TOP_GAP, -(renderer?.extentAt(restaurant, zoom).top ?? 0));
    const target = Math.min(band.top + gap, (band.top + band.bottom) / 2);
    return [0, Math.round(target - map.getContainer().clientHeight / 2)];
  }

  export function flyToRestaurant(restaurant, { jump = false } = {}) {
    if (!map || !Number.isFinite(restaurant?.lat) || !Number.isFinite(restaurant?.lon)) return;
    interacted();
    homeViewApplied = true;
    const zoom = Math.max(map.getZoom(), SEARCH_ZOOM);
    const camera = { center: [restaurant.lon, restaurant.lat], zoom, offset: jumpOffset(restaurant, zoom) };
    glide(camera, jump);
  }

  // easeTo, not jumpTo, for the instant case: only the animated moves take an
  // `offset`, and a zero duration makes easeTo one of them. flyTo turns itself into a
  // jumpTo for anyone who asked for less motion, which left the dot under the sheet.
  // A jump asks for its tiles on the very next frame: loaded ahead, they would come twice.
  const lessMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function glide(camera, instant = false) {
    if (instant || lessMotion()) map.easeTo({ ...camera, duration: 0 });
    else {
      ahead?.expect(camera);
      map.flyTo(camera);
    }
  }

  function fit(bounds, options) {
    if (!lessMotion()) ahead?.expect(map.cameraForBounds(bounds, options));
    map.fitBounds(bounds, options);
  }

  export function flyToPlace(place) {
    if (!map) return;
    interacted();
    homeViewApplied = true;
    const bbox = place.boundingbox;
    if (Array.isArray(bbox) && bbox.length === 4) {
      const [south, north, west, east] = bbox.map(Number);
      if ([south, north, west, east].every(Number.isFinite)) {
        fit(
          [
            [west, south],
            [east, north]
          ],
          {
            maxZoom: 16,
            padding: app.mobileLayout ? { top: app.topbarBottom + 24, bottom: BOTTOM_CONTROLS + 24, left: 32, right: 32 } : 80,
            duration: 800
          }
        );
        return;
      }
    }
    const camera = { center: [Number(place.lon), Number(place.lat)], zoom: 16 };
    if (!lessMotion()) ahead?.expect(camera);
    map.flyTo(camera);
  }

  export function isOnMap(restaurant) {
    return Boolean(map?.getBounds().contains([restaurant.lon, restaurant.lat]));
  }

  /** Every one of these in view, clear of what floats over the map. */
  export function flyToAll(restaurants) {
    const points = restaurants.filter(hasCoordinates);
    if (!map || !points.length) return;
    interacted();
    homeViewApplied = true;
    const lons = points.map((r) => r.lon);
    const lats = points.map((r) => r.lat);
    fit(
      [
        [Math.min(...lons), Math.min(...lats)],
        [Math.max(...lons), Math.max(...lats)]
      ],
      {
        maxZoom: SEARCH_ZOOM,
        padding: { top: app.topbarBottom + 32, bottom: BOTTOM_CONTROLS + 24, left: 32, right: 64 },
        duration: 800
      }
    );
  }

  export function zoomBy(delta) {
    if (!map) return;
    interacted();
    // About the selected dot while it is in view, or else the middle of the map
    // you can see: the container's own centre is under the details sheet on a
    // phone, and zooming about it throws the dot you are looking at off the screen.
    const container = map.getContainer();
    const band = freeBand();
    const selected = app.selected && map.project([app.selected.lon, app.selected.lat]);
    const inView =
      selected && selected.x >= 0 && selected.x <= container.clientWidth && selected.y >= band.top && selected.y <= band.bottom;
    map.easeTo({
      zoom: clamp(map.getZoom() + delta, map.getMinZoom(), MAX_ZOOM),
      around: inView
        ? [app.selected.lon, app.selected.lat]
        : map.unproject([container.clientWidth / 2, (band.top + band.bottom) / 2]),
      duration: 250
    });
    // The new zoom may have opened a fan with less room around it than the dot had.
    if (inView) map.once('moveend', revealSelection);
  }

  // Re-fit the home view even though one was applied already. This is what the
  // locate button falls back to when there is no location to fly to, so it
  // doubles as the "get me back to the whole map" reset.
  function returnToHomeView() {
    homeViewApplied = false;
    applyFallbackHomeView();
  }

  function setLocationView(location) {
    if (!location || !mapReady) return;
    // The middle of the map you can see, which an open sheet moves up.
    const band = freeBand();
    const offset = app.mapBandBottom ? [0, Math.round((band.top + band.bottom - map.getContainer().clientHeight) / 2)] : [0, 0];
    glide({ center: [location.lon, location.lat], zoom: clamp(LOCATION_ZOOM, map.getMinZoom(), MAX_ZOOM), offset });
    homeViewApplied = true;
  }

  export function locate(options = {}) {
    // An explicit press is also the app's reset: if there is no location
    // (unsupported, denied, timed out) it falls back to the home view.
    if (!navigator.geolocation) {
      app.locationStatus = 'Location unavailable';
      if (options.restart) {
        app.notify('This browser can’t share your location');
        returnToHomeView();
      }
      return;
    }
    if (app.userLocation) setLocationView(app.userLocation);
    if (options.restart && locationWatchId !== null) stopLocationTracking();
    if (locationWatchId !== null) return;

    app.locationStatus = 'Locating';
    const pressedAt = touches;
    locationWatchId = navigator.geolocation.watchPosition(
      (position) => {
        const firstLocation = !app.userLocation;
        app.userLocation = {
          lat: position.coords.latitude,
          lon: position.coords.longitude,
          accuracy: position.coords.accuracy
        };
        app.locationStatus = 'Live location on';
        if (firstLocation && (!mapWasInteractedWith || options.restart)) setLocationView(app.userLocation);
        renderer?.schedule();
      },
      (error) => {
        app.locationStatus = error.message || 'Location unavailable';
        stopLocationTracking();
        // On the automatic first attempt this only fills an unset view; a
        // deliberate press re-fits the home view even if one is already applied.
        if (options.restart) {
          // It can take fifteen seconds to fail. Moved on by then, stay where you are.
          // Known a moment ago, the map is on it already.
          const goHome = touches === pressedAt && !app.userLocation;
          const off = androidApp ? 'this app in your phone’s settings' : 'this site in your browser’s settings';
          const why = error.code === 1 ? `Location is off for ${off}.` : 'Couldn’t find your location.';
          if (goHome || !app.userLocation || error.code === 1) app.notify(goHome ? `${why} Showing all of London.` : why);
          if (goHome) returnToHomeView();
        } else applyFallbackHomeView();
      },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 }
    );
  }

  function stopLocationTracking() {
    if (locationWatchId === null || !navigator.geolocation) return;
    navigator.geolocation.clearWatch(locationWatchId);
    locationWatchId = null;
  }
</script>

<div class="map-canvas" bind:this={mapEl} role="application" aria-label="Restaurant map"></div>

<style>
  .map-canvas {
    position: absolute;
    inset: 0;
  }
</style>
