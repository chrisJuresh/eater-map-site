// Asks journeyWorker.js how long it takes to get to every restaurant. The graph is
// fetched here, not there, so that it comes from the offline copy like everything else.

import { assetUrl } from './assets.js';
// Built into the page's own code, so there is no further file to have offline.
import JourneyWorker from './journeyWorker.js?worker&inline';

/** Resolves to `ask(question, done)`, or null if there is no graph to be had: journeys are
 *  then guessed from the distance (state.svelte.js). A question is { from, minute,
 *  dayType, service, restaurants }, and its answer a Map of restaurant → { minutes, made }.
 *  Asked again while it is working, it goes straight on to the latest question. */
export async function startFinder(fetcher = fetch) {
  let worker;
  try {
    const res = await fetcher(assetUrl('journeys.json'));
    if (!res.ok) throw new Error(`journeys.json -> ${res.status}`);
    const graph = await res.arrayBuffer();
    worker = new JourneyWorker();
    worker.postMessage({ graph }, [graph]);
  } catch (err) {
    console.warn('Journey times unavailable:', err?.message || err);
    return null;
  }

  let sent = null; // the restaurants it has been told of
  let working = null;
  let next = null;
  const send = (job) => {
    working = job;
    const { restaurants, ...question } = job.question;
    const places = restaurants === sent ? undefined : restaurants.map(({ lat, lon }) => ({ lat, lon }));
    sent = restaurants;
    worker.postMessage({ places, question });
  };
  worker.onmessage = ({ data: { minutes, made } }) => {
    const { question, done } = working;
    working = null;
    if (next) {
      const job = next;
      next = null;
      send(job);
    }
    done(new Map(question.restaurants.map((r, i) => [r, { minutes: minutes[i], made: made[i] }])));
  };
  worker.onerror = (event) => console.warn('Journey times stopped:', event.message);

  return (question, done) => {
    if (working) next = { question, done };
    else send({ question, done });
  };
}
