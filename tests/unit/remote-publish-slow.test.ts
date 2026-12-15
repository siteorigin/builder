/**
 * Publishing a project to a host through the controller (#1157): connected to a disposable HTTPS Git host
 * (https-git-server.ts) with a token kept in the user's own credential file, the prepared publication is pushed and
 * the host's repository, cloned, holds the published site alone; nothing a draft or a deleted picture held is
 * anywhere in it. The token is never in the project, a repository's settings, the app's logs or what the editor's
 * window is sent; what is known of the host is kept as three facts apart; a lost reply is settled by the host's branch;
 * and neither a duplicate, a ZIP file nor a copy of the folder made outside the app can push with the credential.
 *
 * Skipped where stock Git or openssl is missing, except on CI, where both must be there.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssetRecord, ProjectState } from '@shared/types';
import { HOST_AVAILABLE, startGitHost, stockGit, type GitHost } from './https-git-server';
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
const { applyOperations } = await import('@pipeline/apply');
const { createGitClient } = await import('../../src/main/git/client');
const { createGitService } = await import('../../src/main/git/service');
const { GitError, PUBLISH_BRANCH, VERSIONS_BRANCH } = await import('../../src/main/git/protocol');
const { captureSnapshotInventory } = await import('../../src/main/project/snapshot-inventory');
const { httpsGitTransport } = await import('../../src/main/remote/transport');
const { REMOTE_STATE_FILE } = await import('../../src/main/remote/binding');
const { REMOTE_CREDENTIALS_FILE } = await import('../../src/main/remote/credentials');
const { readProjectZip, unpackProject } = await import('../../src/main/unzip');
const { isPrivateFileName } = await import('../../src/main/project/private-files');
const { setKey } = await import('../../src/main/settings');
const { snapshotPlace } = await import('../../src/main/project/snapshot-inventory');
type GitWorkerHandle = import('../../src/main/git/client').GitWorkerHandle;

const PHRASE = 'Embargoed winter launch 7Q2X';
const DRAFT_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><rect id="launch-teaser-only"/></svg>';
const PUBLIC_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><rect id="shelf"/></svg>';
const APP = { name: 'SiteOrigin Studio', email: 'versions@siteorigin.invalid', timestamp: 1_790_000_000, timezoneOffset: 0 };
const USER = 'publisher';
/** Who publishes (#2662): saved once, for every project. */
const AUTHOR = { name: 'Jane Citizen', email: 'jane@example.com' };
const TOKEN = 'tok_5c7e1a9f3b2d4e6081a7c9e2';

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const clients: Array<ReturnType<typeof createGitClient>> = [];
const hosts: GitHost[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-remote-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  for (const g of clients.splice(0)) g.stop();
  for (const h of hosts.splice(0)) await h.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** The Git worker's service in this process behind the real client, trusting the host's certificate. */
function inProcessGit(ca: string) {
  const client = createGitClient(() => {
    const on: Record<string, Array<(x?: unknown) => void>> = {};
    const emit = (e: string, x?: unknown) => (on[e] ?? []).forEach((l) => l(x));
    const service = createGitService((reply) => setImmediate(() => emit('message', structuredClone(reply))), { remote: { ca } });
    let alive = true;
    return {
      postMessage: (m) => {
        if (!alive) throw new Error('gone');
        void service.handle(structuredClone(m));
      },
      on: (e: string, l: (x?: unknown) => void) => ((on[e] ??= []).push(l), undefined),
      kill: () => {
        if (!alive) return false;
        alive = false;
        setImmediate(() => emit('exit', 0));
        return true;
      }
    } as GitWorkerHandle;
  });
  clients.push(client);
  return client;
}

async function host() {
  const h = await startGitHost({ username: USER, password: TOKEN, ...(hosts[0] ? { certs: hosts[0].certs } : {}) });
  hosts.push(h);
  return h;
}

const image = (id: string, name: string, file: string, svg: string): AssetRecord => ({
  id,
  name,
  file,
  mime: 'image/svg+xml',
  bytes: svg.length,
  hash: id,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
});

/** A business site whose Home shares a picture of a shelf, with a draft page (PHRASE) sharing a picture only it shows. */
async function project(edit: (state: ProjectState) => ProjectState = (s) => s) {
  const dir = temp('project');
  let state = createStarterState('business', 'Bookshop', false);
  state.site.baseUrl = 'https://books.example';
  state.assets.assets.shelf = image('shelf', 'Shelf', 'static/assets/shelf-11111111.svg', PUBLIC_SVG);
  state.assets.assets.launch = image('launch', 'Launch teaser', 'static/assets/launch-22222222.svg', DRAFT_SVG);
  state = applyOperations(state, [
    { type: 'page.update', pageId: state.site.homePageId, socialImage: 'shelf' },
    { type: 'page.create', pageId: 'pg_launch01', title: PHRASE, route: '/launch/' },
    { type: 'page.update', pageId: 'pg_launch01', draft: true, socialImage: 'launch' }
  ]).state;
  state = edit(state);
  cpSync(join(process.cwd(), 'templates/sveltekit-brochure/files'), dir, { recursive: true });
  await (await ProjectSession.create(dir, state)).close();
  mkdirSync(join(dir, 'static/assets'), { recursive: true });
  writeFileSync(join(dir, 'static/assets/shelf-11111111.svg'), PUBLIC_SVG);
  writeFileSync(join(dir, 'static/assets/launch-22222222.svg'), DRAFT_SVG);
  return dir;
}

async function open(dir: string, ca: string) {
  const c = new Controller(() => null);
  const sent: unknown[] = [];
  c.send = (...args: unknown[]) => void sent.push(args);
  partOf(c, 'runtime').startRuntime = async () => undefined;
  controllers.push(c);
  const git = inProcessGit(ca);
  c.repository = (root) => git.repository(root);
  c.remoteTransport = httpsGitTransport(git);
  let saved: { name: string; email: string } | null = AUTHOR;
  c.publicationAuthors = { saved: async () => saved, save: async (a) => (saved = a as typeof AUTHOR), suggested: async () => ({}) };
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return { c, repo: git.repository(dir), sent };
}

/** Every file under `dir` (none skipped), by its path relative to it. */
function files(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p));
    }
  };
  walk(dir);
  return out;
}
const holds = (dir: string, needle: string) => files(dir).filter((f) => readFileSync(join(dir, f)).includes(needle));

/** Every object in a repository, reachable or not, each with its type and its content as text. */
function allObjects(h: GitHost): Array<{ oid: string; type: string; body: string }> {
  const listed = h.git(['cat-file', '--batch-all-objects', '--batch-check=%(objectname) %(objecttype)']).trim().split('\n').filter(Boolean);
  return listed.map((line) => {
    const [oid, type] = line.split(' ');
    return { oid, type, body: type === 'blob' ? h.git(['cat-file', 'blob', oid]) : h.git(['cat-file', '-p', oid]) };
  });
}

