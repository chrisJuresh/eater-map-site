import { describe, expect, it } from 'vitest';
import { createShelves } from './glPainter.js';

describe('the sprite atlas', () => {
  it('seats boxes inside it without any touching', () => {
    const place = createShelves(128);
    const boxes = [];
    for (let i = 0; ; i++) {
      const [w, h] = [20 + (i % 3) * 7, 18 + (i % 4) * 5];
      const seat = place(w, h);
      if (!seat) break;
      boxes.push({ ...seat, w, h });
    }
    expect(boxes.length).toBeGreaterThan(6);
    for (const [i, a] of boxes.entries()) {
      expect(a.x >= 1 && a.y >= 1 && a.x + a.w < 128 && a.y + a.h < 128).toBe(true);
      for (const b of boxes.slice(i + 1)) {
        expect(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y).toBe(true);
      }
    }
  });

  it('says so when a box can never fit', () => {
    expect(createShelves(64)(80, 10)).toBeNull();
    expect(createShelves(64)(10, 80)).toBeNull();
  });
});
