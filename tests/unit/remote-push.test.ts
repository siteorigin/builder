/**
 * Pushing a publication to a host (#1157), through the real Git client and worker service (in this process) to a
 * disposable HTTPS Git host (stock Git's http-backend behind Node's HTTPS server, https-git-server.ts): the first push
 * and the next, a push the host already has, a refused credential, a redirect to another address, a host whose branch
 * went its own way, a reply lost after the host took the push, and a commit that is not the publication's.
 *
 * Skipped where stock Git or openssl is missing, except on CI, where both must be there.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createGitClient, type GitWorkerHandle } from '../../src/main/git/client';
import { createGitService } from '../../src/main/git/service';
import { openRepo } from '../../src/main/git/repo';
import { adoptRemote, checkPack, pullRemote, readOnly } from '../../src/main/git/remote';
import { readRemoteState, writeRemoteState } from '../../src/main/remote/binding';
import {
  BUILDS_ON,
  GIT_LIMITS,
  GitError,
  PUBLISH_BRANCH,
  PUBLISH_EMAIL,
  SAVED_EMAIL,
  VERSIONS_BRANCH,
  type FileInput,
  type Identity,
  type Oid,
  type RemoteTarget
} from '../../src/main/git/protocol';
import { httpsGitTransport, type PushRequest, type RemoteGit } from '../../src/main/remote/transport';
import { createRemoteCredentialStore } from '../../src/main/remote/credentials';
import { HOST_AVAILABLE, startGitHost, stockGit, type GitHost } from './https-git-server';

const APP: Identity = { name: 'SiteOrigin Builder', email: 'publish@siteorigin.invalid', timestamp: 1_790_000_000, timezoneOffset: 0 };
/** Who a saved version is by (versions-git.ts). */
const SAVED: Identity = { ...APP, email: 'versions@siteorigin.invalid' };
const USER = 'publisher';
const TOKEN = 'tok_8f2b6c1d9e7a4053b1c2';
const text = (s: string) => new TextEncoder().encode(s);

let root: string;
const hosts: GitHost[] = [];
const clients: Array<ReturnType<typeof createGitClient>> = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'so-remote-push-'));
});
afterEach(async () => {
  for (const c of clients.splice(0)) c.stop();
  for (const h of hosts.splice(0)) await h.close();
  rmSync(root, { recursive: true, force: true });
});

/** The worker's service in this process behind the real client, trusting the hosts' certificate. */
function client(ca: string) {
  const c = createGitClient(() => {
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
  clients.push(c);
  // A push here looks for no secret but the token it signs in with, unless a test gives some.
  return {
    ...c,
    push: (r: string, t: RemoteTarget, commit: string, secrets: readonly string[] = [], opts?: { over?: Oid }) =>
      c.push(r, t, commit, secrets, opts)
  };
}

async function host() {
  const h = await startGitHost({ username: USER, password: TOKEN, ...(hosts[0] ? { certs: hosts[0].certs } : {}) });
  hosts.push(h);
  return h;
}

const target = (
  h: GitHost,
  auth: RemoteTarget['auth'] = { username: USER, password: TOKEN },
  ref: RemoteTarget['ref'] = PUBLISH_BRANCH
): RemoteTarget => ({ url: h.url, ref, auth });
/** Who stock Git commits as on the test host (https-git-server.ts): another history's author, as a README of a repository's own is. */
const STOCK: Identity = { name: 'Stock Git', email: 'stock@example.invalid', timestamp: 1_790_000_500, timezoneOffset: 0 };

/** A commit of the host's own on its branch `ref`, a README alone, as a repository made with one has: stock Git's, not a publication. */
function readmeAt(h: GitHost, ref: string) {
  const blob = h.git(['hash-object', '-w', '--stdin'], '# Our repository\n').trim();
  const tree = h.git(['mktree'], `100644 blob ${blob}\tREADME.md\n`).trim();
  const commit = h.git(['commit-tree', tree, '-m', 'Readme']).trim();
  h.git(['update-ref', ref, commit]);
  return commit;
}

/** Who publishes now (#2662): the author is the person publishing, the committer the app's publication marker. */
const PERSON: Identity = { name: 'Jane Citizen', email: 'jane@example.com', timestamp: 1_790_000_100, timezoneOffset: -600 };

/** A publication of `files` after `parent`, the branch moved to it, authored by `author` (the app, as one made before #2662 was) and committed by `committer`. */
async function publish(files: Record<string, string>, parent: string | null, author: Identity = APP, committer: Identity = APP) {
  const repo = openRepo(root);
  await repo.init();
  const tree = await repo.writeFiles(Object.entries(files).map(([path, body]): FileInput => ({ path, bytes: text(body) })));
  const commit = await repo.writeCommit({ tree, parents: parent ? [parent] : [], author, committer, message: 'Publish the website\n' });
  await repo.advanceRef(PUBLISH_BRANCH, commit, parent);
  return commit;
}

/** Every file of the versions repository with its bytes, to show a push wrote nothing there. */
function repoFiles() {
  const gitdir = join(root, '.siteorigin', 'versions.git');
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(gitdir, p)] = readFileSync(p).toString('base64');
    }
  };
  walk(gitdir);
  return out;
}

const pushes = (h: GitHost) => h.requests.filter((r) => r.method === 'POST');

