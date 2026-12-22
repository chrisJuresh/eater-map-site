// The map has drawn everything in view. Whatever can wait for that does, so that it is not
// taking the connection from the map. The timer is for pages with no map, or a map that
// is never still.

const LONGEST_MS = 10000;

/** @type {() => void} */
export let mapSettled = () => {};

export const whenMapSettled = new Promise((resolve) => {
  if (typeof window === 'undefined') return;
  mapSettled = () => resolve();
  setTimeout(resolve, LONGEST_MS);
});
