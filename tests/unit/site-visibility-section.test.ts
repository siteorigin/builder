/**
 * Site styles' Site visibility section (#2135, #2616): its closed heading names the state, Who can see the site offers
 * Public, Coming soon and Maintenance with the holding page's text while held, the switch shows the setting of the mode
 * the site is in, and it says plainly that hiding the site from search engines never keeps visitors out.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProjectState, SiteDoc } from '@shared/types';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const PATH = '../../src/renderer/src/panels/SiteVisibility';
const AGENTS_PATH = '../../src/renderer/src/panels/AgentDiscovery';
type Props = { site: SiteDoc; onChange: (patch: Record<string, unknown>, label: string) => unknown };
let siteVisibilityScope: (site: SiteDoc) => string | undefined;
let SiteVisibilityFields: FunctionComponent<Props>;

beforeAll(async () => {
  ({ siteVisibilityScope, SiteVisibilityFields } = (await import(/* @vite-ignore */ PATH)) as { siteVisibilityScope: typeof siteVisibilityScope; SiteVisibilityFields: typeof SiteVisibilityFields });
});

const site = (extra: Partial<SiteDoc>) => ({ language: 'en', pageOrder: [], ...extra }) as unknown as SiteDoc;
const shown = (extra: Partial<SiteDoc>) => renderToStaticMarkup(createElement(SiteVisibilityFields, { site: site(extra), onChange: () => {} }));

