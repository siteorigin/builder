/** The Redirects panel of a Node.js server site says its server answers old addresses with HTTP 301 (#2162), never 200. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import type { ProjectState } from '@shared/types';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const PANEL_PATH = '../../src/renderer/src/panels/RedirectsManager';
let RedirectsFields: (props: { state: ProjectState; problems: []; revision?: number }) => ReturnType<typeof createElement>;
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

describe('Redirects with no host to choose (#3101)', () => {
  it('has no Published on setting: every host’s rules are written', () => {
    const state = createStarterState('business', 'Kloof Studio', false);
    const out = renderToStaticMarkup(createElement(RedirectsFields, { state, problems: [] }));
    expect(out).not.toContain('id="site-redirect-host"');
    expect(out).not.toContain('Published on');
  });
});
