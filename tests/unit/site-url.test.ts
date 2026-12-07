import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, generateRedirect, generateRobots, generateSitemap } from '@generator/index';
import { GEN_ROOT } from '@shared/component-paths';
import { checkPublicUrl, checkSiteUrl, hostPublicUrl, publicUrl, publicUrlStanding, publicUrlUnset, siteMount } from '@shared/public-url';
import { LANGUAGE_CODE_ERROR, siteLanguageProblem } from '@shared/languages';
import { publicUrlNote, publicUrlWarning } from '@generator/checks';

const fresh = () => createStarterState('business', 'Test Studio', false);
const apply = (s: ProjectState, ...ops: Parameters<typeof applyOperations>[1]) => applyOperations(s, ops).state;
const refusal = (s: ProjectState, op: Partial<Extract<Parameters<typeof applyOperations>[1][number], { type: 'site.update' }>>) => {
  try {
    applyOperations(s, [{ type: 'site.update', ...op }]);
  } catch (e) {
    return (e as Error).message;
  }
  return null;
};
const about = (s: ProjectState) => generateProject(s).get('src/routes/about/+page.svelte')!;
/** The site with a sharing image, so its absolute address is written too. */
const withSocialImage = (s: ProjectState) => {
  s.assets.assets['a1'] = {
    id: 'a1',
    name: 'Social',
    file: 'static/assets/social.jpg',
    mime: 'image/jpeg',
    bytes: 1,
    width: 1200,
    height: 630,
    hash: 'x',
    kind: 'image',
    createdAt: ''
  };
  s.site.socialImage = 'a1';
  return s;
};

