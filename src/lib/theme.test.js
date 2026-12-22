import { describe, expect, it } from 'vitest';
import { contrast, lineColorOnDark, lineColorOnLight } from './theme.js';

describe('lineColorOnLight', () => {
  it('deepens the yellow that would be lost, and leaves other lines alone', () => {
    expect(contrast(lineColorOnLight('#FFD300'), '#ffffff')).toBeGreaterThan(contrast('#FFD300', '#ffffff'));
    for (const hex of ['#E32017', '#F3A9BB', '#95CDBA', '#000000']) expect(lineColorOnLight(hex)).toBe(hex);
    expect(lineColorOnLight(undefined)).toBe(undefined);
  });
});

describe('lineColorOnDark', () => {
  it('leaves a colour that already stands out alone', () => {
    for (const hex of ['#FFD300', '#F3A9BB', '#EF9600']) expect(lineColorOnDark(hex)).toBe(hex);
  });

  it('lightens a dark colour and keeps its hue', () => {
    const piccadilly = lineColorOnDark('#003688');
    expect(contrast(piccadilly, '#23262b')).toBeGreaterThan(3);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(piccadilly.slice(i, i + 2), 16));
    expect(b).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(r);
  });

  it('turns black lines white, and passes anything that is not a hex through', () => {
    expect(lineColorOnDark('#000000')).toBe('#ffffff');
    expect(lineColorOnDark('#1D1D1B')).toBe('#ffffff');
    expect(lineColorOnDark(undefined)).toBe(undefined);
  });
});
