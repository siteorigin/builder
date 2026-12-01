/**
 * The hosting providers' API tokens and a project's deployment target (#2492): tokens in the user's own 0600 file,
 * one per provider, read, replaced and forgotten without losing another's, and listed for the leak checks; the
 * target in `.siteorigin/deploy.json`, holding no token, and read as none in a copy of the folder made elsewhere.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createHostingCredentialStore, HOSTING_CREDENTIALS_FILE } from '../../src/main/hosting/credentials';
import { DEPLOY_STATE_FILE, readDeployBinding, readDeployBindings, writeDeployBinding, writeDeployBindings } from '../../src/main/hosting/binding';
import { isPrivateFileName } from '../../src/main/project/private-files';
import { snapshotPlace } from '../../src/main/project/snapshot-inventory';
import type { HostingBinding } from '@shared/hosting';

const VERCEL = 'vcl_4f9a2c7e1b3d5f6a8c0e2b4d';
const NETLIFY = 'nfp_8B2d6F0h4J8l2N6p0R4t8V2x6Z0';

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-hosting-${name}-`)));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('the hosting credential store', () => {
  it('keeps one token per provider in a 0600 file, read, replaced and forgotten without touching another', async () => {
    const file = join(temp('userdata'), HOSTING_CREDENTIALS_FILE);
    const store = createHostingCredentialStore(() => file);
    expect(await store.connected()).toEqual([]);
    expect(await store.get('vercel')).toBeNull();
    // Two at once: neither is lost.
    await Promise.all([store.set('vercel', `  ${VERCEL}\n`), store.set('netlify', NETLIFY)]);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect((await store.connected()).sort()).toEqual(['netlify', 'vercel']);
    expect(await store.get('vercel')).toBe(VERCEL);
    // Another store on the same file reads what was kept.
    const again = createHostingCredentialStore(() => file);
    expect(await again.get('netlify')).toBe(NETLIFY);
    expect((await again.values()).sort()).toEqual([NETLIFY, VERCEL].sort());
    await again.set('vercel', `${VERCEL}-renewed`);
    expect(await store.get('vercel')).toBe(`${VERCEL}-renewed`);
    await store.forget('vercel');
    expect(await store.get('vercel')).toBeNull();
    expect(await store.values()).toEqual([NETLIFY]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ netlify: { token: NETLIFY } });
  });

  it('refuses what is no token, or no provider, leaving the saved token as it was', async () => {
    const file = join(temp('userdata'), HOSTING_CREDENTIALS_FILE);
    const store = createHostingCredentialStore(() => file);
    await store.set('cloudflare', VERCEL);
    for (const bad of ['short', 'has a space in it 1234567', `${VERCEL}\nsecond-line`, 'x'.repeat(5000), 42 as unknown as string]) await expect(store.set('cloudflare', bad)).rejects.toThrow(/not an API token/);
    await expect(store.set('heroku' as never, VERCEL)).rejects.toThrow(/not a hosting provider/);
    expect(await store.get('cloudflare')).toBe(VERCEL);
  });

  it('stops at a damaged file instead of writing over every token', async () => {
    const file = join(temp('userdata'), HOSTING_CREDENTIALS_FILE);
    writeFileSync(file, JSON.stringify({ vercel: { token: VERCEL }, heroku: { token: NETLIFY } }));
    const store = createHostingCredentialStore(() => file);
    await expect(store.values()).rejects.toThrow(/damaged/);
    await expect(store.set('netlify', NETLIFY)).rejects.toThrow(/damaged/);
    expect(JSON.parse(readFileSync(file, 'utf8')).heroku).toEqual({ token: NETLIFY });
  });

  it('is private wherever a copy of the file lands in a project, and never part of a snapshot', () => {
    for (const name of [HOSTING_CREDENTIALS_FILE, 'hosting-credentials.json~', '.hosting-credentials.json.swp', 'hosting-credentials (1).json', 'Copy of hosting-credentials.json', 'Hosting-Credentials.JSON', 'hosting-credentials (Someone’s conflicted copy 2026-11-27).json']) {
      expect(isPrivateFileName(name), name).toBe(true);
      expect(snapshotPlace(`static/${name}`), name).toMatchObject({ kind: 'excluded', reason: 'private' });
    }
    expect(isPrivateFileName('hosting-credentials-guide.json')).toBe(false);
  });
});

describe('the project’s deployment target', () => {
  const binding: HostingBinding = { id: 'hb_0123456789abcdef01234567', provider: 'netlify', accountId: 'team_bookshop', kind: 'site', siteId: 'site-42', siteName: 'bookshop', mode: 'static', receipt: null, replaces: null };
  const receiptOf = (over: Record<string, unknown> = {}) => ({ url: 'https://bookshop.example/', revision: 1, publishedAt: '2026-11-30T10:00:00.000Z', deployId: 'd', kind: 'site', mode: 'static', forms: {}, ...over });

  it('is kept in .siteorigin/deploy.json with its owner, and read back without it', async () => {
    const dir = temp('project');
    const owner = { projectId: 'prj_books', dir };
    expect(await readDeployBinding(dir, owner, 'static')).toBeNull();
    expect(await readDeployBindings(dir, owner)).toEqual({ static: null, full: null });
    const receipt = { url: 'https://bookshop.netlify.app/', revision: 12, publishedAt: '2026-11-30T10:00:00.000Z', deployId: 'dpl_9', kind: 'site' as const, mode: 'static' as const, forms: { '00000000000000ff': '0123456789abcdef' } };
    await writeDeployBinding(dir, owner, { ...binding, receipt });
    expect(await readDeployBinding(dir, owner, 'static')).toEqual({ ...binding, receipt });
    expect(await readDeployBinding(dir, owner, 'full')).toBeNull();
    expect(JSON.parse(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8'))).toEqual({ owner, bindings: { static: { ...binding, receipt } } });
    // Only the fields a binding has are written.
    await writeDeployBinding(dir, owner, { ...binding, token: VERCEL } as HostingBinding);
    expect(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).not.toContain(VERCEL);
    await writeDeployBinding(dir, owner, null);
    expect(await readDeployBinding(dir, owner, 'static')).toBeNull();
  });

  it('keeps a Cloudflare Worker for a full site and a Pages project for a static one at once, each changed alone (#2530)', async () => {
    const dir = temp('project');
    const owner = { projectId: 'prj_books', dir };
    const worker: HostingBinding = { ...binding, id: 'hb_aaaaaaaaaaaaaaaaaaaaaaaa', provider: 'cloudflare', kind: 'worker', mode: 'full', receipt: receiptOf({ kind: 'worker', mode: 'full' }) as HostingBinding['receipt'] };
    await writeDeployBinding(dir, owner, worker);
    expect(await readDeployBinding(dir, owner, 'full')).toEqual(worker);
    const pages: HostingBinding = { ...binding, provider: 'cloudflare', kind: 'pages', mode: 'static' };
    await writeDeployBinding(dir, owner, pages);
    // Choosing the static site's Pages project keeps the full site's Worker, and its receipt.
    expect(await readDeployBindings(dir, owner)).toEqual({ static: pages, full: worker });
    const other: HostingBinding = { ...worker, id: 'hb_bbbbbbbbbbbbbbbbbbbbbbbb', siteId: 'shop-api', siteName: 'shop-api', receipt: null };
    await writeDeployBinding(dir, owner, other);
    expect(await readDeployBindings(dir, owner)).toEqual({ static: pages, full: other });
    // A target never shares its ID with the other way's: refused, and both kept as they were.
    await expect(writeDeployBinding(dir, owner, { ...pages, id: other.id })).rejects.toThrow(/not a deployment target/);
    expect(await readDeployBindings(dir, owner)).toEqual({ static: pages, full: other });
    // A file that is not one the app writes is replaced by the target chosen.
    writeFileSync(join(dir, DEPLOY_STATE_FILE), '{ not json');
    await writeDeployBinding(dir, owner, pages);
    expect(await readDeployBindings(dir, owner)).toEqual({ static: pages, full: null });
    await writeDeployBindings(dir, owner, { static: null, full: null });
    expect(existsSync(join(dir, DEPLOY_STATE_FILE))).toBe(false);
    // With the deployment the author agreed to replace as they chose it (#2656), the other way's kept as it was.
    const replacing: HostingBinding = { ...pages, replaces: 'dpl_theirs' };
    await writeDeployBinding(dir, owner, replacing);
    expect(await readDeployBindings(dir, owner)).toEqual({ static: replacing, full: null });
  });

  it('reads as none for another project or folder: a copy made outside the app never publishes over the original', async () => {
    const dir = temp('project');
    await writeDeployBinding(dir, { projectId: 'prj_books', dir }, binding);
    expect(await readDeployBindings(dir, { projectId: 'prj_books', dir: join(dir, 'elsewhere') })).toEqual({ static: null, full: null });
    expect(await readDeployBinding(dir, { projectId: 'prj_other', dir }, 'static')).toBeNull();
    // Choosing one there starts afresh: nothing of the original's other target is kept for the copy.
    const copy = { projectId: 'prj_books', dir: join(dir, 'elsewhere') };
    await writeDeployBinding(dir, copy, { ...binding, id: 'hb_cccccccccccccccccccccccc', provider: 'cloudflare', kind: 'worker', mode: 'full' });
    expect(await readDeployBindings(dir, copy)).toMatchObject({ static: null, full: { kind: 'worker' } });
  });

  it('refuses a target or receipt the app would not write, and a file that is not one', async () => {
    const dir = temp('project');
    const owner = { projectId: 'prj_books', dir };
    for (const bad of [
      { ...binding, id: 'rb_0123456789abcdef01234567' },
      { ...binding, provider: 'heroku' },
      { ...binding, siteName: 'two\nlines' },
      { ...binding, replaces: '' },
      { ...binding, replaces: 7 },
      { ...binding, receipt: receiptOf({ url: 'http://bookshop.example/' }) },
      { ...binding, receipt: receiptOf({ url: 'https://user:pass@bookshop.example/' }) },
      { ...binding, receipt: receiptOf({ revision: -1 }) },
      // A kind or way of publishing that is none, or that the provider's targets cannot take (#2522).
      { ...binding, kind: 'bucket' },
      { ...binding, mode: 'server' },
      { ...binding, kind: 'worker' },
      { ...binding, kind: 'worker', mode: 'full' },
      { ...binding, provider: 'cloudflare', kind: 'pages', mode: 'full' },
      { ...binding, provider: 'cloudflare', kind: 'worker', mode: 'static' },
      // A receipt of a publish to another kind of target, or the other way, is none of this target's.
      { ...binding, receipt: receiptOf({ mode: 'full' }) },
      { ...binding, receipt: receiptOf({ kind: 'pages' }) },
      { ...binding, receipt: receiptOf({ kind: undefined }) },
      // Its forms' fingerprints, as the app writes them (#2657), or none at all.
      { ...binding, receipt: receiptOf({ forms: undefined }) },
      { ...binding, receipt: receiptOf({ forms: { '00000000000000ff': 'nope' } }) }
    ])
      await expect(writeDeployBinding(dir, owner, bad as HostingBinding)).rejects.toThrow(/not a deployment target/);
    mkdirSync(join(dir, '.siteorigin'), { recursive: true });
    writeFileSync(join(dir, DEPLOY_STATE_FILE), JSON.stringify({ owner, bindings: { static: { ...binding, extra: { provider: 'x' }, siteId: '' } } }));
    await expect(readDeployBinding(dir, owner, 'static')).rejects.toThrow(/could not be read/);
    // Edited by hand to another kind or way, or a receipt of the other way: refused as read, not only as written.
    for (const bad of [{ ...binding, kind: 'worker', mode: 'full' }, { ...binding, mode: undefined }, { ...binding, provider: 'cloudflare', kind: 'pages', mode: 'full' }, { ...binding, receipt: receiptOf({ mode: 'full' }) }, { ...binding, receipt: receiptOf({ forms: { '00000000000000ff': 'nope' } }) }]) {
      writeFileSync(join(dir, DEPLOY_STATE_FILE), JSON.stringify({ owner, bindings: { static: bad } }));
      await expect(readDeployBinding(dir, owner, 'static'), JSON.stringify(bad)).rejects.toThrow(/could not be read/);
    }
    // A target kept under the other way's name, two sharing an ID, a way that is none, or the old one-target file.
    const full = { ...binding, id: 'hb_dddddddddddddddddddddddd', provider: 'cloudflare', kind: 'worker', mode: 'full' };
    for (const bad of [{ owner, bindings: { full: binding } }, { owner, bindings: { static: binding, full: { ...full, id: binding.id } } }, { owner, bindings: { server: full } }, { owner, bindings: [binding] }, { ...binding, owner }]) {
      writeFileSync(join(dir, DEPLOY_STATE_FILE), JSON.stringify(bad));
      await expect(readDeployBindings(dir, owner), JSON.stringify(bad)).rejects.toThrow(/could not be read/);
    }
  });

  it('reads a damaged target as damaged without losing the other way’s, which a new choice keeps', async () => {
    const dir = temp('project');
    const owner = { projectId: 'prj_books', dir };
    const pages: HostingBinding = { ...binding, provider: 'cloudflare', kind: 'pages', mode: 'static', receipt: receiptOf({ kind: 'pages' }) as HostingBinding['receipt'] };
    const worker = { ...binding, id: 'hb_abababababababababababab', provider: 'cloudflare', kind: 'worker', mode: 'full', receipt: receiptOf({ kind: 'worker', mode: 'full', url: 'http://not-https.example/' }) };
    mkdirSync(join(dir, '.siteorigin'), { recursive: true });
    writeFileSync(join(dir, DEPLOY_STATE_FILE), JSON.stringify({ owner, bindings: { static: pages, full: worker } }));
    expect(await readDeployBinding(dir, owner, 'static')).toEqual(pages);
    await expect(readDeployBinding(dir, owner, 'full')).rejects.toThrow(/could not be read/);
    await expect(readDeployBindings(dir, owner)).rejects.toThrow(/could not be read/);
    // A Worker chosen again replaces the damaged one, and the Pages project and its receipt stay.
    const fresh: HostingBinding = { ...binding, id: 'hb_cdcdcdcdcdcdcdcdcdcdcdcd', provider: 'cloudflare', kind: 'worker', mode: 'full' };
    await writeDeployBinding(dir, owner, fresh);
    expect(await readDeployBindings(dir, owner)).toEqual({ static: pages, full: fresh });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('stops at a file it cannot read, never replacing the other way’s target', async () => {
    const dir = temp('project');
    const owner = { projectId: 'prj_books', dir };
    const worker: HostingBinding = { ...binding, id: 'hb_ffffffffffffffffffffffff', provider: 'cloudflare', kind: 'worker', mode: 'full' };
    await writeDeployBinding(dir, owner, worker);
    const file = join(dir, DEPLOY_STATE_FILE);
    const before = readFileSync(file, 'utf8');
    chmodSync(file, 0o000);
    try {
      await expect(readDeployBindings(dir, owner)).rejects.not.toThrow(/could not be read/);
      // Choosing the static site's target stops too, rather than start from nothing and lose the Worker.
      await expect(writeDeployBinding(dir, owner, binding)).rejects.toThrow();
    } finally {
      chmodSync(file, 0o600);
    }
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('is never read or written through a link out of the project', async () => {
    const dir = temp('project');
    const outside = temp('outside');
    symlinkSync(outside, join(dir, '.siteorigin'));
    await expect(writeDeployBinding(dir, { projectId: 'prj_books', dir }, binding)).rejects.toThrow(/outside the project/);
    await expect(readDeployBinding(dir, { projectId: 'prj_books', dir }, 'static')).rejects.toThrow(/outside the project/);
  });
});
