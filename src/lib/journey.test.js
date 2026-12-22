import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUS, RAIL, buildNetwork, journeysTo, search } from './journey.js';

// Up a road in south London, well away from the river.
const KM = 1 / 110.574;
const at = (km) => ({ lat: 51.35 + km * KM, lon: -0.1 });
const point = (km) => [at(km).lat, at(km).lon];
const always = () => [0, 1, 2].map(() => Array(24).fill(1));
const steps = (list) => list.map((value, i) => value - (i ? list[i - 1] : 0));
const every = (perHour) => perHour.toString(36).repeat(72);

// Four stations up a line, 4 km apart. Every train runs to C; one in four goes on to D.
const TRUNK = 12;
const BRANCH = 3;
const line = { id: 'x', hours: always(), hops: [0, 1, 5, TRUNK, 1, 2, 5, TRUNK, 2, 3, 5, BRANCH] };
const data = { stations: [point(0), point(4), point(8), point(12)], lines: [line] };
const network = buildNetwork(data);
const t = { board: 2, change: 4, exit: 2, waitMax: 15, busBoard: 1, busWaitMax: 15, walkSpeed: 60 };
const to = (net, station, moment = {}) => search(net, at(0), moment, t).minutes[station];

describe('by rail', () => {
  it('counts getting in, half the gap between trains, the ride, and getting out', () => {
    expect(to(network, 2)).toBeCloseTo(2 + 30 / TRUNK + 10 + 2);
  });

  it('waits for a train that goes your way, once', () => {
    expect(to(network, 3)).toBeCloseTo(2 + 30 / BRANCH + 15 + 2);
  });

  it('walks the last stretch from the nearest station', () => {
    const [{ minutes, made }] = journeysTo(network, at(0), [at(8.6)], {}, t);
    expect(minutes).toBe(Math.round(to(network, 2) + 10));
    expect(made).toBe(RAIL);
  });

  it('changes line inside the station', () => {
    const other = { id: 'y', hours: always(), hops: [2, 3, 3, 30] };
    expect(to(buildNetwork({ ...data, lines: [line, other] }), 3)).toBeCloseTo(2 + 30 / TRUNK + 10 + 4 + 1 + 3 + 2);
  });

  it('knows when nothing is running', () => {
    const hours = always();
    hours[2][3] = 0;
    const sleepy = buildNetwork({ ...data, lines: [{ ...line, hours }] });
    expect(to(sleepy, 2, { minute: 180, dayType: 2 })).toBe(Infinity);
    expect(to(sleepy, 2, { minute: 180, dayType: 1 })).toBeLessThan(20);
  });

  it('goes by what is running today', () => {
    expect(to(network, 2, { trouble: () => 0 })).toBe(Infinity);
    expect(to(network, 2, { trouble: () => 0.5 })).toBeCloseTo(to(network, 2) + 30 / TRUNK);
    // Shut beyond B: still as far as B.
    const beyond = (_, from) => (from >= 1 ? 0 : 1);
    expect(to(network, 1, { trouble: beyond })).toBeCloseTo(to(network, 1));
    expect(to(network, 2, { trouble: beyond })).toBe(Infinity);
  });
});

describe('by bus', () => {
  // Stops at 0, 3 and 6 km; two routes over the same road, six an hour each.
  const stops = [0, 3, 6].map(point);
  const served = (...routes) =>
    buildNetwork({
      stations: [],
      lines: [],
      stops: { lat: steps(stops.map(([lat]) => Math.round(lat * 1e5))), lon: steps(stops.map(([, lon]) => Math.round(lon * 1e5))) },
      routes: routes.map(([minutes, perHour]) => ['1', steps([0, 1, 2]), steps(minutes), every(perHour)])
    });

  it('waits half the gap, then rides', () => {
    const [{ minutes, made }] = journeysTo(served([[0, 10, 20], 6]), at(0), [at(6)], {}, t);
    expect(minutes).toBe(1 + 5 + 20);
    expect(made).toBe(BUS);
  });

  it('takes whichever of two routes comes first', () => {
    expect(to(served([[0, 10, 20], 6], [[0, 10, 20], 6]), 2)).toBeCloseTo(1 + 2.5 + 20);
  });

  it('lets one pass that would take far longer', () => {
    expect(to(served([[0, 10, 20], 6], [[0, 30, 60], 6]), 2)).toBeCloseTo(to(served([[0, 10, 20], 6]), 2), 0);
  });

  it('stays off a route that is not running', () => {
    expect(to(served([[0, 10, 20], 0]), 2)).toBe(Infinity);
  });
});

