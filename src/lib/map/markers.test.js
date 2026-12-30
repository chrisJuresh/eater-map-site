import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FAN_GAP, MARKER_PADDING, SELECTED_MARKER_RADIUS, markerRadius } from '../constants.js';
import { stackOffset } from './fan.js';
import { MarkerRenderer, clusterRaised, flatCamera, lookOf, wrapName } from './markers.js';

// Restaurants are placed in px at zoom 16 around the middle of a fake map, whose
// `project` is the real Web Mercator maths, so zooming spreads them as it would.
const LAT = 51.5;
const LON = -0.1;
const at = (id, px = 0, py = 0, extra = {}) => ({
  id,
  lon: LON + (px / (512 * 2 ** 16)) * 360,
  lat: LAT - (py / (512 * 2 ** 16)) * 360 * Math.cos((LAT * Math.PI) / 180),
  offsetX: 0,
  offsetY: 0,
  ...extra
});
const mercator = (lon, lat) => {
  const sin = Math.sin((lat * Math.PI) / 180);
  return [(lon + 180) / 360, 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)];
};

function setup(restaurants, { zoom = 16, statuses } = {}) {
  const view = { zoom, restaurants, selected: null };
  const map = {
    getZoom: () => view.zoom,
    project: ([lon, lat]) => {
      const [x, y] = mercator(lon, lat);
      const [cx, cy] = mercator(LON, LAT);
      const scale = 512 * 2 ** view.zoom;
      return { x: 200 + (x - cx) * scale, y: 200 + (y - cy) * scale };
    }
  };
  const renderer = new MarkerRenderer({
    map,
    host: {},
    read: () => ({ restaurants: view.restaurants, selected: view.selected, userLocation: null, statuses, eater38: view.eater38, within: view.within, journeys: view.journeys })
  });
  /** Run the animation: `frames` of 1/60s, or until it comes to rest. */
  const run = (frames = 400) => {
    for (let i = 0; i < frames; i++) {
      renderer.updateFan();
      if (!renderer.step(1 / 60)) return i;
    }
    return frames;
  };
  const select = (restaurant) => {
    view.selected = restaurant;
    return run();
  };
  const placed = () => Object.fromEntries(renderer.placeMarkers().map((m) => [m.restaurant.id, m]));
  const members = () => renderer.fan?.members.map((m) => m.restaurant.id).sort() ?? [];
  return { view, renderer, run, select, placed, members };
}

const stack = () => [at('a'), at('b', 4), at('c', 0, 6)];

describe('tapping', () => {
  it('selects the nearest marker, and asks for the lines popup on empty map', () => {
    const { renderer } = setup([at('a'), at('b', 60)]);
    expect(renderer.activate({ x: 202, y: 200 }, { touch: true }).restaurant.id).toBe('a');
    expect(renderer.activate({ x: 255, y: 200 }, { touch: true }).restaurant.id).toBe('b');
    expect(renderer.activate({ x: 600, y: 600 }, { touch: true })).toEqual({ type: 'lines' });
  });

  it('prefers an open restaurant to a closed one in the same spot', () => {
    const [open, shut] = [at('z-open'), at('a-shut', 2)];
    const statuses = new Map([[shut, { state: 'shut', faded: true }]]);
    const { renderer } = setup([shut, open], { statuses });
    expect(renderer.hitTest({ x: 202, y: 200 }, true).id).toBe('z-open');
  });

  it('draws closed restaurants on their own layer, unless raised', () => {
    const [shut, plain] = [at('a'), at('c', 180)];
    const statuses = new Map([[shut, { state: 'paused', faded: true }]]);
    const { renderer, select, placed } = setup([shut, plain], { statuses });
    const layer = (id) => renderer.layerOf(placed()[id]);
    expect(['a', 'c'].map(layer)).toEqual(['closed', 'regular']);
    select(shut);
    expect(layer('a')).toBe('raised');
  });

  it('draws and presses the Eater 38 over every other restaurant, even when closed', () => {
    const [open, shut, plain] = [at('z', 90, 0, { priceRange: '$' }), at('y', 0, 0, { priceRange: '$$' }), at('a', 2)];
    const statuses = new Map([[shut, { state: 'shut', faded: true }]]);
    const { renderer, placed } = setup([open, shut, plain], { statuses });
    expect(['z', 'y', 'a'].map((id) => renderer.layerOf(placed()[id]))).toEqual(['listed', 'listed', 'regular']);
    expect(renderer.listedOpacity(shut)).toBeLessThan(renderer.listedOpacity(open));
    expect(renderer.hitTest({ x: 202, y: 200 }, true)).toBe(shut);
  });

  it('does not draw a restaurant as open when nobody knows that it is', () => {
    const open = { state: 'open', faded: false };
    const unknown = { state: 'unknown', faded: false };
    expect(lookOf(open, {})).toBe('open');
    expect(lookOf(open, { mayHaveClosed: true })).toBe('check');
    expect(lookOf(unknown, {})).toBe('check');
    expect(lookOf(unknown, {}, true)).toBe('open'); // at any time, hours do not matter
    expect(['shut', 'late', 'paused', 'gone'].map((state) => lookOf({ state, faded: true }, {}))).toEqual(['closed', 'late', 'paused', 'gone']);
  });

  it('presses a fanned dot where it is drawn, not where it came from', () => {
    const data = stack();
    const { renderer, select, placed } = setup(data);
    select(data[0]);
    for (const { restaurant, x, y } of Object.values(placed())) {
      expect(renderer.activate({ x, y }, { touch: true }).restaurant.id).toBe(restaurant.id);
      expect(renderer.activate({ x: x + 8, y: y - 8 }, { touch: true }).restaurant.id).toBe(restaurant.id);
    }
  });

  it('presses the nearest dot in a pile too crowded to open, and opens it closer in', () => {
    // Pairs, 25px from the next: all one crowd at 16, and 100px apart at 18.
    const data = Array.from({ length: 40 }, (_, i) => at(`r${i}`, (i % 5) * 25, Math.floor((i % 20) / 5) * 25 + (i < 20 ? 0 : 3)));
    const { view, renderer, select, run } = setup(data);
    select(data[7]);
    expect(renderer.isFanOpen()).toBe(false);
    view.zoom = 18;
    run();
    expect(renderer.isFanOpen()).toBe(true);
  });
});