describe('Site visibility', () => {
  it('names the state in its closed heading only while the site is held or hidden', () => {
    expect(siteVisibilityScope(site({}))).toBeUndefined();
    expect(siteVisibilityScope(site({ noindex: true }))).toBe('Hidden from search engines');
    expect(siteVisibilityScope(site({ visibility: 'coming-soon' }))).toBe('Coming soon');
    expect(siteVisibilityScope(site({ visibility: 'maintenance', noindex: true }))).toBe('Maintenance');
  });

  it('offers who can see the site, with the holding page’s title and message only while it is held', () => {
    const radios = (html: string) => [...html.matchAll(/<button[^>]*role="radio"[^>]*aria-checked="(true|false)"[^>]*>.*?data-label="([^"]+)"/g)].map((m) => [m[2], m[1]]);
    const open = shown({});
    expect(open).toContain('Who can see the site');
    expect(open).toContain('id="site-visibility-mode"');
    expect(radios(open)).toEqual([['Public', 'true'], ['Coming soon', 'false'], ['Maintenance', 'false'], ['Password protected', 'false']]);
    expect(open).toContain('Once published, visitors see the whole website.');
    expect(open).not.toContain('data-testid="site-holding-page"');
    const held = shown({ visibility: 'maintenance', holdingPage: { title: 'Back on Monday' } });
    expect(radios(held)).toEqual([['Public', 'false'], ['Coming soon', 'false'], ['Maintenance', 'true'], ['Password protected', 'false']]);
    expect(held).toContain('data-testid="site-holding-page"');
    expect(held).toMatch(/id="site-holding-title"[^>]*value="Back on Monday"|value="Back on Monday"[^>]*id="site-holding-title"/);
    // The message left to the default shows it as its placeholder.
    expect(held).toContain('placeholder="The site is down for maintenance. Please check back shortly."');
    expect(held).toContain('one holding page at every address while the site is being worked on');
  });

  it('says in Maintenance whether search engines are told the site is coming back where it is delivered (#2617)', () => {
    const note = (html: string) => html.match(/data-testid="site-maintenance-signal"[^>]*>([^<]*)</)?.[1];
    // A static site can never send it.
    expect(note(shown({ visibility: 'maintenance' }))).toContain('search engines get no “come back later” signal: a static site can’t answer HTTP 503');
    // A full site sends it as a Node.js server or on Cloudflare Workers, and not on Vercel or Netlify.
    const full = note(shown({ visibility: 'maintenance', deployTarget: 'node' }))!;
    expect(full).toContain('Exported as a Node.js server or published to Cloudflare Workers, every address answers HTTP 503 with Retry-After, which asks search engines to come back later');
    expect(full).toContain('Published to Vercel or Netlify, visitors see the holding page, but search engines get no “come back later” signal.');
    // Coming soon and Public say nothing of it.
    expect(note(shown({ visibility: 'coming-soon' }))).toBeUndefined();
    expect(note(shown({ visibility: 'coming-soon', deployTarget: 'node' }))).toBeUndefined();
    expect(note(shown({ deployTarget: 'node' }))).toBeUndefined();
  });

  it('shows the holding modes’ own Hide from search engines while held, on unless turned off', () => {
    const control = (html: string) => html.match(/<[^>]*id="site-noindex"[^>]*>/)![0];
    expect(control(shown({ visibility: 'coming-soon' }))).toContain('aria-checked="true"');
    expect(control(shown({ visibility: 'coming-soon', holdingPage: { noindex: false } }))).toContain('aria-checked="false"');
    // Public's own setting is what shows once the site is Public again.
    expect(control(shown({ holdingPage: { noindex: false } }))).toContain('aria-checked="false"');
    expect(control(shown({ noindex: true, holdingPage: { noindex: false } }))).toContain('aria-checked="true"');
    expect(shown({ visibility: 'coming-soon' })).toContain('Search engines are asked not to list the holding page.');
  });

  it('while Password protected, takes the password, says where it is checked, and keeps the lock page’s text (#2618)', () => {
    expect(siteVisibilityScope(site({ visibility: 'password' }))).toBe('Password protected');
    const html = shown({ visibility: 'password' });
    expect(html).toContain('Once published, visitors see a lock page at every address until they enter the password, then the whole website.');
    expect(html).toContain('Lock page');
    expect(html).toContain('data-testid="site-password"');
    expect(html).toMatch(/<input[^>]*type="password"[^>]*autoComplete="new-password"|<input[^>]*autocomplete="new-password"[^>]*type="password"|type="password"/);
    expect(html).toContain('No password is set yet: the site can’t be exported until one is.');
    expect(html).toContain('placeholder="This site is private"');
    // A static site written for Cloudflare (the default) is told Pages checks the password, and what that costs (#2619).
    const note = (h: string) => h.match(/data-testid="site-password-note"[^>]*>([^<]*)</)?.[1];
    expect(note(html)).toContain('Published to Cloudflare Pages, or exported and uploaded there, the website asks for the password before it sends any page or file');
    expect(note(html)).toContain('Cloudflare’s free 100,000 requests a day, shared with the account’s other Workers');
    // One written for another host is told it can't check a password, in the words #2362 gives it.
    expect(note(shown({ visibility: 'password', redirectHost: 'netlify' }))).toContain('A static website is plain files, so it can’t check a password on the host chosen under Redirects.');
    const set = shown({ visibility: 'password', deployTarget: 'node', password: { iterations: 100000, salt: 'AAAAAAAAAAAAAAAAAAAAAA', hash: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } });
    expect(set).toContain('A password is set. Enter a new one to change it.');
    expect(set).not.toContain('AAAAAAAAAAAAAAAAAAAAAA');
    expect(set).toContain('asks for the password before it sends any page, file or API endpoint');
    // Hidden from search engines by default, with the setting the holding modes share.
    const control = (h: string) => h.match(/<[^>]*id="site-noindex"[^>]*>/)![0];
    expect(control(html)).toContain('aria-checked="true"');
    expect(control(shown({ visibility: 'password', holdingPage: { noindex: false } }))).toContain('aria-checked="false"');
    expect(html).toContain('Search engines are asked not to list any page of the site. On by default while it is password protected.');
  });

  it('shows the site’s setting in its switch', () => {
    const control = (html: string) => html.match(/<[^>]*id="site-noindex"[^>]*>/)![0];
    expect(control(shown({}))).toContain('aria-checked="false"');
    expect(control(shown({ noindex: true }))).toContain('aria-checked="true"');
  });

  it('says that it asks search engines and never keeps visitors out', () => {
    const html = shown({});
    expect(html).toContain('Hide from search engines');
    expect(html).toContain('Anyone with its address can still open it.');
    expect(html).toContain('limit who can reach it at your host or on your network');
    expect(html).toContain('a Node.js server needs that header set at the server or proxy');
    // Said the same while the site is hidden.
    expect(shown({ noindex: true })).toContain('Anyone with its address can still open it.');
  });

  it('keeps the AI agents’ index summary editable while the site is hidden, without a file to preview', async () => {
    const { AgentDiscoveryFields } = (await import(/* @vite-ignore */ AGENTS_PATH)) as { AgentDiscoveryFields: FunctionComponent<{ state: ProjectState; onChange: () => unknown }> };
    const { createStarterState } = await import('@catalogue/starters');
    const state = createStarterState('blank', 'Hidden studio', false);
    const html = (noindex: boolean) => renderToStaticMarkup(createElement(AgentDiscoveryFields, { state: { ...state, site: { ...state.site, llmsTxt: true, ...(noindex ? { noindex: true } : {}) } }, onChange: () => {} }));
    expect(html(false)).toContain('Index summary');
    expect(html(false)).toContain('The file as written');
    expect(html(true)).toContain('Index summary');
    expect(html(true)).not.toContain('The file as written');
    expect(html(true)).toContain('data-testid="agents-site-hidden"');
  });

  it('shows a static website written for another host the host’s steps for Vercel and Netlify, with no password or lock page (#2620)', () => {
    const note = (html: string) => html.match(/data-testid="site-password-note"[^>]*>([^<]*)</)?.[1];
    for (const redirectHost of ['vercel', 'netlify', 'apache'] as const) {
      const html = shown({ visibility: 'password', redirectHost });
      expect(note(html)).toBe('A static website is plain files, so it can’t check a password on the host chosen under Redirects. Turn on password protection at your host, publish to Cloudflare Pages from SiteOrigin Builder (or choose it under Redirects to export for it), or build the site as a Node.js server.');
      expect(html).toContain('data-testid="password-host-vercel"');
      expect(html).toContain('data-testid="password-host-netlify"');
      expect(html).toContain('Standard Protection leaves the production address open');
      expect(html).toContain('Vercel’s guide');
      expect(html).toContain('Netlify’s guide');
      expect(html).not.toContain('type="password"');
      expect(html).not.toContain('id="site-holding-title"');
      expect(html).not.toContain('lock page at every address');
    }
    // A Node.js server keeps its password, with the steps for publishing it to Vercel or Netlify.
    const full = shown({ visibility: 'password', redirectHost: 'netlify', deployTarget: 'node' });
    expect(full).toContain('type="password"');
    expect(full).toContain('data-testid="password-host-vercel"');
    expect(full).toContain('data-testid="password-host-netlify"');
    expect(note(full)).toContain('only the host’s own protection can check one');
  });
});
