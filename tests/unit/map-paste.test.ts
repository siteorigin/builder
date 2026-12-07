/**
 * Pasted map places (#2124): a coordinate pair, a Google Maps, OpenStreetMap or Apple Maps link, a `geo:` link or a
 * map's `<iframe>` snippet gives its position, and its address when it names one, to Site details' Map position and
 * to a Map section's fields.
 */
import { describe, expect, it } from 'vitest';
import { checkMap, pastedMapProps, readPastedPlace } from '@shared/map';
import { checkCoordinates } from '@shared/site-identity';

const place = (text: string) => {
  const r = readPastedPlace(text);
  return r.status === 'place' ? r.place : r.status;
};

describe('reading a pasted map place', () => {
  it('reads coordinate pairs however they are separated', () => {
    expect(place('-33.9285, 18.4112')).toEqual({ latitude: -33.9285, longitude: 18.4112 });
    expect(place('-33.9285,18.4112')).toEqual({ latitude: -33.9285, longitude: 18.4112 });
    expect(place('51.4545 -2.5879')).toEqual({ latitude: 51.4545, longitude: -2.5879 });
    expect(place('(51.4545, -2.5879)')).toEqual({ latitude: 51.4545, longitude: -2.5879 });
    expect(place('51.4545;-2.5879')).toEqual({ latitude: 51.4545, longitude: -2.5879 });
    expect(place('geo:51.4545,-2.5879;u=35')).toEqual({ latitude: 51.4545, longitude: -2.5879 });
  });

  it('reads Google Maps links: the pin before the view, and the place name as the address', () => {
    expect(place('https://www.google.com/maps/place/Table+Mountain/@-33.9285,18.4112,17z')).toEqual({
      latitude: -33.9285,
      longitude: 18.4112,
      address: 'Table Mountain'
    });
    expect(
      place(
        'https://www.google.com/maps/place/Kirstenbosch/@-33.98,18.42,15z/data=!3m1!4b1!4m6!3m5!1s0x1dcc:0x2!8m2!3d-33.9875!4d18.4327!16s'
      )
    ).toEqual({ latitude: -33.9875, longitude: 18.4327, address: 'Kirstenbosch' });
    expect(place('https://www.google.com/maps/@-33.9285,18.4112,17z')).toEqual({ latitude: -33.9285, longitude: 18.4112 });
    expect(place('https://maps.google.com/?q=-33.9285,18.4112')).toEqual({ latitude: -33.9285, longitude: 18.4112 });
    expect(place('https://www.google.co.uk/maps/search/?api=1&query=12%20Harbour%20Street%2C%20Bristol')).toEqual({
      address: '12 Harbour Street, Bristol'
    });
    expect(place('www.google.com/maps/@51.4545,-2.5879,15z')).toEqual({ latitude: 51.4545, longitude: -2.5879 });
    // A position searched for, or a pin written escaped, before where the view happens to be.
    expect(place('https://www.google.com/maps/search/48.8584,2.2945/@51.44,-2.58,13z')).toEqual({ latitude: 48.8584, longitude: 2.2945 });
    expect(place('https://www.google.com/maps/place/Kirstenbosch/@-33.98,18.42,15z/data=%214m6%213m5%213d-33.9875%214d18.4327')).toEqual({
      latitude: -33.9875,
      longitude: 18.4327,
      address: 'Kirstenbosch'
    });
    expect(place('https://www.google.com/maps/search/a!3d10!4d20/@51.44,-2.58,13z')).toEqual({
      latitude: 51.44,
      longitude: -2.58,
      address: 'a!3d10!4d20'
    });
    expect(place('https://www.google.com/maps/@51.44,-2.58,13z?data=!3d48.8584!4d2.2945')).toEqual({
      latitude: 48.8584,
      longitude: 2.2945
    });
    // A name is read once: an escaped + stays a +, and an escaped data= in a search stays words.
    expect(place('https://www.google.com/maps/place/A%2BB/@51.44,-2.58,13z')).toEqual({
      latitude: 51.44,
      longitude: -2.58,
      address: 'A+B'
    });
    expect(place('https://www.google.com/maps/search/data%3D%213d10%214d20/@51.44,-2.58,13z')).toEqual({
      latitude: 51.44,
      longitude: -2.58,
      address: 'data=!3d10!4d20'
    });
  });

  it('reads OpenStreetMap links: the marker before the view', () => {
    expect(place('https://www.openstreetmap.org/?mlat=-33.9285&mlon=18.4112#map=16/-33.9285/18.4112')).toEqual({
      latitude: -33.9285,
      longitude: 18.4112
    });
    expect(place('https://www.openstreetmap.org/?mlat=-33.9285&mlon=18.4112#map=12/-34/18')).toEqual({
      latitude: -33.9285,
      longitude: 18.4112
    });
    expect(place('https://www.openstreetmap.org/#map=16/51.4545/-2.5879')).toEqual({ latitude: 51.4545, longitude: -2.5879 });
    // A box with an edge missing, or turned round, has no middle.
    expect(readPastedPlace('https://www.openstreetmap.org/export/embed.html?bbox=,51,,-50').status).toBe('refused');
    expect(readPastedPlace('https://www.openstreetmap.org/export/embed.html?bbox=-2.58,51.46,-2.6,51.45').status).toBe('refused');
    expect(place('https://www.openstreetmap.org/export/embed.html?bbox=-2.6,51.45,-2.58,51.46&layer=mapnik')).toEqual({
      latitude: 51.455,
      longitude: -2.59
    });
  });

  it('reads the map an <iframe> snippet embeds', () => {
    expect(
      place(
        '<iframe width="425" height="350" src="https://www.openstreetmap.org/export/embed.html?bbox=18.40%2C-33.93%2C18.42%2C-33.92&amp;layer=mapnik&amp;marker=-33.9285%2C18.4112" style="border: 1px solid black"></iframe>'
      )
    ).toEqual({ latitude: -33.9285, longitude: 18.4112 });
    expect(
      place(
        '<iframe src="https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3310!2d18.41!3d-33.92!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x0%3A0x0!2zM!5e0!3m2!1sen!2sza!4v1" width="600" height="450" loading="lazy"></iframe>'
      )
    ).toEqual({ latitude: -33.92, longitude: 18.41 });
    expect(place("<iframe src='https://maps.google.com/maps?q=12%20Harbour%20Street&amp;output=embed'></iframe>")).toEqual({
      address: '12 Harbour Street'
    });
    expect(readPastedPlace('<iframe src="https://www.youtube.com/embed/abc"></iframe>').status).toBe('refused');
    // Only the tag's own src counts, with its character references read once.
    expect(place('<iframe title="A > B" src="https://www.openstreetmap.org/?mlat=1.5&amp;mlon=2.5"></iframe>')).toEqual({
      latitude: 1.5,
      longitude: 2.5
    });
    expect(
      place(
        '<iframe title=\'src="https://www.openstreetmap.org/#map=10/1/2"\' src="https://www.openstreetmap.org/export/embed.html?marker=51.4545&#44;-2.5879"></iframe>'
      )
    ).toEqual({ latitude: 51.4545, longitude: -2.5879 });
  });

  it('reads Apple Maps and Bing Maps links', () => {
    expect(place('https://maps.apple.com/place?coordinate=40.779092,-73.962932&name=The%20Met')).toEqual({
      latitude: 40.779092,
      longitude: -73.962932
    });
    expect(place('https://maps.apple.com/?ll=51.4545,-2.5879&q=Harbourside')).toEqual({
      latitude: 51.4545,
      longitude: -2.5879,
      address: 'Harbourside'
    });
    expect(place('https://www.bing.com/maps?cp=51.4~-2.5&sp=point.51.4545_-2.5879_Bristol')).toEqual({
      latitude: 51.4545,
      longitude: -2.5879
    });
    expect(place('https://www.bing.com/maps?cp=51.4545~-2.5879')).toEqual({ latitude: 51.4545, longitude: -2.5879 });
  });

  it('refuses short links it cannot follow, and leaves text that is no map link alone', () => {
    expect(readPastedPlace('https://maps.app.goo.gl/AbCdEf123').status).toBe('refused');
    expect(readPastedPlace('https://g.co/kgs/AbCdEf1').status).toBe('refused');
    expect(readPastedPlace('https://goo.gl/maps/AbCdEf1').status).toBe('refused');
    expect(readPastedPlace('goo.gl/maps/AbCdEf1').status).toBe('refused');
    expect(place('openstreetmap.org?mlat=51.5&mlon=-2.6')).toEqual({ latitude: 51.5, longitude: -2.6 });
    expect(readPastedPlace('https://www.google.com/maps').status).toBe('refused');
    for (const text of [
      '12 Harbour Street, Bristol',
      '10 Downing Street',
      'Unit 3, 12',
      'Bristol',
      '51.4545',
      'north, east',
      '',
      'https://example.com/?q=1,2',
      'https://google.example/maps/?q=1,2',
      'https://goo.gl/abc',
      'https://goo.gl/mapstuff'
    ])
      expect(readPastedPlace(text).status, text).toBe('none');
  });
});

