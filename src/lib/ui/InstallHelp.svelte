<script>
  /** How-to-install modal: shown when no native install prompt is available, or when the
   *  Android app is there to choose as well. */
  import { APK } from '$lib/offline/android.js';

  let { app, onInstall } = $props();

  let dialogEl = $state(null);

  // A real modal: the browser keeps the focus inside it, closes it on Escape and
  // gives the focus back to the button that opened it.
  $effect(() => {
    if (app.showInstallHelp && dialogEl && !dialogEl.open) dialogEl.showModal();
  });

  const steps = $derived(
    app.isIos
      ? ['Tap the <strong>Share</strong> button, the square with an arrow pointing up.', 'Choose <strong>Add to Home Screen</strong>, then <strong>Add</strong>.']
      : ['Open your browser’s menu (⋮ or ≡).', 'Choose <strong>Install app</strong> or <strong>Add to Home Screen</strong>.']
  );
</script>

{#if app.showInstallHelp}
  <!-- Pressing the backdrop is pressing the dialog itself; Escape does the same. -->
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
  <dialog
    bind:this={dialogEl}
    aria-labelledby="install-title"
    onclose={() => (app.showInstallHelp = false)}
    onclick={(event) => event.target === dialogEl && dialogEl.close()}
  >
    <div class="install-help-card">
      <img src="/icons/icon-192.png" alt="" width="60" height="60" />
      <h2 id="install-title">Keep the map on your phone</h2>
      <p class="install-help-note">
        {#if app.offersAndroidApp}
          It opens like any other app, and works with no internet.
        {:else if app.offlineState === 'ready'}
          It is already saved here, so it works with no internet.
        {:else if app.offlineState === 'downloading'}
          It is being saved now ({app.downloadPercent}%), and will then work with no internet.
        {:else}
          It opens like any other app, and works with no internet.
        {/if}
      </p>
      {#if app.offersAndroidApp}
        <a class="action" href={APK} download>Get the Android app</a>
        <p class="about">
          Saves the map on Wi-Fi, even while it is closed. Open the file once it is downloaded. It is not from the Play
          Store, so your phone asks whether you want it.
        </p>
        {#if app.canInstall}
          <button
            class="action second"
            type="button"
            onclick={() => {
              dialogEl.close();
              onInstall();
            }}>Install from the browser</button
          >
          <p class="about">Nothing to download first. Saves the map while it is open.</p>
        {:else}
          <p class="about">
            Or install it from your browser: open its menu (⋮ or ≡) and choose <strong>Install app</strong> or
            <strong>Add to Home Screen</strong>.
          </p>
        {/if}
        <button class="action plain" type="button" onclick={() => dialogEl.close()}>Close</button>
      {:else}
        <ol>
          {#each steps as step}
            <!-- Our own words above, never anything typed or fetched. -->
            <li><span>{@html step}</span></li>
          {/each}
        </ol>
        <button class="action" type="button" onclick={() => dialogEl.close()}>Got it</button>
      {/if}
    </div>
  </dialog>
{/if}

<style>
  dialog {
    width: min(340px, calc(100vw - 40px));
    max-height: calc(100dvh - 40px);
    margin: auto;
    padding: 0;
    overflow: auto;
    border: 0;
    border-radius: var(--r-sheet);
    color: var(--label);
    background: var(--glass-sheet);
    -webkit-backdrop-filter: var(--glass-filter);
    backdrop-filter: var(--glass-filter);
    box-shadow: var(--elev-3);
    animation: pop-in 220ms var(--ease-out);
  }

  dialog::backdrop {
    background: rgba(0, 0, 0, 0.36);
  }

  .install-help-card {
    padding: 24px 22px 20px;
    text-align: center;
  }

  img {
    display: block;
    margin: 0 auto 12px;
    border-radius: 14px;
    box-shadow: var(--elev-1);
  }

  h2 {
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.02em;
  }

  .install-help-note {
    margin: 6px 0 0;
    color: var(--label-secondary);
    font-size: 15px;
    line-height: 1.35;
  }

  ol {
    display: grid;
    gap: 14px;
    margin: 20px 0 22px;
    padding: 0;
    list-style: none;
    counter-reset: step;
    font-size: 15px;
    line-height: 1.35;
    text-align: left;
  }

  li {
    counter-increment: step;
    display: flex;
    gap: 12px;
  }

  li::before {
    content: counter(step);
    flex: 0 0 auto;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    margin-top: -2px;
    border-radius: 50%;
    color: var(--blue-text);
    background: var(--blue-tint);
    font-size: 13px;
    font-weight: 600;
  }

  .about {
    margin: 8px 0 18px;
    color: var(--label-secondary);
    font-size: 13px;
    line-height: 1.35;
    text-wrap: balance;
  }

  .install-help-note + .action {
    margin-top: 20px;
  }

  .action {
    display: grid;
    place-items: center;
    width: 100%;
    min-height: 48px;
    border: 0;
    border-radius: var(--r-full);
    color: #fff;
    background: var(--blue-solid);
    font-size: 17px;
    font-weight: var(--control-weight);
    text-decoration: none;
    cursor: pointer;
  }

  .second {
    color: var(--blue-text);
    background: var(--blue-tint);
  }

  .plain {
    margin-bottom: -8px;
    color: var(--blue-text);
    background: transparent;
  }
</style>
