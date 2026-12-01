/** A Netlify site's name made of a plain-language one (#2815), finished and as it is being typed. */
import { describe, expect, it } from 'vitest';
import { netlifySiteName, netlifySiteNameTyped, pagesProjectName } from '@shared/hosting';

describe('a Netlify site’s name', () => {
  it('is the start of an address made of what was typed', () => {
    expect(netlifySiteName('M&M Villas')).toBe('m-m-villas');
    expect(netlifySiteName('  Café   Harbour!  ')).toBe('cafe-harbour');
    expect(netlifySiteName('my-bookshop')).toBe('my-bookshop');
    expect(netlifySiteName('&& !!')).toBe('');
    expect(netlifySiteName('Studio 54 -- Annex')).toBe('studio-54-annex');
    // Up to the 63 characters an address's label may have, never ending in a hyphen; Cloudflare's Pages keep 58.
    expect(netlifySiteName(`${'a'.repeat(62)} bc`)).toBe('a'.repeat(62));
    expect(netlifySiteName('a'.repeat(70))).toHaveLength(63);
    expect(pagesProjectName('a'.repeat(70))).toHaveLength(58);
  });

  it('keeps the hyphen it ends in while it is typed, so the next word can follow', () => {
    const typed = [...'M&M Villas '].reduce((field, key) => netlifySiteNameTyped(field + key), '');
    expect(typed).toBe('m-m-villas-');
    expect(netlifySiteName(typed)).toBe('m-m-villas');
    // Never starting with one: a hyphen first is no name.
    expect(netlifySiteNameTyped(' -Harbour')).toBe('harbour');
    expect(netlifySiteNameTyped('-')).toBe('');
    // Accents dropped as they are typed, as the finished name drops them.
    expect(netlifySiteNameTyped('Café ')).toBe('cafe-');
    expect(netlifySiteNameTyped('\u212Aiosk')).toBe('kiosk');
    expect(netlifySiteNameTyped('b'.repeat(70))).toHaveLength(63);
  });
});