describe.skipIf(!HOST_AVAILABLE && !process.env.CI)('pushing a publication to an HTTPS Git host', { timeout: 30_000 }, () => {
  it('sends the first publication and then only what the next one adds, writing nothing in the versions repository', async () => {
    const h = await host();
    const git = client(h.ca);
    // A picture that does not compress, so what each push carries shows in its size.
    const photo = randomBytes(200_000).toString('base64');
    const first = await publish({ 'README.md': '# Bookshop\n', 'static/photo.txt': photo }, null);
    const before = repoFiles();
    expect(await git.push(root, target(h), first)).toEqual({ previous: null, uploaded: true });
    expect(h.git(['rev-parse', PUBLISH_BRANCH]).trim()).toBe(first);
    // Asked first without a credential, given it once the host asks, and the push itself signed in.
    const auth = `Basic ${Buffer.from(`${USER}:${TOKEN}`).toString('base64')}`;
    expect(h.requests.map((r) => [r.method, r.path, r.authorization])).toEqual([
      ['GET', '/site.git/info/refs?service=git-receive-pack', null],
      ['GET', '/site.git/info/refs?service=git-receive-pack', auth],
      ['POST', '/site.git/git-receive-pack', auth]
    ]);
    expect(pushes(h)[0].bytes).toBeGreaterThan(200_000);
    expect(h.git(['for-each-ref', '--format=%(refname)']).trim().split('\n')).toEqual([PUBLISH_BRANCH]);
    expect(repoFiles(), 'no remote branch, config or anything else is written locally').toEqual(before);

    const second = await publish({ 'README.md': '# Bookshop\n', 'static/photo.txt': photo, 'static/b.txt': 'new page' }, first);
    expect(await git.push(root, target(h), second)).toEqual({ previous: first, uploaded: true });
    expect(h.git(['rev-parse', PUBLISH_BRANCH]).trim()).toBe(second);
    // Only the new commit, its trees and the new page: the picture the host has is not sent again.
    expect(pushes(h)[1].bytes).toBeLessThan(10_000);
    h.git(['fsck', '--strict', '--no-dangling']);

    // Pushed again: the host has it, so nothing is sent.
    const posts = pushes(h).length;
    expect(await git.push(root, target(h), second)).toEqual({ previous: second, uploaded: false });
    expect(pushes(h)).toHaveLength(posts);
    expect(await git.remoteTip(target(h))).toBe(second);
  });

  it('gives the credential only after the host asks for it, and stops when the host refuses it', async () => {
    const h = await host();
    const git = client(h.ca);
    const commit = await publish({ 'index.html': 'hi' }, null);
    await expect(git.push(root, target(h, { username: USER, password: 'tok_wrong_wrong_wrong' }), commit)).rejects.toMatchObject({
      code: 'auth-rejected'
    });
    await expect(git.push(root, target(h, null), commit)).rejects.toMatchObject({ code: 'auth-rejected' });
    await expect(git.remoteTip(target(h, null))).rejects.toMatchObject({ code: 'auth-rejected' });
    expect(h.git(['for-each-ref']).trim()).toBe('');
    expect(h.requests.length).toBeGreaterThan(0);
    expect(h.requests[0].authorization, 'the first request carries no credential').toBeNull();
    expect(pushes(h)).toEqual([]);
  });

  it('never follows a redirect, to another address or its own, and sends that address nothing', async () => {
    const h = await host();
    const elsewhere = await host();
    const git = client(h.ca);
    const commit = await publish({ 'index.html': 'hi' }, null);
    h.redirectNext = elsewhere.origin;
    await expect(git.push(root, target(h), commit)).rejects.toMatchObject({ code: 'redirect-refused' });
    expect(elsewhere.requests).toEqual([]);
    // To another repository on the same host: nothing is sent there either.
    const seen = h.requests.length;
    h.redirectNext = `${h.origin}/other`;
    await expect(git.push(root, target(h), commit)).rejects.toMatchObject({ code: 'redirect-refused' });
    expect(h.requests.slice(seen).map((r) => r.path)).toEqual(['/site.git/info/refs?service=git-receive-pack']);
    expect(h.requests.every((r) => r.authorization === null)).toBe(true);
    // Once signed in, a redirect is refused all the same, and nothing is pushed.
    const signed = h.requests.length;
    const realRequest = h.requests.push.bind(h.requests);
    h.requests.push = (...r) => {
      const n = realRequest(...r);
      if (r.some((x) => x.authorization !== null)) h.redirectNext = elsewhere.origin;
      return n;
    };
    await expect(git.push(root, target(h), commit)).rejects.toMatchObject({ code: 'redirect-refused' });
    h.requests.push = realRequest;
    expect(h.requests.slice(signed).map((r) => [r.method, r.authorization !== null])).toEqual([
      ['GET', false],
      ['GET', true]
    ]);
    expect(elsewhere.requests).toEqual([]);
    expect(h.git(['for-each-ref']).trim()).toBe('');
  });

  it('leaves a host whose branch went its own way as it is, saying where it is', async () => {
    const h = await host();
    const git = client(h.ca);
    const first = await publish({ 'index.html': 'one' }, null);
    await git.push(root, target(h), first);
    // Someone else published to the host meanwhile.
    const blob = h.git(['hash-object', '-w', '--stdin'], 'theirs').trim();
    const tree = h.git(['mktree'], `100644 blob ${blob}\tindex.html\n`).trim();
    const theirs = h.git(['commit-tree', tree, '-p', first, '-m', 'Theirs']).trim();
    h.git(['update-ref', PUBLISH_BRANCH, theirs, first]);
    const second = await publish({ 'index.html': 'two' }, first);
    const posts = pushes(h).length;
    const err = await git.push(root, target(h), second).catch((e: unknown) => e);
    expect(pushes(h), 'nothing is sent to a host known to have gone its own way').toHaveLength(posts);
    expect(err).toBeInstanceOf(GitError);
    expect(err).toMatchObject({ code: 'diverged', actual: theirs });
    expect(h.git(['rev-parse', PUBLISH_BRANCH]).trim(), 'nothing of theirs was lost').toBe(theirs);
    expect(await openRepo(root).resolveRef(PUBLISH_BRANCH)).toBe(second);
  });

  it('tells the host’s own refusal from another push that landed between its list of branches and this push', async () => {
    const h = await host();
    const git = client(h.ca);
    const first = await publish({ 'index.html': 'one' }, null);
    await git.push(root, target(h), first);
    const second = await publish({ 'index.html': 'two' }, first);
    // A hook of the host's refuses it.
    writeFileSync(join(h.bare, 'hooks', 'pre-receive'), '#!/bin/sh\necho "protected by policy" >&2\nexit 1\n', { mode: 0o755 });
    const refused = (await git.push(root, target(h), second).catch((e: unknown) => e)) as GitError;
    expect(refused).toMatchObject({ code: 'rejected' });
    expect(refused.message, 'nothing the host said is passed on').not.toContain('policy');
    expect(h.git(['rev-parse', PUBLISH_BRANCH]).trim()).toBe(first);
    rmSync(join(h.bare, 'hooks', 'pre-receive'));
    // Someone else's push lands after the host listed its branches and before this push reaches it.
    let theirs = '';
    h.beforeNextPush = () => {
      const blob = h.git(['hash-object', '-w', '--stdin'], 'theirs').trim();
      const tree = h.git(['mktree'], `100644 blob ${blob}\tindex.html\n`).trim();
      theirs = h.git(['commit-tree', tree, '-p', first, '-m', 'Theirs']).trim();
      h.git(['update-ref', PUBLISH_BRANCH, theirs, first]);
    };
    const moved = await git.push(root, target(h), second).catch((e: unknown) => e);
    expect(moved).toMatchObject({ code: 'diverged', actual: theirs });
    expect(h.git(['rev-parse', PUBLISH_BRANCH]).trim()).toBe(theirs);
    // Deleted meanwhile instead: nothing of anyone's is lost, and pushing again makes it.
    h.git(['update-ref', PUBLISH_BRANCH, first, theirs]);
    h.beforeNextPush = () => void h.git(['update-ref', '-d', PUBLISH_BRANCH]);
    await expect(git.push(root, target(h), second)).rejects.toMatchObject({ code: 'conflict', actual: null });
    expect(await git.push(root, target(h), second)).toEqual({ previous: null, uploaded: true });
  });

  it('says a push whose reply was lost after the host took it is unknown, which the host’s branch then settles', async () => {
    const h = await host();
    const git = client(h.ca);
    const commit = await publish({ 'index.html': 'hi' }, null);
    h.dropNextPushReply = true;
    await expect(git.push(root, target(h), commit)).rejects.toMatchObject({ code: 'outcome-unknown' });
    expect(await git.remoteTip(target(h))).toBe(commit);
  });

  it('pushes only the publication branch’s commit: never a saved version’s, nor an earlier publication', async () => {
    const h = await host();
    const git = client(h.ca);
    const repo = openRepo(root);
    await repo.init();
    const tree = await repo.writeFiles([{ path: 'siteorigin/pages/draft.json', bytes: text('{"title":"Embargoed"}') }]);
    const saved = await repo.writeCommit({ tree, parents: [], author: SAVED, committer: SAVED, message: 'Saved\n' });
    await repo.advanceRef(VERSIONS_BRANCH, saved, null);
    await expect(git.push(root, target(h), saved)).rejects.toMatchObject({ code: 'conflict', actual: null });
    const first = await publish({ 'index.html': 'one' }, null);
    const second = await publish({ 'index.html': 'two' }, first);
    await expect(git.push(root, target(h), first)).rejects.toMatchObject({ code: 'conflict', actual: second });
    expect(h.requests, 'refused before anything was sent').toEqual([]);
  });

  it('takes a publication authored by the person publishing after earlier ones by the app, and only the committer marks one (#2662)', async () => {
    const h = await host();
    const git = client(h.ca);
    const old = await publish({ 'index.html': 'one' }, null);
    expect(await git.push(root, target(h), old)).toEqual({ previous: null, uploaded: true });
    // A new publication on top of an old one, and a history all of new ones, both go.
    const next = await publish({ 'index.html': 'two' }, old, PERSON);
    expect(await git.push(root, target(h), next)).toEqual({ previous: old, uploaded: true });
    expect(h.git(['log', '-1', '--format=%an <%ae>|%cn <%ce>', PUBLISH_BRANCH]).trim()).toBe(
      'Jane Citizen <jane@example.com>|SiteOrigin Builder <publish@siteorigin.invalid>'
    );
    const third = await publish({ 'index.html': 'three' }, next, PERSON);
    expect(await git.push(root, target(h), third)).toEqual({ previous: next, uploaded: true });
    // The whole mixed history, old and new, goes to a host that has none of it in one push.
    const fresh = await host();
    // A short saved secret that happens to be part of the app's own name on the earlier publications holds nothing up.
    expect(await git.push(root, target(fresh), third, ['Builder'])).toEqual({ previous: null, uploaded: true });
    // A secret saved by the user, however short, never goes out in an author's name.
    const named = await publish({ 'index.html': 'secret' }, third, { ...PERSON, name: 'Jane pw4x9q' });
    await expect(git.push(root, target(h), named, ['pw4x9q'])).rejects.toMatchObject({ code: 'invalid' });
    await openRepo(root).advanceRef(PUBLISH_BRANCH, third, named);
    // A commit the app did not commit as a publication is refused whoever it names as its author: a saved version's,
    // with the marker given as its author, sends nothing.
    const forged = await publish({ 'index.html': 'four' }, third, APP, SAVED);
    const posts = pushes(h).length;
    await expect(git.push(root, target(h), forged)).rejects.toMatchObject({ code: 'invalid' });
    // Nor anything built on it: the whole history is checked, not only its newest commit.
    const above = await publish({ 'index.html': 'five' }, forged, PERSON);
    await expect(git.push(root, target(h), above)).rejects.toMatchObject({ code: 'invalid' });
    expect(pushes(h)).toHaveLength(posts);
    expect(h.git(['rev-parse', PUBLISH_BRANCH]).trim()).toBe(third);
  });

  it('tells an empty repository, and the branch its HEAD names, from one with history (#2662)', async () => {
    const h = await host();
    const git = client(h.ca);
    const repository = (auth: RemoteTarget['auth'] = { username: USER, password: TOKEN }) => ({ url: h.url, auth });
    // An empty repository whose HEAD names a branch of its own: told through protocol version 2's unborn HEAD.
    h.git(['symbolic-ref', 'HEAD', 'refs/heads/release/docs']);
    expect(await git.remoteHead(repository())).toEqual({ empty: true, head: 'release/docs' });
    expect(
      h.requests.filter((r) => r.method === 'POST').map((r) => r.path),
      'a look, never a push'
    ).toEqual(['/site.git/git-upload-pack']);
    // A refused credential connects nothing.
    await expect(git.remoteHead(repository({ username: USER, password: `${TOKEN}-wrong` }))).rejects.toMatchObject({
      code: 'auth-rejected'
    });
    // A tag alone is history: the repository is not empty.
    const readme = readmeAt(h, 'refs/tags/v1');
    expect(await git.remoteHead(repository())).toEqual({ empty: false, head: null });
    h.git(['update-ref', '-d', 'refs/tags/v1']);
    readmeAt(h, 'refs/heads/main');
    expect(await git.remoteHead(repository())).toEqual({ empty: false, head: null });
    expect(readme).toMatch(/^[0-9a-f]{40}$/);
    // A host that takes pushes but will not be read is not known to be empty: kept to a branch of its own.
    h.git(['update-ref', '-d', 'refs/heads/main']);
    h.git(['config', 'http.uploadpack', 'false']);
    expect(await git.remoteHead(repository())).toEqual({ empty: false, head: null });
    h.git(['config', '--unset', 'http.uploadpack']);
    readmeAt(h, 'refs/heads/main');
    expect(h.git(['for-each-ref', '--format=%(refname)']).trim(), 'nothing at the host was changed').toBe('refs/heads/main');
  });

  it('reads an empty repository’s default branch from a host that speaks only version 0, or none when it does not say (#2662)', async () => {
    const h = await startGitHost({ username: USER, password: TOKEN, protocolV0: true });
    hosts.push(h);
    const git = client(h.ca);
    h.git(['symbolic-ref', 'HEAD', 'refs/heads/trunk']);
    const head = await git.remoteHead({ url: h.url, auth: { username: USER, password: TOKEN } });
    // Stock Git's version 0 names no unborn HEAD: a host that does not say leaves the choice to the app.
    expect(head).toEqual({ empty: true, head: null });
    expect(
      h.requests.filter((r) => r.method === 'POST'),
      'no version 2 request is sent to a host that did not offer it'
    ).toEqual([]);
  });

  it('refuses an address that is not plain HTTPS, or carries a credential, before anything is sent', async () => {
    const h = await host();
    const git = client(h.ca);
    const commit = await publish({ 'index.html': 'hi' }, null);
    for (const url of [
      h.url.replace('https:', 'http:'),
      h.url.replace('https://', `https://${USER}:${TOKEN}@`),
      `${h.url}?x=1`,
      `${h.url}/`
    ])
      await expect(git.push(root, { url, ref: PUBLISH_BRANCH, auth: null }, commit)).rejects.toMatchObject({ code: 'invalid' });
    // Only a branch, named as Git names one (#2289): never a tag, a short name, or a name Git refuses.
    for (const ref of [
      'refs/tags/main',
      'main',
      'refs/heads/',
      'refs/heads/a..b',
      'refs/heads/-x',
      'refs/heads/x.lock',
      'refs/heads/a b',
      'refs/heads/HEAD',
      'refs/heads/refs/heads/main'
    ])
      await expect(git.push(root, { url: h.url, ref: ref as RemoteTarget['ref'], auth: null }, commit), ref).rejects.toMatchObject({
        code: 'invalid'
      });
    for (const auth of [
      { username: 'a:b', password: TOKEN },
      { username: USER, password: '' },
      { username: USER, password: 'short' },
      { username: USER, password: `${TOKEN}\nX-Evil: 1` }
    ])
      await expect(git.push(root, target(h, auth), commit)).rejects.toMatchObject({ code: 'invalid' });
    expect(h.requests).toEqual([]);
  });

  it('signs in for the push itself to a host that lets anyone list its branches', async () => {
    const h = await startGitHost({ username: USER, password: TOKEN, signInToPushOnly: true });
    hosts.push(h);
    const git = client(h.ca);
    const commit = await publish({ 'index.html': 'hi' }, null);
    expect(await git.push(root, target(h), commit)).toEqual({ previous: null, uploaded: true });
    expect(h.requests.map((r) => [r.method, r.authorization !== null])).toEqual([
      ['GET', false],
      ['POST', false],
      ['POST', true]
    ]);
    expect(h.git(['rev-parse', PUBLISH_BRANCH]).trim()).toBe(commit);
    // Without a credential, the push is refused and nothing lands.
    const second = await publish({ 'index.html': 'two' }, commit);
    await expect(git.push(root, target(h, null), second)).rejects.toMatchObject({ code: 'auth-rejected' });
    expect(h.git(['rev-parse', PUBLISH_BRANCH]).trim()).toBe(commit);
  });

  it('says a host that drops the connection before answering could not be reached, and moved nothing', async () => {
    const h = await host();
    const git = client(h.ca);
    const commit = await publish({ 'index.html': 'hi' }, null);
    h.resetNext = true;
    await expect(git.push(root, target(h), commit)).rejects.toMatchObject({ code: 'unreachable' });
    expect(pushes(h)).toEqual([]);
  });

  it('looks for the publication branch by its exact name, never a longer one sharing its start', async () => {
    const h = await host();
    const git = client(h.ca);
    const first = await publish({ 'index.html': 'one' }, null);
    await git.push(root, target(h), first);
    h.git(['update-ref', `${PUBLISH_BRANCH}-extra`, first]);
    h.git(['update-ref', '-d', PUBLISH_BRANCH]);
    expect(await git.remoteTip(target(h))).toBeNull();
    // Pushed again, it makes the branch itself and leaves the other as it was.
    expect(await git.push(root, target(h), first)).toEqual({ previous: null, uploaded: true });
    expect(h.git(['for-each-ref', '--format=%(refname)']).trim().split('\n').sort()).toEqual([PUBLISH_BRANCH, `${PUBLISH_BRANCH}-extra`]);
  });

  it('never sends a saved version’s history, even with the publication branch pointed at it some other way', async () => {
    const h = await host();
    const git = client(h.ca);
    const repo = openRepo(root);
    await repo.init();
    const tree = await repo.writeFiles([{ path: 'siteorigin/pages/draft.json', bytes: text('{"title":"Embargoed"}') }]);
    const saved = await repo.writeCommit({ tree, parents: [], author: SAVED, committer: SAVED, message: 'Saved\n' });
    await repo.advanceRef(PUBLISH_BRANCH, saved, null);
    await expect(git.push(root, target(h), saved)).rejects.toMatchObject({ code: 'invalid' });
    // A publication after it still holds it in its history.
    const after = await publish({ 'index.html': 'hi' }, saved);
    await expect(git.push(root, target(h), after)).rejects.toMatchObject({ code: 'invalid' });
    expect(pushes(h)).toEqual([]);
    expect(h.git(['count-objects', '-v'])).toMatch(/^count: 0$/m);
    // A commit made by a publication's author but committed as a saved version is not one either.
    const repo2 = openRepo(root);
    const mixed = await repo2.writeCommit({ tree, parents: [], author: APP, committer: SAVED, message: 'Publish the website\n' });
    await repo2.advanceRef(PUBLISH_BRANCH, mixed, after);
    await expect(git.push(root, target(h), mixed)).rejects.toMatchObject({ code: 'invalid' });
    expect(pushes(h)).toEqual([]);
  });

  it('never sends the token it signs in with, in the publication sent or anywhere in its history', async () => {
    const h = await host();
    const git = client(h.ca);
    // Prepared before the host's credential was saved, so preparing could not look for it.
    const leaky = await publish({ 'index.html': `<p>deploy key ${TOKEN}</p>`, 'static/photo.bin': '\0binary' }, null);
    await expect(git.push(root, target(h), leaky)).rejects.toMatchObject({ code: 'invalid', message: expect.not.stringContaining(TOKEN) });
    const clean = await publish({ 'index.html': '<p>hello</p>' }, leaky);
    await expect(git.push(root, target(h), clean), 'the history sent still holds it').rejects.toMatchObject({ code: 'invalid' });
    expect(pushes(h)).toEqual([]);
    // As an address escapes it, and in a file's name.
    rmSync(join(root, '.siteorigin'), { recursive: true, force: true });
    const odd = { username: USER, password: 'tok/with+plus=1234' };
    const oddHost = await startGitHost({ username: USER, password: odd.password, certs: h.certs });
    hosts.push(oddHost);
    const escaped = await publish({ 'index.html': `<a href="https://x.example/?k=${encodeURIComponent(odd.password)}">x</a>` }, null);
    await expect(git.push(root, target(oddHost, odd), escaped)).rejects.toMatchObject({ code: 'invalid' });
    expect(pushes(oddHost)).toEqual([]);
    rmSync(join(root, '.siteorigin'), { recursive: true, force: true });
    const named = await publish({ [`static/${TOKEN}.txt`]: 'x' }, null);
    await expect(git.push(root, target(h), named)).rejects.toMatchObject({ code: 'invalid' });
    expect(pushes(h)).toEqual([]);
    // Any of the user's other saved secrets and keys, given to the push, likewise, in this publication or an earlier one.
    rmSync(join(root, '.siteorigin'), { recursive: true, force: true });
    const keyed = await publish({ 'static/notes.txt': 'openai sk-test-0123456789abcdef' }, null);
    const after = await publish({ 'static/notes.txt': 'gone' }, keyed);
    await expect(git.push(root, target(h), after, ['sk-test-0123456789abcdef'])).rejects.toMatchObject({ code: 'invalid' });
    expect(pushes(h)).toEqual([]);
    // A commit's message too, made by the publication's identity outside the app.
    rmSync(join(root, '.siteorigin'), { recursive: true, force: true });
    const repo3 = openRepo(root);
    await repo3.init();
    const noted = await repo3.writeCommit({
      tree: await repo3.writeFiles([{ path: 'index.html', bytes: text('ok') }]),
      parents: [],
      author: APP,
      committer: APP,
      message: `Publish with ${TOKEN}\n`
    });
    await repo3.advanceRef(PUBLISH_BRANCH, noted, null);
    await expect(git.push(root, target(h), noted)).rejects.toMatchObject({ code: 'invalid' });
    expect(pushes(h)).toEqual([]);
    // A binary file is not searched (a photo's bytes can hold anything), and a clean publication goes.
    rmSync(join(root, '.siteorigin'), { recursive: true, force: true });
    const photo = await publish({ 'static/photo.bin': `\0${TOKEN}`, 'index.html': 'ok' }, null);
    expect(await git.push(root, target(h), photo)).toEqual({ previous: null, uploaded: true });
  });
});

