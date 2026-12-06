/**
 * The handover section of an editable export's README (#2134): the services and accounts a site depends on outside its
 * folder, named without any secret value, and kept out of the way of `isGeneratedReadme`.
 */
import { describe, expect, it } from 'vitest';
import type { OwnerRef, ProjectState, SourceDoc } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { isGeneratedReadme, projectReadme } from '../../src/main/export';
import { HANDOVER_HEADING, projectHandover } from '../../src/main/handover';

const apply = (s: ProjectState, ops: Parameters<typeof applyOperations>[1]) => applyOperations(s, ops).state;
const trees = (s: ProjectState) =>
  s.site.pageOrder.map((id) => ({
    tree: s.pages[id],
    label: s.pages[id].title
  }));

function handoverSite(): ProjectState {
  const s = createStarterState('business', 'Harbour Studio', false);
  const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
  const source: SourceDoc = {
    schemaVersion: 1,
    id: 'news',
    name: 'Press feed',
    adapter: 'rest',
    collectionId: 'posts',
    config: {
      url: 'https://api.example.com/items?token=SHOULD-NOT-APPEAR',
      headers: { Authorization: 'Bearer ${secret:news-token}' }
    }
  };
  const next = apply(s, [
    {
      type: 'node.insert',
      newNodeId: 'n_form',
      owner,
      parentId: null,
      componentId: 'contact.form'
    },
    {
      type: 'instance.setProp',
      owner,
      nodeId: 'n_form',
      prop: 'provider',
      value: 'netlify'
    },
    {
      type: 'instance.setProp',
      owner,
      nodeId: 'n_form',
      prop: 'formName',
      value: 'enquiries'
    },
    {
      type: 'node.insert',
      newNodeId: 'n_form2',
      owner,
      parentId: null,
      componentId: 'contact.form'
    },
    {
      type: 'instance.setProp',
      owner,
      nodeId: 'n_form2',
      prop: 'provider',
      value: 'web3forms'
    },
    {
      type: 'instance.setProp',
      owner,
      nodeId: 'n_form2',
      prop: 'accessKey',
      value: 'KEY-SHOULD-NOT-APPEAR'
    },
    {
      type: 'node.insert',
      newNodeId: 'n_video',
      owner,
      parentId: null,
      componentId: 'media.video'
    },
    {
      type: 'instance.setProp',
      owner,
      nodeId: 'n_video',
      prop: 'url',
      value: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }
    }
  ]);
  return {
    ...next,
    sources: { news: source },
    site: {
      ...next.site,
      baseUrl: 'https://harbour.example',
      integrations: { plausible: { site: 'harbour.example' } },
      verification: { google: 'abc123' }
    }
  };
}