describe('without a graph to go by', () => {
  it('guesses from the distance', () => {
    const [here, there] = journeysTo(null, at(0), [at(0), at(10)], {});
    expect(here).toEqual({ minutes: 0, made: 0 });
    expect(there.minutes).toBeCloseTo(45, 0);
  });

  it('allows for fast trains from further out', () => {
    const soho = { lat: 51.5136, lon: -0.1365 };
    const from = (lat, lon) => journeysTo(network, { lat, lon }, [soho], {})[0];
    // TfL's planner says 83 and 103 minutes; it does not go as far as Manchester.
    expect(Math.abs(from(51.2365, -0.5703).minutes - 83)).toBeLessThan(15); // Guildford
    expect(Math.abs(from(51.752, -1.2577).minutes - 103)).toBeLessThan(15); // Oxford
    const manchester = from(53.4794, -2.2453);
    expect(manchester.minutes).toBeGreaterThan(150);
    expect(manchester.minutes).toBeLessThan(210);
    expect(manchester.made).toBe(RAIL);
  });
});

describe('across London', () => {
  const london = buildNetwork(JSON.parse(readFileSync('static/journeys.json', 'utf8')));
  const go = (from, place, moment = { minute: 780, dayType: 0 }) => journeysTo(london, from, [place], moment)[0].minutes;
  const brixton = { lat: 51.4627, lon: -0.1149 };
  const walthamstow = { lat: 51.583, lon: -0.0198 };
  const kingsCross = { lat: 51.5308, lon: -0.1238 };
  const soho = { lat: 51.5136, lon: -0.1365 };

  it('knows a fast line from a slow crossing', () => {
    // End to end on the Victoria line, 15 km, against 8 km with no direct train.
    expect(go(brixton, walthamstow)).toBeGreaterThan(33);
    expect(go(brixton, walthamstow)).toBeLessThan(48);
    expect(go(kingsCross, soho)).toBeLessThan(25);
  });

  it('knows the trains from Grays, past the edge of London', () => {
    // TfL's planner says 54 minutes from the station and 76 from the north of the town. With
    // Grays left out of the graph they were 94 and 124, so a limit of 90 hid Canary Wharf.
    const canaryWharf = { lat: 51.5049, lon: -0.0195 };
    expect(Math.abs(go({ lat: 51.4757, lon: 0.3218 }, canaryWharf) - 54)).toBeLessThan(10);
    expect(Math.abs(go({ lat: 51.489, lon: 0.33 }, canaryWharf) - 76)).toBeLessThan(10);
  });

  it('has the fast trains through Upminster', () => {
    // From Basildon, where TfL's planner says 54.
    expect(Math.abs(go({ lat: 51.57, lon: 0.457 }, { lat: 51.5049, lon: -0.0195 }) - 54)).toBeLessThan(15);
  });

  it('takes longer in the dead of night, when only the weekend has trains', () => {
    const day = go(brixton, walthamstow);
    expect(go(brixton, walthamstow, { minute: 180, dayType: 0 })).toBeGreaterThan(day + 15);
    expect(go(brixton, walthamstow, { minute: 180, dayType: 1 })).toBeLessThan(day + 15); // the Night Tube
  });

  it('is quick enough to do for every restaurant at once', () => {
    const places = Array.from({ length: 4000 }, (_, i) => ({ lat: 51.45 + (i % 60) / 500, lon: -0.25 + (i % 67) / 220 }));
    const started = performance.now();
    journeysTo(london, soho, places, { minute: 1140, dayType: 0 });
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
