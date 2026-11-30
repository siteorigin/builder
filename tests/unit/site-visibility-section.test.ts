/**
 * Site styles' Site visibility section (#2135): its closed heading names the state, the switch shows the site's own
 * setting, and it says plainly that hiding the site from search engines never keeps visitors out.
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
  it('names the state in its closed heading only while the site is hidden', () => {
    expect(siteVisibilityScope(site({}))).toBeUndefined();
    expect(siteVisibilityScope(site({ noindex: true }))).toBe('Hidden from search engines');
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
});