describe.skipIf(!HOST_AVAILABLE && !process.env.CI)('publishing a project to an HTTPS Git host', { timeout: 60_000 }, () => {
  it('pushes the published site alone: a draft page and a picture saved in a version and then deleted are nowhere at the host', async () => {
    const h = await host();
    const dir = await project();
    // A saved version of the project as it is, the draft and its picture included.
    const inv = await captureSnapshotInventory(dir, { settleMs: 0 });
    const saved = await Promise.all(inv.tree.map(async (f) => ({ path: f.path, bytes: await f.read() })));
    const { c, repo } = await open(dir, h.ca);
    await repo.init();
    const version = await repo.writeCommit({
      tree: await repo.writeFiles(saved),
      parents: [],
      author: APP,
      committer: APP,
      message: 'Saved\n'
    });
    await repo.advanceRef(VERSIONS_BRANCH, version, null);
    // The version holds both, so their absence at the host is the push's doing.
    expect(saved.map((f) => f.path)).toContain('static/assets/launch-22222222.svg');
    expect(saved.some((f) => Buffer.from(f.bytes).includes(PHRASE))).toBe(true);
    expect(
      (
        await c.apply({
          operations: [
            { type: 'page.remove', pageId: 'pg_launch01' },
            { type: 'asset.remove', assetId: 'launch' }
          ]
        })
      ).ok
    ).toBe(true);

    expect(await c.bindRemote({ url: h.url, username: USER, token: TOKEN })).toMatchObject({ ok: true });
    const prepared = await c.preparePublication();
    if (!prepared.ok) throw new Error(prepared.message);
    expect(await c.pushPublication({ commit: prepared.commit })).toEqual({
      ok: true,
      commit: prepared.commit,
      uploaded: true,
      reconciled: false
    });

    // The host holds the publication's branch alone, at the commit prepared.
    expect(h.git(['for-each-ref', '--format=%(refname) %(objectname)']).trim()).toBe(`${PUBLISH_BRANCH} ${prepared.commit}`);
    const objects = allObjects(h);
    expect(objects.filter((o) => o.type === 'commit')).toHaveLength(1);
    const everything = objects.map((o) => o.body).join('\n');
    expect(everything).not.toContain(PHRASE);
    expect(everything).not.toContain('launch-22222222');
    expect(everything).not.toContain('Launch teaser');
    expect(objects.map((o) => o.body)).not.toContain(DRAFT_SVG);
    expect(objects.map((o) => o.body)).toContain(PUBLIC_SVG);
    h.git(['fsck', '--strict', '--no-dangling']);

    // Cloned into an empty folder, it is the published website, as the publication's own clone is (#1154).
    const clone = join(temp('clone'), 'site');
    stockGit(['clone', '--quiet', '--no-local', '--branch', 'siteorigin-publish', h.bare, clone], {
      cwd: dirname(clone),
      home: dirname(clone)
    });
    expect(stockGit(['rev-parse', 'HEAD'], { cwd: clone, home: dirname(clone) }).trim()).toBe(prepared.commit);
    expect(existsSync(join(clone, 'package.json'))).toBe(true);
    expect(existsSync(join(clone, 'static/assets/shelf-11111111.svg'))).toBe(true);
    expect(existsSync(join(clone, 'static/assets/launch-22222222.svg'))).toBe(false);
    expect(holds(clone, PHRASE)).toEqual([]);
  });

  it('keeps the token out of the project, every repository’s settings, the logs and what the window is sent', async () => {
    const h = await host();
    const dir = await project();
    const { c, sent } = await open(dir, h.ca);
    // Whatever the app writes to its console or the log meanwhile, a refused push's included.
    const logged: unknown[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void logged.push(a));
    const bound = await c.bindRemote({ url: h.url, username: USER, token: TOKEN });
    expect(bound.ok).toBe(true);
    const prepared = await c.preparePublication();
    expect(prepared.ok).toBe(true);
    const pushed = await c.pushPublication();
    expect(pushed.ok).toBe(true);
    const status = await c.remoteStatus();
    const other = await host();
    await c.bindRemote({ url: other.url, username: USER, token: `${TOKEN}-wrong` });
    const refused = await c.pushPublication();
    expect(refused).toMatchObject({ ok: false, code: 'auth-rejected' });
    await c.bindRemote({ url: h.url, username: USER, token: TOKEN });
    vi.restoreAllMocks();
    expect(JSON.stringify(logged)).not.toContain(TOKEN);
    expect(JSON.stringify(refused)).not.toContain(TOKEN);

    const file = join(env.userData, REMOTE_CREDENTIALS_FILE);
    expect(statSync(file).mode & 0o777).toBe(process.platform === 'win32' ? statSync(file).mode & 0o777 : 0o600);
    expect(readFileSync(file, 'utf8')).toContain(TOKEN);
    expect(holds(dir, TOKEN), 'project files, .siteorigin and its versions repository included').toEqual([]);
    expect(holds(h.bare, TOKEN)).toEqual([]);
    expect(holds(env.userData, TOKEN), 'the logs and every other file of the app’s').toEqual([REMOTE_CREDENTIALS_FILE]);
    expect(readFileSync(join(dir, '.siteorigin/versions.git/config'), 'utf8')).not.toContain('remote');
    expect(JSON.stringify([bound, prepared, pushed, status, sent, c.snapshot()])).not.toContain(TOKEN);
    // The binding the project keeps names the address alone.
    const kept = JSON.parse(readFileSync(join(dir, REMOTE_STATE_FILE), 'utf8'));
    expect(kept.binding).toEqual({
      id: expect.stringMatching(/^rb_[0-9a-f]{24}$/),
      provider: 'https-git',
      url: h.url,
      branch: 'siteorigin-publish',
      site: null
    });
    // The credential file is private wherever a copy of it lands, and never part of a snapshot.
    for (const name of [
      REMOTE_CREDENTIALS_FILE,
      'remote-credentials.json~',
      '.remote-credentials.json.swp',
      'remote-credentials (1).json',
      'Copy of remote-credentials.json',
      'Remote-Credentials.JSON'
    ]) {
      expect(isPrivateFileName(name), name).toBe(true);
      expect(snapshotPlace(`static/${name}`), name).toMatchObject({ kind: 'excluded', reason: 'private' });
    }
    for (const name of ['remote-credentials (conflicted copy).json', 'remote-credentials (Someone’s conflicted copy 2026-11-27).json']) {
      expect(isPrivateFileName(name), name).toBe(true);
      expect(snapshotPlace(`static/${name}`), name).toMatchObject({ kind: 'excluded', reason: 'private' });
    }
    for (const name of ['remote-credentials (Bob (laptop) conflicted copy).json', 'remote-credentials (from old.json backup).json'])
      expect(isPrivateFileName(name), name).toBe(true);
    for (const name of ['remote-credentials-guide.json', 'api-keys.json(1).png']) expect(isPrivateFileName(name), name).toBe(false);
    // A token in the address or the site's name would be kept in the project: refused.
    for (const opts of [{ url: `${h.url}/${TOKEN}` }, { url: h.url, site: TOKEN }, { url: h.url, branch: `pages/${TOKEN}` }])
      expect(await c.bindRemote({ username: USER, token: TOKEN, ...opts })).toMatchObject({ ok: false, code: 'invalid' });
    // Escaped as an address escapes it, too; and a short token is no reason to refuse an ordinary address.
    expect(
      await c.bindRemote({ username: USER, token: 'tok/with+plus=1234', url: `${h.url}/${encodeURIComponent('tok/with+plus=1234')}` })
    ).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.bindRemote({ username: USER, token: 'site', url: h.url }), 'too short to be an access token').toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(await c.bindRemote({ username: USER, token: TOKEN, url: h.url })).toMatchObject({ ok: true });
    expect(holds(dir, TOKEN)).toEqual([]);
    // A publication that carries the token is refused.
    writeFileSync(join(dir, 'static/notes.txt'), `deploy with ${TOKEN}\n`);
    expect(await c.preparePublication()).toMatchObject({ ok: false, message: expect.stringContaining('static/notes.txt') });
  });

  it('never pushes a key saved after the publication that holds it was prepared, in it or an earlier one', async () => {
    const h = await host();
    const dir = await project();
    const KEY = 'sk-test-0123456789abcdef';
    writeFileSync(join(dir, 'static/notes.txt'), `openai ${KEY}\n`);
    const { c } = await open(dir, h.ca);
    // Prepared before the key was saved, so preparing could not look for it.
    expect((await c.preparePublication()).ok).toBe(true);
    writeFileSync(join(dir, 'static/notes.txt'), 'nothing here\n');
    await setKey('openai', KEY);
    expect((await c.preparePublication()).ok).toBe(true);
    await c.bindRemote({ url: h.url, username: USER, token: TOKEN });
    const r = await c.pushPublication();
    expect(r).toMatchObject({ ok: false, code: 'invalid', message: expect.stringContaining('an earlier one') });
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect(h.requests.filter((q) => q.method === 'POST')).toEqual([]);
  });

  it('keeps apart whether the site changed, whether the host took the push, and whether the host’s build went live', async () => {
    const h = await host();
    const dir = await project();
    const { c } = await open(dir, h.ca);
    await c.bindRemote({ url: h.url, username: USER, token: TOKEN });
    const kept = () => JSON.parse(readFileSync(join(dir, REMOTE_STATE_FILE), 'utf8'));
    const first = await c.preparePublication();
    if (!first.ok) throw new Error(first.message);
    // Written by preparing itself, not by asking for the state.
    expect(kept()).toMatchObject({ content: { prepared: first.commit, changed: false }, acknowledged: null, receipt: null });
    await c.pushPublication();
    expect(await c.remoteStatus()).toMatchObject({ ok: true, state: { acknowledged: { commit: first.commit }, receipt: null } });

    // The upload landed; the host's build then failed. Both stand.
    expect(await c.recordDeploymentReceipt({ commit: first.commit, status: 'failed', id: 'dep_1' })).toMatchObject({ ok: true });
    expect(await c.recordDeploymentReceipt({ commit: 'a'.repeat(40), status: 'live' })).toMatchObject({ ok: false, code: 'conflict' });
    // The site is edited: it now differs from what was prepared and uploaded, which are as they were.
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Bookshop & Café' }] })).ok).toBe(true);
    expect(kept().content).toMatchObject({ prepared: first.commit, changed: false });
    expect(await c.publicationStatus()).toMatchObject({ ok: true, changed: true });
    expect(kept().content).toMatchObject({ prepared: first.commit, changed: true });
    expect(await c.remoteStatus()).toMatchObject({
      ok: true,
      state: {
        content: { prepared: first.commit, changed: true },
        acknowledged: { commit: first.commit },
        receipt: { commit: first.commit, status: 'failed', id: 'dep_1' }
      }
    });

    // Pushed again unprepared: the host has it, so nothing is sent.
    const posts = h.requests.filter((r) => r.method === 'POST').length;
    expect(await c.pushPublication()).toMatchObject({ ok: true, commit: first.commit, uploaded: false });
    expect(h.requests.filter((r) => r.method === 'POST')).toHaveLength(posts);
    const second = await c.preparePublication();
    if (!second.ok) throw new Error(second.message);
    expect(await c.pushPublication({ commit: first.commit })).toMatchObject({ ok: false, code: 'conflict', actual: second.commit });
    expect(await c.pushPublication()).toMatchObject({ ok: true, commit: second.commit, uploaded: true });
    expect(await c.remoteStatus()).toMatchObject({
      ok: true,
      state: { content: { prepared: second.commit, changed: false }, acknowledged: { commit: second.commit } }
    });
  });

  it('settles a push whose reply was lost by the host’s branch, and leaves a host that went its own way as it is', async () => {
    const h = await host();
    const dir = await project();
    const { c } = await open(dir, h.ca);
    await c.bindRemote({ url: h.url, username: USER, token: TOKEN });
    const first = await c.preparePublication();
    if (!first.ok) throw new Error(first.message);
    h.dropNextPushReply = true;
    expect(await c.pushPublication()).toEqual({ ok: true, commit: first.commit, uploaded: true, reconciled: true });
    // Settled by asking the host where its branch is, after the push, never by pushing again.
    const after = h.requests.slice(h.requests.findIndex((r) => r.method === 'POST'));
    expect(after.map((r) => r.method)).toEqual(['POST', 'GET', 'GET']);
    expect(await c.remoteStatus()).toMatchObject({ ok: true, state: { acknowledged: { commit: first.commit } } });

    const blob = h.git(['hash-object', '-w', '--stdin'], 'theirs').trim();
    const tree = h.git(['mktree'], `100644 blob ${blob}\tindex.html\n`).trim();
    const theirs = h.git(['commit-tree', tree, '-p', first.commit, '-m', 'Theirs']).trim();
    h.git(['update-ref', PUBLISH_BRANCH, theirs, first.commit]);
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Bookshop & Café' }] })).ok).toBe(true);
    const second = await c.preparePublication();
    if (!second.ok) throw new Error(second.message);
    expect(await c.pushPublication()).toMatchObject({ ok: false, code: 'diverged', actual: theirs });
    expect(h.git(['rev-parse', PUBLISH_BRANCH]).trim()).toBe(theirs);
    expect(await c.remoteStatus()).toMatchObject({ ok: true, state: { acknowledged: { commit: first.commit } } });
  });

  it('carries neither the binding nor the credential into a duplicate, a ZIP file, or a copy of the folder', async () => {
    const h = await host();
    const dir = await project();
    const { c } = await open(dir, h.ca);
    await c.bindRemote({ url: h.url, username: USER, token: TOKEN });
    expect((await c.preparePublication()).ok).toBe(true);
    // The app's own credential files, copied into the project by hand or by a sync tool.
    writeFileSync(join(dir, 'static/remote-credentials (Someone’s conflicted copy 2026-11-27).json'), JSON.stringify({ token: TOKEN }));
    mkdirSync(join(dir, 'src/lib/keys'), { recursive: true });
    writeFileSync(join(dir, 'src/lib/keys/remote-credentials.json'), JSON.stringify({ token: TOKEN }));
    writeFileSync(join(dir, 'static/source-secrets (1).json'), JSON.stringify({ token: TOKEN }));

    // Duplicated in the app: a new project, with no remote state of the original's.
    const parent = temp('dupes');
    const dup = await c.duplicate({ mode: 'copy', name: 'Bookshop copy', parentDir: parent, opening: c.snapshot()!.workspaceKey });
    expect(dup).toMatchObject({ ok: true });
    const dupDir = (dup as { dir: string }).dir;
    expect(existsSync(join(dupDir, REMOTE_STATE_FILE))).toBe(false);
    expect(holds(dupDir, TOKEN)).toEqual([]);

    // Its editable source as a ZIP file, opened again: neither travels.
    const zip = join(temp('zip'), 'bookshop.zip');
    expect(await c.exportSourceTo(zip, 'zip')).toMatchObject({ ok: true });
    const found = await readProjectZip(zip);
    if (found.kind !== 'project') throw new Error('not a project ZIP');
    expect(found.entries.some((e) => /remote|credential/i.test(e.path))).toBe(false);
    const unpacked = await unpackProject(zip, found, temp('unzipped'), 'bookshop');
    expect(existsSync(join(unpacked, REMOTE_STATE_FILE))).toBe(false);
    expect(holds(unpacked, TOKEN)).toEqual([]);

    // A copy of the whole folder made outside the app keeps the binding and the project's ID, but its folder is
    // another: it gets no credential, and the host is never contacted. The original still pushes, and disconnecting
    // the copy leaves the original's credential as it is.
    for (const f of [
      'static/remote-credentials (Someone’s conflicted copy 2026-11-27).json',
      'src/lib/keys/remote-credentials.json',
      'static/source-secrets (1).json'
    ])
      rmSync(join(dir, f));
    const copy = join(temp('finder'), 'Bookshop copy');
    cpSync(dir, copy, { recursive: true });
    rmSync(join(copy, '.siteorigin', 'lock.json'), { force: true });
    await c.close();
    const other = await open(copy, h.ca);
    const original = JSON.parse(readFileSync(join(dir, REMOTE_STATE_FILE), 'utf8'));
    expect(JSON.parse(readFileSync(join(copy, REMOTE_STATE_FILE), 'utf8')).binding).toEqual(original.binding);
    expect(other.c.snapshot()!.state.manifest.projectId).toBe(
      JSON.parse(readFileSync(join(dir, 'siteorigin.project.json'), 'utf8')).projectId
    );
    const r = await other.c.pushPublication();
    expect(r).toMatchObject({ ok: false, code: 'auth-rejected', message: expect.stringContaining('nothing was sent to the host') });
    expect(h.requests).toEqual([]);
    expect(await other.c.unbindRemote()).toEqual({ ok: true, state: null });
    await other.c.close();
    const back = await open(dir, h.ca);
    expect(await back.c.pushPublication()).toMatchObject({ ok: true, uploaded: true });
    expect(h.git(['for-each-ref', '--format=%(refname)']).trim()).toBe(PUBLISH_BRANCH);
  });

  it('acknowledges a push only for the binding it was made through, never one that replaced it meanwhile', async () => {
    const dir = await project();
    const h = await host();
    const { c } = await open(dir, h.ca);
    await c.bindRemote({ url: h.url, username: USER, token: TOKEN });
    const prepared = await c.preparePublication();
    if (!prepared.ok) throw new Error(prepared.message);
    const file = join(dir, REMOTE_STATE_FILE);
    let release: () => void = () => undefined;
    c.remoteTransport = {
      push: async (_root, request) => {
        // Rebound elsewhere (by another copy of the app, say) while this push was out.
        const replaced = JSON.parse(readFileSync(file, 'utf8'));
        writeFileSync(file, JSON.stringify({ ...replaced, binding: { ...replaced.binding, id: 'rb_ffffffffffffffffffffffff' } }));
        await new Promise<void>((r) => (release = r));
        return { commit: request.commit, uploaded: true, reconciled: false, receipt: null };
      },
      tip: async () => null,
      head: async () => Promise.reject(new Error('not asked')),
      pull: async () => Promise.reject(new Error('not asked')),
      adopt: async () => Promise.reject(new Error('not asked')),
      compare: async () => ({ relation: 'absent', tip: null, local: null })
    };
    const pushing = c.pushPublication();
    await vi.waitFor(() => expect(JSON.parse(readFileSync(file, 'utf8')).binding.id).toBe('rb_ffffffffffffffffffffffff'));
    release();
    expect(await pushing).toMatchObject({ ok: true });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ binding: { id: 'rb_ffffffffffffffffffffffff' }, acknowledged: null });
  });

  it('connects again to another address as a new binding, forgetting the old one’s credential and facts', async () => {
    const h = await host();
    const other = await host();
    const dir = await project();
    const { c } = await open(dir, h.ca);
    await c.bindRemote({ url: h.url, username: USER, token: TOKEN });
    expect((await c.preparePublication()).ok).toBe(true);
    const pushed = await c.pushPublication();
    if (!pushed.ok) throw new Error(pushed.message);
    expect(await c.recordDeploymentReceipt({ commit: pushed.commit, status: 'live' })).toMatchObject({ ok: true });
    const before = await c.remoteStatus();
    const rebound = await c.bindRemote({ url: `${other.url}/`, username: USER, token: TOKEN, site: 'site_42' });
    expect(rebound).toMatchObject({
      ok: true,
      state: { binding: { url: other.url, site: 'site_42' }, content: null, acknowledged: null, receipt: null }
    });
    const ids = Object.keys(JSON.parse(readFileSync(join(env.userData, REMOTE_CREDENTIALS_FILE), 'utf8')));
    expect(ids).toEqual([(rebound as { state: { binding: { id: string } } }).state.binding.id]);
    expect(ids).not.toContain((before as { state: { binding: { id: string } } }).state.binding.id);
    expect(await c.bindRemote({ url: 'http://example.com/site.git', username: USER, token: TOKEN })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(await c.bindRemote({ url: `https://${USER}:${TOKEN}@example.com/site.git`, username: USER, token: TOKEN })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(await c.unbindRemote()).toEqual({ ok: true, state: null });
    expect(existsSync(join(dir, REMOTE_STATE_FILE))).toBe(false);
    expect(JSON.parse(readFileSync(join(env.userData, REMOTE_CREDENTIALS_FILE), 'utf8'))).toEqual({});
    expect(await c.pushPublication()).toMatchObject({ ok: false, code: 'not-bound' });
  });
});

