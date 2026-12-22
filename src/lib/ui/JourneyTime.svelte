<script>
  /** How long it takes to get there from where you are, and mostly what by: on foot, a
   *  bus, or a train (with a bus to it or not). */
  import { BUS, RAIL } from '../journey.js';
  import { durationText } from '../opening.js';

  let { journey } = $props();

  const by = $derived(journey.made & RAIL ? 'train' : journey.made & BUS ? 'bus' : 'walk');
  const spoken = $derived(`About ${durationText(journey.minutes)} from you, ${by === 'walk' ? 'on foot' : `by ${by}`}`);
</script>

<span class="journey" role="img" aria-label={spoken} title={spoken}>
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
    {#if by === 'walk'}
      <circle cx="13.2" cy="4.2" r="2.1" fill="currentColor" />
      <path d="M12.6 8.6l-1 5.6 3.3 2.9 1.2 4.1M11.6 14.2l-1.1 3.4-2.7 3.5M12.6 8.6L9 10.3l-1.1 3.2M12.9 9.4l2 2.6 2.9.9" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" />
    {:else if by === 'bus'}
      <rect x="4.6" y="3.6" width="14.8" height="14.2" rx="2.6" fill="none" stroke="currentColor" stroke-width="2" />
      <path d="M4.8 11.6h14.4M7.6 18.2v2.4M16.4 18.2v2.4M9.6 6.6h4.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
      <circle cx="8.4" cy="14.7" r="1.1" fill="currentColor" />
      <circle cx="15.6" cy="14.7" r="1.1" fill="currentColor" />
    {:else}
      <rect x="5.5" y="3.2" width="13" height="14" rx="3.4" fill="none" stroke="currentColor" stroke-width="2" />
      <path d="M5.8 11.2h12.4M8.6 18l-1.6 2.8M15.4 18l1.6 2.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
      <circle cx="9" cy="14.2" r="1.1" fill="currentColor" />
      <circle cx="15" cy="14.2" r="1.1" fill="currentColor" />
    {/if}
  </svg>
  {durationText(journey.minutes)}
</span>

<style>
  .journey {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex: none;
    color: var(--label);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  svg {
    color: var(--label-secondary);
  }
</style>
