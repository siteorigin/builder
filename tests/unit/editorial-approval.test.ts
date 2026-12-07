/**
 * Approving contributors' submissions unattended (#4341): whose trust covers which submission, the fence a revocation
 * or a change of trust stops a save at, what must hold for the site to be deployed with it, and the records that make
 * an approval safe across a restart.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { considerUnattended, TrustFence, unattendedTrust, type ApprovalDeps } from '../../src/main/editorial/approval';
import { deployBaseline, samePrint } from '../../src/main/editorial/deploy';
import { stageSubmission } from '../../src/main/editorial/intake';
import {
  createEditorialKeyStore,
  newOwnerKeys,
  NO_TRUST,
  type EditorialKeyStore,
  type StoredGrant,
  type TrustPolicy
} from '../../src/main/editorial/keys';
import { sanitizeContributorPicture } from '../../src/main/editorial/picture';
import { createEditorialStaging, signDelivery, type EditorialStaging } from '../../src/main/editorial/staging';
import type { WebsitePrint } from '../../src/main/later-edits';
import type { PublishRecord } from '../../src/main/publish-status';
import { createInvitation } from '../../src/shared/editorial/bootstrap';
import { openSubmission, submissionDigest } from '../../src/shared/editorial/envelope';
import { mailboxIdForKeys } from '../../src/shared/editorial/mailbox';
import { makeWorld, type World } from './editorial-fixtures';
import { writerSubmission } from './mailbox-fixtures';

const DAY = 24 * 60 * 60_000;
const TRUSTED: TrustPolicy = { autoAccept: true, autoDeploy: null };

/** A grant as the owner keeps it, of `role`, with these assignments, the owner's trust in it as given. */
function grant(
  grantId: string,
  role: 'contributor' | 'author' | 'editor',
  assignments: Array<{ assignmentId: string; reviewers: Array<{ grantId: string; generation: number }> }>,
  policy: TrustPolicy = NO_TRUST,
  extra: Partial<StoredGrant> = {}
): StoredGrant {
  return {
    registration: {
      header: {
        grant: {
          grantId,
          generation: 1,
          role,
          expiresAt: Date.now() + 30 * DAY,
          assignments: assignments.map((a) => ({
            assignmentId: a.assignmentId,
            reviewers: a.reviewers.map((r) => ({ kind: 'grant', ...r, keyId: 'k' }))
          }))
        }
      }
    },
    briefs: [],
    deviceKey: null,
    claimedBefore: null,
    revoked: false,
    policy,
    ...extra
  } as unknown as StoredGrant;
}

describe('whose trust an unattended approval rests on', () => {
  const now = Date.now();
  const assignment = [{ assignmentId: 'as1', reviewers: [{ grantId: 'ed', generation: 1 }] }];
  const editor = (policy = TRUSTED, extra: Partial<StoredGrant> = {}) => grant('ed', 'editor', [], policy, extra);
  const accept = (by = editor(), decision: 'accept' | 'reject' | 'request-changes' = 'accept') => ({
    editor: by,
    decisionId: 'd1',
    body: { v: 1 as const, decision }
  });

  it('is an Author’s or an Editor’s own, for an assignment it holds, when the owner turned Auto-accept on', () => {
    const author = grant('au', 'author', assignment, TRUSTED);
    expect(unattendedTrust(author, 'as1', [], now)).toEqual({ grant: author, decisionId: null });
    const ownEditor = grant('e2', 'editor', assignment, TRUSTED);
    expect(unattendedTrust(ownEditor, 'as1', [], now)?.grant).toBe(ownEditor);
    // Off, another assignment, revoked, or lapsing: the owner looks.
    expect(unattendedTrust(grant('au', 'author', assignment), 'as1', [], now)).toBeNull();
    expect(unattendedTrust(author, 'as2', [], now)).toBeNull();
    expect(unattendedTrust({ ...author, revoked: true }, 'as1', [], now)).toBeNull();
    expect(unattendedTrust({ ...author, claimedBefore: now - 30 * DAY + 30_000 }, 'as1', [], now)).toBeNull();
  });

  it('is never a Contributor’s own, but may be an acceptance by the Editor the owner named for its assignment', () => {
    const contributor = grant('co', 'contributor', assignment, TRUSTED);
    expect(unattendedTrust(contributor, 'as1', [], now)).toBeNull();
    const ed = editor();
    expect(unattendedTrust(contributor, 'as1', [accept(ed)], now)).toEqual({ grant: ed, decisionId: 'd1' });
    // Not an acceptance, an Editor the assignment does not name, one the owner does not trust, or one revoked.
    expect(unattendedTrust(contributor, 'as1', [accept(ed, 'request-changes')], now)).toBeNull();
    expect(unattendedTrust(contributor, 'as1', [accept(grant('other', 'editor', [], TRUSTED))], now)).toBeNull();
    expect(unattendedTrust(contributor, 'as1', [accept(editor(NO_TRUST))], now)).toBeNull();
    expect(unattendedTrust(contributor, 'as1', [accept(editor(TRUSTED, { revoked: true }))], now)).toBeNull();
    // The Editor's last word is the one that counts.
    expect(unattendedTrust(contributor, 'as1', [accept(ed), { ...accept(ed, 'reject'), decisionId: 'd2' }], now)).toBeNull();
    // A writer revoked since is never approved, whoever accepted.
    expect(unattendedTrust({ ...contributor, revoked: true }, 'as1', [accept(ed)], now)).toBeNull();
  });
});

