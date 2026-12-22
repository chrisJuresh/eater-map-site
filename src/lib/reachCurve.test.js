import { describe, expect, it } from 'vitest';
import { reachCurve } from './reachCurve.js';

const TIMES = Array.from({ length: 19 }, (_, i) => i * 5);
// As counted from each, every five minutes to ninety.
const GRAYS = [0, 0, 0, 0, 0, 0, 1, 1, 1, 3, 14, 67, 141, 250, 394, 612, 1076, 1306, 1532];
const TRAFALGAR = [0, 30, 85, 235, 323, 495, 710, 973, 1255, 1539, 1781, 1991, 2103, 2148, 2170, 2184, 2196, 2210, 2212];
const NOWHERE = TIMES.map(() => 0);

describe('reachCurve', () => {
  it.each([['Grays', GRAYS], ['Trafalgar Square', TRAFALGAR], ['nowhere near', NOWHERE]])('never goes down, or out of the box: %s', (_, counts) => {
    const { heightAt } = reachCurve(TIMES, counts, 100, 140);
    let last = 0;
    for (let x = 0; x <= 140; x += 0.25) {
      const y = heightAt(x);
      expect(y).toBeGreaterThanOrEqual(last - 1e-9);
      expect(y).toBeLessThanOrEqual(1 + 1e-9);
      last = y;
    }
    expect(last).toBe(1);
  });

  it('lies flat until there is somewhere to go, then leaves the ground without a jump', () => {
    const { heightAt, start } = reachCurve(TIMES, GRAYS, 100, 140);
    expect(start).toBe(25);
    expect(heightAt(25)).toBe(0);
    expect(heightAt(30)).toBeGreaterThan(0.02);
    for (let x = 25; x < 45; x += 1) expect(heightAt(x + 1) - heightAt(x)).toBeLessThan(0.02);
  });

  it('starts at once where there are places from the off', () => {
    expect(reachCurve(TIMES, TRAFALGAR, 100, 140).start).toBe(0);
  });
});