describe('within a travel time', () => {
  const setupWithin = () => {
    const [near, far, unknown] = [at('near'), at('far', 60), at('unknown', 120)];
    const all = setup([near, far, unknown]);
    all.view.journeys = new Map([[near, { minutes: 12 }], [far, { minutes: 50 }]]);
    all.run();
    const sizes = () => [near, far, unknown].map((r) => all.renderer.restRadiusOf(r));
    return { ...all, near, far, unknown, sizes };
  };

  it('shrinks the places further off to specks on the lowest layer, and brings them back', () => {
    const { view, renderer, run, sizes, far, near } = setupWithin();
    const full = sizes();
    view.within = 30;
    run();
    const [a, b, c] = sizes();
    expect(a).toBe(full[0]);
    expect(b).toBeLessThan(full[1] * 0.7);
    expect(c).toBe(b); // nobody knows how far: not somewhere to send you
    expect(renderer.layerOf({ restaurant: far })).toBe('far');
    expect(renderer.layerOf({ restaurant: near })).not.toBe('far');
    view.within = null;
    run();
    expect(sizes()).toEqual(full);
  });

  it('sweeps out from where you are, never jumping', () => {
    const { view, renderer, run, sizes } = setupWithin();
    view.within = 30;
    run();
    view.within = 60;
    let last = sizes()[1];
    let frames = 0;
    while (run(1)) {
      const size = sizes()[1];
      expect(size).toBeGreaterThanOrEqual(last);
      expect(size - last).toBeLessThan(2.5);
      last = size;
      if (++frames > 400) throw new Error('never came to rest');
    }
    expect(frames).toBeGreaterThan(5);
    expect(renderer.edge).toBe(60);
  });

  it('goes on out to the furthest place, and comes in from it, in one wave', () => {
    const places = Array.from({ length: 40 }, (_, i) => at(`p${i}`, i * 8));
    const { view, renderer, run } = setup(places);
    view.journeys = new Map(places.map((r, i) => [r, { minutes: 3 + i * 5 }])); // to 198 minutes
    renderer.lastVisible = places; // as if drawn
    run();
    const nearness = () => places.map((r) => renderer.nearnessOf(r));
    const sweep = () => {
      let last = nearness();
      let frames = 0;
      for (let more = true; more; frames += 1) {
        if (frames > 400) throw new Error('never came to rest');
        more = run(1);
        const now = nearness();
        // Never more than a few part way or changing at once, and always the nearest first.
        expect(now.filter((n, i) => Math.abs(n - last[i]) > 0.01).length).toBeLessThanOrEqual(5);
        expect(now.every((n, i) => !i || n <= now[i - 1])).toBe(true);
        expect(Math.max(...now.map((n, i) => Math.abs(n - last[i])))).toBeLessThan(0.6);
        last = now;
      }
      return last;
    };
    view.within = 90;
    expect(sweep()).toEqual(places.map((_, i) => Number(3 + i * 5 <= 90)));
    view.within = null;
    expect(sweep()).toEqual(places.map(() => 1));
  });

  it('leaves the restaurant you have opened alone', () => {
    const { view, renderer, select, far, placed } = setupWithin();
    view.within = 30;
    select(far);
    expect(renderer.layerOf(placed().far)).toBe('raised');
  });
});

