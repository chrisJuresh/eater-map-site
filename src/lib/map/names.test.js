import { describe, expect, it } from 'vitest';
import { nameBox, placeNames } from './names.js';

const dot = (id, x, y, extra = {}) => ({ id, x, y, radius: 9, width: 80, height: 16, ...extra });

describe('placeNames', () => {
  it('puts a name on the right, and moves it when something is there', () => {
    expect([...placeNames([dot('a', 0, 0)])]).toEqual([['a', 'right']]);
    expect(placeNames([dot('a', 0, 0), dot('b', 40, 0, { width: 0 })]).get('a')).toBe('left');
  });

  it('never covers a dot or another name, and leaves out what does not fit', () => {
    const dots = Array.from({ length: 38 }, (_, i) => dot(i, (i * 67) % 300, (i * 41) % 260));
    const sides = placeNames(dots);
    const boxes = [...sides].map(([id, side]) => ({ id, ...nameBox(dots[id], side) }));
    expect(boxes.length).toBeGreaterThan(5);
    expect(boxes.length).toBeLessThan(38);
    for (const a of boxes) {
      for (const b of boxes) if (a !== b) expect(a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom).toBe(false);
      for (const d of dots) if (d.id !== a.id) expect(a.left < d.x + 9 && d.x - 9 < a.right && a.top < d.y + 9 && d.y - 9 < a.bottom).toBe(false);
    }
  });

  it('keeps a name where it was while there is still room', () => {
    expect(placeNames([dot('a', 0, 0)], new Map([['a', 'left']])).get('a')).toBe('left');
  });

  it('is the same wherever the screen is', () => {
    const dots = Array.from({ length: 20 }, (_, i) => dot(i, (i * 67) % 300, (i * 41) % 260));
    expect([...placeNames(dots.map((d) => ({ ...d, x: d.x + 500, y: d.y - 90 })))]).toEqual([...placeNames(dots)]);
  });
});
