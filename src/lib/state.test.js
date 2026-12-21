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