describe('Site details’ Map position', () => {
  it('takes a pasted map link or embed snippet, and says why it refuses one', () => {
    expect(checkCoordinates('https://www.google.com/maps/place/Table+Mountain/@-33.9285,18.4112,17z')).toEqual({
      ok: true,
      value: { latitude: -33.9285, longitude: 18.4112 }
    });
    expect(checkCoordinates('https://www.openstreetmap.org/?mlat=-33.9285&mlon=18.4112#map=16/-33.9285/18.4112')).toEqual({
      ok: true,
      value: { latitude: -33.9285, longitude: 18.4112 }
    });
    expect(checkCoordinates('<iframe src="https://www.openstreetmap.org/export/embed.html?marker=-33.9285%2C18.4112"></iframe>')).toEqual({
      ok: true,
      value: { latitude: -33.9285, longitude: 18.4112 }
    });
    const short = checkCoordinates('https://maps.app.goo.gl/AbCdEf123');
    expect(short.ok === false && short.message).toMatch(/short map link/);
    const named = checkCoordinates('https://www.google.com/maps/search/?api=1&query=Bristol');
    expect(named.ok === false && named.message).toMatch(/not its position/);
    expect(checkCoordinates('https://www.google.com/maps/@95.1,18.4,17z').ok).toBe(false);
    expect(checkCoordinates('https://www.google.com/maps/@45.1,181.4,17z').ok).toBe(false);
  });
});

