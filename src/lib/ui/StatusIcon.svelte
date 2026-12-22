<script>
  /** The mark a closed restaurant carries in a list: a cross when it is shut for
   *  good, the map's amber warning when shut for now, otherwise a clock. */
  let { status, size = 15 } = $props();

  const label = $derived(
    status.state === 'gone' ? 'Permanently closed' : status.state === 'paused' ? 'Temporarily closed' : 'Closed when you’d arrive'
  );
</script>

<svg class={status.state} viewBox="0 0 24 24" width={size} height={size} role="img" aria-label={label}>
  {#if status.state === 'gone'}
    <path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" />
  {:else if status.state === 'paused'}
    <circle cx="12" cy="12" r="10" fill="currentColor" />
    <path d="M12 6.4v6.8" stroke="#fff" stroke-width="2.6" stroke-linecap="round" />
    <circle cx="12" cy="17" r="1.55" fill="#fff" />
  {:else}
    <circle cx="12" cy="12" r="8.8" fill="none" stroke="currentColor" stroke-width="2.1" />
    <path d="M12 7v5.2l3.4 2" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" />
  {/if}
</svg>

<style>
  svg {
    flex: 0 0 auto;
    display: block;
  }

  .paused {
    color: var(--orange);
  }
</style>