describe.skipIf(!HOST_AVAILABLE && !process.env.CI)(
  'pushing a publication to a branch the author chose (#2289)',
  { timeout: 30_000 },
  () => {
    it('makes and then moves forward `main` or a nested branch, from the publication’s own branch, writing nothing here', async () => {
      const h = await host();
      const git = client(h.ca);
      const first = await publish({ 'index.html': 'one' }, null);
      for (const ref of ['refs/heads/main', 'refs/heads/release/docs'] as const) {
        const before = repoFiles();
        expect(await git.push(root, target(h, undefined, ref), first)).toEqual({ previous: null, uploaded: true });
        expect(h.git(['rev-parse', ref]).trim()).toBe(first);
        expect(repoFiles(), 'the push wrote nothing in the versions repository').toEqual(before);
      }
      const second = await publish({ 'index.html': 'two' }, first);
      expect(await git.push(root, target(h, undefined, 'refs/heads/main'), second)).toEqual({ previous: first, uploaded: true });
      expect(h.git(['for-each-ref', '--format=%(refname) %(objectname)']).trim().split('\n').sort()).toEqual([
        `refs/heads/main ${second}`,
        `refs/heads/release/docs ${first}`
      ]);
      expect(await git.push(root, target(h, undefined, 'refs/heads/release/docs'), second)).toEqual({ previous: first, uploaded: true });
      expect(h.git(['rev-parse', 'refs/heads/release/docs']).trim()).toBe(second);
      expect(await git.remoteTip(target(h, undefined, 'refs/heads/main'))).toBe(second);
    });

    it('never overwrites a branch that holds history of its own, and sends nothing to it', async () => {
      const h = await host();
      const git = client(h.ca);
      const commit = await publish({ 'index.html': 'hi' }, null);
      let readme = '';
      for (const ref of ['refs/heads/main', 'refs/heads/gh-pages'] as const) {
        readme = readmeAt(h, ref);
        await expect(git.push(root, target(h, undefined, ref), commit)).rejects.toMatchObject({ code: 'diverged', actual: readme });
        expect(pushes(h)).toEqual([]);
        expect(h.git(['rev-parse', ref]).trim(), 'the README is still there').toBe(readme);
      }
      // A tag of the same name, or a longer branch name, is not the branch: it is made beside them.
      h.git(['update-ref', 'refs/tags/pages', readme]);
      h.git(['update-ref', 'refs/heads/pages-old', readme]);
      expect(await git.remoteTip(target(h, undefined, 'refs/heads/pages'))).toBeNull();
      expect(await git.push(root, target(h, undefined, 'refs/heads/pages'), commit)).toEqual({ previous: null, uploaded: true });
      expect(h.git(['rev-parse', 'refs/heads/pages-old', 'refs/tags/pages']).trim().split('\n')).toEqual([readme, readme]);
    });

    it('never builds on another history even when the publication was made to follow the branch’s commit', async () => {
      const h = await host();
      const git = client(h.ca);
      const readme = readmeAt(h, 'refs/heads/main');
      // The same README commit here, the publication's branch pointed at it some other way, and a publication after it:
      // a fast-forward of the host's branch, which would take the README's history over as the website's.
      const repo = openRepo(root);
      await repo.init();
      const foreign = await repo.writeCommit({
        tree: await repo.writeFiles([{ path: 'README.md', bytes: text('# Our repository\n') }]),
        parents: [],
        author: STOCK,
        committer: STOCK,
        message: 'Readme\n'
      });
      expect(foreign).toBe(readme);
      await repo.advanceRef(PUBLISH_BRANCH, foreign, null);
      const after = await publish({ 'index.html': 'hi' }, foreign);
      await expect(git.push(root, target(h, undefined, 'refs/heads/main'), after)).rejects.toMatchObject({ code: 'invalid' });
      expect(pushes(h)).toEqual([]);
      expect(h.git(['rev-parse', 'refs/heads/main']).trim()).toBe(readme);
      expect(await git.compareRemote(root, target(h, undefined, 'refs/heads/main')).catch((e: unknown) => e)).toMatchObject({
        code: 'invalid'
      });
    });

    it('says where the host’s branch stands against the publications here, sending and writing nothing', async () => {
      const h = await host();
      const git = client(h.ca);
      const main = target(h, undefined, 'refs/heads/main');
      // No repository here yet: nothing is made.
      expect(await git.compareRemote(root, main)).toEqual({ relation: 'absent', tip: null, local: null });
      expect(() => statSync(join(root, '.siteorigin'))).toThrow();
      const first = await publish({ 'index.html': 'one' }, null);
      expect(await git.compareRemote(root, main)).toEqual({ relation: 'absent', tip: null, local: first });
      await git.push(root, main, first);
      expect(await git.compareRemote(root, main)).toEqual({ relation: 'current', tip: first, local: first });
      // Several publications ahead of the host, not only one.
      const second = await publish({ 'index.html': 'three' }, await publish({ 'index.html': 'two' }, first));
      const before = repoFiles();
      expect(await git.compareRemote(root, main)).toEqual({ relation: 'behind', tip: first, local: second });
      expect(repoFiles()).toEqual(before);
      const readme = readmeAt(h, 'refs/heads/pages');
      // History of its own, read to be told from publications made elsewhere (#3896): still nothing sent, nothing kept here.
      expect(await git.compareRemote(root, target(h, undefined, 'refs/heads/pages'))).toEqual({
        relation: 'diverged',
        tip: readme,
        local: second
      });
      expect(sends(h)).toHaveLength(1);
      expect(repoFiles()).toEqual(before);
      // Signed in with the wrong token, the host's refusal is said as one.
      await expect(
        git.compareRemote(root, target(h, { username: USER, password: `${TOKEN}-wrong` }, 'refs/heads/main'))
      ).rejects.toMatchObject({ code: 'auth-rejected' });
    });
  }
);

