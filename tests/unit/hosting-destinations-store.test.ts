/**
 * Named destinations (#4559) are kept in `.siteorigin/deploy.json` beside Production's targets: read and written on
 * their own, kept as they are when Production's target changes, and never read as sound when the list is damaged.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HostingBinding } from '@shared/hosting';
import type { HostingDestination } from '@shared/hosting-destinations';
import {
  DEPLOY_STATE_FILE,
  destinationsOk,
  readDeployBindings,
  readDeployDestinations,
  writeDeployBinding,
  writeDeployBindings,
  writeDeployDestinations
} from '../../src/main/hosting/binding';

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-destinations-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const pages: HostingBinding = {
  id: 'hb_0123456789abcdef01234567',
  connectionId: 'hc_0123456789abcdef01234567',
  provider: 'cloudflare',
  accountId: 'acc1',
  kind: 'pages',
  siteId: 'my-site',
  siteName: 'my-site',
  mode: 'static',
  receipt: null,
  replaces: null
};

const staging: HostingDestination = {
  id: 'hd_aaaaaaaaaaaaaaaaaaaaaaaa',
  name: 'Staging',
  mode: 'static',
  target: {
    via: 'alias',
    bindingId: pages.id,
    alias: 'staging',
    connectionId: pages.connectionId,
    provider: 'cloudflare',
    accountId: 'acc1',
    kind: 'pages',
    siteId: 'my-site',
    siteName: 'my-site'
  },
  receipt: null
};
const review: HostingDestination = {
  id: 'hd_bbbbbbbbbbbbbbbbbbbbbbbb',
  name: 'Client Review',
  mode: 'static',
  target: {
    via: 'site',
    replaces: null,
    connectionId: pages.connectionId,
    provider: 'cloudflare',
    accountId: 'acc1',
    kind: 'pages',
    siteId: 'review',
    siteName: 'review',
    accountName: 'Client Co'
  },
  receipt: {
    url: 'https://review.pages.dev/',
    deployId: 'dpl_1',
    digest: 'a'.repeat(64),
    revision: 3,
    publishedAt: '2026-12-01T10:00:00.000Z'
  }
};

describe('a project’s named destinations', () => {
  it('are written beside Production’s target and read back as written', async () => {
    const dir = temp();
    const owner = { projectId: 'prj_books', dir };
    expect(await readDeployDestinations(dir, owner)).toEqual([]);
    await writeDeployBinding(dir, owner, pages);
    await writeDeployDestinations(dir, owner, [staging, review]);
    expect(await readDeployDestinations(dir, owner)).toEqual([staging, review]);
    expect(await readDeployBindings(dir, owner)).toEqual({ static: pages, full: null });
    // Only the fields a destination has are written.
    await writeDeployDestinations(dir, owner, [{ ...staging, token: 'secret' } as HostingDestination]);
    expect(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).not.toContain('secret');
  });

  it('are kept as they are when Production’s target is chosen again or let go', async () => {
    const dir = temp();
    const owner = { projectId: 'prj_books', dir };
    await writeDeployBinding(dir, owner, pages);
    await writeDeployDestinations(dir, owner, [staging, review]);
    await writeDeployBinding(dir, owner, { ...pages, id: 'hb_ffffffffffffffffffffffff', siteId: 'other', siteName: 'other' });
    expect(await readDeployDestinations(dir, owner)).toEqual([staging, review]);
    await writeDeployBindings(dir, owner, { static: null, full: null });
    // The file stays, for the destinations, with no target of Production's.
    expect(await readDeployDestinations(dir, owner)).toEqual([staging, review]);
    expect(await readDeployBindings(dir, owner)).toEqual({ static: null, full: null });
  });

  it('are another project’s when the file names another owner: none read, and none kept', async () => {
    const dir = temp();
    await writeDeployBinding(dir, { projectId: 'prj_books', dir }, pages);
    await writeDeployDestinations(dir, { projectId: 'prj_books', dir }, [staging]);
    expect(await readDeployDestinations(dir, { projectId: 'prj_other', dir })).toEqual([]);
    // The same project ID in another folder (a copy) is another owner too, and keeps none of them as it writes its own.
    const copy = { projectId: 'prj_books', dir: join(dir, 'copy') };
    expect(await readDeployDestinations(dir, copy)).toEqual([]);
    await writeDeployBinding(dir, copy, pages);
    expect(await readDeployDestinations(dir, copy)).toEqual([]);
    expect(JSON.parse(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).destinations).toBeUndefined();
  });

  it('read as damaged, never as none, when the list isn’t one the app writes, and kept as they were by a change to Production', async () => {
    const dir = temp();
    const owner = { projectId: 'prj_books', dir };
    await writeDeployBinding(dir, owner, pages);
    const file = join(dir, DEPLOY_STATE_FILE);
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...raw, destinations: [{ id: 'nope' }] }));
    await expect(readDeployDestinations(dir, owner)).rejects.toThrow();
    await writeDeployBinding(dir, owner, { ...pages, receipt: null, replaces: 'dpl_x' });
    expect(JSON.parse(readFileSync(file, 'utf8')).destinations).toEqual([{ id: 'nope' }]);
  });

  it('are at most ten, with names and IDs each used once', () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ ...staging, id: `hd_${String(i).padStart(24, '0')}`, name: `Stage ${i}` }));
    expect(destinationsOk(many.slice(0, 10))).toBe(true);
    expect(destinationsOk(many)).toBe(false);
    expect(destinationsOk([staging, { ...review, name: 'staging' }])).toBe(false);
    expect(destinationsOk([staging, { ...review, id: staging.id }])).toBe(false);
    expect(destinationsOk([{ ...staging, name: 'Production' }])).toBe(false);
    // One field at a time, in an otherwise sound destination.
    const receipt = review.receipt!;
    expect(destinationsOk([review])).toBe(true);
    expect(destinationsOk([{ ...review, receipt: { ...receipt, digest: 'abc' } }])).toBe(false);
    expect(destinationsOk([{ ...review, receipt: { ...receipt, url: 'http://review.pages.dev/' } }])).toBe(false);
    expect(destinationsOk([{ ...review, receipt: { ...receipt, revision: -1 } }])).toBe(false);
    expect(destinationsOk([{ ...review, receipt: { ...receipt, publishedAt: 'yesterday' } }])).toBe(false);
    expect(destinationsOk([{ ...staging, mode: 'full' }])).toBe(false);
    expect(destinationsOk([{ ...staging, target: { ...staging.target, alias: 'Not An Alias' } } as HostingDestination])).toBe(false);
  });
});
