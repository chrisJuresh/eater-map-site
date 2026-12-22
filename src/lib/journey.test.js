import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildNetwork, journeyMinutes, loadNetwork, minutesTo, stationTimes, streetMinutes } from './journey.js';

const KM = 1 / 110.574;
const at = (km) => ({ lat: 51.45 + km * KM, lon: -0.1 });
const point = (km) => [at(km).lat, at(km).lon];
const always = () => [0, 1, 2].map(() => Array(24).fill(1));

// Four stations up a line, 4 km apart. Every train runs to C; one in four goes on to D.
const TRUNK = 12;
const BRANCH = 3;
const line = { name: 'x', hours: always(), hops: [0, 1, 5, TRUNK, 1, 2, 5, TRUNK, 2, 3, 5, BRANCH] };
const data = { stations: [point(0), point(4), point(8), point(12)], lines: [line] };
const network = buildNetwork(data);
const rail = { board: 2, change: 4, exit: 2, waitMax: 15, busBase: 1000, busPerKm: 0, walkSpeed: 60 };

describe('on the street', () => {
  it('walks when near and takes a bus when far', () => {
    expect(streetMinutes(0)).toBe(0);
    expect(streetMinutes(500)).toBeLessThan(10);
    expect(streetMinutes(5000)).toBeLessThan(45);
  });
});

describe('by rail', () => {
  it('counts getting in, half the gap between trains, the ride, and getting out', () => {
    expect(stationTimes(network, at(0), {}, rail)[2]).toBeCloseTo(2 + 30 / TRUNK + 10 + 2);
  });

  it('waits for a train that goes your way, once', () => {
    expect(stationTimes(network, at(0), {}, rail)[3]).toBeCloseTo(2 + 30 / BRANCH + 15 + 2);
  });

  it('walks the last stretch from the nearest station', () => {
    const times = stationTimes(network, at(0), {}, rail);
    expect(minutesTo(network, times, at(0), at(8.6), rail)).toBeCloseTo(times[2] + 10, 0);
  });

  it('changes line inside the station', () => {
    const other = { name: 'y', hours: always(), hops: [2, 3, 3, 30] };
    const both = buildNetwork({ ...data, lines: [line, other] });
    expect(stationTimes(both, at(0), {}, rail)[3]).toBeCloseTo(2 + 30 / TRUNK + 10 + 4 + 1 + 3 + 2);
  });

  it('knows when nothing is running', () => {
    const hours = always();
    hours[2][3] = 0;
    const sleepy = buildNetwork({ ...data, lines: [{ ...line, hours }] });
    expect(stationTimes(sleepy, at(0), { hour: 3, dayType: 2 }, rail)[2]).toBeGreaterThan(100); // on foot
    expect(stationTimes(sleepy, at(0), { hour: 3, dayType: 1 }, rail)[2]).toBeLessThan(20);
  });
});

describe('when there is no graph to go by', () => {
  it('guesses from the distance', () => {
    expect(journeyMinutes(null, at(0), [at(0), at(10)], {})).toEqual([0, expect.closeTo(45, 0)]);
    const [far] = journeyMinutes(network, at(0), [{ lat: 53.4, lon: -2.2 }], {});
    expect(far).toBeGreaterThan(120);
  });

  it('does without one it cannot fetch', async () => {
    expect(await loadNetwork(async () => ({ ok: false, status: 404 }))).toBeNull();
  });
});

describe('across London', () => {
  const london = buildNetwork(JSON.parse(readFileSync('static/journeys.json', 'utf8')));
  const go = (from, to, moment = { hour: 13, dayType: 0 }) => journeyMinutes(london, from, [to], moment)[0];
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

  it('takes longer in the dead of night, when only the weekend has trains', () => {
    const day = go(brixton, walthamstow);
    expect(go(brixton, walthamstow, { hour: 3, dayType: 0 })).toBeGreaterThan(day + 15);
    expect(go(brixton, walthamstow, { hour: 3, dayType: 1 })).toBeLessThan(day + 15); // the Night Tube
  });

  it('is quick enough to do for every restaurant at once', () => {
    const places = Array.from({ length: 4000 }, (_, i) => ({ lat: 51.45 + (i % 60) / 500, lon: -0.25 + (i % 67) / 220 }));
    const started = performance.now();
    journeyMinutes(london, soho, places, { hour: 19, dayType: 0 });
    expect(performance.now() - started).toBeLessThan(500);
  });
});
