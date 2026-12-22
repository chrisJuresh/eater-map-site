<script>
  /** Everything, or only the Eater 38: a round button beside the opening filter, which
   *  opens out to say what it is showing while it is on. */
  import { inEater38 } from '../data.js';

  let { app, onMap, onShowAll } = $props();

  function toggle() {
    app.eater38 = !app.eater38;
    app.notice = null;
    if (!app.eater38) return;
    // All of them are in London, so from anywhere else the map goes empty. Asked of the
    // map, since the list of what is in view can be a moment behind.
    const listed = app.restaurants.filter(inEater38);
    const somewhereElse = listed.length > 0 && !listed.some(onMap);
    app.notify('Eater’s 38 best restaurants in London', somewhereElse ? { label: 'Show them', run: onShowAll } : null);
  }
</script>

<button type="button" class:active={app.eater38} class:crowded={app.withinOn} aria-label="Eater 38" aria-pressed={app.eater38} title="Eater’s 38 best restaurants in London" onclick={toggle}>
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
    <path d="M12 3.4l2.65 5.37 5.93.86-4.29 4.18 1.01 5.9L12 16.92l-5.3 2.79 1.01-5.9-4.29-4.18 5.93-.86z" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
  </svg>
  <span class="label"><span>Eater 38</span></span>
</button>

<style>
  /* Off, a circle like the map's other buttons. On, the label's column opens and it is
     the twin of the pill beside it. */
  button {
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
    pointer-events: auto;
    cursor: pointer;
    transition: grid-template-columns 260ms var(--ease-out), opacity 120ms ease, color 160ms ease;
  }

  button.active {
    grid-template-columns: 20px 1fr;
    color: var(--blue-text);
  }

  svg path {
    fill: transparent;
    transition: fill 160ms ease;
  }

  .active svg path {
    fill: currentColor;
  }

  .label {
    min-width: 0;
    overflow: hidden;
    opacity: 0;
    transition: opacity 180ms ease;
  }

  .active .label {
    opacity: 1;
  }

  /* On the words, not their column: padding would keep it open. */
  .label span {
    padding: 0 4px 0 7px;
  }

  /* No room for both names on a phone: the filled star says it. */
  @media (max-width: 430px) {
    button.active.crowded {
      grid-template-columns: 20px 0fr;
    }

    .crowded .label {
      opacity: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    button,
    .label {
      transition: none;
    }
  }
</style>
