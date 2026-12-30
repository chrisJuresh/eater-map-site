// Central app state (Svelte 5 runes class). One instance, created by the page,
// passed to components as a prop; components read/mutate it directly.

import { SEARCH_LIMIT, STATION_DOCK_GAP, STATION_DOCK_HEIGHT, STATION_DOCK_MIN_BAND, WITHIN_START } from './constants.js';
import { closedRank, filterRestaurants, rankSearchResults } from './data.js';
import { journeysTo } from './journey.js';
import { openingStatus, serviceTime } from './opening.js';
import { isDark } from './theme.js';

export class AppState {
  // Data. Raw: restaurants are never mutated, the canvas reads every one of them
  // on every frame, and it compares `selected` to them by identity.
  restaurants = $state.raw([]);
  byId = new Map();
  stats = $state(null);
  /** What journeyFinder.js last found: restaurant → { minutes, made }. */
  found = $state.raw(null);
  /** It never will: the guesses are all there is. */
  onlyGuesses = $state(false);
  /** Which rail lines are in trouble right now (service.js); null if none, or unknown. */
  service = $state.raw(null);
  loading = $state(true);
  /** The descriptions and links are in. They follow the dots, onto the same objects. */
  detailed = $state(false);
  loadError = $state('');

  // Filters / selection
  query = $state('');
  /** Which row of the results the arrow keys are on; -1 is the field itself. */
  activeResult = $state(-1);
  /** Put away once you have asked to see the matches on the map; typing or going
   *  back to the field brings the list out again. */
  resultsHidden = $state(false);
  findingPlace = $state(false);
  /** Show only the Eater 38, with bigger dots. */
  eater38 = $state(false);
  selected = $state.raw(null);
  /** Phone only: the details sheet is open to its full height. */
  sheetExpanded = $state(false);
  /** When you would be eating: 'now' (allowing for the journey), 'later' (at
   *  `plannedAt`), or 'any' to leave opening hours out of it. */
  when = $state('now');
  plannedAt = $state(0);
  /** Closed restaurants are faded, not removed, since the data can be wrong. */
  hideClosed = $state(false);
  now = $state(Date.now()); // ticks every half minute
  /** Bring out the places within this many minutes of you, and quieten the rest. */
  withinOn = $state(false);
  withinMinutes = $state(WITHIN_START);
  /** Its dial is open, over the bottom row. */
  reachOpen = $state(false);

  // Connectivity / environment
  dark = $state(isDark());
  online = $state(true);
  isAndroid = false;
  isIos = false;
  isStandalone = $state(false);

  // Geolocation
  userLocation = $state(null);
  locationStatus = $state('');

  // Offline download / install
  offlineState = $state('unknown'); // 'downloading' | 'ready' | 'idle' | 'unknown'
  downloadLoaded = $state(0);
  downloadTotal = $state(0);
  canInstall = $state(false);
  showInstallHelp = $state(false);
  offersAndroidApp = $state(false);

  /** The one short message over the map: { text, action?: { label, run } }. */
  notice = $state.raw(null);
  #noticeTimer = 0;
  /** When a press outside an open menu closed it. That press was for the menu, so the
   *  map does not also take it as a tap on whatever is beneath. */
  menuClosedAt = -Infinity;

  // Map-derived UI state
  visibleMarkerCount = $state(0);
  inView = $state.raw([]); // settled list of restaurants in the current viewport
  // Stations-within-a-walk popup, in the order they win: the last tap's, the
  // selected restaurant's, then the cursor's. Payload:
  // { lng, lat, title?, x, y, w, h, gapX, flipX, flipY, stations:[{name,minutes,lines}] }
  // Raw: each is replaced whole, on every frame of a move, and never written into.
  hoverLines = $state.raw(null);
  linesPopup = $state.raw(null);
  selectionLines = $state.raw(null);
  /** Turning the popup off is for the map you are looking at now, not a setting:
   *  it lives in memory only, so every load starts with the stations shown. */
  stationsPopupEnabled = $state(true);
  topbarHeight = $state(56);
  // Chrome that covers the map, measured by the components that draw it. Map
  // container px (the map fills the viewport's top-left corner in both layouts).
  // 0 = not on screen.
  topbarBottom = $state(0);
  searchPanelBottom = $state(0);
  detailsSheetTop = $state(0);
  /** The same edge as it is this frame: dragged up, open in full, or on its way back. */
  sheetTopNow = $state(0);
  /** Corner taken by the zoom/locate column: its left and bottom edges. */
  zoomControls = $state.raw({ left: Infinity, bottom: 0 });
  /** Below the 820px breakpoint the chrome floats OVER the map. */
  mobileLayout = $state(false);

