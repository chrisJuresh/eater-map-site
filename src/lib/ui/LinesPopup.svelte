<script>
  /** "What can I get from here?" — the stations within a walk of the popup's
   *  root (a selected restaurant, or the point tapped on the rail network),
   *  each headed by its walk time and followed by the lines that serve it.
   *
   *  Two shapes. With room to spare it is a pane beside its root, riding the map.
   *  On a phone (`docked`) it is one scrolling strip above the details sheet: a
   *  pane that size always covered dots you might be reaching for. */
  import { fade } from 'svelte/transition';
  import { POPUP_EDGE_PAD, POPUP_FADE_MS, POPUP_GAP, STATION_DOCK_GAP, STATION_DOCK_HEIGHT, clamp } from '../constants.js';
  import { STRIP_ARROW, STRIP_FADE, nextStop, stationAt } from '../strip.js';
  import { lineColorOnDark, lineColorOnLight } from '../theme.js';
  import StationGlyph from './StationGlyph.svelte';

  let { app, docked: forced = undefined } = $props();

  const docked = $derived(forced ?? app.mobileLayout);
  const popup = $derived(docked && !app.stationsDocked ? null : app.activeLines);
  const gapX = $derived(popup?.gapX ?? POPUP_GAP);
  // A new root is a new pane: the old one fades where it stood and the next fades
  // in at its own place, so nothing is ever seen to jump.
  const rootKey = $derived(popup ? `${popup.lng},${popup.lat}` : '');
  // The popup is replaced on every frame of a move, its stations are not: what reads them
  // from here is left alone while it rides.
  const stations = $derived(popup?.stations);
  const stationsKey = $derived(stations?.map((s) => `${s.name}:${s.lines.length}`).join(',') ?? '');

  let el = $state(null);
  const STILL = { x: 0, y: 0 };
  let nudge = $state.raw(STILL);
  // A transform can leave text between pixels, where it goes soft. Laying it out never did.
  const onPixel = (v) => Math.round(v * devicePixelRatio) / devicePixelRatio;
  // Real size, remeasured only when the content (or the map's width) could have
  // changed it — panning re-places the popup every frame and reading the layout
  // there would force a reflow per frame.
  let measured = { key: '', width: 0, height: 0 };
  let fitted = ''; // the fit key this nudge was taken for
  const sizeKey = $derived(popup ? `${popup.w}|${popup.title ?? ''}|${stationsKey}` : '');
  // Everything the nudge depends on EXCEPT the anchor's position: while the pane
  // rides the map (see replacePopups), only x/y change, and the fit it was given
  // is the one it keeps.
  const fitKey = $derived(
    popup ? `${popup.fit}|${sizeKey}|${popup.flipX}|${popup.flipY}|${app.mapBandTop}|${app.mapBandBottom}` : ''
  );

  // placePopup only estimates the height, and on a phone a flipped popup can
  // still hang off the left edge — a 260px pane needs 260px of room on the side
  // it flips to, which a 375px screen rarely has. So once the pane's real size is
  // known, pull it back inside the free band. Anchoring survives: this shifts the
  // pane by a few px at the moment it is placed, it does not follow it around.
  $effect(() => {
    const p = popup;
    if (docked || !p || !el || !p.inBand) {
      nudge = STILL;
      fitted = '';
      return;
    }
    if (el.dataset.root !== rootKey) return; // still the outgoing pane: measure the new one
    if (fitted === fitKey) return; // riding: hold the fit already taken
    fitted = fitKey;
    if (measured.key !== sizeKey) {
      measured = { key: sizeKey, width: el.offsetWidth, height: el.offsetHeight };
    }
    const { width, height } = measured;
    const top = app.mapBandTop;
    const bottom = app.mapBandBottom || p.h;
    // Where the anchored styles put it, before this nudge.
    const left = p.flipX ? p.x - gapX - width : p.x + gapX;
    const y = p.flipY ? p.y - POPUP_GAP - height : p.y + POPUP_GAP;
    nudge = {
      x: clamp(left, POPUP_EDGE_PAD, Math.max(POPUP_EDGE_PAD, p.w - POPUP_EDGE_PAD - width)) - left,
      y: clamp(y, top + POPUP_EDGE_PAD, Math.max(top + POPUP_EDGE_PAD, bottom - POPUP_EDGE_PAD - height)) - y
    };
  });

  // ---- The strip's own scroll --------------------------------------------------------
  // What is out of sight to either side, and the station you are at: they set the fades,
  // the arrow and the dots.
  const ARROW_TARGET = 44;
  let row = $state(null);
  let along = $state({ before: 0, after: 0, station: 0 });

  const measureRow = () => ({
    starts: [...row.querySelectorAll('.station')].map((station, i) => (i ? station.offsetLeft : 0)),
    view: row.clientWidth,
    total: row.scrollWidth
  });

  function look() {
    if (!row) return;
    const size = measureRow();
    const x = row.scrollLeft;
    along = { before: Math.max(0, x), after: Math.max(0, size.total - size.view - x), station: stationAt(x, size) };
  }

  $effect(() => {
    if (!row) return;
    stations; // they can change under the same root
    look();
    const observer = new ResizeObserver(look);
    observer.observe(row);
    return () => observer.disconnect();
  });

  function showMore() {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    row.scrollTo({ left: nextStop(row.scrollLeft, measureRow()), behavior: still ? 'auto' : 'smooth' });
  }

  // The arrow lets touches through to the row, or a swipe that starts on it, where the
  // thumb is, would move nothing. So a press there arrives here. The button itself is
  // what a keyboard or a screen reader presses.
  function onRowClick(event) {
    if (along.after > 1 && event.clientX > row.getBoundingClientRect().right - ARROW_TARGET) showMore();
  }
