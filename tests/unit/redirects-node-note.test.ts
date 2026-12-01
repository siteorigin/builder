/** The Redirects panel of a Node.js server site says its server answers old addresses with HTTP 301 (#2162), never 200. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import type { ProjectState } from '@shared/types';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const PANEL_PATH = '../../src/renderer/src/panels/RedirectsManager';
let RedirectsFields: (props: { state: ProjectState; problems: []; revision?: number; boundHost?: 'netlify' | 'vercel' | 'cloudflare' | null }) => ReturnType<typeof createElement>;
beforeAll(async () => {
  ({ RedirectsFields } = (await import(/* @vite-ignore */ PANEL_PATH)) as { RedirectsFields: typeof RedirectsFields });
});

describe('Redirects note for a Node.js server', () => {
  it('names the permanent redirect the server sends', () => {
    const state = createStarterState('business', 'Kloof Studio', false);
    const node = { ...state, site: { ...state.site, deployTarget: 'node' as const } };
    const out = renderToStaticMarkup(createElement(RedirectsFields, { state: node, problems: [] }));
    expect(out).toContain('answers each old address with a permanent redirect (HTTP 301)');
    expect(out).not.toContain('temporary');
    expect(out).not.toContain('HTTP 200');
  });
});

describe('Published on, for a project that publishes to a host (#2642)', () => {
  it('says the bound host’s own rules are written for a publish there, and the setting decides for exports', () => {
    const state = createStarterState('business', 'Kloof Studio', false);
    const bound = renderToStaticMarkup(createElement(RedirectsFields, { state, problems: [], boundHost: 'netlify' }));
    expect(bound).toContain('Publishing to Netlify from SiteOrigin Builder writes Netlify’s own rules, whatever this says. This setting decides for Export files and Git publishing.');
    // The note describes the setting's control.
    const select = /<select[^>]*id="site-redirect-host"[^>]*>/.exec(bound)![0];
    const described = /aria-describedby="([^"]+)"/.exec(select)![1].split(' ');
    const noteId = described.find((id) => bound.includes(`id="${id}"`) && new RegExp(`id="${id}"[^>]*>Publishing to Netlify`).test(bound));
    expect(noteId).toBeTruthy();
    const unbound = renderToStaticMarkup(createElement(RedirectsFields, { state, problems: [], boundHost: null }));
    expect(unbound).not.toContain('Publishing to');
  });
});