describe('the Eater 38 on their own', () => {
  // Letters 7px wide: there is no canvas here to measure them.
  beforeAll(() => vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ measureText: (text) => ({ width: text.length * 7 }) }) }) }));
  afterAll(() => vi.unstubAllGlobals());

  it('are named, and pressed by their names, until they are switched off', () => {
    const [listed, plain] = [at('a', 0, 0, { priceRange: '$$', name: 'Planque' }), at('b', 0, 90, { name: 'Other' })];
    const { view, renderer, run } = setup([listed, plain]);
    run();
    expect(renderer.names.size).toBe(0);
    view.eater38 = true;
    run();
    expect([...renderer.names]).toEqual([['a', { side: 'right', alpha: 1 }]]);
    expect(renderer.hitTest({ x: 200 + 55, y: 200 })).toBe(listed);
    view.eater38 = false;
    run();
    expect(renderer.names.size).toBe(0);
    expect(renderer.hitTest({ x: 200 + 55, y: 200 })).toBe(null);
  });

  it('have long names on two lines, split where they come out shortest', () => {
    const measure = (text) => text.length * 7;
    expect(wrapName('Ikoyi', measure)).toEqual(['Ikoyi']);
    expect(wrapName('St John Bread and Wine', measure)).toEqual(['St John Bread', 'and Wine']);
  });

  it('grow, without jumping, and the rest never do', () => {
    const [listed, plain] = [at('a', 0, 0, { priceRange: '$$' }), at('b', 90)];
    const { view, renderer, run } = setup([listed, plain], { zoom: 10 });
    const usual = markerRadius(10);
    run();
    expect(renderer.radiusOf(listed)).toBe(usual);
    view.eater38 = true;
    renderer.step(1 / 60);
    expect(renderer.radiusOf(listed)).toBeGreaterThan(usual);
    expect(renderer.radiusOf(listed)).toBeLessThan(usual * 1.6);
    run();
    expect(renderer.radiusOf(listed)).toBeGreaterThan(usual * 2);
    expect(renderer.radiusOf(plain)).toBe(usual);
    view.eater38 = false;
    run();
    expect(renderer.radiusOf(listed)).toBe(usual);
  });

  it('open into a fan when their bigger dots overlap', () => {
    const data = [at('a', 0, 0, { priceRange: '$' }), at('b', 20 * 2 ** 4, 0, { priceRange: '$$' })]; // 20px apart at zoom 12
    const { view, select, members, run } = setup(data, { zoom: 12 });
    select(data[0]);
    expect(members()).toEqual([]);
    view.eater38 = true;
    run();
    expect(members()).toEqual(['a', 'b']);
  });
});

describe('the fan follows the selection', () => {
  it('opens on a stack and leaves the tapped dot in place', () => {
    const data = stack();
    const { select, placed, members } = setup(data);
    const before = placed().a;
    select(data[0]);
    expect(members()).toEqual(['a', 'b', 'c']);
    const after = placed();
    expect(after.a.x).toBeCloseTo(before.x, 3);
    expect(after.a.y).toBeCloseTo(before.y, 3);
    expect(Math.hypot(after.b.x - after.a.x, after.b.y - after.a.y)).toBeGreaterThan(FAN_GAP - 1);
  });

  it('does not reshuffle while you tap through its dots', () => {
    const data = [at('a'), at('b', 20), at('c', 45)];
    const { renderer, select } = setup(data);
    select(data[0]);
    const fan = renderer.fan;
    select(data[2]);
    expect(renderer.fan).toBe(fan);
    select(data[1]);
    expect(renderer.fan).toBe(fan);
  });

  it('closes on deselect, with every dot travelling home', () => {
    const data = stack();
    const { renderer, select, placed } = setup(data);
    select(data[0]);
    expect(select(null)).toBeGreaterThan(5); // it takes some frames, i.e. it moves
    expect(renderer.isFanOpen()).toBe(false);
    expect(renderer.motion.size).toBe(0);
    for (const { x, y, home } of Object.values(placed())) expect({ x, y }).toEqual(home);
  });

  it('does not open for a lone dot or one the filter has removed', () => {
    const data = stack();
    const { view, renderer, select } = setup([at('x', 300)]);
    select(view.restaurants[0]);
    expect(renderer.isFanOpen()).toBe(false);
    select(data[0]);
    expect(renderer.isFanOpen()).toBe(false);
  });

  it('drops filtered-out dots, and re-forms around the selection if the anchor goes', () => {
    const data = stack();
    const { view, renderer, select, run, members } = setup(data);
    select(data[0]);
    view.restaurants = [data[0], data[2]];
    run();
    expect(members()).toEqual(['a', 'c']);
    view.restaurants = data;
    select(data[1]);
    view.restaurants = [data[1], data[2]];
    run();
    expect(members()).toEqual(['b', 'c']);
    expect(renderer.fan.anchor.id).toBe('b');
  });
});

