/**
 * What a first-time publisher is told while choosing a host (#5745): what the host shown does with this website, from
 * the way it publishes (shared/deploy-target.ts) and where its forms' services work (pipeline/website-forms.ts), so
 * the choice never promises what the publish couldn't keep. What a host costs is its plan's line (components/HostPlan.tsx).
 */
import { publishedState } from '@engine/published-state';
import { sendsNowhereOn, serviceOf, websiteForms, type WebsiteForm } from '@pipeline/website-forms';
import { runsOnNode } from '@shared/deploy-target';
import { sendsToBuiltIn } from '@shared/form-contract';
import { HOSTING_PROVIDER_LABELS, RECOMMENDED_STATIC_HOST, type HostingProviderId } from '@shared/hosting';
import { holdingMode, passwordProtected } from '@shared/site-visibility';
import type { ProjectState } from '@shared/types';

/** The forms the website publishes whose service works only on some hosts: none while a holding page stands in for it. */
export function hostBoundForms(state: ProjectState): WebsiteForm[] {
  if (holdingMode(state.site)) return [];
  return websiteForms(publishedState(state)).filter(
    (f) => serviceOf(f) === 'netlify' || (serviceOf(f) === 'builtin' && sendsToBuiltIn(f.def))
  );
}

/** Whether `provider` is the one recommended for this website: never for a site with a server, or where a form of it sends nowhere. */
export const recommendedHost = (provider: HostingProviderId, site: ProjectState['site'], forms: readonly WebsiteForm[]): boolean =>
  provider === RECOMMENDED_STATIC_HOST && !runsOnNode(site) && !forms.some((f) => sendsNowhereOn(f, provider, site));

/** How the website runs at `provider`, then what that means for its forms, as sentences. */
export function hostFitLines(provider: HostingProviderId, site: ProjectState['site'], forms: readonly WebsiteForm[]): string[] {
  const server = runsOnNode(site);
  const own = provider === 'web-server';
  const host = own ? 'your web host' : HOSTING_PROVIDER_LABELS[provider];
  // Nothing is published there while it is Password protected (passwordPublishStop), whatever else fits.
  if (own && passwordProtected(site))
    return [
      'Your website is Password protected, and SiteOrigin Studio can’t check its password on your web host. Cloudflare can check it.',
      ...(forms.some((f) => serviceOf(f) === 'netlify') ? ['Its Netlify Forms only receive messages on Netlify.'] : [])
    ];
  const lines = [
    !server
      ? own
        ? 'Your website is a static site, so any web host can serve it.'
        : `Your website is a static site, which ${host} serves as it is.`
      : own
        ? 'Your website needs a server, so your web host has to run Node.js apps, such as with cPanel’s Setup Node.js App.'
        : provider === 'cloudflare'
          ? 'Your website needs a server, which Cloudflare runs as a Worker.'
          : `Your website needs a server, which ${host} runs as functions.`
  ];
  const builtin = forms.find((f) => serviceOf(f) === 'builtin');
  if (builtin)
    lines.push(
      sendsNowhereOn(builtin, provider, site)
        ? `Its built-in forms won’t work on ${host} as a static site. Cloudflare can run them.`
        : server
          ? 'That server also runs its built-in forms.'
          : 'Cloudflare Pages also runs its built-in forms, and messages count towards the free plan’s daily allowance for server requests.'
    );
  const netlify = forms.find((f) => serviceOf(f) === 'netlify');
  if (netlify)
    lines.push(
      sendsNowhereOn(netlify, provider, site)
        ? `Its Netlify Forms won’t work on ${host}: they only receive messages on Netlify.`
        : 'Netlify is the host that takes messages from its Netlify Forms.'
    );
  return lines;
}
