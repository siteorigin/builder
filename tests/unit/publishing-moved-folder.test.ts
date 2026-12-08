/**
 * A project folder moved, renamed or copied outside the app (#2654): its deployment target and its Git repository's
 * credential were kept for the folder they were chosen in, so the project opened in its new folder has neither until
 * its author confirms them. The former targets are offered (as a copy when the old folder is still there), nothing is
 * rebound without a yes, a moved project keeps its targets as they were, and a copy gets targets of its own, leaving
 * the original publishing where it did.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FAKE_HOST_TOKEN, fakeHost } from './fixtures/fake-hosting';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: () => undefined }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { DEPLOY_STATE_FILE, writeDeployBinding } = await import('../../src/main/hosting/binding');
const { REMOTE_STATE_FILE } = await import('../../src/main/remote/binding');
const { createRemoteCredentialStore, REMOTE_CREDENTIALS_FILE } = await import('../../src/main/remote/credentials');
type RemotePushTransport = import('../../src/main/remote/transport').RemotePushTransport;

const URL = 'https://git.example/site.git';
const USER = 'publisher';
const TOKEN = 'tok_5c7e1a9f3b2d4e6081a7c9e2';

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-moved-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A transport that only answers checks, recording the credential each was signed in with. */
function checker() {
  const signedIn: Array<{ username: string; token: string } | null> = [];
  const transport: RemotePushTransport = {
    push: async () => Promise.reject(new Error('not asked')),
    tip: async () => null,
    head: async () => Promise.reject(new Error('not asked')),
    pull: async () => Promise.reject(new Error('not asked')),
    adopt: async () => Promise.reject(new Error('not asked')),
    compare: async (_root, request) => {
      signedIn.push(await request.credentials(request.endpoint));
      return { relation: 'absent', tip: null, local: null };
    }
  };
  return { transport, signedIn };
}

async function open(dir: string) {
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'lifecycle').startRuntime = async () => undefined;
  const host = fakeHost();
  c.hostingProviders = { netlify: host.adapter };
  const check = checker();
  c.remoteTransport = check.transport;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return { c, signedIn: check.signedIn, opening: c.snapshot()!.workspaceKey as string };
}

async function close(c: InstanceType<typeof Controller>) {
  controllers.splice(controllers.indexOf(c), 1);
  await c.close();
}

/** A project in `parent/name`, publishing to a Netlify site and to a Git repository, then closed. */
async function published(parent = temp('parent'), name = 'bookshop') {
  const dir = join(parent, name);
  mkdirSync(dir);
  await (await ProjectSession.create(dir, createStarterState('business', 'Bookshop', false))).close();
  const { c } = await open(dir);
  expect(await c.hostingConnect('netlify', FAKE_HOST_TOKEN)).toMatchObject({ ok: true });
  const made = await c.hostingCreateSite('netlify', 'team_books', 'bookshop');
  if (!made.ok) throw new Error(made.message);
  const set = await c.hostingSetBinding({
    provider: 'netlify',
    accountId: 'team_books',
    kind: 'site',
    siteId: made.site.id,
    siteName: made.site.name,
    mode: 'static'
  });
  if (!set.ok || !set.binding) throw new Error('not bound');
  const remote = await c.bindRemote({ url: URL, username: USER, token: TOKEN });
  if (!remote.ok || !remote.state) throw new Error('not connected');
  const projectId = c.snapshot()!.state.manifest.projectId;
  await close(c);
  // Published there once: what the host said of it is kept with the target.
  const host = {
    ...set.binding,
    receipt: {
      url: 'https://bookshop.netlify.app/',
      revision: 3,
      publishedAt: '2026-11-30T10:00:00.000Z',
      deployId: 'dpl_3',
      digest: 'a'.repeat(64),
      kind: 'site' as const,
      mode: 'static' as const,
      forms: {}
    }
  };
  await writeDeployBinding(dir, { projectId, dir }, host);
  // And the repository's branch holds a publication of it.
  const remoteFile = join(dir, REMOTE_STATE_FILE);
  writeFileSync(
    remoteFile,
    JSON.stringify({
      ...JSON.parse(readFileSync(remoteFile, 'utf8')),
      acknowledged: { commit: 'a'.repeat(40), at: '2026-11-30T10:00:00.000Z' }
    })
  );
  return { dir, parent, projectId, host, git: remote.state.binding };
}

const credentials = () =>
  JSON.parse(readFileSync(join(env.userData, REMOTE_CREDENTIALS_FILE), 'utf8')) as Record<string, { dir: string; token: string }>;