/** A commit of the host's own on its branch `ref`: a README alone, as a repository made with one has. */
/**
 * A commit made at the host on its branch `ref`, after `parent`: the files of `parent` and `extra` (flat), committed as
 * `email`: PUBLISH_EMAIL for a publication made on another computer (#3896), anything else for an edit on the host.
 */
function commitAt(h: GitHost, ref: string, parent: string, extra: Record<string, string>, email: string) {
  const listed = h.git(['ls-tree', parent]);
  const added = Object.entries(extra)
    .map(([path, body]) => `100644 blob ${h.git(['hash-object', '-w', '--stdin'], body).trim()}\t${path}\n`)
    .join('');
  const tree = h.git(['mktree'], listed + added).trim();
  const who = `Someone <${email}> ${1_790_002_000 + h.requests.length} +0000`;
  const commit = h
    .git(
      ['hash-object', '-t', 'commit', '-w', '--stdin'],
      [`tree ${tree}`, `parent ${parent}`, `author ${who}`, `committer ${who}`, '', 'Made elsewhere', ''].join('\n')
    )
    .trim();
  h.git(['update-ref', ref, commit, parent]);
  return commit;
}

function readmeAt(h: GitHost, ref: string) {
  const blob = h.git(['hash-object', '-w', '--stdin'], '# Our repository\n').trim();
  const tree = h.git(['mktree'], `100644 blob ${blob}\tREADME.md\n`).trim();
  const commit = h.git(['commit-tree', tree, '-m', 'Readme']).trim();
  h.git(['update-ref', ref, commit]);
  return commit;
}

