# Architecture

SvelteKit (Svelte 5 runes) single-page app, built statically (`adapter-static`,
`ssr=false`) and shipped as an offline-first PWA. One `AppState` instance is
created by the page and passed to components as a prop; components read and
mutate it directly.

```
src/
  app.css                 Design tokens (iOS system palette + glass materials)
                          and global base
  app.html                PWA meta / manifest / icons; picks light or dark before
                          the first paint
  hooks.client.js         Asks for the first map tiles while the map's code is on its way
  service-worker.js       Offline lifecycle: verified shell install, background
                          map pack (streaming progress messages), HTTP-Range
                          slicing so .pmtiles reads work from cache. A build runs it to
                          list what it saves, for the Android app: see android/README.md
  routes/
    +layout.svelte        css import, Vercel analytics, SW lifecycle owner
    +layout.js            prerender = true, ssr = false
    +page.svelte          Thin composition root: AppState, URL deep links,
                          connectivity/install listeners, action handlers
    tune/+page.svelte     Dev-only harness: the real map with a slider over the
                          opacity of every rail line (see below)
    export/+page.svelte   Dev-only harness: the top bar, the lines popup and the
                          details panel mounted standalone with no map, and
                          emitted as markup plus the styles they actually use.
                          Asked for by the portfolio, which vendors the output
    export/collect.js     …and this is where that collection happens
  lib/
    generated/            What the site loads, written by scripts/site-data.mjs (git-ignored)
    assets.js             Where those files are once built, hash and all
    settled.js            "The map has finished drawing": background work waits for it
    constants.js          EVERY tuned constant (zooms, bounds, opacities, keys)
    state.svelte.js       AppState (runes class): data, filters, selection,
                          offline/install state, popups, in-view list
    data.js               load/annotate/filter restaurants (pure, tested)
    opening.js            Will it be open when you get there? Hours, closures and
                          the words for them (pure, tested)
    reachCurve.js         The line on the travel time dial
    journey.js            How long it takes to get there: a search of London's rail
                          and buses, on the device, for every restaurant at once (tested)
    inViewOrder.js        The order of the list beside the map (tested)
    service.js            TfL's line status: which lines are shut or delayed now (tested)
    river.js              Which bank of the Thames, and how far round by a bridge (tested)
    theme.js              Reads that choice for the canvas and the map; lightens
                          rail colours for a dark ground
    links.js              Google Maps / Citymapper (Android intent) / share URLs
    geocode.js            Nominatim URL builder + fetch (GB, London-biased)
    urlState.js           ?r=<id> + #zoom/lat/lon parse/serialize
    stations.js           stations.json (lazy, once) + the pure walk maths:
                          which stations are within N minutes of a point
    map/
      style.js            Basemap styles: offline pmtiles (gb + detail) and
                          online Protomaps API; a calm light flavour (soft land,
                          white roads, no POI icons or shields); rail + station
                          layers; layer ordering
      markers.js          MarkerRenderer: a layer of the map — white-ringed dots
                          drawn north to south at a flat 0.8, the Eater 38
                          solid on top, selected above all; sprite cache; the motion of every
                          dot that is not at rest; activate() = tap → select /
                          lines
      railPacks.js        The rail network's tiles: how they are packed, and served
      firstTiles.js       Which tiles the map will open on, before there is a map
      ahead.js            Tiles before they are needed, and something to show until they come
      savedTiles.js       Street tiles from the downloaded map, with a connection or not
      glPainter.js        Puts 2D canvas images into the map's WebGL canvas for
                          markers.js: sprites, flat-opacity groups, patches
      fan.js              Pure geometry: which overlapping dots open into a fan
                          at a zoom, and where each one goes
      names.js            Pure geometry: which of the Eater 38 have room for their
                          name, and on which side
      hoverIntent.js      When the cursor gets to open the stations pane: at rest on
                          rail, not in passing (no map in it, tested)
      MapView.svelte      Map lifecycle, events, geolocation, camera API
    ui/
      TopBar.svelte       Search + offline/install chip
      SearchResults.svelte  Dropdown, with "Show all on map" and "Go to place" pinned
                            under it
      Notice.svelte         One short message over the map (`app.notify`), sometimes
                            with a button; the only place a failure is reported
      ZoomControls.svelte   +/− capsule, locate (arrow, blue while tracking), the
                            stations switch and the light/dark switch
      ListToggle.svelte     Star button: everything, or only the Eater 38; its name
                            slides out while it is on
      TravelFilter.svelte   Places within a travel time of you: a round button with the
                            time in it, and the dial it opens over the bottom row
      JourneyTime.svelte    "🚆 34 min" on a restaurant, opposite its opening hours
      OpenFilter.svelte     "Open now" pill and menu: now / later / any time, and
                            whether closed places are faded or hidden
      StatusIcon.svelte     The icon in lists: clock (closes too soon), moon (closed at
                            this hour), amber ! (for now), cross (for good)
      LinesPopup.svelte     Stations within a walk of the popup's root, each
                            with the lines that serve it
      MapCredit.svelte      Protomaps / OpenStreetMap credit: opens for 5s, then folds to an info button
      Sidebar.svelte        Desktop: details OR in-view list; mobile: details
                            bottom sheet
      InstallHelp.svelte    Install instructions modal, with the Android app where it runs
```

