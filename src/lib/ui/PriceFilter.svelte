<script>
  import { PRICES } from '../constants.js';

  /** Segmented price filter, in the filters row at the bottom left of the map. */
  let { app } = $props();

  // Not every place has a price, so a price can empty the map. Say how many it leaves.
  function choose(price) {
    app.priceFilter = price;
    if (price === 'all') {
      app.notice = null;
      return;
    }
    const count = app.matchCount;
    app.notify(`${count === 0 ? 'No' : count.toLocaleString()} ${count === 1 ? 'restaurant' : 'restaurants'} marked ${price}`, {
      label: 'Show all',
      run: () => (app.priceFilter = 'all')
    });
  }
</script>

<div class="price-controls" role="group" aria-label="Price filter">
  {#each PRICES as price}
    <button
      type="button"
      class:active={app.priceFilter === price}
      aria-pressed={app.priceFilter === price}
      onclick={() => choose(price)}
      aria-label={price === 'all' ? 'Every price' : `Price ${price.length} of 4`}
    >
      {price === 'all' ? 'All' : price}
    </button>
  {/each}
</div>

<style>
  /* iOS segmented control: a glass track holding a white "thumb" capsule. */
  .price-controls {
    pointer-events: auto;
    display: flex;
    gap: 2px;
    /* Height on the shell (buttons stretch inside) so the bar is the same 44px
       as the roadmap button across the row. */
    height: var(--control-h-sm);
    padding: 3px;
    border: 0;
    border-radius: var(--r-full);
    background: var(--glass);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-1);
  }

  .price-controls button {
    position: relative;
    min-width: 44px;
    height: 100%;
    border: 0;
    border-radius: var(--r-full);
    padding: 0 10px;
    font-size: var(--control-font);
    font-weight: 400;
    line-height: 1;
    color: var(--label);
    background: transparent;
    cursor: pointer;
    transition: background-color 180ms ease, box-shadow 180ms ease;
  }

  /* The track is 44px tall and the segments 38, so they take the rest as well. */
  .price-controls button::after {
    content: '';
    position: absolute;
    inset: -3px 0;
  }

  .price-controls button.active {
    color: var(--label);
    font-weight: var(--control-weight);
    background: var(--thumb);
    box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.04), 0 3px 8px rgba(0, 0, 0, 0.12);
  }

  /* Pressing a segment dims the label, not the thumb (iOS behaviour). */
  .price-controls button:active {
    opacity: 1;
    color: var(--label-secondary);
  }

  @media (max-width: 820px) {
    .price-controls {
      overflow-x: auto;
      max-width: calc(100vw - 24px);
      scrollbar-width: none;
    }

    .price-controls::-webkit-scrollbar {
      display: none;
    }
  }

  /* The smallest phones: the five share what the Roadmap button leaves. */
  @media (max-width: 374px) {
    .price-controls {
      width: calc(100vw - 24px - 84px - 8px);
    }

    .price-controls button {
      flex: 1 1 0;
      min-width: 0;
      padding: 0;
      font-size: 14px;
    }
  }
</style>
