import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HOVER_HOLD_PX, HOVER_LINGER_MS, HOVER_REST_MS } from '../constants.js';
import { createHoverIntent } from './hoverIntent.js';

let open;
let opened;
let intent;

beforeEach(() => {
  vi.useFakeTimers();
  open = null;
  opened = 0;
  intent = createHoverIntent({
    root: () => open,
    show: (point) => {
      open = point;
      opened += 1;
    },
    hide: () => (open = null)
  });
});
afterEach(() => vi.useRealTimers());

const rest = (point) => {
  intent.move(point, true);
  vi.advanceTimersByTime(HOVER_REST_MS);
};

it('opens nothing while the cursor is only passing over lines', () => {
  for (let x = 0; x < 600; x += 10) {
    intent.move({ x, y: 0 }, x % 50 === 0);
    vi.advanceTimersByTime(16);
  }
  intent.move({ x: 600, y: 0 }, false);
  vi.advanceTimersByTime(1000);
  expect(opened).toBe(0);
});

it('opens where the cursor comes to rest', () => {
  rest({ x: 5, y: 5 });
  expect(open).toEqual({ x: 5, y: 5 });
});

it('holds still while the cursor wanders near where it opened', () => {
  rest({ x: 0, y: 0 });
  rest({ x: HOVER_HOLD_PX, y: 0 });
  vi.advanceTimersByTime(1000);
  expect(open).toEqual({ x: 0, y: 0 });
  expect(opened).toBe(1);
});

it('survives slipping off the line for a moment', () => {
  rest({ x: 0, y: 0 });
  intent.move({ x: 8, y: 0 }, false);
  vi.advanceTimersByTime(HOVER_LINGER_MS - 1);
  intent.move({ x: 4, y: 0 }, true);
  vi.advanceTimersByTime(1000);
  expect(open).toEqual({ x: 0, y: 0 });
});

it('goes once the cursor has left, even if it keeps moving', () => {
  rest({ x: 0, y: 0 });
  for (let t = 0; t <= HOVER_LINGER_MS; t += 16) {
    intent.move({ x: 100 + t, y: 0 }, false);
    vi.advanceTimersByTime(16);
  }
  expect(open).toBe(null);
});

it('goes straight to the next spot when the cursor rests again', () => {
  rest({ x: 0, y: 0 });
  rest({ x: 200, y: 0 });
  vi.advanceTimersByTime(1000);
  expect(open).toEqual({ x: 200, y: 0 });
});

it('drops what was pending when something else takes the pane', () => {
  intent.move({ x: 0, y: 0 }, true);
  intent.clear();
  vi.advanceTimersByTime(1000);
  expect(opened).toBe(0);
});