## Invariants (hand-tuned with the user — do not change casually)

- **Markers**: every marker has a white ring, drawn north to south so each ring
  cuts the dot behind it and a pile reads as scales rather than a darker blot.
  They are drawn onto one offscreen layer composited at a flat
  `MARKER_LAYER_OPACITY` (0.8), so the map shows through and overlaps never
  darken; the selected marker is outside that layer and stays opaque. Priced markers (the "38 Best London" set) are always above
  regular ones; a selected restaurant renders above everything, larger and in a dark
  ring (white in dark mode) that nothing else on the map has.
  A dot's radius follows the zoom continuously (`MARKER_RADIUS_STOPS`), and its
  ring, shadow and price label follow its radius: there are no detail tiers, since
  a tier is a step every dot on the map takes at once, mid-pinch. Restaurants at
  one address are drawn slightly apart, by an offset that scales with the dot.
- **The Eater 38 on their own** (`app.eater38`): the only list that can be picked out,
  so its button is only a star until it is on. It is
  told apart by having a price, which no other guide gives. While it is on the dots
  follow `LIST_RADIUS_STOPS`, big enough to find from across the city. Only the 38 change size
  (`radiusOf`), or switching back would flash thousands of big dots. With it off they
  are the same size as every other dot, and over all of them even when closed (`layerOf`),
  except in an open fan. Either way they are ink with a gold edge
  (`LIST_COLORS`), with only their dollar signs to tell the prices apart. While it is on
  the rest of the map fades back under a veil drawn in the dots' own layer, so the
  map's style is not touched; and each is named where its name covers no dot and no other name (`names.js`). A name is pressed like its
  dot. All of it eases in and out with `grown`.
- **Nothing snaps**: anything about a dot that differs from rest (pushed aside by a
  fan, grown by selection) lives in `MarkerRenderer.motion` and
  springs to its target. Change the target and let it travel; do not write a
  position straight to the screen. The first dots fade in (`arrived`), once.
- **A pan only shifts the dots.** They are sent to the graphics card a little beyond the
  screen (`LOAD_MARGIN`), and drawn again somewhere else until the map has gone that far
  (`arrange`). A pinch sends them again on every frame, from pictures drawn beforehand
  while nothing moved (`warm`). So anything new about a dot at rest has to be in what
  `load` reads and in the inputs `arrange` compares, or a pan will show the old one.
- **The dots are in the map's own canvas**, as a MapLibre custom layer on top of the
  style. They were on a second canvas above it, drawn in the same frame, but a phone
  may show two canvases' frames at different moments, so the dots swam against the
  streets. Anything that has to stay put on the map while it moves belongs in this
  layer. A new style arrives without it, hence `attach()` on every `style.load`.
