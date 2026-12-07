/**
 * The owner's Contributors dialog, behind its IPC (#4344): EditorialService turning a project's links on, issuing one the
 * owner copies, seeing a browser claim it, reissuing it for a writer who moved browsers, trusting and revoking it, and
 * a moved project folder taking its contributions along only when the owner says so. Against the relay in Cloudflare's
 * local simulator, with the key store in a userData folder of the test's own.
 */
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { mailboxOrigin, mailboxPath, type MailboxRoute } from '@shared/editorial/mailbox';
import type { ContributorHost, ContributorsView, InviteDraft } from '@shared/editorial/management';
import { generateSigningKeyPair } from '@shared/editorial/signatures';
import { EditorialService, type EditorialHost } from '../../src/main/controller/editorial';
import type { ProjectSession } from '../../src/main/project/session';
import { claimFor, lookupIdOf, relayTransport } from './mailbox-fixtures';
import { ORIGIN, randomAddress, startRelay, type Relay } from './relay-harness';

let relay: Relay;
beforeAll(async () => {
  relay = await startRelay();
});
afterAll(() => relay?.dispose());

let root: string;
let service: EditorialService;
let target: ContributorHost | null;
const open = new Set<ProjectSession>();
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'so-contributors-'));
  mkdirSync(join(root, 'userData'));
  target = null;
  open.clear();
  service = new EditorialService(host());
});
afterEach(async () => {
  await service.closed();
  rmSync(root, { recursive: true, force: true });
});

function host(): EditorialHost {
  const never = async (): Promise<never> => {
    throw new Error('Not in this test.');
  };
  return {
    userData: () => join(root, 'userData'),
    stillOpen: (s) => open.has(s),
    aiBusy: () => false,
    importImage: never,
    importPicture: never,
    serialImport: (fn) => fn(),
    baseline: async () => ({ reason: 'Not in this test.' }),
    publishEditorial: never,
    relay: async () => ({ ok: true, url: ORIGIN, source: 'env' }),
    publishTarget: async () => target,
    transport: relayTransport(relay),
    log: () => {}
  };
}

/** A site with a collection of stories, and an author to credit. */
function site(): ProjectState {
  return applyOperations(createStarterState('blank', 'Harbour', false), [
    { type: 'author.create', authorId: 'au_ana1', name: 'Ana Diaz' } as EditOperation,
    { type: 'collection.create', collectionId: 'stories', name: 'Stories', route: '/stories/' } as EditOperation
  ]).state;
}

/** The project in the folder `name`, open as a session would be. */
function session(name: string, state = site(), readOnly: { reason: string } | null = null): ProjectSession {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'siteorigin.project.json'), JSON.stringify({ projectId: state.manifest.projectId, name: 'Harbour' }));
  const s = { state, dir, readOnly } as unknown as ProjectSession;
  open.add(s);
  return s;
}

const draft = (over: Partial<InviteDraft> = {}): InviteDraft => ({
  name: 'Sam Rivers',
  role: 'contributor',
  authorId: 'au_ana1',
  days: 7,
  allowAttachments: true,
  targets: [{ kind: 'collection', collectionId: 'stories' }],
  instructions: '',
  trust: { autoAccept: false, autoDeploy: null },
  ...over
});

async function until(check: () => Promise<boolean> | boolean, ms = 10_000): Promise<void> {
  for (const end = Date.now() + ms; !(await check()); await new Promise((r) => setTimeout(r, 50)))
    if (Date.now() > end) throw new Error('Timed out.');
}

async function bound(s: ProjectSession, refresh = true) {
  const view = await service.view(s, refresh);
  if (view.state !== 'bound') throw new Error(`Not bound: ${view.state}`);
  return view;
}