describe('zooming with a fan open', () => {
  it('never makes a dot jump, all the way in and back out', () => {
    const data = [at('a'), at('b', 5), at('c', 12, 8), at('d', -18, 4), at('e', 30, -20), at('f', 70, 5)];
    const { view, renderer, select, placed, members } = setup(data, { zoom: 15 });
    select(data[0]);
    expect(members().length).toBeGreaterThan(3);

    let before = placed();
    let furthest = 0;
    const pinch = (step, until) => {
      while (step > 0 ? view.zoom < until : view.zoom > until) {
        const homes = Object.fromEntries(data.map((r) => [r.id, renderer.homePx(r)]));
        view.zoom += step;
        renderer.updateFan();
        renderer.step(1 / 60);
        const now = placed();
        for (const { id } of data) {
          // Movement beyond what the map itself did under the dot this frame.
          const mapX = now[id].home.x - homes[id].x;
          const mapY = now[id].home.y - homes[id].y;
          furthest = Math.max(furthest, Math.hypot(now[id].x - before[id].x - mapX, now[id].y - before[id].y - mapY));
        }
        before = now;
      }
    };
    pinch(0.03, 19.3); // past the map's own limit, where even the closest pair has parted
    expect(renderer.isFanOpen()).toBe(false);
    pinch(-0.03, 13);
    expect(members()).toHaveLength(6); // few enough to open however far out
    expect(furthest).toBeLessThan(8);
  });

  it('gives much the same fan at a zoom however you arrived there', () => {
    const data = [at('a'), at('b', 5), at('c', 12, 8), at('d', -18, 4)];
    const { view, select, run, placed } = setup(data);
    select(data[0]);
    const first = placed();
    for (const zoom of [16.8, 15.2, 16]) {
      view.zoom = zoom;
      run();
    }
    for (const id of ['a', 'b', 'c', 'd']) {
      expect(Math.hypot(placed()[id].x - first[id].x, placed()[id].y - first[id].y)).toBeLessThan(3);
    }
  });

  it('glides rather than hops as a big pile opens and spreads', () => {
    // Uneven, like real streets: a regular grid would be too kind.
    const data = Array.from({ length: 90 }, (_, i) => at(`r${i}`, (((i * 37) % 101) - 37) * 1.5, (((i * 61) % 97) - 61) * 1.5));
    data.unshift(at('middle'), at('beside', 2));
    const { view, renderer, select, run } = setup(data, { zoom: 15 });
    select(data[0]);
    expect(renderer.isFanOpen()).toBe(false);
    const speeds = [];
    let before = null;
    let most = 0;
    while (view.zoom < 19) {
      view.zoom += 0.02;
      run(1);
      most = Math.max(most, renderer.fan?.members.length ?? 0);
      const now = new Map([...renderer.motion].map(([id, { x, y }]) => [id, { x, y }]));
      for (const [id, { x, y }] of before ?? []) {
        const to = now.get(id) ?? { x: 0, y: 0 };
        speeds.push(Math.hypot(to.x - x, to.y - y));
      }
      before = now;
    }
    expect(most).toBeGreaterThan(5);
    speeds.sort((a, b) => a - b);
    expect(speeds[Math.floor(speeds.length * 0.95)]).toBeLessThan(4);
  });

  it('hands over to the selected dot once it has parted from the anchor', () => {
    const data = [at('a'), at('b', 24), at('c', 26, 3)];
    const { view, renderer, select, run, members } = setup(data);
    select(data[0]);
    select(data[1]);
    expect(renderer.fan.anchor.id).toBe('a');
    view.zoom = 17; // b is now 48px from a, but still on top of c
    run();
    expect(renderer.fan.anchor.id).toBe('b');
    expect(members()).toEqual(['b', 'c']);
  });
});

describe('selectionBox', () => {
  it('covers the whole fan with room to spare, and just the dot without one', () => {
    const data = [...stack(), at('lone', 150)];
    const { renderer, select, placed } = setup(data);
    expect(renderer.selectionBox()).toBeNull();
    select(data[0]);
    const box = renderer.selectionBox();
    for (const id of ['a', 'b', 'c']) {
      expect(placed()[id].x - box.left).toBeGreaterThan(SELECTED_MARKER_RADIUS);
      expect(box.bottom - placed()[id].y).toBeGreaterThan(SELECTED_MARKER_RADIUS);
    }
    select(data[3]);
    const dot = renderer.selectionBox();
    expect(dot.right - dot.left).toBeLessThan(70);
  });
});

describe('what is redrawn together', () => {
  const dot = (x, y, home = { x, y }) => ({ x, y, home });

  it('keeps dots that are far apart in pictures of their own', () => {
    expect(clusterRaised([dot(0, 0), dot(300, 0)], 30)).toHaveLength(2);
  });

  it('joins dots that overlap, including two that only a third connects', () => {
    const clusters = clusterRaised([dot(0, 0), dot(100, 0), dot(50, 0)], 30);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].markers).toHaveLength(3);
    expect(clusters[0].box).toEqual({ left: -30, right: 130, top: -30, bottom: 30 });
  });

  it('leaves room for the line back to where a dot came from', () => {
    expect(clusterRaised([dot(100, 0, { x: 0, y: 50 })], 10)[0].box).toEqual({ left: -10, right: 110, top: -10, bottom: 60 });
  });
});

