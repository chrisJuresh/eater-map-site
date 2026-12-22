<script>
  import { MOBILE_SEARCH_VISIBLE_RESULTS } from '../constants.js';

  import { statusText } from '../opening.js';
  import StatusIcon from './StatusIcon.svelte';

  /** Dropdown of restaurant matches, with what else to do with the words under it:
   *  see every match on the map, or go to the place they name. */
  let { app, onSelect, onGoToPlace, onShowAll } = $props();

  let shellEl = $state(null);
  let panelEl = $state(null);
  let hasMore = $state(false);
  let scrollbar = $state({ top: 0, height: 100 });
  let measuredSearchText = '';

  const clampPct = (v, min, max) => Math.min(max, Math.max(min, v));

  function measure() {
    // Our bottom edge is where the map's free band starts on mobile: selecting a
    // result flies the restaurant to just below this row of results.
    app.searchPanelBottom = shellEl ? Math.ceil(shellEl.offsetTop + shellEl.offsetHeight) : 0; // its rect is still growing as it opens
    if (!panelEl) {
      hasMore = false;
      scrollbar = { top: 0, height: 100 };
      measuredSearchText = '';
      return;
    }
    const maxScroll = Math.max(0, panelEl.scrollHeight - panelEl.clientHeight);
    hasMore = maxScroll > 1;
    const thumbHeight = hasMore ? clampPct((panelEl.clientHeight / panelEl.scrollHeight) * 100, 18, 100) : 100;
    const thumbTop = hasMore && maxScroll ? (panelEl.scrollTop / maxScroll) * (100 - thumbHeight) : 0;
    scrollbar = { top: thumbTop, height: thumbHeight };
  }

  // On a phone the sheet and this list share the map between them, so the footer
  // steps aside once a place is open.
  const showFooter = $derived(!(app.mobileLayout && app.selected));

  // Re-measure (and reset scroll on a new query) whenever the results change.
  $effect(() => {
    app.searchText;
    app.searchResults.length;
    showFooter;
    if (panelEl && app.searchText !== measuredSearchText) {
      panelEl.scrollTop = 0;
      measuredSearchText = app.searchText;
    }
    measure();
  });

  // Re-measure when the panel itself resizes (e.g. rotating across the 820px
  // breakpoint changes its height cap).
  $effect(() => {
    if (!shellEl) return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(shellEl);
    return () => observer.disconnect();
  });

  const showPlaceRow = $derived(app.online);
  const open = $derived(Boolean(app.searchText) && !app.resultsHidden && !app.loading);

  // Keep the row the arrow keys are on in sight.
  $effect(() => {
    if (app.activeResult < 0 || !panelEl) return;
    panelEl.querySelector(`#search-result-${app.activeResult}`)?.scrollIntoView({ block: 'nearest' });
  });
</script>

