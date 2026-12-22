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

it('keeps the selected restaurant on the map, but not among the matches, when a price excludes it', () => {
  const app = new AppState();
  const cheap = { id: 'a', priceRange: '$', searchText: 'cafe', nameText: 'cafe', guideText: '' };
  const dear = { id: 'b', priceRange: '$$$$', searchText: 'cafe royal', nameText: 'cafe royal', guideText: '' };
  app.setRestaurants([cheap, dear], null);
  app.select(dear);
  app.priceFilter = '$';
  app.query = 'cafe';
  expect(app.filtered).toEqual([cheap, dear]);
  expect(app.searchResults).toEqual([cheap]);
  expect(app.matchCount).toBe(1);
  app.closeDetails();
  expect(app.filtered).toEqual([cheap]);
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