describe('a project folder that moved (#2654)', () => {
  it('keeps only the target its author was shown when both ways of publishing had one (#2530)', async () => {
    const p = await published();
    // A full site's target too, at the same site, chosen in the old folder.
    const full = { ...p.host, id: 'hb_0f0f0f0f0f0f0f0f0f0f0f0f', mode: 'full' as const, receipt: null };
    await writeDeployBinding(p.dir, { projectId: p.projectId, dir: p.dir }, full);
    const moved = join(temp('elsewhere'), 'bookshop');
    renameSync(p.dir, moved);
    const { c, opening } = await open(moved);
    // The website is a static one: the static site's target is the one named.
    expect(await c.publishingFormer()).toMatchObject({ ok: true, former: { copy: false, host: { bindingId: p.host.id } } });
    expect(await c.publishingAdopt({ opening, copy: false, host: p.host.id, git: p.git.id })).toEqual({ ok: true, host: true, git: true });
    expect(await c.hostingBinding('static')).toEqual({ ok: true, binding: p.host });
    // The full site's, never shown, is chosen again here rather than kept unseen.
    expect(await c.hostingBinding('full')).toEqual({ ok: true, binding: null });
  });

  it.each([
    ['moved to another folder', (_p: { parent: string }) => join(temp('elsewhere'), 'bookshop')],
    ['renamed in the same folder', (p: { parent: string }) => join(p.parent, 'bookshop-renamed')]
  ])('offers the former targets when %s, and keeps publishing there once confirmed', async (_, to) => {
    const p = await published();
    const moved = to(p);
    renameSync(p.dir, moved);
    const { c, signedIn, opening } = await open(moved);
    // Neither target is used before the author says so.
    expect(await c.hostingBinding()).toEqual({ ok: true, binding: null });
    expect(await c.gitRemoteCheck(p.git.id)).toMatchObject({ ok: false, code: 'auth-rejected' });
    expect(signedIn).toEqual([]);
    // The repository it was connected to from the old folder is not connected here, so another can be chosen.
    expect(await c.gitRemoteStatus()).toEqual({ ok: true, remote: null });
    expect(await c.publishingFormer()).toEqual({
      ok: true,
      former: {
        copy: false,
        host: { bindingId: p.host.id, provider: 'netlify', siteName: 'bookshop' },
        git: { bindingId: p.git.id, url: URL, branch: p.git.branch }
      }
    });

    const remoteBefore = JSON.parse(readFileSync(join(moved, REMOTE_STATE_FILE), 'utf8'));
    expect(await c.publishingAdopt({ opening, copy: false, host: p.host.id, git: p.git.id })).toEqual({ ok: true, host: true, git: true });
    // The same targets, kept for this folder: the site's binding and what is known of it are as they were.
    expect(await c.hostingBinding()).toEqual({ ok: true, binding: p.host });
    const remote = await c.gitRemoteStatus();
    if (!remote.ok || !remote.remote) throw new Error('not connected');
    expect(remote.remote).toMatchObject({ url: URL, branch: p.git.branch });
    expect(await c.gitRemoteCheck(remote.remote.bindingId)).toMatchObject({ ok: true, relation: 'absent' });
    expect(signedIn).toEqual([{ username: USER, token: TOKEN }]);
    // The repository under a binding of its own for this folder, with what is known of it kept.
    const remoteAfter = JSON.parse(readFileSync(join(moved, REMOTE_STATE_FILE), 'utf8'));
    expect(remoteBefore.acknowledged).toMatchObject({ commit: 'a'.repeat(40) });
    expect({ ...remoteAfter, binding: { ...remoteAfter.binding, id: p.git.id } }).toEqual(remoteBefore);
    expect(credentials()[remote.remote.bindingId].dir).toBe(moved);
    // The old folder's credential stays: one that only looked moved (a volume offline) still publishes once back.
    expect(credentials()[p.git.id].dir).toBe(p.dir);
    // Nothing is left to offer.
    expect(await c.publishingFormer()).toEqual({ ok: true, former: null });
  });

  it('offers a copy as a copy, and gives it targets of its own, leaving the original publishing where it did', async () => {
    const p = await published();
    const copy = join(temp('copies'), 'bookshop copy');
    cpSync(p.dir, copy, { recursive: true });
    const { c, signedIn, opening } = await open(copy);
    expect(await c.publishingFormer()).toMatchObject({
      ok: true,
      former: { copy: true, host: { bindingId: p.host.id }, git: { bindingId: p.git.id } }
    });
    // Confirmed as a move, which it is not: nothing changes.
    expect(await c.publishingAdopt({ opening, copy: false, host: p.host.id, git: p.git.id })).toMatchObject({
      ok: false,
      code: 'not-bound'
    });
    expect(await c.hostingBinding()).toEqual({ ok: true, binding: null });

    expect(await c.publishingAdopt({ opening, copy: true, host: p.host.id, git: p.git.id })).toEqual({ ok: true, host: true, git: true });
    const bound = await c.hostingBinding();
    if (!bound.ok || !bound.binding) throw new Error('not bound');
    // The same site, under a binding of its own, with nothing known of it yet.
    expect(bound.binding).toMatchObject({ provider: 'netlify', siteId: p.host.siteId, receipt: null });
    expect(bound.binding.id).not.toBe(p.host.id);
    const remote = await c.gitRemoteStatus();
    if (!remote.ok || !remote.remote) throw new Error('not connected');
    expect(remote.remote).toMatchObject({ url: URL, branch: p.git.branch, acknowledged: null });
    expect(remote.remote.bindingId).not.toBe(p.git.id);
    expect(await c.gitRemoteCheck(remote.remote.bindingId)).toMatchObject({ ok: true });
    expect(signedIn).toEqual([{ username: USER, token: TOKEN }]);
    // Disconnecting the copy leaves the original's credential.
    expect(await c.gitRemoteDisconnect()).toMatchObject({ ok: true });
    await close(c);

    const original = await open(p.dir);
    expect(await original.c.publishingFormer()).toEqual({ ok: true, former: null });
    expect(await original.c.hostingBinding()).toEqual({ ok: true, binding: p.host });
    expect(await original.c.gitRemoteCheck(p.git.id)).toMatchObject({ ok: true });
    expect(original.signedIn).toEqual([{ username: USER, token: TOKEN }]);
  });

  it('rebinds nothing when the author declines, and offers the targets again next time', async () => {
    const p = await published();
    const moved = join(temp('elsewhere'), 'bookshop');
    renameSync(p.dir, moved);
    const deploy = readFileSync(join(moved, DEPLOY_STATE_FILE), 'utf8');
    const remote = readFileSync(join(moved, REMOTE_STATE_FILE), 'utf8');
    const saved = readFileSync(join(env.userData, REMOTE_CREDENTIALS_FILE), 'utf8');
    const first = await open(moved);
    expect(await first.c.publishingFormer()).toMatchObject({ ok: true, former: { copy: false } });
    // Declined: the editor asks nothing more.
    await close(first.c);
    expect(readFileSync(join(moved, DEPLOY_STATE_FILE), 'utf8')).toBe(deploy);
    expect(readFileSync(join(moved, REMOTE_STATE_FILE), 'utf8')).toBe(remote);
    expect(readFileSync(join(env.userData, REMOTE_CREDENTIALS_FILE), 'utf8')).toBe(saved);
    const again = await open(moved);
    expect(await again.c.hostingBinding()).toEqual({ ok: true, binding: null });
    expect(await again.c.publishingFormer()).toMatchObject({
      ok: true,
      former: { copy: false, host: { bindingId: p.host.id }, git: { bindingId: p.git.id } }
    });
  });

  it('asks again when the old folder comes back before the move is confirmed, or the targets changed', async () => {
    const p = await published();
    const moved = join(temp('elsewhere'), 'bookshop');
    renameSync(p.dir, moved);
    const { c, opening } = await open(moved);
    expect(await c.publishingFormer()).toMatchObject({ ok: true, former: { copy: false } });
    // Another target than the one shown, or another opening, is never confirmed.
    expect(await c.publishingAdopt({ opening, copy: false, host: `hb_${'f'.repeat(24)}`, git: p.git.id })).toMatchObject({
      ok: false,
      code: 'not-bound'
    });
    expect(await c.publishingAdopt({ opening, copy: false, host: p.host.id, git: `rb_${'f'.repeat(24)}` })).toMatchObject({
      ok: false,
      code: 'not-bound'
    });
    expect(await c.publishingAdopt({ opening, copy: false, host: p.host.id, git: null })).toMatchObject({ ok: false, code: 'not-bound' });
    expect(await c.publishingAdopt({ opening: 'another', copy: false, host: p.host.id, git: p.git.id })).toMatchObject({
      ok: false,
      code: 'closed'
    });
    // The original folder is there again (a volume back online, say): what the author was shown as a move is a copy.
    mkdirSync(p.dir);
    expect(await c.publishingAdopt({ opening, copy: false, host: p.host.id, git: p.git.id })).toMatchObject({
      ok: false,
      code: 'not-bound'
    });
    expect(await c.hostingBinding()).toEqual({ ok: true, binding: null });
    expect(credentials()[p.git.id].dir).toBe(p.dir);
    expect(await c.publishingFormer()).toMatchObject({ ok: true, former: { copy: true } });
  });

  it('keeps nothing that changed since it was shown, under the same bindings, or that was never shown', async () => {
    const p = await published();
    const moved = join(temp('elsewhere'), 'bookshop');
    renameSync(p.dir, moved);
    const { c, opening } = await open(moved);
    // Not shown yet: nothing is kept.
    expect(await c.publishingAdopt({ opening, copy: false, host: p.host.id, git: p.git.id })).toMatchObject({
      ok: false,
      code: 'not-bound'
    });
    expect(await c.publishingFormer()).toMatchObject({ ok: true, former: { copy: false } });
    // The target edited on disk under the same binding (another site), kept for the same old folder.
    await writeDeployBinding(moved, { projectId: p.projectId, dir: p.dir }, { ...p.host, siteId: 'site-other' });
    expect(await c.publishingAdopt({ opening, copy: false, host: p.host.id, git: p.git.id })).toMatchObject({
      ok: false,
      code: 'not-bound'
    });
    expect(await c.hostingBinding()).toEqual({ ok: true, binding: null });
    expect(credentials()[p.git.id].dir).toBe(p.dir);
    // Shown again, as it is now: kept.
    expect(await c.publishingFormer()).toMatchObject({ ok: true, former: { copy: false } });
    expect(await c.publishingAdopt({ opening, copy: false, host: p.host.id, git: p.git.id })).toEqual({ ok: true, host: true, git: true });
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { id: p.host.id, siteId: 'site-other' } });
  });

  it('offers nothing chosen for another project', async () => {
    const p = await published();
    const moved = join(temp('elsewhere'), 'bookshop');
    renameSync(p.dir, moved);
    await writeDeployBinding(moved, { projectId: 'prj_another', dir: p.dir }, p.host);
    const creds = credentials();
    const { c } = await open(moved);
    // The Git credential is this project's still; the target names another project.
    expect(await c.publishingFormer()).toMatchObject({ ok: true, former: { host: null, git: { bindingId: p.git.id } } });
    expect(creds[p.git.id].dir).toBe(p.dir);
  });

  it('keeps a credential for a new binding of the project in its new folder only, never in place of one', async () => {
    const store = createRemoteCredentialStore(() => join(env.userData, 'store.json'));
    const [a, b, c] = ['rb_0123456789abcdef01234567', 'rb_1123456789abcdef01234567', 'rb_2123456789abcdef01234567'];
    const owner = { projectId: 'prj_books', dir: '/old/bookshop', url: URL, branch: 'siteorigin-publish' };
    const here = { ...owner, dir: '/new/bookshop' };
    await store.set(a, owner, { username: USER, token: TOKEN });
    await store.set(c, { ...owner, projectId: 'prj_other' }, { username: USER, token: 'tok_other_0123456789' });
    expect(await store.former(a, here)).toBe('/old/bookshop');
    expect(await store.former(a, { ...here, branch: 'main' })).toBeNull();
    expect(await store.former(a, { ...here, projectId: 'prj_other' })).toBeNull();
    await expect(store.adopt(a, owner.dir, a, here)).rejects.toThrow();
    // Another folder than the one shown, or a binding already kept, keeps nothing.
    expect(await store.adopt(a, '/elsewhere', b, here)).toBe(false);
    expect(await store.adopt(a, owner.dir, c, here)).toBe(false);
    expect(await store.adopt(a, owner.dir, b, here)).toBe(true);
    expect(await store.resolve(b, here)).toEqual({ username: USER, token: TOKEN });
    expect(await store.resolve(a, owner)).toEqual({ username: USER, token: TOKEN });
    expect(await store.resolve(c, { ...owner, projectId: 'prj_other' })).toEqual({ username: USER, token: 'tok_other_0123456789' });
  });

  it('offers nothing for a project that never moved', async () => {
    const p = await published();
    const { c } = await open(p.dir);
    expect(await c.publishingFormer()).toEqual({ ok: true, former: null });
  });
});