{#if open && (app.searchResults.length || showFooter)}
  <div class="results-shell" bind:this={shellEl} style={`--mobile-search-visible-results: ${MOBILE_SEARCH_VISIBLE_RESULTS};`}>
    {#if app.searchResults.length}
      <div class="results-scroll">
        <div class="results-panel" id="search-results" role="listbox" aria-label="Restaurants" bind:this={panelEl} onscroll={measure}>
          {#each app.searchResults as result, i (result.id)}
            {@const status = app.statuses.get(result)}
            <button
              type="button"
              role="option"
              id={`search-result-${i}`}
              tabindex="-1"
              aria-selected={result === app.selected}
              class:closed={status?.faded}
              class:current={result === app.selected}
              class:active={i === app.activeResult}
              onclick={() => onSelect(result)}
            >
              <!-- Leading glyph disc, as on every Apple Maps result row. -->
              {#if status?.faded}
                <span class="row-glyph"><StatusIcon {status} /></span>
              {:else}
                <span class="row-glyph" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="15" height="15">
                    <path
                      d="M12 21.5s7-6.1 7-11.2A7 7 0 105 10.3c0 5.1 7 11.2 7 11.2z"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linejoin="round"
                    />
                    <circle cx="12" cy="10" r="2.4" fill="currentColor" />
                  </svg>
                </span>
              {/if}
              <span class="row-text">
                <strong>{result.name}{result.nowCalled ? ` (now ${result.nowCalled})` : ''}</strong>
                <span>{#if status?.faded}{`${statusText(status).lead} · `}{/if}{result.address}</span>
              </span>
            </button>
          {/each}
        </div>
        {#if hasMore}
          <div class="search-results-scrollbar" aria-hidden="true">
            <span style={`top: ${scrollbar.top}%; height: ${scrollbar.height}%;`}></span>
          </div>
        {/if}
      </div>
    {:else}
      <p class="none">
        No{app.priceFilter === 'all' ? '' : ` ${app.priceFilter}`} restaurants match “{app.query.trim()}”
        {#if app.priceFilter !== 'all'}
          <button type="button" onclick={() => (app.priceFilter = 'all')}>Show every price</button>
        {/if}
      </p>
    {/if}
    {#if showFooter && (showPlaceRow || app.searchResults.length > 1)}
      <!-- Always in reach, not at the end of eighty rows. -->
      <div class="footer">
        {#if app.searchResults.length > 1}
          <button type="button" onclick={onShowAll}>
            <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
              <path d="M9 4L3.5 6.4v13.4L9 17.4l6 2.6 5.5-2.4V4.2L15 6.6 9 4zM9 4v13.4M15 6.6V20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" />
            </svg>
            <span>Show all <span class="roomy">on map</span></span>
          </button>
        {/if}
        {#if showPlaceRow}
          <button type="button" onclick={onGoToPlace} disabled={app.findingPlace}>
            <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.1" />
              <path d="M15.5 15.5L21 21" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" />
            </svg>
            <span>{app.findingPlace ? 'Finding' : 'Go to'} “{app.query.trim()}”</span>
          </button>
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .results-shell {
    position: absolute;
    top: calc(max(12px, env(safe-area-inset-top)) + var(--topbar-height, 48px) + 8px);
    left: 12px;
    /* Clear the price filter in the bottom-left corner. */
    max-height: calc(100% - max(12px, env(safe-area-inset-top)) - var(--topbar-height, 48px) - 16px - max(12px, env(safe-area-inset-bottom)) - var(--control-h-sm));
    display: flex;
    flex-direction: column;
    width: min(420px, calc(100% - 24px));
    z-index: 12;
    overflow: hidden;
    border-radius: var(--r-card);
    background: var(--glass-thick);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-2);
    animation: pop-in 160ms var(--ease-out);
    transform-origin: 50% 0;
  }

  .results-scroll {
    position: relative;
    display: flex;
    min-height: 0;
  }

  .results-panel {
    position: relative;
    width: 100%;
    overflow: auto;
    overscroll-behavior: contain;
  }

  .none {
    margin: 0;
    padding: 14px 16px;
    color: var(--label-secondary);
    font-size: 15px;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }

  .none button {
    display: block;
    min-height: 36px;
    margin-bottom: -8px;
    padding: 0;
    border: 0;
    color: var(--blue-text);
    background: transparent;
    font-weight: var(--control-weight);
    cursor: pointer;
  }

  .footer {
    flex: 0 0 auto;
    display: flex;
    border-top: 0.5px solid var(--separator-strong);
  }

  .footer button {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    height: var(--control-h-sm);
    padding: 0 12px;
    border: 0;
    color: var(--blue-text);
    background: transparent;
    font-size: 14px;
    font-weight: var(--control-weight);
    cursor: pointer;
  }

  .footer button + button {
    border-left: 0.5px solid var(--separator-strong);
  }

  .footer button:hover {
    background: var(--fill-tertiary);
  }

  .footer button:focus-visible {
    outline-offset: -3px;
  }

  .footer svg {
    flex: 0 0 auto;
  }

  .footer span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  @media (max-width: 350px) {
    .roomy {
      display: none;
    }
  }

  .search-results-scrollbar {
    display: none;
  }

  .results-panel button {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 10px 14px;
    border: 0;
    text-align: left;
    color: var(--label);
    background: transparent;
    cursor: pointer;
    /* Separators inset past the leading glyph, iOS list style. */
    background-image: linear-gradient(var(--separator), var(--separator));
    background-size: calc(100% - 52px) 0.5px;
    background-position: 52px 100%;
    background-repeat: no-repeat;
  }

  .results-panel button:hover,
  .results-panel button.active {
    background-color: var(--fill-tertiary);
  }

  .results-panel button.current {
    background-color: var(--blue-tint);
  }

  .results-panel .current .row-glyph {
    color: #fff;
    background: var(--blue-fill);
  }

  .results-panel button:last-child {
    background-image: none;
  }

  .row-glyph {
    flex: 0 0 auto;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: var(--r-full);
    color: var(--label-secondary);
    background: var(--fill-secondary);
  }

  .row-text {
    display: grid;
    gap: 1px;
    min-width: 0;
  }

  .results-panel strong {
    font-size: 16px;
    font-weight: 500;
    line-height: 1.25;
  }

  .results-panel .row-text span {
    color: var(--label-secondary);
    font-size: 13px;
    line-height: 1.3;
  }

  .results-panel .closed strong {
    color: var(--label-secondary);
  }

  @media (max-width: 820px) {
    .results-shell {
      max-height: none;
    }

    .results-panel {
      height: auto;
      max-height: calc(var(--mobile-search-visible-results, 4) * 56px);
      scrollbar-width: none;
      -webkit-overflow-scrolling: touch;
    }

    .results-panel::-webkit-scrollbar {
      display: none;
      width: 0;
      height: 0;
    }

    .results-panel button {
      height: 56px;
      padding: 8px 14px;
      overflow: hidden;
    }

    .results-panel strong,
    .results-panel .row-text span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .search-results-scrollbar {
      display: block;
      position: absolute;
      top: 6px;
      right: 4px;
      bottom: 6px;
      width: 3px;
      border-radius: var(--r-full);
      background: transparent;
      pointer-events: none;
    }

    .search-results-scrollbar span {
      position: absolute;
      left: 0;
      right: 0;
      min-height: 18%;
      border-radius: var(--r-full);
      background: var(--scroll-thumb);
    }
  }
</style>