describe('the push’s view of the versions repository (#1157)', () => {
  it('drops the one note a landed push makes, once, and refuses every other write', async () => {
    const calls: string[] = [];
    const record = (name: string) => async () => void calls.push(name);
    const files = Object.fromEntries(
      ['readFile', 'writeFile', 'mkdir', 'rmdir', 'unlink', 'stat', 'lstat', 'readdir', 'readlink', 'symlink', 'chmod'].map((k) => [
        k,
        record(k)
      ])
    ) as unknown as Parameters<typeof readOnly>[1];
    const fs = readOnly(join(root, 'versions.git'), files, PUBLISH_BRANCH).promises;
    const note = `${join(root, 'versions.git').replace(/\\/g, '/')}/refs/remotes/origin/siteorigin-publish`;
    await expect(fs.writeFile(note, 'x\n')).resolves.toBeUndefined();
    await expect(fs.writeFile(note, 'x\n')).rejects.toMatchObject({ code: 'EROFS' });
    // The note for the branch pushed to (#2289), in the folders its name makes; never another branch's.
    const nested = readOnly(join(root, 'versions.git'), files, 'refs/heads/release/docs').promises;
    await expect(nested.writeFile(note, 'x\n')).rejects.toMatchObject({ code: 'EROFS' });
    await expect(
      nested.writeFile(`${join(root, 'versions.git').replace(/\\/g, '/')}/refs/remotes/origin/release/docs`, 'x\n')
    ).resolves.toBeUndefined();
    await expect(fs.writeFile(join(root, 'versions.git', 'config'), '')).rejects.toMatchObject({ code: 'EROFS' });
    for (const write of ['mkdir', 'rmdir', 'unlink', 'symlink', 'chmod'] as const)
      await expect((fs[write] as (p: string) => Promise<void>)(join(root, 'versions.git', 'refs'))).rejects.toMatchObject({
        code: 'EROFS'
      });
    await fs.readFile(join(root, 'versions.git', 'HEAD'));
    expect(calls).toEqual(['readFile']);
  });
});