describe('the public URL', () => {
  it('stores a normal https address in the form browsers use', () => {
    expect(apply(fresh(), { type: 'site.update', baseUrl: '  https://Studio.Example:443/  ' }).site.baseUrl).toBe('https://studio.example');
    expect(apply(fresh(), { type: 'site.update', baseUrl: 'https://studio.example:8443' }).site.baseUrl).toBe(
      'https://studio.example:8443'
    );
  });

  it('stores a subdirectory deployment without its trailing slash', () => {
    expect(apply(fresh(), { type: 'site.update', baseUrl: 'https://me.github.io/my-site/' }).site.baseUrl).toBe(
      'https://me.github.io/my-site'
    );
  });

  it('refuses a port browsers reject, names it, and keeps the last valid setting', () => {
    const s = apply(fresh(), { type: 'site.update', baseUrl: 'https://studio.example' });
    expect(refusal(s, { baseUrl: 'https://example.com:65536' })).toBe('The port 65536 is not valid. Use a port from 1 to 65535.');
    expect(refusal(s, { baseUrl: 'https://example.com:0' })).toMatch(/port 0 is not valid/);
    expect(s.site.baseUrl).toBe('https://studio.example');
  });

  it('clears the setting when emptied', () => {
    const s = apply(fresh(), { type: 'site.update', baseUrl: 'https://studio.example' });
    expect(apply(s, { type: 'site.update', baseUrl: '  ' }).site.baseUrl).toBeUndefined();
  });

  it('names the part that is wrong, checked before the parser repairs it', () => {
    const message = (t: string) => {
      const c = checkPublicUrl(t);
      return c.ok ? null : c.message;
    };
    expect(message('https://example.com:abc')).toMatch(/port “abc” is not a number/);
    expect(message('https://example.com:')).toMatch(/Add the port number/);
    expect(message('https://user:pw@example.com')).toMatch(/user name and password/);
    expect(message('https://@example.com')).toMatch(/user name and password/);
    expect(message('https://example.com/?')).toMatch(/query/);
    expect(message('https://example.com/#')).toMatch(/“#”/);
    expect(message('https:///about')).toMatch(/needs a host name/);
    expect(message('https://example.com/a/../b')).toBe(
      'The path of the public URL can’t have a “..” part. Write the folder the site is published in.'
    );
    expect(message('https://example.com/a/%2e%2e/b')).toMatch(/“%2e%2e” can’t be part/);
    expect(message('https://example.com//studio')).toMatch(/empty part/);
    expect(message('https://exa_mple.com')).toMatch(/“exa_mple\.com” is not a host name/);
    expect(message('https://exa mple.com')).toMatch(/spaces/);
    expect(message('https://example.com\u0000/')).toMatch(/control characters/);
    expect(message('https://example.com\\studio')).toMatch(/rather than “\\”/);
    expect(message('https:/example.com')).toBe('Write https:// with two slashes before the host name.');
    expect(message('https://example.com/./studio')).toMatch(/can’t have a “\.” part/);
    expect(message(`https://${'a'.repeat(64)}.example`)).toMatch(/is not a host name/);
    expect(checkPublicUrl(`https://${'a'.repeat(63)}.example`)).toMatchObject({ ok: true });
    // A port the URL parser takes but browsers refuse to open.
    expect(message('https://example.com:25/studio/')).toBe(
      'Browsers refuse to open web pages on port 25. Use another port, or leave it out for the usual 443.'
    );
    expect(message('https://example.com:10080')).toMatch(/port 10080/);
    expect(checkPublicUrl('https://example.com:8443')).toMatchObject({ ok: true });
    expect(message('ftp://example.com')).toMatch(/not ftp:/);
    // As typed, and once an accented host name is encoded for DNS.
    expect(message(`https://example.com/${'a'.repeat(181)}`)).toMatch(/at most 200/);
    expect(checkPublicUrl(`https://example.com/${'a'.repeat(180)}`)).toMatchObject({ ok: true });
    const accented = `https://bücher.example/${'a'.repeat(175)}`;
    expect(accented.length).toBeLessThanOrEqual(200);
    expect(message(accented)).toMatch(/at most 200/);
    expect(checkPublicUrl('https://[::1]:8080/')).toEqual({ ok: true, url: 'https://[::1]:8080' });
    expect(checkPublicUrl('https://bücher.example')).toEqual({ ok: true, url: 'https://xn--bcher-kva.example' });
  });

  it('offers https:// for an ordinary host name, and https for http', () => {
    expect(checkPublicUrl('kloof.example')).toEqual({
      ok: false,
      message: 'Start the public URL with https://, as in https://kloof.example.',
      suggestion: 'https://kloof.example'
    });
    expect(checkPublicUrl('kloof.example:8443/studio/')).toMatchObject({ ok: false, suggestion: 'https://kloof.example:8443/studio' });
    expect(checkPublicUrl('http://kloof.example/')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Change http:\/\/ to https:\/\//),
      suggestion: 'https://kloof.example'
    });
    // Not an address anyone meant, or a port named for plain http: refused, with no offer.
    for (const t of [
      'English',
      'localhost:3000',
      '/studio',
      '//kloof.example',
      'kloof.example:65536',
      'http://kloof.example:80/studio',
      'http://kloof.example:8080'
    ]) {
      const c = checkPublicUrl(t);
      expect(c.ok).toBe(false);
      expect(c).not.toHaveProperty('suggestion');
    }
  });
});

