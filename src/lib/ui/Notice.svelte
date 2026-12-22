<script>
  /** One short message over the map, for something that would otherwise happen in
   *  silence: no location, no such place, how few places a price leaves. */
  import { fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';

  import { STATION_DOCK_GAP, STATION_DOCK_HEIGHT } from '../constants.js';

  let { app } = $props();

  // Over the details sheet it would cover what is being read, so it stands on top of
  // the sheet and its stations, and otherwise on the bottom row of controls.
  const bottom = $derived(app.mapBandBottom ? `calc(100dvh - ${app.mapBandBottom}px + 10px)` : '');
  const lift = $derived(app.stationsDocked && !app.detailsSheetTop ? STATION_DOCK_HEIGHT + STATION_DOCK_GAP : 0);
  const still = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
</script>

<!-- The live region is always there: one that arrives with its text is not read out. -->
<div class="notices" role="status" style:bottom={bottom || null} style:padding-bottom={lift ? `${lift}px` : null}>
  {#if app.notice}
    {#key app.notice}
      <div class="notice" in:fly|global={{ y: still ? 0 : 10, duration: still ? 0 : 220, easing: cubicOut }} out:fly|global={{ y: 0, duration: still ? 0 : 140 }}>
        <span>{app.notice.text}</span>
        {#if app.notice.action}
          <button
            type="button"
            onclick={() => {
              const { action } = app.notice;
              app.notice = null;
              action.run();
            }}>{app.notice.action.label}</button
          >
        {/if}
      </div>
    {/key}
  {/if}
</div>

<style>
  .notices {
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: calc(max(12px, env(safe-area-inset-bottom)) + var(--control-h-sm) + 14px);
    z-index: 31;
    display: grid;
    justify-items: center;
    pointer-events: none;
  }

  .notice {
    grid-area: 1 / 1;
    display: flex;
    align-items: center;
    gap: 14px;
    max-width: min(420px, 100%);
    min-height: var(--control-h-sm);
    padding: 10px 18px;
    border-radius: 22px;
    color: var(--label);
    background: var(--glass-thick);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-2);
    font-size: 14px;
    font-weight: 500;
    line-height: 1.35;
    pointer-events: auto;
  }

  .notice button {
    flex: 0 0 auto;
    margin: -10px -8px -10px 0;
    min-height: var(--control-h-sm);
    padding: 0 8px;
    border: 0;
    color: var(--blue-text);
    background: transparent;
    font-weight: var(--control-weight);
    cursor: pointer;
  }

  @media (max-width: 820px) {
    /* Clear of both rows of filters. */
    .notices {
      bottom: calc(max(12px, env(safe-area-inset-bottom)) + var(--control-h-sm) * 2 + 18px);
    }
  }
</style>