/**
 * A commit made at the host by hand, on `parents`, holding `files` (flat), committed as `email` at a time of its own:
 * PUBLISH_EMAIL for a publication made on another computer, anything else for an edit of the host's own. The branch
 * moves to it.
 */
function hostCommit(h: GitHost, parents: string[], files: Record<string, string>, email: string, ref: string = PUBLISH_BRANCH) {
  const lines = Object.entries(files)
    .map(([path, body]) => `100644 blob ${h.git(['hash-object', '-w', '--stdin'], body).trim()}\t${path}\n`)
    .join('');
  const tree = h.git(['mktree'], lines).trim();
  const who = `Someone <${email}> ${1_790_001_000 + h.requests.length} +0000`;
  const raw = [
    `tree ${tree}`,
    ...parents.map((p) => `parent ${p}`),
    `author ${who}`,
    `committer ${who}`,
    '',
    email === PUBLISH_EMAIL ? 'Publish the website' : 'Edit on the host',
    ''
  ].join('\n');
  const commit = h.git(['hash-object', '-t', 'commit', '-w', '--stdin'], raw).trim();
  h.git(['update-ref', ref, commit]);
  return commit;
}

/** The pushes the host was sent (a fetch's request to it is no push). */
const sends = (h: GitHost) => h.requests.filter((r) => r.method === 'POST' && r.path.split('?')[0].endsWith('/git-receive-pack'));

