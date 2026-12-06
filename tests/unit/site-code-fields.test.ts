/**
 * Site settings' Integrations and Custom code sections (#1485): what their closed headings say, and what each shows
 * with and without Developer mode, before and after an integration is added.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SiteDoc } from '@shared/types';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const PATH = '../../src/renderer/src/panels/SiteCode';
type Fields = FunctionComponent<{ site: SiteDoc; developer?: boolean; onChange: () => unknown }>;
let integrationsScope: (site: SiteDoc) => string | undefined;
let siteCodeScope: (site: SiteDoc) => string | undefined;
let SiteCodeFields: Fields;
let IntegrationFields: Fields;
let verificationScope: (site: SiteDoc) => string | undefined;
let VerificationFields: Fields;

beforeAll(async () => {
  ({ integrationsScope, siteCodeScope, SiteCodeFields, IntegrationFields, verificationScope, VerificationFields } = (await import(
    /* @vite-ignore */ PATH
  )) as {
    integrationsScope: typeof integrationsScope;
    siteCodeScope: typeof siteCodeScope;
    SiteCodeFields: Fields;
    IntegrationFields: Fields;
    verificationScope: typeof verificationScope;
    VerificationFields: Fields;
  });
});

const GOOGLE = 'gH3kQ9rT2vXw7yZ1aB4cD5eF6gH7iJ8kL9mN0pQ1rS2';
const BING = '0123456789ABCDEF0123456789ABCDEF';
const site = (extra: Partial<SiteDoc>) => ({ name: 'Riverside', language: 'en', pageOrder: [], ...extra }) as unknown as SiteDoc;
const render = (C: Fields, props: { site: SiteDoc; developer?: boolean }) =>
  renderToStaticMarkup(createElement(C, { ...props, onChange: () => undefined }));

describe('closed headings', () => {
  it('say which code the site has, and which integrations are added, or how many past two', () => {
    expect(siteCodeScope(site({}))).toBeUndefined();
    expect(siteCodeScope(site({ headCode: '  ' }))).toBeUndefined();
    expect(siteCodeScope(site({ headCode: '<meta name="a" content="b">' }))).toBe('Head code');
    expect(siteCodeScope(site({ globalCss: 'a { color: red }' }))).toBe('CSS');
    expect(siteCodeScope(site({ headCode: '<meta name="a" content="b">', globalCss: 'a { color: red }' }))).toBe('Head code and CSS');
    expect(integrationsScope(site({}))).toBeUndefined();
    expect(integrationsScope(site({ integrations: { fathom: { siteId: 'ABCDEFGH' } } }))).toBe('Fathom Analytics');
    expect(integrationsScope(site({ integrations: { fathom: { siteId: 'ABCDEFGH' }, plausible: { site: 'riverside.example' } } }))).toBe(
      'Fathom Analytics and Plausible Analytics'
    );
  });

  it('name the search engines the site has a verification code for', () => {
    expect(verificationScope(site({}))).toBeUndefined();
    expect(verificationScope(site({ verification: { bing: BING } }))).toBe('Bing');
    expect(verificationScope(site({ verification: { google: GOOGLE } }))).toBe('Google');
    expect(verificationScope(site({ verification: { google: GOOGLE, bing: BING } }))).toBe('Google and Bing');
  });
});

describe('Custom code', () => {
  it('asks for Developer mode before any code can be added', () => {
    const html = render(SiteCodeFields, { site: site({}), developer: false });
    expect(html).toMatch(
      /Turn on Developer mode to add head code or CSS of your own\. <button type="button" class="link-btn">Open App settings<\/button>/
    );
    expect(html).not.toContain('<textarea');
  });

  it('shows the code a site has to read without Developer mode, and to edit with it', () => {
    const coded = site({ headCode: '<meta name="a" content="b">', globalCss: 'a { color: red }' });
    const locked = render(SiteCodeFields, { site: coded, developer: false });
    expect(locked).toMatch(/Turn on Developer mode to edit this code\. <button type="button" class="link-btn">Open App settings<\/button>/);
    expect(locked.match(/<textarea[^>]*readOnly=""/gi)).toHaveLength(2);
    const open = render(SiteCodeFields, { site: coded, developer: true });
    expect(open).not.toMatch(/readonly/i);
    expect(open.match(/<textarea[^>]*spellCheck="false"/gi)).toHaveLength(2);
    expect(open).toContain('&lt;meta name=&quot;a&quot; content=&quot;b&quot;&gt;');
  });

  it('points out saved code a hand edit left unusable, as what the website is built without', () => {
    const html = render(SiteCodeFields, { site: site({ headCode: '<div>', globalCss: 42 as unknown as string }), developer: true });
    // Where the problem is comes first, as a jump to that line and column.
    expect(html).toContain('<button type="button" class="code-jump">Line 1, column 1</button>: &lt;div&gt; cannot go in the head.');
    expect(html).toContain('What is saved here is not text.');
    expect(html.match(/The website is built without it until it is corrected\./g)).toHaveLength(2);
  });
});

describe('Integrations', () => {
  it('offers to add Fathom Analytics, and once added shows its site ID and a way to remove it', () => {
    const before = render(IntegrationFields, { site: site({}) });
    expect(before).toContain('Fathom Analytics');
    expect(before).toMatch(/>Add<span class="sr-only"> Fathom Analytics<\/span>/);
    expect(before).not.toContain('Site ID');
    const after = render(IntegrationFields, { site: site({ integrations: { fathom: { siteId: 'ABCDEFGH' } } }) });
    expect(after).toMatch(/>Remove<span class="sr-only"> Fathom Analytics<\/span>/);
    expect(after).toContain('value="ABCDEFGH"');
    expect(after).toContain('Set up. Its code is on every page of the published website, never in the editor’s preview.');
  });
});

describe('Search engine verification', () => {
  it('offers a field for each search engine, editable without Developer mode, showing the code a site has', () => {
    const before = render(VerificationFields, { site: site({}) });
    expect(before).toContain('Google Search Console');
    expect(before).toContain('Bing Webmaster Tools');
    // An empty field reads as empty: no tag-shaped placeholder that could pass for a saved code.
    expect(before).not.toContain('placeholder=');
    expect(before).not.toMatch(/readonly/i);
    expect(before).not.toContain('Developer mode');
    const after = render(VerificationFields, { site: site({ verification: { google: GOOGLE } }) });
    expect(after).toContain(`value="${GOOGLE}"`);
  });

  it('points out a code a hand edit left unusable, as what the website is built without', () => {
    const html = render(VerificationFields, { site: site({ verification: { bing: 'not a code!' } }) });
    expect(html).toContain('A Bing Webmaster Tools verification code is letters and digits');
    expect(html).toContain('The website is built without it until it is corrected.');
    // Something other than a code, or nothing, saved by hand is pointed out too.
    for (const bad of [12345, null]) {
      const shown = render(VerificationFields, { site: site({ verification: { bing: bad } as never }) });
      expect(shown, JSON.stringify(bad)).toContain(
        'What is saved here is not a code. <span class="field-saved">The website is built without it until it is corrected.'
      );
    }
    expect(render(VerificationFields, { site: site({ verification: { bing: BING } }) })).not.toContain('field-saved');
  });
});
