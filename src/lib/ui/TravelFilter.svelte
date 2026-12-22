<script>
  /** "How far can I get?": a round button beside the opening filter, which while on shows
   *  the time and how much of the longest it is. It opens a dial in place of the row: a
   *  strip of minutes pulled past a needle, and along it a line of how many places you
   *  can get to in that long (reachCurve.js). It is a scroller, so a flick carries on and
   *  it comes to rest on a mark. The last mark is no limit at all: the filter off. */
  import { tick } from 'svelte';
  import { WITHIN_MAX, WITHIN_MIN, WITHIN_STEP } from '../constants.js';
  import { reachCurve } from '../reachCurve.js';

  let { app, onLocate } = $props();

  let rootEl;
  let buttonEl;

  function toggle() {
    if (app.reachOpen) return close();
    app.withinOn = true;
    app.reachOpen = true;
    if (!app.origin) onLocate();
  }

  async function close() {
    app.reachOpen = false;
    await tick(); // the button is away while this is open
    buttonEl?.focus({ preventScroll: true });
  }

  function turnOff() {
    app.withinOn = false;
    close();
  }

  // Nothing to measure from: the map has said why, so there is nothing to leave on.
  $effect(() => {
    if (!app.withinOn || app.origin || !app.locationStatus || app.locationStatus === 'Locating') return;
    app.withinOn = false;
    app.reachOpen = false;
  });

  function onFocusOut(event) {
    if (event.relatedTarget && !rootEl.contains(event.relatedTarget)) app.reachOpen = false;
  }

  $effect(() => {
    if (!app.reachOpen) return;
    const onPointerDown = (event) => {
      if (!rootEl || rootEl.contains(event.target)) return;
      app.reachOpen = false;
      app.menuClosedAt = performance.now();
    };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation(); // one Escape per layer
      close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  });

  const count = $derived(app.withinOn ? app.countWithin(app.withinMinutes) : (app.minutesAway?.length ?? null));

  const GAP = 24; // px between marks
  const TICKS = Array.from({ length: (WITHIN_MAX - WITHIN_MIN) / WITHIN_STEP + 1 }, (_, i) => WITHIN_MIN + i * WITHIN_STEP);
  const at = (minutes) => ((minutes - WITHIN_MIN) / WITHIN_STEP) * GAP;
  // Twice as far on as the others: a pull of its own, not one mark too many.
  const ANYWHERE = WITHIN_MAX + 2 * WITHIN_STEP;
  const STOPS = [...TICKS, ANYWHERE];
  const stop = $derived(app.withinOn ? app.withinMinutes : ANYWHERE);
  const nearest = (left) => STOPS.reduce((a, b) => (Math.abs(at(b) - left) < Math.abs(at(a) - left) ? b : a));

  // The line is drawn past both ends of the marks, as far as the strip can be pulled.
  const FROM = 0;
  const TO = 140;
  const PX = GAP / WITHIN_STEP; // per minute
  const TIMES = Array.from({ length: WITHIN_MAX / WITHIN_STEP + 1 }, (_, i) => i * WITHIN_STEP);
  const counts = $derived.by(() => {
    const counts = TIMES.map(() => 0);
    for (const minutes of app.minutesAway ?? []) {
      const i = Math.max(0, Math.ceil(minutes / WITHIN_STEP));
      if (i < counts.length) counts[i] += 1;
    }
    for (let i = 1; i < counts.length; i += 1) counts[i] += counts[i - 1];
    return counts;
  });
  const curve = $derived(reachCurve(TIMES, counts, ANYWHERE, TO));
  const NUMBERED = TICKS.filter((minutes) => minutes % 15 === 0);

  // Where the needle is, to the pixel: between marks too, or the line would jump.
  let pulled = $state(0);
  const needle = $derived(Math.max(FROM, Math.min(TO, WITHIN_MIN + pulled / PX)));
  const height = $derived(curve.heightAt(needle));

  let ruler = $state.raw(null);
  let drag = $state.raw(null);
  let dragged = false;

  function start(node) {
    const { withinMinutes } = app;
    node.scrollLeft = pulled = at(withinMinutes);
    return {
      // Pulled off the end, it passed 90 on the way: next time, start where this did.
      destroy() {
        if (!app.withinOn) app.withinMinutes = withinMinutes;
      }
    };
  }

  function read() {
    pulled = ruler.scrollLeft;
    const now = nearest(pulled);
    if (now === stop) return;
    if (now !== ANYWHERE) app.withinMinutes = now;
    app.withinOn = now !== ANYWHERE;
  }

  function goTo(to) {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    ruler.scrollTo({ left: at(to), behavior: still ? 'auto' : 'smooth' });
  }

  // A finger scrolls it by itself; a mouse needs telling.
  function down(event) {
    if (event.pointerType !== 'mouse' || event.button) return;
    dragged = false;
    drag = { x: event.clientX, left: ruler.scrollLeft, moved: false };
    ruler.setPointerCapture(event.pointerId);
  }

  function move(event) {
    if (!drag) return;
    const by = event.clientX - drag.x;
    if (Math.abs(by) > 3) drag.moved = true;
    if (drag.moved) ruler.scrollLeft = drag.left - by;
  }

  function up() {
    if (!drag) return;
    dragged = drag.moved;
    drag = null;
    if (dragged) goTo(stop);
  }

  // A press on a mark, by finger or mouse, brings it to the needle.
  function press(event) {
    if (dragged) return (dragged = false);
    const box = ruler.getBoundingClientRect();
    goTo(nearest(ruler.scrollLeft + event.clientX - box.left - box.width / 2));
  }

  function key(event) {
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    if (!by) return;
    event.preventDefault();
    goTo(STOPS[Math.max(0, Math.min(STOPS.length - 1, STOPS.indexOf(stop) + by))]);
  }
