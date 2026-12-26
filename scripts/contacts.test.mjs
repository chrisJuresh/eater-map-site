import { describe, expect, it } from 'vitest';
import { contactFields } from './contacts.mjs';

const ours = {
  name: 'Kiln',
  websiteUrls: ['https://www.kilnsoho.com/menu'],
  phones: ['020 7234 3456'],
  googleMapsUrl: 'https://www.google.com/maps/search/?api=1&query=Kiln%2C%2058%20Brewer%20St'
};
const asked = (google, more) => ({ googleId: 'G1', google, ...more });

describe('contactFields', () => {
  it('leaves the guides’ alone until Google has been asked', () => {
    for (const place of [null, { googleId: 'G1' }]) {
      expect(contactFields(ours, place)).toEqual({
        phone: ours.phones[0], phones: ours.phones, websiteUrl: ours.websiteUrls[0], websiteUrls: ours.websiteUrls, googleMapsUrl: ours.googleMapsUrl
      });
    }
  });

  it('keeps the guides’ where Google agrees, however it is written', () => {
    const out = contactFields(ours, asked({ website: 'http://kilnsoho.com/', phone: '+44 20 7234 3456' }));
    expect(out.websiteUrls).toEqual(ours.websiteUrls);
    expect(out.phones).toEqual(ours.phones);
    for (const phone of ['(+44) 020-72343456', '+44(0)20 7234 3456', '0044 20 7234 3456']) {
      expect(contactFields({ ...ours, phones: [phone] }, asked({ phone: '020 7234 3456' })).phones).toEqual([phone]);
    }
  });

  it('uses Google’s where the guides’ is missing or different', () => {
    const google = asked({ website: 'https://kiln.example/', phone: '020 7000 0000' });
    for (const guides of [ours, { ...ours, websiteUrls: [], phones: [] }]) {
      expect(contactFields(guides, google)).toMatchObject({
        websiteUrl: 'https://kiln.example/', websiteUrls: ['https://kiln.example/'], phone: '020 7000 0000', phones: ['020 7000 0000']
      });
    }
  });

  it('puts the one Google agrees with first, and keeps the rest', () => {
    const two = { ...ours, phones: ['020 7300 2370', '020 7493 8181'] };
    expect(contactFields(two, asked({ phone: '020 7493 8181' })).phones).toEqual(['020 7493 8181', '020 7300 2370']);
  });

  it('tells one Instagram page from another', () => {
    const insta = { ...ours, websiteUrls: ['https://www.instagram.com/kilnsoho/'] };
    expect(contactFields(insta, asked({ website: 'https://instagram.com/KilnSoho?utm_source=google' })).websiteUrls).toEqual(insta.websiteUrls);
    expect(contactFields(insta, asked({ website: 'https://instagram.com/other' })).websiteUrls).toEqual(['https://instagram.com/other']);
  });

  it('drops tracking tags, and anything that is not a web link', () => {
    const none = { ...ours, websiteUrls: [] };
    expect(contactFields(none, asked({ website: 'https://a.test/x?utm_source=google&branch=2' })).websiteUrl).toBe('https://a.test/x?branch=2');
    expect(contactFields(none, asked({ website: 'javascript:alert(1)' })).websiteUrls).toEqual([]);
  });

  it('links to the exact place on Google Maps, under its present name', () => {
    expect(contactFields(ours, asked({ rating: 4 }, { nowCalled: 'Ember & Co' })).googleMapsUrl).toBe(
      'https://www.google.com/maps/search/?api=1&query=Ember%20%26%20Co&query_place_id=G1'
    );
  });

  it('ignores Google for somewhere shut for good', () => {
    const shut = asked({ website: 'https://new.test/', phone: '020 7000 0000' }, { closed: 'permanent' });
    expect(contactFields(ours, shut)).toMatchObject({ websiteUrls: ours.websiteUrls, phones: ours.phones, googleMapsUrl: ours.googleMapsUrl });
  });
});