describe('a Map section’s place fields', () => {
  it('sets the position from a pair or link pasted into either coordinate, and the address only where it has none', () => {
    expect(pastedMapProps('51.4545, -2.5879', { address: 'https://maps.app.goo.gl/abc123' }, 'latitude')).toEqual({
      latitude: '51.4545',
      longitude: '-2.5879',
      address: ''
    });
    expect(pastedMapProps('-33.9285, 18.4112', {}, 'latitude')).toEqual({ latitude: '-33.9285', longitude: '18.4112' });
    expect(pastedMapProps('https://www.google.com/maps/place/Table+Mountain/@-33.9285,18.4112,17z', {}, 'longitude')).toEqual({
      latitude: '-33.9285',
      longitude: '18.4112',
      address: 'Table Mountain'
    });
    expect(
      pastedMapProps('https://www.google.com/maps/place/Table+Mountain/@-33.9285,18.4112,17z', { address: 'Tafelberg Road' }, 'latitude')
    ).toEqual({ latitude: '-33.9285', longitude: '18.4112' });
    expect(
      pastedMapProps('https://www.google.com/maps/place/Table+Mountain/@-33.9285,18.4112,17z', { address: 'Tafelberg Road' }, 'address')
    ).toEqual({ latitude: '-33.9285', longitude: '18.4112', address: 'Table Mountain' });
    const props = {
      provider: 'openstreetmap',
      ...(pastedMapProps(
        '<iframe src="https://www.openstreetmap.org/export/embed.html?bbox=1,2,3,4&amp;marker=51.4545%2C-2.5879"></iframe>',
        {},
        'latitude'
      ) as object)
    };
    expect(checkMap(props)).toEqual({ status: 'ok', place: { provider: 'openstreetmap', address: '', lat: '51.4545', lon: '-2.5879' } });
  });

  it('leaves an address typed as it is to the field, and says why a short link gives nothing', () => {
    expect(pastedMapProps('12 Harbour Street, Bristol', {}, 'address')).toBeNull();
    // Whole numbers typed into the address are part of one; into a coordinate, a position.
    expect(pastedMapProps('021 123', {}, 'address')).toBeNull();
    expect(pastedMapProps('21 12', {}, 'latitude')).toEqual({ latitude: '21', longitude: '12' });
    expect(pastedMapProps('51.4545', {}, 'latitude')).toBeNull();
    expect(pastedMapProps('https://maps.app.goo.gl/AbCdEf123', {}, 'latitude')).toMatchObject({
      problem: expect.stringMatching(/short map link/)
    });
    // A place past the north or south edge of a web map, however close, is refused rather than rounded onto it.
    expect(pastedMapProps('86, 2', {}, 'latitude')).toMatchObject({ problem: expect.stringMatching(/off the map/) });
    expect(pastedMapProps('85.0500004, 2', {}, 'latitude')).toMatchObject({ problem: expect.stringMatching(/off the map/) });
  });

  it('keeps the address a map has when only coordinates are pasted, as for a pin moved to the door', () => {
    expect(pastedMapProps('51.45451234, -2.5879', { address: '12 Harbour Street' }, 'address')).toEqual({
      latitude: '51.454512',
      longitude: '-2.5879'
    });
  });
});
