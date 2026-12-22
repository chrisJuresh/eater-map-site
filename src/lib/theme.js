// Light or dark. The decision itself is taken by the inline script in app.html,
// before anything is painted, and lives in one place: `data-theme` on <html>.
// CSS reads the attribute; the canvas and the map, which CSS cannot reach, read it
// through here.

export function isDark() {
  return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
}

/** Switch between light and dark. Remembered, unless it matches the device. */
export function toggleTheme() {
  window.toggleTheme?.();
}

/** Call `onChange(dark)` whenever the theme changes. Returns a stop function. */
export function watchTheme(onChange) {
  const observer = new MutationObserver(() => onChange(isDark()));
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

// ---- Colours on a dark ground ---------------------------------------------------

export const toRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export const toHex = (rgb) =>
  `#${rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;

function luminance(hex) {
  const [r, g, b] = toRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two #rrggbb colours. */
export function contrast(a, b) {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

/** The same hue, `lightness` 0–1. */
function withLightness(hex, lightness) {
  const rgb = toRgb(hex).map((v) => v / 255);
  const max = Math.max(...rgb);
  const min = Math.min(...rgb);
  const l = (max + min) / 2;
  const saturation = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  const chroma = saturation * (1 - Math.abs(2 * lightness - 1));
  return toHex(rgb.map((v) => (lightness + (max === min ? 0 : ((v - l) / (max - min)) * chroma)) * 255));
}

/** Luminance a rail line needs to stand out on the dark map and the dark glass. */
const LINE_LUMINANCE = 0.2;

/** A rail line's colour on a dark ground: its own hue, made lighter only as far as
 *  it takes to be seen. The blacks (Northern line, Grand Central) have no hue to keep
 *  and turn white, as on TfL's own dark maps; a mid grey would pass for the Jubilee. */
export function lineColorOnDark(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex ?? '')) return hex;
  if (Math.max(...toRgb(hex)) < 0x38) return '#ffffff';
  let color = hex;
  for (let l = 0.3; l < 0.9 && luminance(color) < LINE_LUMINANCE; l += 0.02) {
    const lighter = withLightness(hex, l);
    if (luminance(lighter) > luminance(color)) color = lighter;
  }
  return color;
}

/** The most luminance a rail line can have and still show on the light map. */
const LINE_LUMINANCE_LIGHT = 0.6;

/** A rail line's colour on the light map: its own, made deeper only as far as it takes
 *  to be seen. In practice that is the Circle line's yellow and little else. */
export function lineColorOnLight(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex ?? '')) return hex;
  let color = hex;
  for (let l = 0.7; l > 0.3 && luminance(color) > LINE_LUMINANCE_LIGHT; l -= 0.01) {
    const deeper = withLightness(hex, l);
    if (luminance(deeper) < luminance(color)) color = deeper;
  }
  return color;
}