// Every shortcut the renderer takes, against the plain way of doing the same thing.

const random = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

/** A map that can also be turned. */
function cameraMap({ zoom = 12, lon = LON, lat = LAT, bearing = 0, moving = false } = {}) {
  const camera = { zoom, lon, lat, bearing, moving };
  return {
    camera,
    getZoom: () => camera.zoom,
    getCenter: () => ({ lng: camera.lon, lat: camera.lat }),
    getBearing: () => camera.bearing,
    getPitch: () => 0,
    isMoving: () => camera.moving,
    triggerRepaint: () => {},
    project: ([lng, lat]) => {
      const [x, y] = mercator(lng, lat);
      const [cx, cy] = mercator(camera.lon, camera.lat);
      const scale = 512 * 2 ** camera.zoom;
      const [dx, dy] = [(x - cx) * scale, (y - cy) * scale];
      const [cos, sin] = [Math.cos(camera.bearing), Math.sin(camera.bearing)];
      return { x: 200 + dx * cos - dy * sin, y: 300 + dx * sin + dy * cos };
    }
  };
}

describe('the camera as a scale and a shift', () => {
  it('puts places where the map does, at every zoom', () => {
    const next = random(7);
    for (let zoom = 5; zoom <= 18; zoom += 0.37) {
      const map = cameraMap({ zoom, lon: -5 + next() * 6, lat: 50 + next() * 6 });
      const { scale, x, y } = flatCamera(map);
      for (let i = 0; i < 50; i++) {
        const [lon, lat] = [-6 + next() * 8, 50 + next() * 8];
        const [wx, wy] = mercator(lon, lat);
        const right = map.project([lon, lat]);
        expect(Math.abs(wx * scale + x - right.x)).toBeLessThan(0.001);
        expect(Math.abs(wy * scale + y - right.y)).toBeLessThan(0.001);
      }
    }
  });

  it('is not used on a map that is turned, however slightly, and the dots still go where the map says', () => {
    expect(flatCamera(cameraMap({ bearing: 0.00001 }))).toBeNull();
    const map = cameraMap({ bearing: 0.5 });
    expect(flatCamera(map)).toBeNull();
    const restaurants = [at('a', 0, 0, { offsetX: 9 }), at('b', 900, -400)];
    const renderer = new MarkerRenderer({ map, host: {}, read: () => ({ restaurants }) });
    for (const { restaurant, x, y } of renderer.placeMarkers()) {
      const point = map.project([restaurant.lon, restaurant.lat]);
      const offset = stackOffset(restaurant, 12);
      expect(x).toBeCloseTo(point.x + offset.x, 6);
      expect(y).toBeCloseTo(point.y + offset.y, 6);
    }
  });
});