describe.skipIf(!HOST_AVAILABLE && !process.env.CI)('publishing to a Git repository from the editor (#2289)', { timeout: 60_000 }, () => {
  it('connects to a branch the author names, checks it, and publishes there, never sending the token back', async () => {
    const h = await host();
    const dir = await project();
    const { c, sent } = await open(dir, h.ca);
    expect(await c.gitRemoteStatus()).toEqual({ ok: true, remote: null });
    // A branch Git would not take, or given in full, is refused before anything is kept.
    for (const branch of ['refs/heads/main', 'a..b', 'has space', '', 'pages\u00a0', 'docs/\ud800', `refs/heads/${TOKEN}`]) {
      const refused = await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN, branch });
      expect(refused, branch).toMatchObject({ ok: false, code: 'invalid' });
      expect(JSON.stringify(refused), 'what was typed is never said back').not.toContain(TOKEN);
    }
    expect(existsSync(join(dir, REMOTE_STATE_FILE))).toBe(false);
    const connected = await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN, branch: 'main' });
    expect(connected).toEqual({
      ok: true,
      remote: {
        bindingId: expect.stringMatching(/^rb_[0-9a-f]{24}$/),
        url: h.url,
        branch: 'main',
        acknowledged: null,
        username: USER,
        scheduledRebuild: false
      }
    });
    if (!connected.ok || !connected.remote) throw new Error('not connected');
    const { bindingId } = connected.remote;
    // Test and connect signs in to read the repository's branches, and sends nothing to it.
    expect(h.requests.length, 'the sign-in was tested').toBeGreaterThan(0);
    expect(
      h.requests.filter((r) => r.path.includes('git-receive-pack') && r.method === 'POST'),
      'connecting sends nothing to the host'
    ).toEqual([]);
    // Asked from an opening of the project since closed: nothing is prepared or sent.
    expect(await c.gitRemotePublish({ opening: `${c.snapshot()!.workspaceKey}-gone`, bindingId })).toMatchObject({
      ok: false,
      code: 'closed'
    });
    expect(await c.repository(dir).exists(), 'nothing was prepared').toBe(false);

    expect(await c.gitRemoteCheck(bindingId)).toEqual({ ok: true, relation: 'absent', tip: null, local: null });
    const published = await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId });
    expect(published).toEqual({ ok: true, commit: expect.stringMatching(/^[0-9a-f]{40}$/), uploaded: true, reconciled: false });
    if (!published.ok) throw new Error(published.message);
    // The host holds `main` alone, at the publication's commit, and the project's own publication branch is where it was made.
    expect(h.git(['for-each-ref', '--format=%(refname) %(objectname)']).trim()).toBe(`refs/heads/main ${published.commit}`);
    expect(await c.repository(dir).resolveRef(PUBLISH_BRANCH)).toBe(published.commit);
    expect(await c.gitRemoteCheck(bindingId)).toEqual({ ok: true, relation: 'current', tip: published.commit, local: published.commit });
    // A check stopped as a push checking the branch first is (#4623): called off, holding nothing up after it.
    const stoppedCheck = c.gitRemoteCheck(bindingId);
    c.gitRemoteCancel();
    expect(await stoppedCheck).toEqual({ ok: false, code: 'cancelled', message: 'Checking the branch was stopped.' });
    expect(await c.gitRemoteCheck(bindingId)).toMatchObject({ ok: true, relation: 'current' });
    // A check in the background (#4622) gives way to a publication asked for after it, so a refresh never holds a push up;
    // one with nothing after it answers as any check does.
    const refresh = c.gitRemoteCheck(bindingId, { background: true });
    const pushed = c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId, sharedBranchConfirmed: true });
    expect(await refresh).toEqual({ ok: false, code: 'cancelled', message: 'Checking the branch was stopped.' });
    expect(await pushed).toEqual({ ok: true, commit: published.commit, uploaded: false, reconciled: false });
    expect(await c.gitRemoteCheck(bindingId, { background: true })).toEqual({
      ok: true,
      relation: 'current',
      tip: published.commit,
      local: published.commit
    });
    expect(await c.gitRemoteStatus()).toMatchObject({
      ok: true,
      remote: { bindingId, branch: 'main', acknowledged: { commit: published.commit } }
    });
    // The addresses it delivered are recorded, so a page or post that moves from one keeps it working (#3093).
    expect(c.snapshot()!.state.published?.pages).toMatchObject({ '/': c.snapshot()!.state.site.homePageId });
    // Nothing changed: nothing is sent.
    const posts = h.requests.filter((r) => r.method === 'POST').length;
    expect(await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId, sharedBranchConfirmed: true })).toEqual({
      ok: true,
      commit: published.commit,
      uploaded: false,
      reconciled: false
    });
    expect(h.requests.filter((r) => r.method === 'POST')).toHaveLength(posts);
    // An edit to the website makes a publication after it, which moves `main` forward.
    expect(
      (await c.apply({ operations: [{ type: 'page.update', pageId: c.snapshot()!.state.site.homePageId, title: 'Welcome to the shop' }] }))
        .ok
    ).toBe(true);
    // `main` holds commits: pushing to it is refused until the author says yes (#4623), as plainly as `true`, before
    // anything is prepared or sent.
    for (const sharedBranchConfirmed of [undefined, 'yes', 1]) {
      expect(
        await c.gitRemotePublish({
          opening: c.snapshot()!.workspaceKey,
          bindingId,
          ...(sharedBranchConfirmed ? { sharedBranchConfirmed } : {})
        } as never)
      ).toEqual({
        ok: false,
        code: 'confirm-shared',
        message: 'The branch “main” holds commits that others may build from, so nothing was sent. Push again to confirm pushing to it.',
        actual: published.commit
      });
    }
    expect(
      h.requests.filter((r) => r.method === 'POST'),
      'nothing was sent'
    ).toHaveLength(posts);
    expect(await c.repository(dir).resolveRef(PUBLISH_BRANCH), 'nothing was prepared').toBe(published.commit);
    expect(h.git(['rev-parse', 'refs/heads/main']).trim()).toBe(published.commit);
    const next = await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId, sharedBranchConfirmed: true });
    expect(next).toMatchObject({ ok: true, uploaded: true });
    if (!next.ok) throw new Error(next.message);
    expect(h.git(['rev-parse', 'refs/heads/main']).trim()).toBe(next.commit);
    expect(h.git(['rev-list', '--count', 'refs/heads/main']).trim()).toBe('2');
    expect(JSON.stringify([connected, published, next, await c.gitRemoteStatus(), sent])).not.toContain(TOKEN);
  });

  it('connected with no branch named, publishes to an empty repository’s default branch as the person publishing (#2662)', async () => {
    const h = await host();
    h.git(['symbolic-ref', 'HEAD', 'refs/heads/release/docs']);
    const dir = await project();
    const { c } = await open(dir, h.ca);
    const connected = await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN });
    expect(connected).toMatchObject({ ok: true, remote: { url: h.url, branch: 'release/docs' } });
    if (!connected.ok || !connected.remote) throw new Error('not connected');
    expect(
      h.requests.filter((r) => r.path.includes('receive-pack') && r.method === 'POST'),
      'connecting pushes nothing'
    ).toEqual([]);
    const published = await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId: connected.remote.bindingId });
    if (!published.ok) throw new Error(published.message);
    expect(h.git(['for-each-ref', '--format=%(refname) %(objectname)']).trim()).toBe(`refs/heads/release/docs ${published.commit}`);
    expect(h.git(['log', '-1', '--format=%an <%ae>|%cn <%ce>', 'refs/heads/release/docs']).trim()).toBe(
      'Jane Citizen <jane@example.com>|SiteOrigin Studio <publish@siteorigin.invalid>'
    );
    // History made at the host meanwhile, on that branch: it is left as it is, and nothing is sent.
    const ours = published.commit;
    const blob = h.git(['hash-object', '-w', '--stdin'], 'theirs').trim();
    const tree = h.git(['mktree'], `100644 blob ${blob}\tREADME.md\n`).trim();
    const theirs = h.git(['commit-tree', tree, '-p', ours, '-m', 'Theirs']).trim();
    h.git(['update-ref', 'refs/heads/release/docs', theirs, ours]);
    expect(
      (await c.apply({ operations: [{ type: 'page.update', pageId: c.snapshot()!.state.site.homePageId, title: 'Welcome to the shop' }] }))
        .ok
    ).toBe(true);
    const posts = h.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/git-receive-pack')).length;
    expect(await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId: connected.remote.bindingId })).toMatchObject({
      ok: false,
      code: 'diverged',
      actual: theirs
    });
    expect(h.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/git-receive-pack'))).toHaveLength(posts);
    expect(h.git(['rev-parse', 'refs/heads/release/docs']).trim()).toBe(theirs);
  });

  it('connected with no branch named to a repository with history, keeps to a branch of its own (#2662)', async () => {
    const h = await host();
    readmeAt(h, 'refs/heads/main');
    const dir = await project();
    const { c } = await open(dir, h.ca);
    // A wrong token connects nothing.
    expect(await c.gitRemoteConnect({ url: h.url, username: USER, token: `${TOKEN}-wrong` })).toMatchObject({
      ok: false,
      code: 'auth-rejected'
    });
    expect(existsSync(join(dir, REMOTE_STATE_FILE))).toBe(false);
    expect(await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN })).toMatchObject({
      ok: true,
      remote: { branch: 'siteorigin-publish' }
    });
    const auto = await c.gitRemoteConnect({ url: h.url, username: USER, token: ` ${TOKEN} ` });
    expect(auto, 'the token is asked with as it is kept, trimmed').toMatchObject({ ok: true, remote: { branch: 'siteorigin-publish' } });
    if (!auto.ok || !auto.remote) throw new Error('not connected');
    const main = h.git(['rev-parse', 'refs/heads/main']).trim();
    const published = await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId: auto.remote.bindingId });
    if (!published.ok) throw new Error(published.message);
    expect(h.git(['rev-parse', 'refs/heads/siteorigin-publish']).trim()).toBe(published.commit);
    expect(h.git(['rev-parse', 'refs/heads/main']).trim(), 'the repository’s own branch is left as it is').toBe(main);
    // A branch named is taken as it is: the host is asked only to test the sign-in, and nothing is sent to it.
    const asked = h.requests.length;
    expect(await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN, branch: 'manual/deploy' })).toMatchObject({
      ok: true,
      remote: { branch: 'manual/deploy' }
    });
    expect(h.requests.slice(asked).filter((r) => r.path.includes('git-receive-pack') && r.method === 'POST')).toEqual([]);
  });

  it('connected with no branch named to an empty repository whose host names no default, publishes to main (#2662)', async () => {
    const h = await startGitHost({ username: USER, password: TOKEN, protocolV0: true, ...(hosts[0] ? { certs: hosts[0].certs } : {}) });
    hosts.push(h);
    h.git(['symbolic-ref', 'HEAD', 'refs/heads/trunk']);
    const dir = await project();
    const { c } = await open(dir, h.ca);
    const connected = await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN });
    expect(connected).toMatchObject({ ok: true, remote: { branch: 'main' } });
    if (!connected.ok || !connected.remote) throw new Error('not connected');
    const published = await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId: connected.remote.bindingId });
    if (!published.ok) throw new Error(published.message);
    expect(h.git(['for-each-ref', '--format=%(refname) %(objectname)']).trim()).toBe(`refs/heads/main ${published.commit}`);
  });

  it('publishes nothing until the person publishing has said who they are (#2662)', async () => {
    const h = await host();
    const dir = await project();
    const { c } = await open(dir, h.ca);
    c.publicationAuthors = { ...c.publicationAuthors, saved: async () => null };
    const connected = await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN, branch: 'main' });
    if (!connected.ok || !connected.remote) throw new Error('not connected');
    // Past the sign-in Test and connect tried, the host is asked nothing.
    const tested = h.requests.length;
    expect(await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId: connected.remote.bindingId })).toMatchObject({
      ok: false,
      code: 'no-author'
    });
    expect(h.requests).toHaveLength(tested);
    expect(await c.repository(dir).exists(), 'nothing was prepared').toBe(false);
    expect(await c.gitSetPublicationAuthor({ name: 'Bad <name>', email: 'jane@example.com' })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
  });

  it('leaves a branch that holds history of its own as it is, saying so before and when publishing', async () => {
    const h = await host();
    const readme = readmeAt(h, 'refs/heads/main');
    const dir = await project();
    const { c } = await open(dir, h.ca);
    const connected = await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN, branch: 'main' });
    if (!connected.ok || !connected.remote) throw new Error('not connected');
    const { bindingId } = connected.remote;
    expect(await c.gitRemoteCheck(bindingId)).toEqual({ ok: true, relation: 'diverged', tip: readme, local: null });
    expect(await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId })).toMatchObject({
      ok: false,
      code: 'diverged',
      actual: readme,
      message: expect.stringMatching(/history of its own/)
    });
    expect(
      h.requests.filter((r) => r.method === 'POST'),
      'nothing was sent'
    ).toEqual([]);
    expect(h.git(['for-each-ref', '--format=%(refname) %(objectname)']).trim()).toBe(`refs/heads/main ${readme}`);
    // Another branch of the same repository is empty, and takes it.
    const pages = await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN, branch: 'gh-pages' });
    if (!pages.ok || !pages.remote) throw new Error('not connected');
    const onPages = await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId: pages.remote.bindingId });
    expect(onPages).toMatchObject({ ok: true, uploaded: true });
    expect(h.git(['for-each-ref', '--format=%(refname) %(objectname)']).trim().split('\n').sort()).toEqual([
      `refs/heads/gh-pages ${(onPages as { commit: string }).commit}`,
      `refs/heads/main ${readme}`
    ]);
  });

  it('acts only for the connection the author was shown, and never signs in for a branch changed outside the app', async () => {
    const h = await host();
    const dir = await project();
    const { c } = await open(dir, h.ca);
    const first = await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN, branch: 'main' });
    if (!first.ok || !first.remote) throw new Error('not connected');
    // What one Test and connect asks of the host: its sign-in, tested.
    const perConnect = h.requests.length;
    // Connected again while a publish for the first connection waits its turn: that publish sends nothing.
    const again = c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN, branch: 'pages' });
    const stale = c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId: first.remote.bindingId });
    expect(await again).toMatchObject({ ok: true, remote: { branch: 'pages' } });
    expect(await stale).toMatchObject({ ok: false, code: 'not-bound' });
    expect(await c.gitRemoteCheck(first.remote.bindingId)).toMatchObject({ ok: false, code: 'not-bound' });
    expect(h.requests, 'only the two connections’ sign-ins were tested').toHaveLength(2 * perConnect);
    // The branch moved in the project's file by hand: the credential was kept for the branch connected to, so none is given.
    const kept = JSON.parse(readFileSync(join(dir, REMOTE_STATE_FILE), 'utf8'));
    writeFileSync(join(dir, REMOTE_STATE_FILE), JSON.stringify({ ...kept, binding: { ...kept.binding, branch: 'main' } }));
    expect(await c.gitRemoteCheck(kept.binding.id)).toMatchObject({ ok: false, code: 'auth-rejected' });
    expect(await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId: kept.binding.id })).toMatchObject({
      ok: false,
      code: 'auth-rejected'
    });
    expect(h.requests, 'the host was never asked').toHaveLength(2 * perConnect);
    // Disconnected, there is nothing to check or publish to, and the credential goes though its branch was changed by hand.
    expect(await c.gitRemoteDisconnect()).toEqual({ ok: true, remote: null });
    expect(readFileSync(join(env.userData, REMOTE_CREDENTIALS_FILE), 'utf8')).not.toContain(TOKEN);
    expect(await c.gitRemoteCheck(kept.binding.id)).toMatchObject({ ok: false, code: 'not-bound' });
    expect(await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId: kept.binding.id })).toMatchObject({
      ok: false,
      code: 'not-bound'
    });
    expect(await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey })).toMatchObject({ ok: false, code: 'invalid' });
  });
});

