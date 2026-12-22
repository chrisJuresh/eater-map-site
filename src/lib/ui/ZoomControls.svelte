<script>
  /** Zoom in/out, locate, the stations popup's switch and the light/dark switch,
   *  stacked on the right edge of the map. */
  import { toggleTheme } from '../theme.js';
  import StationGlyph from './StationGlyph.svelte';

  let { app, onZoom, onLocate } = $props();

  let el = $state(null);

  // On a phone the open sheet and the stations strip rise into this column. A button
  // they would half cover is put away until there is room for it again.
  const fits = (button) => !app.mapBandBottom || !el || el.offsetTop + button.top + 44 <= app.mapBandBottom;
  const roomFor = $derived({ location: fits({ top: 98 }), stations: fits({ top: 152 }), theme: fits({ top: 206 }) });

  // Report the corner this column takes, so a fan is not left open under it.
  $effect(() => {
    if (!el) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      app.zoomControls = { left: box.left, bottom: box.bottom };
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(document.documentElement);
    return () => observer.disconnect();
  });
</script>

<div class="zoom-controls" role="group" aria-label="Map controls" bind:this={el}>
  <!-- Zoom pair share one glass capsule split by a hairline, as on Apple Maps. -->
  <div class="zoom-pair">
    <button type="button" onclick={() => onZoom(1)} aria-label="Zoom in">
      <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
        <path d="M12 4.6v14.8M4.6 12h14.8" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" />
      </svg>
    </button>
    <span class="divider" aria-hidden="true"></span>
    <button type="button" onclick={() => onZoom(-1)} aria-label="Zoom out">
      <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
        <path d="M4.6 12h14.8" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" />
      </svg>
    </button>
  </div>
  <button
    class="location-button"
    class:away={!roomFor.location}
    class:active={Boolean(app.userLocation)}
    class:locating={app.locationStatus === 'Locating'}
    type="button"
    onclick={onLocate}
    aria-label="Show current location"
    title={app.locationStatus || 'Show current location'}
  >
    <!-- SF Symbol "location": hollow arrow, filled solid while tracking.
         Centred on its mass, not its bounding box. The box centre is 12.64/12.56
         — near enough to the middle — but the arrow's long tip reaches up-right
         while the weight sits down-left, so a box-centred arrow reads as shoved
         into the top-right corner. The area centroid is 13.92/11.28 and the
         stroke centroid 13.62/11.58; the translate below splits them. -->
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
      <path
        transform="translate(-1.75 0.55)"
        d="M20.6 3.4L4.1 10.2c-1 .4-.9 1.9.2 2.1l6.4 1.4c.4.1.7.4.8.8l1.4 6.4c.2 1.1 1.7 1.2 2.1.2L21.8 4.6c.3-.8-.4-1.5-1.2-1.2z"
        fill={app.userLocation ? 'currentColor' : 'none'}
        stroke="currentColor"
        stroke-width="1.9"
        stroke-linejoin="round"
      />
    </svg>
  </button>
  <!-- Silence the stations popup for a while, when you want to read the map and
       not the list. A toggle, so aria-pressed carries the state and the label
       stays put; the glyph is struck through while it is off. -->
  <button
    class="stations-button"
    class:away={!roomFor.stations}
    class:off={!app.stationsPopupEnabled}
    type="button"
    onclick={() => (app.stationsPopupEnabled = !app.stationsPopupEnabled)}
    aria-label="Nearby stations"
    aria-pressed={app.stationsPopupEnabled}
    title={app.stationsPopupEnabled ? 'Hide nearby stations' : 'Show nearby stations'}
  >
    <StationGlyph slashed={!app.stationsPopupEnabled} />
  </button>
  <!-- Shows what a tap gives you: the moon in light, the sun in dark. -->
  <button
    class="theme-button"
    class:away={!roomFor.theme}
    class:beside-pane={Boolean(app.activeLines)}
    type="button"
    onclick={toggleTheme}
    aria-label={app.dark ? 'Switch to light mode' : 'Switch to dark mode'}
    title={app.dark ? 'Light mode' : 'Dark mode'}
  >
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
      {#if app.dark}
        <g fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
          <circle cx="12" cy="12" r="4.3" />
          <path d="M12 2.6v2M12 19.4v2M2.6 12h2M19.4 12h2M5.35 5.35l1.42 1.42M17.23 17.23l1.42 1.42M5.35 18.65l1.42-1.42M17.23 6.77l1.42-1.42" />
        </g>
      {:else}
        <path
          d="M20.4 14.2A8.6 8.6 0 0 1 9.8 3.6a8.6 8.6 0 1 0 10.6 10.6z"
          fill="none"
          stroke="currentColor"
          stroke-width="1.9"
          stroke-linejoin="round"
        />
      {/if}
    </svg>
  </button>
</div>

<style>
  /* Sits one gap below the top bar — derived, so it follows the control height. */
  .zoom-controls {
    position: absolute;
    right: 12px;
    top: calc(max(12px, env(safe-area-inset-top)) + var(--control-h) + 12px);
    display: grid;
    justify-items: end;
    gap: 10px;
    z-index: 9;
  }

  .zoom-pair {
    display: grid;
    border-radius: var(--r-full);
    background: var(--glass);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-1);
  }

  .divider {
    height: 0.5px;
    margin: 0 9px;
    background: var(--separator-strong);
  }

  .zoom-controls button {
    display: grid;
    place-items: center;
    width: var(--control-h-sm);
    height: var(--control-h-sm);
    border: 0;
    color: var(--label);
    background: transparent;
    cursor: pointer;
    line-height: 1;
  }

  @media (hover: hover) {
    .zoom-controls button:hover svg {
      opacity: 0.6;
    }
  }

  /* Each single control is its own glass disc, the zoom pair's capsule split. */
  .zoom-controls .location-button,
  .zoom-controls .stations-button,
  .zoom-controls .theme-button {
    border-radius: var(--r-full);
    background: var(--glass);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-1);
  }

  .zoom-controls .away {
    opacity: 0;
    visibility: hidden;
  }

  /* Tracking: the arrow itself goes system blue — the glass stays glass. */
  .zoom-controls .location-button.active {
    color: var(--blue);
  }

  .zoom-controls .location-button.locating svg {
    animation: locating 1.1s ease-in-out infinite alternate;
  }

  @keyframes locating {
    to {
      opacity: 0.35;
    }
  }

  /* Off is the quieter state, so it reads as switched off rather than broken:
     the same grey the popup gives its walk times. */
  .zoom-controls .stations-button.off {
    color: var(--label-secondary);
  }

  /* A phone on its side is too short for the whole column above the bottom row, so
     the light/dark switch moves in beside the stations one. */
  @media (max-height: 430px) {
    .zoom-controls {
      grid-template-columns: auto auto;
      pointer-events: none;
    }

    .zoom-controls > * {
      grid-column: 2;
      pointer-events: auto;
    }

    .zoom-controls .theme-button {
      grid-area: 3 / 1;
    }

    /* Out there it would sit on the names of the stations. */
    .zoom-controls .theme-button.beside-pane {
      display: none;
    }
  }
</style>
