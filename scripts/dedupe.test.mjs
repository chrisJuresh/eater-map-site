import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

// Each test starts Node, which is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const entry = (id, name, lat = 51.513, extra = {}) => ({
  id,
  name,
  lat,
  lon: -0.13,
  address: '27 Romilly St, London W1D 5AL, UK',
  description: `About ${id}`,
  entryUrl: `https://example.com/${id}`,
  pageTitle: `Guide ${id}`,
  ...extra
});

function dedupe(restaurants) {
  const dir = mkdtempSync(join(tmpdir(), 'dedupe-'));
  try {
    writeFileSync(join(dir, 'in.json'), JSON.stringify({ restaurants }));
    execFileSync(process.execPath, ['scripts/dedupe.mjs', '--in', join(dir, 'in.json'), '--out', join(dir, 'out.json'), '--write']);
    return JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8')).restaurants;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it('merges a themed listing into its restaurant, and keeps every id reachable', () => {
  const merged = dedupe([
    entry('a', 'The Dua-approved one — Berenjak'),
    entry('b', 'Berenjak', 51.513, { openFor: 'Dinner', outdoorSeating: 'no' }),
    entry('c', 'Somewhere Else', 51.6)
  ]);
  expect(merged).toHaveLength(2);
  const berenjak = merged.find((r) => r.name === 'Berenjak');
  expect([berenjak.id, ...berenjak.aliases].sort()).toEqual(['a', 'b']);
  expect(berenjak.descriptions).toHaveLength(2);
  expect(berenjak).toMatchObject({ openFor: 'Dinner', outdoorSeating: 'No' });
  expect(merged.find((r) => r.name === 'Somewhere Else').aliases).toBeUndefined();
});

it('leaves an ordinary dash in a name alone', () => {
  expect(dedupe([entry('a', "Elliot's — Hackney")])[0].name).toBe("Elliot's — Hackney");
});

it('merges names that differ only in their spaces, when they are in the same place', () => {
  const merged = dedupe([
    entry('a', 'Ducksoup'),
    entry('b', 'Duck Soup'),
    entry('c', 'Zamzam', 51.6, { address: '250 Seven Sisters Rd, London N4 3GG, UK' }),
    entry('d', 'Zam Zam', 51.4, { address: '731 Bath Rd, Hounslow TW5 9TY, UK' })
  ]);
  expect(merged.map((r) => r.name).sort()).toEqual(['Ducksoup', 'Zam Zam', 'Zamzam']);
  const ducksoup = merged.find((r) => r.name === 'Ducksoup');
  expect([ducksoup.id, ...ducksoup.aliases].sort()).toEqual(['a', 'b']);
});