/** A writer's browser opening the link `url`: what the relay answers its claim. */
async function claim(url: string): Promise<number> {
  const fragment = url.slice(url.indexOf('#') + 1);
  const mailboxId = new URL(url).pathname.split('/').filter(Boolean).pop()!;
  const post = (route: MailboxRoute, body: unknown) =>
    relay.fetch(`${mailboxOrigin(ORIGIN)}${mailboxPath(mailboxId, route)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': randomAddress() },
      body: JSON.stringify(body)
    });
  const challenge = await post('invites/challenge', { lookupId: await lookupIdOf(fragment, mailboxId) });
  if (challenge.status !== 200) return challenge.status;
  return (await post('invites/claim', await claimFor(fragment, await challenge.json(), await generateSigningKeyPair()))).status;
}

/** The link `copyLink` puts on the clipboard. */
async function copied(s: ProjectSession, ref: { grantId: string; generation: number }): Promise<string> {
  return service.copyLink(s, ref);
}

describe('a project’s contributor links', () => {
  it('turns them on, issues one the owner copies, sees a browser claim it, and gives the writer a fresh one', async () => {
    const s = session('site');
    const off = await service.view(s, true);
    expect(off).toEqual({ state: 'unenrolled', relay: { ok: true, url: ORIGIN } });
    // Nothing can be issued before.
    await expect(service.issue(s, draft())).rejects.toThrow('does not receive');

    await service.enable(s);
    await until(async () => (await bound(s, false)).provisioned);
    const ref = await service.issue(s, draft());
    expect(ref.generation).toBe(1);

    let view = await bound(s);
    expect(view.links).toHaveLength(1);
    expect(view.links[0]).toMatchObject({
      grantId: ref.grantId,
      name: 'Sam Rivers',
      role: 'contributor',
      authorId: 'au_ana1',
      allowAttachments: true,
      state: 'unclaimed',
      copyable: true,
      checked: true,
      assignments: [{ target: 'entry', mode: 'create', title: 'Write a new entry for Stories' }]
    });
    expect(view.room).toBe(31);
    const url = await copied(s, ref);
    expect(url.startsWith(`${mailboxOrigin(ORIGIN)}/`)).toBe(true);
    expect(url).toContain('#');

    // A browser claims it: the owner sees so on the next look, and the link can no longer be copied.
    expect(await claim(url)).toBe(201);
    view = await bound(s);
    expect(view.links[0]).toMatchObject({ state: 'claimed', copyable: false });
    await expect(copied(s, ref)).rejects.toThrow('can no longer be copied');
    // A second browser cannot claim it.
    expect(await claim(url)).not.toBe(201);

    // The writer moved browsers: a fresh link, the same assignment, under the next generation.
    const next = await service.reissue(s, ref);
    expect(next).toEqual({ grantId: ref.grantId, generation: 2 });
    view = await bound(s);
    expect(view.links).toHaveLength(1);
    expect(view.links[0]).toMatchObject({ generation: 2, state: 'unclaimed', copyable: true });
    expect(view.links[0].assignments.map((x) => x.title)).toEqual(['Write a new entry for Stories']);
    const fresh = await copied(s, next);
    expect(fresh).not.toBe(url);
    // A change made to the link as it was before is refused, and leaves the fresh one as it is.
    await expect(service.revoke(s, ref)).rejects.toThrow('reissued');
    await expect(service.reissue(s, ref)).rejects.toThrow('reissued');
    await expect(service.setTrust(s, ref, { autoAccept: false, autoDeploy: null })).rejects.toThrow('reissued');
    expect(await copied(s, next)).toBe(fresh);
    expect(await claim(fresh)).toBe(201);
    expect((await bound(s)).links[0]).toMatchObject({ state: 'claimed', revokePending: false });
  });

  it('revokes a link at once, and tells the relay', async () => {
    const s = session('site');
    await service.enable(s);
    const ref = await service.issue(s, draft());
    await service.revoke(s, ref);
    let view = await bound(s, false);
    expect(view.links[0]).toMatchObject({ state: 'revoked', copyable: false });
    await expect(copied(s, ref)).rejects.toThrow('can no longer be copied');
    await until(async () => !(await bound(s, false)).links[0].revokePending);
    view = await bound(s);
    expect(view.links[0]).toMatchObject({ state: 'revoked', checked: true });
  });

  it('keeps Auto-accept from a Contributor, and Auto-deploy to the very host the project publishes to', async () => {
    const s = session('site');
    await service.enable(s);
    await expect(service.issue(s, draft({ trust: { autoAccept: true, autoDeploy: null } }))).rejects.toThrow('always reviewed');
    const contributor = await service.issue(s, draft());
    await expect(service.setTrust(s, contributor, { autoAccept: true, autoDeploy: null })).rejects.toThrow('always reviewed');

    // No host yet: Auto-deploy is refused.
    await expect(service.issue(s, draft({ role: 'author', trust: { autoAccept: true, autoDeploy: 'b_site1' } }))).rejects.toThrow(
      'has changed'
    );
    target = { bindingId: 'b_site1', label: 'harbour on Vercel' };
    const author = await service.issue(s, draft({ name: 'Ana', role: 'author', trust: { autoAccept: true, autoDeploy: 'b_site1' } }));
    const shown = () => bound(s, false).then((v) => v.links.find((l) => l.grantId === author.grantId)!);
    expect((await shown()).policy).toEqual({ autoAccept: true, autoDeploy: 'b_site1' });
    expect((await bound(s, false)).host).toEqual(target);

    // The project now publishes elsewhere: Auto-deploy there must be turned on again.
    target = { bindingId: 'b_site2', label: 'harbour on Netlify' };
    await expect(service.setTrust(s, author, { autoAccept: true, autoDeploy: 'b_site1' })).rejects.toThrow('has changed');
    await service.setTrust(s, author, { autoAccept: true, autoDeploy: 'b_site2' });
    expect((await shown()).policy).toEqual({ autoAccept: true, autoDeploy: 'b_site2' });

    // A fresh link may be in someone else's hands: its work is reviewed again until the owner says otherwise.
    const next = await service.reissue(s, author);
    expect((await bound(s, false)).links.find((l) => l.grantId === author.grantId)).toMatchObject({
      generation: next.generation,
      policy: { autoAccept: false, autoDeploy: null }
    });
  });

  it('receives a moved project’s contributions only once the owner says so, and refuses a read-only project', async () => {
    const before = session('site');
    await service.enable(before);
    const ref = await service.issue(before, draft());
    await service.closed();
    open.delete(before);

    renameSync(join(root, 'site'), join(root, 'moved'));
    const s = { state: before.state, dir: join(root, 'moved'), readOnly: null } as unknown as ProjectSession;
    open.add(s);
    await service.opened(s);
    const paused: ContributorsView = await service.view(s, true);
    expect(paused).toEqual({ state: 'moved', boundDir: expect.stringContaining('site') });
    await expect(service.issue(s, draft())).rejects.toThrow('does not receive');

    await service.rebind(s);
    const view = await bound(s);
    expect(view.links.map((l) => l.grantId)).toEqual([ref.grantId]);
    // Its secret stayed with the opening it was made in: a fresh link is the way to send it again.
    expect(view.links[0].copyable).toBe(false);

    const locked = session('locked', site(), { reason: 'This project is open read-only.' });
    expect(await service.view(locked, false)).toEqual({ state: 'read-only', reason: 'This project is open read-only.' });
    await expect(service.enable(locked)).rejects.toThrow('read-only');
  });
});
