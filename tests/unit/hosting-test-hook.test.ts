/**
 * The hook an automated run gives a test to stand its own adapter in for a hosting provider (#2497): only what it is
 * asked to replace changes, and the app's own adapter comes back when the test is done with it.
 */
import { describe, expect, it, vi } from 'vitest';
import type { DnsManager } from '@shared/hosting';
import { HOSTING_TEST_HOOK, installHostingTestHook } from '../../src/main/hosting/test-hook';
import { HostingError, type HostingProviderAdapter, type HostingProviders } from '../../src/main/hosting/provider';

const adapter = (id: HostingProviderAdapter['id']): HostingProviderAdapter => ({
  id,
  capabilities: { targets: { site: { modes: ['static'], env: false, domains: false } } },
  verifyToken: async () => ({ accounts: [] }),
  listSites: async () => ({ accounts: [], sites: [] }),
  createSite: async () => ({ id: 's', name: 's', accountId: 'a', kind: 'site', url: null }),
  liveDeployment: async () => null,
  deployFiles: async () => ({ deployId: 'd', url: 'https://s.example' })
});

describe('the hosting test hook', () => {
  it('is published on the global it is installed on, and nowhere until then', () => {
    const global = {};
    expect((global as Record<symbol, unknown>)[HOSTING_TEST_HOOK]).toBeUndefined();
    const hook = installHostingTestHook(global, {});
    expect((global as Record<symbol, unknown>)[HOSTING_TEST_HOOK]).toBe(hook);
    expect(hook.HostingError).toBe(HostingError);
  });

  it('keeps an automated run from asking DNS who runs a domain’s, until a test says', async () => {
    const real = vi.fn(async (_names: readonly string[]): Promise<DnsManager | null> => null);
    const dns = { managerOf: real as (names: readonly string[]) => Promise<DnsManager | null> };
    const hook = installHostingTestHook({}, {}, {}, dns);
    expect(await dns.managerOf(['example.com'])).toBeNull();
    expect(real).not.toHaveBeenCalled();
    const fake: DnsManager = { zone: 'example.com', companies: [], nameservers: ['clusterdns.example'] };
    const said = vi.fn(async () => fake);
    hook.dnsManager(said);
    expect(await dns.managerOf(['www.example.com'])).toBe(fake);
    expect(said).toHaveBeenCalledWith(['www.example.com']);
  });

  it('replaces only the provider asked for, in the providers the controller reads, and puts its own back', async () => {
    const own = { vercel: adapter('vercel'), netlify: adapter('netlify'), cloudflare: adapter('cloudflare') };
    const providers: HostingProviders = { ...own };
    const hook = installHostingTestHook({}, providers);
    // Installing it changes nothing on its own.
    expect(providers).toEqual(own);
    const { id: _, ...fake } = adapter('netlify');
    fake.deployFiles = async () => ({ deployId: 'fake', url: 'https://fake.example' });
    hook.use('netlify', fake);
    expect(providers.netlify).not.toBe(own.netlify);
    expect(providers.netlify!.id).toBe('netlify');
    expect(
      await providers.netlify!.deployFiles('t', { accountId: 'a', siteId: 's', files: [], signal: new AbortController().signal })
    ).toEqual({ deployId: 'fake', url: 'https://fake.example' });
    expect(providers.vercel).toBe(own.vercel);
    expect(providers.cloudflare).toBe(own.cloudflare);
    hook.use('netlify', null);
    expect(providers.netlify).toBe(own.netlify);
  });

  it('takes away a provider the app had no adapter for once the test is done with it', () => {
    const providers: HostingProviders = {};
    const hook = installHostingTestHook({}, providers);
    const { id: _, ...fake } = adapter('vercel');
    hook.use('vercel', fake);
    expect(providers.vercel?.id).toBe('vercel');
    hook.use('vercel', null);
    expect('vercel' in providers).toBe(false);
  });

  it('keeps a class adapter whole, its methods on the prototype', async () => {
    class Fake {
      capabilities = { targets: { site: { modes: ['static' as const], env: false, domains: false } } };
      async verifyToken() {
        return { accounts: [{ id: 'a', name: 'A' }] };
      }
      async listSites() {
        return { accounts: [], sites: [] };
      }
      async createSite() {
        return { id: 's', name: 's', accountId: 'a', kind: 'site' as const, url: null };
      }
      async liveDeployment() {
        return null;
      }
      async deployFiles() {
        return { deployId: 'd', url: 'https://s.example' };
      }
    }
    const providers: HostingProviders = { vercel: adapter('vercel') };
    installHostingTestHook({}, providers).use('vercel', new Fake());
    expect(providers.vercel!.id).toBe('vercel');
    expect(await providers.vercel!.verifyToken('t')).toEqual({ accounts: [{ id: 'a', name: 'A' }] });
  });

  it('refuses what is no provider, or no adapter', () => {
    const hook = installHostingTestHook({}, {});
    const { id: _, ...fake } = adapter('vercel');
    expect(() => hook.use('github', fake)).toThrow('not a hosting provider');
    expect(() => hook.use('vercel', { ...fake, deployFiles: undefined } as never)).toThrow('deployFiles');
  });

  it('answers a full site’s check at the host with the test’s own fetch, and asks the network again once done (#2525)', async () => {
    const smoke: { fetch?: typeof fetch } = {};
    const hook = installHostingTestHook({}, {}, smoke);
    // Installing it changes nothing on its own.
    expect(smoke).toEqual({});
    const answer: typeof fetch = async () => new Response('ok');
    hook.smokeFetch(answer);
    expect(smoke.fetch).toBe(answer);
    hook.smokeFetch(null);
    expect(Object.hasOwn(smoke, 'fetch')).toBe(false);
    // One the controller had of its own comes back.
    const own: typeof fetch = async () => new Response('own');
    const kept = { fetch: own };
    const again = installHostingTestHook({}, {}, kept);
    again.smokeFetch(answer);
    again.smokeFetch(null);
    expect(kept.fetch).toBe(own);
    expect(() => again.smokeFetch('nope' as never)).toThrow('a function, or null');
  });
});