- **Closed restaurants**: the question is "will it be open when I get there, with
  time to eat?", answered by `openingStatus` for the arrival time (now plus the
  journey, below).
  A dot is louder the surer you are to eat there (`lookOf` and `LOOKS` in
  `markers.js`): open is solid; hours unknown, or `mayHaveClosed`, is fainter with a
  grey `?`; closing before you could eat is as faint, with a grey clock (it may be open
  as you look, so it is not greyed like a closed one); closed is smaller, fainter and half as saturated, with an amber `!` if it
  is closed for now; shut for good is a small grey cross at every zoom. An outlined or
  hollow dot was tried for "unknown" and drew the eye more than a solid one. The `?`
  and clock are left off where they are too small to read. Each is on a layer UNDER the one before,
  and cut out beneath it (`prepareGroup`'s `above`), or a cross would show through a
  see-through open dot and seem to be about it. All stay tappable (an open dot wins a
  tie) because the data can be wrong. Counts leave out the closed ones, not the unknown.
- **Within a travel time**: the places further off keep their colour but shrink to specks
  on the lowest layer, so what you can reach stands out as an island around you without
  anything being recoloured or added. Smaller than a closed dot, which is grey: the two
  must not be taken for each other. `MarkerRenderer.edge` is the travel time in force,
  one number easing to the one chosen (or past the furthest dot in sight for off), and
  each dot's size follows from how far it is from that edge, so pulling the dial
  sweeps the edge across the map. Search and the in-view list put the reachable first.
- **The line on the travel time dial** (`reachCurve.js`) is the running total of places in
  reach, so it never falls. It is scaled to the longest time that can be chosen, by square
  root: from Grays there is one place within half an hour and fifteen hundred within an
  hour and a half, and to plain scale the first hour would lie flat. With nothing in reach there is no line and the dot is grey, so none and one look
  different without a false step at the first. The counts written on it are exact. The
  last mark, "Any", is the filter off. Judge changes to it from the edge of London too.
- **Journey times** (`journey.js`): the quickest of walking, any bus, and any train, with
  changes between them. Never driving. One search of `static/journeys.json` from where
  you are gives every station and bus stop, then every restaurant is the best of those
  near it. It runs on the device, so it works offline, covers all the restaurants at
  once, and sends your position to nobody; in a worker, so the map does not stop for
  it. It is worked out again when you move 100 m, on the half hour, and when TfL's line
  status changes, and the last answer stands until the next is in. Before the first,
  and outside London, it is a guess from the distance: a straight line at first, then a
  square root, because fast trains do most of a long trip. From seven towns 30 to 90 km out
  that is usually within 15 minutes of TfL's planner, which goes no further; past there it
  is unchecked. The time is shown however long it is, but over `TRAVEL_IGNORE_MINUTES`
  open or closed goes by the clock now, not by when you would arrive.
  `data-pipeline/scripts/build-journeys.mjs` makes the file from TfL's open data: every
  bus route and rail line, the minutes between stops, and how many run in each hour of
  a weekday, Saturday and Sunday. It holds no timetable, so a wait is half the gap
  between trains or buses, and several bus routes over the same road count as one that
  comes more often. The only thing asked for live is TfL's line status (`service.js`),
  for lines that are shut or delayed; bus diversions are not known about.
  Buses stop at the edge of London (`BOX` in `tfl.mjs`), but in Essex trains are followed on
  to Southend and Chelmsford (`hasTrains`). A graph cut off short of a town is worse than none:
  from the north of Grays, one stop within a walk was enough to be trusted over the guess,
  and Canary Wharf came out at 124 minutes when it is 76.
- **Walking distance** is the straight line times 1.3, but by way of the nearest
  bridge or foot tunnel when the Thames is between (`river.js`): Wapping to
  Rotherhithe is 400 m of water and two miles on foot.
- **How close journey times come** to TfL's own planner, on 204 trips across London at six
  times of the week which took no part in fitting the constants: typically 3.5 minutes
  out, 93% within 10, and no lean either way. Rail alone with buses guessed from the
  distance was 4.4 and 89%; the distance alone, before that, about 10 and 54%. Walking
  keeps the pace and factor of the stations list, which are within half a minute of
  TfL's on average over 87 walks: left free, the fit slows walking down to make up for
  something else, and a stroll round the corner then comes out a quarter too long.
- **Status data**: `data/place-status.json`, from the private data repo, holds
  closures, renames and hours by Eater entry id; `scripts/dedupe.mjs` joins it on
  through `scripts/place-status.mjs`. Listed under every id of a merged restaurant, it survives a
  change in the dedupe. A record marked `"by": "hand"` is never overwritten by
  `data-pipeline/scripts/refresh-status.mjs`, which re-checks a few places a day
  against Google. That script must never cost money: read its header before
  touching its caps or its field mask.
- **What Google Maps says** (rating, kind of food, price, one line of description)
  comes back with the same calls and sits under `google` in the same record, so it
  fills in as places are checked. The description is credited to Google Maps. `priceTier` in
  `data.js` is Eater's price or else Google's, and is what the list, the panel
  and search use; the dots, the Eater 38 switch and the list's order use `priceRange`,
  which must stay Eater's own, because having one is what marks the 38.
- **Website, phone, Google Maps link**: the guides' own, unless Google has none that
  agrees, when Google's replaces them (`scripts/contacts.mjs`, at the dedupe). The Maps
  link is to the exact place once Google has been asked, not a search for its name.
- **Rail overlay**: every line that serves London, in its own colour, followed to where
  it ends (Penzance, Edinburgh). National Rail is by brand, not company: Thameslink,
  Southern, Great Northern and the Gatwick Express are four lines, one operator. TfL's
  lines are drawn above them, but **both are the same width**, in full colour: the user relies on National Rail. Tracks no
  coloured line uses come from the basemap, in faint grey from z11, tunnels left out. Stations
  fade in from z10, as white squares because a circle here is somewhere to eat; basemap
  place labels render ABOVE the lines. Lines are nearly solid zoomed out, where one is a
  pixel or two and needs all its colour, and let the map show through close up, down to
  `RAIL_OPACITY` (0.7) from z15 (`RAIL_OPACITY_STOPS`).
  **A line is drawn once, however many tracks it has**, and lines that run together lie
  side by side as bands of one stroke, over one casing, so none hides another.
  `data-pipeline/scripts/rail-corridors.mjs` does it: tracks are merged into a graph
  of corridors, each knowing its lines; which side a line keeps to is settled for the
  whole stretch it shares, by where it leaves; and a corridor shifts sideways by half-bands so that a line
  carries on straight when another joins. Where a line's band still
  moves over between two corridors, its path is eased across like a lane change (`band` in
  `LEVELS`), and ends of one line that were snapped apart are made one node again. Lines that only cross are not merged (`least`).
  What counts as together depends on how many metres a pixel is, so the network is baked at
  four levels of detail (`LEVELS` in `rail-network.mjs`), and each map tile is cut from the one for
  its zoom (`levelAt` in `scripts/site-data.mjs`). Each feature carries `n`, the lines in its
  corridor, and `oi`, how many bands right of the centre it sits. Bands share the
  stroke one line alone would have, down to `MIN_BAND`, under which no colour can be
  read, so there the stroke widens instead.
  To rebuild: `build-tube.mjs`, then `build-stations.mjs`. Beyond London the lists of lines at
  a station have only the ones that run to London.
  `/tune` still
  puts a slider over rail opacity for eyeballing (`pnpm dev`, open `/tune`); at
  100% it shows what ships, and it can go up to fully opaque. It is DEV ONLY — `prerender =
  false` keeps it out of the built site and the page is behind
  `import.meta.env.DEV`, so the deployment has no /tune to serve; nothing found
  there is live until the number is written into `style.js`.
- **Land and water** (`withNature` in `style.js`): what you find your bearings by, so it
  has to hold at every zoom and in both themes. These layers replace Protomaps' own greens,
  rivers and railway, which were faint, faded out between z7 and z11, and left out
  gardens (Kew), recreation grounds, canals and shorelines. Greens come in three strengths:
  parks and woods, then grass, then whole national parks, palest so they do not swallow the
  towns inside them. Parks are deeper from far off. Water has a darker shoreline, which keeps the Thames in one
  piece when it is a pixel wide. Built-up land has a tint until z12.5, when streets take
  over. Parks and rivers are named in words only, since an icon would read as one more place
  to eat; `PARK_NAME_ZOOM` decides which names win the room. London's buried rivers (the
  Fleet, the Tyburn) are left out by name, as the tiles do not mark them. A test holds
  water, shoreline and parks a set distance apart in colour.
