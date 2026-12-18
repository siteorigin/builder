/** A whole address given as a new Cloudflare site's name (#6846), told from a name. */
import { describe, expect, it } from 'vitest';
import { typedCloudflareSite } from '@shared/hosting-address';

describe('what was typed as a Cloudflare site’s name', () => {
  it('is a name when it is one, whatever punctuation is in it', () => {
    for (const name of [
      '',
      'wheel-call',
      'shop',
      'Studio Site!',
      '  Café & Co  ',
      'Dr. Smith',
      'St.John',
      'v2.0',
      '2.0',
      '1.2.3',
      'Wheels/Spokes',
      'Re: Cycle',
      'M&M',
      'https'
    ])
      for (const kind of ['pages', 'worker'] as const) expect(typedCloudflareSite(name, kind), name).toEqual({ is: 'name' });
  });

  it('is the name in a Pages address, with or without its scheme, path and capitals', () => {
    for (const address of [
      'https://wheel-call.pages.dev/',
      'http://wheel-call.pages.dev',
      'https:wheel-call.pages.dev',
      '//wheel-call.pages.dev',
      'wheel-call.pages.dev',
      ' Wheel-Call.Pages.dev. ',
      'https://wheel-call.pages.dev/contact?from=flyer#map',
      'wheel-call.pages.dev/contact?from=repair shop'
    ])
      expect(typedCloudflareSite(address, 'pages'), address).toEqual({ is: 'free', name: 'wheel-call', host: 'wheel-call.pages.dev' });
    expect(typedCloudflareSite('spoke-2.pages.dev', 'pages')).toEqual({ is: 'free', name: 'spoke-2', host: 'spoke-2.pages.dev' });
  });

  it('is the name in a Worker’s address only under the account’s own subdomain', () => {
    const address = 'https://wheel-call.studio.workers.dev/';
    expect(typedCloudflareSite(address, 'worker', 'studio')).toEqual({
      is: 'free',
      name: 'wheel-call',
      host: 'wheel-call.studio.workers.dev'
    });
    // Another account's, or one that may be: a Worker made here would have another address.
    expect(typedCloudflareSite(address, 'worker', 'agency')).toEqual({ is: 'address' });
    expect(typedCloudflareSite(address, 'worker')).toEqual({ is: 'address' });
    // A Worker's name may be longer than a Pages project's.
    const long = 'a'.repeat(60);
    expect(typedCloudflareSite(`${long}.studio.workers.dev`, 'worker', 'studio')).toMatchObject({ is: 'free', name: long });
    expect(typedCloudflareSite(`${long}.pages.dev`, 'pages')).toEqual({ is: 'address' });
  });

  it('offers no name from an address that doesn’t say one for this kind of site', () => {
    for (const address of [
      'https://3f2a1b.wheel-call.pages.dev',
      'https://pages.dev',
      'pages.dev',
      'wheel_call.pages.dev',
      // A name made of it would be another: "wheel-call".
      'wheel--call.pages.dev',
      '-wheel-call.pages.dev',
      'wheel-call.pages.dev:99999',
      'wheel-call.pages.dev, my shop',
      'localhost:5173',
      '192.168.001.010',
      'co.za',
      'wheel-call.studio.workers.dev',
      'wheel-call.netlify.app',
      'http://localhost:5173',
      'https://192.168.1.10/',
      '192.168.1.10',
      'https://shop',
      'https://',
      'https://wheel call',
      'ftp://wheel-call.pages.dev'
    ])
      expect(typedCloudflareSite(address, 'pages'), address).toEqual({ is: 'address' });
    for (const address of ['wheel-call.pages.dev', 'studio.workers.dev', 'a.b.studio.workers.dev'])
      expect(typedCloudflareSite(address, 'worker'), address).toEqual({ is: 'address' });
  });

  it('is the author’s own domain', () => {
    for (const address of [
      'www.spokemobilerepairs.co.za',
      'https://spokemobilerepairs.com/',
      'http://shop.café.com',
      'spokemobilerepairs.co.za'
    ])
      for (const kind of ['pages', 'worker'] as const) expect(typedCloudflareSite(address, kind), address).toEqual({ is: 'domain' });
  });
});
