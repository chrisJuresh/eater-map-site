import { describe, expect, it } from 'vitest';
import { flatten, metresAcross, onSouthBank } from './river.js';

const at = (lat, lon) => flatten({ lat, lon });

describe('the Thames', () => {
  it('knows which bank a place is on, round every bend', () => {
    expect(onSouthBank(at(51.5136, -0.1365))).toBe(false); // Soho
    expect(onSouthBank(at(51.5055, -0.0754))).toBe(true); // Tower Bridge, south end
    expect(onSouthBank(at(51.5054, -0.0235))).toBe(false); // Canary Wharf
    expect(onSouthBank(at(51.4826, -0.0077))).toBe(true); // Greenwich
    expect(onSouthBank(at(51.4613, -0.3037))).toBe(true); // Richmond
    expect(onSouthBank(at(51.4816, -0.191))).toBe(false); // Chelsea
    expect(onSouthBank(at(51.4627, -0.1149))).toBe(true); // Brixton
  });

  it('goes round by a crossing', () => {
    // Wapping to Rotherhithe is a few hundred metres of water, and a long way on foot.
    const [wapping, rotherhithe] = [at(51.5043, -0.0558), at(51.5007, -0.0525)];
    expect(Math.hypot(wapping.x - rotherhithe.x, wapping.y - rotherhithe.y)).toBeLessThan(500);
    expect(metresAcross(wapping, rotherhithe)).toBeGreaterThan(2000);
    // Embankment to the Festival Hall has a footbridge.
    expect(metresAcross(at(51.5074, -0.1223), at(51.5058, -0.1168))).toBeLessThan(600);
  });
});