- **Basemaps**: offline = bundled pmtiles (GB coarse ≤z9 + detail ≥z9 for Greater London, Grays and wherever there are restaurants, background
  layer removed so undownloaded voids show the CSS "offline" watermark),
  bounded to GB with a viewport-fit min zoom; online = Protomaps API (key is
  domain-restricted, safe in the bundle), unbounded, minZoom 2. Swap follows
  the browser's online/offline events. Online with the map downloaded, which is nearly
  everyone, its tiles still come from the phone down to z14 (`map/savedTiles.js`): they are
  the same tiles, and only closer in, and where none are saved, is the connection used.
  Whether it is downloaded is asked before the map is made (`offline/savedMap.js`).
- **Stations, docked on a phone**: below the 820px breakpoint the stations are one
  sideways-scrolling strip (`LinesPopup`'s `docked`, `app.stationsDocked`) on top of
  the details sheet, or above the bottom controls when nothing is selected. A pane
  beside the dot covered dots and fan legs you were reaching for, and on a phone
  there is no side of the dot where it would not. The strip counts as chrome: it
  shrinks the free band, and it is left out when search results and the sheet
  together leave under `STATION_DOCK_MIN_BAND` of map. A tapped point on the rail
  network gets a mark on the map, since the strip no longer points at it. The pane
  described next is the desktop layout; there it opens beside the whole fan
  (`gapX`), not beside the dot. What is listed is the same in both. That the strip
  scrolls is shown three ways: the row fades out at an edge with more beyond it, an
  arrow on the right moves along it, and there is a dot to each station (`strip.js`
  says which is lit and how far a tap goes). All three go when everything fits.
- **Stations popup**: the popup answers "what can I get from here?" — every
  station within `WALK_MINUTES_MAX` on foot of a ROOT place, nearest first, each
  with its walk time and the lines that serve it. The root is the selected
  restaurant when there is one (`selectionLines`), and otherwise the point
  tapped/hovered on the rail network (`linesPopup` / `hoverLines`); they take
  precedence tap → selection → hover, and selecting clears the tap-rooted one so
  the new selection owns the root. **What was pressed holds the pane** (`pinnedLines`):
  passing the cursor over a line while a dot is selected leaves the dot's stations
  alone, and pressing the line is what moves them there. When hover ranked first,
  the pane left the dot for every line the cursor crossed and snapped back after.
  With nothing pinned the pane opens where the cursor comes to rest on rail, holds
  while the cursor stays near, and goes shortly after it leaves (`hoverIntent.js`,
  `HOVER_*`). Changing root is a cross-fade between two panes, never a move. Walk time is crow-flies × `WALK_ROUTE_FACTOR`
  at `WALK_METRES_PER_MINUTE`; the list is capped at `STATION_LIST_MAX` because
  central London has ~14 inside the radius. Three cuts make the list say
  something new on every row: a line already reachable from a CLOSER station is
  dropped from the further one's row; a station left with nothing new is dropped
  entirely (walking past Leicester Square to Covent Garden for the same
  Piccadilly line buys nothing, and the freed slot goes to a station that does
  add something); and nothing past `reachMinutes()` is shown at all. That reach
  is measured from the NEAREST station, not the root, and tightens as that
  station gets closer — one on the doorstep makes a long walk pointless.
  `STATION_REACH_BANDS` states each band the way it was specified, as an
  absolute `ceiling` or a `delta` past the nearest: +5 under 5 minutes (nearest
  4 → 9), a flat 15 under 10 (nearest 6 → 15), +6 from there (nearest 12 → 18),
  with the 20-minute radius as the outer bound. `STATION_MINUTES_FLOOR` then
  holds the reach at 9 minutes minimum, so a station underfoot never hides one
  a few minutes on. The suburbs still get a list rather than a single row. What is UNDER the tap only decides
  whether the popup opens, never what it lists — a 20-minute walk reaches past
  the viewport, so the stations come from `static/stations.json` (all of them, off
  screen included), not from `queryRenderedFeatures`. A restaurant and a line can
  share a point, and selecting one must not hide the other. The popup is anchored
  to the root's lng/lat (re-projected on every `move`) so it travels with the map
  rather than the viewport. It is laid out inside the **free band** (see below),
  and after the estimate in `placePopup` picks a side it measures itself and
  nudges back inside that band — a 260px pane needs 260px of room on the side it
  flips to, which a 375px screen does not have, and the mobile sheet covers the
  bottom two fifths. It is sized `width: max-content` for that measurement to
  mean anything: anchored by `left`/`right`, shrink-to-fit would let the room
  left on that side change the wrapping, so the same list stood taller at one
  anchor than at another. When the band is shorter than the pane (a phone with
  four search rows above and the sheet below) the pane starts at the top of the
  band and overflows behind the sheet — the list is nearest-first, so the rows
  that survive are the ones that matter. Fitting is a decision taken when the
  camera is under OUR control (a fly to a search result) or the root changes, and
  the pane then HOLDS it: `replacePopups` only re-projects while the move has an
  `originalEvent`, so under the user's hands the pane rides the map rigidly and a
  dot dragged off the screen takes its stations with it. Re-fitting every frame
  instead made the pane crawl away from its dot, cling to the band's edge, and
  then snap once the dot was gone. Nothing is fitted at all unless the root is
  inside the band, or a pane whose root is off screen would be stranded against
  an edge (`placePopup`'s `inBand`, `fit`; `LinesPopup`'s `fitKey`). The root's
  name is a CAPTION, not a heading — the details sheet already names the place, so
  it is 11px in the same grey as the walk times, with no rule under it. Hover is
  gated on `(hover: hover)` and swallows the one synthetic mousemove a tap emits
  — otherwise touch leaves a hover popup stuck to the screen that `activeLines`
  prefers over the tapped one, with no `mouseout` to clear it.
- **Free band / jump target**: below the 820px breakpoint (`app.mobileLayout`)
  the chrome floats OVER the map, so the strip left free runs from the search
  dropdown's bottom edge — the top bar's, with no dropdown open — down to the top
  of the details sheet. Each of those components measures itself into `AppState`
  (`searchPanelBottom`, `topbarBottom`, `detailsSheetTop`) and `mapBandTop` /
  `mapBandBottom` state the band; desktop's chrome sits beside the map, so there
  the band is the whole container. Flying to a restaurant therefore does NOT
  centre it on mobile: dead centre is exactly where the sheet is, which buried
  both the marker and the stations popup hanging off it. It lands
  `JUMP_MARKER_TOP_GAP` below the band's top instead (never past the band's
  middle), reading top to bottom as search results → restaurant → stations popup
  → details sheet. Horizontally it stays centred. The offset goes through
  `easeTo`/`flyTo`, not `jumpTo` — only the animated moves take an `offset`, and
  a zero duration makes `easeTo` the instant one. A restaurant whose stack will fan
  out on landing is dropped lower, by the height of the fan above it (`extentAt`).
  Tapping a dot, or zooming with the buttons, slides the map just far enough that
  the dot and its fan are clear of the chrome (`revealSelection`); it never zooms,
  and moves nothing already in the clear. The zoom buttons zoom about the selected
  dot, or else the middle of the free band.
