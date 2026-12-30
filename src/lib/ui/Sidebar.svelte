<script>
  import { tick } from 'svelte';
  import { DESCRIPTION_VISIBLE_LINES, IN_VIEW_LIST_LIMIT } from '../constants.js';
  import { priceTier } from '../data.js';
  import { orderInView } from '../inViewOrder.js';
  import { buildShareUrl, getCitymapperUrl, getGoogleMapsUrl } from '../links.js';
  import { holidayCaveat, statusText, weekHours } from '../opening.js';
  import JourneyTime from './JourneyTime.svelte';
  import StatusIcon from './StatusIcon.svelte';

  /**
   * Desktop: right panel — restaurant details when selected, otherwise the
   * in-view list. Mobile: bottom-sheet details (list hidden; search covers it).
   */
  let { app, onSelectFromList } = $props();

  // Closing on a phone slides the sheet away, so it keeps what it was showing until
  // it is off the screen.
  const LEAVE_MS = 260;
  let leaveTimer = 0;
  let leaving = $state.raw(null);
  const selected = $derived(app.selected ?? leaving);
  // Its descriptions and links can land while it is open, on the same object.
  const details = $derived.by(() => {
    app.detailed;
    return selected && { ...selected };
  });
  const googleMapsUrl = $derived(details ? getGoogleMapsUrl(details) : '');
  const citymapperUrl = $derived(selected ? getCitymapperUrl(selected, app.userLocation, app.isAndroid) : '');

  // ---- In-view list ------------------------------------------------------------
  // Ordered by inViewOrder.js. A phone never shows the list, so nothing there reads it,
  // and none of this is worked out.
  // MapView publishes what is in view in the frame the map settles. Sorting it and putting
  // the rows on the page waits until that frame has been drawn.
  let settled = $state.raw([]);
  $effect(() => {
    const next = app.inView;
    const timer = setTimeout(() => (settled = next));
    return () => clearTimeout(timer);
  });
  const inViewSorted = $derived(orderInView(settled, (r) => app.isFar(r), app.statuses));
  const listItems = $derived(inViewSorted.slice(0, IN_VIEW_LIST_LIMIT));
  const narrowed = $derived(Boolean(app.searchText) || app.eater38);
  const listOverflow = $derived(Math.max(0, inViewSorted.length - IN_VIEW_LIST_LIMIT));

  // ---- Open or closed ------------------------------------------------------------
  const status = $derived(selected ? app.statuses.get(selected) : null);
  const statusLine = $derived(status ? statusText(status) : null);
  // However far it is, but not for a place that has gone.
  const journey = $derived(selected && status?.state !== 'gone' && app.journeysKnown ? app.journeys.get(selected) : null);
  const caveat = $derived(selected && status ? holidayCaveat(selected, status) : '');
  const week = $derived(selected && status?.state !== 'gone' && status?.state !== 'paused' ? weekHours(selected, app.now) : []);
  const checked = $derived(
    selected?.checked
      ? new Date(selected.checked).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })
      : ''
  );
  let weekOpen = $state(false);

  // ---- Name parts: simplest restaurant name bold, dishes + suffix smaller ------
  const namePre = $derived(selected?.namePre || ''); // "Kifto/Lamb at "
  const nameCore = $derived(selected?.nameCore || selected?.name || ''); // "Ombra" (bold)
  const namePost = $derived(selected?.namePost || ''); // " Bar & Restaurant"

  // ---- What Google Maps says of it ------------------------------------------------
  const google = $derived(details?.google);
  const price = $derived(selected ? priceTier(selected) : '');

  // ---- Descriptions (already sorted in the data: 38-best first, then longest) ---
  // Google's one line comes after Eater's, and always says whose it is.
  const descriptions = $derived([
    ...(details?.descriptions?.length
      ? details.descriptions
      : details?.description
        ? [{ text: details.description, pageTitle: details.pageTitle, entryUrl: details.entryUrl }]
        : []),
    ...(google?.text ? [{ text: google.text, pageTitle: 'Google Maps', entryUrl: googleMapsUrl, google: true }] : [])
  ]);

  // ---- Action targets — a picker appears when there is more than one -----------
  const guideLinks = $derived.by(() => {
    const out = [];
    const seen = new Set();
    for (const s of details?.sources || []) {
      if (!s.entryUrl || seen.has(s.entryUrl)) continue;
      seen.add(s.entryUrl);
      out.push(s);
    }
    if (!out.length && details?.entryUrl) out.push({ pageTitle: details.pageTitle, entryUrl: details.entryUrl });
    return out;
  });
  const websiteUrls = $derived(
    details?.websiteUrls?.length ? details.websiteUrls : details?.websiteUrl ? [details.websiteUrl] : []
  );
  const phones = $derived(details?.phones?.length ? details.phones : details?.phone ? [details.phone] : []);
  // Named, not bare links: two restaurants in one hotel can share a dot.
  const bookings = $derived(details?.closed === 'permanent' ? [] : details?.bookings || []);
  const guideCount = $derived(guideLinks.length);

  let sheetEl = $state(null);
  let pickerEl = $state(null);
  let openPicker = $state(null); // 'eater' | 'website' | 'book' | null
  let pickerToggle = null;
  function togglePicker(which, event) {
    openPicker = openPicker === which ? null : which;
    pickerToggle = event.currentTarget;
    // Opened from the keyboard, go into it: on the page it comes before its button.
    if (openPicker && event.detail === 0) tick().then(() => pickerEl?.querySelector('a')?.focus());
  }
  const prettyUrl = (u) => String(u || '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');

  // ---- Descriptions scroll (mobile: one bounded scroll for the whole list) ------
  let descriptionsEl = $state(null);
  let descScroll = $state({ more: false, canDown: false, top: 0, height: 100 });
  let measuredId = '';
  const clampPct = (v, min, max) => Math.min(max, Math.max(min, v));

  function measureDescriptions() {
    const el = descriptionsEl;
    if (!el) {
      descScroll = { more: false, canDown: false, top: 0, height: 100 };
      return;
    }
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    const more = maxScroll > 1;
    const thumb = more ? clampPct((el.clientHeight / el.scrollHeight) * 100, 18, 100) : 100;
    descScroll = {
      more,
      canDown: maxScroll - el.scrollTop > 1,
      top: more && maxScroll ? (el.scrollTop / maxScroll) * (100 - thumb) : 0,
      height: thumb
    };
  }

  $effect(() => {
    const id = selected?.id || '';
    if (id !== measuredId) {
      openPicker = null;
      weekOpen = false;
      if (descriptionsEl) descriptionsEl.scrollTop = 0;
      app.sheetExpanded = false;
      measuredId = id;
    }
    descriptions.length;
    app.sheetExpanded;
    measureDescriptions();
  });

  // A picker closes like every other menu: a press elsewhere, or Escape.
  $effect(() => {
    if (!openPicker) return;
    const onPointerDown = (event) => {
      if (pickerEl?.contains(event.target) || event.target.closest?.('.picker-toggle')) return;
      // On a phone it is part of the sheet, not over it: taking it away would move what
      // is being pressed out from under the finger.
      if (app.mobileLayout && sheetEl?.contains(event.target)) return;
      openPicker = null;
      app.menuClosedAt = performance.now();
    };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      openPicker = null;
      pickerToggle?.focus();
      event.stopPropagation(); // one Escape per layer
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  });

  // ---- What the panel was scrolled to ----------------------------------------------
  // One element scrolls for the list and for the details, so each restaurant starts
  // at its top, and closing it returns to the row the list was left at.
  let listScroll = 0;
  let previous = null;
  // Rows of the list out of sight are not laid out. A list just made has no true heights to
  // go by, so to go back to where it was scrolled it is laid out whole, that once.
  let lazy = $state(true);
  $effect.pre(() => {
    const now = app.selected;
    if (now === previous) return;
    const panel = sheetEl;
    const before = previous;
    if (panel && !before) listScroll = panel.scrollTop;
    // What had the focus is about to go, and the keyboard would be sent back to the
    // start of the page: on to the name, or back to the row it came from.
    const held = Boolean(panel?.contains(document.activeElement));
    previous = now;
    // However it was closed, on a phone it slides away.
    clearTimeout(leaveTimer);
    leaving = !now && app.mobileLayout ? before : null;
    if (leaving) leaveTimer = setTimeout(() => (leaving = null), LEAVE_MS);
    if (!now && !app.mobileLayout && listScroll) lazy = false;
    tick().then(() => {
      if (!panel) return;
      // The phone's sheet slides away as it was; the next restaurant starts at its top.
      if (now || !app.mobileLayout) panel.scrollTop = now ? 0 : listScroll;
      // Two frames on, the rows have been laid out and their heights are remembered.
      if (!lazy) requestAnimationFrame(() => requestAnimationFrame(() => (lazy = true)));
      if (!held) return;
      const next = now ? panel.querySelector('.display-name') : before && panel.querySelector(`[data-id="${CSS.escape(before.id)}"]`);
      next?.focus({ preventScroll: true });
    });
  });

  // ---- The sheet, by hand (mobile) ---------------------------------------------------
  // The grabber and the heading drag it: down puts it away, up opens it to read the
  // whole entry without the map. The map is told only of the resting height, so
  // nothing under it moves while a finger is on the sheet.
  // How it stands is in `app.sheetExpanded`: the search field folds it, to show its results.
  // In full, at the top of the entry, a pull down from anywhere on it does the same as
  // one from the heading: there is nothing above to scroll to, so it can mean only that.
  let drag = $state(null); // { by } while a finger is moving it
  let touch = null;

  const canExpand = () => Boolean(sheetEl && (descScroll.more || sheetEl.scrollHeight - sheetEl.clientHeight > 1));

  $effect(() => () => clearTimeout(leaveTimer));

  function onDragStart(event) {
    if (!app.mobileLayout || event.button || event.target.closest('.close-button')) return;
    if (app.sheetExpanded && event.pointerType === 'touch') return; // a pull, below
    touch = { id: event.pointerId, y: event.clientY, at: event.timeStamp, last: event.clientY, speed: null, height: sheetEl.offsetHeight };
  }

  function onDragMove(event) {
    if (!touch || event.pointerId !== touch.id) return;
    const by = event.clientY - touch.y;
    if (!drag) {
      if (Math.abs(by) < 6) return; // still a tap
      // Only now: captured from the start, a tap on a link in the heading is lost.
      event.currentTarget.setPointerCapture(event.pointerId);
      touch.canExpand = !app.sheetExpanded && canExpand();
    }
    clock(touch, event.clientY, event.timeStamp);
    // Upwards with nothing more to show, it gives a little and springs back.
    drag = { by: by < 0 && !touch.canExpand ? -Math.sqrt(-by) : by };
  }

  function onDragEnd(event) {
    if (!touch || event.pointerId !== touch.id) return;
    const held = touch;
    touch = null;
    letGo(held, event.timeStamp, event.type === 'pointercancel');
  }

  function clock(held, y, at) {
    const elapsed = at - held.at;
    if (elapsed > 0) {
      const speed = (y - held.last) / elapsed;
      // Smoothed, but not from a standstill: a short flick was over before it counted as one.
      held.speed = held.speed === null ? speed : 0.6 * speed + 0.4 * held.speed;
    }
    held.at = at;
    held.last = y;
  }

  function letGo({ height, canExpand: growable, speed: latest, at }, now, cancelled) {
    // Held still before letting go is a place chosen, not a flick.
    const speed = now - at > 100 ? 0 : latest;
    if (!drag) return;
    const { by } = drag;
    drag = null;
    if (cancelled) return;
    // From full, folding is a short way to go and easily undone.
    if (by > 0 && (speed > 0.5 || by > (app.sheetExpanded ? 100 : height * 0.3))) {
      if (app.sheetExpanded && by < height * 0.55) app.sheetExpanded = false;
      else app.closeDetails();
    } else if (by < 0 && growable && (speed < -0.4 || by < -60)) {
      app.sheetExpanded = true;
    }
  }

  // Touch events, not pointer ones: only a touchmove can tell the browser not to scroll,
  // and only the first of a gesture, so that one decides whose it is.
  $effect(() => {
    const panel = sheetEl;
    if (!panel || !app.mobileLayout || !app.sheetExpanded) return;
    let pull = null;

    const start = (event) => {
      if (event.touches.length > 1) return cancel(event); // a pinch
      const { clientX: x, clientY: y } = event.touches[0];
      // Within a pixel: a phone can come to rest on a fraction of one.
      pull = panel.scrollTop < 1 ? { x, y, at: event.timeStamp, last: y, speed: null, height: panel.offsetHeight, ours: false } : null;
    };
    const move = (event) => {
      if (!pull) return;
      const { clientX: x, clientY: y } = event.touches[0];
      const by = y - pull.y;
      if (!pull.ours) {
        const across = Math.abs(x - pull.x);
        if (!by && !across) return;
        // Up is a scroll, across is the row of buttons, and selected words have handles to drag.
        if (by <= across || !event.cancelable || !window.getSelection()?.isCollapsed) return void (pull = null);
        pull.ours = true;
      }
      if (event.cancelable) event.preventDefault();
      clock(pull, y, event.timeStamp);
      if (drag || by >= 6) drag = { by: Math.max(0, by) }; // less is still a tap
    };
    const end = (event) => {
      const held = pull;
      pull = null;
      if (held?.ours) letGo(held, event.timeStamp, false);
    };
    const cancel = (event) => {
      const held = pull;
      pull = null;
      if (held?.ours) letGo(held, event.timeStamp, true);
    };

    panel.addEventListener('touchstart', start, { passive: true });
    panel.addEventListener('touchmove', move, { passive: false });
    panel.addEventListener('touchend', end);
    panel.addEventListener('touchcancel', cancel);
    return () => {
      panel.removeEventListener('touchstart', start);
      panel.removeEventListener('touchmove', move);
      panel.removeEventListener('touchend', end);
      panel.removeEventListener('touchcancel', cancel);
      if (pull?.ours) drag = null; // folded some other way with the finger still down
    };
  });

  // Folding cuts the entry short at once, so there is no taller sheet left for a CSS
  // transition to shrink: it jumped. So the edge is taken from where it was, a finger's
  // pull included, to where it comes to rest.
  let folding = $state(false);
  let wasFull = false;
  $effect.pre(() => {
    const folds = wasFull && !app.sheetExpanded && app.mobileLayout && app.selected;
    wasFull = app.sheetExpanded;
    const panel = sheetEl;
    if (!folds || !panel || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const from = window.innerHeight - panel.getBoundingClientRect().top;
    folding = true;
    tick().then(() => {
      for (const animation of panel.getAnimations()) animation.finish(); // straight to rest, to measure it
      const height = (px) => ({ height: `${px}px`, maxHeight: `${px}px` });
      const slide = panel.animate([height(from), height(panel.offsetHeight)], { duration: 320, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' });
      const done = () => (folding = false);
      slide.finished.then(done, done);
    });
  });

  // Down moves the sheet; up lets it grow, which shows more of the entry as it goes.
  const dragStyle = $derived(
    !drag
      ? ''
      : drag.by >= 0
        ? `transform: translateY(${drag.by}px);`
        : app.sheetExpanded
          ? '' // as tall as it goes already
          : `max-height: calc(min(56dvh, 470px) + ${-drag.by}px);`
  );

  // ---- Sheet coverage ------------------------------------------------------------
  // Mobile only: report the top edge of the bottom sheet, so the stations popup
  // can stay above it. Measured from the layout height rather than the rect —
  // the sheet slides in over 320ms and the rect would report a moving edge.
  $effect(() => {
    const panel = sheetEl;
    if (!panel || !app.mobileLayout || !app.selected) {
      app.detailsSheetTop = 0;
      return;
    }
    if (app.sheetExpanded || drag || folding) return; // the resting height is the one that counts
    // Never more than that, or folding it from full would report every height on the way.
    const measure = () => {
      const height = Math.min(panel.offsetHeight, window.innerHeight * 0.56, 470);
      app.detailsSheetTop = Math.max(0, Math.round(window.innerHeight - height));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  });

  // The edge as it moves, for the stations strip: it lies over the sheet's shadow, but
  // the sheet itself has to pass over it. The observer reports every height on the way.
  $effect(() => {
    const panel = sheetEl;
    if (!panel || !app.mobileLayout || !app.selected) {
      app.sheetTopNow = 0;
      return;
    }
    const observer = new ResizeObserver(() => (app.sheetTopNow = Math.round(window.innerHeight - panel.offsetHeight)));
    observer.observe(panel);
    return () => observer.disconnect();
  });

  // ---- Share ---------------------------------------------------------------------
  let shareFeedback = $state(''); // '' | 'Copied ✓' | 'Copy failed'
  let shareTimer = 0;

  function flashShare(text) {
    shareFeedback = text;
    clearTimeout(shareTimer);
    shareTimer = setTimeout(() => (shareFeedback = ''), 1600);
  }

  async function share() {
    if (!selected) return;
    const url = buildShareUrl(location.origin, selected);
    if (navigator.share) {
      try {
        await navigator.share({ title: selected.name, url });
      } catch {
        // user cancelled the share sheet — nothing to do
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      flashShare('Copied ✓');
    } catch {
      // Clipboard API unavailable/denied — legacy textarea fallback.
      try {
        const textarea = document.createElement('textarea');
        textarea.value = url;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const ok = document.execCommand('copy');
        textarea.remove();
        flashShare(ok ? 'Copied ✓' : 'Copy failed');
      } catch {
        flashShare('Copy failed');
      }
    }
  }
</script>

<aside
  class:open={app.selected}
  class:leaving
  class:expanded={app.sheetExpanded}
  class:dragging={drag}
  class="details-panel"
  aria-label={selected ? 'Restaurant details' : 'Restaurants in view'}
  style={dragStyle}
  bind:this={sheetEl}
>
  {#if selected}
    <button class="close-button" type="button" onclick={() => app.closeDetails()} aria-label="Close">
      <!-- SF Symbol "xmark.circle.fill". -->
      <svg viewBox="0 0 30 30" width="30" height="30" aria-hidden="true">
        <circle cx="15" cy="15" r="15" fill="currentColor" />
        <path d="M10.6 10.6l8.8 8.8M19.4 10.6l-8.8 8.8" fill="none" stroke="var(--on-disc)" stroke-width="2.2" stroke-linecap="round" />
      </svg>
    </button>
    <!-- On a phone, the part of the sheet a finger can take hold of. -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="sheet-head" onpointerdown={onDragStart} onpointermove={onDragMove} onpointerup={onDragEnd} onpointercancel={onDragEnd}>
    <button
      class="sheet-grabber"
      type="button"
      aria-label={app.sheetExpanded ? 'Show less' : 'Show more'}
      aria-expanded={app.sheetExpanded}
      onclick={() => (app.sheetExpanded = !app.sheetExpanded && canExpand())}
    ></button>
    {#if guideCount > 1}
      <p class="eyebrow">Featured in {guideCount} Eater guides</p>
    {:else if guideLinks[0]}
      <p class="eyebrow">
        <a href={guideLinks[0].entryUrl} target="_blank" rel="noreferrer">{guideLinks[0].pageTitle}</a>
      </p>
    {/if}
    <h1 class="display-name" tabindex="-1">{#if namePre}<span class="name-affix">{namePre}</span>{/if}<span class="name-core">{nameCore}</span>{#if namePost}<span class="name-affix">{namePost}</span>{/if}</h1>
    <div class="meta-row">
      {#if google?.rating}
        <span class="whole" role="img" aria-label={`Rated ${google.rating.toFixed(1)} out of 5 by ${google.ratings.toLocaleString()} on Google Maps`}
          ><span class="star">★</span> {google.rating.toFixed(1)} ({google.ratings.toLocaleString()})</span
        >
      {/if}
      {#if google?.kind}<span>{google.kind}</span>{/if}
      {#if price}<span>{price}</span>{/if}
      {#if google?.spend}<span class="whole">{google.spend}</span>{/if}
      {#if selected.openFor}<span>{selected.openFor}</span>{/if}
    </div>
    </div>
    {#if selected.nowCalled}
      <p class="renamed">Now called <strong>{selected.nowCalled}</strong>{#if selected.renameNote}<span>{selected.renameNote}</span>{/if}</p>
    {/if}
    {#if statusLine}
      <div class="status {status.state}">
        <div class="now">
        <button type="button" disabled={!week.length} aria-expanded={week.length ? weekOpen : undefined} onclick={() => (weekOpen = !weekOpen)}>
          <strong>{statusLine.lead}</strong>{#if statusLine.rest}<span>{statusLine.rest}</span>{/if}
          {#if week.length}
            <svg class="caret" class:open={weekOpen} viewBox="0 0 12 8" aria-hidden="true">
              <path d="M1.5 2.1L6 6.1l4.5-4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          {/if}
        </button>
        {#if journey}<JourneyTime {journey} />{/if}
        </div>
        {#if selected.mayHaveClosed}<p class="doubt">May have closed: check before you go</p>{/if}
        {#if caveat}<p>{caveat}: hours may differ</p>{/if}
        {#if status.state === 'gone' || status.state === 'paused'}
          <p>
            {#if selected.closedNote}{selected.closedNote}{' '}{/if}{#if selected.closedSource}<a href={selected.closedSource} target="_blank" rel="noreferrer">Source</a>{/if}{#if checked}<span class="checked">Checked {checked}</span>{/if}
          </p>
        {/if}
        {#if weekOpen}
          <dl class="week">
            {#each week as day (day.name)}
              <div class:today={day.today}><dt>{day.name}</dt><dd>{day.text}{#if day.special}<em>Holiday hours</em>{/if}</dd></div>
            {/each}
          </dl>
          {#if selected.hoursFromOsm}
            <p class="checked">Hours from OpenStreetMap, may be out of date</p>
          {:else if checked}
            <p class="checked">Checked {checked}</p>
          {/if}
        {/if}
      </div>
    {/if}
    <p class="address">{selected.address}</p>

    {#if descriptions.length}
      <div
        class:can-scroll-down={descScroll.canDown}
        class:has-more={descScroll.more}
        class="descriptions-shell"
        style={`--description-visible-lines: ${DESCRIPTION_VISIBLE_LINES};`}
      >
        <div class="descriptions" bind:this={descriptionsEl} onscroll={measureDescriptions}>
          {#each descriptions as d, i (d.entryUrl || i)}
            <div class="desc-block">
              <p class="description">{d.text}</p>
              {#if (guideCount > 1 || d.google) && d.entryUrl}
                <a class="desc-source" href={d.entryUrl} target="_blank" rel="noreferrer">{d.pageTitle}</a>
              {/if}
            </div>
          {/each}
        </div>
        {#if descScroll.more}
          <span class="descriptions-scrollbar" aria-hidden="true">
            <span style={`top: ${descScroll.top}%; height: ${descScroll.height}%;`}></span>
          </span>
        {/if}
      </div>
    {/if}

    <dl class="facts">
      {#if selected.bestFor}<div><dt>Best for</dt><dd>{selected.bestFor}</dd></div>{/if}
      {#if selected.mustTryDish}<div><dt>Must try</dt><dd>{selected.mustTryDish}</dd></div>{/if}
      {#if selected.knowBeforeYouGo}<div><dt>Know before you go</dt><dd>{selected.knowBeforeYouGo}</dd></div>{/if}
      {#if selected.outdoorSeating}<div><dt>Outdoor seating</dt><dd>{selected.outdoorSeating}</dd></div>{/if}
      {#if selected.additionalLocationNotes}<div><dt>More locations</dt><dd>{selected.additionalLocationNotes}</dd></div>{/if}
      {#if phones.length}
        <div>
          <dt>{phones.length === 1 ? 'Phone' : 'Phones'}</dt>
          <dd class="phone-list">{#each phones as p, i (p)}{#if i}{', '}{/if}<a href={`tel:${p}`}>{p}</a>{/each}</dd>
        </div>
      {/if}
    </dl>

    {#if openPicker}
      <div class="picker-menu" bind:this={pickerEl}>
        {#if openPicker === 'website'}
          {#each websiteUrls as u (u)}
            <a href={u} target="_blank" rel="noreferrer" onclick={() => (openPicker = null)}>{prettyUrl(u)}</a>
          {/each}
        {:else if openPicker === 'book'}
          {#each bookings as b (b.url)}
            <a href={b.url} target="_blank" rel="noreferrer" onclick={() => (openPicker = null)}>{b.name}</a>
          {/each}
        {:else if openPicker === 'eater'}
          {#each guideLinks as l (l.entryUrl)}
            <a href={l.entryUrl} target="_blank" rel="noreferrer" onclick={() => (openPicker = null)}>{l.pageTitle}</a>
          {/each}
        {/if}
      </div>
    {/if}

    <!-- iOS place-card actions: a tinted glyph disc with its caption beneath. -->
    <div class="actions">
      {#if googleMapsUrl}
        <a class="primary" href={googleMapsUrl} target="_blank" rel="noreferrer" aria-label={`Open ${nameCore} in Google Maps`}>
          <span class="action-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="19" height="19">
              <path d="M21 3L3 10.6l7.6 2.8L13.4 21 21 3z" fill="currentColor" />
            </svg>
          </span>
          <span class="action-label"
            ><span class="action-label-full">Google Maps</span><span class="action-label-short">Google</span></span
          >
        </a>
      {/if}
      {#if bookings.length === 1}
        <a href={bookings[0].url} target="_blank" rel="noreferrer" aria-label={`Book a table at ${nameCore}`}>
          <span class="action-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="19" height="19">
              <rect x="4" y="5.4" width="16" height="14.6" rx="3" fill="none" stroke="currentColor" stroke-width="1.9" />
              <path d="M4.4 10h15.2M8.4 3.2v4M15.6 3.2v4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />
            </svg>
          </span>
          <span class="action-label">Book</span>
        </a>
      {:else if bookings.length > 1}
        <button type="button" class="picker-toggle" class:open={openPicker === 'book'} aria-expanded={openPicker === 'book'} onclick={(event) => togglePicker('book', event)}>
          <span class="action-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="19" height="19">
              <rect x="4" y="5.4" width="16" height="14.6" rx="3" fill="none" stroke="currentColor" stroke-width="1.9" />
              <path d="M4.4 10h15.2M8.4 3.2v4M15.6 3.2v4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />
            </svg>
          </span>
          <span class="action-label"
            >Book<svg class="caret" viewBox="0 0 12 8" aria-hidden="true">
              <path d="M1.5 2.1L6 6.1l4.5-4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
            </svg></span
          >
        </button>
      {/if}
      {#if citymapperUrl}
        <a class="citymapper-action" href={citymapperUrl} aria-label={`Open mobile directions to ${nameCore} in Citymapper`}>
          <span class="action-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="19" height="19">
              <rect x="5.5" y="3.2" width="13" height="14" rx="3.4" fill="none" stroke="currentColor" stroke-width="1.9" />
              <path d="M8.6 12.6h6.8" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />
              <circle cx="9.2" cy="15.2" r="1.05" fill="currentColor" />
              <circle cx="14.8" cy="15.2" r="1.05" fill="currentColor" />
              <path d="M8.6 18.2l-1.4 2.6M15.4 18.2l1.4 2.6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
            </svg>
          </span>
          <span class="action-label">Citymapper</span>
        </a>
      {/if}
      <button class="share-action" type="button" onclick={share} aria-label={`Share a link to ${nameCore}`}>
        <span class="action-icon" aria-hidden="true">
          <!-- SF Symbol "square.and.arrow.up". -->
          <svg viewBox="0 0 24 24" width="19" height="19">
            <path d="M12 3.4v11" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />
            <path d="M8.4 6.9L12 3.3l3.6 3.6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
            <path d="M6.6 10.4H5.8v10h12.4v-10h-.8" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
        <span class="action-label">{shareFeedback || 'Share'}</span>
      </button>
      {#if websiteUrls.length === 1}
        <a href={websiteUrls[0]} target="_blank" rel="noreferrer">
          <span class="action-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="19" height="19">
              <circle cx="12" cy="12" r="8.6" fill="none" stroke="currentColor" stroke-width="1.9" />
              <ellipse cx="12" cy="12" rx="4" ry="8.6" fill="none" stroke="currentColor" stroke-width="1.6" />
              <path d="M3.7 9.4h16.6M3.7 14.6h16.6" stroke="currentColor" stroke-width="1.6" />
            </svg>
          </span>
          <span class="action-label">Website</span>
        </a>
      {:else if websiteUrls.length > 1}
        <button type="button" class="picker-toggle" class:open={openPicker === 'website'} aria-expanded={openPicker === 'website'} onclick={(event) => togglePicker('website', event)}>
          <span class="action-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="19" height="19">
              <circle cx="12" cy="12" r="8.6" fill="none" stroke="currentColor" stroke-width="1.9" />
              <ellipse cx="12" cy="12" rx="4" ry="8.6" fill="none" stroke="currentColor" stroke-width="1.6" />
              <path d="M3.7 9.4h16.6M3.7 14.6h16.6" stroke="currentColor" stroke-width="1.6" />
            </svg>
          </span>
          <span class="action-label"
            >Website<svg class="caret" viewBox="0 0 12 8" aria-hidden="true">
              <path d="M1.5 2.1L6 6.1l4.5-4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
            </svg></span
          >
        </button>
      {/if}
      {#if guideLinks.length === 1}
        <a href={guideLinks[0].entryUrl} target="_blank" rel="noreferrer">
          <span class="action-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="19" height="19">
              <path d="M4.4 4.6h5.2A2.4 2.4 0 0112 7v12a2 2 0 00-2-1.6H4.4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
              <path d="M19.6 4.6h-5.2A2.4 2.4 0 0012 7v12a2 2 0 012-1.6h5.6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
            </svg>
          </span>
          <span class="action-label">Eater</span>
        </a>
      {:else if guideLinks.length > 1}
        <button type="button" class="picker-toggle" class:open={openPicker === 'eater'} aria-expanded={openPicker === 'eater'} onclick={(event) => togglePicker('eater', event)}>
          <span class="action-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="19" height="19">
              <path d="M4.4 4.6h5.2A2.4 2.4 0 0112 7v12a2 2 0 00-2-1.6H4.4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
              <path d="M19.6 4.6h-5.2A2.4 2.4 0 0012 7v12a2 2 0 012-1.6h5.6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
            </svg>
          </span>
          <span class="action-label"
            >Eater<svg class="caret" viewBox="0 0 12 8" aria-hidden="true">
              <path d="M1.5 2.1L6 6.1l4.5-4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
            </svg></span
          >
        </button>
      {/if}
    </div>
  {:else if !app.mobileLayout}
    <!-- Not on a phone: the panel is only on screen there with a restaurant in it, and this
         was being redone under it on every move of the map. -->
    <div class="list-panel">
      <header>
        <p class="eyebrow">Eater Maps</p>
        {#if app.loading || app.loadError}
          <h1>Restaurants</h1>
          <p class="sub">{app.loading ? 'Loading' : 'Not loaded'}</p>
        {:else}
          <h1>{app.totalCount.toLocaleString()} restaurants</h1>
          <p class="sub">{app.visibleMarkerCount.toLocaleString()}{narrowed ? ' matching' : ''} in view</p>
        {/if}
      </header>
      {#if listItems.length}
        <ul class="in-view" class:lazy>
          {#each listItems as restaurant (restaurant.id)}
            {@const rowStatus = app.statuses.get(restaurant)}
            {@const faded = rowStatus?.faded}
            {@const tier = priceTier(restaurant)}
            <li>
              <button type="button" data-id={restaurant.id} class:closed={faded} onclick={() => onSelectFromList(restaurant)}>
                {#if faded}<StatusIcon status={rowStatus} />{/if}
                <span class="row-main">
                  <strong>{restaurant.name}</strong>
                  <span class="row-address">{#if faded}{`${statusText(rowStatus).lead} · `}{/if}{restaurant.address}</span>
                </span>
                {#if restaurant.google?.rating}
                  <span class="row-side"><span class="star">★</span> {restaurant.google.rating.toFixed(1)}</span>
                {/if}
                {#if tier}
                  <span class="row-side price">{tier}</span>
                {/if}
                <svg class="row-chevron" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
                  <path d="M9 4.5l7.5 7.5L9 19.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </button>
            </li>
          {/each}
        </ul>
        {#if listOverflow > 0}
          <p class="list-more">+ {listOverflow.toLocaleString()} more in view. Zoom in to narrow it down.</p>
        {/if}
      {:else if app.loading}
        <div class="skeleton" aria-hidden="true">
          {#each { length: 9 } as _}<span></span>{/each}
        </div>
      {:else if !app.loadError}
        <div class="list-empty">
          <strong>{narrowed ? 'No matches in view' : 'No restaurants in view'}</strong>
          <p>Zoom out or move the map{narrowed ? ', or clear what is narrowing it down.' : '.'}</p>
          {#if narrowed}
            <button type="button" onclick={() => ((app.query = ''), (app.eater38 = false))}>Show all restaurants</button>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</aside>

<style>
  /* Desktop: a translucent material panel beside the map (iPadOS Maps sidebar).
     Mobile: the same content as a bottom sheet — see the 820px block. */
  .details-panel {
    position: relative;
    min-width: 0;
    height: 100%;
    overflow: auto;
    padding: 22px 22px 28px;
    border-left: 0.5px solid var(--separator-strong);
    background: var(--glass-sheet);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: -14px 0 40px rgba(0, 0, 0, 0.07);
  }

  /* Grabber is a sheet affordance, mobile only. */
  .sheet-grabber {
    display: none;
  }

  .close-button {
    position: absolute;
    top: 14px;
    right: 14px;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border: 0;
    border-radius: var(--r-full);
    /* The disc is the glyph's own fill: iOS tertiary-fill grey. */
    color: var(--disc);
    background: transparent;
    cursor: pointer;
    line-height: 0;
    z-index: 1;
  }

  /* A finger-sized target round the 30px disc. */
  .close-button::after {
    content: '';
    position: absolute;
    inset: -8px;
  }

  .close-button:hover {
    color: var(--disc-hover);
  }

  .eyebrow {
    margin: 0 44px 6px 0;
    color: var(--label-secondary);
    font-size: 13px;
    font-weight: var(--control-weight);
    letter-spacing: -0.01em;
  }

  .eyebrow a {
    padding-block: 10px;
    color: var(--blue-text);
    text-decoration: none;
  }

  .eyebrow a:hover {
    text-decoration: underline;
  }

  h1 {
    margin: 0;
    max-width: 100%;
    font-size: clamp(24px, 4vw, 32px);
    line-height: 1.08;
    letter-spacing: -0.024em;
  }

  .display-name:focus {
    outline: none; /* focused for the reader's place, not as a control */
  }

  /* SF Pro Display weights: the name is bold, the affixes step down. */
  .display-name {
    font-weight: 700;
  }

  /* Simplest restaurant name is bold; the dish prefix + suffix words read
     smaller and lighter (desktop: inline; mobile: stacked above/below). */
  .name-core {
    font-weight: 700;
  }

  .name-affix {
    font-size: 0.6em;
    font-weight: 400;
    color: var(--label-secondary);
  }

  /* iOS place card: a single interpunct-separated line of secondary metadata. */
  .meta-row {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 7px;
    margin: 7px 0 3px;
    color: var(--label-secondary);
    font-size: 15px;
    font-weight: 400;
  }

  .meta-row .whole {
    white-space: nowrap;
  }

  .star {
    color: var(--orange);
  }

  .meta-row > span + span::before {
    content: '·';
    margin-right: 7px;
    color: var(--label-tertiary);
  }

  .renamed {
    margin: 4px 0 0;
    font-size: 15px;
  }

  .renamed + .status {
    margin-top: 4px;
  }

  .renamed strong {
    font-weight: 600;
  }

  .renamed span {
    display: block;
    color: var(--label-secondary);
    font-size: 13px;
  }

  /* Open or closed, under the name: the first thing to know about a place. Tapping
     it drops down the week. */
  .status {
    margin: -4px 0 8px;
    font-size: 15px;
  }

  /* Whether it is open on the left, how long it takes to get there on the right: the
     two halves of "can I go now?" */
  .now {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 14px;
  }

  .now > :global(.journey) {
    padding: 3px 0;
  }

  .status button {
    position: relative;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0 6px;
    margin: 0;
    padding: 3px 0;
    border: 0;
    color: var(--label-secondary);
    background: transparent;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  /* The line is 24px tall; the finger gets more. */
  .status button:not(:disabled)::after {
    content: '';
    position: absolute;
    inset: -8px -12px;
  }

  .status button:disabled {
    cursor: default;
  }

  .status strong {
    font-weight: 600;
    color: var(--green-text);
  }

  .status.gone strong,
  .status.shut strong {
    color: var(--red-text);
  }

  .status.late strong,
  .status.paused strong {
    color: var(--orange-text);
  }

  .status.unknown strong {
    font-weight: 400;
    color: var(--label-secondary);
  }

  .status .caret {
    transition: transform 160ms ease;
  }

  .status .caret.open {
    transform: rotate(180deg);
  }

  .status p {
    margin: 1px 0 0;
    color: var(--label-secondary);
    font-size: 13px;
    line-height: 1.4;
  }

  .status .doubt {
    color: var(--orange-text);
  }

  .status a {
    color: var(--blue-text);
    text-decoration: none;
  }

  .status a + .checked::before {
    content: ' · ';
  }

  .week {
    display: grid;
    gap: 5px;
    margin: 5px 0 7px;
    font-size: 14px;
  }

  .week div {
    display: grid;
    grid-template-columns: 96px 1fr;
    color: var(--label-secondary);
  }

  .week .today {
    color: var(--label);
    font-weight: 600;
  }

  .week dd {
    margin: 0;
    font-variant-numeric: tabular-nums;
  }

  .week em {
    margin-left: 8px;
    font-size: 13px;
    font-weight: 400;
    font-style: normal;
    color: var(--orange-text);
  }

  .address {
    margin: 0 0 16px;
    color: var(--label-secondary);
    font-size: 15px;
    line-height: 1.35;
  }

  .descriptions-shell {
    position: relative;
    margin: 0 0 18px;
  }

  .descriptions {
    display: grid;
    gap: 14px;
  }

  .desc-block {
    display: grid;
    gap: 4px;
  }

  .description {
    margin: 0;
    font-size: 15px;
    line-height: 1.47;
  }

  .desc-source {
    justify-self: start;
    margin-block: -10px;
    padding-block: 10px;
    color: var(--blue-text);
    font-size: 13px;
    font-weight: var(--control-weight);
    letter-spacing: -0.01em;
    text-decoration: none;
  }

  .desc-source:hover {
    text-decoration: underline;
  }

  /* Desktop: the whole panel scrolls, so the inner custom scrollbar is hidden. */
  .descriptions-scrollbar {
    display: none;
  }

  /* Multiple phones / picker menu (differing links across merged guides).
     Numbers run on, comma-separated, and wrap only at those commas: a row each
     spent a line of the sheet on something two numbers say side by side, and a
     number broken across lines at its own spaces stops reading as one number. */
  .phone-list a {
    padding-block: 12px;
    color: var(--blue-text);
    white-space: nowrap;
  }

  /* Desktop: float above everything, just over the sticky actions bar, so you
     don't have to scroll to it. (Mobile resets this to in-flow below.)
     Styled as an iOS context menu: thick glass, hairline rows, 14px corners. */
  .picker-menu {
    position: sticky;
    bottom: 84px;
    z-index: 6;
    display: grid;
    transform-origin: 80% 100%;
    animation: pop-in 180ms var(--ease-out);
    margin: 0 0 8px;
    padding: 0;
    border: 0;
    border-radius: var(--r-menu);
    background: var(--glass-thick);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--glass-rim), var(--elev-2);
    max-height: 50vh;
    overflow: auto;
  }

  .picker-menu a {
    color: var(--blue-text);
    font-size: 15px;
    line-height: 1.3;
    padding: 12px 14px;
    border-bottom: 0.5px solid var(--separator);
    text-decoration: none;
  }

  .picker-menu a:last-child {
    border-bottom: 0;
  }

  .picker-menu a:hover {
    background: var(--fill-tertiary);
  }

  .facts {
    display: grid;
    gap: 0;
    margin: 0;
  }

  /* Grouped-list rows: hairline above each, caption then value. */
  .facts div {
    padding: 11px 0;
    border-top: 0.5px solid var(--separator);
  }

  .facts dt {
    margin-bottom: 2px;
    color: var(--label-secondary);
    font-size: 13px;
    font-weight: 400;
  }

  .facts dd {
    margin: 0;
    font-size: 15px;
    line-height: 1.35;
  }

  .facts a {
    color: var(--blue-text);
    text-decoration: none;
  }

  .actions {
    position: sticky;
    bottom: -28px;
    display: flex;
    gap: 2px;
    margin: 18px -22px -28px;
    padding: 14px 22px max(18px, env(safe-area-inset-bottom));
    /* Ends on the panel's composited colour (--glass-sheet over --page) so
       the sticky bar leaves no band where the fade lands. */
    background: linear-gradient(180deg, var(--panel-clear), var(--panel-solid) 26%);
  }

  /* Tinted disc + caption beneath — the Apple Maps place-card action button. */
  .actions a,
  .actions .share-action,
  .actions .picker-toggle {
    display: grid;
    justify-items: center;
    align-content: start;
    gap: 5px;
    /* Shrinks so that every action stays on one row; a caption wider than its
       button spills evenly to both sides instead of pushing the disc over. */
    flex: 1 1 0;
    min-width: 62px;
    max-width: 82px;
    justify-content: center;
    white-space: nowrap;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--blue-text);
    text-decoration: none;
    text-align: center;
    font-size: 12px;
    font-weight: 500;
    line-height: 1.2;
    letter-spacing: -0.005em;
    cursor: pointer;
  }

  .action-icon {
    display: grid;
    place-items: center;
    width: 46px;
    height: 46px;
    border-radius: var(--r-full);
    color: var(--blue);
    background: var(--blue-tint);
  }

  /* Directions is the primary action: filled system blue. */
  .actions .primary .action-icon {
    color: #fff;
    background: var(--blue-fill);
  }

  .actions .picker-toggle.open .action-icon {
    color: #fff;
    background: var(--blue-fill);
  }

  /* Caption sits on one line under the disc — the caret rides with the word,
     centred on it rather than hanging off the baseline. */
  .action-label {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
  }

  /* Sized in em so it tracks the 12px/11px caption, and scaled to the cap
     height of the word beside it. */
  .caret {
    flex: 0 0 auto;
    width: 0.82em;
    height: 0.55em;
  }

  /* Flipped on the path, not the <svg>: a CSS transform on an outer SVG element
     is ignored (SVG root transform semantics). */
  .caret path {
    transform-origin: 50% 50%;
    transition: transform 160ms ease;
  }

  .actions .picker-toggle.open .caret path {
    transform: rotate(180deg);
  }

  .actions .citymapper-action {
    display: none;
  }

  .action-label-short {
    display: none;
  }

  /* ---- In-view list (desktop idle state) ---- */
  .list-panel {
    display: flex;
    flex-direction: column;
    min-height: 100%;
  }

  .list-panel header {
    padding-bottom: 12px;
    border-bottom: 0.5px solid var(--separator);
    margin-bottom: 2px;
  }

  .list-panel header h1 {
    font-size: 28px;
    font-weight: 700;
  }

  .list-panel .eyebrow {
    margin-right: 0;
  }

  .list-panel .sub {
    margin: 4px 0 0;
    color: var(--label-secondary);
    font-size: 15px;
  }

  .in-view {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  /* The highlight reaches past the text on both sides; the hairline does not. The row is
     what reaches, since content-visibility clips to it. */
  .in-view li {
    margin: 0 -10px;
    contain-intrinsic-block-size: auto 60px;
  }

  /* The list is remade as the map settles: only the rows in sight are laid out and painted. */
  .in-view.lazy li {
    content-visibility: auto;
  }

  .in-view button {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    margin: 0;
    padding: 11px 10px;
    border: 0;
    border-radius: 10px;
    background: linear-gradient(var(--separator), var(--separator)) 10px 100% / calc(100% - 20px) 0.5px no-repeat;
    color: var(--label);
    text-align: left;
    cursor: pointer;
  }

  .in-view .closed {
    color: var(--label-secondary);
  }

  .in-view button:hover {
    background-color: var(--fill-tertiary);
  }

  .in-view button:focus-visible {
    outline-offset: -2px;
  }

  .row-main {
    display: grid;
    gap: 1px;
    min-width: 0;
    flex: 1 1 auto;
  }

  .row-main strong {
    font-size: 16px;
    font-weight: 500;
    line-height: 1.25;
  }

  .row-address {
    color: var(--label-secondary);
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .row-side {
    flex: 0 0 auto;
    color: var(--label-secondary);
    font-size: 13px;
    font-weight: 400;
  }

  .row-side.price {
    padding: 0;
    background: transparent;
  }

  .row-chevron {
    flex: 0 0 auto;
    color: var(--label-tertiary);
  }

  .list-more {
    margin: 12px 0 0;
    color: var(--label-secondary);
    font-size: 13px;
  }

  .list-empty {
    display: grid;
    justify-items: center;
    gap: 4px;
    margin: 18vh auto 0;
    max-width: 260px;
    color: var(--label-secondary);
    font-size: 15px;
    line-height: 1.35;
    text-align: center;
  }

  .list-empty strong {
    color: var(--label);
    font-size: 17px;
    font-weight: 600;
  }

  .list-empty p {
    margin: 0;
  }

  .list-empty button {
    min-height: var(--control-h-sm);
    margin-top: 12px;
    padding: 0 18px;
    border: 0;
    border-radius: var(--r-full);
    color: var(--blue-text);
    background: var(--blue-tint);
    font-size: 15px;
    font-weight: var(--control-weight);
    cursor: pointer;
  }

  .skeleton {
    display: grid;
    gap: 26px;
    padding: 18px 0;
  }

  .skeleton span {
    height: 34px;
    width: 72%;
    border-radius: 8px;
    background: var(--fill-tertiary);
    animation: breathe 1.2s ease-in-out infinite alternate;
  }

  .skeleton span:nth-child(3n + 1) {
    width: 58%;
  }

  .skeleton span:nth-child(3n) {
    width: 84%;
  }

  @keyframes breathe {
    to {
      opacity: 0.45;
    }
  }

  /* The panel is a third of a narrow window: stack the name, and let every action
     share the row rather than run off it. */
  @media (min-width: 821px) and (max-width: 1140px) {
    .display-name .name-affix,
    .display-name .name-core {
      display: block;
      line-height: 1.15;
    }

    .actions {
      padding-inline: 12px;
    }

    .actions a,
    .actions .share-action,
    .actions .picker-toggle {
      min-width: 0;
      font-size: 11px;
    }

    .action-icon {
      width: 40px;
      height: 40px;
    }

    .action-label-full {
      display: none;
    }

    .action-label-short {
      display: inline;
    }
  }

  @media (max-width: 820px) {
    /* Bottom sheet: 28px top corners, glass, grabber, big soft lift. */
    .details-panel {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 30;
      display: flex;
      flex-direction: column;
      height: auto;
      max-height: min(56dvh, 470px);
      padding: 6px 16px max(8px, env(safe-area-inset-bottom));
      border-top: 0;
      border-left: 0;
      border-radius: var(--r-sheet) var(--r-sheet) 0 0;
      /* Liquid glass over the map: thin fill + heavy blur, the brighter rim a
         thick pane catches, then the ambient lift. */
      background: var(--glass-sheet-float);
      -webkit-backdrop-filter: var(--glass-filter-heavy);
      backdrop-filter: var(--glass-filter-heavy);
      transform: translateY(100%);
      transition: transform 320ms var(--ease-out), max-height 320ms var(--ease-out);
      overscroll-behavior: contain;
      box-shadow: var(--glass-rim-strong), 0 -16px 44px rgba(0, 0, 0, 0.18);
    }

    .details-panel.open {
      transform: translateY(0);
    }

    .details-panel:not(.open, .leaving) {
      display: none;
    }

    /* It was not laid out a moment ago, so say where it comes in from. */
    @starting-style {
      .details-panel.open {
        transform: translateY(100%);
      }
    }

    .details-panel.leaving {
      transition-duration: 240ms;
      pointer-events: none;
    }

    .details-panel.expanded {
      max-height: calc(100dvh - max(12px, env(safe-area-inset-top)) - var(--control-h) - 12px);
    }

    /* Under the finger, not after it. */
    .details-panel.dragging {
      transition: none;
      user-select: none;
    }

    /* A drag that starts here is the sheet's, so the browser must not scroll with it. */
    .sheet-head {
      flex: 0 0 auto;
      touch-action: none;
      margin: 0 -16px;
      padding: 0 16px;
    }

    /* In full it is the top of what scrolls, so a swipe up that starts on it scrolls. */
    .details-panel.expanded .sheet-head {
      touch-action: pan-y;
    }

    /* The bar is 36×5; what can be pressed is the whole strip above the name. */
    .sheet-grabber {
      display: block;
      position: relative;
      width: 100%;
      height: 13px;
      margin: 0;
      padding: 0;
      border: 0;
      background: transparent;
      cursor: grab;
    }

    .sheet-grabber::before {
      content: '';
      position: absolute;
      top: 0;
      left: calc(50% - 18px);
      width: 36px;
      height: 5px;
      border-radius: var(--r-full);
      background: var(--grabber);
    }

    .sheet-grabber::after {
      content: '';
      position: absolute;
      inset: -6px 25% -14px;
    }

    /* Open in full there is one scroll, the sheet's own. */
    .details-panel.expanded .descriptions {
      max-height: none;
      overflow: visible;
      padding-right: 0;
    }

    .details-panel.expanded .description {
      font-size: 15px;
      line-height: 1.47;
    }

    .close-button {
      top: 12px;
      right: 12px;
    }

    /* In reach however far down the entry you are, over the words that pass under it. */
    .details-panel.expanded .close-button {
      position: sticky;
      right: auto;
      flex: 0 0 auto;
      align-self: flex-end;
      margin: 6px -4px -36px 0;
      background: var(--glass-thick);
      -webkit-backdrop-filter: var(--glass-filter-fine);
      backdrop-filter: var(--glass-filter-fine);
    }

    /* Above the grabber's target, which reaches down over this line. */
    /* Nothing above: that strip is the grabber's, and a tap there opened the guide. */
    .eyebrow a {
      position: relative;
      z-index: 1;
      padding-top: 0;
    }

    .details-panel h1 {
      padding-right: 34px;
      font-size: 22px;
      line-height: 1.1;
    }

    /* Mobile: stack the dish prefix / suffix above and below the name. */
    .details-panel .name-affix {
      display: block;
      line-height: 1.2;
    }

    .details-panel .name-core {
      display: block;
      margin: 3px 0;
    }

    .details-panel .eyebrow {
      margin: 0 42px 4px 0;
      font-size: 12px;
    }

    .details-panel .meta-row {
      margin: 5px 0 3px;
      font-size: 14px;
    }

    .details-panel .address {
      margin-bottom: 9px;
      font-size: 14px;
    }

    /* One bounded scroll for the whole description list (not a scroll per review). */
    .details-panel .descriptions-shell {
      order: 7;
      position: relative;
      margin: 0 0 8px;
    }

    .details-panel .descriptions {
      max-height: calc(1.42em * var(--description-visible-lines, 6));
      gap: 12px;
      padding-right: 12px;
      overflow-y: auto;
      scrollbar-width: none;
      -webkit-overflow-scrolling: touch;
    }

    .details-panel .descriptions::-webkit-scrollbar {
      display: none;
      width: 0;
      height: 0;
    }

    .details-panel .description {
      font-size: 14px;
      line-height: 1.42;
    }

    /* Fade the TEXT out, never paint a scrim over it. A white gradient here
       composites a second fill on top of the sheet's glass (0.6 over 0.6 reads
       ~0.84), so over water the band stayed white while the sheet around it
       took the map's blue. Masking removes ink instead of adding paint, so the
       glass beneath keeps whatever it is tinted. The custom scrollbar is a
       sibling of this element, so it stays crisp — hence no right inset. */
    .details-panel .descriptions-shell.can-scroll-down .descriptions {
      -webkit-mask-image: linear-gradient(180deg, #000 calc(100% - 1.7em), transparent);
      mask-image: linear-gradient(180deg, #000 calc(100% - 1.7em), transparent);
    }

    .descriptions-scrollbar {
      display: block;
      position: absolute;
      top: 2px;
      right: 1px;
      bottom: 2px;
      width: 3px;
      border-radius: var(--r-full);
      background: transparent;
      pointer-events: none;
    }

    .descriptions-scrollbar span {
      position: absolute;
      left: 0;
      right: 0;
      min-height: 18%;
      border-radius: var(--r-full);
      background: var(--scroll-thumb);
    }

    .details-panel.expanded .descriptions-scrollbar {
      display: none;
    }

    .details-panel.expanded .descriptions-shell .descriptions {
      -webkit-mask-image: none;
      mask-image: none;
    }

    .details-panel .picker-menu {
      /* Under the buttons, so the one that opened it stays put to close it. */
      position: static;
      order: 6;
      flex: 0 0 auto;
      margin: 0 0 10px;
      max-height: none;
      transform-origin: 80% 0;
    }

    .details-panel .facts {
      order: 8;
    }

    .details-panel .facts div {
      padding: 9px 0;
    }

    .details-panel .facts dd {
      font-size: 14px;
    }

    .actions {
      position: static;
      order: 5;
      flex: 0 0 auto; /* keep full height — don't let the picker squish the buttons */
      display: flex;
      overflow-x: auto;
      gap: 2px;
      margin: 4px 0 10px;
      padding: 0 2px 2px;
      background: transparent;
      overscroll-behavior-x: contain;
      scrollbar-width: none;
      -webkit-overflow-scrolling: touch;
    }

    .actions::-webkit-scrollbar {
      display: none;
    }

    .actions a,
    .actions .share-action,
    .actions .picker-toggle {
      min-width: 54px; /* six of them fit a 375px phone */
      max-width: 70px;
      font-size: 11px;
    }

    .action-icon {
      width: 44px;
      height: 44px;
    }

    /* The smallest phones: all six still share the row. */
    @media (max-width: 374px) {
      .actions {
        gap: 0;
      }

      .actions a,
      .actions .share-action,
      .actions .picker-toggle {
        min-width: 47px;
        font-size: 10px;
        letter-spacing: -0.02em;
      }

      .action-icon {
        width: 40px;
        height: 40px;
      }
    }

    .actions .citymapper-action {
      display: grid;
    }

    .action-label-full {
      display: none;
    }

    .action-label-short {
      display: inline;
    }
  }
</style>
