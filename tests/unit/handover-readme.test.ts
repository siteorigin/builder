/**
 * The handover section of an editable export's README (#2134): the services and accounts a site depends on outside its
 * folder, named without any secret value, and kept out of the way of `isGeneratedReadme`.
 */
import { describe, expect, it } from 'vitest';
import type { EnumProp, OwnerRef, ProjectState, SourceDoc } from '@shared/types';
import { installComponent, makeInstance } from '@engine/install';
import {
  NEWSLETTER_FORM_IMPORT,
  NEWSLETTER_IMPORT,
  newsletterRegistry,
  type PostingNewsletterProvider,
  type ProviderFormNewsletterProvider
} from '@shared/form-contract';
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

  it('lists OpenPanel when added, without its client ID (#5761)', () => {
    const s = handoverSite();
    expect(projectHandover(s, trees(s))).not.toContain('OpenPanel');
    s.site.integrations = { openpanel: { clientId: '3f2a9c1e-7b4d-4e8a-9c2f-1a5d6e8b0c47' } };
    const text = projectHandover(s, trees(s));
    expect(text).toContain('- OpenPanel: the service’s own account holds the data\n');
    expect(text).not.toContain('3f2a9c1e');
  });

  it('lists Vemetric when added, without its token (#5763)', () => {
    const s = handoverSite();
    expect(projectHandover(s, trees(s))).not.toContain('Vemetric');
    s.site.integrations = { vemetric: { token: 'AbCdEf0123456789' } };
    const text = projectHandover(s, trees(s));
    expect(text).toContain('- Vemetric: the service’s own account holds the data\n');
    expect(text).not.toContain('AbCdEf0123456789');
  });

  it('lists Seline when added, without its token (#5762)', () => {
    const s = handoverSite();
    expect(projectHandover(s, trees(s))).not.toContain('Seline');
    s.site.integrations = { seline: { token: '0a1b2c3d4e5f6a7' } };
    const text = projectHandover(s, trees(s));
    expect(text).toContain('- Seline: the service’s own account holds the data\n');
    expect(text).not.toContain('0a1b2c3d4e5f6a7');
  });

  it('lists Clicky when added, with its cookies, without its site ID (#5764)', () => {
    const s = handoverSite();
    expect(projectHandover(s, trees(s))).not.toContain('Clicky');
    s.site.integrations = { clicky: { siteId: '101234567' } };
    const line = '- Clicky: the service’s own account holds the data; it uses cookies unless visitor privacy is on in its own preferences';
    expect(projectHandover(s, trees(s))).toContain(`${line}\n`);
    s.site.privacyConsent = true;
    const text = projectHandover(s, trees(s));
    expect(text).toContain(`${line}; it sets cookies, and loads only after a visitor agrees\n`);
    expect(text).not.toContain('101234567');
  });

  it('lists Cabin Analytics when added (#5758)', () => {
    const s = handoverSite();
    expect(projectHandover(s, trees(s))).not.toContain('Cabin');
    s.site.integrations = { cabin: {} };
    expect(projectHandover(s, trees(s))).toContain('- Cabin Analytics: the service’s own account holds the data\n');
  });

  it('lists Swetrix when added, without its project ID (#5760)', () => {
    const s = handoverSite();
    expect(projectHandover(s, trees(s))).not.toContain('Swetrix');
    s.site.integrations = { swetrix: { projectId: 'WvZCYTrOPzSK' } };
    const text = projectHandover(s, trees(s));
    expect(text).toContain('- Swetrix: the service’s own account holds the data\n');
    expect(text).not.toContain('WvZCYTrOPzSK');
  });

  it('lists Ahrefs Web Analytics when added, without its key (#5757)', () => {
    const s = handoverSite();
    expect(projectHandover(s, trees(s))).not.toContain('Ahrefs');
    s.site.integrations = { ahrefs: { dataKey: '1Dzcrz0P33jiAmdWB+YnVg' } };
    expect(projectHandover(s, trees(s))).toContain('- Ahrefs Web Analytics: the service’s own account holds the data\n');
    s.site.privacyConsent = true;
    const text = projectHandover(s, trees(s));
    expect(text).toContain(
      '- Ahrefs Web Analytics: the service’s own account holds the data; it sets no cookies, and loads only after a visitor agrees\n'
    );
    expect(text).not.toContain('1Dzcrz0P33');
  });

  it('says what Betterloop records, without its write key', () => {
    const s = handoverSite();
    expect(projectHandover(s, trees(s))).not.toContain('Betterloop');
    s.site.integrations = { betterloop: { writeKey: 'bl_0123456789abcdefghijklmn' } };
    const open = projectHandover(s, trees(s));
    expect(open).toContain('- Betterloop: the service’s own account holds the data; it records pageviews, clicks, errors and page speed\n');
    expect(open).not.toContain('bl_0123456789');
    s.site.privacyConsent = true;
    const text = projectHandover(s, trees(s));
    expect(text).toContain(
      '- Betterloop: the service’s own account holds the data; it records pageviews, clicks, errors and page speed; it sets no cookies, and loads only after a visitor agrees\n'
    );
    expect(text).not.toContain('bl_0123456789');
  });

  it('lists DataFast when added, without its website ID (#5759)', () => {
    const s = handoverSite();
    expect(projectHandover(s, trees(s))).not.toContain('DataFast');
    s.site.integrations = { datafast: { websiteId: 'dfid_AbC123', domain: 'riverside.test' } };
    expect(projectHandover(s, trees(s))).toContain('- DataFast: the service’s own account holds the data\n');
    s.site.privacyConsent = true;
    const text = projectHandover(s, trees(s));
    expect(text).toContain(
      '- DataFast: the service’s own account holds the data; it sets no cookies, and loads only after a visitor agrees\n'
    );
    expect(text).not.toContain('dfid_AbC123');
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
      '- Google Ads: the service’s own account holds the data; it is the Google tag of the site’s Google Ads account; it sets cookies for advertising, and loads for every visitor without asking'
    );
    s.site.privacyConsent = true;
    expect(line()).toBe(
      '- Google Ads: the service’s own account holds the data; it is the Google tag of the site’s Google Ads account; it sets cookies for advertising, and loads only after a visitor agrees to Marketing'
    );
  });

  it('says the Pinterest Tag records pages and leads, sets cookies for advertising and waits for Marketing, without its ID (#5791)', () => {
    const s = handoverSite();
    s.site.integrations = { pinterestTag: { tagId: '2612345678901' } };
    const line = () =>
      projectHandover(s, trees(s))
        .split('\n')
        .find((l) => l.startsWith('- Pinterest Tag:'));
    expect(line()).toBe(
      '- Pinterest Tag: the service’s own account holds the data; it records the pages visitors see, and each form sent as a lead, for the site’s Pinterest ads; it sets cookies for advertising, and loads for every visitor without asking'
    );
    s.site.privacyConsent = true;
    expect(line()).toBe(
      '- Pinterest Tag: the service’s own account holds the data; it records the pages visitors see, and each form sent as a lead, for the site’s Pinterest ads; it sets cookies for advertising, and loads only after a visitor agrees to Marketing'
    );
    expect(projectHandover(s, trees(s))).not.toContain('2612345678901');
  });

  it('says the TikTok Pixel records pages and forms, sets cookies for advertising and waits for Marketing, without its ID (#5790)', () => {
    const s = handoverSite();
    s.site.integrations = { tiktokPixel: { pixelId: 'C4A1B2C3D4E5F6G7H8I9' } };
    const line = () =>
      projectHandover(s, trees(s))
        .split('\n')
        .find((l) => l.startsWith('- TikTok Pixel:'));
    expect(line()).toBe(
      '- TikTok Pixel: the service’s own account holds the data; it records the pages visitors see, and each form sent, for the site’s TikTok ads; it sets cookies for advertising, and loads for every visitor without asking'
    );
    s.site.privacyConsent = true;
    expect(line()).toBe(
      '- TikTok Pixel: the service’s own account holds the data; it records the pages visitors see, and each form sent, for the site’s TikTok ads; it sets cookies for advertising, and loads only after a visitor agrees to Marketing'
    );
    expect(projectHandover(s, trees(s))).not.toContain('C4A1B2C3D4E5F6G7H8I9');
  });

  it('says the LinkedIn Insight Tag records pages and clicks, sets cookies for advertising and waits for Marketing, without its IDs (#5788)', () => {
    const s = handoverSite();
    s.site.integrations = { linkedinInsight: { partnerId: '1234567', conversionId: '87654321' } };
    const line = () =>
      projectHandover(s, trees(s))
        .split('\n')
        .find((l) => l.startsWith('- LinkedIn Insight Tag:'));
    expect(line()).toBe(
      '- LinkedIn Insight Tag: the service’s own account holds the data; it records the pages visitors see and what they click, and can count each form sent as a conversion, for the site’s LinkedIn ads; it sets cookies for advertising, and loads for every visitor without asking'
    );
    expect(projectHandover(s, trees(s))).not.toMatch(/1234567|87654321/);
    s.site.privacyConsent = true;
    expect(line()).toBe(
      '- LinkedIn Insight Tag: the service’s own account holds the data; it records the pages visitors see and what they click, and can count each form sent as a conversion, for the site’s LinkedIn ads; it sets cookies for advertising, and loads only after a visitor agrees to Marketing'
    );
    expect(projectHandover(s, trees(s))).not.toMatch(/1234567|87654321/);
  });

  it('says the Meta Pixel records pages and forms, sets cookies for advertising and waits for Marketing, without its ID (#5787)', () => {
    const s = handoverSite();
    s.site.integrations = { metaPixel: { pixelId: '1234567890123456' } };
    const line = () =>
      projectHandover(s, trees(s))
        .split('\n')
        .find((l) => l.startsWith('- Meta Pixel:'));
    expect(line()).toBe(
      '- Meta Pixel: the service’s own account holds the data; it records the pages visitors see, and each form sent as a lead, for the site’s Facebook and Instagram ads; it sets cookies for advertising, and loads for every visitor without asking'
    );
    s.site.privacyConsent = true;
    expect(line()).toBe(
      '- Meta Pixel: the service’s own account holds the data; it records the pages visitors see, and each form sent as a lead, for the site’s Facebook and Instagram ads; it sets cookies for advertising, and loads only after a visitor agrees to Marketing'
    );
    expect(projectHandover(s, trees(s))).not.toContain('1234567890123456');
  });

  it('names the purpose each service waits for, and how visitors answer them, only where Marketing is asked about (#5774)', () => {
    const s = handoverSite();
    s.site.privacyConsent = true;
    s.site.integrations = { googleAnalytics: { measurementId: 'G-ABC12345' } };
    const asked = 'Visitors answer Analytics and Marketing separately in the consent banner';
    expect(projectHandover(s, trees(s))).toContain('it sets cookies, and loads only after a visitor agrees\n');
    expect(projectHandover(s, trees(s))).not.toContain(asked);
    s.site.integrations = { ...s.site.integrations, googleAds: { conversionId: 'AW-123456789' } };
    const text = projectHandover(s, trees(s));
    expect(text).toContain('it sets cookies, and loads only after a visitor agrees to Analytics\n');
    expect(text).toContain('it sets cookies for advertising, and loads only after a visitor agrees to Marketing\n');
    expect(text).toContain(asked);
    expect(text).toContain(
      'stops that one alone and clears the cookies of its services that the website’s pages can reach. Cookies a server sets out of their reach, or on a service’s own address, stay.'
    );
    delete s.site.privacyConsent;
    expect(projectHandover(s, trees(s))).not.toContain(asked);
  });

  it('names each newsletter provider a Signup form sends to, by the host of its address and where it is placed (#5775)', () => {
    const postal: PostingNewsletterProvider = {
      id: 'postal',
      label: 'Postal',
      setup: 'Paste your Postal username.',
      links: [],
      hosts: ['*.postal.example'],
      mode: 'native-post',
      settings: [
        {
          prop: 'postalUsername',
          label: 'Username',
          missing: 'Add it.',
          invalid: 'Not one.',
          read: (t) => (/^[a-z]+$/.test(t) ? t : undefined)
        }
      ],
      action: (v) => `https://us1.postal.example/subscribe/${v.postalUsername}?id=LIST-SHOULD-NOT-APPEAR`,
      fields: { email: 'EMAIL' },
      confirmsDelivery: false
    };
    const frame: ProviderFormNewsletterProvider = {
      id: 'frame',
      label: 'Frame',
      setup: 'Paste your Frame form address.',
      links: [],
      hosts: ['embeds.frame.example', 'frame.example'],
      mode: 'provider-form',
      settings: [
        {
          prop: 'frameForm',
          label: 'Form',
          missing: 'Add it.',
          invalid: 'Not one.',
          read: (t) => (/^https:\/\/\S+$/.test(t) ? t : undefined)
        }
      ],
      form: (v) => ({ kind: v.frameForm.includes('embeds.') ? 'embed' : 'hosted', url: v.frameForm }),
      confirmsDelivery: false
    };
    const registry = newsletterRegistry([postal, frame]);
    const s = createStarterState('business', 'Harbour Studio', false);
    const id = installComponent(s, 'block.signup');
    const def = s.components[id];
    const menu = def.properties.provider as EnumProp;
    s.components[id] = {
      ...def,
      source: `${NEWSLETTER_IMPORT}\n${NEWSLETTER_FORM_IMPORT}\n${def.source}`,
      properties: {
        ...def.properties,
        provider: { ...menu, options: [...menu.options, { value: 'postal', label: 'Postal' }, { value: 'frame', label: 'Frame' }] },
        postalUsername: { type: 'string', label: 'Username', default: '' },
        frameForm: { type: 'string', label: 'Form', default: '' }
      }
    };
    const place = (pageId: string, props: Record<string, unknown>) => {
      const node = makeInstance(s.components[id], props);
      s.pages[pageId].nodes[node.id] = node;
      s.pages[pageId].rootIds.push(node.id);
    };
    const [home, about] = s.site.pageOrder;
    place(home, { provider: 'postal', postalUsername: 'harbour' });
    place(about, { provider: 'postal', postalUsername: 'harbour' });
    place(about, { provider: 'frame', frameForm: 'https://embeds.frame.example/f/123' });
    place(home, { provider: 'frame', frameForm: 'https://frame.example/join/harbour' });
    place(home, { provider: 'frame', frameForm: 'https://evil.example/join' });
    const text = projectHandover(s, trees(s), null, null, registry);
    const titled = (pageId: string) => s.pages[pageId].title;
    expect(text).toContain('Where each form sends its inquiries or newsletter sign-ups');
    expect(text).toContain(`- ${titled(home)}, ${titled(about)}: Postal newsletter sign-ups, posted to \`us1.postal.example\``);
    expect(text).toContain(`- ${titled(about)}: Frame newsletter sign-ups, through its own form embedded from \`embeds.frame.example\``);
    expect(text).toContain(`- ${titled(home)}: Frame newsletter sign-ups, on its own sign-up page at \`frame.example\``);
    // One whose settings make no address of the provider's yet.
    expect(text).toContain(`- ${titled(home)}: Frame newsletter sign-ups (not set up yet)`);
    // Only the host: the address names someone's list.
    expect(text).not.toContain('LIST-SHOULD-NOT-APPEAR');
    expect(text).not.toContain('/f/123');
    expect(text).not.toContain('/join/');
    expect(text).not.toContain('harbour?');
    // Each placement is one line of its provider's, and no other service's.
    expect(text.split('\n').filter((line) => /^- .*: /.test(line) && /Postal|Frame/.test(line))).toHaveLength(4);
  });
});