describe.skipIf(!HOST_AVAILABLE && !process.env.CI)('what a publish to a Git repository sends (#2289)', { timeout: 60_000 }, () => {
  it('says whether what was last pushed is still the site, and lists a version only for a push the host took (#2649)', async () => {
    const h = await host();
    const dir = await project();
    const { c } = await open(dir, h.ca);
    const status = () => c.snapshot()!.publishStatus;
    const rows = () => (c.snapshot()!.versions?.list ?? []).map((v) => v.name).filter((n) => n.startsWith('Published to '));
    expect(status()).toBeUndefined();
    const connected = await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN, branch: 'main' });
    if (!connected.ok || !connected.remote) throw new Error('not connected');
    const { bindingId } = connected.remote;
    const publish = () => c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId, sharedBranchConfirmed: true });
    expect(status()).toMatchObject({ state: 'never', by: 'git', host: 'Git', address: h.url, branch: 'main' });

    const first = await publish();
    expect(first).toMatchObject({ ok: true, uploaded: true });
    expect(first).not.toHaveProperty('warnings');
    const live = status()!;
    expect(live).toMatchObject({ state: 'live', by: 'git', publishedAt: expect.any(String) });
    expect(rows()).toEqual([`Published to Git, ${live.site}`]);

    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Bookshop & Café' }] })).ok).toBe(true);
    expect(status()).toMatchObject({ state: 'changes', publishedAt: live.publishedAt });
    expect(await publish()).toMatchObject({ ok: true, uploaded: true });
    expect(status()).toMatchObject({ state: 'live' });
    expect(rows()).toHaveLength(2);

    // Nothing to send: the host already holds it, so it is no new delivery.
    const pushedAt = status()!.publishedAt;
    expect(await publish()).toMatchObject({ ok: true, uploaded: false });
    expect(status()).toMatchObject({ state: 'live', publishedAt: pushedAt });
    expect(rows()).toHaveLength(2);

    // A push the host refuses records nothing.
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Bookshop' }] })).ok).toBe(true);
    c.remoteTransport = { ...c.remoteTransport, push: async () => Promise.reject(new GitError('auth-rejected', 'Refused.')) };
    expect(await publish()).toMatchObject({ ok: false, code: 'auth-rejected' });
    expect(status()).toMatchObject({ state: 'changes', publishedAt: pushedAt });
    expect(rows()).toHaveLength(2);
    // Refused, with the edit undone: the host is known to hold what it held.
    expect(await c.undo()).toMatchObject({ ok: true });
    expect(await publish()).toMatchObject({ ok: false, code: 'auth-rejected' });
    expect(status()).toMatchObject({ state: 'live' });
    // A push whose outcome is unknown leaves it unsaid, until a push settles it.
    const transport = c.remoteTransport;
    c.remoteTransport = {
      ...transport,
      push: async () => {
        // Said before anything is sent.
        expect(JSON.parse(readFileSync(join(dir, '.siteorigin/publish-history.json'), 'utf8')).git.unconfirmed).toBe(true);
        throw new GitError('outcome-unknown', 'Lost.');
      }
    };
    expect(await publish()).toMatchObject({ ok: false, code: 'outcome-unknown' });
    expect(status()).toMatchObject({ state: 'changes', publishedAt: pushedAt });
    expect(rows()).toHaveLength(2);
    c.remoteTransport = httpsGitTransport(inProcessGit(h.ca));
    expect(await publish()).toMatchObject({ ok: true, uploaded: false });
    expect(status()).toMatchObject({ state: 'live', publishedAt: pushedAt });

    // A version that could not be listed is listed by sending the same publication again, and only once.
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Corner Bookshop' }] })).ok).toBe(true);
    const listing = vi.spyOn(ProjectSession.prototype, 'listPublished').mockRejectedValueOnce(new Error('The disk is full.'));
    expect(await publish()).toMatchObject({ ok: true, uploaded: true, warnings: [expect.stringContaining('The disk is full.')] });
    expect(rows()).toHaveLength(2);
    expect(await publish()).toMatchObject({ ok: true, uploaded: false });
    expect(rows()).toHaveLength(3);
    expect(await publish()).toMatchObject({ ok: true, uploaded: false });
    expect(rows()).toHaveLength(3);
    listing.mockRestore();

    expect(await c.gitRemoteDisconnect()).toMatchObject({ ok: true });
    expect(status()).toBeUndefined();
  });

  it('never sends a publication prepared here that the host never took, with whatever it held', async () => {
    const h = await host();
    const dir = await project();
    const { c } = await open(dir, h.ca);
    const connected = await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN, branch: 'main' });
    if (!connected.ok || !connected.remote) throw new Error('not connected');
    const { bindingId } = connected.remote;
    const publish = () => c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId, sharedBranchConfirmed: true });
    const first = await publish();
    if (!first.ok) throw new Error(first.message);
    // A page published with text that should not have gone out, prepared (as a publish stopped or refused at the host
    // would leave it) but never sent; then made a draft, and the website published.
    const SECRET_PAGE = 'Unannounced merger with Riverside Books';
    expect((await c.apply({ operations: [{ type: 'page.create', pageId: 'pg_merger', title: SECRET_PAGE, route: '/merger/' }] })).ok).toBe(
      true
    );
    const unsent = await c.preparePublication();
    if (!unsent.ok) throw new Error(unsent.message);
    expect(unsent.changed).toBe(true);
    expect(
      (
        await c.apply({
          operations: [
            { type: 'page.update', pageId: 'pg_merger', draft: true },
            { type: 'page.update', pageId: c.snapshot()!.state.site.homePageId, title: 'Welcome to the shop' }
          ]
        })
      ).ok
    ).toBe(true);
    const second = await publish();
    if (!second.ok) throw new Error(second.message);
    // The host's history is the first publication and this one, and nothing of the one never sent is anywhere there.
    expect(h.git(['rev-list', 'refs/heads/main']).trim().split('\n')).toEqual([second.commit, first.commit]);
    expect(
      allObjects(h)
        .map((o) => o.body)
        .join('\n')
    ).not.toContain(SECRET_PAGE);
    // The site as the host already holds it, with a publication prepared since: nothing is sent, and the branch here is back at the host's.
    expect((await c.apply({ operations: [{ type: 'page.update', pageId: 'pg_merger', draft: false }] })).ok).toBe(true);
    expect((await c.preparePublication()).ok).toBe(true);
    expect((await c.apply({ operations: [{ type: 'page.update', pageId: 'pg_merger', draft: true }] })).ok).toBe(true);
    const posts = h.requests.filter((r) => r.method === 'POST').length;
    expect(await publish()).toEqual({ ok: true, commit: second.commit, uploaded: false, reconciled: false });
    expect(h.requests.filter((r) => r.method === 'POST')).toHaveLength(posts);
    expect(await c.repository(dir).resolveRef(PUBLISH_BRANCH)).toBe(second.commit);
  });

  it('goes back to a branch it published to before, after publishing to another, as this project’s own', async () => {
    const h = await host();
    const dir = await project();
    const { c } = await open(dir, h.ca);
    const to = async (branch: string) => {
      const connected = await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN, branch });
      if (!connected.ok || !connected.remote) throw new Error('not connected');
      return connected.remote.bindingId;
    };
    const publishTo = async (bindingId: string) => {
      const r = await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId, sharedBranchConfirmed: true });
      if (!r.ok) throw new Error(r.message);
      return r;
    };
    const first = await publishTo(await to('main'));
    expect(
      (await c.apply({ operations: [{ type: 'page.update', pageId: c.snapshot()!.state.site.homePageId, title: 'Pages preview' }] })).ok
    ).toBe(true);
    const pages = await publishTo(await to('gh-pages'));
    // The publication's branch here started again at gh-pages's commit, which does not follow main's.
    expect(await c.repository(dir).resolveRef(PUBLISH_BRANCH)).toBe(pages.commit);
    expect(h.git(['rev-list', 'refs/heads/gh-pages']).trim()).toBe(pages.commit);
    expect(
      (await c.apply({ operations: [{ type: 'page.update', pageId: c.snapshot()!.state.site.homePageId, title: 'Welcome back' }] })).ok
    ).toBe(true);
    const main = await to('main');
    expect(await c.gitRemoteCheck(main)).toEqual({ ok: true, relation: 'behind', tip: first.commit, local: pages.commit });
    const again = await publishTo(main);
    expect(again).toMatchObject({ uploaded: true });
    expect(h.git(['rev-list', 'refs/heads/main']).trim().split('\n')).toEqual([again.commit, first.commit]);
  });

  it('pulls publications made on another computer, and publishes over the host’s own edit only at the author’s word (#3896)', async () => {
    const h = await host();
    const dir = await project();
    const { c, repo } = await open(dir, h.ca);
    const connected = await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN, branch: 'main' });
    if (!connected.ok || !connected.remote) throw new Error('not connected');
    const { bindingId } = connected.remote;
    const opening = () => c.snapshot()!.workspaceKey;
    const retitle = async (title: string) =>
      expect((await c.apply({ operations: [{ type: 'page.update', pageId: c.snapshot()!.state.site.homePageId, title }] })).ok).toBe(true);
    const first = await c.gitRemotePublish({ opening: opening(), bindingId, sharedBranchConfirmed: true });
    if (!first.ok) throw new Error(first.message);
    const versions = await repo.resolveRef(VERSIONS_BRANCH);

    // Published on another computer since.
    const elsewhere = commitAt(h, 'refs/heads/main', first.commit, { 'elsewhere.txt': 'made elsewhere' }, 'publish@siteorigin.invalid');
    expect(await c.gitRemoteCheck(bindingId)).toEqual({ ok: true, relation: 'ahead', tip: elsewhere, local: first.commit });
    // Only for what the author was shown, in the opening they asked in.
    expect(await c.gitRemotePull({ opening: opening(), bindingId, local: first.commit, tip: first.commit })).toMatchObject({
      ok: false,
      code: 'conflict'
    });
    expect(await c.gitRemotePull({ opening: 'another', bindingId, local: first.commit, tip: elsewhere })).toMatchObject({
      ok: false,
      code: 'closed'
    });
    expect(await c.gitRemotePull({ opening: opening(), bindingId, local: 'not a commit', tip: elsewhere })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    const posts = h.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/git-receive-pack')).length;
    // A push to main, which holds commits, without the author's yes (#4623): refused before anything is pulled or sent.
    expect(await c.gitRemotePublish({ opening: opening(), bindingId })).toMatchObject({
      ok: false,
      code: 'confirm-shared',
      actual: elsewhere
    });
    expect(await repo.resolveRef(PUBLISH_BRANCH), 'nothing was pulled').toBe(first.commit);
    expect(await c.gitRemotePull({ opening: opening(), bindingId, local: first.commit, tip: elsewhere })).toEqual({
      ok: true,
      commit: elsewhere
    });
    expect(
      h.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/git-receive-pack')),
      'a pull sends nothing'
    ).toHaveLength(posts);
    expect(await repo.resolveRef(PUBLISH_BRANCH)).toBe(elsewhere);
    expect(await repo.resolveRef(VERSIONS_BRANCH), 'the saved versions are as they were').toBe(versions);
    expect(await c.gitRemoteCheck(bindingId)).toEqual({ ok: true, relation: 'current', tip: elsewhere, local: elsewhere });
    // The next publish follows it.
    await retitle('After the pull');
    const second = await c.gitRemotePublish({ opening: opening(), bindingId, sharedBranchConfirmed: true });
    if (!second.ok) throw new Error(second.message);
    expect(h.git(['rev-list', 'refs/heads/main']).trim().split('\n')).toEqual([second.commit, elsewhere, first.commit]);

    // Published elsewhere again, and published here without pulling: it follows that one all the same.
    const again = commitAt(h, 'refs/heads/main', second.commit, { 'again.txt': 'again' }, 'publish@siteorigin.invalid');
    await retitle('Without pulling');
    const third = await c.gitRemotePublish({ opening: opening(), bindingId, sharedBranchConfirmed: true });
    if (!third.ok) throw new Error(third.message);
    expect(h.git(['rev-list', '--max-count=2', 'refs/heads/main']).trim().split('\n')).toEqual([third.commit, again]);

    // Edited on the host's own site: history of its own, left as it is until the author chooses.
    const edit = commitAt(h, 'refs/heads/main', third.commit, { 'README.md': '# Edited on the host' }, 'someone@example.com');
    await retitle('Over the edit');
    expect(await c.gitRemoteCheck(bindingId)).toEqual({ ok: true, relation: 'diverged', tip: edit, local: third.commit });
    expect(await c.gitRemotePublish({ opening: opening(), bindingId, sharedBranchConfirmed: true })).toMatchObject({
      ok: false,
      code: 'diverged',
      actual: edit
    });
    expect(await c.gitRemotePublish({ opening: opening(), bindingId, over: third.commit })).toMatchObject({
      ok: false,
      code: 'conflict',
      actual: edit
    });
    expect(await c.gitRemotePublish({ opening: opening(), bindingId, over: 'not a commit' })).toMatchObject({ ok: false, code: 'invalid' });
    expect(h.git(['rev-parse', 'refs/heads/main']).trim()).toBe(edit);
    const over = await c.gitRemotePublish({ opening: opening(), bindingId, over: edit });
    if (!over.ok) throw new Error(over.message);
    expect(over.uploaded).toBe(true);
    expect(h.git(['rev-parse', 'refs/heads/main^']).trim(), 'the edit is kept beneath').toBe(edit);
    expect(h.git(['log', '-1', '--format=%B', 'refs/heads/main'])).toContain(`Builds-on: ${edit}`);
    expect(h.git(['ls-tree', '--name-only', 'refs/heads/main']), 'its files are the website’s').not.toContain('README.md');
    expect(
      allObjects(h)
        .map((o) => o.body)
        .join('\n')
    ).not.toContain(PHRASE);
    expect(await repo.resolveRef(VERSIONS_BRANCH)).toBe(versions);
    // From then on an ordinary publish follows it.
    expect(await c.gitRemoteCheck(bindingId)).toMatchObject({ ok: true, relation: 'current', tip: over.commit });
    await retitle('Back to normal');
    const after = await c.gitRemotePublish({ opening: opening(), bindingId, sharedBranchConfirmed: true });
    if (!after.ok) throw new Error(after.message);
    expect(h.git(['rev-list', '--max-count=2', 'refs/heads/main']).trim().split('\n')).toEqual([after.commit, over.commit]);
  });

  it('stops before preparing anything when the branch holds history of its own or the host refuses the credential', async () => {
    const h = await host();
    readmeAt(h, 'refs/heads/main');
    const dir = await project();
    const { c } = await open(dir, h.ca);
    // A token Test and connect is refused with never connects: nothing is kept to publish with.
    expect(await c.gitRemoteConnect({ url: h.url, username: USER, token: `${TOKEN}-wrong`, branch: 'pages' })).toMatchObject({
      ok: false,
      code: 'auth-rejected'
    });
    for (const token of [TOKEN, `${TOKEN}-wrong`]) {
      const connected = await c.gitRemoteConnect({ url: h.url, username: USER, token: TOKEN, branch: token === TOKEN ? 'main' : 'pages' });
      if (!connected.ok || !connected.remote) throw new Error('not connected');
      // One the host stops taking after it connected (revoked, expired): the saved token is the one refused at publishing.
      if (token !== TOKEN) {
        const file = join(env.userData, REMOTE_CREDENTIALS_FILE);
        writeFileSync(file, readFileSync(file, 'utf8').split(TOKEN).join(token));
      }
      expect(await c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId: connected.remote.bindingId })).toMatchObject({
        ok: false,
        code: token === TOKEN ? 'diverged' : 'auth-rejected'
      });
      expect(await c.repository(dir).exists(), 'nothing was prepared').toBe(false);
    }
  });
});

