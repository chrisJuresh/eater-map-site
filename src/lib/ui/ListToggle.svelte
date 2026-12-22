<script>
  /** Everything, or only the Eater 38: a small switch beside the opening filter. */
  import { inEater38 } from '../data.js';

  let { app, onShowAll } = $props();

  function toggle() {
    const somewhereElse = !app.inView.some(inEater38);
    app.eater38 = !app.eater38;
    app.notice = null;
    if (!app.eater38) return;
    // All of them are in London, so from anywhere else the map goes empty.
    app.notify('Eater’s 38 best restaurants in London', somewhereElse ? { label: 'Show them', run: onShowAll } : null);
  }
</script>

<button type="button" class:active={app.eater38} aria-pressed={app.eater38} title="Only Eater’s 38 best restaurants in London" onclick={toggle}>
  Eater 38
  {#if app.eater38}
    <svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true">
      <path d="M5 5l14 14M19 5L5 19" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" />
    </svg>
  {/if}
</button>

<style>
  /* Shorter than its neighbour and in grey: an extra, not one of the main controls. */
  button {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 12px;
    border: 0;
    border-radius: var(--r-full);
    color: var(--label-secondary);
    background: var(--glass);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-1);
    font-size: 13px;
    font-weight: 500;
    line-height: 1;
    white-space: nowrap;
    pointer-events: auto;
    cursor: pointer;
  }

  /* Still a full-sized target for a finger. */
  button::after {
    content: '';
    position: absolute;
    inset: -7px -4px;
  }

  button.active {
    color: var(--blue-text);
    font-weight: var(--control-weight);
  }
</style>
