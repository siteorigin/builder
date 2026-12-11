/**
 * Approving contributors' submissions unattended (#4341): whose trust covers which submission, the fence a revocation
 * or a change of trust stops a save at, what must hold for the site to be deployed with it, and the records that make
 * an approval safe across a restart.
 */
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { considerUnattended, fenceKey, TrustFence, unattendedTrust, type ApprovalDeps } from '../../src/main/editorial/approval';
import { decideReview, finishReplies, reviewDetail, reviewInbox, type DecisionHost } from '../../src/main/editorial/review';
import { createStarterState } from '@catalogue/starters';
import type { ProjectState } from '@shared/types';
import { editorialEntryId } from '../../src/main/editorial/entries';
import { deployBaseline, printDigest, samePrint } from '../../src/main/editorial/deploy';
import { stageSubmission } from '../../src/main/editorial/intake';
import {
  createEditorialKeyStore,
  newOwnerKeys,
  NO_TRUST,
  type EditorialKeyStore,
  type PublishedAttest,
  type StoredGrant,
  type TrustPolicy
} from '../../src/main/editorial/keys';
import { sanitizeContributorPicture } from '../../src/main/editorial/picture';
import { createEditorialStaging, signDelivery, type EditorialStaging } from '../../src/main/editorial/staging';
import type { WebsitePrint } from '../../src/main/later-edits';
import type { PublishRecord } from '../../src/main/publish-status';
import { createInvitation } from '../../src/shared/editorial/bootstrap';
import { canonicalJson, fromBase64Url } from '../../src/shared/editorial/bytes';
import { openDecision, openSubmission, submissionDigest } from '../../src/shared/editorial/envelope';
import { signingKeyId } from '../../src/shared/editorial/signatures';
import type { SubmissionEnvelope } from '../../src/shared/editorial/wire';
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

  it('holds the named Editor to its generation, its role and its time, and the writer to its own', () => {
    const contributor = grant('co', 'contributor', assignment, TRUSTED);
    const reissued = editor();
    (reissued.registration.header.grant as { generation: number }).generation = 2;
    expect(unattendedTrust(contributor, 'as1', [accept(reissued)], now)).toBeNull();
    // The same ID, but an Author's grant: only an Editor's acceptance is one to carry out.
    expect(unattendedTrust(contributor, 'as1', [accept(grant('ed', 'author', [], TRUSTED))], now)).toBeNull();
    const lapsing = editor(TRUSTED, { claimedBefore: now - 30 * DAY + 30_000 });
    expect(unattendedTrust(contributor, 'as1', [accept(lapsing)], now)).toBeNull();
    expect(unattendedTrust({ ...contributor, claimedBefore: now - 30 * DAY + 30_000 }, 'as1', [accept(editor())], now)).toBeNull();
  });
});

describe('the trust fence', () => {
  it('stops an approval when a grant it rests on is revoked, the owner’s trust changes, or its time runs out', () => {
    const fence = new TrustFence();
    const later = performance.now() + 60_000;
    const [a, b] = [fenceKey('a', 1), fenceKey('b', 1)];
    const epoch = fence.epoch;
    expect(fence.holds([a, b], epoch, later)).toBe(true);
    fence.revoke('b', 1);
    expect(fence.holds([a, b], epoch, later)).toBe(false);
    // Under the count as it is now, only the grants revoked stop it: every one is asked, not only the first.
    expect(fence.holds([a], fence.epoch, later)).toBe(true);
    expect(fence.holds([a, b], fence.epoch, later)).toBe(false);
    expect(fence.holds([b], fence.epoch, later)).toBe(false);
    // A reissue of the grant (its next generation) is not the one revoked.
    expect(fence.holds([fenceKey('b', 2)], fence.epoch, later)).toBe(true);
    const before = fence.epoch;
    fence.changed();
    expect(fence.holds([a], before, later)).toBe(false);
    expect(fence.holds([a], fence.epoch, performance.now() - 1)).toBe(false);
  });
});

