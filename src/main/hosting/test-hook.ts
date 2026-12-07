/**
 * Hosting providers a test stands in for, in automated runs only (#2497). The app's adapters call the real providers;
 * an end-to-end test that publishes puts its own adapter in a provider's place from the main process (a test's
 * app.evaluate, through the debugger Playwright starts the app with), and throws this module's HostingError from it
 * for a provider's definite answer. A full site's check at the host (smoke.ts) asks the address the provider gave, which
 * a test's adapter makes up: the test answers those requests itself (#2525). Everything else the app does with a
 * publish (the token kept, the build, its checks, the receipt) is its own.
 *
 * Installed only in automated runs, under HOSTING_TEST_HOOK on globalThis: no IPC channel, preload API, setting or port
 * is added, and a normal launch has nothing to reach. No electron import, so it is tested on its own.
 */
import { isHostingProvider, type DnsManager } from '@shared/hosting';
import { HostingError, type HostingProviderAdapter, type HostingProviders } from './provider';
import type { SmokeOptions } from './smoke';

/** Where the hook is found on the main process's globalThis. */
export const HOSTING_TEST_HOOK = Symbol.for('siteorigin.hostingTestHook');

export interface HostingTestHook {
  /** Stand `adapter` in for `provider` from the next call on; null puts the app's own adapter back. */
  use(provider: string, adapter: Omit<HostingProviderAdapter, 'id'> | null): void;
  /** Answer a full site's check at the host with `fetch` from the next check on; null asks the network again. */
  smokeFetch(fetch: typeof globalThis.fetch | null): void;
  /** Say who runs a domain's DNS from the next lookup on: an automated run never asks DNS itself. */
  dnsManager(managerOf: HostingDnsLookup): void;
  /** What an adapter throws for a provider's definite answer (provider.ts). */
  readonly HostingError: typeof HostingError;
}

type HostingDnsLookup = (names: readonly string[]) => Promise<DnsManager | null>;

const ADAPTER_METHODS = ['verifyToken', 'listSites', 'createSite', 'liveDeployment', 'deployFiles'] as const;

/**
 * Publish the hook for `providers` and `smoke` (the controller's own, changed in place) on `global`: call it only in an
 * automated run.
 */
export function installHostingTestHook(
  global: object,
  providers: HostingProviders,
  smoke: Pick<SmokeOptions, 'fetch'> = {},
  dns: { managerOf?: HostingDnsLookup } = {}
): HostingTestHook {
  const own: HostingProviders = { ...providers };
  const ownFetch = smoke.fetch;
  dns.managerOf = async () => null;
  const hook: HostingTestHook = {
    HostingError,
    dnsManager(managerOf) {
      dns.managerOf = managerOf;
    },
    smokeFetch(fetch) {
      if (fetch !== null && typeof fetch !== 'function') throw new Error('A test answers the check with a function, or null.');
      if (fetch) smoke.fetch = fetch;
      else if (ownFetch) smoke.fetch = ownFetch;
      else delete smoke.fetch;
    },
    use(provider, adapter) {
      if (!isHostingProvider(provider)) throw new Error('That is not a hosting provider.');
      if (adapter === null) {
        if (own[provider]) providers[provider] = own[provider];
        else delete providers[provider];
        return;
      }
      if (!adapter || ADAPTER_METHODS.some((m) => typeof adapter[m] !== 'function'))
        throw new Error(`A test's adapter has each of ${ADAPTER_METHODS.join(', ')}.`);
      // The test's own object, so methods it has on a prototype (a class's) stay its own.
      providers[provider] = Object.assign(adapter, { id: provider }) as HostingProviderAdapter;
    }
  };
  (global as Record<symbol, unknown>)[HOSTING_TEST_HOOK] = hook;
  return hook;
}
