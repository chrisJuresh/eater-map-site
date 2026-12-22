import { expect, it } from 'vitest';
import { AppState } from './state.svelte.js';

it('finds a restaurant by the ids it has absorbed, its own id first', () => {
  const app = new AppState();
  const kept = { id: 'a', aliases: ['b', 'c'] };
  const other = { id: 'c' };
  app.setRestaurants([kept, other], null);
  expect(app.byId.get('a')).toBe(kept);
  expect(app.byId.get('b')).toBe(kept);
  expect(app.byId.get('c')).toBe(other);
});

it('keeps the stations of what was pressed while the cursor passes over a line', () => {
  const app = new AppState();
  app.hoverLines = { title: 'hover' };
  expect(app.activeLines.title).toBe('hover');
  app.selectionLines = { title: 'dot' };
  expect(app.activeLines.title).toBe('dot');
  app.linesPopup = { title: 'pressed line' };
  expect(app.activeLines.title).toBe('pressed line');
  app.linesPopup = null;
  expect(app.activeLines.title).toBe('dot');
});

it('keeps the selected restaurant on the map, but not among the matches, when the Eater 38 excludes it', () => {
  const app = new AppState();
  const listed = { id: 'a', priceRange: '$', searchText: 'cafe', nameText: 'cafe', guideText: '' };
  const other = { id: 'b', searchText: 'cafe royal', nameText: 'cafe royal', guideText: '' };
  app.setRestaurants([listed, other], null);
  app.select(other);
  app.eater38 = true;
  app.query = 'cafe';
  expect(app.filtered).toEqual([listed, other]);
  expect(app.searchResults).toEqual([listed]);
  expect(app.matchCount).toBe(1);
  app.closeDetails();
  expect(app.filtered).toEqual([listed]);
});

it('keeps the selected restaurant in its place when it closes while you look at it', () => {
  const app = new AppState();
  const [a, b, c] = ['a', 'b', 'c'].map((id) => ({ id, priceRange: '$', searchText: id, nameText: id, guideText: '', closed: id === 'b' ? 'permanent' : undefined }));
  app.setRestaurants([a, b, c], null);
  app.hideClosed = true;
  expect(app.filtered).toEqual([a, c]);
  app.select(b);
  expect(app.filtered).toEqual([a, b, c]);
});

it('tells the places within a travel time from the ones further off, once it knows where you are', () => {
  const app = new AppState();
  const spot = (id, north) => ({ id, lat: 51.4 + north, lon: -0.1, priceRange: '$', searchText: id, nameText: id, guideText: '' });
  const [near, far] = [spot('near', 0.001), spot('far', 0.2)];
  app.setRestaurants([far, near], null);
  app.withinOn = true;
  expect(app.within).toBeNull();
  expect(app.isFar(far)).toBe(false);
  app.userLocation = { lat: 51.4, lon: -0.1, accuracy: 10 };
  app.withinMinutes = 15;
  expect(app.within).toBeNull(); // not until the journeys are more than a guess
  app.onlyGuesses = true;
  expect(app.within).toBe(15);
  expect([near, far].map((r) => app.isFar(r))).toEqual([false, true]);
  expect(app.journeys.get(near).made).toBe(0);
  app.withinOn = false;
  expect(app.isFar(far)).toBe(false);
});