</script>

{#snippet stationList(list)}
  {#each list as station}
    <div class="station">
      <span class="station-head">
        <span class="station-name">{station.name}</span>
        <span class="walk">{station.minutes} min</span>
      </span>
      <span class="lines">
        {#each station.lines as line}
          <span class="line-chip">
            <span class="line-swatch" style={`background: ${(app.dark ? lineColorOnDark : lineColorOnLight)(line.color)};`}></span>
            {line.name}
          </span>
        {/each}
      </span>
    </div>
  {/each}
{/snippet}

{#if popup && docked}
  <!-- Keyed on the root, so a new place starts from its nearest station again. -->
  {#key rootKey}
    <div
      class="lines-dock"
      class:on-sheet={app.detailsSheetTop && !app.sheetOverStrip}
      class:scrolls={along.before + along.after > 1}
      role="group"
      aria-label="Nearby stations"
      style={`height: ${STATION_DOCK_HEIGHT}px; ${app.detailsSheetTop ? `top: ${app.detailsSheetTop - STATION_DOCK_HEIGHT - STATION_DOCK_GAP}px;` : ''}`}
    >
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div
        class="row"
        bind:this={row}
        onscroll={look}
        onclick={onRowClick}
        style={`--before: ${Math.min(STRIP_FADE, along.before)}px; --arrow: ${STRIP_ARROW * Math.min(1, along.after / STRIP_FADE)}px;`}
      >
        <StationGlyph size={15} />
        {@render stationList(stations)}
      </div>
      <button class="more" class:gone={along.after <= 1} type="button" aria-label="More stations" onclick={showMore}>
        <svg viewBox="0 0 8 14" width="8" height="14" aria-hidden="true">
          <path d="M1.5 1.5L7 7l-5.5 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
      {#if stations.length > 1}
        <div class="dots" aria-hidden="true">
          {#each stations as _, i}
            <i class:here={i === along.station}></i>
          {/each}
        </div>
      {/if}
    </div>
  {/key}
{:else if popup}
  {#key rootKey}
    <div
      class="lines-popup"
      data-root={rootKey}
      transition:fade|global={{ duration: POPUP_FADE_MS }}
      bind:this={el}
      class:flip-x={popup.flipX}
      class:flip-y={popup.flipY}
      style={`transform: translate(${onPixel((popup.flipX ? popup.x - popup.w - gapX : popup.x + gapX) + nudge.x)}px, ${onPixel((popup.flipY ? popup.y - popup.h - POPUP_GAP : popup.y + POPUP_GAP) + nudge.y)}px);`}
      aria-hidden="true"
    >
      {#if popup.title}
        <span class="root">
          <!-- The same glyph as the control that silences the pane, so the button
               and what it hides are visibly the same thing. Grey with the caption:
               it labels the column of times, it does not announce itself. -->
          <StationGlyph size={13} />
          <span class="root-name">{popup.title}</span>
        </span>
      {/if}
      {@render stationList(stations)}
    </div>
  {/key}
{/if}

<style>
  .lines-popup {
    position: absolute;
    /* Moved by its transform alone, so that riding the map lays nothing out again. */
    inset: 0 auto auto 0;
    /* Map furniture, not chrome: one step above the markers it hangs off and
       below every control on the map (attribution 8, the corner controls 9, the
       top bar 10, the search results 12, the details sheet 30). The pane is
       placed to keep clear of them, but the camera can carry its root under any
       of them, and glass sliding under glass is the honest way for that to look —
       it reads as the map moving, where drawing over the search field reads as a
       bug and vanishing on contact reads as a glitch. */
    z-index: 3;
    /* max-content, not shrink-to-fit: anchored by `left`/`right`, the pane would
       otherwise be squeezed by whatever room is left on that side, so the same
       list would wrap (and stand taller) at one anchor than at another. Its size
       has to depend on its content alone — the nudge below measures it. */
    width: max-content;
    max-width: min(260px, calc(100vw - 20px));
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 8px 11px;
    border-radius: var(--r-menu);
    /* Liquid glass, but on the FINE filter: this pane is small, and a blur wider
       than the pane averages the map behind it into one flat colour. The tight
       radius lets each part of the glass pick up the part of the map under it —
       a red line beneath the left edge tints the left edge. */
    background: var(--glass);
    -webkit-backdrop-filter: var(--glass-filter-fine);
    backdrop-filter: var(--glass-filter-fine);
    border: 0;
    box-shadow: var(--glass-rim), var(--elev-2);
    pointer-events: none;
    font-size: 13px;
    font-weight: 500;
    color: var(--label);
  }

  /* Opening the other way it hangs from the far edge, so that its own size, which is seldom
     a whole number, does not put it between pixels. */
  .lines-popup.flip-x {
    left: auto;
    right: 0;
  }

  .lines-popup.flip-y {
    top: auto;
    bottom: 0;
  }

  /* The strip. Chrome rather than map furniture: it takes its own touches (it
     scrolls sideways) and holds still while the map moves behind it. With no sheet
     to stand on it sits above the bottom controls and the attribution.
     It is the details sheet's smaller sibling, 8px above it, so it is cut from the
     same glass: the sheet's fill, filter and rim. Its corner stays the small one
     by choice: a capsule was tried and turned down. */
  .lines-dock {
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: calc(max(12px, env(safe-area-inset-bottom)) + var(--control-h-sm) + 12px);
    z-index: 9;
    border-radius: var(--r-menu);
    background: var(--glass-sheet-float);
    -webkit-backdrop-filter: var(--glass-filter-heavy);
    backdrop-filter: var(--glass-filter-heavy);
    box-shadow: var(--glass-rim-strong), var(--elev-1);
    color: var(--label);
    font-size: 13px;
    font-weight: 500;
  }

  /* What scrolls is inside the glass, so that the words fade at its edges and the glass
     does not. The left edge fades as far as there is anything beyond it; the right one
     gives its room to the arrow, and takes it back at the end. */
  .row {
    display: flex;
    align-items: center;
    gap: 14px;
    height: 100%;
    padding: 0 14px;
    border-radius: inherit;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    touch-action: pan-x;
    --fades: linear-gradient(
      90deg,
      transparent,
      #000 var(--before),
      #000 calc(100% - var(--arrow)),
      transparent calc(100% - var(--arrow) / 2)
    );
    -webkit-mask-image: var(--fades);
    mask-image: var(--fades);
  }

  /* The dots stand under the row, so it makes room for them. */
  .scrolls .row:has(~ .dots) {
    padding-bottom: 8px;
  }

  .more {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    width: 44px;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    padding: 0 13px 0 0;
    border: 0;
    border-radius: inherit;
    color: var(--label-secondary);
    background: transparent;
    pointer-events: none;
    transition: opacity 160ms ease, visibility 160ms;
  }

  .more.gone {
    opacity: 0;
    visibility: hidden;
  }

  /* One to a station, the longer one being where you are. */
  .dots {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 5px;
    display: flex;
    justify-content: center;
    gap: 4px;
    pointer-events: none;
  }

  .lines-dock:not(.scrolls) .dots {
    display: none;
  }

  .dots i {
    width: 4px;
    height: 4px;
    border-radius: var(--r-full);
    background: var(--label-tertiary);
    transition: width 200ms var(--ease-out), background-color 200ms ease;
  }

  .dots .here {
    width: 10px;
    background: var(--label-secondary);
  }

  /* The sheet throws its shadow upwards, and from under it the strip came out grey
     along its lower half. So it lies over the sheet (30) while that is at rest, and
     casts its own shadow up as well, off the sheet's glass. When the sheet
     rises as far as the strip, the strip drops beneath (`app.sheetOverStrip`). */
  .lines-dock.on-sheet {
    z-index: 31;
    box-shadow: var(--glass-rim-strong), 0 -6px 20px rgba(0, 0, 0, 0.1);
  }

  .row::-webkit-scrollbar {
    display: none;
  }

  .row > :global(svg) {
    flex: 0 0 auto;
    color: var(--label-secondary);
  }

  .lines-dock .station {
    flex: 0 0 auto;
    max-width: none;
  }

  .lines-dock .station + .station {
    padding-left: 14px;
    border-left: 0.5px solid var(--separator-strong);
  }

  /* The name stays while its lines go by, clear of the fade: six lines are wider than a
     phone, and lines on their own do not say where they are from. */
  .lines-dock .station-head {
    position: sticky;
    left: 28px;
    align-self: flex-start;
  }

  /* The time sits by its station: there is no column of them to line up here. */
  .lines-dock .station-name {
    flex: 0 1 auto;
  }

  .lines-dock .lines {
    flex-wrap: nowrap;
  }

  /* What the list is measured from, when that is a place with a name (a selected
     restaurant). The details sheet already names it, so this is a caption, not a
     heading: the same small grey as the walk times, so it reads as the label of
     the column of times rather than competing with the station names. No rule
     under it — a hairline under 11px of grey weighs more than the text.
     It sits closer to the first station than the stations sit to each other: the
     column gap separates one station's block from the next, and spending all of
     it plus both lines' leading between the caption and the name it captions read
     as a hole, and stood the pane taller than its content asked for. */
  .root {
    display: flex;
    /* Centred on the glyph, not on the baseline: the glyph is a box, and hanging
       it off the baseline of 11px text leaves it floating above the row. */
    align-items: center;
    gap: 4px;
    min-width: 0;
    font-size: 11px;
    font-weight: 600;
    line-height: 1.15;
    letter-spacing: 0.01em;
    color: var(--label-secondary);
    margin-bottom: -3px;
  }

  /* The glyph holds its size; the name is what gives way when the pane is at its
     260px cap. */
  .root :global(svg) {
    flex: 0 0 auto;
  }

  .root-name {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .station {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }

  /* Name and walk time share a line, the time pinned right so the column of
     times reads down the popup. */
  .station-head {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
  }

  .station-name {
    flex: 1 1 auto;
    min-width: 0;
    font-size: 13.5px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .walk {
    flex: 0 0 auto;
    font-size: 11.5px;
    font-weight: 500;
    color: var(--label-secondary);
    font-variant-numeric: tabular-nums;
  }

  /* Lines wrap inline rather than stacking: an interchange can serve ten of
     them, and a row each would make the pane taller than the map. */
  .lines {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 9px;
  }

  .line-chip {
    display: flex;
    align-items: center;
    gap: 5px;
    max-width: 100%;
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .line-swatch {
    flex: 0 0 auto;
    width: 12px;
    height: 4px;
    border-radius: var(--r-full);
    box-shadow: 0 0 0 0.5px var(--swatch-ring);
  }
</style>
