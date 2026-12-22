// The journey search, off the page's own thread: it is a tenth of a second or more on a
// phone, and the map would stop for it. journeyFinder.js is the other end.

import { buildNetwork, journeysTo } from './journey.js';
import { troubleOn } from './service.js';

let network = null;
let places = [];

self.onmessage = ({ data }) => {
  if (data.graph) network = buildNetwork(JSON.parse(new TextDecoder().decode(data.graph)));
  if (data.places) places = data.places;
  if (!data.question) return;
  const { from, minute, dayType, service } = data.question;
  const found = journeysTo(network, from, places, { minute, dayType, trouble: troubleOn(network, service) });
  self.postMessage({ minutes: Uint16Array.from(found, (one) => one.minutes), made: Uint8Array.from(found, (one) => one.made) });
};
