/** What a first-time publisher is told a host does with their website (#5745): from the way it publishes and its forms. */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { CLOUD_HOSTING_PROVIDERS, HOSTING_PROVIDERS, type HostingProviderId } from '@shared/hosting';
import type { DeployTarget, ProjectState } from '@shared/types';
import { withBuiltin } from './helpers/builtin-form';
import { hostBoundForms, hostFitLines, recommendedHost } from '../../src/renderer/src/lib/host-choice';

const BUILTIN = { provider: 'builtin' };
const NETLIFY = { provider: 'netlify', formName: 'enquiries' };

function site(deployTarget: DeployTarget, ...forms: Array<Record<string, unknown>>): ProjectState {
  const s = createStarterState('blank', 'Test Studio', false);
  s.site.deployTarget = deployTarget;
  const page = Object.values(s.pages)[0];
  for (const props of forms) {
    const id = installComponent(s, 'contact.form');
    s.components[id] = { ...withBuiltin(s.components[id]), id };
    const node = makeInstance(s.components[id], props);
    page.nodes[node.id] = node;
    page.rootIds.push(node.id);
  }
  return s;
}
const fit = (s: ProjectState, p: HostingProviderId) => hostFitLines(p, s.site, hostBoundForms(s)).join(' ');
const recommended = (s: ProjectState) => HOSTING_PROVIDERS.filter((p) => recommendedHost(p, s.site, hostBoundForms(s)));

describe('what a host does with the website', () => {
  it('says any host serves a static site, with nothing of forms that send anywhere', () => {
    const s = site('static', { provider: 'endpoint', endpoint: 'https://forms.example.com/f/abc' });
    expect(fit(s, 'cloudflare')).toBe('Your website is a static site, which Cloudflare serves as it is.');
    expect(fit(s, 'web-server')).toBe('Your website is a static site, so any web host can serve it.');
    expect(recommended(s)).toEqual(['cloudflare']);
  });

  it('runs a static site’s built-in forms on Cloudflare Pages alone', () => {
    const s = site('static', BUILTIN);
    expect(fit(s, 'cloudflare')).toContain('Cloudflare Pages also runs its built-in forms');
    for (const p of ['netlify', 'vercel', 'web-server'] as const) expect(fit(s, p)).toContain('Its built-in forms won’t work on');
    expect(recommended(s)).toEqual(['cloudflare']);
  });

  it('tells a Worker, functions and a Node.js app apart for a site with a server, which runs its built-in forms anywhere', () => {
    const s = site('node', BUILTIN);
    expect(fit(s, 'cloudflare')).toContain('which Cloudflare runs as a Worker.');
    expect(fit(s, 'vercel')).toContain('which Vercel runs as functions.');
    expect(fit(s, 'web-server')).toContain('your web host has to run Node.js apps');
    for (const p of HOSTING_PROVIDERS) expect(fit(s, p)).toContain('That server also runs its built-in forms.');
    expect(recommended(s)).toEqual([]);
  });

  it.each(['static', 'node'] as const)('keeps Netlify Forms to Netlify on a %s site, and recommends no other host', (target) => {
    const s = site(target, NETLIFY);
    expect(fit(s, 'netlify')).toContain('Netlify is the host that takes messages from its Netlify Forms.');
    for (const p of ['cloudflare', 'vercel', 'web-server'] as const) expect(fit(s, p)).toContain('they only receive messages on Netlify.');
    expect(recommended(s)).toEqual([]);
  });

  it('says both of a static site that uses both, which no host takes as it is', () => {
    const s = site('static', BUILTIN, NETLIFY);
    for (const p of CLOUD_HOSTING_PROVIDERS) expect(fit(s, p)).toContain('won’t work on');
  });

  it('never offers the author’s web host to a Password protected site, which is not published there', () => {
    for (const target of ['static', 'node'] as const) {
      const s = site(target);
      s.site.visibility = 'password';
      expect(fit(s, 'web-server')).toContain('can’t check its password on your web host');
      expect(fit(s, 'web-server')).not.toContain('any web host');
      expect(fit(s, 'cloudflare')).not.toContain('password');
    }
    // Cloudflare can check the password, but takes no Netlify Forms: both are said.
    const forms = site('static', NETLIFY);
    forms.site.visibility = 'password';
    expect(fit(forms, 'web-server')).toContain('Its Netlify Forms only receive messages on Netlify.');
  });

  it('says nothing of forms a holding page stands in for', () => {
    const held = site('static', BUILTIN);
    held.site.visibility = 'coming-soon';
    expect(hostBoundForms(held)).toEqual([]);
  });
});
