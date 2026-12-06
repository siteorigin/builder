/**
 * Whether a list of a host's sites, read after a publish found the host no longer has its target (#3073), says the
 * target was deleted, or can't say.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { HostingBinding } from '@shared/hosting';

// The renderer is loaded untyped, as other node tests load it, so its DOM types stay out of this project.
const load = (path: string): Promise<{ goneFromList: (b: HostingBinding, list: unknown) => boolean | null }> =>
  import(/* @vite-ignore */ path);
let goneFromList: (b: HostingBinding, list: unknown) => boolean | null;
beforeAll(async () => {
  ({ goneFromList } = await load('../../src/renderer/src/lib/hosting-run'));
});

const worker: HostingBinding = {
  id: 'hb_0123456789abcdef01234567',
  connectionId: 'hc_0f0123456789abcdef012345',
  provider: 'cloudflare',
  accountId: 'acc-a',
  kind: 'worker',
  siteId: 'studio-api',
  siteName: 'studio-api',
  mode: 'full',
  receipt: null,
  replaces: null
};
const listed = (
  sites: { id: string; accountId: string; kind: 'worker' | 'pages' }[],
  accounts: { id: string; name: string; denied?: ('worker' | 'pages')[] }[] = [{ id: 'acc-a', name: 'Studio' }],
  connectionId = worker.connectionId
) => ({ connectionId, accounts, sites: sites.map((s) => ({ ...s, name: s.id, url: null })) });

describe('goneFromList (#3073)', () => {
  it('says deleted when the account is read with the same connection and no longer has the target', () => {
    expect(goneFromList(worker, listed([{ id: 'studio-site', accountId: 'acc-a', kind: 'pages' }]))).toBe(true);
    // Another Worker in the same account is not it.
    expect(goneFromList(worker, listed([{ id: 'studio-jobs', accountId: 'acc-a', kind: 'worker' }]))).toBe(true);
  });

  it('says still there when the account still has it', () => {
    expect(goneFromList(worker, listed([{ id: 'studio-api', accountId: 'acc-a', kind: 'worker' }]))).toBe(false);
  });

  it('never takes a target of another kind, or in another account, of the same name for it', () => {
    expect(goneFromList(worker, listed([{ id: 'studio-api', accountId: 'acc-a', kind: 'pages' }]))).toBe(true);
    expect(
      goneFromList(
        worker,
        listed(
          [{ id: 'studio-api', accountId: 'acc-b', kind: 'worker' }],
          [
            { id: 'acc-a', name: 'Studio' },
            { id: 'acc-b', name: 'Agency' }
          ]
        )
      )
    ).toBe(true);
  });

  it('can’t say for an account the token no longer reads, a kind it may not read there, or another connection’s list', () => {
    expect(goneFromList(worker, listed([], [{ id: 'acc-b', name: 'Agency' }]))).toBeNull();
    expect(
      goneFromList(
        worker,
        listed([{ id: 'studio-site', accountId: 'acc-a', kind: 'pages' }], [{ id: 'acc-a', name: 'Studio', denied: ['worker'] }])
      )
    ).toBeNull();
    expect(goneFromList(worker, listed([], undefined, 'hc_00000000000000000000beef'))).toBeNull();
  });

  it('can’t say deleted from a list cut short by the host’s pages, but still finds it there', () => {
    expect(goneFromList(worker, { ...listed([{ id: 'studio-site', accountId: 'acc-a', kind: 'pages' }]), partial: true })).toBeNull();
    expect(goneFromList(worker, { ...listed([{ id: 'studio-api', accountId: 'acc-a', kind: 'worker' }]), partial: true })).toBe(false);
  });
});