describe.skipIf(!HOST_AVAILABLE && !process.env.CI)(
  'a host’s branch that went on without this project (#3896)',
  { timeout: 60_000 },
  () => {
    it('pulls publications made on another computer after the last one here, naming nothing this computer holds', async () => {
      const h = await host();
      const git = client(h.ca);
      const repo = openRepo(root);
      await repo.init();
      // A saved version, which nothing here touches or tells the host of.
      const draft = await repo.writeFiles([{ path: 'siteorigin/pages/draft.json', bytes: text('{"title":"Embargoed"}') }]);
      const saved = await repo.writeCommit({ tree: draft, parents: [], author: SAVED, committer: SAVED, message: 'Saved\n' });
      await repo.advanceRef(VERSIONS_BRANCH, saved, null);
      const first = await publish({ 'index.html': 'one' }, null);
      await git.push(root, target(h), first);
      // Published since on another computer, twice.
      const second = hostCommit(h, [first], { 'index.html': 'two' }, PUBLISH_EMAIL);
      const third = hostCommit(h, [second], { 'index.html': 'three', 'about.html': 'about' }, PUBLISH_EMAIL);
      expect(await git.compareRemote(root, target(h))).toEqual({ relation: 'ahead', tip: third, local: first });
      // Only from where the host and this computer were shown to be.
      await expect(git.pullRemote(root, target(h), first, second)).rejects.toMatchObject({ code: 'conflict', actual: third });
      await expect(git.pullRemote(root, target(h), saved, third)).rejects.toMatchObject({ code: 'conflict', actual: first });
      const before = sends(h).length;
      expect(await git.pullRemote(root, target(h), first, third)).toEqual({ commit: third, tree: expect.stringMatching(/^[0-9a-f]{40}$/) });
      expect(sends(h), 'a pull sends the host nothing').toHaveLength(before);
      const fetches = h.requests.filter((r) => r.said !== undefined);
      expect(fetches.length).toBeGreaterThan(0);
      for (const f of fetches) {
        expect(f.said, 'no commit here is named to the host').not.toMatch(/have [0-9a-f]{40}/);
        expect(f.said).not.toContain(saved);
      }
      expect(await repo.resolveRef(PUBLISH_BRANCH), 'the pull itself moves no branch').toBe(first);
      expect(await repo.resolveRef(VERSIONS_BRANCH)).toBe(saved);
      // Stopped before the branch here moved: still publications to pull, and pulled again without reading the host's.
      expect(await git.compareRemote(root, target(h))).toEqual({ relation: 'ahead', tip: third, local: first });
      expect(await git.pullRemote(root, target(h), first, third)).toEqual({ commit: third, tree: expect.stringMatching(/^[0-9a-f]{40}$/) });
      expect(
        h.requests.filter((r) => r.said !== undefined),
        'nothing fetched again'
      ).toHaveLength(fetches.length);
      expect((await repo.readCommit(third)).parents).toEqual([second]);
      expect(new TextDecoder().decode(await repo.readBlob(third, 'about.html'))).toBe('about');
      stockGit(['--git-dir', join(root, '.siteorigin', 'versions.git'), 'fsck', '--strict', '--no-dangling'], { cwd: root, home: root });
      // Moved to it, the next publication follows it: a fast-forward.
      await repo.advanceRef(PUBLISH_BRANCH, third, first);
      expect(await git.compareRemote(root, target(h))).toEqual({ relation: 'current', tip: third, local: third });
      const fourth = await publish({ 'index.html': 'four' }, third);
      expect(await git.push(root, target(h), fourth)).toEqual({ previous: third, uploaded: true });
      expect(h.git(['rev-parse', PUBLISH_BRANCH]).trim()).toBe(fourth);
    });

    it('brings in a host’s history so a quit part way through leaves nothing named that lacks what it names', async () => {
      const h = await host();
      const git = client(h.ca);
      const first = await publish({ 'index.html': 'one' }, null);
      await git.push(root, target(h), first);
      const second = hostCommit(h, [first], { 'index.html': 'two', 'about.html': 'about' }, PUBLISH_EMAIL);
      let named = 0;
      // The app quits once the first object of the import is named.
      const quitting = openRepo(root, {
        fault: async (at) => {
          if (at === 'object-written' && ++named > 1) throw new Error('quit');
        }
      });
      await expect(pullRemote(quitting, target(h), first, second, new AbortController().signal, { ca: h.ca })).rejects.toThrow('quit');
      expect(named).toBeGreaterThan(1);
      expect(await pullRemote(openRepo(root), target(h), first, second, new AbortController().signal, { ca: h.ca })).toMatchObject({
        commit: second
      });
      const repo = openRepo(root);
      await repo.advanceRef(PUBLISH_BRANCH, second, first);
      expect(new TextDecoder().decode(await repo.readBlob(second, 'about.html'))).toBe('about');
      stockGit(['--git-dir', join(root, '.siteorigin', 'versions.git'), 'fsck', '--strict', '--no-dangling'], { cwd: root, home: root });
    });

    it('tells the host’s own history from publications made elsewhere, and brings none of it in', async () => {
      const h = await host();
      const git = client(h.ca);
      const first = await publish({ 'index.html': 'one' }, null);
      await git.push(root, target(h), first);
      const edit = hostCommit(h, [first], { 'index.html': 'one', 'README.md': '# Ours' }, 'someone@example.com');
      expect(await git.compareRemote(root, target(h))).toEqual({ relation: 'diverged', tip: edit, local: first });
      await expect(git.pullRemote(root, target(h), first, edit)).rejects.toMatchObject({ code: 'diverged', actual: edit });
      await expect(openRepo(root).readCommit(edit), 'nothing of it was kept').rejects.toMatchObject({ code: 'not-found' });
      // Publications that do not follow this project's one after another are not either: a merge of two, or another history.
      const elsewhere = hostCommit(h, [first], { 'index.html': 'elsewhere' }, PUBLISH_EMAIL);
      const merged = hostCommit(h, [elsewhere, first], { 'index.html': 'merged' }, PUBLISH_EMAIL);
      expect(await git.compareRemote(root, target(h))).toMatchObject({ relation: 'diverged', tip: merged });
      const unrelated = hostCommit(h, [], { 'index.html': 'another site' }, PUBLISH_EMAIL);
      expect(await git.compareRemote(root, target(h))).toMatchObject({ relation: 'diverged', tip: unrelated });
      await expect(git.pullRemote(root, target(h), first, unrelated)).rejects.toMatchObject({ code: 'diverged' });
      expect(sends(h)).toHaveLength(1);
    });

    it('publishes over the host’s own history only at the author’s word, for that branch, keeping it beneath', async () => {
      const h = await host();
      const git = client(h.ca);
      const repo = openRepo(root);
      const first = await publish({ 'index.html': 'one' }, null);
      await git.push(root, target(h), first);
      const edit = hostCommit(h, [first], { 'index.html': 'one', 'README.md': '# Ours' }, 'someone@example.com');
      h.git(['update-ref', 'refs/heads/gh-pages', edit]);
      const second = await publish({ 'index.html': 'two' }, first);
      await expect(git.push(root, target(h), second)).rejects.toMatchObject({ code: 'diverged', actual: edit });
      // Brought here, the host's history moves no branch, and only while the host is still there.
      await expect(git.adoptRemote(root, target(h), first)).rejects.toMatchObject({ code: 'conflict', actual: edit });
      expect(await git.adoptRemote(root, target(h), edit)).toEqual({ commit: edit, tree: expect.stringMatching(/^[0-9a-f]{40}$/) });
      expect(await repo.resolveRef(PUBLISH_BRANCH)).toBe(second);
      // The publication over it, as commitPublication makes one.
      const tree = await repo.writeFiles([{ path: 'index.html', bytes: text('two') }]);
      const over = await repo.writeCommit({
        tree,
        parents: [edit],
        author: APP,
        committer: APP,
        message: `Publish the website\n\n${BUILDS_ON}: ${edit}\n`
      });
      await repo.advanceRef(PUBLISH_BRANCH, over, second);
      const before = sends(h).length;
      // Not unasked; not over a commit the host is not at; not to another branch at the same commit, which was never asked.
      await expect(git.push(root, target(h), over)).rejects.toMatchObject({ code: 'diverged', actual: edit });
      await expect(git.push(root, target(h), over, [], { over: first })).rejects.toMatchObject({ code: 'conflict', actual: edit });
      await expect(git.push(root, target(h, { username: USER, password: TOKEN }, 'refs/heads/gh-pages'), over)).rejects.toMatchObject({
        code: 'diverged',
        actual: edit
      });
      expect(sends(h)).toHaveLength(before);
      expect(await git.compareRemote(root, target(h)), 'still the author’s to choose').toMatchObject({ relation: 'diverged', tip: edit });
      expect(await git.push(root, target(h), over, [], { over: edit })).toEqual({ previous: edit, uploaded: true });
      expect(h.git(['rev-parse', PUBLISH_BRANCH]).trim()).toBe(over);
      expect(h.git(['rev-parse', `${PUBLISH_BRANCH}^`]).trim(), 'the host’s own history is kept beneath').toBe(edit);
      expect(h.git(['rev-parse', 'refs/heads/gh-pages']).trim()).toBe(edit);
      h.git(['fsck', '--strict', '--no-dangling']);
      // From then on the branch is this project's: an ordinary publication follows it.
      expect(await git.compareRemote(root, target(h))).toMatchObject({ relation: 'current', tip: over });
      const next = await publish({ 'index.html': 'three' }, over);
      expect(await git.push(root, target(h), next)).toEqual({ previous: over, uploaded: true });
      // What it builds on is never sent anywhere that lacks it: a branch that was deleted, or one of another history.
      h.git(['update-ref', '-d', 'refs/heads/gh-pages']);
      await expect(git.push(root, target(h, { username: USER, password: TOKEN }, 'refs/heads/gh-pages'), next)).rejects.toMatchObject({
        code: 'invalid'
      });
      expect(h.git(['for-each-ref', '--format=%(refname)', 'refs/heads/gh-pages']).trim()).toBe('');
    });

    it('never takes history published over for this project’s own, though it be another project’s publications', async () => {
      const h = await host();
      const git = client(h.ca);
      const repo = openRepo(root);
      const mine = await publish({ 'index.html': 'mine' }, null);
      // Another project's publications, on two branches of the host, the older on a third.
      const older = hostCommit(h, [], { 'index.html': 'theirs, older' }, PUBLISH_EMAIL);
      const theirs = hostCommit(h, [older], { 'index.html': 'theirs' }, PUBLISH_EMAIL);
      h.git(['update-ref', 'refs/heads/gh-pages', theirs]);
      h.git(['update-ref', 'refs/heads/old', older]);
      const pages = target(h, undefined, 'refs/heads/gh-pages');
      expect(await git.compareRemote(root, target(h))).toMatchObject({ relation: 'diverged', tip: theirs });
      // Brought here part way, the app quitting once the older commit (its file, its folder, then it) is named: none of
      // it is taken for this project's.
      let named = 0;
      const quitting = openRepo(root, {
        fault: async (at) => {
          if (at === 'object-written' && ++named > 3) throw new Error('quit');
        }
      });
      await expect(adoptRemote(quitting, target(h), theirs, new AbortController().signal, { ca: h.ca })).rejects.toThrow('quit');
      expect(await repo.readCommit(older), 'the older commit is here').toMatchObject({ parents: [] });
      expect(await git.compareRemote(root, target(h, undefined, 'refs/heads/old'))).toMatchObject({ relation: 'diverged', tip: older });
      // Brought here to publish over, then stopped before anything was published: still the author's to choose.
      await git.adoptRemote(root, target(h), theirs);
      expect(await git.compareRemote(root, target(h))).toMatchObject({ relation: 'diverged', tip: theirs });
      const tree = (await repo.readCommit(mine)).tree;
      const recovery = await repo.writeCommit({
        tree,
        parents: [theirs],
        author: APP,
        committer: APP,
        message: `Publish the website\n\n${BUILDS_ON}: ${theirs}\n`
      });
      await repo.advanceRef(PUBLISH_BRANCH, recovery, mine);
      expect(await git.push(root, target(h), recovery, [], { over: theirs })).toEqual({ previous: theirs, uploaded: true });
      // The other branches at that history are not this project's: not said to be, and not pushed to unasked.
      expect(await git.compareRemote(root, pages)).toMatchObject({ relation: 'diverged', tip: theirs });
      expect(await git.compareRemote(root, target(h, undefined, 'refs/heads/old'))).toMatchObject({ relation: 'diverged', tip: older });
      // A publication made to follow it, as one would be for a branch taken to hold an earlier publication.
      const following = await repo.writeCommit({ tree, parents: [theirs], author: APP, committer: APP, message: 'Publish the website\n' });
      await repo.advanceRef(PUBLISH_BRANCH, following, recovery);
      const before = sends(h).length;
      await expect(git.push(root, pages, following)).rejects.toMatchObject({ code: 'diverged', actual: theirs });
      expect(sends(h)).toHaveLength(before);
      expect(h.git(['rev-parse', 'refs/heads/gh-pages']).trim()).toBe(theirs);
    });

    it('says alike, in a check, a pull and a push, that a publication beneath a host’s edit published over is another’s', async () => {
      const h = await host();
      const git = client(h.ca);
      const first = await publish({ 'index.html': 'one' }, null);
      await git.push(root, target(h), first);
      // Published on another computer, then edited on the host; brought here to publish over, and stopped there.
      const elsewhere = hostCommit(h, [first], { 'index.html': 'elsewhere' }, PUBLISH_EMAIL);
      const edit = hostCommit(h, [elsewhere], { 'index.html': 'elsewhere', 'README.md': '# Ours' }, 'someone@example.com');
      h.git(['update-ref', 'refs/heads/gh-pages', elsewhere]);
      const pages = target(h, undefined, 'refs/heads/gh-pages');
      await git.adoptRemote(root, target(h), edit);
      expect(await git.compareRemote(root, pages)).toMatchObject({ relation: 'diverged', tip: elsewhere });
      await expect(git.pullRemote(root, pages, first, elsewhere)).rejects.toMatchObject({ code: 'diverged', actual: elsewhere });
      // Nor any publication made on it since: what follows another's history is not this project's either.
      const later = hostCommit(h, [elsewhere], { 'index.html': 'later' }, PUBLISH_EMAIL, 'refs/heads/later');
      const onward = target(h, undefined, 'refs/heads/later');
      expect(await git.compareRemote(root, onward)).toMatchObject({ relation: 'diverged', tip: later });
      await expect(git.pullRemote(root, onward, first, later)).rejects.toMatchObject({ code: 'diverged', actual: later });
      const repo = openRepo(root);
      const tree = (await repo.readCommit(first)).tree;
      const following = await repo.writeCommit({
        tree,
        parents: [elsewhere],
        author: APP,
        committer: APP,
        message: 'Publish the website\n'
      });
      await repo.advanceRef(PUBLISH_BRANCH, following, first);
      await expect(git.push(root, pages, following)).rejects.toMatchObject({ code: 'diverged', actual: elsewhere });
      // At the author's word it is published over, as any other.
      expect(await git.push(root, pages, following, [], { over: elsewhere })).toEqual({ previous: elsewhere, uploaded: true });
      // This project's own publication beneath it, which was here before, is still this project's.
      h.git(['update-ref', 'refs/heads/old', first]);
      expect(await git.compareRemote(root, target(h, undefined, 'refs/heads/old'))).toMatchObject({ relation: 'behind', tip: first });
    });

    it('never publishes over a branch whose history holds a saved version', async () => {
      const h = await host();
      const git = client(h.ca);
      const saved = hostCommit(h, [], { 'draft.json': '{"title":"Embargoed"}' }, SAVED_EMAIL);
      const byHand = hostCommit(h, [saved], { 'index.html': 'hi' }, 'someone@example.com');
      await expect(git.adoptRemote(root, target(h), byHand)).rejects.toMatchObject({ code: 'invalid' });
      await expect(openRepo(root).readCommit(byHand)).rejects.toMatchObject({ code: 'not-found' });
    });
  }
);

