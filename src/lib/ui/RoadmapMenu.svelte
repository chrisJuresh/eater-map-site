<script>
  import { ROADMAP_ITEMS } from '../constants.js';

  /** Planned-features menu, bottom-right; closes on outside click / Escape. */
  let { app } = $props();

  let open = $state(false);
  let rootEl;
  let buttonEl;

  $effect(() => {
    if (!open) return;
    const onPointerDown = (event) => {
      if (!rootEl || rootEl.contains(event.target)) return;
      open = false;
      app.menuClosedAt = performance.now();
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        open = false;
        // One Escape per layer: don't let the page-level handler also close
        // the details panel underneath.
        event.stopPropagation();
        buttonEl?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  });
</script>

<div class="roadmap-menu" class:open bind:this={rootEl} onfocusout={(event) => event.relatedTarget && !rootEl.contains(event.relatedTarget) && (open = false)}>
  <button bind:this={buttonEl} type="button" class:open aria-expanded={open} aria-controls="roadmap-list" onclick={() => (open = !open)}>Roadmap</button>
  {#if open}
    <div class="list" id="roadmap-list">
      <h2 id="roadmap-title">Planned next</h2>
      <ul aria-labelledby="roadmap-title">
        {#each ROADMAP_ITEMS as item}
          <li>{item}</li>
        {/each}
      </ul>
    </div>
  {/if}
</div>

<style>
  .roadmap-menu {
    position: absolute;
    right: 12px;
    bottom: max(12px, env(safe-area-inset-bottom));
    min-width: 96px;
    z-index: 9;
    color: var(--label);
  }

  /* Open, it is over the filters across the row, not under them. */
  .roadmap-menu.open {
    z-index: 13;
  }

  .roadmap-menu > button {
    display: grid;
    width: 100%;
    height: var(--control-h-sm);
    place-items: center;
    padding: 0 16px;
    border: 0;
    border-radius: var(--r-full);
    background: var(--glass);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-1);
    cursor: pointer;
    font-size: var(--control-font);
    font-weight: var(--control-weight);
    line-height: 1;
    color: var(--label);
  }

  .roadmap-menu > button.open {
    color: var(--blue-text);
  }

  /* iOS context menu: thick glass, hairline-separated rows, 14px corners. */
  .list {
    position: absolute;
    right: 0;
    bottom: calc(var(--control-h-sm) + 10px);
    width: min(320px, calc(100vw - 24px));
    max-height: min(55vh, 430px);
    overflow: auto;
    border: 0;
    border-radius: var(--r-menu);
    background: var(--glass-thick);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-2);
    transform-origin: calc(100% - 48px) 100%;
    animation: pop-in 180ms var(--ease-out);
  }

  h2 {
    margin: 0;
    padding: 12px 14px 4px;
    color: var(--label-secondary);
    font-size: 13px;
    font-weight: var(--control-weight);
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .roadmap-menu li {
    padding: 11px 14px;
    border-bottom: 0.5px solid var(--separator);
    font-size: 15px;
    line-height: 1.3;
  }

  .roadmap-menu li:last-child {
    border-bottom: 0;
  }

  @media (max-width: 820px) {
    .roadmap-menu {
      min-width: 84px;
    }

    .roadmap-menu > button {
      padding: 0 12px;
    }
  }
</style>