describe('the trust fence', () => {
  it('stops an approval when a grant it rests on is revoked, the owner’s trust changes, or its time runs out', () => {
    const fence = new TrustFence();
    const later = performance.now() + 60_000;
    const epoch = fence.epoch;
    expect(fence.holds(['a', 'b'], epoch, later)).toBe(true);
    fence.revoke('b');
    expect(fence.holds(['a', 'b'], epoch, later)).toBe(false);
    expect(fence.holds(['a'], fence.epoch, later)).toBe(true);
    expect(fence.holds(['b'], fence.epoch, later)).toBe(false);
    const before = fence.epoch;
    fence.changed();
    expect(fence.holds(['a'], before, later)).toBe(false);
    expect(fence.holds(['a'], fence.epoch, performance.now() - 1)).toBe(false);
  });
});

describe('the baseline an unattended deploy replaces', () => {
  const print: WebsitePrint = { 'page:home': { h: 'a', n: 'Home' }, 'site:settings': { h: 'b' } };
  const record = (extra: Partial<PublishRecord> = {}): PublishRecord => ({
    bindingId: 'b1',
    dir: '/site',
    publishedAt: new Date().toISOString(),
    url: 'https://example.com',
    delivery: 'dep_1',
    print,
    authored: 'hand',
    ...extra
  });
  const input = (extra: Partial<Parameters<typeof deployBaseline>[0]> = {}) => ({
    record: record(),
    bindingId: 'b1',
    bound: { bindingId: 'b1', last: { delivery: 'dep_1' } },
    dir: '/site',
    print,
    authored: 'hand',
    ...extra
  });

  it('is the last publish to the bound target, when the project is exactly what it published', () => {
    expect(deployBaseline(input())).toEqual({ baseline: 'dep_1', authored: 'hand' });
  });

  it('is none while anything else is waiting to be published, or the last publish is not one to stand on', () => {
    const cases: Array<Partial<Parameters<typeof deployBaseline>[0]>> = [
      { print: { ...print, 'page:about': { h: 'c' } } },
      { print: { 'page:home': { h: 'z' }, 'site:settings': { h: 'b' } } },
      { authored: 'edited' },
      { authored: null },
      { record: undefined },
      { record: record({ unconfirmed: true }) },
      { record: record({ bindingId: 'b2' }) },
      { record: record({ dir: '/copy' }) },
      { bound: null },
      { bound: { bindingId: 'b2', last: null } },
      { bound: { bindingId: 'b1', last: { delivery: 'dep_2' } } },
      { bound: { bindingId: 'b1', last: { delivery: 'dep_1' }, checkFailed: 'failed' } }
    ];
    for (const c of cases) expect(deployBaseline(input(c)), JSON.stringify(c)).toHaveProperty('reason');
  });

  it('compares prints part for part, an image added or gone included', () => {
    expect(samePrint(print, { ...print })).toBe(true);
    expect(samePrint(print, { ...print, 'asset:x': { h: 'x' } })).toBe(false);
    expect(samePrint({ ...print, 'asset:x': { h: 'x' } }, print)).toBe(false);
  });
});