describe('a host’s pack, looked at before it is read (#3896)', () => {
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  /** A pack of `entries`, each a type, its body, and the size its header gives (the body's own unless said). */
  const pack = (entries: Array<{ type: number; body: Buffer; size?: number; base?: Buffer }>) => {
    const parts: Buffer[] = [Buffer.from('PACK'), u32(2), u32(entries.length)];
    for (const e of entries) {
      let size = e.size ?? e.body.length;
      const head: number[] = [];
      let byte = (e.type << 4) | (size & 15);
      size = Math.floor(size / 16);
      while (size > 0) {
        head.push(byte | 0x80);
        byte = size & 0x7f;
        size = Math.floor(size / 128);
      }
      head.push(byte);
      parts.push(Buffer.from(head), ...(e.base ? [e.base] : []), deflateSync(e.body));
    }
    const body = Buffer.concat(parts);
    return Buffer.concat([body, createHash('sha1').update(body).digest()]);
  };
  const code = (f: () => void) => {
    try {
      f();
      return null;
    } catch (e) {
      return (e as GitError).code;
    }
  };
  const limits = { ...GIT_LIMITS, maxBlobBytes: 10, maxTotalBytes: 16 };

  it('takes one within the limits', () => {
    expect(
      code(() =>
        checkPack(
          pack([
            { type: 3, body: Buffer.from('hello') },
            { type: 1, body: Buffer.from('tree x') }
          ]),
          limits
        )
      )
    ).toBeNull();
  });

  it('refuses an object larger than a file may be, more than the repository takes, or one that inflates past its header', () => {
    expect(code(() => checkPack(pack([{ type: 3, body: Buffer.alloc(11) }]), limits))).toBe('too-large');
    expect(
      code(() =>
        checkPack(
          pack([
            { type: 3, body: Buffer.alloc(9) },
            { type: 3, body: Buffer.alloc(9) }
          ]),
          limits
        )
      )
    ).toBe('too-large');
    expect(code(() => checkPack(pack([{ type: 3, body: Buffer.alloc(10_000_000), size: 5 }]), limits))).toBe('too-large');
    // A delta whose result would be larger than a file may be: its base's size, then its result's.
    expect(code(() => checkPack(pack([{ type: 7, base: Buffer.alloc(20), body: Buffer.from([1, 11, 0x90, 1]) }]), limits))).toBe(
      'too-large'
    );
  });

  it('refuses what is no pack, or is cut short', () => {
    expect(code(() => checkPack(Buffer.from('not a pack at all, not even close to one')))).toBe('unreachable');
    const whole = pack([{ type: 3, body: Buffer.from('hello') }]);
    expect(code(() => checkPack(whole.subarray(0, whole.length - 24)))).toBe('unreachable');
    expect(code(() => checkPack(pack([{ type: 5, body: Buffer.from('x') }])))).toBe('unreachable');
    // A version no Git writes.
    const v9 = Buffer.from(whole);
    v9.writeUInt32BE(9, 4);
    expect(code(() => checkPack(v9))).toBe('unreachable');
    // Anything between the last object and the checksum.
    const body = whole.subarray(0, whole.length - 20);
    const padded = Buffer.concat([body, Buffer.from('extra')]);
    expect(code(() => checkPack(Buffer.concat([padded, createHash('sha1').update(padded).digest()])))).toBe('unreachable');
  });

  it('follows a delta only to the start of an object before it', () => {
    // The first object's length in the pack: its one-byte header, then its compressed body.
    const first = 1 + deflateSync(Buffer.from('hello')).length;
    // A delta on it: its base's size, its result's, then one copy of five bytes from its start.
    const delta = Buffer.from([5, 5, 0x90, 5]);
    expect(
      code(() =>
        checkPack(
          pack([
            { type: 3, body: Buffer.from('hello') },
            { type: 6, base: Buffer.from([first]), body: delta }
          ]),
          limits
        )
      )
    ).toBeNull();
    expect(
      code(() =>
        checkPack(
          pack([
            { type: 3, body: Buffer.from('hello') },
            { type: 6, base: Buffer.from([first - 1]), body: delta }
          ]),
          limits
        )
      )
    ).toBe('unreachable');
    expect(
      code(() =>
        checkPack(
          pack([
            { type: 3, body: Buffer.from('hello') },
            { type: 6, base: Buffer.from([first + 4]), body: delta }
          ]),
          limits
        )
      )
    ).toBe('unreachable');
  });
});

