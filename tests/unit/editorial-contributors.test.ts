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
import { mailboxOrigin, mailboxPath, type ClaimChallenge, type MailboxRoute } from '@shared/editorial/mailbox';
import type { ContributorHost, ContributorsView, InviteDraft } from '@shared/editorial/management';
import { MAX_GRANTS } from '@shared/editorial/limits';
import { generateSigningKeyPair } from '@shared/editorial/signatures';
import { EditorialService, type EditorialHost } from '../../src/main/controller/editorial';
import type { MailboxTransport } from '../../src/main/editorial/mailbox-client';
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
    transport: transport(),
    log: () => {}
  };
}

/**
 * What the test does to the owner's requests on their way: holds revocations until it lets them go, refuses
 * registrations, and rewrites what `grants/status` answers.
 */
const gate: {
  revokes: Promise<void> | null;
  refuseRegistrations: boolean;
  statusDown: boolean;
  statuses: ((grants: Array<Record<string, unknown>>) => Array<Record<string, unknown>>) | null;
} = { revokes: null, refuseRegistrations: false, statusDown: false, statuses: null };
beforeEach(() => {
  gate.revokes = null;
  gate.refuseRegistrations = false;
  gate.statusDown = false;
  gate.statuses = null;
});

function transport(): MailboxTransport {
  const base = relayTransport(relay);
  return {
    ...base,
    async fetch(url, init) {
      const path = new URL(url).pathname;
      if (path.endsWith('/grants/revoke') && gate.revokes) await gate.revokes;
      if (path.endsWith('/grants/status') && gate.statusDown) return new Response('Bad gateway', { status: 502 });
      if (path.endsWith('/grants/register') && gate.refuseRegistrations)
        return new Response(JSON.stringify({ error: 'bad_request' }), { status: 400, headers: { 'content-type': 'application/json' } });
      const response = await base.fetch(url, init);
      if (!path.endsWith('/grants/status') || !gate.statuses || response.status !== 200) return response;
      const body = JSON.parse(await response.text()) as { grants: Array<Record<string, unknown>> };
      return new Response(JSON.stringify({ grants: gate.statuses(body.grants) }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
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
  return (await post('invites/claim', await claimFor(fragment, (await challenge.json()) as ClaimChallenge, await generateSigningKeyPair())))
    .status;
}

/** Whether the relay still lets a browser open the link `url`: what it answers the claim's first step. */
async function opens(url: string): Promise<number> {
  const fragment = url.slice(url.indexOf('#') + 1);
  const mailboxId = new URL(url).pathname.split('/').filter(Boolean).pop()!;
  const answer = await relay.fetch(`${mailboxOrigin(ORIGIN)}${mailboxPath(mailboxId, 'invites/challenge')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': randomAddress() },
    body: JSON.stringify({ lookupId: await lookupIdOf(fragment, mailboxId) })
  });
  return answer.status;
}

/** The link `copyLink` puts on the clipboard. */
async function copied(s: ProjectSession, ref: { grantId: string; generation: number }): Promise<string> {
  return service.copyLink(s, ref);
}

describe('a project’s contributor links', { timeout: 60_000 }, () => {
  it('turns them on, issues one the owner copies, sees a browser claim it, and gives the writer a fresh one', async () => {
    const s = session('site');
    const off = await service.view(s, true);
    expect(off).toEqual({ state: 'unenrolled', relay: { ok: true, url: ORIGIN } });
    // Nothing can be issued before.
    await expect(service.issue(s, draft())).rejects.toThrow('does not receive');

    await service.enable(s);
    await until(async () => (await bound(s, false)).provisioned);
    const before = service.fence.epoch;
    const ref = await service.issue(s, draft());
    expect(ref.generation).toBe(1);
    expect(service.fence.epoch).toBe(before);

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
    // Copied only on the relay's word now: never while it cannot be asked, nor when it holds no such link.
    gate.statusDown = true;
    await expect(copied(s, ref)).rejects.toThrow('could not be reached');
    gate.statusDown = false;
    const url = await copied(s, ref);
    expect(url.startsWith(`${mailboxOrigin(ORIGIN)}/`)).toBe(true);
    expect(url).toContain('#');

    // A browser claims it: Copy asks the relay, so it is refused at once, before the dialog has looked again.
    expect(await claim(url)).toBe(201);
    await expect(copied(s, ref)).rejects.toThrow('can no longer be copied');
    view = await bound(s);
    expect(view.links[0]).toMatchObject({ state: 'claimed', copyable: false });
    // A second browser cannot claim it.
    expect(await claim(url)).not.toBe(201);

    // The writer moved browsers: a fresh link, the same assignment, under the next generation. Only a replaced
    // generation's trust changes for approvals under way: a new link's issue moves nothing.
    const epoch = service.fence.epoch;
    const next = await service.reissue(s, ref);
    expect(service.fence.epoch).toBeGreaterThan(epoch);
    expect(next).toEqual({ grantId: ref.grantId, generation: 2 });
    view = await bound(s);
    expect(view.links).toHaveLength(1);
    expect(view.links[0]).toMatchObject({ generation: 2, state: 'unclaimed', copyable: true });
    expect(view.links[0].assignments.map((x) => x.title)).toEqual(['Write a new entry for Stories']);
    const fresh = await copied(s, next);
    expect(fresh).not.toBe(url);
    // A change made to the link as it was before is refused, and leaves the fresh one as it is.
    await expect(service.revoke(s, ref)).rejects.toThrow('reissued');
    await expect(service.reissue(s, ref)).rejects.toThrow('That link has been reissued or removed since. Look at it again.');
    await expect(service.setTrust(s, ref, { autoAccept: false, autoDeploy: null })).rejects.toThrow(
      'That link has been reissued or removed since. Look at it again.'
    );
    expect(await copied(s, next)).toBe(fresh);
    expect(await claim(fresh)).toBe(201);
    expect((await bound(s)).links[0]).toMatchObject({ state: 'claimed', revokePending: false });
  });

  it('revokes a link at once, says so until the relay is told, and the relay then stops it', async () => {
    const s = session('site');
    await service.enable(s);
    const ref = await service.issue(s, draft());
    const url = await copied(s, ref);
    // A link the relay no longer holds is never copied again, whatever it says after.
    const gone = await service.issue(s, draft({ name: 'Lee' }));
    gate.statuses = () => [];
    await expect(copied(s, gone)).rejects.toThrow('can no longer be copied');
    gate.statuses = null;
    await expect(copied(s, gone)).rejects.toThrow('can no longer be copied');
    let release = () => {};
    gate.revokes = new Promise((r) => (release = r));
    await service.revoke(s, ref);
    // Taken nothing from at once, and never copied again; the relay, not told yet, still serves it.
    const view = await bound(s, false);
    expect(view.links[0]).toMatchObject({ state: 'revoked', revokePending: true, copyable: false });
    await expect(copied(s, ref)).rejects.toThrow('can no longer be copied');
    expect(await opens(url)).toBe(200);

    release();
    gate.revokes = null;
    await until(async () => !(await bound(s, false)).links[0].revokePending);
    // A revocation the relay has at once is waited for: the dialog shows it ended there too as Revoke returns.
    const other = await service.issue(s, draft({ name: 'Jo' }));
    gate.revokes = new Promise((r) => setTimeout(r, 300));
    await service.revoke(s, other);
    gate.revokes = null;
    expect((await bound(s, false)).links.find((l) => l.grantId === other.grantId)).toMatchObject({ revokePending: false });
    expect((await bound(s)).links[0]).toMatchObject({ state: 'revoked', checked: true });
    expect(await opens(url)).not.toBe(200);
    // Ended and the relay told: the writer can be given a fresh link.
    const next = await service.reissue(s, ref);
    expect((await bound(s)).links[0]).toMatchObject({ generation: next.generation, state: 'unclaimed', copyable: true });
  });

  it('makes room for a new link from those that ended, and only once one is made', async () => {
    const s = session('site');
    await service.enable(s);
    await until(async () => (await bound(s, false)).provisioned);
    const refs = [];
    for (let i = 0; i < MAX_GRANTS; i++) refs.push(await service.issue(s, draft({ name: `Writer ${i}` })));
    expect((await bound(s, false)).room).toBe(0);
    await expect(service.issue(s, draft({ name: 'One more' }))).rejects.toThrow(`as many working links as it can keep (${MAX_GRANTS})`);
    await service.revoke(s, refs[3]);
    await until(async () => (await bound(s, false)).room === 1);
    // Refused for its own reasons: the ended link stays listed.
    await expect(
      service.issue(s, draft({ name: 'One more', role: 'author', trust: { autoAccept: true, autoDeploy: 'b_x' } }))
    ).rejects.toThrow('has changed');
    expect((await bound(s, false)).links.map((l) => l.name)).toContain('Writer 3');
    // Made: the ended one goes in its place, and no other.
    await service.issue(s, draft({ name: 'One more' }));
    const names = (await bound(s, false)).links.map((l) => l.name);
    expect(names).toHaveLength(MAX_GRANTS);
    expect(names).not.toContain('Writer 3');
    expect(names).toContain('One more');
  });

  it('gives a fresh link for a revoked one only once the relay says it has ended, before the relay has the revocation', async () => {
    const s = session('site');
    await service.enable(s);
    const ref = await service.issue(s, draft());
    let release = () => {};
    gate.revokes = new Promise((r) => (release = r));
    await service.revoke(s, ref);
    expect((await bound(s, false)).links[0]).toMatchObject({ state: 'revoked', revokePending: true });
    await expect(service.reissue(s, ref)).rejects.toThrow('has not been told of that link’s revocation yet');
    // A day to be opened in that has passed, said while it was unclaimed, is not enough: it may have been claimed since.
    gate.statuses = (rows) => rows.map((r) => ({ ...r, expiresAt: Date.now() - 1 }));
    expect((await bound(s)).links[0]).toMatchObject({ state: 'revoked', revokePending: true });
    await expect(service.reissue(s, ref)).rejects.toThrow('has not been told of that link’s revocation yet');
    // Ended at the relay: nothing can take it up now, so the dialog offers a fresh link, and making one is not refused
    // on the link's own, later deadline.
    gate.statuses = (rows) => rows.map((r) => ({ ...r, state: 'expired', expiresAt: Date.now() - 1 }));
    expect((await bound(s)).links[0]).toMatchObject({ state: 'revoked', revokePending: false });
    await expect(service.reissue(s, ref)).resolves.toMatchObject({ grantId: ref.grantId, generation: ref.generation + 1 });
    gate.statuses = null;
    release();
  });

  it('gives a fresh link for one revoked before the relay ever registered it', async () => {
    const s = session('site');
    await service.enable(s);
    await until(async () => (await bound(s, false)).provisioned);
    gate.refuseRegistrations = true;
    const ref = await service.issue(s, draft());
    expect((await bound(s, false)).links[0]).toMatchObject({ state: 'pending', copyable: false });
    await expect(copied(s, ref)).rejects.toThrow('still waiting for the relay');
    await expect(service.reissue(s, ref)).rejects.toThrow('still waiting for the relay');

    await service.revoke(s, ref);
    expect((await bound(s, false)).links[0]).toMatchObject({ state: 'revoked', revokePending: false });
    gate.refuseRegistrations = false;
    const next = await service.reissue(s, ref);
    expect((await bound(s)).links[0]).toMatchObject({ generation: next.generation, state: 'unclaimed', copyable: true });
    expect(await claim(await copied(s, next))).toBe(201);
  });

  it('leaves the open project’s intake running when a late call names a project that closed', async () => {
    const s = session('site');
    await service.enable(s);
    const gone = session('other');
    open.delete(gone);
    await service.opened(gone);
    // Still the one running: a link is issued and registered as before.
    const ref = await service.issue(s, draft());
    expect((await bound(s)).links.find((l) => l.grantId === ref.grantId)).toMatchObject({ state: 'unclaimed', copyable: true });
  });

  it('keeps Auto-accept from a Contributor, and Auto-deploy to the very host the project publishes to', async () => {
    const s = session('site');
    await service.enable(s);
    await expect(service.issue(s, draft({ trust: { autoAccept: true, autoDeploy: null } }))).rejects.toThrow('always reviewed');
    expect((await bound(s, false)).links).toHaveLength(0);
    const contributor = await service.issue(s, draft());
    const policyOf = async (ref: { grantId: string }) => (await bound(s, false)).links.find((l) => l.grantId === ref.grantId)!.policy;
    await expect(service.setTrust(s, contributor, { autoAccept: true, autoDeploy: null })).rejects.toThrow('always reviewed');
    expect(await policyOf(contributor)).toEqual({ autoAccept: false, autoDeploy: null });

    // No host yet: Auto-deploy is refused. Nor is it ever without Auto-accept.
    await expect(service.issue(s, draft({ role: 'author', trust: { autoAccept: true, autoDeploy: 'b_site1' } }))).rejects.toThrow(
      'has changed'
    );
    expect((await bound(s, false)).links).toHaveLength(1);
    target = { bindingId: 'b_site1', label: 'harbour on Vercel' };
    const author = await service.issue(s, draft({ name: 'Ana', role: 'author', trust: { autoAccept: true, autoDeploy: 'b_site1' } }));
    const shown = () => bound(s, false).then((v) => v.links.find((l) => l.grantId === author.grantId)!);
    expect((await shown()).policy).toEqual({ autoAccept: true, autoDeploy: 'b_site1' });
    expect((await bound(s, false)).host).toEqual(target);

    await expect(service.setTrust(s, author, { autoAccept: false, autoDeploy: 'b_site1' })).rejects.toThrow('needs Auto-accept');
    expect((await shown()).policy).toEqual({ autoAccept: true, autoDeploy: 'b_site1' });

    // The project now publishes elsewhere: Auto-deploy there must be turned on again.
    target = { bindingId: 'b_site2', label: 'harbour on Netlify' };
    await expect(service.setTrust(s, author, { autoAccept: true, autoDeploy: 'b_site1' })).rejects.toThrow('has changed');
    expect((await shown()).policy).toEqual({ autoAccept: true, autoDeploy: 'b_site1' });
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
    expect((await bound(before)).links[0].copyable).toBe(true);
    await service.closed();
    open.delete(before);

    renameSync(join(root, 'site'), join(root, 'moved'));
    const s = { state: before.state, dir: join(root, 'moved'), readOnly: null } as unknown as ProjectSession;
    open.add(s);
    await service.opened(s);
    const paused: ContributorsView = await service.view(s, true);
    expect(paused).toEqual({ state: 'moved', boundDir: expect.stringMatching(/[\\/]site$/) });
    await expect(service.issue(s, draft())).rejects.toThrow('does not receive');

    await service.rebind(s);
    const view = await bound(s);
    expect(view.links.map((l) => l.grantId)).toEqual([ref.grantId]);
    // Its secret stayed with the opening it was made in: a fresh link is the way to send it again.
    expect(view.links[0]).toMatchObject({ state: 'unclaimed', copyable: false });
    // Intake runs here now: a new link is registered and claimed.
    const more = await service.issue(s, draft({ name: 'Jo' }));
    expect(await claim(await copied(s, more))).toBe(201);
    expect((await bound(s)).links.find((l) => l.grantId === more.grantId)).toMatchObject({ state: 'claimed' });

    const locked = session('locked', site(), { reason: 'This project is open read-only.' });
    expect(await service.view(locked, false)).toEqual({ state: 'read-only', reason: 'This project is open read-only.' });
    await expect(service.enable(locked)).rejects.toThrow('read-only');
  });
});
