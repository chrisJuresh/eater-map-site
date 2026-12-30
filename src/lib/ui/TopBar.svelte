<script>
  /** Search + offline/install chip, floating over the map. */
  import { allowAppUpdates, appUpdates, installAppUpdate, installsUpdates, newerAppLink } from '$lib/offline/android.js';

  let { app, onGoToSearch, onInstall, onSelect } = $props();

  let topbarEl;
  let inputEl;
  let updates = $state(appUpdates()); // which may be allowed by the time somebody is back
  let updating = $state(''); // 'working', or 'failed'

  function update() {
    updating = 'working';
    installAppUpdate({ done: () => (updating = ''), failed: () => (updating = 'failed') });
  }

  /** Put the cursor in the field (the "/" key). */
  export function focus() {
    inputEl?.focus();
    inputEl?.select();
  }

  function clear() {
    app.query = '';
    inputEl?.focus();
  }

  // Opened in full, the details would cover the results.
  function onFocus() {
    app.resultsHidden = false;
    app.sheetExpanded = false;
  }

  function onInput() {
    app.activeResult = -1;
    app.resultsHidden = false;
  }

  function onKeyDown(event) {
    const last = app.searchResults.length - 1;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (last < 0) return;
      event.preventDefault();
      app.resultsHidden = false;
      const next = app.activeResult + (event.key === 'ArrowDown' ? 1 : -1);
      app.activeResult = next > last ? -1 : next < -1 ? last : next;
    } else if (event.key === 'Enter') {
      if (event.isComposing) return;
      const picked = app.searchResults[app.activeResult];
      if (picked) onSelect?.(picked);
      else onGoToSearch();
    } else if (event.key === 'Escape' && app.query) {
      event.stopPropagation(); // one Escape per layer: the details stay open
      app.query = '';
    }
  }

  const RING = 2 * Math.PI * 6.6;

  // Report our height so the results dropdown can position below us, and our
  // bottom edge so the camera can drop a jumped-to restaurant just under it when
  // no dropdown is open.
  $effect(() => {
    if (!topbarEl) return;
    const measure = () => {
      const box = topbarEl.getBoundingClientRect();
      app.topbarHeight = Math.ceil(box.height);
      app.topbarBottom = Math.ceil(box.bottom);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(topbarEl);
    return () => observer.disconnect();
  });
</script>

<svelte:document onvisibilitychange={() => (updates = appUpdates())} />

{#snippet arrow()}
  <svg class="offline-icon" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M8 2v8M4.6 6.9L8 10.3l3.4-3.4M2.8 13.6h10.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
{/snippet}

<div class="topbar" bind:this={topbarEl}>
  <label class="search">
    <svg class="search-glyph" viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
      <circle cx="10.5" cy="10.5" r="6.6" fill="none" stroke="currentColor" stroke-width="2.2" />
      <line x1="15.6" y1="15.6" x2="21" y2="21" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
    </svg>
    <input
      bind:this={inputEl}
      bind:value={app.query}
      type="text"
      role="combobox"
      aria-label="Search restaurants, dishes and places"
      aria-expanded={app.searchResults.length > 0 && !app.resultsHidden}
      aria-controls="search-results"
      aria-autocomplete="list"
      aria-activedescendant={app.activeResult >= 0 ? `search-result-${app.activeResult}` : undefined}
      placeholder="Restaurant, dish or place"
      autocomplete="off"
      autocorrect="off"
      spellcheck="false"
      enterkeyhint="search"
      oninput={onInput}
      onfocus={onFocus}
      onkeydown={onKeyDown}
    />
    {#if app.searchText && app.matchCount}
      <span class="search-count" aria-hidden="true">{app.matchCount.toLocaleString()}</span>
    {/if}
    {#if app.query}
      <button class="search-clear" type="button" onclick={clear} aria-label="Clear search" title="Clear">
        <!-- SF Symbol "xmark.circle.fill": white glyph knocked out of a grey disc. -->
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
          <circle cx="10" cy="10" r="9" fill="currentColor" />
          <path d="M7 7l6 6M13 7l-6 6" fill="none" stroke="var(--on-disc)" stroke-width="1.8" stroke-linecap="round" />
        </svg>
      </button>
    {/if}
  </label>
  <!-- Always there, or a screen reader misses the first count. -->
  <span class="sr-only" role="status">
    {#if app.searchText && !app.loading}{app.matchCount || 'No'} {app.matchCount === 1 ? 'restaurant matches' : 'restaurants match'}{/if}
  </span>
  {#if !app.isStandalone}
    <button
      class="offline-button"
      class:downloading={app.offlineState === 'downloading'}
      class:ready={app.offlineState === 'ready'}
      type="button"
      onclick={onInstall}
      title={app.offlineState === 'downloading'
        ? `Saving offline map (${app.downloadPercent}%)`
        : app.offlineState === 'ready'
          ? 'Saved on this device, so it works with no internet. Tap to install.'
          : 'Install, and use it with no internet'}
    >
      {#if !app.online}
        <span class="offline-dot"></span>
        Offline
      {:else if app.offlineState === 'downloading'}
        <!-- The ring fills as the map is saved. -->
        <svg class="offline-icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="6.6" fill="none" stroke="var(--fill-secondary)" stroke-width="2.4" />
          <circle
            class="progress"
            cx="8"
            cy="8"
            r="6.6"
            fill="none"
            stroke="var(--blue)"
            stroke-width="2.4"
            stroke-linecap="round"
            stroke-dasharray={RING}
            stroke-dashoffset={RING * (1 - app.downloadPercent / 100)}
            transform="rotate(-90 8 8)"
          />
        </svg>
        <span class="percent">{app.downloadPercent}%</span>
      {:else if app.offlineState === 'ready'}
        Saved
        <!-- Centred in its box and sized in em, so the tick sits on the label's
             optical centre and carries the same stroke weight as the text. -->
        <svg class="offline-icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3.2 8.9l3.3 3.4L12.8 4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      {:else}
        {@render arrow()}
        Install
      {/if}
    </button>
  {:else if app.online && updates === 'allow'}
    <button class="offline-button" type="button" onclick={() => allowAppUpdates()} title="Let this app update itself">
      {@render arrow()}
      Auto-update
    </button>
  {:else if app.online && updates === 'newer' && installsUpdates()}
    <button
      class="offline-button"
      type="button"
      onclick={update}
      disabled={updating === 'working'}
      title={updating === 'failed' ? 'That did not work' : 'Install the newer version of this app. It closes, so open it again after'}
    >
      {@render arrow()}
      <span role="status">{updating === 'working' ? 'Updating…' : updating === 'failed' ? 'Try again' : 'Update'}</span>
    </button>
  {:else if app.online && updates === 'newer'}
    <a class="offline-button" href={newerAppLink(location)} title="There is a newer version of this app">
      {@render arrow()}
      Update
    </a>
  {/if}
</div>

<style>
  /* Flex, not grid: the offline chip is absent in the installed app, and an
     empty grid track still reserves its gap — which left the chip 8px short of
     the right edge the zoom/locate stack lines up on. */
  .topbar {
    position: absolute;
    top: max(12px, env(safe-area-inset-top));
    left: 12px;
    right: 12px;
    display: flex;
    align-items: center;
    gap: 8px;
    z-index: 10;
    pointer-events: none;
  }

  .search,
  .offline-button {
    pointer-events: auto;
  }

  /* Fixed height (not padding-derived) so the capsule always matches the buttons
     beside it, whatever the field holds. */
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1 1 auto;
    min-width: 0;
    height: var(--control-h);
    max-width: 560px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--r-full);
    background: var(--glass);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-1);
    transition: box-shadow 160ms ease;
  }

  /* The ring goes on the capsule; the field inside it has no edge of its own. */
  .search:focus-within {
    box-shadow: 0 0 0 2px var(--focus), var(--elev-1);
  }

  .search-glyph {
    flex: 0 0 auto;
    color: var(--label-secondary);
  }

  .search input {
    flex: 1 1 auto;
    width: 100%;
    min-width: 0;
    border: 0;
    outline: 0;
    padding: 0;
    background: transparent;
    color: var(--label);
    font-size: 17px; /* iOS body; also prevents iOS focus zoom */
    line-height: 1.2;
    text-overflow: ellipsis;
  }

  .search input::placeholder {
    color: var(--label-secondary);
    opacity: 1;
  }

  .search-count {
    flex: 0 0 auto;
    min-width: 26px;
    padding: 3px 7px;
    border-radius: var(--r-full);
    color: var(--label-secondary);
    background: var(--fill-secondary);
    text-align: center;
    font-size: 12px;
    font-weight: var(--control-weight);
    line-height: 1.25;
    font-variant-numeric: tabular-nums;
  }

  .search-clear {
    position: relative;
    flex: 0 0 auto;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--disc);
    cursor: pointer;
  }

  /* A finger-sized target round the small disc. */
  .search-clear::after {
    content: '';
    position: absolute;
    inset: -13px -14px -13px -8px;
  }

  .search-clear:hover {
    color: var(--disc-hover);
  }

  .offline-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    gap: 7px;
    height: var(--control-h);
    padding: 0 16px;
    border: 0;
    background: var(--glass);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-1);
    cursor: pointer;
    border-radius: var(--r-full);
    font-size: var(--control-font);
    font-weight: var(--control-weight);
    /* Line box = font size, so the dot and tick centre on the label's glyphs. */
    line-height: 1;
    white-space: nowrap;
    text-decoration: none;
  }

  /* Once the search capsule hits its max width, the chip stays pinned to the
     right edge rather than trailing the field. */
  .offline-button {
    min-width: 96px;
    margin-left: auto;
    color: var(--label);
  }

  .offline-button.ready .offline-icon {
    color: var(--green-text);
  }

  .percent {
    min-width: 2.4em;
    font-variant-numeric: tabular-nums;
  }

  .progress {
    transition: stroke-dashoffset 300ms ease;
  }

  .offline-dot {
    flex: 0 0 auto;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--orange);
  }

  .offline-icon {
    flex: 0 0 auto;
    width: 1em;
    height: 1em;
  }

  @media (max-width: 820px) {
    .offline-button {
      min-width: 88px;
      padding: 0 12px;
    }
  }

  /* The smallest phones: just enough for the whole prompt. */
  @media (max-width: 350px) {
    .search input::placeholder {
      font-size: 14px;
    }

    .search {
      padding: 0 12px;
    }

    .offline-button {
      min-width: 76px;
      gap: 5px;
    }
  }
</style>