- **Interaction**: clicking selects the nearest marker (never zooms). There is no Reset button: the locate control is the
  only camera reset, flying to the live location when there is one and re-fitting
  the London home view when location is unavailable or denied. The fan is **selection-driven**:
  selecting a dot that overlaps others opens the stack, if there is room to. The
  selected dot stays exactly where it was tapped and its neighbours are pushed off it
  and each other until every pair is `FAN_GAP` apart, no further. Five rules make it behave:
  1. *It follows the zoom*, worked out on every frame of a pinch, not when the pinch
     ends, and always carrying on from the frame before so that dots glide. As real
     positions spread, each dot needs less pushing, so dots slide home by themselves
     and the fan is gone when nothing overlaps.
  2. *Crowding decides, not the zoom.* A dot that a pushed one would land on joins the
     fan, so nothing shows underneath it and nobody is left out. If that takes more
     than `FAN_MAX` seats the pile is too crowded and the fan stays shut until you
     zoom in. So four places in a village open from any distance, Soho from about
     zoom 15 or 16, and everything by 17. (Earlier versions opened Soho regardless, and
     first hid the dots that did not fit, then packed them round the edge.)
  3. *Choosing another dot in it changes nothing but the highlight.* Only once the
     zoom changes can the chosen dot, if it has parted from the first, take over as
     the one that stays put.
  4. *What you press is what you see*: hit testing uses the positions being drawn.
  5. *It says where the one you picked really is.* Every displaced dot has a thin line
     to its real spot, under the dots, so many of those spots are covered. Only the
     selected dot's line and spot are drawn over every other dot. Drawing them all on
     top would bury the tapped dot in specks, and wide tapered tails were tried and
     were too cluttered.

  Restaurants are smaller in a fan by how little use they are (`LOOKS`): hours unknown,
  shut at the moment, for some weeks, for good.
  Escape closes one layer at a time: help → menus and pickers → popups → details
  (which collapses the fan). A press outside an open menu only closes the menu: the map
  ignores that same tap (`menuClosedAt`), so it never also selects a dot.