describe('the baseline an unattended deploy replaces', () => {
  const target = { provider: 'netlify', accountId: 'team', kind: 'site', siteId: 'site-1', mode: 'static' as const };
  const attested = (extra: Partial<PublishedAttest> = {}): PublishedAttest => ({
    bindingId: 'b1',
    target,
    delivery: 'dep_1',
    print: 'P'.repeat(43),
    authored: 'hand',
    at: 1,
    ...extra
  });
  const record = (extra: Partial<PublishRecord> = {}): PublishRecord => ({
    bindingId: 'b1',
    dir: '/site',
    publishedAt: new Date().toISOString(),
    url: 'https://example.com',
    delivery: 'dep_1',
    print: {},
    authored: 'hand',
    ...extra
  });
  const input = (extra: Partial<Parameters<typeof deployBaseline>[0]> = {}): Parameters<typeof deployBaseline>[0] => ({
    attested: attested(),
    record: record(),
    bindingId: 'b1',
    bound: { bindingId: 'b1', target, last: { delivery: 'dep_1' } },
    print: 'P'.repeat(43),
    authored: 'hand',
    ...extra
  });

  it('is the last publish to the bound target as this app recorded it, when the project is exactly what it sent', () => {
    expect(deployBaseline(input())).toEqual({ baseline: 'dep_1', authored: 'hand', print: 'P'.repeat(43), target });
    const other = attested({ delivery: 'dep_7', authored: 'files', print: 'Q'.repeat(43) });
    expect(
      deployBaseline(
        input({
          attested: other,
          bound: { bindingId: 'b1', target, last: { delivery: 'dep_7' } },
          print: 'Q'.repeat(43),
          authored: 'files'
        })
      )
    ).toEqual({ baseline: 'dep_7', authored: 'files', print: 'Q'.repeat(43), target });
    // The project folder's own record says nothing of what was sent: only whether its publish was heard from.
    expect(deployBaseline(input({ record: record({ delivery: 'forged', print: { x: { h: 'y' } }, authored: 'other' }) }))).toHaveProperty(
      'baseline',
      'dep_1'
    );
  });

  it('is none while anything else is waiting to be published, or the last publish is not one to stand on', () => {
    const cases: Array<Partial<Parameters<typeof deployBaseline>[0]>> = [
      { print: 'Q'.repeat(43) },
      { authored: 'edited' },
      { authored: null },
      { attested: undefined },
      { attested: attested({ bindingId: 'b2' }) },
      { attested: attested({ target: { ...target, siteId: 'site-2' } }) },
      { attested: attested({ target: { ...target, mode: 'full' } }) },
      { record: record({ unconfirmed: true }) },
      { bound: null },
      { bound: { bindingId: 'b2', target, last: { delivery: 'dep_1' } } },
      // The binding's file pointed at another site, or with no receipt of the publish at all.
      { bound: { bindingId: 'b1', target: { ...target, accountId: 'other' }, last: { delivery: 'dep_1' } } },
      { bound: { bindingId: 'b1', target, last: null } },
      { bound: { bindingId: 'b1', target, last: { delivery: 'dep_2' } } },
      { bound: { bindingId: 'b1', target, last: { delivery: 'dep_1' }, checkFailed: 'interrupted' } }
    ];
    for (const c of cases) expect(deployBaseline(input(c)), JSON.stringify(c)).toHaveProperty('reason');
  });

  it('compares prints part for part, an image added or gone included', async () => {
    const print: WebsitePrint = { 'page:home': { h: 'a', n: 'Home' }, 'site:settings': { h: 'b' } };
    expect(samePrint(print, { ...print })).toBe(true);
    expect(samePrint(print, { ...print, 'asset:x': { h: 'x' } })).toBe(false);
    expect(samePrint({ ...print, 'asset:x': { h: 'x' } }, print)).toBe(false);
    // The second part changed alone, or one part swapped for another of the same count.
    expect(samePrint(print, { ...print, 'site:settings': { h: 'c' } })).toBe(false);
    expect(samePrint(print, { 'page:home': { h: 'a' }, 'page:other': { h: 'b' } })).toBe(false);
    // The order parts are listed in is nothing.
    const reversed = { 'site:settings': { h: 'b' }, 'page:home': { h: 'a', n: 'Home' } };
    expect(samePrint(print, reversed)).toBe(true);
    expect(await printDigest(print)).toBe(await printDigest(reversed));
    expect(await printDigest(print)).not.toBe(await printDigest({ ...print, 'site:settings': { h: 'c' } }));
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
    mailbox = mailboxId;
    return submitted(1);
  }

  let mailbox = '';
  /** Another submission from the world's writer on its brief, received as the sync receives one, at `seq`. */
  async function submitted(seq: number) {
    const mailboxId = mailbox;
    const a = (await keys.authority(copy()))!;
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
        relay: { kind: 'submission', messageId: ref.submissionId, digest, seq, acceptedAt: Date.now() },
        submissionId: ref.submissionId,
        envelope: sealed.envelope,
        signer: null,
        staged: await staging.stagedFiles(staged.receipt).then((f) => ({ proposal: f!.proposal, media: f!.media })),
        review: null,
        at: Date.now()
      })
    );
    return { ref, digest };
  }

  const BASELINE = {
    baseline: 'dep_1',
    authored: 'hand',
    print: 'P'.repeat(43),
    target: { provider: 'netlify', accountId: 'team', kind: 'site', siteId: 'site-1', mode: 'static' as const },
    revision: 6,
    clock: ''
  };
  const deps = (extra: Partial<ApprovalDeps> = {}): ApprovalDeps & { calls: string[] } => {
    const calls: string[] = [];
    return {
      calls,
      copy: copy(),
      keys,
      staging,
      fence: new TrustFence(),
      holding: () => 1,
      state: () => createStarterState('blank', 'Harbour', false),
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
      baseline: vi.fn(async () => BASELINE),
      deploy: vi.fn(async () => ({ result: 'deployed' as const, deployId: 'dep_2' })),
      replied: () => calls.push('replied'),
      ...extra
    };
  };

  /** The project with the new post the round `ref` makes in it already: all the Inbox and Auto-accept look at of it. */
  const holding = (ref: { mailboxId: string; submissionId: string }): ProjectState =>
    ({
      ...createStarterState('blank', 'Harbour', false),
      collections: { posts: { entries: { [editorialEntryId(ref)]: { title: 'Spring open day', draft: true } } } }
    }) as unknown as ProjectState;

  /** The writer's reading of the owner's reply: its decision. */
  const replyBody = async (delivery: { envelope: unknown }) => {
    const reply = (await staging.reply(lastRef))!;
    const opened = await openDecision(
      { envelope: reply.envelope, body: reply.body.map((f) => fromBase64Url(f)!) },
      {
        mailboxId: world.mailboxId,
        signerKey: world.owner.signing.publicKey,
        ownerSigningKeyId: await signingKeyId(world.owner.signing.publicKey),
        ownerKeyId: (world.owner.reader.recipient as { keyId: string }).keyId,
        subjectGrant: world.writer.scope,
        subject: delivery.envelope as SubmissionEnvelope
      },
      world.writer.reader
    );
    if (!opened.ok) throw new Error(opened.problem);
    return opened.value.body;
  };
  let lastRef: { mailboxId: string; submissionId: string };

  it('lands a trusted Author’s submission, records it, replies to the writer and deploys it where allowed', async () => {
    const { ref } = await received({ autoAccept: true, autoDeploy: { bindingId: 'b1' } });
    lastRef = ref;
    const d = deps();
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual([`entry ${ref.submissionId}`, 'replied']);
    expect(await staging.autoStart(ref)).toMatchObject({ grantId: world.writer.scope.grantId, decisionId: null });
    expect(await staging.outcome(ref)).toMatchObject({ result: 'accepted', reasons: [] });
    // The writer opens it, and reads an acceptance of this very submission.
    const delivery = (await staging.delivery({ mailboxId: ref.mailboxId, kind: 'submission', messageId: ref.submissionId }))!;
    expect(await replyBody(delivery)).toEqual({ v: 1, decision: 'accept' });
    expect(d.baseline).toHaveBeenCalledWith('b1');
    expect(d.deploy).toHaveBeenCalledWith('b1', BASELINE, 7, expect.any(Function));
    expect(await staging.deploy(ref)).toMatchObject({ result: 'deployed', deployId: 'dep_2' });
    // Decided once: looked at again, nothing more happens.
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toHaveLength(2);
    expect(d.deploy).toHaveBeenCalledTimes(1);
  });

  it('leaves a revision the owner accepted and kept for approval to the owner, and says nothing to the writer (#4345)', async () => {
    const { ref, digest } = await received({ autoAccept: true, autoDeploy: null });
    // Accepted in the Review Inbox: a published entry's revision, kept here until the owner approves it.
    await staging.putAccepted({
      ...ref,
      payloadDigest: digest,
      collectionId: 'c',
      entryId: 'e',
      baseDigest: world.brief.baseDigest,
      at: Date.now()
    });
    const d = deps();
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.autoStart(ref)).toBeNull();
    expect(await staging.reply(ref)).toBeNull();
  });

  it('seals the answer to an owner’s approval a stop kept from being sealed, once (#4345)', async () => {
    const { ref, digest } = await received(NO_TRUST);
    lastRef = ref;
    const src = { staging, authority: (await keys.authority(copy()))!, state: () => createStarterState('blank', 'Harbour', false) };
    // Not decided yet: nothing to answer.
    expect(await finishReplies(src)).toBe(false);
    await staging.putDecision({
      ...ref,
      payloadDigest: digest,
      decision: 'approve',
      collectionId: 'c',
      entryId: 'e',
      outcome: 'updated',
      at: Date.now()
    });
    expect(await finishReplies(src)).toBe(true);
    const delivery = (await staging.delivery({ mailboxId: ref.mailboxId, kind: 'submission', messageId: ref.submissionId }))!;
    expect(await replyBody(delivery)).toEqual({ v: 1, decision: 'accept' });
    expect(await staging.reply(ref)).toMatchObject({ decision: 'accept' });
    expect(await finishReplies(src)).toBe(false);
  });

  it('seals the owner’s approval of what Auto-accept left to them, and leaves one Auto-accept began to it (#4345)', async () => {
    const { ref, digest } = await received(NO_TRUST);
    lastRef = ref;
    const src = { staging, authority: (await keys.authority(copy()))!, state: () => createStarterState('blank', 'Harbour', false) };
    const start = {
      ...ref,
      payloadDigest: digest,
      grantId: world.writer.scope.grantId,
      generation: world.writer.scope.generation,
      decisionId: null,
      deploy: false,
      at: Date.now()
    };
    await staging.claimAutoStart(start);
    await staging.putDecision({
      ...ref,
      payloadDigest: digest,
      decision: 'approve',
      collectionId: 'c',
      entryId: 'e',
      outcome: 'updated',
      at: Date.now()
    });
    // Begun unattended and never finished: its own to answer.
    expect(await finishReplies(src)).toBe(false);
    // Left to the owner, who approved it: the owner's answer.
    await staging.putOutcome({ ...ref, payloadDigest: digest, result: 'review', reasons: ['The entry changed.'], at: Date.now() });
    expect(await finishReplies(src)).toBe(true);
    expect(await staging.reply(ref)).toMatchObject({ decision: 'accept' });
  });

  it('leaves a second version of a new post to the owner while Auto-accept’s try of an earlier one may have saved (#4345)', async () => {
    const first = await received(TRUSTED);
    // Begun unattended, and stopped before it was recorded: the first post may be in the project.
    await staging.claimAutoStart({
      ...first.ref,
      payloadDigest: first.digest,
      grantId: world.writer.scope.grantId,
      generation: world.writer.scope.generation,
      decisionId: null,
      deploy: false,
      at: Date.now()
    });
    const second = await submitted(2);
    lastRef = second.ref;
    const d = deps();
    await considerUnattended(d, second.ref.mailboxId, second.ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.autoStart(second.ref)).toBeNull();
    // Its post is in the project: never a second beside it, whatever the owner answered.
    await staging.putDismissed({ ...first.ref, payloadDigest: first.digest, at: Date.now() });
    const made = deps({ state: () => holding(first.ref) });
    await considerUnattended(made, second.ref.mailboxId, second.ref.submissionId);
    expect(made.calls).toEqual([]);
    // Answered by the owner, and nothing of it in the project: Auto-accept takes the next version in.
    await considerUnattended(d, second.ref.mailboxId, second.ref.submissionId);
    expect(d.calls).toEqual([`entry ${second.ref.submissionId}`, 'replied']);
  });

  it('never lands an earlier version an acceptance came for once a later one is in (#4345)', async () => {
    const first = await received(TRUSTED);
    const second = await submitted(2);
    lastRef = second.ref;
    const d = deps();
    await considerUnattended(d, first.ref.mailboxId, first.ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.autoStart(first.ref)).toBeNull();
    await considerUnattended(d, second.ref.mailboxId, second.ref.submissionId);
    expect(d.calls).toEqual([`entry ${second.ref.submissionId}`, 'replied']);
  });

  it('leaves a version the owner began landing, and never finished, to the owner (#4345)', async () => {
    const { ref, digest } = await received(TRUSTED);
    lastRef = ref;
    await staging.putIntent({
      ...ref,
      payloadDigest: digest,
      decision: 'approve',
      collectionId: 'posts',
      entryId: editorialEntryId(ref),
      mode: 'create',
      at: Date.now()
    });
    const d = deps();
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.autoStart(ref)).toBeNull();
  });

  it('leaves to the owner a version a later one came for while it was being started (#4345)', async () => {
    const first = await received({ autoAccept: true, autoDeploy: { bindingId: 'b1' } });
    lastRef = first.ref;
    // The later version taken in while the site is looked at, before this one is marked as started.
    const d = deps({
      baseline: vi.fn(async () => {
        await submitted(2);
        return BASELINE;
      })
    });
    await considerUnattended(d, first.ref.mailboxId, first.ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.outcome(first.ref)).toMatchObject({ result: 'review' });
    expect(d.deploy).not.toHaveBeenCalled();
  });

  it('saves no new post while another version’s post comes back into the project (#4345)', async () => {
    const first = await received(TRUSTED);
    const second = await submitted(2);
    lastRef = second.ref;
    // Deleted when Auto-accept looked, and back (an undo) by the time it saves.
    let restored = false;
    const saved: boolean[] = [];
    const d = deps({
      state: () => (restored ? holding(first.ref) : createStarterState('blank', 'Harbour', false)),
      approveEntry: vi.fn(async (_ref, _proposal, still) => {
        restored = true;
        saved.push(still());
        return { status: 'refused', reason: 'The owner’s trust changed.' } as never;
      })
    });
    await considerUnattended(d, second.ref.mailboxId, second.ref.submissionId);
    expect(saved).toEqual([false]);
    expect(await staging.reply(second.ref)).toBeNull();
  });

  it('takes a save that may have written part of it for one that stopped part way, never for a clean refusal (#4345)', async () => {
    const { ref } = await received(TRUSTED);
    lastRef = ref;
    const d = deps({ approveEntry: vi.fn(async () => ({ status: 'refused', reason: 'The save stopped.', unsure: true }) as never) });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(await staging.outcome(ref)).toMatchObject({ result: 'interrupted' });
  });

  it('leaves a second version of a new post to the owner once Auto-accept took an earlier one in (#4345)', async () => {
    const first = await received(TRUSTED);
    lastRef = first.ref;
    const d = deps();
    await considerUnattended(d, first.ref.mailboxId, first.ref.submissionId);
    expect(d.calls).toEqual([`entry ${first.ref.submissionId}`, 'replied']);
    // The writer sent the post again, on the same brief: a second post would be made beside the first.
    const second = await submitted(2);
    await considerUnattended(d, second.ref.mailboxId, second.ref.submissionId);
    expect(d.calls).toHaveLength(2);
    expect(await staging.autoStart(second.ref)).toBeNull();
  });

  describe('the owner’s decisions (#4345)', () => {
    const host = (calls: string[]): DecisionHost => ({
      landEntry: vi.fn(async (ref, decision, opts) => {
        calls.push(`${decision} ${opts.publish}`);
        return {
          status: 'created' as const,
          target: { kind: 'entry' as const, collectionId: 'posts', entryId: 'e', mode: 'create' as const },
          revision: 2,
          drift: []
        };
      }),
      landPage: vi.fn(async () => ({ status: 'refused' as const, reason: 'Not a page.' })),
      publishPage: vi.fn(async () => ({ ok: false as const, reason: 'Not a page.' })),
      steady: async (fn) => ({ value: await fn({ revision: 0, open: () => true, blocked: null }) }),
      replied: () => calls.push('replied')
    });
    const source = async () => ({
      staging,
      authority: (await keys.authority(copy()))!,
      state: () => createStarterState('blank', 'Harbour', false)
    });

    it('rejects work from a link revoked since without telling anyone, and takes it off the inbox', async () => {
      const { ref } = await received(NO_TRUST);
      lastRef = ref;
      await keys.updateGrant(copy(), world.writer.scope.grantId, world.writer.scope.generation, (g) => {
        g.revoked = true;
      });
      const calls: string[] = [];
      const src = { ...(await source()), ...host(calls) };
      const detail = await reviewDetail(src, ref);
      // Changes are never asked of a link that cannot read the request; a rejection is still the owner's to make.
      expect(detail.tells).toBe(false);
      expect(detail.actions).toContain('reject');
      expect(detail.actions).not.toContain('request-changes');
      expect(await decideReview(src, { ref, action: 'request-changes', feedback: 'More, please.' })).toMatchObject({
        status: 'refused'
      });
      expect(await decideReview(src, { ref, action: 'reject' })).toMatchObject({ status: 'done' });
      expect(await staging.reply(ref)).toBeNull();
      expect(await staging.dismissed(ref)).not.toBeNull();
      expect(calls).toEqual([]);
      const inbox = await reviewInbox(src);
      expect(inbox.waiting.all).toBe(0);
      expect(inbox.threads[0].rounds[0].state).toBe('rejected');
    });

    it('asks before answering work an earlier try may have put in the project, then answers it', async () => {
      const { ref, digest } = await received(NO_TRUST);
      lastRef = ref;
      await staging.putIntent({
        ...ref,
        payloadDigest: digest,
        decision: 'approve',
        collectionId: 'posts',
        entryId: 'e',
        mode: 'create',
        at: Date.now()
      });
      const calls: string[] = [];
      const src = { ...(await source()), ...host(calls) };
      expect((await reviewDetail(src, ref)).interrupted).toBe(true);
      expect(await decideReview(src, { ref, action: 'reject' })).toMatchObject({ status: 'interrupted' });
      expect(await staging.reply(ref)).toBeNull();
      expect(await decideReview(src, { ref, action: 'reject', again: true })).toMatchObject({ status: 'done' });
      expect(await staging.reply(ref)).toMatchObject({ decision: 'reject' });
      expect(calls).toEqual(['replied']);
    });

    it('tells a writer nothing through a link issued again since, and asks no changes of it', async () => {
      const { ref } = await received(NO_TRUST);
      lastRef = ref;
      // The link issued again: the generation that sent the work can no longer read a reply.
      const invitation = {
        ...world.writer.invitation,
        grant: { ...world.writer.invitation.grant, scope: { ...world.writer.invitation.grant.scope, generation: 2 } }
      };
      await keys.putGrant(copy(), {
        registration: (await createInvitation(invitation, world.owner.signing)).registration,
        briefs: [world.brief],
        deviceKey: null,
        claimedBefore: null,
        revoked: false,
        policy: NO_TRUST
      });
      const calls: string[] = [];
      const src = { ...(await source()), ...host(calls) };
      const detail = await reviewDetail(src, ref);
      expect(detail.tells).toBe(false);
      expect(detail.actions).not.toContain('request-changes');
      expect(await decideReview(src, { ref, action: 'request-changes', feedback: 'More, please.' })).toMatchObject({
        status: 'refused'
      });
      expect(await decideReview(src, { ref, action: 'reject' })).toMatchObject({ status: 'done' });
      expect(await staging.reply(ref)).toBeNull();
      expect(await staging.dismissed(ref)).not.toBeNull();
      expect(calls).toEqual([]);
    });

    it('leaves an unattended try that stopped part way for the owner to settle before answering it', async () => {
      const { ref, digest } = await received(NO_TRUST);
      lastRef = ref;
      await staging.claimAutoStart({
        ...ref,
        payloadDigest: digest,
        grantId: world.writer.scope.grantId,
        generation: world.writer.scope.generation,
        decisionId: null,
        deploy: false,
        at: Date.now()
      });
      const calls: string[] = [];
      const src = { ...(await source()), ...host(calls) };
      expect((await reviewDetail(src, ref)).interrupted).toBe(true);
      expect(await decideReview(src, { ref, action: 'reject' })).toMatchObject({ status: 'interrupted' });
      expect(await staging.reply(ref)).toBeNull();
      // Left to the owner before it saved anything: theirs to answer.
      await staging.putOutcome({ ...ref, payloadDigest: digest, result: 'review', reasons: ['The entry changed.'], at: Date.now() });
      expect((await reviewDetail(src, ref)).interrupted).toBe(false);
      expect(await decideReview(src, { ref, action: 'reject' })).toMatchObject({ status: 'done' });
      expect(calls).toEqual(['replied']);
    });

    it('keeps a version an earlier try may have landed open when a later one comes', async () => {
      const first = await received(NO_TRUST);
      await staging.putIntent({
        ...first.ref,
        payloadDigest: first.digest,
        decision: 'accept-draft',
        collectionId: 'posts',
        entryId: 'e',
        mode: 'create',
        at: Date.now()
      });
      const second = await submitted(2);
      lastRef = second.ref;
      const src = { ...(await source()), ...host([]) };
      const rounds = (await reviewInbox(src)).threads[0].rounds;
      const stateOf = (ref: typeof first.ref) => rounds.find((r) => r.ref.submissionId === ref.submissionId)?.state;
      expect(stateOf(first.ref)).toBe('waiting');
      expect(stateOf(second.ref)).toBe('waiting');
      // The later one answered, the earlier one still waits for the owner, and says so.
      expect(await decideReview(src, { ref: second.ref, action: 'reject' })).toMatchObject({ status: 'done' });
      const answered = await reviewInbox(src);
      expect(answered.threads[0].waiting).toBe(true);
      expect(answered.waiting.all).toBe(1);
      // With nothing begun, the earlier one is passed over.
      await staging.withdrawIntent((await staging.intent(first.ref, 'accept-draft'))!);
      const after = await reviewInbox(src);
      expect(after.threads[0].rounds.find((r) => r.ref.submissionId === first.ref.submissionId)?.state).toBe('superseded');
      expect(after.waiting.all).toBe(0);
    });

    it('lets a version settle the post its own lost try made, and stops a later one making a second', async () => {
      const first = await received(NO_TRUST);
      await staging.putIntent({
        ...first.ref,
        payloadDigest: first.digest,
        decision: 'approve',
        collectionId: 'posts',
        entryId: editorialEntryId(first.ref),
        mode: 'create',
        at: Date.now()
      });
      const second = await submitted(2);
      lastRef = first.ref;
      const calls: string[] = [];
      const src = { ...(await source()), state: () => holding(first.ref), ...host(calls) };
      expect((await decideReview(src, { ref: second.ref, action: 'approve', publishes: true })).status).not.toBe('done');
      expect(calls).toEqual([]);
      expect(await decideReview(src, { ref: first.ref, action: 'approve', publishes: true, again: true })).toMatchObject({
        status: 'done'
      });
      expect(calls[0]).toBe('approve true');
    });

    it('makes no draft again, once deleted, beside a later version’s', async () => {
      const first = await received(NO_TRUST);
      await staging.putDecision({
        ...first.ref,
        payloadDigest: first.digest,
        decision: 'accept-draft',
        collectionId: 'posts',
        entryId: editorialEntryId(first.ref),
        outcome: 'created',
        at: Date.now()
      });
      const second = await submitted(2);
      lastRef = second.ref;
      // The first draft deleted, and the second version's post made since.
      const calls: string[] = [];
      const src = { ...(await source()), state: () => holding(second.ref), ...host(calls) };
      expect((await decideReview(src, { ref: first.ref, action: 'approve', publishes: true })).status).not.toBe('done');
      expect(calls).toEqual([]);
    });

    it('lands an approval only as it was shown: one that would publish is never taken for one that would not', async () => {
      const { ref } = await received(NO_TRUST);
      lastRef = ref;
      const calls: string[] = [];
      const src = { ...(await source()), ...host(calls) };
      expect((await reviewDetail(src, ref)).publishes).toBe(true);
      expect(await decideReview(src, { ref, action: 'approve', publishes: false })).toMatchObject({ status: 'conflict' });
      expect(await decideReview(src, { ref, action: 'approve' })).toMatchObject({ status: 'conflict' });
      expect(calls).toEqual([]);
      expect(await decideReview(src, { ref, action: 'approve', publishes: true })).toMatchObject({ status: 'done' });
      expect(calls).toEqual(['approve true', 'replied']);
    });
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
    expect(d.deploy).not.toHaveBeenCalled();
    expect(await staging.deploy(ref)).toBeNull();

    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, 'userData'), { recursive: true });
    mkdirSync(join(root, 'site'));
    writeFileSync(join(root, 'site', 'siteorigin.project.json'), JSON.stringify({ projectId: 'p_site' }));
    const off = await received(NO_TRUST);
    const d2 = deps();
    await considerUnattended(d2, off.ref.mailboxId, off.ref.submissionId);
    expect(d2.calls).toEqual([]);
    expect(d2.deploy).not.toHaveBeenCalled();
    expect(await staging.outcome(off.ref)).toBeNull();
  });

  it('approves nothing while this opening does not hold the mailbox’s lease', async () => {
    const { ref } = await received(TRUSTED);
    const d = deps({ holding: () => null });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.autoStart(ref)).toBeNull();
  });

  it('approves nothing when the owner’s trust changes while it is being read', async () => {
    const { ref } = await received(TRUSTED);
    const fence = new TrustFence();
    // Auto-accept turned off while the proposal is read back: what was read before is not the owner's word any more.
    const watched = {
      ...staging,
      trustedProposal: async (...args: Parameters<EditorialStaging['trustedProposal']>) => {
        const r = await staging.trustedProposal(...args);
        fence.changed();
        return r;
      }
    };
    const d = deps({ fence, staging: watched });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.autoStart(ref)).toBeNull();
  });

  it('leaves a submission whose staged proposal was changed on disk for the owner, receipt and all', async () => {
    const { ref } = await received(TRUSTED);
    // The proposal and its receipt, replaced together as a copy of the folder could: staged whole, but not what the
    // owner signed for.
    const listed = await staging.list();
    const proposal = { ...listed[0].proposal, body: { ...listed[0].proposal.body, note: 'Changed.' } };
    mkdirSync(join(root, 'elsewhere'));
    const other = createEditorialStaging(join(root, 'elsewhere'));
    expect(await other.putProposal(proposal as never)).toBe('stored');
    await other.putReceipt({ ...ref, payloadDigest: proposal.payloadDigest });
    for (const kind of ['proposals', 'receipts']) {
      rmSync(join(copy().dir, '.siteorigin', 'editorial', kind), { recursive: true });
      cpSync(join(root, 'elsewhere', '.siteorigin', 'editorial', kind), join(copy().dir, '.siteorigin', 'editorial', kind), {
        recursive: true
      });
    }
    expect(await staging.received({ ...ref, payloadDigest: proposal.payloadDigest })).toBe(true);
    const d = deps();
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.outcome(ref)).toBeNull();
  });

  it('leaves a submission whose delivery record’s signature no longer holds for the owner', async () => {
    const { ref } = await received(TRUSTED);
    const folder = join(copy().dir, '.siteorigin', 'editorial', 'deliveries');
    const file = readdirSync(folder, { recursive: true, withFileTypes: true }).find((e) => e.isFile())!;
    const path = join(file.parentPath, file.name);
    const record = JSON.parse(readFileSync(path, 'utf8')) as { signature: string };
    record.signature = `${record.signature.slice(0, 10)}${record.signature[10] === 'A' ? 'B' : 'A'}${record.signature.slice(11)}`;
    writeFileSync(path, canonicalJson(record));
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

  it('keeps a conflict in review too', async () => {
    const { ref } = await received({ autoAccept: true, autoDeploy: { bindingId: 'b1' } });
    const d = deps({
      approveEntry: async () => ({
        status: 'conflict',
        conflicts: [{ path: 'title', base: 'a', current: 'b', proposed: 'c', conflict: true }]
      })
    });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(await staging.outcome(ref)).toMatchObject({
      result: 'review',
      reasons: ['The proposal conflicts with changes made since the brief.']
    });
    expect(await staging.reply(ref)).toBeNull();
    expect(d.deploy).not.toHaveBeenCalled();
  });

  it('marks itself started before it saves, and one stopped part way is interrupted, never tried again', async () => {
    const { ref } = await received(TRUSTED);
    let marked: unknown = null;
    const crashed = deps({
      approveEntry: async () => {
        marked = await staging.autoStart(ref);
        throw new Error('The app stopped.');
      }
    });
    await considerUnattended(crashed, ref.mailboxId, ref.submissionId);
    expect(marked).toMatchObject({ grantId: world.writer.scope.grantId });
    expect(await staging.outcome(ref)).toMatchObject({ result: 'interrupted' });
    const again = deps();
    await considerUnattended(again, ref.mailboxId, ref.submissionId);
    expect(again.calls).toEqual([]);
    expect(await staging.reply(ref)).toBeNull();
  });

  it('takes one found started with no outcome (the app stopped part way) as interrupted, and never tries it again', async () => {
    const { ref, digest } = await received(TRUSTED);
    expect(
      await staging.claimAutoStart({
        ...ref,
        payloadDigest: digest,
        grantId: world.writer.scope.grantId,
        generation: 1,
        decisionId: null,
        deploy: false,
        at: 1
      })
    ).toBe(true);
    const d = deps();
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.outcome(ref)).toMatchObject({ result: 'interrupted' });
    expect(await staging.reply(ref)).toBeNull();
  });

  it('applies only when it is the try that marked it started', async () => {
    const { ref } = await received(TRUSTED);
    const d = deps({ staging: { ...staging, claimAutoStart: async () => false } });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.outcome(ref)).toBeNull();
  });

  it('finishes what a stop cut short after the acceptance: the reply, and the record of the deploy it never had', async () => {
    const { ref, digest } = await received({ autoAccept: true, autoDeploy: { bindingId: 'b1' } });
    lastRef = ref;
    await staging.claimAutoStart({
      ...ref,
      payloadDigest: digest,
      grantId: world.writer.scope.grantId,
      generation: 1,
      decisionId: null,
      deploy: true,
      at: 1
    });
    await staging.putOutcome({ ...ref, payloadDigest: digest, result: 'accepted', reasons: [], at: 2 });
    const d = deps();
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual(['replied']);
    const delivery = (await staging.delivery({ mailboxId: ref.mailboxId, kind: 'submission', messageId: ref.submissionId }))!;
    expect(await replyBody(delivery)).toEqual({ v: 1, decision: 'accept' });
    expect(d.deploy).not.toHaveBeenCalled();
    // Whether it went is not known: said so, and never tried again.
    expect(await staging.deploy(ref)).toMatchObject({
      result: 'unknown',
      reason: 'The app stopped before the deploy was recorded, so whether the site was deployed is not known.'
    });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual(['replied']);
    expect(d.deploy).not.toHaveBeenCalled();
  });

  it('finishes nothing from records of another payload, or an acceptance no unattended start marked', async () => {
    const { ref, digest } = await received(TRUSTED);
    const other = 'Q'.repeat(43);
    // An acceptance of another payload under this submission's ID (a folder restored from elsewhere): nothing is sent.
    await staging.claimAutoStart({
      ...ref,
      payloadDigest: other,
      grantId: world.writer.scope.grantId,
      generation: 1,
      decisionId: null,
      deploy: false,
      at: 1
    });
    await staging.putOutcome({ ...ref, payloadDigest: other, result: 'accepted', reasons: [], at: 2 });
    const d = deps();
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.reply(ref)).toBeNull();
    expect(digest).not.toBe(other);
  });

  it.each([
    ['the start mark', 'this', 'other'],
    ['the acceptance', 'other', 'this']
  ] as const)('finishes nothing when only %s is of this payload', async (_which, start, accepted) => {
    const other = 'Q'.repeat(43);
    const { ref, digest } = await received(TRUSTED);
    await staging.claimAutoStart({
      ...ref,
      payloadDigest: start === 'this' ? digest : other,
      grantId: world.writer.scope.grantId,
      generation: 1,
      decisionId: null,
      deploy: false,
      at: 1
    });
    await staging.putOutcome({ ...ref, payloadDigest: accepted === 'this' ? digest : other, result: 'accepted', reasons: [], at: 2 });
    const d = deps();
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.reply(ref)).toBeNull();
  });

  it('sends no acceptance for an accepted outcome no unattended start marked', async () => {
    const { ref, digest } = await received(TRUSTED);
    await staging.putOutcome({ ...ref, payloadDigest: digest, result: 'accepted', reasons: [], at: 2 });
    const d = deps();
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual([]);
    expect(await staging.reply(ref)).toBeNull();
  });

  it('takes an entry whose save landed before the app stopped as accepted, and replies', async () => {
    const { ref, digest } = await received(TRUSTED);
    await staging.claimAutoStart({
      ...ref,
      payloadDigest: digest,
      grantId: world.writer.scope.grantId,
      generation: 1,
      decisionId: null,
      deploy: false,
      at: 1
    });
    // The entry's save records its decision as it lands.
    await staging.putDecision(
      {
        ...ref,
        payloadDigest: digest,
        decision: 'approve',
        outcome: 'updated',
        collectionId: 'c',
        entryId: 'e',
        at: 2
      },
      () => true
    );
    const d = deps();
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(d.calls).toEqual(['replied']);
    expect(await staging.outcome(ref)).toMatchObject({ result: 'accepted' });
    expect(await staging.reply(ref)).not.toBeNull();
    // No deploy was due, so none is recorded as not known.
    expect(await staging.deploy(ref)).toBeNull();
  });

  it('takes an entry whose save landed before what failed as accepted, not interrupted', async () => {
    const { ref, digest } = await received(TRUSTED);
    const d = deps({
      approveEntry: async () => {
        await staging.putDecision(
          { ...ref, payloadDigest: digest, decision: 'approve', outcome: 'updated', collectionId: 'c', entryId: 'e', at: 2 },
          () => true
        );
        throw new Error('The journal could not be removed.');
      }
    });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(await staging.outcome(ref)).toMatchObject({ result: 'accepted' });
    expect(d.calls).toEqual(['replied']);
    // No deploy was due.
    expect(await staging.deploy(ref)).toBeNull();
  });

  it('keeps the deploy of an entry whose save landed before what failed as not sent, through a reply that fails', async () => {
    const { ref, digest } = await received({ autoAccept: true, autoDeploy: { bindingId: 'b1' } });
    const d = deps({
      staging: { ...staging, putReply: () => Promise.reject(new Error('The disk is full.')) },
      approveEntry: async () => {
        await staging.putDecision(
          { ...ref, payloadDigest: digest, decision: 'approve', outcome: 'updated', collectionId: 'c', entryId: 'e', at: 2 },
          () => true
        );
        throw new Error('The journal could not be removed.');
      }
    });
    await expect(considerUnattended(d, ref.mailboxId, ref.submissionId)).rejects.toThrow('The disk is full.');
    expect(await staging.reply(ref)).toBeNull();
    // Looked at again, with the disk working: replied to, and the deploy still known never to have been sent.
    const again = deps();
    await considerUnattended(again, ref.mailboxId, ref.submissionId);
    expect(again.calls).toEqual(['replied']);
    expect(await staging.deploy(ref)).toMatchObject({ result: 'next-publish' });
  });

  it('replies to an entry whose save landed before what failed even when its deploy cannot be recorded', async () => {
    const { ref, digest } = await received({ autoAccept: true, autoDeploy: { bindingId: 'b1' } });
    const d = deps({
      staging: {
        ...staging,
        putDeploy: () => Promise.reject(new Error('The disk is full.'))
      },
      approveEntry: async () => {
        await staging.putDecision(
          { ...ref, payloadDigest: digest, decision: 'approve', outcome: 'updated', collectionId: 'c', entryId: 'e', at: 2 },
          () => true
        );
        throw new Error('The journal could not be removed.');
      }
    });
    await expect(considerUnattended(d, ref.mailboxId, ref.submissionId)).rejects.toThrow('The disk is full.');
    expect(await staging.outcome(ref)).toMatchObject({ result: 'accepted' });
    expect(d.calls).toEqual(['replied']);
    expect(await staging.reply(ref)).not.toBeNull();
  });

  it('leaves the deploy of an entry whose save landed before what failed for the next publish, never not known', async () => {
    const { ref, digest } = await received({ autoAccept: true, autoDeploy: { bindingId: 'b1' } });
    const d = deps({
      approveEntry: async () => {
        await staging.putDecision(
          { ...ref, payloadDigest: digest, decision: 'approve', outcome: 'updated', collectionId: 'c', entryId: 'e', at: 2 },
          () => true
        );
        throw new Error('The journal could not be removed.');
      }
    });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(await staging.outcome(ref)).toMatchObject({ result: 'accepted' });
    expect(d.deploy).not.toHaveBeenCalled();
    expect(await staging.deploy(ref)).toMatchObject({
      result: 'next-publish',
      reason: 'The approval’s save did not finish cleanly, so the site was not deployed.'
    });
  });

  it('keeps a save that failed with a decision of another payload on record interrupted', async () => {
    const { ref } = await received(TRUSTED);
    const d = deps({
      approveEntry: async () => {
        await staging.putDecision(
          { ...ref, payloadDigest: 'Q'.repeat(43), decision: 'approve', outcome: 'updated', collectionId: 'c', entryId: 'e', at: 2 },
          () => true
        );
        throw new Error('The journal could not be removed.');
      }
    });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(await staging.outcome(ref)).toMatchObject({ result: 'interrupted' });
    expect(d.calls).toEqual([]);
  });

  it('saves nothing begun under one hold of the lease once it is another, though the lease is held again', async () => {
    const { ref } = await received(TRUSTED);
    let period = 1;
    let stillAtSave: boolean | null = null;
    const d = deps({
      holding: () => period,
      approveEntry: async (_ref, _proposal, still) => {
        // Lost and taken again while it was being saved.
        period = 2;
        stillAtSave = still();
        return { status: 'refused', reason: 'The decision was stopped.' };
      }
    });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(stillAtSave).toBe(false);
  });

  it('approves all the same when the site cannot be checked, and leaves the deploy for the next publish', async () => {
    const { ref } = await received({ autoAccept: true, autoDeploy: { bindingId: 'b1' } });
    const d = deps({
      baseline: async () => {
        throw new Error('The disk is full.');
      }
    });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(await staging.outcome(ref)).toMatchObject({ result: 'accepted' });
    expect(d.deploy).not.toHaveBeenCalled();
    expect(await staging.deploy(ref)).toMatchObject({ result: 'next-publish', reason: 'The site could not be checked: The disk is full.' });
  });

  it('saves only while the grant it rests on still holds: a revocation meanwhile stops it', async () => {
    const { ref } = await received(TRUSTED);
    const fence = new TrustFence();
    let stillAtSave: boolean | null = null;
    const d = deps({
      fence,
      approveEntry: async (_ref, _proposal, still) => {
        fence.revoke(world.writer.scope.grantId, world.writer.scope.generation);
        stillAtSave = still();
        return { status: 'refused', reason: 'The decision was stopped.' };
      }
    });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(stillAtSave).toBe(false);
    expect(await staging.outcome(ref)).toMatchObject({ result: 'review' });
  });

  it('deploys only while the owner’s trust holds: Auto-deploy turned off after the save sends nothing', async () => {
    const { ref } = await received({ autoAccept: true, autoDeploy: { bindingId: 'b1' } });
    const fence = new TrustFence();
    const d = deps({
      fence,
      approveEntry: async () => {
        // Saved; then, before the deploy, the owner changes their trust in the grant.
        queueMicrotask(() => fence.changed());
        await new Promise((r) => setTimeout(r, 0));
        return {
          status: 'updated',
          target: { kind: 'entry', collectionId: 'c', entryId: 'e', mode: 'update' },
          revision: 7,
          drift: []
        };
      }
    });
    await considerUnattended(d, ref.mailboxId, ref.submissionId);
    expect(await staging.outcome(ref)).toMatchObject({ result: 'accepted' });
    expect(d.deploy).not.toHaveBeenCalled();
    expect(await staging.deploy(ref)).toMatchObject({
      result: 'next-publish',
      reason: 'The owner’s trust changed before the site was deployed.'
    });
  });
});
