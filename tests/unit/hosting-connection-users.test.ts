/**
 * Which projects publish with a host connection (#3080): what Disconnect names before it forgets one. A project's
 * targets are read as the project reads them, so a copy in another folder, or a file chosen for another project, never
 * counts, and a file that can't be read says no rather than stopping the question.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HostingBinding } from '@shared/hosting';
import { DEPLOY_STATE_FILE, publishesWith, writeDeployBinding } from '../../src/main/hosting/binding';

const A = 'hc_0a0123456789abcdef012345';
const B = 'hc_0b0123456789abcdef012345';
const pages: HostingBinding = {
  id: 'hb_0123456789abcdef01234567',
  connectionId: A,
  provider: 'cloudflare',
  accountId: 'acc-b',
  accountName: 'Agency',
  kind: 'pages',
  siteId: 'studio-site',
  siteName: 'studio-site',
  mode: 'static',
  receipt: null,
  replaces: null
};
const worker: HostingBinding = {
  ...pages,
  id: 'hb_fedcba9876543210fedcba98',
  connectionId: B,
  kind: 'worker',
  siteId: 'studio-api',
  siteName: 'studio-api',
  mode: 'full'
};

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-users-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('the projects that publish with a connection (#3080)', () => {
  it('finds a project by either way of publishing’s target, at that host only', async () => {
    const dir = temp();
    await writeDeployBinding(dir, { projectId: 'prj_books', dir }, pages);
    await writeDeployBinding(dir, { projectId: 'prj_books', dir }, worker);
    expect(await publishesWith(dir, 'cloudflare', A, 'prj_books')).toBe(true);
    expect(await publishesWith(dir, 'cloudflare', B, 'prj_books')).toBe(true);
    // The same connection ID at another host is another connection.
    expect(await publishesWith(dir, 'netlify', A, 'prj_books')).toBe(false);
    expect(await publishesWith(dir, 'cloudflare', 'hc_00000000000000000000dead', 'prj_books')).toBe(false);
    // Without the project's ID (a recent project listed before it was kept), the folder alone says whose it is.
    expect(await publishesWith(dir, 'cloudflare', A)).toBe(true);
  });

  it('never counts a copy in another folder, a file chosen for another project, or none at all', async () => {
    const dir = temp();
    await writeDeployBinding(dir, { projectId: 'prj_books', dir }, pages);
    expect(await publishesWith(dir, 'cloudflare', A, 'prj_other')).toBe(false);
    const copy = temp();
    mkdirSync(join(copy, '.siteorigin'), { recursive: true });
    writeFileSync(join(copy, DEPLOY_STATE_FILE), JSON.stringify({ owner: { projectId: 'prj_books', dir }, bindings: { static: pages } }));
    expect(await publishesWith(copy, 'cloudflare', A, 'prj_books')).toBe(false);
    expect(await publishesWith(temp(), 'cloudflare', A)).toBe(false);
  });

  it('says no for a file it can’t read, and still finds the other way’s sound target', async () => {
    const broken = temp();
    mkdirSync(join(broken, '.siteorigin'), { recursive: true });
    writeFileSync(join(broken, DEPLOY_STATE_FILE), '{ not json');
    await expect(publishesWith(broken, 'cloudflare', A)).resolves.toBe(false);
    const half = temp();
    mkdirSync(join(half, '.siteorigin'), { recursive: true });
    writeFileSync(
      join(half, DEPLOY_STATE_FILE),
      JSON.stringify({ owner: { projectId: 'prj_books', dir: half }, bindings: { static: { ...pages, siteId: 7 }, full: worker } })
    );
    expect(await publishesWith(half, 'cloudflare', A)).toBe(false);
    expect(await publishesWith(half, 'cloudflare', B)).toBe(true);
  });
});
