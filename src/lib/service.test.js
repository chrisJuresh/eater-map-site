import { describe, expect, it } from 'vitest';
import { loadService, readService, sameService, troubleOn } from './service.js';

const NOW = Date.parse('2027-01-12T18:00:00Z');
const today = [{ fromDate: '2027-01-12T04:30:00Z', toDate: '2027-01-13T01:29:00Z' }];
const line = (id, statusSeverity, stops = [], validityPeriods = today) => ({
  id,
  lineStatuses: [{ statusSeverity, validityPeriods, disruption: { affectedStops: stops.map((stop) => ({ naptanId: stop })) } }]
});
// Stations 0, 1 and 2, on lines 0 (victoria) and 1 (northern).
const network = { lineIds: ['victoria', 'northern'], idsOf: [['A'], ['B', 'B2'], ['C']] };

describe('which lines are running', () => {
  it('has nothing to say on a good day', () => {
    const troubles = readService([line('victoria', 10), { id: 'dlr' }], NOW);
    expect(troubles).toEqual([]);
    expect(troubleOn(network, troubles)).toBeNull();
    expect(troubleOn(network, null)).toBeNull();
  });

  it('stops a suspended line and leaves the others alone', () => {
    const trouble = troubleOn(network, readService([line('victoria', 2)], NOW));
    expect(trouble(0, 0, 1)).toBe(0);
    expect(trouble(1, 0, 1)).toBe(1);
  });

  it('shuts only the part that is shut', () => {
    const trouble = troubleOn(network, readService([line('victoria', 5, ['B2', 'C'])], NOW));
    expect(trouble(0, 1, 2)).toBe(0);
    expect(trouble(0, 0, 1)).toBe(1); // trains still run as far as B
  });

  it('runs fewer trains when it cannot tell which part, or there are delays', () => {
    for (const severity of [5, 6, 9]) {
      const share = troubleOn(network, readService([line('victoria', severity)], NOW))(0, 0, 1);
      expect(share).toBeGreaterThan(0);
      expect(share).toBeLessThan(1);
    }
  });

  it('ignores what is over, or yet to come', () => {
    const later = [{ fromDate: '2027-01-16T04:30:00Z', toDate: '2027-01-17T01:29:00Z' }];
    expect(readService([line('victoria', 4, [], later)], NOW)).toEqual([]);
  });

  it('knows the same news from different news', () => {
    const [bad, worse] = [9, 2].map((severity) => readService([line('victoria', severity, ['A'])], NOW));
    expect(sameService(bad, readService([line('victoria', 9, ['A'])], NOW))).toBe(true);
    expect(sameService(bad, worse)).toBe(false);
    expect(sameService(null, [])).toBe(true);
  });

  it('carries on as normal when it cannot ask', async () => {
    expect(await loadService(async () => { throw new Error('offline'); })).toBeNull();
    expect(await loadService(async () => ({ ok: false, status: 429 }))).toBeNull();
  });
});