describe('a frame', () => {
  const [WIDTH, HEIGHT] = [400, 600];
  let now = 0;
  let idle = [];
  let canvases = 0;
  const ctx = new Proxy({}, { get: (_, key) => (key === 'measureText' ? (text) => ({ width: text.length * 7 }) : () => {}), set: () => true });

  beforeAll(() => {
    vi.stubGlobal('window', { devicePixelRatio: 2 });
    vi.stubGlobal('document', { createElement: () => ((canvases += 1), { getContext: () => ctx }) });
    vi.stubGlobal('requestIdleCallback', (job) => idle.push(job));
    vi.stubGlobal('cancelIdleCallback', (id) => (idle[id - 1] = null));
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Takes note of what it is asked to draw. */
  function fakePainter() {
    const painter = {
      gl: { drawingBufferWidth: WIDTH, drawingBufferHeight: HEIGHT },
      dots: {}, names: {}, atlas: { sheet: {} }, groups: [], loads: 0,
      begin() {}, seatAll() {}, seatAhead: () => false, fits: () => true, holds: () => true,
      load(batch, count, xs, ys, sprites, alphas) {
        if (batch === painter.dots) painter.loads += 1;
        batch.items = Array.from({ length: count }, (_, i) => ({ x: xs[i], y: ys[i], sprite: sprites[i], alpha: alphas[i] }));
      },
      prepareGroup(index, batch, from, to, above = to, shiftX = 0, shiftY = 0) {
        const shown = (first, end) =>
          (batch.items ?? []).slice(first, end).map((item) => ({ ...item, x: item.x + shiftX, y: item.y + shiftY })).filter(inSight);
        painter.groups[index] = to > from ? { items: shown(from, to), above: shown(to, above).map((item) => ({ ...item, alpha: 1 })) } : { items: [], above: [] };
      }
    };
    return painter;
  }
  const inSight = ({ x, y }) => x >= -MARKER_PADDING && x <= WIDTH + MARKER_PADDING && y >= -MARKER_PADDING && y <= HEIGHT + MARKER_PADDING;

  function setupFrames(restaurants, camera, extra = {}) {
    idle = [];
    const map = cameraMap(camera);
    const view = { restaurants, selected: null, statuses: null, journeys: null, within: null, eater38: false, dark: false, ...extra };
    const counts = [];
    const renderer = new MarkerRenderer({ map, host: { clientWidth: WIDTH, clientHeight: HEIGHT }, read: () => ({ ...view }), onVisibleCount: (count) => counts.push(count) });
    renderer.painter = fakePainter();
    const frame = (change = {}) => {
      Object.assign(map.camera, change);
      now += 1000 / 60;
      renderer.prepare();
    };
    const rest = () => {
      for (let i = 0; i < 200; i++) frame();
    };
    return { map, view, renderer, frame, rest, counts };
  }

  /** What a frame should draw, worked out one dot at a time. */
  function plainly({ map, view, renderer }) {
    const markers = view.restaurants
      .map((restaurant, index) => {
        const point = map.project([restaurant.lon, restaurant.lat]);
        const offset = stackOffset(restaurant, map.getZoom());
        const home = { x: point.x + offset.x, y: point.y + offset.y };
        const motion = renderer.motion.get(restaurant.id) ?? null;
        return { restaurant, index, home, motion, x: home.x + (motion?.x ?? 0), y: home.y + (motion?.y ?? 0) };
      })
      .filter((marker) => inSight(marker.home) || inSight(marker));
    const visible = markers.map((m) => m.restaurant);
    const count = markers.filter((m) => !renderer.statusOf(m.restaurant).faded).length;
    markers.sort((a, b) => a.y - b.y);
    const on = (...layers) =>
      layers.flatMap((layer) => markers.filter((m) => renderer.layerOf(m) === layer)).map((m) => ({
        x: m.x,
        y: m.y,
        sprite: renderer.getSprite(m.restaurant.priceRange, renderer.restRadiusOf(m.restaurant), renderer.lookOf(m.restaurant)),
        alpha: 1,
        opacity: renderer.listedOpacity(m.restaurant)
      }));
    const listed = on('listed').sort((a, b) => a.opacity - b.opacity);
    const groups = [on('far', 'gone', 'closed'), on('check'), on('regular'), listed];
    return {
      visible,
      count,
      raised: markers.filter((m) => renderer.layerOf(m) === 'raised').map((m) => m.restaurant.id),
      groups: groups.map((items, i) => ({
        items: items.map((item) => ({ ...item, alpha: i === 3 ? item.opacity : 1 })),
        // Nothing is cut out of a group with nothing in it.
        above: items.length ? groups.slice(i + 1).flat() : []
      }))
    };
  }

  function expectPlain(all) {
    const right = plainly(all);
    const { renderer, counts } = all;
    expect(renderer.lastVisible).toEqual(right.visible);
    expect(counts.at(-1)).toBe(right.count);
    expect(renderer.scene.clusters.flatMap((c) => c.markers.map((m) => m.restaurant.id)).sort()).toEqual(right.raised.sort());
    right.groups.forEach((group, i) => {
      for (const part of ['items', 'above']) {
        const drawn = renderer.painter.groups[i][part];
        expect(drawn.length).toBe(group[part].length);
        const wrong = drawn.findIndex((item, k) => {
          const should = group[part][k];
          return item.sprite !== should.sprite || Math.hypot(item.x - should.x, item.y - should.y) > 0.01 || Math.abs(item.alpha - should.alpha) > 1e-6;
        });
        expect(wrong).toBe(-1);
      }
    });
  }

  /** A town of them: some at one address, some level with each other, of every look. */
  function town(count = 300, seed = 3) {
    const next = random(seed);
    const states = ['open', 'open', 'unknown', 'late', 'shut', 'paused', 'gone'];
    const restaurants = Array.from({ length: count }, (_, i) => {
      const [px, py] = [Math.round((next() - 0.5) * 600) * 16, Math.round((next() - 0.5) * 60) * 160];
      return at(`r${i}`, px, py, {
        offsetX: next() < 0.2 ? (next() - 0.5) * 40 : 0,
        offsetY: next() < 0.2 ? (next() - 0.5) * 40 : 0,
        ...(next() < 0.1 ? { priceRange: '$'.repeat(1 + Math.floor(next() * 4)), name: `Place ${i}` } : {})
      });
    });
    const statuses = new Map(restaurants.map((r) => {
      const state = states[Math.floor(next() * states.length)];
      return [r, { state, faded: !['open', 'unknown'].includes(state) }];
    }));
    const journeys = new Map(restaurants.map((r) => [r, { minutes: next() * 90 }]));
    return { restaurants, statuses, journeys, next };
  }
  const setupTown = (camera) => {
    const { restaurants, statuses, journeys, next } = town();
    return { ...setupFrames(restaurants, camera, { statuses, journeys }), next };
  };

  it('draws the same dots, in the same order, as working each one out by itself: panning and pinching', () => {
    const all = setupTown({ zoom: 12, moving: true });
    for (let i = 0; i < 60; i++) {
      const pan = i % 20 < 12;
      all.frame(pan ? { lon: all.map.camera.lon + 0.0013, lat: all.map.camera.lat - 0.0004 } : { zoom: 12 + Math.sin(i) * 2 });
      expectPlain(all);
    }
  });

  it('…with a fan open, while a travel time sweeps over, and with only the Eater 38', () => {
    const all = setupTown({ zoom: 13 });
    const { view, frame, renderer } = all;
    frame();
    const listed = view.restaurants.filter((r) => r.priceRange);
    const changes = [
      () => (view.selected = renderer.lastVisible[5]),
      () => (view.within = 40),
      () => (view.selected = renderer.lastVisible[20]),
      () => (view.within = null),
      () => Object.assign(view, { selected: null, restaurants: listed, eater38: true }),
      () => Object.assign(view, { restaurants: view.restaurants.slice(1), dark: true, within: 30 })
    ];
    for (const change of changes) {
      change();
      for (let i = 0; i < 24; i++) {
        frame({ lon: all.map.camera.lon + (i % 3) * 0.0002, zoom: 13 + (i > 18 ? i / 40 : 0) });
        expectPlain(all);
      }
    }
  });

  it('…and on a map that is turned', () => {
    const all = setupTown({ zoom: 12, bearing: 0.4, moving: true });
    for (let i = 0; i < 5; i++) {
      all.frame({ lon: all.map.camera.lon + 0.001, bearing: 0.4 + i / 10 });
      expectPlain(all);
    }
  });

  it('puts the names of the Eater 38 elsewhere as the map turns, and back again', () => {
    const listed = (id, px, py) => at(id, px, py, { name: 'A long enough name', priceRange: '$$' });
    const town = [listed('a', 0, 0), listed('b', 640, 0), listed('c', 0, 640)];
    const { renderer, rest, frame } = setupFrames(town, { zoom: 12 }, { eater38: true });
    const sides = () => [...renderer.names].map(([id, { side }]) => `${id} ${side}`).sort();
    rest();
    const flat = sides();
    let turned = false;
    for (const bearing of [45, 90, 135, 180, 0]) {
      frame({ bearing });
      rest();
      const kept = sides();
      renderer.sides = renderer.scene = null; // work them out again
      rest();
      expect(kept).toEqual(sides());
      if (String(kept) !== String(flat)) turned = true;
    }
    expect(turned).toBe(true); // or this would show nothing
    expect(sides()).toEqual(flat);
  });

  it('fades the first dots in, once, and leaves them exactly as they are drawn', () => {
    const { renderer, view, frame, rest } = setupFrames([], { zoom: 12 });
    const town = [at('a'), at('b', 60)];
    const opacities = () => {
      const seen = [];
      Object.assign(renderer.painter, { drawGroup: (index, opacity) => (seen[index] = opacity) });
      renderer.paint();
      return seen;
    };
    rest();
    expect(renderer.arrived).toBe(0); // the wait for the restaurants does not use it up
    view.restaurants = town;
    let last = 0;
    for (let i = 0; i < 10; i++) {
      frame();
      const [, , , listed] = opacities();
      expect(listed).toBeGreaterThan(last);
      expect(listed).toBeLessThan(1);
      last = listed;
    }
    rest();
    const settled = opacities();
    expect(settled.slice(3)).toEqual([1, 1]);
    view.restaurants = town.slice(0, 1); // a filter
    frame();
    expect(opacities()).toEqual(settled);
  });

  it('replaces the painter, and clears up after the old one, when a style arrives without the layer', () => {
    const { renderer, map } = setupFrames([at('a')], { zoom: 12 });
    const old = Object.assign(renderer.painter, { destroy: vi.fn() });
    const layers = [];
    Object.assign(map, { getLayer: () => undefined, addLayer: (layer) => layers.push(layer) });
    renderer.attach();
    expect(old.destroy).not.toHaveBeenCalled();
    const gl = new Proxy({}, { get: (_, key) => (key === key.toUpperCase() ? key : () => ({})) });
    layers[0].onAdd(map, gl);
    expect(old.destroy).toHaveBeenCalledOnce();
    expect(renderer.painter).not.toBe(old);
  });

  it('sends the dots again for a pinch, but not for a pan until it has gone some way', () => {
    const { map, renderer, frame, rest } = setupTown({ zoom: 12, moving: true });
    const px = 360 / (512 * 2 ** 12);
    rest();
    const { painter } = renderer;
    const before = painter.loads;
    for (let i = 0; i < 10; i++) frame({ lon: map.camera.lon + 30 * px });
    expect(painter.loads).toBe(before);
    for (let i = 0; i < 10; i++) frame({ lon: map.camera.lon + 30 * px });
    expect(painter.loads).toBe(before + 1);
    frame({ zoom: 12.1 });
    expect(painter.loads).toBe(before + 2);
  });

  it('keeps level dots in the order of the list, and every other north to south, at every zoom', () => {
    const { restaurants } = town(400, 11);
    const { map, renderer } = setupFrames(restaurants, { zoom: 5 });
    for (const zoom of [5, 5.1, 7, 12, 12.05, 18, 9, 4]) {
      map.camera.zoom = zoom;
      const dots = renderer.dots();
      dots.sort();
      const right = restaurants.map((_, i) => i).sort((a, b) => dots.y[a] - dots.y[b] || a - b);
      expect([...dots.order]).toEqual(right);
    }
  });

  it('keeps a fanned dot that is on screen though its home is not, and one whose home is though it is not', () => {
    // At zoom 16 a px of `at` is a px on screen, and the middle of the map is at 200, 300.
    const edge = WIDTH - 200 + MARKER_PADDING;
    const inside = at('inside', edge - 2);
    const outside = at('outside', edge + 3);
    const all = setupFrames([inside, outside, at('away', edge + 200)], { zoom: 16 });
    all.frame();
    expect(all.renderer.lastVisible).toEqual([inside]);
    all.view.selected = outside; // `inside` is pushed off it, one way or the other
    all.rest();
    expect(all.renderer.fan.members).toHaveLength(2);
    expectPlain(all);
    const { motion } = all.renderer;
    Object.assign(motion.get('outside'), { x: -30 });
    Object.assign(motion.get('inside'), { x: 30 });
    all.renderer.updateFan = () => {};
    all.renderer.step = () => false;
    all.frame({ lon: all.map.camera.lon + 1e-9 });
    expect(all.renderer.lastVisible).toEqual([inside, outside]);
    expectPlain(all);
  });

  it('says what is on screen in a new array only when that has changed', () => {
    const { map, renderer, frame } = setupTown({ zoom: 12, lon: LON + 0.00003 }); // none right on the edge
    frame();
    const first = renderer.lastVisible;
    const copy = [...first];
    frame({ lon: map.camera.lon + 1e-9 });
    expect(renderer.lastVisible).toBe(first);
    frame({ lon: map.camera.lon + 0.03 });
    expect(renderer.lastVisible).not.toBe(first);
    expect(first).toEqual(copy);
  });

  it('presses the dot that going through all of them would', () => {
    const all = setupTown({ zoom: 13 });
    const { view, renderer, rest, next } = all;
    view.selected = view.restaurants[4];
    rest();
    let pressed = 0;
    for (let i = 0; i < 300; i++) {
      const point = { x: next() * WIDTH, y: next() * HEIGHT };
      const near = renderer.placeMarkers().map(({ restaurant, x, y }) => ({ restaurant, distance: Math.hypot(point.x - x, point.y - y) }));
      const inReach = near.filter(({ restaurant, distance }) => distance <= (restaurant === view.selected ? 17 : 13) + 22);
      const hit = renderer.hitTest(point, true);
      expect(Boolean(hit)).toBe(inReach.length > 0);
      if (!hit) continue;
      pressed += 1;
      // Never further than the nearest by more than the 4px within which a better place wins.
      const nearest = Math.min(...inReach.map((n) => n.distance));
      const alone = inReach.filter((n) => n.distance <= nearest + 4);
      if (alone.length === 1) expect(hit).toBe(alone[0].restaurant);
    }
    expect(pressed).toBeGreaterThan(50);
  });

  describe('drawing ahead', () => {
    const idleFor = (sprites) => idle.splice(0).forEach((job) => job?.({ timeRemaining: () => (sprites-- > 0 ? 10 : 0) }));
    const finish = () => {
      for (let i = 0; i < 500 && idle.some(Boolean); i++) idleFor(20);
    };
    const pinch = (frame) => {
      const before = canvases;
      for (let zoom = 10; zoom < 16; zoom += 0.05) frame({ zoom, moving: true });
      frame({ zoom: 12, moving: false });
      return canvases - before;
    };

    it('leaves a pinch nothing to draw, in either theme', () => {
      const { frame, view, rest } = setupTown({ zoom: 12 });
      rest();
      finish();
      expect(pinch(frame)).toBe(0);
      view.dark = true;
      frame();
      finish();
      expect(pinch(frame)).toBe(0);
    });

    it('stops while the map moves, and carries on after', () => {
      const { frame, renderer, rest } = setupTown({ zoom: 12 });
      rest();
      idleFor(2);
      expect(renderer.warming.queue.length).toBeGreaterThan(0);
      frame({ zoom: 12.01, moving: true });
      const before = canvases;
      idleFor(20);
      expect(canvases).toBe(before);
      expect(idle.some(Boolean)).toBe(false);
      frame({ moving: false });
      finish();
      expect(renderer.warming.done).toBe(true);
    });

    it('is called off when the map goes', () => {
      const { renderer, rest } = setupTown({ zoom: 12 });
      rest();
      expect(idle.some(Boolean)).toBe(true);
      renderer.destroy();
      expect(idle.some(Boolean)).toBe(false);
    });
  });
});
