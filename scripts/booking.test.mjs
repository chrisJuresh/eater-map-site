import { describe, expect, it } from 'vitest';
import { bookingLinks, bookingVenue, venueMatches } from './booking.mjs';

const sevenrooms = (venue) => `https://www.sevenrooms.com/explore/${venue}/reservations/create/search`;
const entry = (name, bookingUrl, address = 'London') => ({ name, address, bookingUrl });

describe('bookingVenue', () => {
  it('reads the venue from the sites we trust', () => {
    expect(bookingVenue(sevenrooms('kiln'))).toBe('kiln');
    expect(bookingVenue('https://www.sevenrooms.com/reservations/artesianbar')).toBe('artesianbar');
    expect(bookingVenue('http://www.opentable.co.uk/r/farang-london')).toBe('faranglondon');
    expect(bookingVenue('http://www.opentable.co.uk/the-ledbury')).toBe('theledbury');
  });

  it('rejects American OpenTable pages, other sites and nonsense', () => {
    for (const url of [
      'http://www.opentable.com/anacapri-pinecrest',
      'https://reservations.safegraph.com/reserve/1098',
      'javascript:alert(1)',
      'https://www.sevenrooms.com/',
      '',
      undefined
    ]) {
      expect(bookingVenue(url)).toBe('');
    }
  });
});

describe('venueMatches', () => {
  it.each([
    ['mamuska', 'Mamuśka! Polish Kitchen and Bar'],
    ['12thknot', '12th Knot Rooftop Bar'],
    ['therivercafecafe', 'The designer-approved one — The River Café'],
    ['wrightbrosboroughmarket', 'Wright Brothers Oyster & Porter House'],
    ['baoborough', 'BAO']
  ])('%s is %s', (venue, name) => expect(venueMatches(venue, name)).toBe(true));

  it.each([
    ['gymkhana', 'Ambassador General Store'],
    ['springrestaurantcoventgarden', 'Caprini Restaurant'],
    ['theconnaughtgrill', 'The Guinea Grill'],
    ['themaisonbrasserie', 'Maison Bertaux'],
    ['kiln', '']
  ])('%s is not %s', (venue, name) => expect(venueMatches(venue, name)).toBe(false));
});

describe('bookingLinks', () => {
  it('gives one link when several guides list the same one', () => {
    const url = sevenrooms('kiln');
    expect(bookingLinks([entry('Kiln', url), entry('Aged Lamb Skewer @ Kiln', url), entry('Kiln', '')])).toEqual([
      { name: 'Kiln', url }
    ]);
  });

  it('keeps and names every distinct venue behind one dot', () => {
    const links = bookingLinks([
      entry('China Tang at The Dorchester', sevenrooms('chinatangdorch')),
      entry('Alain Ducasse at The Dorchester', sevenrooms('alainducasseatthedorchester'))
    ]);
    expect(links.map((link) => link.name)).toEqual(['China Tang at The Dorchester', 'Alain Ducasse at The Dorchester']);
  });

  it('drops dead links and other branches', () => {
    expect(bookingLinks([entry('Chez Bruce', sevenrooms('chezbruce'))])).toEqual([]);
    const wimbledon = sevenrooms('francomancawimbledon');
    expect(bookingLinks([entry('Franco Manca', wimbledon, '53 Bedford Hill, London')])).toEqual([]);
    expect(bookingLinks([entry('Franco Manca', wimbledon, '20 The Broadway, Wimbledon')])).toHaveLength(1);
  });

  it('upgrades http links', () => {
    expect(bookingLinks([entry('Farang', 'http://www.opentable.co.uk/r/farang-london')])[0].url).toMatch(/^https:/);
  });
});
