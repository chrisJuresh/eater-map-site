<script>
  /** "How far can I get?": a round button beside the opening filter. On, it opens out to
   *  say the travel time, and its menu has a slider that moves the edge across the map. */
  import { WITHIN_MAX, WITHIN_MIN, WITHIN_STEP } from '../constants.js';

  let { app, onLocate } = $props();

  let open = $state(false);
  let rootEl;
  let pillEl;

  const filled = $derived(((app.withinMinutes - WITHIN_MIN) / (WITHIN_MAX - WITHIN_MIN)) * 100);

  function press() {
    if (app.withinOn) {
      open = !open;
      return;
    }
    app.withinOn = true;
    open = true;
    if (!app.origin) onLocate();
  }

  function turnOff() {
    app.withinOn = false;
    open = false;
    pillEl?.focus();
  }

  // Nothing to measure from: the map has said why, so there is nothing to leave on.
  $effect(() => {
    if (!app.withinOn || app.origin || !app.locationStatus || app.locationStatus === 'Locating') return;
    app.withinOn = false;
    open = false;
  });

  function onFocusOut(event) {
    if (event.relatedTarget && !rootEl.contains(event.relatedTarget)) open = false;
  }

  $effect(() => {
    if (!open) return;
    const onPointerDown = (event) => {
      if (!rootEl || rootEl.contains(event.target)) return;
      open = false;
      app.menuClosedAt = performance.now();
    };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      open = false;
      event.stopPropagation(); // one Escape per layer
      pillEl?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  });
</script>

<div class="travel-filter" bind:this={rootEl} onfocusout={onFocusOut}>
  <button
    bind:this={pillEl}
    class="pill"
    class:active={app.withinOn}
    type="button"
    aria-label={app.withinOn ? `Within ${app.withinMinutes} minutes of you` : 'Places within a travel time'}
    aria-expanded={open}
    aria-controls="travel-filter-menu"
    title="Places within a travel time"
    onclick={press}
  >
    <!-- You, and how far you can get. -->
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <circle cx="12" cy="12" r="3.1" fill="currentColor" />
      <circle class="reach" cx="12" cy="12" r="8.7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray="3.4 3.43" />
    </svg>
    <span class="label"><span>{app.withinMinutes} min</span></span>
  </button>

  {#if open}
    <div class="menu" id="travel-filter-menu" role="group" aria-label="Travel time">
      <div class="head">
        <strong>Within {app.withinMinutes} min</strong>
        <button type="button" onclick={turnOff}>Turn off</button>
      </div>
      <input
        type="range"
        min={WITHIN_MIN}
        max={WITHIN_MAX}
        step={WITHIN_STEP}
        bind:value={app.withinMinutes}
        style={`--filled: ${filled}%`}
        aria-label="Travel time"
        aria-valuetext={`${app.withinMinutes} minutes`}
      />
      <p>
        {#if app.within !== null}
          {app.withinCount.toLocaleString()} {app.withinCount === 1 ? 'place' : 'places'} you can get to in time, on foot or by public transport.
        {:else}
          {app.origin ? 'Working out journeys' : 'Finding where you are'}…
        {/if}
      </p>
    </div>
  {/if}
</div>

<style>
  .travel-filter {
    pointer-events: auto;
  }

  /* Off, a circle; on, its label's column opens. The twin of the Eater 38 button. */
  .pill {
    display: grid;
    grid-template-columns: 20px 0fr;
    align-items: center;
    height: var(--control-h-sm);
    padding: 0 12px;
    border: 0;
    border-radius: var(--r-full);
    color: var(--label);
    background: var(--glass);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-1);
    font-size: var(--control-font);
    font-weight: var(--control-weight);
    white-space: nowrap;
    cursor: pointer;
    transition: grid-template-columns 260ms var(--ease-out), opacity 120ms ease, color 160ms ease;
  }

  .pill.active {
    grid-template-columns: 20px 1fr;
    color: var(--blue-text);
  }

  .reach {
    transform-origin: center;
    transition: transform 320ms var(--ease-out);
  }

  .active .reach {
    transform: rotate(45deg);
  }

  .label {
    min-width: 0;
    overflow: hidden;
    opacity: 0;
    font-variant-numeric: tabular-nums;
    transition: opacity 180ms ease;
  }

  .active .label {
    opacity: 1;
  }

  .label span {
    padding: 0 4px 0 7px;
  }

  /* Against the row of buttons, not this one, so it opens where the other menu does. */
  .menu {
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    width: min(320px, calc(100vw - 24px));
    padding: 12px 16px 13px;
    border-radius: var(--r-card);
    background: var(--glass-thick);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-2);
    transform-origin: 160px 100%;
    animation: pop-in 180ms var(--ease-out);
  }

  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
  }

  .head strong {
    font-size: 17px;
    font-weight: 600;
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
  }

  .head button {
    margin: -10px;
    padding: 10px;
    border: 0;
    color: var(--blue-text);
    background: transparent;
    font: inherit;
    font-size: var(--control-font);
    cursor: pointer;
  }

  /* The iOS slider: a hairline track, filled up to a white thumb. */
  input {
    appearance: none;
    display: block;
    width: 100%;
    height: 44px;
    margin: 0;
    background: transparent;
    cursor: pointer;
    touch-action: none; /* or the browser takes a slow drag for a scroll */
  }

  input::-webkit-slider-runnable-track {
    height: 4px;
    border-radius: 2px;
    background: linear-gradient(to right, var(--blue) var(--filled), var(--fill-secondary) var(--filled));
  }

  input::-moz-range-track {
    height: 4px;
    border-radius: 2px;
    background: var(--fill-secondary);
  }

  input::-moz-range-progress {
    height: 4px;
    border-radius: 2px;
    background: var(--blue);
  }

  input::-webkit-slider-thumb {
    appearance: none;
    width: 27px;
    height: 27px;
    margin-top: -11.5px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 3px 8px rgba(0, 0, 0, 0.18);
  }

  input::-moz-range-thumb {
    width: 27px;
    height: 27px;
    border: 0;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 3px 8px rgba(0, 0, 0, 0.18);
  }

  .menu p {
    margin: 0;
    color: var(--label-secondary);
    font-size: 13px;
    line-height: 1.35;
  }

  @media (prefers-reduced-motion: reduce) {
    .pill,
    .label,
    .reach {
      transition: none;
    }
  }
</style>
