<script>
  /** "Open when?": a pill beside the price filter, and the menu it opens. */
  import { laterTime, londonInput, londonTime, whenText } from '../opening.js';

  let { app } = $props();

  let open = $state(false);
  let rootEl;
  let pillEl;

  const label = $derived(
    app.when === 'now' ? 'Open now' : app.when === 'any' ? 'Any time' : `Open ${whenText(app.plannedAt, app.now)}`
  );
  const shown = $derived(app.hideClosed ? 'hidden' : 'faded');
  const CHOICES = [
    ['now', 'Now'],
    ['later', 'Later'],
    ['any', 'Any time']
  ];

  function choose(when) {
    if (when === 'later' && app.plannedAt < app.now) app.plannedAt = laterTime(app.now);
    app.when = when;
  }

  function pick(event) {
    const time = londonTime(event.currentTarget.value);
    // Emptied, or already past, may only be halfway through being typed.
    if (time && time >= app.now) app.plannedAt = time;
  }

  /** Left at a time that will not do: show the one it kept. */
  function settle(event) {
    event.currentTarget.value = londonInput(app.plannedAt);
  }

  // Tabbed out of: a menu nobody is in should not stay over the map.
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

<div class="open-filter" bind:this={rootEl} onfocusout={onFocusOut}>
  <button bind:this={pillEl} class="pill" class:active={app.when === 'later' || app.hideClosed} type="button" aria-expanded={open} aria-controls="open-filter-menu" onclick={() => (open = !open)}>
    <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
      <circle cx="12" cy="12" r="8.8" fill="none" stroke="currentColor" stroke-width="2.1" />
      <path d="M12 7v5.2l3.4 2" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
    {label}
  </button>

  {#if open}
    <div class="menu" id="open-filter-menu" role="group" aria-label="Opening hours filter">
      <div class="segments">
        {#each CHOICES as [value, text]}
          <button type="button" class:active={app.when === value} aria-pressed={app.when === value} onclick={() => choose(value)}>
            {text}
          </button>
        {/each}
      </div>

      {#if app.when === 'later'}
        <label class="row">
          <span>Eat at</span>
          <input type="datetime-local" value={londonInput(app.plannedAt)} min={londonInput(app.now)} onchange={pick} onblur={settle} />
        </label>
      {/if}

      <label class="row">
        <span>Hide closed places</span>
        <input class="switch" type="checkbox" role="switch" bind:checked={app.hideClosed} />
      </label>

      <p>
        {#if app.when === 'any'}
          Only places that have shut for good, or shut for now, are {shown}.
        {:else if app.when === 'later'}
          Places that are closed then are {shown}.
        {:else if app.origin}
          Places that will be closed by the time you get there are {shown}.
        {:else}
          Closed places are {shown}. Turn on location to allow for your journey too.
        {/if}
      </p>
    </div>
  {/if}
</div>

<style>
  .open-filter {
    position: relative;
    pointer-events: auto;
  }

  .pill {
    display: flex;
    align-items: center;
    gap: 7px;
    height: var(--control-h-sm);
    padding: 0 16px 0 13px;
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
  }

  .pill svg {
    color: var(--label-secondary);
  }

  .pill.active,
  .pill.active svg {
    color: var(--blue-text);
  }

  .menu {
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
    width: min(320px, calc(100vw - 24px));
    padding: 10px 14px 12px;
    border-radius: var(--r-card);
    background: var(--glass-thick);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-2);
    transform-origin: 60px 100%;
    animation: pop-in 180ms var(--ease-out);
  }

  /* The same segmented control as the price filter, inset in the menu. */
  .segments {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    height: 38px;
    margin: 0 -4px 4px;
    padding: 3px;
    border-radius: var(--r-full);
    background: var(--fill-secondary);
  }

  .segments button {
    border: 0;
    border-radius: var(--r-full);
    padding: 0;
    color: var(--label);
    background: transparent;
    position: relative;
    font-size: var(--control-font);
    cursor: pointer;
  }

  .segments button::after {
    content: '';
    position: absolute;
    inset: -6px 0;
  }

  .segments button.active {
    font-weight: var(--control-weight);
    background: var(--thumb);
    box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.04), 0 3px 8px rgba(0, 0, 0, 0.12);
  }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: var(--control-h-sm);
    font-size: var(--control-font);
    white-space: nowrap;
  }

  .row input[type='datetime-local'] {
    min-width: 0;
    height: 34px;
    padding: 0 8px;
    border: 0;
    border-radius: 9px;
    color: var(--blue-text);
    background: var(--fill-secondary);
    font: inherit;
    font-size: 16px; /* any smaller and iOS zooms the page in on focus */
  }

  .switch {
    appearance: none;
    flex: 0 0 auto;
    position: relative;
    width: 51px;
    height: 31px;
    margin: 0;
    border-radius: var(--r-full);
    background: var(--fill-secondary);
    cursor: pointer;
    transition: background 180ms ease;
  }

  .switch::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 27px;
    height: 27px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 3px 8px rgba(0, 0, 0, 0.15), 0 0 0 0.5px rgba(0, 0, 0, 0.04);
    transition: transform 180ms ease;
  }

  .switch:checked {
    background: var(--green);
  }

  .switch:checked::after {
    transform: translateX(20px);
  }

  .menu p {
    margin: 2px 0 0;
    color: var(--label-secondary);
    font-size: 13px;
    line-height: 1.35;
  }

  /* A narrow map beside the list (a phone on its side, a small tablet): open towards
     the middle, or the menu runs off the map's edge. */
  @media (min-width: 821px) and (max-width: 1140px) {
    .menu {
      left: auto;
      right: 0;
      transform-origin: calc(100% - 60px) 100%;
    }
  }
</style>