  // Derived
  searchText = $derived(this.query.trim().toLowerCase());
  // Your position to about 100 m: a live fix wanders constantly, and nobody's
  // arrival time turns on it.
  originKey = $derived(this.userLocation ? `${this.userLocation.lat.toFixed(3)},${this.userLocation.lon.toFixed(3)}` : '');
  origin = $derived.by(() => {
    if (!this.originKey) return null;
    const [lat, lon] = this.originKey.split(',').map(Number);
    return { lat, lon };
  });
  // How often things run changes with the hour and the kind of day, so journeys are
  // worked out again each half hour, not at every tick of the clock.
  #serviceKey = $derived.by(() => {
    const { minute, dayType } = serviceTime(this.now);
    return `${Math.floor(minute / 30) * 30 + 15},${dayType}`;
  });
  /** What to ask journeyFinder.js. */
  journeyQuestion = $derived.by(() => {
    if (!this.origin || !this.restaurants.length) return null;
    const [minute, dayType] = this.#serviceKey.split(',').map(Number);
    return { from: this.origin, minute, dayType, service: this.service, restaurants: this.restaurants };
  });
  #isFound = $derived(Boolean(this.found?.has(this.restaurants[0])));
  /** Restaurant → { minutes, made }: how long it takes from where you are, setting off
   *  now, and what by (journey.js). Null when nobody knows where that is. The last ones
   *  found stand until the next are in; before the first, a guess from the distance. */
  journeys = $derived.by(() => {
    if (!this.origin) return null;
    if (this.#isFound) return this.found;
    const guesses = journeysTo(null, this.origin, this.restaurants);
    return new Map(this.restaurants.map((r, i) => [r, guesses[i]]));
  });
  /** …and fit to be read out. A guess that is about to be put right would only be seen to
   *  change its mind. */
  journeysKnown = $derived(Boolean(this.journeys) && (this.#isFound || this.onlyGuesses));
  /** The travel time in force, if you have asked for one and it can be told. */
  within = $derived(this.withinOn && this.journeysKnown ? this.withinMinutes : null);
  /** Further than that. Never true without a travel time to go by. */
  isFar(restaurant) {
    return this.within !== null && !(this.journeys.get(restaurant)?.minutes <= this.within);
  }
  /** How far off each of the places you could go to is, in minutes. */
  minutesAway = $derived(
    this.journeysKnown ? this.#found.filter((r) => !this.statuses.get(r)?.faded).map((r) => this.journeys.get(r)?.minutes ?? Infinity) : null
  );
  countWithin(minutes) {
    return this.minutesAway?.filter((away) => away <= minutes).length ?? null;
  }
  /** Restaurant → its opening status for the time and place in question. */
  statuses = $derived.by(() => {
    const at = this.when === 'later' ? this.plannedAt : null;
    const statuses = new Map(
      this.restaurants.map((r) => [r, openingStatus(r, { now: this.now, at, journey: this.journeys?.get(r)?.minutes })])
    );
    if (this.when !== 'any') return statuses;
    for (const [r, status] of statuses) if (status.faded && status.state !== 'gone' && status.state !== 'paused') statuses.set(r, { ...status, faded: false });
    return statuses;
  });
  matching = $derived.by(() => {
    this.detailed; // more to search in
    return filterRestaurants(this.restaurants, this.searchText, this.eater38);
  });
  /** …less the closed ones, when those are hidden. */
  #found = $derived(this.hideClosed ? this.matching.filter((r) => !this.statuses.get(r)?.faded) : this.matching);
  /** What the map and the lists show. The selected restaurant always stays. */
  filtered = $derived.by(() => {
    let shown = this.#found;
    if (this.selected && !shown.includes(this.selected)) {
      // Closing while you look at it, it keeps its place in the order.
      shown = this.matching.includes(this.selected)
        ? this.matching.filter((r) => r === this.selected || !this.statuses.get(r)?.faded)
        : [...shown, this.selected];
    }
    // The same restaurants as a minute ago should be the same array: a new one
    // makes the map work out an open fan again.
    const last = this.#lastFiltered;
    if (last.length !== shown.length || last.some((r, i) => r !== shown[i])) this.#lastFiltered = shown;
    return this.#lastFiltered;
  });
  #lastFiltered = [];
  searchResults = $derived(
    this.searchText
      ? rankSearchResults(this.#found, this.searchText, (r) => closedRank(this.statuses.get(r))).slice(0, SEARCH_LIMIT)
      : []
  );
  // Counts only ever count places you could go to.
  totalCount = $derived(this.restaurants.filter((r) => !['gone', 'paused'].includes(this.statuses.get(r)?.state)).length);
  matchCount = $derived(this.#found.filter((r) => !this.statuses.get(r)?.faded).length);
  downloadPercent = $derived(
    this.downloadTotal ? Math.min(100, Math.round((this.downloadLoaded / this.downloadTotal) * 100)) : 0
  );
  // Switched off, the roots stay where they are and simply stop being drawn — so
  // switching back on shows the stations for whatever is still selected.
  //
  // What was pressed beats what the cursor is passing over: while a pressed place
  // has its stations open, hovering a line leaves them where they are.
  pinnedLines = $derived(this.linesPopup || this.selectionLines);
  activeLines = $derived(this.stationsPopupEnabled ? this.pinnedLines || this.hoverLines : null);
  // The strip of map no chrome is covering — where a jumped-to restaurant and
  // its stations popup have to fit. Desktop's chrome sits beside the map (or in
  // a narrow gutter), so the whole container is free; mobile's is stacked over
  // it. A 0 bottom means nothing covers it: callers substitute the container.
  mapBandTop = $derived(this.mobileLayout ? this.searchPanelBottom || this.topbarBottom : 0);
  // On that layout the stations are a strip docked above the details sheet, not a
  // pane beside the dot: there is no room on a phone for a pane that covers nothing
  // you might want to press. Search results and a sheet open together leave too
  // little map for the strip as well, so it waits until they do.
  stationsDocked = $derived(
    this.mobileLayout &&
      Boolean(this.activeLines) &&
      (!this.detailsSheetTop ||
        this.detailsSheetTop - this.mapBandTop - STATION_DOCK_HEIGHT - STATION_DOCK_GAP >= STATION_DOCK_MIN_BAND)
  );
  /** The sheet has risen from rest far enough to reach the stations strip. */
  sheetOverStrip = $derived(this.sheetTopNow > 0 && this.sheetTopNow < this.detailsSheetTop - STATION_DOCK_GAP);
  mapBandBottom = $derived.by(() => {
    if (!this.mobileLayout || !this.detailsSheetTop) return 0;
    return this.detailsSheetTop - (this.stationsDocked ? STATION_DOCK_HEIGHT + STATION_DOCK_GAP : 0);
  });

  setRestaurants(restaurants, stats) {
    this.restaurants = restaurants;
    // Aliases first, so a restaurant's own id always wins.
    this.byId = new Map([
      ...restaurants.flatMap((r) => (r.aliases || []).map((id) => [id, r])),
      ...restaurants.map((r) => [r.id, r])
    ]);
    this.stats = stats;
  }

  select(restaurant) {
    this.selected = restaurant;
  }

  closeDetails() {
    this.selected = null;
  }

  /** Say something in passing. A new message replaces the last; one that offers a
   *  way out stays long enough to be read and pressed. */
  notify(text, action = null) {
    clearTimeout(this.#noticeTimer);
    this.notice = { text, action };
    this.#noticeTimer = setTimeout(() => (this.notice = null), action ? 7000 : 4000);
  }
}