describe('stopping a publish to a Git repository (#2289)', { timeout: 60_000 }, () => {
  it('stops at the author’s word before anything is sent, and says a push stopped once sent as unknown', async () => {
    const dir = await project();
    const { c } = await open(dir, '');
    // Test and connect signs in to the repository the fake transport stands for.
    c.remoteTransport = { ...c.remoteTransport, head: async () => ({ empty: true, head: null }) };
    const connected = await c.gitRemoteConnect({ url: 'https://git.example/site.git', username: USER, token: TOKEN, branch: 'main' });
    if (!connected.ok || !connected.remote) throw new Error('not connected');
    const { bindingId } = connected.remote;
    const pushed: string[] = [];
    let after: 'cancelled' | 'outcome-unknown' = 'cancelled';
    c.remoteTransport = {
      push: (_root, request) =>
        new Promise((_, reject) => {
          pushed.push(request.ref);
          request.signal?.addEventListener('abort', () => reject(new GitError(after, 'stopped')));
        }),
      tip: async () => null,
      head: async () => Promise.reject(new Error('not asked')),
      pull: async () => Promise.reject(new Error('not asked')),
      adopt: async () => Promise.reject(new Error('not asked')),
      compare: async () => ({ relation: 'absent', tip: null, local: null })
    };
    const publish = () => c.gitRemotePublish({ opening: c.snapshot()!.workspaceKey, bindingId });
    // Each publish is prepared (the website staged and committed) before its push starts: seconds on a slow runner.
    const PREPARED = { timeout: 30_000, interval: 50 };
    let running = publish();
    await vi.waitFor(() => expect(pushed).toEqual(['refs/heads/main']), PREPARED);
    expect(await publish(), 'one at a time').toMatchObject({ ok: false, code: 'busy' });
    c.gitRemoteCancel();
    expect(await running).toEqual({ ok: false, code: 'cancelled', message: 'Pushing was stopped, so nothing was sent.' });
    after = 'outcome-unknown';
    running = publish();
    await vi.waitFor(() => expect(pushed).toHaveLength(2), PREPARED);
    c.gitRemoteCancel();
    expect(await running).toMatchObject({ ok: false, code: 'outcome-unknown' });
    // The project closing stops it too, said as closed.
    after = 'cancelled';
    running = publish();
    await vi.waitFor(() => expect(pushed).toHaveLength(3), PREPARED);
    c.cancelSiteExports();
    expect(await running).toMatchObject({ ok: false, code: 'closed' });
  });
});

