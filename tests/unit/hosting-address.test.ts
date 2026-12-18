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
      'https://wheel-call.pages.dev/contact?from=flyer#map'
    ])
      expect(typedCloudflareSite(address, 'pages'), address).toEqual({ is: 'free', name: 'wheel-call' });
  });

  it('is the name in a Worker’s address, unless another account serves it', () => {
    expect(typedCloudflareSite('https://wheel-call.studio.workers.dev/', 'worker')).toEqual({ is: 'free', name: 'wheel-call' });
    expect(typedCloudflareSite('wheel-call.studio.workers.dev', 'worker', 'studio')).toEqual({ is: 'free', name: 'wheel-call' });
    // Served by an account other than the one shown, whose own address would be another.
    expect(typedCloudflareSite('wheel-call.agency.workers.dev', 'worker', 'studio')).toEqual({ is: 'address' });
  });

  it('offers no name from an address that doesn’t say one for this kind of site', () => {
    for (const address of [
      'https://3f2a1b.wheel-call.pages.dev',
      'https://pages.dev',
      'pages.dev',
      'wheel_call.pages.dev',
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