describe('the handover section of an exported README', () => {
  it('names the site’s outside services and never a secret value', () => {
    const text = projectHandover(handoverSite(), trees(handoverSite()));
    expect(text).toContain(HANDOVER_HEADING);
    expect(text).toContain('Open Project');
    expect(text).toContain('`https://harbour.example`');
    expect(text).toMatch(/static website/);
    expect(text).toMatch(/Home[^\n]*Netlify Forms, form `enquiries`/);
    expect(text).toMatch(/Home[^\n]*Web3Forms/);
    expect(text).toContain('Plausible');
    expect(text).toContain('Google Search Console');
    expect(text).toMatch(/Home[^\n]*YouTube/);
    expect(text).toContain('Press feed');
    expect(text).toContain('`api.example.com`');
    expect(text).toContain('`NEWS_TOKEN`');
    expect(text).not.toContain('SHOULD-NOT-APPEAR');
    expect(text).not.toContain('abc123');
  });

  it('says which forms send after Cloudflare Turnstile’s check, and whose account the widget is in (#2625)', () => {
    const s = handoverSite();
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    expect(projectHandover(s, trees(s))).not.toContain('Turnstile');
    const set = (nodeId: string) =>
      apply(s, [{ type: 'instance.setProp', owner, nodeId, prop: 'turnstileSiteKey', value: '0x4AAAAAAADnPIDROrmt1Wwj' }]);
    const text = projectHandover(set('n_form2'), trees(set('n_form2')));
    expect(text).toMatch(/Home[^\n]*Web3Forms \(an access key is set\), after Cloudflare Turnstile’s check/);
    expect(text).toMatch(/Cloudflare account that made it, with the hostnames it works on/);
    expect(text).not.toContain('0x4AAAAAAADnPIDROrmt1Wwj');
    // A form endpoint's line says it too.
    const at = (prop: string, value: string) => ({ type: 'instance.setProp' as const, owner, nodeId: 'n_form', prop, value });
    const endpoint = apply(s, [
      at('provider', 'endpoint'),
      at('endpoint', 'https://formspree.io/f/abc123'),
      at('turnstileSiteKey', '0x4AAAAAAADnPIDROrmt1Wwj')
    ]);
    expect(projectHandover(endpoint, trees(endpoint))).toMatch(
      /a form endpoint at [^\n]*formspree\.io[^\n]*, after Cloudflare Turnstile’s check/
    );
    // Netlify Forms doesn't take one: the key kept on that form does nothing.
    expect(projectHandover(set('n_form'), trees(set('n_form')))).not.toContain('Turnstile');
  });

  it('names the host the site publishes to, beside the host the folder’s own rules are written for (#2642)', () => {
    const s = createStarterState('business', 'Plain', false);
    expect(projectHandover(s, trees(s))).toContain(
      '- Redirect and caching rules are written for Cloudflare Pages, Netlify, Vercel and Apache or LiteSpeed (cPanel hosting)\n'
    );
    expect(projectHandover(s, trees(s))).not.toContain('Published to');
    const text = projectHandover(s, trees(s), { provider: 'netlify', kind: 'site', siteName: 'harbour-studio' });
    expect(text).toContain('- Published to: Netlify, the site `harbour-studio`, with that host’s own redirect and caching rules\n');
    expect(text).toContain(
      '- Redirect and caching rules in this folder, for a build of its own, are written for Cloudflare Pages, Netlify, Vercel and Apache or LiteSpeed (cPanel hosting)\n'
    );
    expect(projectHandover(s, trees(s), { provider: 'cloudflare', kind: 'pages', siteName: 'harbour' })).toContain(
      '- Published to: Cloudflare, the Pages project `harbour`, with'
    );
    // A site name that could not be checked is left out; the host is still named.
    expect(projectHandover(s, trees(s), { provider: 'netlify', kind: 'site' })).toContain(
      '- Published to: Netlify, with that host’s own redirect and caching rules\n'
    );
    // A Node.js server reads no host's rules: only where it is published.
    const node = { ...s, site: { ...s.site, deployTarget: 'node' as const } };
    const full = projectHandover(node, trees(node), { provider: 'vercel', kind: 'site', siteName: 'harbour' });
    expect(full).toContain('- Published to: Vercel, the site `harbour`\n');
    expect(full).not.toContain('Redirect and caching rules');
  });

  it('says plainly when there is nothing outside to hand over', () => {
    const s = createStarterState('business', 'Plain', false);
    const text = projectHandover(s, trees(s));
    expect(text).toContain('not set yet');
    expect(text).toContain('No analytics or search engine verification');
    expect(text).toContain('None: the site’s content is all in this folder.');
  });

  it('names the folder the site is served from when only a folder is set (#2916)', () => {
    const s = apply(createStarterState('business', 'Handbook', false), [{ type: 'site.update', baseUrl: '/handbook' }]);
    expect(projectHandover(s, trees(s))).toContain(
      '- Public URL: no address yet; the site is served from the folder `/handbook` (Site settings › Site details)\n'
    );
  });

  it('goes into the README before the notices and leaves it one the app wrote', () => {
    const s = handoverSite();
    const readme = projectReadme('Harbour Studio', false, undefined, false, true, null, false, false, projectHandover(s, trees(s)));
    expect(readme.indexOf(HANDOVER_HEADING)).toBeGreaterThan(0);
    expect(readme.indexOf(HANDOVER_HEADING)).toBeLessThan(readme.indexOf('## Notices'));
    expect(isGeneratedReadme(readme)).toBe(true);
    // Another project's handover is as much the app's; the owner's own change to the rest is not.
    expect(isGeneratedReadme(readme.replace('npm run dev', 'npm run dev -- --host'))).toBe(false);
    expect(readme.replace(/\n## Handover[\s\S]*?(?=\n## Notices)/, '')).toBe(
      projectReadme('Harbour Studio', false, undefined, false, true)
    );
  });

  it('lists Simple Analytics, Pirsch and Rybbit when added, without their codes (#3609)', () => {
    const s = handoverSite();
    s.site.integrations = {
      simpleAnalytics: {},
      pirsch: { code: 'zddEQ4e6QGDno9GCe6dofGgWARPEyJWt' },
      rybbit: { siteId: 'a1b2c3d4e5f6', host: 'https://rybbit.example.com' }
    };
    const text = projectHandover(s, trees(s));
    for (const name of ['Simple Analytics', 'Pirsch', 'Rybbit'])
      expect(text).toContain(`- ${name}: the service’s own account holds the data\n`);
    for (const leak of ['zddEQ4e6', 'a1b2c3d4e5f6']) expect(text).not.toContain(leak);
  });

  it('says Microsoft Clarity records sessions, and that it sets cookies and waits for a yes on a site that asks (#3610)', () => {
    const s = handoverSite();
    s.site.integrations = { clarity: { projectId: 'abcde12345' } };
    const off = projectHandover(s, trees(s));
    expect(off).toContain('- Microsoft Clarity: the service’s own account holds the data; it records visitors’ sessions\n');
    expect(off).not.toContain('abcde12345');
    s.site.privacyConsent = true;
    const text = projectHandover(s, trees(s));
    expect(text).toContain(
      '- Microsoft Clarity: the service’s own account holds the data; it records visitors’ sessions; it sets cookies, and loads only after a visitor agrees\n'
    );
    expect(text).not.toContain('abcde12345');
  });

  it('leaks no credential from an address, a token or a name, and survives odd settings', () => {
    const base = handoverSite();
    const owner: OwnerRef = { kind: 'page', id: base.site.homePageId };
    const s = apply(base, [
      { type: 'node.insert', newNodeId: 'n_form3', owner, parentId: null, componentId: 'contact.form' },
      { type: 'instance.setProp', owner, nodeId: 'n_form3', prop: 'endpoint', value: '//user:PASSWORD@forms.example/f/1?k=SECRET' },
      { type: 'node.insert', newNodeId: 'n_video2', owner, parentId: null, componentId: 'media.video' },
      { type: 'instance.setProp', owner, nodeId: 'n_video2', prop: 'url', value: { url: 'https://cdn.example.com/clip.mp4?sig=SECRET' } }
    ]);
    s.site.integrations = { cloudflare: { token: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' } };
    s.pages[s.site.homePageId].title = 'Home [click](https://evil.example)';
    (s.pages[s.site.homePageId].nodes.n_form2 as unknown as { props: Record<string, unknown> }).props.provider = { toString: null };
    const text = projectHandover(s, trees(s));
    expect(text).toContain('`forms.example`');
    expect(text).toContain('video files from `cdn.example.com`');
    expect(text).toContain('Cloudflare Web Analytics');
    expect(text).toContain('Home \\[click\\]\\(https://evil.example\\)');
    for (const leak of ['PASSWORD', 'SECRET', 'a1b2c3d4e5f6']) expect(text).not.toContain(leak);
  });

  it('marks a draft page’s services, refuses odd local paths, and leaves an owner’s own handover heading alone', () => {
    const base = handoverSite();
    const owner: OwnerRef = { kind: 'page', id: 'pg_draft' };
    const s = apply(base, [
      { type: 'page.create', pageId: 'pg_draft', title: 'Soon', route: '/soon/' },
      { type: 'page.update', pageId: 'pg_draft', draft: true },
      { type: 'node.insert', newNodeId: 'n_dform', owner, parentId: null, componentId: 'contact.form' },
      { type: 'instance.setProp', owner, nodeId: 'n_dform', prop: 'endpoint', value: '/\\user:PASSWORD@forms.example/submit' }
    ]);
    const text = projectHandover(s, trees(s));
    expect(text).toContain('Soon \\(draft\\)');
    expect(text).not.toContain('PASSWORD');
    const ownersOwn = projectReadme('Mine').replace('## Notices', `${HANDOVER_HEADING}\n\nCall Sam for the keys.\n\n## Notices`);
    expect(isGeneratedReadme(ownersOwn)).toBe(false);
  });

  it('says every integration waits for consent once the site asks, and which set cookies', () => {
    const s = handoverSite();
    s.site.integrations = { cloudflare: { token: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' }, googleAnalytics: { measurementId: 'G-ABC12345' } };
    const line = (name: string) =>
      projectHandover(s, trees(s))
        .split('\n')
        .find((l) => l.startsWith(`- ${name}:`));
    for (const name of ['Cloudflare Web Analytics', 'Google Analytics']) expect(line(name)).not.toContain('agrees');
    s.site.privacyConsent = true;
    expect(line('Cloudflare Web Analytics')).toBe(
      '- Cloudflare Web Analytics: the service’s own account holds the data; it sets no cookies, and loads only after a visitor agrees'
    );
    expect(line('Google Analytics')).toBe(
      '- Google Analytics: the service’s own account holds the data; it sets cookies, and loads only after a visitor agrees'
    );
    // Matomo sets them only as the author chooses.
    s.site.integrations = { matomo: { siteId: '7', host: 'https://example.matomo.cloud' } };
    expect(line('Matomo')).toBe(
      '- Matomo: the service’s own account holds the data; it sets no cookies, and loads only after a visitor agrees'
    );
    s.site.integrations = { matomo: { siteId: '7', host: 'https://example.matomo.cloud', cookies: 'on' } };
    expect(line('Matomo')).toBe(
      '- Matomo: the service’s own account holds the data; it sets cookies, and loads only after a visitor agrees'
    );
    s.site.integrations = { cloudflare: { token: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' } };
    // A hand edit that leaves anything but off there still holds them (asksConsent).
    (s.site as unknown as { privacyConsent: unknown }).privacyConsent = 'false';
    expect(line('Cloudflare Web Analytics')).toContain('only after a visitor agrees');
  });

  it('says Google Ads sets cookies for advertising, whether or not the site asks first (#3623)', () => {
    const s = handoverSite();
    s.site.integrations = { googleAds: { conversionId: 'AW-123456789', label: 'AbC-D_efG123' } };
    const line = () =>
      projectHandover(s, trees(s))
        .split('\n')
        .find((l) => l.startsWith('- Google Ads:'));
    expect(line()).toBe(
      '- Google Ads: the service’s own account holds the data; it is the Google tag of the site’s Google Ads account; it sets cookies for advertising'
    );
    s.site.privacyConsent = true;
    expect(line()).toBe(
      '- Google Ads: the service’s own account holds the data; it is the Google tag of the site’s Google Ads account; it sets cookies for advertising, and loads only after a visitor agrees'
    );
  });
});