- **Search**: Enter does what the words ask for. An exact name opens that restaurant,
  otherwise the words are looked up as a place, and if no area is called that the top
  match opens. A lookup is dropped if you type, choose a restaurant or move the map
  while it runs, so a late answer never takes the map from under you.
  `filtered` always keeps the selected restaurant, whatever is typed or filtered, but
  the results and their count leave it out unless it matches.
- **The phone sheet**: dragging the head down dismisses it, up opens it in full, and
  tapping the grabber opens or folds it for those who cannot drag. In full it has one scroll, the
  sheet's own, and at the top of it a pull down from anywhere folds the sheet as the head
  does. The browser decides with a gesture's first `touchmove` whether it is a scroll, so a
  scroll that arrives at the top stays one, and it takes another pull to fold. It keeps showing the last restaurant while it slides out (`leaving`).
  Its height at rest is the one the free band is measured from, never the height
  mid-drag or in full, so the map does not move under it. Map buttons the sheet or the
  stations strip would half cover are put away until there is room.
- **Deduped details**: each record is one restaurant merged from many Eater
  guides (`dedupe.mjs`). The title splits into `namePre`/`nameCore`/`namePost`:
  the SIMPLEST base name is bold ("**Ombra**"), the dish prefix and extra suffix
  words ("Bar & Restaurant") are smaller/lighter — inline on desktop, stacked
  above/below on mobile. Descriptions are shown 38-best-first then longest-first, in one
  bounded scroll (custom mobile scrollbar). Differing website/Eater links become
  a picker; differing phones a list; the fullest address wins. Header shows the
  deduped restaurant count (`stats.restaurantCount`), not raw appearances.
- **Booking links** (`scripts/booking.mjs`): Eater matches these loosely, so only
  links whose venue name fits the restaurant are kept, and known dead or
  wrong-branch ones are listed there. `bookings` holds one `{name, url}` per
  distinct venue; the sheet shows a picker when a dot has more than one.
- **Map chrome scale**: every floating control uses the `--control-*` tokens in
  `app.css` — `--control-h` (48px: search field, offline chip),
  `--control-h-sm` (44px, the iOS minimum target: zoom, opening filter)
  and one label style (`--control-font` 15px / `--control-weight` 590). Heights
  are set on the element (never derived from padding) so a row stays flush
  whatever it holds, and neighbours (zoom top, results dropdown, attribution)
  offset from the tokens rather than hardcoded pixels.