describe('links built from the public URL', () => {
  it('agree with the accepted address at the root', () => {
    const s = apply(fresh(), { type: 'site.update', baseUrl: 'https://Studio.Example/' });
    const files = generateProject(s);
    expect(about(s)).toContain('<link rel="canonical" href={"https://studio.example/about/"} />');
    expect(about(s)).toContain('<meta property="og:url" content={"https://studio.example/about/"} />');
    expect(files.get('static/sitemap.xml')).toContain('<loc>https://studio.example/about/</loc>');
    expect(files.get('static/robots.txt')).toContain('Sitemap: https://studio.example/sitemap.xml');
    expect(JSON.parse(files.get(`${GEN_ROOT}/paths.json`)!)).toEqual({ base: '' });
  });

  it('agree with the accepted address in a subdirectory', () => {
    const s = withSocialImage(apply(fresh(), { type: 'site.update', baseUrl: 'https://me.github.io/studio/' }));
    const files = generateProject(s);
    expect(about(s)).toContain('<link rel="canonical" href={"https://me.github.io/studio/about/"} />');
    expect(about(s)).toContain('<meta property="og:url" content={"https://me.github.io/studio/about/"} />');
    expect(about(s)).toContain('<meta property="og:image" content={"https://me.github.io/studio/assets/social.jpg"} />');
    expect(files.get('static/sitemap.xml')).toContain('<loc>https://me.github.io/studio/about/</loc>');
    expect(files.get('static/robots.txt')).toContain('Sitemap: https://me.github.io/studio/sitemap.xml');
    expect(JSON.parse(files.get(`${GEN_ROOT}/paths.json`)!)).toEqual({ base: '/studio' });
    const page = s.pages[s.site.pageOrder[1]];
    expect(generateRedirect(s, '/old/', page)).toContain(`href={"https://me.github.io/studio${page.route}"}`);
  });

  it('leave out every absolute link when the saved address cannot be used', () => {
    // Saved by an earlier version, or by hand: the build must not crawl a link browsers reject.
    for (const saved of [
      'https://example.com:65536',
      'https://example.com:25',
      'http://studio.example',
      'kloof.example',
      'https://studio.example/a b'
    ]) {
      const s = withSocialImage(fresh());
      s.site.baseUrl = saved;
      expect(generateRedirect(s, '/old/', s.pages[s.site.pageOrder[1]])).not.toContain('canonical');
      expect(publicUrl(s.site)).toBeUndefined();
      const files = generateProject(s);
      expect(files.has('static/sitemap.xml')).toBe(false);
      expect(generateSitemap(s)).toBeNull();
      expect(generateRobots(s)).not.toContain('Sitemap');
      expect(about(s)).not.toMatch(/canonical|og:url|og:image"/);
      expect(JSON.parse(files.get(`${GEN_ROOT}/paths.json`)!)).toEqual({ base: '' });
    }
  });

  it('read an address saved before it was normalized in the form browsers use', () => {
    const s = fresh();
    s.site.baseUrl = 'https://Me.GitHub.io:443/studio/';
    expect(generateSitemap(s)).toContain('<loc>https://me.github.io/studio/about/</loc>');
    expect(JSON.parse(generateProject(s).get(`${GEN_ROOT}/paths.json`)!)).toEqual({ base: '/studio' });
  });
});

describe('the export warning about the public URL', () => {
  it('says the same before the export in the future tense, and is quiet for a usable address', () => {
    const s = fresh();
    const after = publicUrlWarning(s)!;
    const before = publicUrlWarning(s, true)!;
    expect(before).toMatch(/^No public site URL is set, so the export will leave out canonical links, social image URLs and the sitemap\./);
    expect(after).toContain('were omitted');
    expect(publicUrlNote(s, true)?.destination).toEqual({ kind: 'site', field: 'baseUrl' });
    s.site.baseUrl = 'https://example.com:65536';
    expect(publicUrlWarning(s, true)).toMatch(/can’t be used, so the export will leave out /);
    s.site.baseUrl = 'https://studio.example';
    expect(publicUrlWarning(s, true)).toBeNull();
    expect(publicUrlNote(s, true)).toBeNull();
  });
  it('says when none is set, says why a saved one cannot be used, and is quiet for a good one', () => {
    const s = fresh();
    expect(publicUrlWarning(s)).toMatch(/^No public site URL is set/);
    s.site.baseUrl = '   ';
    expect(publicUrlWarning(s)).toMatch(/^No public site URL is set/);
    s.site.baseUrl = 'https://example.com:65536';
    expect(publicUrlWarning(s)).toBe(
      'The public site URL “https://example.com:65536” can’t be used, so canonical links, social image URLs and the sitemap were omitted. The port 65536 is not valid. Use a port from 1 to 65535. Correct the Public URL in Site settings › Site details.'
    );
    // A value of another kind, written by hand, is one that can't be used rather than none.
    (s.site as unknown as Record<string, unknown>).baseUrl = 65536;
    expect(publicUrlWarning(s)).toMatch(/^The public site URL “65536” can’t be used/);
    (s.site as unknown as Record<string, unknown>).baseUrl = ['https://studio.example'];
    expect(publicUrlWarning(s)).toMatch(/^The public site URL “\["https:\/\/studio\.example"\]” can’t be used/);
    (s.site as unknown as Record<string, unknown>).baseUrl = { toString: null };
    expect(publicUrlWarning(s)).toMatch(/can’t be used/);
    s.site.baseUrl = 'https://studio.example/';
    expect(publicUrlWarning(s)).toBeNull();
  });
  it('names the links between translations when pages are linked as translations', () => {
    const s = fresh();
    const en = s.site.pageOrder.find((id) => s.pages[id].title === 'About')!;
    const res = applyOperations(s, [{ type: 'page.duplicate', pageId: en, title: 'À propos' }]);
    const fr = (res.results[0] as { pageId: string }).pageId;
    const linked = apply(res.state, { type: 'page.update', pageId: fr, route: '/fr/a-propos/', language: 'fr', linkTranslationTo: en });
    expect(publicUrlWarning(linked)).toBe(
      'No public site URL is set, so canonical links, social image URLs, search-engine links between translations and the sitemap were omitted. If the site will have its own address, add it as the Public URL in Site settings › Site details.'
    );
    // A draft version is not on the website, so there are no translations to link.
    expect(publicUrlWarning(apply(linked, { type: 'page.update', pageId: fr, draft: true }))).toMatch(
      /social image URLs and the sitemap were omitted\./
    );
    // With a public address the links are written with full addresses and nothing is omitted.
    expect(publicUrlWarning(apply(linked, { type: 'site.update', baseUrl: 'https://studio.example/' }))).toBeNull();
  });
});

describe('a site served from a folder, or on a private network (#2916)', () => {
  it('stores a folder alone, and an http:// address on a private network, in the form the site is built from', () => {
    expect(apply(fresh(), { type: 'site.update', baseUrl: ' /handbook/ ' }).site.baseUrl).toBe('/handbook');
    expect(apply(fresh(), { type: 'site.update', baseUrl: '/docs/handbook' }).site.baseUrl).toBe('/docs/handbook');
    expect(apply(fresh(), { type: 'site.update', baseUrl: '/' }).site.baseUrl).toBeUndefined();
    expect(apply(fresh(), { type: 'site.update', baseUrl: 'http://127.0.0.1:8778/handbook/' }).site.baseUrl).toBe(
      'http://127.0.0.1:8778/handbook'
    );
    expect(apply(fresh(), { type: 'site.update', baseUrl: 'HTTP://Intranet.Local:80/handbook' }).site.baseUrl).toBe(
      'http://intranet.local/handbook'
    );
    for (const internal of [
      'http://localhost:5173',
      'http://wiki/handbook',
      'http://10.0.0.8',
      'http://172.16.4.2',
      'http://172.31.255.1',
      'http://192.168.1.20/docs',
      'http://169.254.1.1',
      'http://100.64.0.1',
      'http://100.127.255.1',
      'http://[::ffff:10.0.0.1]/handbook',
      'http://[::ffff:192.168.0.9]',
      'http://docs.corp',
      'http://hr.intranet',
      'http://nas.home.arpa',
      'http://kb.internal',
      'http://box.lan',
      'http://app.localhost',
      'http://[::1]:8080',
      'http://[fd12::1]',
      'http://[fc00::1]',
      'http://[fe80::1]',
      'http://[febf::1]'
    ])
      expect(checkSiteUrl(internal), internal).toMatchObject({ ok: true });
  });

  it('refuses http:// for a public host, and every folder the build can’t take', () => {
    const message = (t: string) => {
      const c = checkSiteUrl(t);
      return c.ok ? null : c.message;
    };
    for (const pub of [
      'http://studio.example',
      'http://172.32.0.1',
      'http://11.0.0.1',
      'http://192.169.0.1',
      'http://8.8.8.8',
      'http://kloof.studio/handbook',
      'http://[2001:db8::1]',
      'http://local.example.com',
      'http://100.63.0.1',
      'http://100.128.0.1',
      'http://172.15.0.1',
      'http://169.255.0.1',
      'http://[fc0::1]',
      'http://[fec0::1]',
      'http://[2001:db8::1]',
      'http://[::ffff:8.8.8.8]',
      'http://com./handbook',
      'http://mylocal.com',
      'http://evil-lan.com',
      'http://intranet.local@evil.com'
    ])
      expect(message(pub), pub).toMatch(/Change http:\/\/ to https:\/\/.*private network/);
    expect(checkSiteUrl('http://kloof.studio/handbook')).toMatchObject({ ok: false, suggestion: 'https://kloof.studio/handbook' });
    expect(message('//kloof.example/handbook')).toMatch(/full address/);
    expect(message('/hand book')).toMatch(/spaces/);
    expect(message('/a/../b')).toMatch(/can’t have a “\.\.” part/);
    expect(message('/a//b')).toMatch(/empty part/);
    expect(message('/handbook?x=1')).toMatch(/query/);
    expect(message('/handbook#top')).toMatch(/“#”/);
    expect(message('/hand%20book')).toMatch(/“hand%20book” can’t be part/);
    expect(message('http://intranet.local:25/handbook')).toBe(
      'Browsers refuse to open web pages on port 25. Use another port, or leave it out for the usual 80.'
    );
    expect(message('ftp://intranet.local')).toMatch(/not ftp:/);
    // A private host's address with a part it can't have is refused for that part, not sent to https.
    expect(message('http://intranet.local:abc/handbook')).toMatch(/port “abc” is not a number/);
    expect(message('http://127.0.0.1:65536/handbook')).toMatch(/port 65536 is not valid/);
    expect(message('http://user:pw@intranet.local')).toMatch(/user name and password/);
    // A folder whose name starts with "." is hidden by servers and the app's preview, in an address or alone.
    expect(message('/.handbook')).toMatch(/“\.handbook” can’t be part .* hidden/);
    expect(message('https://example.com/docs/.hidden')).toMatch(/“\.hidden” can’t be part .* hidden/);
    expect(checkSiteUrl('/v1.2/handbook')).toEqual({ ok: true, url: '/v1.2/handbook' });
    expect(message('/docs/.hidden/handbook')).toMatch(/“\.hidden” can’t be part/);
    expect(checkSiteUrl('https://docs.example.org/.well-known/handbook')).toEqual({
      ok: true,
      url: 'https://docs.example.org/.well-known/handbook'
    });
    expect(message('English')).toMatch(/or only the folder/);
  });

  it('is never taken where an address a host serves the site at is meant', () => {
    expect(checkPublicUrl('http://intranet.local/handbook')).toMatchObject({
      ok: false,
      message: 'Change http:// to https://, which browsers expect of a published site.'
    });
    for (const t of ['/handbook', 'http://intranet.local/handbook', 'http://127.0.0.1:8778/handbook']) {
      expect(checkPublicUrl(t).ok, t).toBe(false);
      expect(hostPublicUrl(t), t).toBeNull();
    }
  });

  it('builds a folder alone under it, with relative links and no absolute ones', () => {
    const s = withSocialImage(apply(fresh(), { type: 'site.update', baseUrl: '/handbook' }));
    expect(publicUrl(s.site)).toBeUndefined();
    expect(siteMount(s.site)).toBe('/handbook');
    const files = generateProject(s);
    expect(JSON.parse(files.get(`${GEN_ROOT}/paths.json`)!)).toEqual({ base: '/handbook' });
    expect(about(s)).not.toMatch(/canonical|og:url|og:image"/);
    expect(files.has('static/sitemap.xml')).toBe(false);
    expect(generateRobots(s)).not.toContain('Sitemap');
    expect(generateRobots(s)).toContain('/handbook/');
    expect(publicUrlWarning(s)).toBe(
      'The public site URL names only the folder /handbook, so canonical links, social image URLs and the sitemap were omitted. If the site will have its own address, add it before the folder in Site settings › Site details.'
    );
  });

  it('builds an intranet address under its folder, with links to that address', () => {
    const s = apply(fresh(), { type: 'site.update', baseUrl: 'http://intranet.local/handbook' });
    const files = generateProject(s);
    expect(JSON.parse(files.get(`${GEN_ROOT}/paths.json`)!)).toEqual({ base: '/handbook' });
    expect(about(s)).toContain('<link rel="canonical" href={"http://intranet.local/handbook/about/"} />');
    expect(files.get('static/sitemap.xml')).toContain('<loc>http://intranet.local/handbook/about/</loc>');
    expect(generateRobots(s)).toContain('Sitemap: http://intranet.local/handbook/sitemap.xml');
    expect(publicUrlWarning(s)).toBeNull();
  });

  it('counts a folder alone and an intranet address as set on purpose, never a stand-in to replace', () => {
    for (const set of [
      '/handbook',
      '/example.com',
      'http://intranet.local/handbook',
      'http://127.0.0.1:8778/handbook',
      'http://localhost:4000'
    ])
      expect(publicUrlUnset(set), set).toBe(false);
    expect(publicUrlStanding('/handbook', 'https://kloof.netlify.app')).toBe('other');
    expect(publicUrlStanding('http://127.0.0.1:8778/handbook', 'https://kloof.netlify.app')).toBe('other');
  });
});

describe('the site language', () => {
  it('is refused with the same reason Site details shows beside the field', () => {
    const s = fresh();
    expect(siteLanguageProblem(s, 'English')).toBe(LANGUAGE_CODE_ERROR);
    expect(refusal(s, { language: 'English' })).toBe(LANGUAGE_CODE_ERROR);
    expect(siteLanguageProblem(s, 'en-GB')).toBeNull();
    expect(apply(s, { type: 'site.update', language: 'en-GB' }).site.language).toBe('en-GB');
  });
});

describe('the public URL against a host’s address for the site (#2641)', () => {
  it('counts none, and one on a stand-in host, as not set', () => {
    for (const unset of [
      undefined,
      '',
      '  ',
      'https://example.com',
      'https://www.example.org/studio',
      'https://localhost:4000',
      'https://127.0.0.1',
      'https://[::1]:8443',
      'https://studio.test',
      'example.com'
    ])
      expect(publicUrlUnset(unset), String(unset)).toBe(true);
    for (const set of ['https://kloof.studio', 'https://kloof.netlify.app', 'not a url']) expect(publicUrlUnset(set), set).toBe(false);
  });

  it('takes a host’s address in the form a public URL keeps, and nothing a public URL can’t be', () => {
    expect(hostPublicUrl('https://kloof.netlify.app/')).toBe('https://kloof.netlify.app');
    expect(hostPublicUrl('https://BÜCHER.shop/')).toBe('https://xn--bcher-kva.shop');
    expect(hostPublicUrl('https://kloof.shop:8443/studio/')).toBe('https://kloof.shop:8443/studio');
    for (const none of [null, undefined, '', 'http://kloof.shop', 'https://localhost', 'https://kloof.example'])
      expect(hostPublicUrl(none), String(none)).toBeNull();
  });

  it('reads the same address however it is written as the live one, and any other as another', () => {
    const live = 'https://kloof.studio';
    for (const same of [live, 'https://Kloof.Studio:443/', ' https://kloof.studio '])
      expect(publicUrlStanding(same, live), same).toBe('live');
    for (const other of [
      'https://www.kloof.studio',
      'https://kloof.studio/blog',
      'https://kloof.studio:8443',
      'http://kloof.studio',
      'not a url'
    ])
      expect(publicUrlStanding(other, live), other).toBe('other');
    expect(publicUrlStanding(undefined, live)).toBe('unset');
  });
});
