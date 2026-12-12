/** What a host's free plan is said to allow (#2663), for the way the site publishes. */
import { describe, expect, it } from 'vitest';
import {
  HOSTING_FREE_PLANS,
  HOSTING_PROVIDERS,
  HOSTING_SUMMARIES,
  hostingPlanLine,
  hostingReadyLine,
  hostingSummary
} from '@shared/hosting';

describe('a host’s free plan', () => {
  it('promises Cloudflare’s unlimited visitors to a static site only', () => {
    expect(hostingPlanLine('cloudflare', 'static')).toContain('unlimited visitors');
    expect(hostingSummary('cloudflare', 'static')).toContain('unlimited visitors');
    // A site with a server runs a Worker, whose free plan has a daily allowance of requests.
    for (const said of [hostingPlanLine('cloudflare', 'full'), hostingSummary('cloudflare', 'full')]) {
      expect(said).not.toContain('unlimited');
      expect(said).toContain('The free plan includes a daily allowance for server requests.');
    }
  });

  it('says the same of every other host whichever way the site publishes', () => {
    for (const provider of HOSTING_PROVIDERS) {
      if (provider === 'cloudflare') continue;
      expect(hostingSummary(provider, 'full')).toBe(HOSTING_SUMMARIES[provider]);
      expect(hostingSummary(provider, 'static')).toBe(HOSTING_SUMMARIES[provider]);
      if (provider === 'web-server') continue;
      expect(hostingPlanLine(provider, 'full')).toBe(HOSTING_FREE_PLANS[provider].line);
      expect(hostingPlanLine(provider, 'static')).toBe(HOSTING_FREE_PLANS[provider].line);
    }
  });

  it('tells an account connected earlier, at the moment of publishing, that Netlify’s allowance running out pauses every site', () => {
    // Its connect step said so, but an account already connected never saw it: the ready card says it in full.
    for (const mode of ['static', 'full'] as const) {
      expect(hostingReadyLine('netlify', mode)).toContain('each publish uses part of your monthly allowance');
      expect(hostingReadyLine('netlify', mode)).toContain('pauses every site on the account');
      // The picker keeps its few words.
      expect(hostingSummary('netlify', mode)).toBe('Free plan with a monthly allowance.');
    }
    // A host with nothing more to say at that moment keeps its few words there too.
    expect(hostingReadyLine('cloudflare', 'full')).toBe(hostingSummary('cloudflare', 'full'));
    expect(hostingReadyLine('vercel', 'static')).toBe(HOSTING_SUMMARIES.vercel);
  });
});
