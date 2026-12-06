/** Redirects to another site's https:// address (#1908): kept, written into each host's rules and the fallback page. */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject, redirectFile } from '@generator/index';
import { generateHostRedirects, generateVercelConfig, HOST_REDIRECTS_FILE } from '@generator/host-redirects';
import { externalRedirectProblem, redirectSourceProblem, resolveRedirects } from '@shared/redirects';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const refusal = (s: ProjectState, ...ops: EditOperation[]) => {
  try {
    applyOperations(s, ops);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('The change was not refused.');
};
const base = () => createStarterState('business', 'Riverside Studio', false);
const withShop = () =>
  run(base(), {
    type: 'redirect.add',
    from: '/shop/',
    to: 'https://shop.example.com/'
  });

describe('external redirect destinations', () => {
  it('keeps an https address as typed, never as a path of this site', () => {
    expect(withShop().site.redirects).toEqual([{ from: '/shop/', to: 'https://shop.example.com/', custom: true }]);
    expect(
      run(base(), {
        type: 'redirect.add',
        from: '/book/',
        to: 'https://Cal.example.com'
      }).site.redirects
    ).toEqual([{ from: '/book/', to: 'https://cal.example.com/', custom: true }]);
  });

  it('refuses other schemes, sign-in details and malformed addresses', () => {
    for (const to of [
      'http://shop.example.com/',
      'javascript:alert(1)',
      'https://user:pw@shop.example.com/',
      'https://',
      'https://a b.example.com/',
      '//shop.example.com/'
    ]) {
      expect(refusal(base(), { type: 'redirect.add', from: '/shop/', to }), to).toMatch(/https:\/\/|address/);
    }
    expect(externalRedirectProblem('https://shop.example.com/a?b=1#c')).toBeNull();
    expect(externalRedirectProblem('https://')).not.toBeNull();
  });

  it('refuses what a host would read as a rule, an over-long address and the site itself', () => {
    for (const to of [
      'https://shop.example.com/p/:id',
      'https://shop.example.com/*',
      'https://shop.example.com/book?slot=09%3A30',
      'https://shop..example.com/',
      `https://shop.example.com/${'é'.repeat(500)}`,
      `https://shop.example.com/${'a'.repeat(900)}`
    ]) {
      expect(() => run(base(), { type: 'redirect.add', from: '/shop/', to }), to).toThrow();
    }
    expect(() =>
      run(
        base(),
        { type: 'site.update', baseUrl: 'https://riverside.test/' },
        { type: 'redirect.add', from: '/shop/', to: 'https://riverside.test/about/' }
      )
    ).toThrow(/address of this site/);
    expect(run(base(), { type: 'redirect.add', from: '/shop/', to: 'https://shop.example.com/p/a%20b?x=1' }).site.redirects).toHaveLength(
      1
    );
  });

  it('may be a sibling of a site published under a sub-path, but not inside it', () => {
    const sub = run(base(), { type: 'site.update', baseUrl: 'https://example.com/studio' });
    expect(run(sub, { type: 'redirect.add', from: '/shop/', to: 'https://example.com/store/' }).site.redirects).toHaveLength(1);
    expect(() => run(sub, { type: 'redirect.add', from: '/shop/', to: 'https://example.com/studio/about/' })).toThrow(
      /address of this site/
    );
  });

  it('is never an old address itself', () => {
    expect(redirectSourceProblem('https://shop.example.com/')).not.toBeNull();
  });

  it('ends there: it resolves, validates and writes the host rules and the fallback page', () => {
    const s = withShop();
    expect(resolveRedirects(s).live.map((r) => [r.from, r.to, r.page, r.entry])).toEqual([
      ['/shop/', 'https://shop.example.com/', undefined, undefined]
    ]);
    expect(validateState(s).filter((d) => d.code.startsWith('REDIRECT_'))).toEqual([]);
    expect(generateHostRedirects(s)).toContain('/shop/ https://shop.example.com/ 301\n/shop https://shop.example.com/ 301');
    expect(generateHostRedirects(s)).toContain('/shop/ https://shop.example.com/ 301!');
    const vercel = JSON.parse(generateVercelConfig(s)!);
    expect(vercel.redirects).toContainEqual({
      source: '/shop/',
      destination: 'https://shop.example.com/',
      statusCode: 301
    });
    const files = generateProject(s);
    expect(files.get(HOST_REDIRECTS_FILE)).toContain('https://shop.example.com/ 301');
    const page = files.get(redirectFile('/shop/')) as string;
    expect(page).toContain('"https://shop.example.com/"');
    expect(page).toContain('http-equiv="refresh"');
    expect(page).not.toContain('resolve(');
  });

  it('is the end of a chain from another old address', () => {
    const s = run(withShop(), {
      type: 'redirect.add',
      from: '/store/',
      to: '/shop/'
    });
    expect(resolveRedirects(s).live.find((r) => r.from === '/store/')).toMatchObject({
      to: 'https://shop.example.com/',
      hops: 1,
      via: ['/shop/']
    });
    expect(generateHostRedirects(s)).toContain('/store/ https://shop.example.com/ 301');
  });
});