describe('an unattended approval', () => {
  let root: string;
  let keys: EditorialKeyStore;
  let staging: EditorialStaging;
  let world: World;
  const copy = () => ({ projectId: 'p_site', dir: join(root, 'site') });
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'so-editorial-approval-'));
    mkdirSync(join(root, 'userData'));
    mkdirSync(join(root, 'site'));
    writeFileSync(join(root, 'site', 'siteorigin.project.json'), JSON.stringify({ projectId: 'p_site' }));
    keys = createEditorialKeyStore(() => join(root, 'userData', 'editorial-keys.json'));
    staging = createEditorialStaging(copy().dir);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** A world whose owner is the key store's, its writer an Author the owner trusts as `policy`, with one submission received. */
  async function received(policy: TrustPolicy) {
    const ownerKeys = await newOwnerKeys();
    const mailboxId = await mailboxIdForKeys({ encryptionKey: ownerKeys.encryption.publicKey, signingKey: ownerKeys.signing.publicKey });
    await keys.enroll(copy(), { mailboxId, relay: 'https://siteorigin.link', owner: ownerKeys });
    const a = (await keys.authority(copy()))!;
    world = await makeWorld({ now: Date.now(), certified: true, writerRole: 'author', owner: a.owner });
    const registration = (await createInvitation(world.writer.invitation, world.owner.signing)).registration;
    await keys.putGrant(copy(), {
      registration,
      briefs: [world.brief],
      deviceKey: world.writer.device.publicKey,
      claimedBefore: Date.now(),
      revoked: false,
      policy
    });
    const sealed = await writerSubmission(world, Date.now());
    const opened = await openSubmission(
      { envelope: sealed.envelope, body: sealed.body, attachments: [] },
      {
        mailboxId,
        grant: world.writer.scope,
        deviceKey: world.writer.device.publicKey,
        ownerKeyId: a.owner.encryptionKeyId,
        brief: world.brief
      },
      world.owner.reader
    );
    if (!opened.ok) throw new Error(opened.problem);
    const digest = await submissionDigest(sealed.envelope);
    const staged = await stageSubmission(
      { keys, spoolRoot: join(root, 'userData', 'spool'), sanitize: sanitizeContributorPicture },
      copy(),
      { context: sealed.envelope.context, payloadDigest: digest, brief: world.brief, body: opened.value.body, attachments: [] }
    );
    if (staged.status !== 'stored') throw new Error(staged.status);
    const ref = { mailboxId, submissionId: sealed.envelope.context.submissionId };
    await staging.putDelivery(
      await signDelivery(a.owner.signing, {
        mailboxId,
        relay: { kind: 'submission', messageId: ref.submissionId, digest, seq: 1, acceptedAt: Date.now() },
        submissionId: ref.submissionId,
        envelope: sealed.envelope,
        signer: null,
        staged: (await staging.stagedFiles(staged.receipt))!,
        review: null,
        at: Date.now()
      })
    );
    return { ref, digest };
  }

  const deps = (extra: Partial<ApprovalDeps> = {}): ApprovalDeps & { calls: string[] } => {
    const calls: string[] = [];
    return {
      calls,
      copy: copy(),
      keys,
      staging,
      fence: new TrustFence(),
      approveEntry: vi.fn(async (ref) => {
        calls.push(`entry ${ref.submissionId}`);
        return {
          status: 'updated' as const,
          target: { kind: 'entry' as const, collectionId: 'c', entryId: 'e', mode: 'update' as const },
          revision: 7,
          drift: []
        };
      }),
      approvePage: vi.fn(async () => ({ status: 'refused' as const, reason: 'not a page' })),
      baseline: vi.fn(async () => ({ baseline: 'dep_1', authored: 'hand' })),
      deploy: vi.fn(async () => ({ result: 'deployed' as const, deployId: 'dep_2' })),
      replied: () => calls.push('replied'),
      ...extra
    };
  };

  it('lands a trusted Author’s submission, records it, replies to the writer and deploys it where allowed', async () => {
    const { ref } = await received({ autoAccept: true, autoDeploy: { bindingId: 'b1' } });
    const d = deps();
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual([`entry ${ref.submissionId}`, 'replied']);
    expect(await staging.autoStart(ref)).toMatchObject({ grantId: world.writer.scope.grantId, decisionId: null });
    expect(await staging.outcome(ref)).toMatchObject({ result: 'accepted', reasons: [] });
    expect((await staging.reply(ref))?.envelope.context.signer.kind).toBe('owner');
    expect(d.baseline).toHaveBeenCalledWith('b1');
    expect(d.deploy).toHaveBeenCalledWith('b1', { baseline: 'dep_1', authored: 'hand' }, 7);
    expect(await staging.deploy(ref)).toMatchObject({ result: 'deployed', deployId: 'dep_2' });
    // Decided once: looked at again, nothing more happens.
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toHaveLength(2);
  });

  it('records the approval as Accepted for next site publish when the site is not exactly what was last published', async () => {
    const { ref } = await received({ autoAccept: true, autoDeploy: { bindingId: 'b1' } });
    const d = deps({ baseline: async () => ({ reason: 'Other changes are waiting to be published.' }) });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(await staging.outcome(ref)).toMatchObject({ result: 'accepted' });
    expect(d.deploy).not.toHaveBeenCalled();
    expect(await staging.deploy(ref)).toMatchObject({ result: 'next-publish', reason: 'Other changes are waiting to be published.' });
  });

  it('never deploys without the owner’s word for it, and never approves without Auto-accept', async () => {
    const { ref } = await received(TRUSTED);
    const d = deps();
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(await staging.outcome(ref)).toMatchObject({ result: 'accepted' });
    expect(d.baseline).not.toHaveBeenCalled();
    expect(await staging.deploy(ref)).toBeNull();

    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, 'userData'), { recursive: true });
    mkdirSync(join(root, 'site'));
    writeFileSync(join(root, 'site', 'siteorigin.project.json'), JSON.stringify({ projectId: 'p_site' }));
    const off = await received(NO_TRUST);
    const d2 = deps();
    await considerUnattended(d2, off.ref.mailboxId, off.ref.submissionId);
    expect(d2.calls).toEqual([]);
    expect(await staging.outcome(off.ref)).toBeNull();
  });

  it('leaves a submission whose staged proposal was changed on disk for the owner', async () => {
    const { ref } = await received(TRUSTED);
    // The proposal and its receipt, replaced together as a copy of the folder could: the owner's signature no longer holds.
    const listed = await staging.list();
    const proposal = { ...listed[0].proposal, body: { ...listed[0].proposal.body, note: 'Changed.' } };
    const other = createEditorialStaging(join(root, 'elsewhere'));
    mkdirSync(join(root, 'elsewhere'));
    expect(await other.putProposal(proposal as never)).toBe('stored');
    rmSync(join(copy().dir, '.siteorigin', 'editorial', 'proposals'), { recursive: true });
    rmSync(join(copy().dir, '.siteorigin', 'editorial', 'receipts'), { recursive: true });
    const { cpSync } = await import('node:fs');
    cpSync(join(root, 'elsewhere', '.siteorigin', 'editorial', 'proposals'), join(copy().dir, '.siteorigin', 'editorial', 'proposals'), {
      recursive: true
    });
    const d = deps();
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.outcome(ref)).toBeNull();
  });

  it('keeps a refused or conflicting approval in review, with why, and sends nothing', async () => {
    const { ref } = await received({ autoAccept: true, autoDeploy: { bindingId: 'b1' } });
    const d = deps({ approveEntry: async () => ({ status: 'refused', reason: 'The entry changed since the brief was issued.' }) });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(await staging.outcome(ref)).toMatchObject({ result: 'review', reasons: ['The entry changed since the brief was issued.'] });
    expect(await staging.reply(ref)).toBeNull();
    expect(d.deploy).not.toHaveBeenCalled();
  });

  it('takes one found started with no outcome (the app stopped part way) as interrupted, and never tries it again', async () => {
    const { ref, digest } = await received(TRUSTED);
    await staging.putAutoStart({
      ...ref,
      payloadDigest: digest,
      grantId: world.writer.scope.grantId,
      generation: 1,
      decisionId: null,
      at: 1
    });
    const d = deps();
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.outcome(ref)).toMatchObject({ result: 'interrupted' });
  });

  it('saves only while the grant it rests on still holds: a revocation meanwhile stops it', async () => {
    const { ref } = await received(TRUSTED);
    const fence = new TrustFence();
    let stillAtSave: boolean | null = null;
    const d = deps({
      fence,
      approveEntry: async (_ref, _proposal, still) => {
        fence.revoke(world.writer.scope.grantId);
        stillAtSave = still();
        return { status: 'refused', reason: 'The decision was stopped.' };
      }
    });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(stillAtSave).toBe(false);
    expect(await staging.outcome(ref)).toMatchObject({ result: 'review' });
  });
});
