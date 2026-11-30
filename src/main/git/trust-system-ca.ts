import tls from 'node:tls';

/**
 * HTTPS remotes trust the operating system's certificate authorities (remote.ts), for an intranet or homelab host
 * whose root the computer already trusts. Node only does so when asked, and Electron's utility processes may drop the
 * `--use-system-ca` flag, so the worker adds the system roots to the default store itself. Returns whether it did.
 */
export function trustSystemCAs(api: Pick<typeof tls, 'getCACertificates' | 'setDefaultCACertificates'> = tls): boolean {
  try {
    const system = api.getCACertificates('system');
    if (!system.length) return false;
    api.setDefaultCACertificates([...new Set([...api.getCACertificates('default'), ...system])]);
    return true;
  } catch {
    return false;
  }
}