describe('pushing for a host to import (#3820)', { timeout: 60_000 }, () => {
  /** A project connected to a repository the fake transport stands for, every push recorded and answered as landed. */
  async function connected(node: boolean) {
    const dir = await project((s) => ({ ...s, site: { ...s.site, ...(node ? { deployTarget: 'node' as const } : {}) } }));
    const { c } = await open(dir, '');
    c.remoteTransport = { ...c.remoteTransport, head: async () => ({ empty: true, head: null }) };
    const made = await c.gitRemoteConnect({ url: 'https://git.example/site.git', username: USER, token: TOKEN, branch: 'main' });
    if (!made.ok || !made.remote) throw new Error('not connected');
    const pushed: string[] = [];
    c.remoteTransport = {
      push: async (_root, request) => {
        pushed.push(request.ref);
        return { commit: request.commit, uploaded: true, reconciled: false, receipt: null };
      },
      tip: async () => null,
      head: async () => Promise.reject(new Error('not asked')),
      compare: async () => ({ relation: 'absent', tip: null, local: null }),
      pull: async () => Promise.reject(new Error('not asked')),
      adopt: async () => Promise.reject(new Error('not asked'))
    };
    const asked: Array<{ provider: string; signal: boolean; declareOnly?: boolean }> = [];
    const answer: { now: string | null } = { now: null };
    vi.spyOn(c, 'ensureHostTools').mockImplementation(
      async (_s, provider, opts) => (asked.push({ provider, signal: !!opts?.signal, declareOnly: opts?.declareOnly }), answer.now)
    );
    const publish = (host?: unknown) =>
      c.gitRemotePublish({
        opening: c.snapshot()!.workspaceKey,
        bindingId: made.remote!.bindingId,
        ...(host === undefined ? {} : { host })
      });
    return { c, pushed, asked, answer, publish };
  }

  it('adds the host’s build tools to a site with a server before preparing the push, and pushes nothing when they can’t be added', async () => {
    const { c, pushed, asked, answer, publish } = await connected(true);
    answer.now = 'The build tools for Vercel couldn’t be downloaded (ENOTFOUND). Check the internet connection, then publish again.';
    expect(await publish('vercel')).toEqual({ ok: false, code: 'tools', message: answer.now });
    // Only the package files: the host installs the tools from them.
    expect(asked).toEqual([{ provider: 'vercel', signal: true, declareOnly: true }]);
    expect(pushed).toEqual([]);
    expect(await c.repository(c.session!.dir).exists(), 'nothing was prepared').toBe(false);
    answer.now = null;
    expect(await publish('cloudflare')).toMatchObject({ ok: true });
    expect(asked.at(-1)).toEqual({ provider: 'cloudflare', signal: true, declareOnly: true });
    expect(pushed).toEqual(['refs/heads/main']);
    // A plain push names no host, and adds nothing.
    await publish();
    expect(asked).toHaveLength(2);
    // A host that builds no repository is refused before anything else.
    expect(await publish('web-server')).toMatchObject({ ok: false, code: 'invalid' });
    expect(asked).toHaveLength(2);
  });

  it('says a publication branch another Git held as locked, so the editor offers to try again, and keeps the token out of what the tools say (#4625)', async () => {
    const { c, pushed, answer, publish } = await connected(true);
    // Another Git holds the publication branch once, as the publication is prepared: said as locked, never as not prepared.
    const real = c.repository;
    let held: InstanceType<typeof GitError> | null = new GitError(
      'locked',
      'Another Git is moving this branch of the versions repository; it was not moved.'
    );
    c.repository = (root) => {
      const repo = real(root);
      return new Proxy(repo, {
        get: (target, key) =>
          key === 'advanceRef' && held
            ? async () => {
                const e = held!;
                held = null;
                throw e;
              }
            : Reflect.get(target, key, target)
      });
    };
    expect(await publish()).toEqual({
      ok: false,
      code: 'locked',
      message: 'Another Git is moving this branch of the versions repository; it was not moved.'
    });
    expect(pushed).toEqual([]);
    // The worker out of time as it moves the branch: said as a timeout, to try again.
    held = new GitError('timeout', 'The versions repository took too long, so the publication was not prepared.');
    expect(await publish()).toEqual({
      ok: false,
      code: 'timeout',
      message: 'The versions repository took too long, so the publication was not prepared.'
    });
    expect(pushed).toEqual([]);
    // Tried again, once the branch is free: pushed.
    expect(await publish()).toMatchObject({ ok: true });
    expect(pushed).toEqual(['refs/heads/main']);
    // Setting up a host's build tools quoting the token: never said.
    answer.now = `npm ERR! 401 for https://${USER}:${TOKEN}@registry.example/ so the build tools couldn’t be added.`;
    const tools = await publish('vercel');
    expect(tools).toMatchObject({ ok: false, code: 'tools' });
    expect(JSON.stringify(tools)).not.toContain(TOKEN);
    // Nor any other secret the publication is searched for, such as another host's key in a dependency's name.
    const OTHER = 'hostkey_0f1e2d3c4b5a69788796a5b4';
    const exports = (
      c as unknown as { exports: { publicationSecrets: (s: unknown) => Promise<{ values: string[] } | { failed: string }> } }
    ).exports;
    const secrets = vi.spyOn(exports, 'publicationSecrets').mockResolvedValue({ values: [OTHER] });
    answer.now = `npm ERR! 404 Not Found: @studio/${OTHER}-theme, so the build tools couldn’t be added.`;
    const other = await publish('vercel');
    expect(other).toMatchObject({ ok: false, code: 'tools' });
    expect(JSON.stringify(other)).not.toContain(OTHER);
    // Unreadable, they are said in the app's own words.
    secrets.mockResolvedValue({ failed: 'The secrets could not be read.' });
    expect(JSON.stringify(await publish('vercel'))).not.toContain(OTHER);
    secrets.mockRestore();
  });

  it('adds nothing for a static site, which every host builds with what it has', async () => {
    const { asked, pushed, publish } = await connected(false);
    expect(await publish('netlify')).toMatchObject({ ok: true });
    expect(asked).toEqual([]);
    expect(pushed).toEqual(['refs/heads/main']);
  });
});