</script>

<div class="travel-filter" bind:this={rootEl} onfocusout={onFocusOut}>
  <button
    bind:this={buttonEl}
    class="round"
    class:active={app.withinOn}
    class:away={app.reachOpen}
    type="button"
    aria-label={app.withinOn ? `Within ${app.withinMinutes} minutes of you` : 'Places within a travel time'}
    aria-expanded={app.reachOpen}
    aria-controls="travel-filter-dial"
    title="Places within a travel time"
    onclick={toggle}
  >
    {#if app.withinOn}
      <svg class="ring" viewBox="0 0 44 44" aria-hidden="true">
        <circle cx="22" cy="22" r="19.5" pathLength={WITHIN_MAX} stroke-dasharray={`${app.withinMinutes} ${WITHIN_MAX}`} />
      </svg>
      <span class="number">{app.withinMinutes}<small>min</small></span>
    {:else}
      <!-- You, and more the further you go. -->
      <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true">
        <path d="M3.4 19.4C10.5 19 9.6 7.6 17 6.2" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" />
        <circle cx="18.6" cy="5.9" r="3.1" fill="currentColor" />
      </svg>
    {/if}
  </button>

  {#if app.reachOpen}
    <div class="pane" id="travel-filter-dial" role="group" aria-label="Travel time">
      <div class="head">
        <span class="count">{count === null ? (app.origin ? 'Working out…' : 'Finding you…') : `${count.toLocaleString()} ${count === 1 ? 'place' : 'places'}`}</span>
        <strong>{app.withinOn ? `${app.withinMinutes} min` : 'Anywhere'}</strong>
        <button type="button" onclick={app.withinOn ? turnOff : close}>{app.withinOn ? 'Turn off' : 'Done'}</button>
      </div>
      <div class="window">
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div
          class="ruler"
          class:dragging={drag}
          bind:this={ruler}
          use:start
          role="slider"
          tabindex="0"
          aria-label="Travel time"
          aria-valuemin={WITHIN_MIN}
          aria-valuemax={ANYWHERE}
          aria-valuenow={stop}
          aria-valuetext={app.withinOn ? `${app.withinMinutes} minutes` : 'Anywhere'}
          onscroll={read}
          onpointerdown={down}
          onpointermove={move}
          onpointerup={up}
          onclick={press}
          onpointercancel={() => (drag = null)}
          onkeydown={key}
        >
          <div class="marks">
            <div class="plot" aria-hidden="true" style={`left: calc(var(--half) - ${(WITHIN_MIN - FROM) * PX}px); width: ${(TO - FROM) * PX}px; --across: ${(needle - FROM) * PX}px; --start: ${(curve.start - FROM) * PX}px`}>
              {#each ['rest', 'reached'] as part}
                <svg class={part} class:all={!app.withinOn} viewBox={`${FROM} 0 ${TO - FROM} 100`} preserveAspectRatio="none">
                  <path class="under" d={`${curve.path}V100H${FROM}Z`} />
                  <path class="line" d={curve.path} />
                </svg>
              {/each}
              {#each NUMBERED as minutes}
                <!-- The one at the needle would be under its dot, and is in the corner. -->
                <b
                  class:near={Math.abs(minutes - needle) < 6}
                  class:none={!counts[minutes / WITHIN_STEP]}
                  style={`left: ${(minutes - FROM) * PX}px; bottom: ${curve.heightAt(minutes) * 100}%`}
                >{app.minutesAway ? counts[minutes / WITHIN_STEP].toLocaleString() : ''}</b>
              {/each}
            </div>
            {#each TICKS as minutes}
              <span class="mark" class:major={minutes % 15 === 0} class:past={minutes <= stop}>
                {#if minutes % 15 === 0}<em>{minutes}</em>{/if}
              </span>
            {/each}
            <span class="mark major last" class:past={!app.withinOn}><em>Any</em></span>
          </div>
        </div>
        <span class="needle" class:none={count === 0} aria-hidden="true" style={`--height: ${height}`}><i></i></span>
      </div>
    </div>
  {/if}
</div>

<style>
  .travel-filter {
    pointer-events: auto;
  }

  .round {
    position: relative;
    display: grid;
    place-items: center;
    width: var(--control-h-sm);
    height: var(--control-h-sm);
    padding: 0;
    border: 0;
    border-radius: 50%;
    color: var(--label);
    background: var(--glass);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-1);
    cursor: pointer;
  }

  .round.active {
    color: var(--blue-text);
  }

  .round.away {
    visibility: hidden;
  }

  .ring {
    position: absolute;
    inset: 0;
    transform: rotate(-90deg);
  }

  .ring circle {
    fill: none;
    stroke: var(--blue);
    stroke-width: 3;
    stroke-linecap: round;
    transition: stroke-dasharray 260ms var(--ease-out);
  }

  .number {
    display: grid;
    justify-items: center;
    font-size: 16px;
    font-weight: 650;
    line-height: 15px;
    font-variant-numeric: tabular-nums;
  }

  .number small {
    font-size: 10px;
    font-weight: 600;
    line-height: 9px;
  }

  /* Over the whole row, whichever button it came from. */
  .pane {
    position: absolute;
    left: 0;
    bottom: 0;
    width: min(380px, calc(100vw - 24px));
    border-radius: 24px;
    background: var(--glass-thick);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-2);
    transform-origin: 145px 100%;
    animation: pop-in 180ms var(--ease-out);
    overflow: hidden;
  }

  .head {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    height: 42px;
    padding: 0 16px;
    font-variant-numeric: tabular-nums;
  }

  .head strong {
    color: var(--blue-text);
    font-size: 19px;
    font-weight: 650;
  }

  .count {
    color: var(--label-secondary);
    font-size: 14px;
    white-space: nowrap;
  }

  .head button {
    justify-self: end;
    height: 42px;
    margin-right: -10px;
    padding: 0 10px;
    border: 0;
    color: var(--blue-text);
    background: transparent;
    font-size: 14px;
    cursor: pointer;
  }

  .window {
    --plot: 76px;
    --half: calc(min(380px, 100vw - 24px) / 2);
    position: relative;
  }

  .ruler {
    height: 122px;
    overflow: auto hidden;
    overscroll-behavior: contain;
    scroll-snap-type: x mandatory;
    scrollbar-width: none;
    touch-action: pan-x;
    cursor: grab;
    /* The ends fade, so it reads as a strip that carries on. */
    -webkit-mask-image: linear-gradient(to right, transparent, #000 22%, #000 78%, transparent);
    mask-image: linear-gradient(to right, transparent, #000 22%, #000 78%, transparent);
  }

  .ruler::-webkit-scrollbar {
    display: none;
  }

  .ruler.dragging {
    scroll-snap-type: none;
    cursor: grabbing;
  }

  /* Its ends are faded, and would fade a ring: the dot wears it. */
  .ruler:focus-visible {
    outline: none;
  }

  .ruler:focus-visible + .needle i {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }

  .marks {
    display: flex;
    width: max-content;
    position: relative;
    padding: 0 calc(var(--half) - 12px);
    user-select: none;
    -webkit-user-select: none;
  }

  .mark {
    position: relative;
    flex: 0 0 24px;
    height: 122px;
    scroll-snap-align: center;
  }

  .mark::before {
    content: '';
    position: absolute;
    left: 11px;
    top: 89px;
    width: 2px;
    height: 7px;
    border-radius: 1px;
    background: var(--label-tertiary);
  }

  .mark.major::before {
    height: 12px;
    background: var(--label-secondary);
  }

  .mark.past::before {
    background: var(--blue);
  }

  .mark.last {
    margin-left: 24px;
  }

  em {
    position: absolute;
    left: 50%;
    bottom: 6px;
    transform: translateX(-50%);
    color: var(--label-secondary);
    font-size: 12px;
    font-style: normal;
    font-variant-numeric: tabular-nums;
  }

  .plot {
    position: absolute;
    top: 8px;
    height: var(--plot);
    pointer-events: none;
  }

  /* The ground, all the way along; the line leaves it where the places start. */
  .plot::before {
    content: '';
    position: absolute;
    inset: auto -200px 0;
    height: 1.5px;
    background: var(--label-tertiary);
  }

  .plot b {
    position: absolute;
    margin-bottom: 5px;
    transform: translateX(-50%);
    color: var(--label);
    font-size: 11px;
    font-weight: 600;
    line-height: 13px;
    font-variant-numeric: tabular-nums;
    transition: opacity 140ms ease;
  }

  .plot b.none {
    color: var(--label-secondary);
    font-weight: 500;
  }

  .plot b.near {
    opacity: 0;
  }

  .plot svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
  }

  .line {
    fill: none;
    stroke: var(--label-tertiary);
    stroke-width: 2.5;
    stroke-linejoin: round;
    vector-effect: non-scaling-stroke;
  }

  .under {
    fill: var(--fill-tertiary);
  }

  /* The same again in blue, as far as the needle. */
  .reached {
    clip-path: inset(-4px calc(100% - var(--across)) 0 var(--start));
  }

  .reached .line {
    stroke: var(--blue);
    stroke-width: 3;
  }

  .reached .under {
    fill: var(--blue-tint);
  }

  /* No limit: all of it. */
  .reached.all {
    clip-path: inset(-4px 0 0 var(--start));
  }

  .rest {
    clip-path: inset(-4px 0 0 max(var(--across), var(--start)));
  }

  /* From the line down to the marks. */
  .needle {
    position: absolute;
    left: calc(50% - 1px);
    top: calc(8px + var(--plot) * (1 - var(--height)));
    width: 2px;
    height: calc(var(--plot) * var(--height) + 17px);
    border-radius: 1px;
    background: var(--blue);
    pointer-events: none;
  }

  /* Nowhere to go in that long. */
  .needle.none,
  .needle.none i {
    background: #8e8e93;
  }

  .needle i {
    position: absolute;
    left: -7px;
    top: -8px;
    width: 16px;
    height: 16px;
    border: 3px solid #fff;
    border-radius: 50%;
    background: var(--blue);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
  }
</style>