describe('settling a push whose reply was lost (#1157)', () => {
  const PINNED = 'a'.repeat(40);
  // Sharing all but its last digit with the pinned commit, so only the whole name tells them apart.
  const OLD = `${'a'.repeat(39)}b`;
  const request = (over: Partial<PushRequest> = {}): PushRequest => ({
    endpoint: 'https://git.example/site.git',
    binding: 'rb_0123456789abcdef01234567',
    ref: PUBLISH_BRANCH,
    commit: PINNED,
    credentials: async () => ({ username: USER, token: TOKEN }),
    ...over
  });
  const lostPush = (tip: () => Promise<string | null>) => {
    const looks: unknown[] = [];
    const git: RemoteGit = {
      push: async () => Promise.reject(new GitError('outcome-unknown', 'lost')),
      remoteTip: async (target, opts) => (looks.push({ target, opts }), tip()),
      compareRemote: async () => Promise.reject(new Error('not asked')),
      remoteHead: async () => Promise.reject(new Error('not asked')),
      pullRemote: async () => Promise.reject(new Error('not asked')),
      adoptRemote: async () => Promise.reject(new Error('not asked'))
    };
    return { git, looks };
  };

  it('takes the push as landed only when the host’s branch is at the pinned commit', async () => {
    const landed = lostPush(async () => PINNED);
    expect(await httpsGitTransport(landed.git, { lookupMs: 50 }).push(root, request())).toEqual({
      commit: PINNED,
      uploaded: true,
      reconciled: true,
      receipt: null
    });
    expect(landed.looks).toEqual([
      {
        target: { url: 'https://git.example/site.git', ref: PUBLISH_BRANCH, auth: { username: USER, password: TOKEN } },
        opts: { timeoutMs: 50 }
      }
    ]);
    // Settled by the very branch pushed to (#2289), not the default one.
    const onMain = lostPush(async () => PINNED);
    await httpsGitTransport(onMain.git, { lookupMs: 50 }).push(root, request({ ref: 'refs/heads/main' }));
    expect(onMain.looks).toMatchObject([{ target: { ref: 'refs/heads/main' } }]);
    // Still where it was, at none, or no answer: the host may yet take it.
    for (const tip of [async () => OLD, async () => null, async () => Promise.reject(new GitError('unreachable', 'down'))])
      await expect(httpsGitTransport(lostPush(tip).git).push(root, request())).rejects.toMatchObject({ code: 'outcome-unknown' });
  });

  it('hands the caller’s signal to the push and to the look that settles it, and stays unknown when stopped while looking', async () => {
    const controller = new AbortController();
    const calls: unknown[] = [];
    const git: RemoteGit = {
      push: async (_root, _target, _commit, _secrets, opts) => (
        calls.push(['push', opts?.signal]),
        Promise.reject(new GitError('outcome-unknown', 'lost'))
      ),
      remoteTip: async (_target, opts) => {
        calls.push(['tip', opts?.signal]);
        controller.abort();
        return PINNED;
      },
      compareRemote: async () => Promise.reject(new Error('not asked')),
      remoteHead: async () => Promise.reject(new Error('not asked')),
      pullRemote: async () => Promise.reject(new Error('not asked')),
      adoptRemote: async () => Promise.reject(new Error('not asked'))
    };
    await expect(httpsGitTransport(git).push(root, request({ signal: controller.signal }))).rejects.toMatchObject({
      code: 'outcome-unknown'
    });
    expect(calls).toEqual([
      ['push', controller.signal],
      ['tip', controller.signal]
    ]);
  });

  it('does not look once the caller stopped the push, and never looks after a failure that moved nothing', async () => {
    const stopped = lostPush(async () => PINNED);
    const controller = new AbortController();
    controller.abort();
    await expect(httpsGitTransport(stopped.git).push(root, request({ signal: controller.signal }))).rejects.toMatchObject({
      code: 'outcome-unknown'
    });
    expect(stopped.looks).toEqual([]);
    const looks: unknown[] = [];
    const refused: RemoteGit = {
      push: async () => Promise.reject(new GitError('auth-rejected', 'no')),
      remoteTip: async () => (looks.push(1), PINNED),
      compareRemote: async () => Promise.reject(new Error('not asked')),
      remoteHead: async () => Promise.reject(new Error('not asked')),
      pullRemote: async () => Promise.reject(new Error('not asked')),
      adoptRemote: async () => Promise.reject(new Error('not asked'))
    };
    await expect(httpsGitTransport(refused).push(root, request())).rejects.toMatchObject({ code: 'auth-rejected' });
    expect(looks).toEqual([]);
  });

  it('asks for the credential only for the approved address, and refuses any other branch or address first', async () => {
    const asked: string[] = [];
    const git: RemoteGit = {
      push: async () => ({ previous: null, uploaded: true }),
      remoteTip: async () => null,
      compareRemote: async () => ({ relation: 'absent', tip: null, local: null }),
      remoteHead: async () => Promise.reject(new Error('not asked')),
      pullRemote: async () => Promise.reject(new Error('not asked')),
      adoptRemote: async () => Promise.reject(new Error('not asked'))
    };
    const t = httpsGitTransport(git);
    await t.push(root, request({ credentials: async (url) => (asked.push(url), null) }));
    expect(asked).toEqual(['https://git.example/site.git']);
    const record = async (url: string) => (asked.push(url), null);
    await expect(t.push(root, request({ endpoint: 'https://git.example/site.git/', credentials: record }))).rejects.toMatchObject({
      code: 'invalid'
    });
    for (const ref of ['refs/tags/main', 'main', 'refs/heads/a..b', 'refs/heads/a@{b}'])
      await expect(t.push(root, request({ ref: ref as PushRequest['ref'], credentials: record }))).rejects.toMatchObject({
        code: 'invalid'
      });
    await expect(t.push(root, request({ commit: 'HEAD' }))).rejects.toMatchObject({ code: 'invalid' });
    expect(asked).toHaveLength(1);
  });
});

describe('the publishing credential store (#1157)', () => {
  const ID = 'rb_0123456789abcdef01234567';
  const owner = () => ({ projectId: 'p_abc', dir: root, url: 'https://git.example/site.git', branch: 'siteorigin-publish' });

  it('gives a credential out only for the binding, project, folder, address and branch it was kept for, from a file only the user reads', async () => {
    const file = join(root, 'remote-credentials.json');
    const store = createRemoteCredentialStore(() => file);
    await store.set(ID, owner(), { username: ` ${USER} `, token: `${TOKEN}\n` });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await store.resolve(ID, owner())).toEqual({ username: USER, token: TOKEN });
    for (const other of [
      { projectId: 'p_other' },
      { dir: join(root, 'copy') },
      { url: 'https://git.example/other.git' },
      { branch: 'main' }
    ])
      expect(await store.resolve(ID, { ...owner(), ...other })).toBeNull();
    expect(await store.resolve('rb_ffffffffffffffffffffffff', owner())).toBeNull();
    expect(await store.values()).toEqual([TOKEN]);
    await expect(store.set(ID, owner(), { username: 'a:b', token: TOKEN })).rejects.toThrow();
    await expect(store.set(ID, { ...owner(), url: 'http://git.example/site.git' }, { username: USER, token: TOKEN })).rejects.toThrow();
    await expect(store.set(ID, { ...owner(), branch: 'refs/heads/main' }, { username: USER, token: TOKEN })).rejects.toThrow();
    await expect(store.set('p_abc', owner(), { username: USER, token: TOKEN })).rejects.toThrow();
    // The binding's address or branch changed on disk: disconnecting this project, in this folder, still lets it go.
    await store.forget(ID, { ...owner(), url: 'https://git.example/other.git', branch: 'main' });
    expect(await store.resolve(ID, owner())).toBeNull();
  });

  it('keeps both of two credentials saved at once, and forgets one only for its own project and folder', async () => {
    const file = join(root, 'remote-credentials.json');
    const store = createRemoteCredentialStore(() => file);
    const other = 'rb_ffffffffffffffffffffffff';
    await Promise.all([
      store.set(ID, owner(), { username: USER, token: TOKEN }),
      store.set(other, { ...owner(), projectId: 'p_two' }, { username: USER, token: `${TOKEN}2` })
    ]);
    expect((await store.values()).sort()).toEqual([TOKEN, `${TOKEN}2`]);
    // A copy of the folder elsewhere asks to forget the binding it carries: the original's stays.
    await store.forget(ID, { ...owner(), dir: join(root, 'copy') });
    expect(await store.resolve(ID, owner())).toEqual({ username: USER, token: TOKEN });
    await store.forget(ID, owner());
    expect(await store.resolve(ID, owner())).toBeNull();
    expect(await store.resolve(other, { ...owner(), projectId: 'p_two' })).not.toBeNull();
  });

  it('leaves a damaged file as it is rather than writing over every other credential', async () => {
    const file = join(root, 'remote-credentials.json');
    writeFileSync(file, '{"rb_0123456789abcdef01234567":{"token":1}}');
    const store = createRemoteCredentialStore(() => file);
    await expect(store.resolve(ID, owner())).rejects.toThrow(/damaged/);
    await expect(store.set(ID, owner(), { username: USER, token: TOKEN })).rejects.toThrow(/damaged/);
    await expect(store.values()).rejects.toThrow(/damaged/);
    expect(readFileSync(file, 'utf8')).toBe('{"rb_0123456789abcdef01234567":{"token":1}}');
  });

  it('takes a file with a malformed binding ID for a damaged one, and never reads a remote state through a link out of the project', async () => {
    const file = join(root, 'remote-credentials.json');
    writeFileSync(file, JSON.stringify({ not_a_binding: { ...owner(), username: USER, token: TOKEN } }));
    await expect(createRemoteCredentialStore(() => file).values()).rejects.toThrow(/damaged/);
    const project = join(root, 'project');
    const outside = join(root, 'outside');
    mkdirSync(project);
    mkdirSync(outside);
    const state = {
      binding: { id: ID, provider: 'https-git' as const, url: 'https://git.example/site.git', branch: 'siteorigin-publish', site: null },
      content: null,
      acknowledged: null,
      receipt: null
    };
    await writeRemoteState(outside, state);
    // A junction on Windows, which needs no administrator to make.
    symlinkSync(join(outside, '.siteorigin'), join(project, '.siteorigin'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(readRemoteState(project)).rejects.toThrow(/outside the project/);
    await expect(writeRemoteState(project, state)).rejects.toThrow(/outside the project/);
    await expect(writeRemoteState(project, null)).rejects.toThrow(/outside the project/);
    expect(await readRemoteState(outside)).toEqual(state);
  });
});
