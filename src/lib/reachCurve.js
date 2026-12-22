/** The line on the travel time dial: how many places are in reach, by minutes away.
 *
 *  Heights go by the square root of the count, against the count at the longest time you
 *  can choose. To plain scale, the first dozen places (all there is for most of an hour from
 *  the edge of London) would lie flat along the bottom under the thousands in the middle.
 *  It passes exactly through every time you can stop at, and curves between them without
 *  ever going down. */

/** The longest time stands this high; the rest is the rise to no limit at all. */
const LONGEST = 0.8;

/** `counts[i]` is how many places are within `times[i]`; `anywhere` is where on the dial
 *  no limit is, and `end` how far the line carries on. */
export function reachCurve(times, counts, anywhere, end) {
  const most = Math.max(1, counts.at(-1));
  const xs = [...times, anywhere, end];
  const ys = [...counts.map((n) => LONGEST * Math.sqrt(n / most)), 1, 1];
  const steps = xs.slice(1).map((x, i) => (ys[i + 1] - ys[i]) / (x - xs[i]));
  // Level wherever a side is level, and never steeper than would overshoot.
  const slopes = xs.map((_, i) => {
    const [a, b] = [steps[i - 1] ?? steps[i], steps[i] ?? steps[i - 1]];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });

  /** The last time with nothing in reach: the line starts there. */
  const start = xs[Math.max(0, counts.findLastIndex((n) => !n))];

  function heightAt(x) {
    const i = Math.max(0, Math.min(xs.length - 2, xs.findLastIndex((at) => at <= x)));
    const width = xs[i + 1] - xs[i];
    const t = Math.max(0, Math.min(1, (x - xs[i]) / width));
    const u = 1 - t;
    return (
      ys[i] * u * u * (1 + 2 * t) + ys[i + 1] * t * t * (3 - 2 * t) + width * t * u * (slopes[i] * u - slopes[i + 1] * t)
    );
  }

  const down = (y) => +(100 - y * 100).toFixed(3);
  let path = `M${xs[0]} ${down(ys[0])}`;
  for (let i = 0; i < xs.length - 1; i += 1) {
    const third = (xs[i + 1] - xs[i]) / 3;
    path += `C${xs[i] + third} ${down(ys[i] + slopes[i] * third)} ${xs[i + 1] - third} ${down(ys[i + 1] - slopes[i + 1] * third)} ${xs[i + 1]} ${down(ys[i + 1])}`;
  }
  return { path, start, heightAt };
}