- **Visual language (iOS 26 / Apple Maps)**: chrome is "liquid glass" — a
  translucent fill (`--glass`, `--glass-thick`, `--glass-sheet`,
  `--glass-sheet-float`) over `--glass-filter` (blur + saturation), a specular
  rim (`--glass-rim`: bright inner top edge plus a 0.5px outer hairline) and a
  soft ambient shadow (`--elev-1..3`). **Blur radius must stay narrower than the
  pane**: a wide blur under a small pane averages the whole backdrop into one
  flat tint, so the glass reads as a single colour instead of picking up what is
  behind each part of it — small floating panes (the lines popup) use
  `--glass-filter-fine`, big ones the heavy filter. Controls are capsules (`--r-full`), menus
  14px, popovers 20px, the mobile sheet 28px with a grabber. The mobile sheet
  floats over the live map, so it is a true glass material — `--glass-sheet-float`
  (0.6) over the heavier `--glass-filter-heavy` blur (which carries a brightness
  lift, so a thin fill does not read grey), plus `--glass-rim-strong` — where the
  desktop panel sits over the page background and stays near-opaque
  (`--glass-sheet`, 0.93). The docked stations strip is the exception to the blur
  rule: it stands 8px above that sheet and has to read as the same piece of glass, so
  it takes the sheet's fill, filter and rim (its corner stays 14px). It also lies over the sheet
  while that is at rest, because the sheet's upward shadow greyed it, and drops
  beneath when the sheet rises past it (`app.sheetOverStrip`). **Nothing inside the floating sheet may paint an
  opaque fill**: a fill composites on top of the already-composited glass and
  goes white wherever the map is coloured (a scrim over the sea stayed white
  while the sheet went blue). The descriptions fade is therefore a
  `mask-image` on the scrolling text, not a gradient over it, and the mobile
  action bar drops the desktop scrim for `background: transparent`. Colour is the iOS light-appearance
  system palette (`--label*`, `--separator*`, `--fill-*`, `--blue` #007AFF);
  actions are blue, never filled ink. `--blue` is for fills and icons: words use
  `--blue-text`, `--green-text` and `--orange-text`, and `--label-secondary` is darker
  than Apple's, so small text can be read on glass over a bright map (4.5:1). Type is SF Pro via `-apple-system` at iOS
  sizes (17 body / 15 subhead / 13 footnote) with negative tracking.
- **Light and dark**: the theme follows the device until the switch under the map
  controls is used. That choice is kept in `localStorage` (`theme`), and switching back
  to the device's own theme clears it, so the app follows the device again. The inline
  script in `app.html` decides, before the first paint, and writes `data-theme` on
  `<html>`; the switch goes through the same script (`toggleTheme`).
  CSS tokens, the map style (`darkFlavor`) and the marker
  inks all follow that attribute, so chrome and map can never disagree. Layers whose
  colour is read from the feature (parks, land cover, rail lines) are in the style twice,
  once per theme, and switching only swaps their opacity (`themed` in `style.js`):
  changing such a colour makes MapLibre rebuild every tile, which lagged on phones. A component
  never states a colour of its own: add a token with a value in both blocks of
  `app.css`. The page used to be light-only, and Android browsers with a dark mode
  for web pages then recoloured the panels and left the map (a canvas) bright. So the
  page declares `color-scheme`, which stops them, and the script also probes for a
  browser that darkens without setting `prefers-color-scheme`. Dark panes are
  thicker than light ones, because white text has to hold over whatever is behind.
  Rail colours keep their hue and are lightened only as far as they need
  (`lineColorOnDark`); black lines turn white. Any new TfL line colour must be added
  to `TFL_COLORS` in `style.js` (a test fails if one is missing).
- **Entries list** (desktop idle panel): ordered `$$`, `$`, `$$$`, `$$$$`, then
  the unpriced rest — each group by distance from central London.
- **Offline**: two versioned cache generations, two tiers.
  `eater-shell-<version>` (HTML, `_app`, icons, manifest) installs synchronously
  and is verified — install fails rather than let a half-built shell take over.
  `eater-pack-<version>` (data, rail, basemap ≈ 108 MB) downloads in the
  background with byte progress (`precache-progress/done/error/idle` messages),
  copying any file whose ETag has not changed from the previous generation, and
  only "promotes" — dropping the previous generation — once every entry
  verifies, so an interrupted upgrade keeps the last known-good map.
  Navigations are **network-first** with a bounded wait (instant from cache when
  the device reports offline); hashed assets are cache-first. pmtiles Range
  requests are sliced from the cached copy, or passed to the server until there is one.
- **The Android app to download** (`/eater-map-android.apk`): built and signed on the owner's
  computer, kept in the private data repo, and added to the site after the build
  (`scripts/android-app.mjs`), so it is in nobody's offline copy. `offersAndroidApp`
  decides who sees it in `InstallHelp`. It is updated from there when somebody presses "Update", and never by itself. Whatever changes the app needs a new
  version sent before a release, or the build fails: `android/README.md`.
- **Updates**: `src/lib/offline/client.js` is the single registration owner
  (SvelteKit's automatic registration is off — see `svelte.config.js`). It
  registers with `updateViaCache: 'none'`, promotes any waiting worker, and
  reloads the tab once when control passes to a different build from the tab's own (the
  new worker is asked which it is: after a deploy the page is usually new already). Keeping HTML
  network-first is what stops a stale build pinning a browser: a cache-first
  shell serves old HTML that re-arms the worker, and reloading never escapes it.
  Policy lives in `src/lib/offline/cache-policy.js` and is unit tested.
- `.pmtiles` are committed as plain Git binaries (NOT LFS — Vercel serves LFS
  pointer stubs). Detail tiles stay ≤ z14 to fit GitHub's 100 MB file limit.

## Loading

What a phone waits for is as much its own processor as the connection, so work goes to
the build where it can. Measure on a slowed-down processor before changing any of this.

- **Rail is cut into tiles at build time** (`scripts/site-data.mjs` → `railPacks.js`), with
  the library and settings MapLibre uses on GeoJSON, so it draws the same. As a GeoJSON
  source every visit parsed the whole file, cut it up, and copied all of it back to the page. Edit
  `static/tube-lines.geojson` as before; `pnpm build` and `pnpm dev` cut it again.
- **Restaurants come in two halves**: `places.json` (the dots, filters and lists) and then
  `details.json` (descriptions, guides, links; seven times the size), merged onto the same
  objects. `app.detailed` says it is in. A new field goes in `places.json` unless
  `DETAIL_FIELDS` names it. A `?r=` link waits for both, so its sheet opens complete.
- **Everything the first view needs is asked for at once**: `scripts/preload.mjs` names the
  page's code and data in the built HTML, and `hooks.client.js` fetches the opening tiles.
  `details.json` is deliberately not preloaded: it held up the code.
- **The map's code is loaded on its own** (`loadMap` in `+page.svelte`), after the first
  frame: MapLibre is most of the app, and the search bar waited for it. Nothing the page
  imports directly may import `maplibre-gl`, or it all comes back into one file.
- **The map opens on the home view** (`bounds`), not on another view first, whose tiles
  would be wasted.
- **Background work waits for the map** (`whenMapSettled`): registering the worker, and the
  offline pack (`requestOfflinePack`), which one visit is enough to download.
- **Hashed files are kept for good** (`vercel.json`), the generated data included. Street
  tiles are kept in `eater-tiles`: drawn at once, and refreshed behind if over a day old.
- **No bare ground while the map moves** (`map/ahead.js`). Whenever the map comes to rest,
  the tiles round the view, those of the zooms out from it and the middle of the next two in
  are parsed into MapLibre's own cache; a tile that is still on its way is stood in for by a
  larger one from there, soft for a moment and never blank. A flight loads where it is going
  as it sets off. It uses MapLibre's insides, as there is no public way: after updating
  MapLibre, run `ahead.test.js` and try a long pan and a pinch out on a slow connection. On a
  slow line it gives way to what is on the screen, after one coarse tile to put under it. It
  asks Protomaps for more tiles than are looked at; `eater-tiles` keeps them, and a phone
  set to save data loads none ahead.
- **A move of the map does as little as it can.** Nothing may read the layout or build an
  object per restaurant on every frame, and what the phone does not show (the list) is not
  worked out there. The list beside the map catches up just after the map settles.
- MapLibre does not check our style in production (`validateStyle`); `style.test.js` does.

## URL state

`?r=<restaurant id>` selects (and, without a hash, jumps to) a restaurant;
`#zoom/lat/lon` restores the camera. Both written with SvelteKit
`replaceState` — shareable, offline-safe, no history spam. The one exception: on a
phone, opening the details adds a single entry, so that Back closes them instead of
leaving the app. Choosing another restaurant replaces that entry, and closing the sheet
by hand goes back over it. A restaurant opened by a shared link adds none: Back returns
to wherever the link was.

## Tests

`pnpm test` (vitest, node env) covers the Android app's downloads, where there is a JDK
(`android/tools.ps1`), and the pure modules: annotation/filtering,
link builders (incl. the Citymapper Android intent), geocode URL shape, and
URL-state round-trips.
