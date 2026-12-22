<script>
  /** Map credit, bottom-right. OpenStreetMap's licence wants it seen on the map,
   *  so it opens in full once the map is up, then folds to an info button that
   *  brings it back. */
  const SHOW_MS = 5000;

  let { app } = $props();

  let open = $state(true);
  // Opened by a tap, so it stays until dismissed rather than timing out.
  let reopened = $state(false);
  let rootEl;

  function toggle() {
    open = !open;
    reopened = open;
  }

  // The first showing: a plain timer, counted from when the map is there to credit.
  $effect(() => {
    if (!open || reopened || app.loading) return;
    let timer;
    const fold = () => {
      // Never fold a link out from under the pointer or the keyboard.
      if (rootEl?.matches(':hover, :focus-within')) timer = setTimeout(fold, 1000);
      else open = false;
    };
    timer = setTimeout(fold, SHOW_MS);
    return () => clearTimeout(timer);
  });

  // Reopened: closes on outside click / Escape, like the other menus.
  $effect(() => {
    if (!open || !reopened) return;
    const onPointerDown = (event) => {
      if (!rootEl || rootEl.contains(event.target)) return;
      open = false;
      app.menuClosedAt = performance.now();
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        open = false;
        // One Escape per layer, as in RoadmapMenu.
        event.stopPropagation();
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

<div class="credit" class:open bind:this={rootEl}>
  <div class="links">
    <a href="https://protomaps.com" target="_blank" rel="noreferrer">Protomaps</a>
    <span aria-hidden="true">·</span>
    <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>
  </div>
  <button type="button" onclick={toggle} aria-label="Map credits" aria-expanded={open} title="Map credits">
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.8" />
      <path d="M12 11v5.6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
      <circle cx="12" cy="7.5" r="1.35" fill="currentColor" />
    </svg>
  </button>
</div>

<style>
  /* A 22px glass pill centred against the bottom control row (price / roadmap).
     Folded, the links' column closes and leaves a 22px disc. */
  .credit {
    position: absolute;
    right: 130px;
    bottom: calc(max(12px, env(safe-area-inset-bottom)) + (var(--control-h-sm) - 22px) / 2);
    z-index: 8;
    display: grid;
    grid-template-columns: 0fr 22px;
    height: 22px;
    border-radius: var(--r-full);
    /* Thick, for 11px words that may lie along a bright road. */
    background: var(--glass-thick);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim);
    font-size: 11px;
    transition: grid-template-columns 260ms var(--ease-out);
  }

  .credit.open {
    grid-template-columns: 1fr 22px;
  }

  /* Hidden, not just clipped, so folded links are out of the tab order. */
  .links {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    opacity: 0;
    visibility: hidden;
    transition: opacity 180ms ease, visibility 0s 260ms;
  }

  .credit.open .links {
    opacity: 1;
    visibility: visible;
    transition: opacity 180ms ease, visibility 0s;
  }

  /* On the link, not the box: padding would keep the folded column open. */
  .links a:first-child {
    margin-left: 9px;
  }

  .links a {
    padding: 4px 0;
    color: var(--label-secondary);
    text-decoration: none;
  }

  .links a:focus-visible {
    outline-offset: -5px;
  }

  .links a:hover {
    text-decoration: underline;
  }

  button {
    position: relative;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: var(--r-full);
    color: var(--label-secondary);
    background: transparent;
    cursor: pointer;
  }

  /* A finger-sized target round the small disc. It reaches up and right, away
     from the links; the controls below stack above it and keep their own taps. */
  button::after {
    content: '';
    position: absolute;
    inset: -14px -12px -8px 0;
  }

  .credit:not(.open) button::after {
    left: -10px;
  }

  /* No room beside the filters: sit one gap above the bottom row. Also beside the
     list on a small tablet or a phone on its side, where the pills hid the credit. */
  @media (max-width: 1140px) {
    .credit {
      right: 12px;
      bottom: calc(max(12px, env(safe-area-inset-bottom)) + var(--control-h-sm) + 6px);
    }
  }
</style>
