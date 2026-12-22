import { describe, expect, it } from 'vitest';
import { resolveLine } from './rail-lines.mjs';

const name = (tags, route = 'train') => resolveLine(tags, route)?.name ?? null;

describe('resolveLine', () => {
  it.each([
    [{ name: 'Southern: Brighton → London Victoria', operator: 'Greater Thameslink Railway', brand: 'Southern' }, 'Southern'],
    [{ name: 'Great Northern: Moorgate → Welwyn', operator: 'Greater Thameslink Railway', brand: 'Great Northern' }, 'Great Northern'],
    [{ name: 'Gatwick Express: Brighton → London Victoria', operator: 'Greater Thameslink Railway', brand: 'Gatwick Express' }, 'Gatwick Express'],
    [{ name: 'Southern: Littlehampton → London Victoria', operator: 'Greater Thameslink Railway' }, 'Southern'],
    [{ name: 'Thameslink: Bedford → Brighton', operator: 'Govia Thameslink Railway' }, 'Thameslink'],
    [{ name: 'LNWR: London Euston → Crewe', operator: 'West Midlands Trains', brand: 'London Northwestern Railway' }, 'London Northwestern Railway']
  ])('tells apart the brands one company runs: %o', (tags, line) => expect(name(tags)).toBe(line));

  it.each([
    [{ name: 'Heathrow Express: Paddington → Heathrow Terminal 5' }, 'Heathrow Express'],
    [{ name: 'Southern: London Bridge → Crystal Palace → London Victoria', brand: 'Southern' }, 'Southern'],
    [{ name: 'South Eastern Metro Semifast', operator: 'South Eastern' }, 'Southeastern'],
    [{ name: 'Paddington - Greenford', network: 'National Rail' }, 'Great Western Railway']
  ])('knows a service with no operator, or an odd one: %o', (tags, line) => expect(name(tags)).toBe(line));

  it('does not take a destination for a line', () => {
    expect(name({ name: 'London Victoria → Sutton', operator: 'Southern' })).toBe('Southern');
    expect(name({ name: 'London Victoria → Sutton' })).toBe(null);
  });

  it.each([
    [{ name: 'Central Line (sidings and rails between switches)' }, 'subway'],
    [{ name: 'Epping Ongar Railway', railway: 'heritage' }, 'train'],
    [{ name: "London King's Cross => Newark", operator: 'Virgin Trains East Coast' }, 'train']
  ])('leaves out what no one can catch: %o', (tags, route) => expect(name(tags, route)).toBe(null));

  it('calls each TfL line one thing', () => {
    expect(name({ name: 'Windrush Line: Highbury → Crystal Palace', operator: 'Arriva Rail London', network: 'London Overground' })).toBe('Windrush line');
    expect(name({ name: 'Elizabeth line: Shenfield → Liverpool Street', operator: 'GTS Rail Operations' })).toBe('Elizabeth line');
  });
});
