/**
 * The open project's contributor mailbox (#4341): while a writable project bound to one is open here, its sync runs
 * (editorial/sync.ts), and what it keeps is approved unattended where the owner's trust covers it
 * (editorial/approval.ts), and deployed where the owner allowed that too (editorial/deploy.ts). It stops as the
 * project closes, letting the mailbox's lease go so another opening need not wait it out.
 *
 * The owner's word on a grant (issuing it, revoking it, or the trust in it) is taken here: in this process at once
 * (TrustFence), so an unattended save already under way is stopped by it, then in the key store, then at the relay
 * (where what could not be said yet is said again by the sync until it is).
 *
 * So is the owner's word on what the sync kept (#4345, editorial/review.ts): the Review Inbox reads it, and a decision
 * lands in turn with the unattended approvals, never beside one.
 */
import { join } from 'node:path';
import type { EditOperation, ApplyResult } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { runsOnNode } from '@shared/deploy-target';
import { websitePrint } from '../later-edits';
import type { ProjectSession } from '../project/session';
import { sanitizeContributorPictureInWorker } from '../project/assets';
import { LOCK_UNCHECKED, UNSETTLED } from '../project/session-shared';
import { considerUnattended, TrustFence, type ApprovalDeps, type DeployResult } from '../editorial/approval';
import { createInvitation, grantPublicKey } from '@shared/editorial/bootstrap';
import type { InvitationPayload } from '@shared/editorial/briefs';
import { newId } from '@shared/editorial/bytes';
import { MAX_GRANTS } from '@shared/editorial/limits';
import { formatWriterLink, mailboxIdForKeys, mailboxOrigin, MESSAGE_RETENTION_MS, type GrantStatus } from '@shared/editorial/mailbox';
import {
  DEFAULT_INVITE_WINDOW,
  type ContributorHost,
  type ContributorLink,
  type ContributorLinkState,
  type ContributorsView,
  type ContributorTargets,
  type GrantRef,
  type GrantRole,
  type InviteDraft,
  type TrustInput
} from '@shared/editorial/management';
import { RELAY_URL_ENV, type ResolvedRelayUrl } from '@shared/live/relay-url';
import { applyPageProposal, type PageApplyHost } from '../editorial/apply-pages';
import { decideEntryProposal, SAVED_NOTHING, type DecisionSession } from '../editorial/entries';
import { decideReview, finishReplies, reviewDetail, reviewInbox, reviewMedia, type ReviewSource } from '../editorial/review';
import type {
  ReviewDecisionInput,
  ReviewDecisionResult,
  ReviewDetail,
  ReviewInbox,
  ReviewMedia,
  ReviewRef
} from '@shared/editorial/review';
import { EDITORIAL_SPOOL, stageSubmission } from '../editorial/intake';
import { contributorTargets, draftAssignments, inviteFor, reissueAssignments } from '../editorial/invite';
import {
  createEditorialKeyStore,
  EDITORIAL_KEYS_FILE,
  EditorialKeyError,
  effectiveExpiry,
  newOwnerKeys,
  NO_TRUST,
  type EditorialAuthority,
  type EditorialKeyStore,
  type PublishedAttest,
  type StoredGrant,
  type TrustPolicy,
  type WorkingCopy
} from '../editorial/keys';
import { createMailboxClient, type MailboxTransport } from '../editorial/mailbox-client';
import { createEditorialStaging, type EditorialStaging } from '../editorial/staging';
import { startMailboxSync, type MailboxSync } from '../editorial/sync';
import type { EditorialSyncGrant } from '@engine/editorial-sync';
import type { AssetRecord } from '@shared/types';
import type { HostingPublishOutcome, HostingPublishRequest } from '@shared/hosting';
import { printDigest, type EditorialDeployGuard, type JudgedBaseline } from '../editorial/deploy';
import { atScheduleMoment, scheduleClock, scheduleNow } from '@shared/generation-day';

export interface EditorialHost {
  /** The app's data folder. */
  userData(): string;
  /** Whether the project `s` is still the one open (not closing, not replaced). */
  stillOpen(s: ProjectSession): boolean;
  aiBusy(): boolean;
  /** Bring a picture into the library under the session's write fence, as every import does. */
  importImage(s: ProjectSession, name: string, bytes: Buffer, known: AssetRecord[]): Promise<{ record: AssetRecord; existing: boolean }>;
  importPicture(
    s: ProjectSession,
    image: { name: string; mime: string; ext: string; bytes: Buffer },
    known: AssetRecord[]
  ): Promise<{ record: AssetRecord; existing: boolean }>;
  /** Run `fn` with the library's imports held in turn (AssetManager.serialImport). */
  serialImport<T>(fn: () => Promise<T>): Promise<T>;
  baseline(
    s: ProjectSession,
    bindingId: string,
    published: { host?: PublishedAttest; hostFull?: PublishedAttest }
  ): Promise<JudgedBaseline | { reason: string }>;
  publishEditorial(request: HostingPublishRequest & { intent?: undefined }, guard: EditorialDeployGuard): Promise<HostingPublishOutcome>;
  /** The relay contributor mailboxes are made at (#4344): the one the app uses (resolveRelayUrl). */
  relay(): Promise<ResolvedRelayUrl>;
  /** The publishing host the project in `s` is bound to, which Auto-deploy may go to (#4344); null when there is none. */
  publishTarget(s: ProjectSession): Promise<ContributorHost | null>;
  /** How requests reach the relay: the platform's own when absent (a test passes its simulator's). */
  transport?: MailboxTransport;
  /** What the Review Inbox lists may have changed (#4345): something was kept, decided or approved unattended. */
  reviewChanged?(): void;
  log(message: string): void;
}

/** The inbox of a project with no contributions. */
const EMPTY_INBOX: ReviewInbox = { waiting: { all: 0, entries: 0, pages: 0, byCollection: {} }, threads: [] };

/** How long issuing or revoking a link waits for the sync to tell the relay, so the dialog can say it has. */
const SETTLE_WAIT_MS = 5_000;
/** How long Copy waits for the relay to say the link is still unclaimed: the owner's copy, not one long after. */
const COPY_WAIT_MS = 5_000;

type Running = { session: ProjectSession; copy: WorkingCopy; sync: MailboxSync; queue: Promise<void> };

const copyOf = (s: ProjectSession): WorkingCopy => ({ projectId: s.state.manifest.projectId, dir: s.dir });

/** Why the app's relay cannot be used, and where it was set. */
const relayProblem = (relay: Extract<ResolvedRelayUrl, { ok: false }>) =>
  `The relay’s address is not usable (set in ${relay.source === 'env' ? RELAY_URL_ENV : 'Settings'}): ${relay.message}`;

export class EditorialService {
  /** The owner's word on trust, as it stands in this process. */
  readonly fence = new TrustFence();
  private readonly keys: EditorialKeyStore;
  private running: Running | null = null;
  /**
   * The links issued while this project has been open, by grant: their secret is never kept anywhere else, and goes
   * once the link is claimed, revoked, reissued or the project closes. What the owner copies.
   */
  private readonly links = new Map<string, { generation: number; url: string }>();
  /** What the relay said last of each grant (grants/status), for the project open now. */
  private readonly statuses = new Map<string, GrantStatus>();
  /** Counts the calls to `opened`: only the latest starts a sync, however their reads of the key store interleave. */
  private openings = 0;

  constructor(private readonly host: EditorialHost) {
    this.keys = createEditorialKeyStore(() => join(host.userData(), EDITORIAL_KEYS_FILE));
  }

  /** A project opened: its mailbox's sync starts, when it is writable and this folder consumes the mailbox. */
  async opened(s: ProjectSession): Promise<void> {
    // A late call for a project no longer open (Turn on finishing after it closed) leaves the one open now running.
    if (!this.host.stillOpen(s)) return;
    const opening = ++this.openings;
    await this.closed();
    if (s.readOnly || !this.host.stillOpen(s) || opening !== this.openings) return;
    const copy = copyOf(s);
    const binding = await this.keys.binding(copy).catch(() => null);
    // Another call since (Turn on and the project's own opening at once) starts the sync in its place.
    if (binding?.state !== 'bound' || !this.host.stillOpen(s) || opening !== this.openings) return;
    const staging = createEditorialStaging(s.dir);
    const spoolRoot = join(this.host.userData(), EDITORIAL_SPOOL);
    const running: Running = {
      session: s,
      copy,
      queue: Promise.resolve(),
      sync: startMailboxSync({
        copy,
        keys: this.keys,
        staging,
        stage: (incoming) => stageSubmission({ keys: this.keys, spoolRoot, sanitize: sanitizeContributorPictureInWorker }, copy, incoming),
        client: (a) =>
          createMailboxClient({ relay: a.relay, mailboxId: a.mailboxId, owner: a.owner.signing, transport: this.host.transport }),
        event: (e) => {
          if (e.kind === 'refused') return;
          // A reply reached the relay: the inbox stops saying it is waiting to.
          if (e.kind === 'sent') return this.reviewChanged(running);
          // Holding the lease (again): what was kept before and never finished is looked at once more.
          if (e.kind === 'holding') return this.recover(running, staging, binding.mailboxId);
          // One at a time, after what came before: an Editor's acceptance is looked at once its submission was.
          running.queue = running.queue
            .then(() =>
              this.running === running ? considerUnattended(this.approvalDeps(running), binding.mailboxId, e.submissionId) : undefined
            )
            .catch((err: unknown) => this.host.log(`editorial approval: ${(err as Error).message}`))
            .then(() => this.reviewChanged(running));
        },
        log: (m) => this.host.log(m)
      })
    };
    this.running = running;
  }

  /** Each submission kept and not yet decided, looked at once more, in turn with the rest. */
  private recover(running: Running, staging: EditorialStaging, mailboxId: string): void {
    running.queue = running.queue.then(async () => {
      for (const d of await staging.deliveries().catch(() => [])) {
        if (this.running !== running) return;
        if (d.mailboxId === mailboxId && d.relay.kind === 'submission')
          await considerUnattended(this.approvalDeps(running), d.mailboxId, d.submissionId).catch((err: unknown) =>
            this.host.log(`editorial approval: ${(err as Error).message}`)
          );
      }
      // The owner's approvals whose answer a stop kept from being sealed: sealed now, and sent.
      const src = this.running === running ? await this.reviewSource(running.session).catch(() => null) : null;
      if (src && (await finishReplies(src).catch((err: unknown) => (this.host.log(`editorial review: ${(err as Error).message}`), false))))
        running.sync.wake();
      this.reviewChanged(running);
    });
  }

  /** Tell the editor its Review Inbox may have changed, while `running` is still the project's. */
  private reviewChanged(running: Running): void {
    if (this.running === running) this.host.reviewChanged?.();
  }

  /** The project is closing: its sync stops and lets the lease go; nothing more is approved in it. */
  async closed(): Promise<void> {
    const running = this.running;
    this.running = null;
    this.links.clear();
    this.statuses.clear();
    if (!running) return;
    await running.sync.stop();
  }

  /** The running sync of `s`: refused unless this folder receives the project's contributions. */
  private runningFor(s: ProjectSession): Running {
    const running = this.running;
    if (!running || running.session !== s || !this.host.stillOpen(s))
      throw new EditorialKeyError('This folder does not receive the project’s contributions.');
    return running;
  }

  /** The grant `ref` names, as kept now: refused when it was reissued or removed since. */
  private async grantFor(running: Running, ref: GrantRef): Promise<{ a: EditorialAuthority; grant: StoredGrant }> {
    const a = await this.keys.authority(running.copy);
    const grant = a?.grants.find((g) => g.registration.header.grant.grantId === ref.grantId);
    if (!a || !grant || grant.registration.header.grant.generation !== ref.generation)
      throw new EditorialKeyError('That link has been reissued or removed since. Look at it again.');
    return { a, grant };
  }

  /**
   * Revoke a grant: in this process first, so an unattended save already under way stops, then in the key store, then
   * at the relay by the sync, until it has it (this process refuses the grant's messages meanwhile).
   */
  async revoke(s: ProjectSession, ref: GrantRef): Promise<void> {
    this.fence.revoke(ref.grantId, ref.generation);
    const running = this.runningFor(s);
    await this.keys.updateGrant(running.copy, ref.grantId, ref.generation, (g) => void (g.revoked = true));
    // Only its own secret goes: one a reissue made since stays, refused above all the same.
    if (this.links.get(ref.grantId)?.generation === ref.generation) this.links.delete(ref.grantId);
    // Told to the relay by the sync, now and on every pass until the relay has it; waited for a few seconds, so the
    // dialog can say it stopped there too (and says it is still telling the relay otherwise).
    running.sync.wake();
    await this.settled(running, ref, (g) => g.revokeConfirmed === true);
  }

  /**
   * Issue a grant from `payload` (an invitation the owner made, InvitationPayload): kept first, with its sealed invitation
   * until the relay has its registration, then registered at the relay by the sync (again, the very same, until it
   * is). Gives back the link, whose fragment is the secret the owner hands the writer: never kept anywhere but this
   * process's memory, for as long as the project stays open, so the owner can copy it again until it is claimed.
   */
  private async issueGrant(
    running: Running,
    payload: InvitationPayload,
    kept: { name: string; policy: TrustPolicy; authorId: string | null; days: number }
  ): Promise<string> {
    const closed = () => !this.host.stillOpen(running.session) || this.running !== running;
    const a = await this.keys.authority(running.copy);
    if (!a || payload.mailboxId !== a.mailboxId) throw new Error('That invitation is for another mailbox.');
    const link = await createInvitation(payload, a.owner.signing);
    const { grantId, generation } = payload.grant.scope;
    if (closed()) throw new EditorialKeyError('The project was closed.');
    const now = Date.now();
    await this.keys.putGrant(
      running.copy,
      {
        registration: link.registration,
        briefs: payload.assignments.map((x) => x.brief),
        name: kept.name,
        ...(kept.authorId ? { authorId: kept.authorId } : {}),
        days: kept.days,
        deviceKey: null,
        claimedBefore: null,
        revoked: false,
        policy: kept.policy,
        unregistered: link.sealed
      },
      // Asked in turn with every other change to the grants: only while this opening runs, only ever a later generation
      // of a grant, and never over a revocation the relay has not had while the link it ends could still be used. Once
      // it may, the trust an approval under way rests on changes with it, before the change is kept: an approval that
      // starts after this reads the grants once it has landed.
      (was) => {
        if (closed()) throw new EditorialKeyError('The project was closed.');
        if (was && was.registration.header.grant.generation >= generation)
          throw new EditorialKeyError('That link was reissued already. Look at it again.');
        if (was?.revoked && !was.revokeConfirmed && !this.ended(was, now))
          throw new EditorialKeyError('The relay has not been told of that link’s revocation yet. Try again once it has.');
        // A brand-new grant is in no approval's trust: only one that replaces a generation stops what rests on it.
        if (was) this.fence.changed();
      },
      // Full: the oldest record nothing more can come under makes room.
      (g) => EditorialService.spent(g, now)
    );
    const url = formatWriterLink(a.relay, a.mailboxId, link.fragment);
    // Kept only while this opening runs: one closed meanwhile never gets a secret back. Its grant is kept all the same,
    // and the dialog offers a fresh link for it.
    if (!closed()) this.links.set(grantId, { generation, url });
    running.sync.wake();
    return url;
  }

  /**
   * Wait a few seconds for the sync to have told the relay of `ref` (`done`: registered, or its revocation confirmed),
   * so the dialog shows where it stands there as soon as it answers.
   */
  private async settled(running: Running, ref: GrantRef, done: (g: StoredGrant) => boolean): Promise<void> {
    for (const end = Date.now() + SETTLE_WAIT_MS; Date.now() < end && this.running === running;) {
      const a = await this.keys.authority(running.copy).catch(() => null);
      const g = a?.grants.find((x) => x.registration.header.grant.grantId === ref.grantId);
      if (!g || g.registration.header.grant.generation !== ref.generation || done(g)) return;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }

  /** The relay's client for the mailbox `a`, for the owner's own requests (the sync has its own). */
  private client(a: EditorialAuthority) {
    return createMailboxClient({ relay: a.relay, mailboxId: a.mailboxId, owner: a.owner.signing, transport: this.host.transport });
  }

  /**
   * Keep what the relay said of a grant, for the dialog: only for the project `running` is still open on, and never
   * over what it said of a later generation (an answer that took longer than the one after it).
   */
  private remember(running: Running | null, said: GrantStatus): void {
    if (!running || this.running !== running) return;
    const was = this.statuses.get(said.grantId);
    if (was && was.generation > said.generation) return;
    // A generation only moves on, from unclaimed to claimed to ended (revoked or expired): a slower answer from before
    // says nothing.
    const stage = (x: GrantStatus) => (x.state === 'unclaimed' ? 0 : x.state === 'claimed' ? 1 : 2);
    if (was && was.generation === said.generation && stage(said) < stage(was)) return;
    this.statuses.set(said.grantId, said);
  }

  /**
   * Whether `g` has ended: by its own record, or as the relay said of that very generation, ended there. Never on a
   * deadline the relay gave while it was unclaimed: a browser may have claimed it since, and it works on.
   */
  private ended(g: StoredGrant, now: number): boolean {
    const scope = g.registration.header.grant;
    const said = this.statuses.get(scope.grantId);
    return effectiveExpiry(g) <= now || (said?.generation === scope.generation && (said.state === 'expired' || said.state === 'revoked'));
  }

  /**
   * Whether a grant's record may go to make room: nothing more can come under it (revoked and the relay told, or
   * ended for longer than the relay keeps a message), so intake never needs it again.
   */
  private static spent(g: StoredGrant, now: number): boolean {
    return (g.revoked && g.revokeConfirmed === true) || effectiveExpiry(g) + MESSAGE_RETENTION_MS <= now;
  }

  /**
   * The owner's trust as the dialog asked for it (TrustInput), checked: never Auto-accept for a Contributor, and
   * Auto-deploy only to the very host the project is bound to now, the one the dialog showed.
   */
  private async policyFor(s: ProjectSession, role: GrantRole, input: TrustInput): Promise<TrustPolicy> {
    if (role === 'contributor' && input.autoAccept)
      throw new EditorialKeyError('A Contributor’s work is always reviewed before it is applied.');
    if (!input.autoDeploy) return { autoAccept: input.autoAccept, autoDeploy: null };
    if (!input.autoAccept) throw new EditorialKeyError('Auto-deploy needs Auto-accept.');
    const target = await this.host.publishTarget(s);
    if (!target || target.bindingId !== input.autoDeploy)
      throw new EditorialKeyError('Where this project publishes has changed. Turn on Auto-deploy again to deploy there.');
    return { autoAccept: true, autoDeploy: { bindingId: target.bindingId } };
  }

  /** The links being made, one at a time. */
  private issuing: Promise<unknown> = Promise.resolve();

  /**
   * A new link, from what the owner chose (InviteDraft): the grant it is issued under. One at a time, so the room a
   * writer and the Editor who reviews their work need is counted, and both kept, before another link takes any of it.
   */
  issue(s: ProjectSession, draft: InviteDraft): Promise<GrantRef> {
    const made = this.issuing.then(() => this.issueNow(s, draft));
    this.issuing = made.catch(() => undefined);
    return made;
  }

  private async issueNow(s: ProjectSession, draft: InviteDraft): Promise<GrantRef> {
    const running = this.runningFor(s);
    const a = await this.keys.authority(running.copy);
    if (!a) throw new EditorialKeyError('This folder does not receive the project’s contributions.');
    // Said before anything is made; the key store makes the room itself, as it keeps the new link (issueGrant).
    const now = Date.now();
    const reviewer = draft.role === 'editor' ? null : (draft.reviewer ?? null);
    if (a.grants.filter((g) => !EditorialService.spent(g, now)).length > MAX_GRANTS - (reviewer ? 2 : 1))
      throw new EditorialKeyError(
        `This project has as many working links as it can keep (${MAX_GRANTS})${reviewer ? ' for a writer and an Editor' : ''}. Revoke one to make room.`
      );
    const policy = await this.policyFor(s, draft.role, draft.trust);
    const ref = { grantId: newId(), generation: 1 };
    const payload = await inviteFor(
      s.state,
      a,
      {
        ...ref,
        role: draft.role,
        name: draft.name,
        authorId: draft.authorId,
        days: draft.days,
        allowAttachments: draft.allowAttachments,
        assignments: draftAssignments(s.state, draft)
      },
      Date.now()
    );
    if (reviewer) {
      // The Editor's link first, reviewing exactly the writer's briefs, so the relay knows the reviewer the writer's
      // grant names by the time it is registered; the writer's submissions are then sealed to it as well.
      const editorRef = { grantId: newId(), generation: 1 };
      const editor = await inviteFor(
        s.state,
        a,
        { ...editorRef, role: 'editor', name: reviewer.name, authorId: null, days: draft.days, allowAttachments: false, assignments: [] },
        Date.now()
      );
      editor.reviewing = payload.assignments.map((x) => x.brief);
      editor.writers = [{ ...ref, name: draft.name.trim().slice(0, 200) }];
      const named = { ...editorRef, keyId: editor.grant.scope.keyId };
      const encryptionKey = await grantPublicKey(editor.grantKey);
      payload.grant.scope.assignments = payload.grant.scope.assignments.map((x) => ({ ...x, reviewers: [{ kind: 'grant', ...named }] }));
      payload.assignments = payload.assignments.map((x) => ({ ...x, reviewers: [{ ...editorRef, encryptionKey }] }));
      await this.issueGrant(running, editor, { name: reviewer.name.trim(), policy: NO_TRUST, authorId: null, days: draft.days });
    }
    await this.issueGrant(running, payload, { name: draft.name.trim(), policy, authorId: draft.authorId, days: draft.days });
    await this.settled(running, ref, (g) => !g.unregistered);
    return ref;
  }

  /**
   * A fresh link for the grant `ref` names (its writer moved to another browser, or the owner wants another link): the
   * same assignments, read from the project again, under the next generation and a new key. The link it replaces stops
   * working once the relay registers this one; what it sent before then is still taken in, for review (the key store
   * keeps the generation it replaced). Its trust starts at Review before applying again, since a new link may be in
   * someone else's hands.
   */
  async reissue(s: ProjectSession, ref: GrantRef): Promise<GrantRef> {
    const running = this.runningFor(s);
    const { a, grant } = await this.grantFor(running, ref);
    // One still waiting for the relay can be replaced only once it can never be registered: ended, or revoked there.
    if (grant.unregistered && !this.ended(grant, Date.now()) && !(grant.revoked && grant.revokeConfirmed))
      throw new EditorialKeyError('That link is still waiting for the relay. Copy it once it is registered.');
    const scope = grant.registration.header.grant;
    const days = grant.days ?? DEFAULT_INVITE_WINDOW;
    const next = { grantId: ref.grantId, generation: ref.generation + 1 };
    const payload = await inviteFor(
      s.state,
      a,
      {
        ...next,
        role: scope.role,
        name: grant.name ?? 'Writer',
        authorId: grant.authorId ?? null,
        days,
        allowAttachments: scope.allowAttachments,
        assignments: reissueAssignments(grant)
      },
      Date.now()
    );
    await this.issueGrant(running, payload, { name: grant.name ?? 'Writer', policy: NO_TRUST, authorId: grant.authorId ?? null, days });
    await this.settled(running, next, (g) => !g.unregistered);
    return next;
  }

  /** A publish to the bound host was recorded (HostingPublishing.onPublished): kept as this app's own word of it. */
  async attest(s: ProjectSession, slot: 'host' | 'hostFull', attest: PublishedAttest): Promise<void> {
    await this.keys.attestPublished({ projectId: s.state.manifest.projectId, dir: s.dir }, slot, attest);
  }

  /** Set the owner's trust in a grant (TrustInput): any approval under way on the trust before stops. */
  async setTrust(s: ProjectSession, ref: GrantRef, input: TrustInput): Promise<void> {
    const running = this.runningFor(s);
    const { grant } = await this.grantFor(running, ref);
    const policy = await this.policyFor(s, grant.registration.header.grant.role, input);
    this.fence.changed();
    await this.keys.updateGrant(running.copy, ref.grantId, ref.generation, (g) => void (g.policy = policy));
  }

  /**
   * The link of `ref`, to copy: only while it is registered and unclaimed, as the relay says now, and was issued while
   * this project was open.
   */
  async copyLink(s: ProjectSession, ref: GrantRef): Promise<string> {
    const running = this.runningFor(s);
    const gone = () => new EditorialKeyError('That link can no longer be copied. Make a fresh link instead.');
    const usable = (g: StoredGrant) => !g.revoked && !g.deviceKey && effectiveExpiry(g) > Date.now();
    const { a, grant } = await this.grantFor(running, ref);
    const held = this.links.get(ref.grantId);
    if (!held || held.generation !== ref.generation || !usable(grant)) throw gone();
    if (grant.unregistered) throw new EditorialKeyError('That link is still waiting for the relay. Copy it once it is registered.');
    // Asked of the relay now: a browser may have claimed it, or its day to be opened in may have passed, since the
    // dialog last looked. Never copied on an older word than that, nor long after the owner asked.
    const unreachable = () => new EditorialKeyError('The relay could not be reached to check the link. Try again once it can.');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const [said] = await Promise.race([
      this.client(a).grantStatuses([ref.grantId]),
      new Promise<never>((_, reject) => (timer = setTimeout(() => reject(unreachable()), COPY_WAIT_MS)))
    ])
      .catch(() => {
        throw unreachable();
      })
      .finally(() => clearTimeout(timer));
    if (said) this.remember(running, said);
    const open = (x: GrantStatus | undefined): x is GrantStatus =>
      !!x && x.generation === ref.generation && x.state === 'unclaimed' && x.expiresAt > Date.now();
    // As this run knows it too: another look may have seen it claimed after this one asked.
    const stands = () => open(said) && open(this.statuses.get(ref.grantId));
    // Never copied again once it is not open, whatever a slower answer says: its secret goes.
    const drop = () => {
      if (this.links.get(ref.grantId) === held) this.links.delete(ref.grantId);
      return gone();
    };
    if (!stands()) throw drop();
    // And as kept now: the sync may have seen it claimed, or the owner revoked or reissued it, while the relay answered.
    const now = await this.grantFor(running, ref).catch(() => {
      throw gone();
    });
    if (!stands()) throw drop();
    if (!usable(now.grant) || this.running !== running || !this.host.stillOpen(s) || this.links.get(ref.grantId) !== held) throw gone();
    return held.url;
  }

  /** Turn on contributor links for the project in `s` (#4344): a mailbox made for it at the app's relay, and its sync. */
  async enable(s: ProjectSession): Promise<void> {
    if (s.readOnly) throw new EditorialKeyError(s.readOnly.reason);
    const copy = copyOf(s);
    if ((await this.keys.binding(copy)).state !== 'unenrolled') throw new EditorialKeyError('This project has contributor links already.');
    const relay = await this.host.relay();
    if (!relay.ok) throw new EditorialKeyError(relayProblem(relay));
    // A relay that cannot serve mailboxes (an IP address, a host with no dot) is refused before anything is kept.
    mailboxOrigin(relay.url);
    const owner = await newOwnerKeys();
    const mailboxId = await mailboxIdForKeys({ signingKey: owner.signing.publicKey, encryptionKey: owner.encryption.publicKey });
    if (!this.host.stillOpen(s)) throw new EditorialKeyError('The project was closed.');
    await this.keys.enroll(copy, { mailboxId, relay: relay.url, owner });
    await this.opened(s);
  }

  /** Receive the project's contributions in the folder it is in now (`moved`), and start taking them in. */
  async rebind(s: ProjectSession): Promise<void> {
    if (s.readOnly) throw new EditorialKeyError(s.readOnly.reason);
    await this.keys.rebind(copyOf(s));
    if (this.host.stillOpen(s)) await this.opened(s);
  }

  /** What the Contributors dialog offers to give a writer, from the project as it is now. */
  targets(s: ProjectSession): ContributorTargets {
    return contributorTargets(s.state);
  }

  /**
   * The dialog's view of the project in `s` (ContributorsView). With `refresh`, the relay is asked how each registered
   * link stands (claimed, expired), so a claim shows before any work comes from it; what it said last is kept for when
   * it cannot be reached.
   */
  async view(s: ProjectSession, refresh: boolean): Promise<ContributorsView> {
    if (s.readOnly) return { state: 'read-only', reason: s.readOnly.reason };
    const running = this.running?.session === s ? this.running : null;
    const copy = copyOf(s);
    const binding = await this.keys.binding(copy);
    if (binding.state === 'unenrolled') {
      const relay = await this.host.relay();
      return { state: 'unenrolled', relay: relay.ok ? { ok: true, url: relay.url } : { ok: false, message: relayProblem(relay) } };
    }
    if (binding.state !== 'bound') return { state: binding.state, boundDir: binding.boundDir };
    const a = await this.keys.authority(copy);
    if (!a) return this.view(s, false);
    let statusProblem: string | null = null;
    const registered = a.grants.filter((g) => !g.unregistered).map((g) => g.registration.header.grant.grantId);
    if (refresh && a.provisioned && registered.length) {
      try {
        for (const status of await this.client(a).grantStatuses(registered)) this.remember(running, status);
      } catch (e) {
        statusProblem = `The relay could not be asked how the links stand: ${(e as Error).message}`;
      }
    }
    const now = Date.now();
    const links = a.grants.map((g) => this.linkOf(g, now, refresh && !statusProblem));
    return {
      state: 'bound',
      relay: a.relay,
      provisioned: a.provisioned,
      links,
      host: await this.host.publishTarget(s).catch(() => null),
      statusProblem,
      room: Math.max(0, MAX_GRANTS - a.grants.filter((g) => !EditorialService.spent(g, now)).length)
    };
  }

  /** One link as the dialog shows it, from the owner's record and what the relay said of it last. */
  private linkOf(g: StoredGrant, now: number, checked: boolean): ContributorLink {
    const scope = g.registration.header.grant;
    const said = this.statuses.get(scope.grantId);
    const relay = said?.generation === scope.generation ? said : null;
    const expiresAt = Math.min(effectiveExpiry(g), relay?.expiresAt ?? Infinity);
    const state: ContributorLinkState =
      g.revoked || relay?.state === 'revoked'
        ? 'revoked'
        : expiresAt <= now || relay?.state === 'expired'
          ? 'expired'
          : g.unregistered
            ? 'pending'
            : g.deviceKey || relay?.state === 'claimed'
              ? 'claimed'
              : 'unclaimed';
    // A link that is claimed, ended or replaced is never copied again: its secret goes. One made after what this view
    // read (a reissue since) is not this view's to judge.
    const held = this.links.get(scope.grantId);
    if (
      held &&
      (held.generation < scope.generation || (held.generation === scope.generation && state !== 'unclaimed' && state !== 'pending'))
    )
      this.links.delete(scope.grantId);
    return {
      grantId: scope.grantId,
      generation: scope.generation,
      name: g.name ?? 'Writer',
      role: scope.role,
      authorId: g.authorId ?? null,
      allowAttachments: scope.allowAttachments,
      expiresAt,
      days: g.days ?? DEFAULT_INVITE_WINDOW,
      assignments: g.briefs.map((b) => ({ target: b.target, mode: b.target === 'page-copy' ? 'assigned' : b.mode, title: b.title })),
      state,
      // Nothing left to tell the relay once the link has ended: it serves it no longer either way.
      revokePending: g.revoked && !g.revokeConfirmed && !this.ended(g, now),
      checked: checked && !!relay,
      policy: { autoAccept: g.policy.autoAccept, autoDeploy: g.policy.autoDeploy?.bindingId ?? null },
      copyable: state === 'unclaimed' && this.links.get(scope.grantId)?.generation === scope.generation
    };
  }

  /** The project open in `s` as a decision about an entry lands in it, saved only while `still()`. */
  private decisionSession(s: ProjectSession, still: () => boolean): DecisionSession {
    return {
      get state() {
        return s.state;
      },
      get revision() {
        return s.revision;
      },
      apply: (
        batch: { operations: EditOperation[]; expectedRevision?: number },
        opts: { label: string; source: 'user'; editorialSync: EditorialSyncGrant; stillWanted: () => boolean }
      ): Promise<ApplyResult> => s.apply(batch, { ...opts, stillWanted: () => opts.stillWanted() && still(), codeAllowed: false }),
      withImport: (fn) => s.withImport(fn)
    };
  }

  /** The project open in `s` as a page proposal lands in it, while `open()`. */
  private pageHost(s: ProjectSession, open: () => boolean): PageApplyHost {
    return {
      dir: s.dir,
      state: (): ProjectState => s.state,
      revision: () => s.revision,
      open,
      importPicture: (image, known) => this.host.importPicture(s, image, known),
      apply: (batch, opts) => s.apply(batch, { ...opts, source: 'user', codeAllowed: false })
    };
  }

  // -------------------------------------------------------------------------
  // The Review Inbox (#4345, editorial/review.ts)
  // -------------------------------------------------------------------------

  /** What the inbox reads of the project open in `s`, or null when it takes no contributions. */
  private async reviewSource(s: ProjectSession): Promise<ReviewSource | null> {
    const a = await this.keys.authority(copyOf(s));
    return a ? { staging: createEditorialStaging(s.dir), authority: a, state: () => s.state } : null;
  }

  /** Every thread of contributors' work the project kept, and how many wait for the owner. */
  async reviewList(s: ProjectSession): Promise<ReviewInbox> {
    const src = await this.reviewSource(s);
    return src ? reviewInbox(src) : EMPTY_INBOX;
  }

  /** One round of a thread compared with the project, with what the owner may decide of it. */
  async reviewDetail(s: ProjectSession, ref: ReviewRef): Promise<ReviewDetail> {
    const src = await this.reviewSource(s);
    if (!src) throw new Error('That submission is not in this project’s inbox.');
    return reviewDetail(src, ref);
  }

  /** An attached photo of a round, as it was sanitized and kept. */
  async reviewMedia(s: ProjectSession, ref: ReviewRef, attachmentId: string): Promise<ReviewMedia> {
    const src = await this.reviewSource(s);
    if (!src) throw new Error('That photo is not kept in this project.');
    return reviewMedia(src, ref, attachmentId);
  }

  /**
   * The owner's decision about a round, landed in turn with the unattended approvals and every other decision, and
   * sealed to its writer when it is the last word. Only in the folder that receives the project's contributions.
   */
  reviewDecide(s: ProjectSession, input: ReviewDecisionInput): Promise<ReviewDecisionResult> {
    const running = this.runningFor(s);
    const host = this.host;
    // Still this project's service, and the project still open: what a record kept in the hold is checked against, since
    // an AI run that starts meanwhile only waits for the hold.
    const live = () => this.running === running && host.stillOpen(s);
    const open = () => live() && !host.aiBusy();
    const run = async (): Promise<ReviewDecisionResult> => {
      if (!open())
        return {
          status: 'refused',
          message: host.aiBusy() ? 'The AI is making changes. Try again once it has finished.' : 'The project is no longer open.'
        };
      const src = await this.reviewSource(s);
      if (!src) return { status: 'refused', message: 'This project no longer takes contributions.' };
      const staging = src.staging;
      return decideReview(
        {
          ...src,
          landEntry: (ref, decision, opts) =>
            host.serialImport(() =>
              decideEntryProposal(
                {
                  session: this.decisionSession(s, open),
                  staging,
                  importImage: (name, bytes, known) => host.importImage(s, name, bytes, known),
                  current: open
                },
                ref,
                decision,
                opts
              )
            ),
          landPage: (ref, overrides, opts) =>
            host.serialImport(() => s.withImport(() => applyPageProposal(this.pageHost(s, open), ref, overrides, opts))),
          steady: async (fn) => {
            // Held as an edit is, with the project's lock claimed throughout. Why nothing may be decided now is handed to
            // `fn` rather than refused here, so it tidies up while the project is still this app's.
            const held: { done?: { value: Awaited<ReturnType<typeof fn>> } } = {};
            await s.whileOwner(async () => {
              const blocked = !open()
                ? host.aiBusy()
                  ? 'The AI is making changes. Try again once it has finished.'
                  : 'The project is no longer open.'
                : // An edit whose save stopped part way is still to land, where the project as read here does not show it.
                  s.saveUnfinished
                  ? UNSETTLED
                  : null;
              held.done = { value: await fn({ revision: s.revision, open: live, blocked }) };
            });
            // Not run: the project is read-only here now, or its lock could not be confirmed as this app's.
            return held.done ?? { refused: s.readOnly?.reason ?? LOCK_UNCHECKED };
          },
          publishPage: async (pageId, title) => {
            if (!open()) return { ok: false, reason: 'The project is no longer open.' };
            const r = await s.apply(
              { operations: [{ type: 'page.update', pageId, draft: false } as EditOperation], expectedRevision: s.revision },
              { label: `Publish “${title.slice(0, 60)}”`, source: 'user', codeAllowed: false, stillWanted: open }
            );
            if (r.ok) return { ok: true };
            // A save refused before it wrote anything leaves nothing to look at again.
            return {
              ok: false,
              reason: r.error?.message ?? 'The page could not be published.',
              unsure: !SAVED_NOTHING.has(r.error?.code ?? '')
            };
          },
          replied: () => running.sync.wake()
        },
        input
      );
    };
    const decided = running.queue.then(run);
    running.queue = decided.then(
      (r) => {
        this.reviewChanged(running);
        // An earlier version the owner answered may have held a later one back from Auto-accept: looked at again.
        if (r.status === 'done' && (input.action === 'reject' || input.action === 'request-changes') && this.running === running)
          this.recover(running, createEditorialStaging(s.dir), input.ref.mailboxId);
      },
      (err: unknown) => this.host.log(`editorial review: ${(err as Error).message}`)
    );
    return decided;
  }

  private approvalDeps(running: Running): ApprovalDeps {
    const s = running.session;
    const host = this.host;
    const open = () => this.running === running && host.stillOpen(s) && !host.aiBusy();
    return {
      copy: running.copy,
      keys: this.keys,
      staging: createEditorialStaging(s.dir),
      fence: this.fence,
      holding: () => running.sync.period,
      state: () => s.state,
      approveEntry: (ref, proposal, still) =>
        host.serialImport(() =>
          decideEntryProposal(
            {
              session: this.decisionSession(s, still),
              staging: createEditorialStaging(s.dir),
              importImage: (name, bytes, known) => host.importImage(s, name, bytes, known),
              current: () => open() && still()
            },
            ref,
            'approve',
            { unattended: proposal }
          )
        ),
      approvePage: (ref, proposal, still) =>
        host.serialImport(() =>
          s.withImport(() =>
            applyPageProposal(
              this.pageHost(s, () => open() && still()),
              ref,
              {},
              { unattended: proposal }
            )
          )
        ),
      baseline: async (bindingId) => host.baseline(s, bindingId, (await this.keys.authority(running.copy))?.published ?? {}),
      deploy: async (bindingId, baseline, revision, still): Promise<DeployResult> => {
        if (!open() || s.revision !== revision) return { result: 'next-publish', reason: 'The project changed after the approval.' };
        // The approval's own save, the very next after the baseline was judged: nothing else saved between goes with it.
        if (revision !== baseline.revision + 1)
          return { result: 'next-publish', reason: 'The project changed while the approval was being saved.' };
        // Nor a scheduled entry whose time came since (#5504): it goes out with the author's next publish. Checked at the
        // moment the print is read, so the two agree.
        const now = scheduleNow();
        if (scheduleClock(s.state, now) !== baseline.clock)
          return { result: 'next-publish', reason: 'A scheduled entry’s time came while the approval was being saved.' };
        const print = atScheduleMoment(now, () => websitePrint(s.state));
        if ((await printDigest(print)) === baseline.print)
          return { result: 'unchanged', reason: 'The approval changed nothing the website shows.' };
        if (!still()) return { result: 'next-publish', reason: 'The owner’s trust changed before the site was deployed.' };
        const mode = runsOnNode(s.state.site) ? 'full' : 'static';
        const r = await host.publishEditorial(
          { bindingId, mode, checked: revision },
          { baseline: baseline.baseline, target: baseline.target, print, authored: baseline.authored, still }
        );
        if (r.ok && 'receipt' in r && !r.upToDate)
          return {
            result: 'deployed',
            deployId: r.receipt.deployId,
            ...(r.receipt.smoke && r.receipt.smoke.status !== 'passed' ? { reason: 'Its check at the host did not pass.' } : {})
          };
        if (r.ok) return { result: 'next-publish', reason: 'Nothing was sent.' };
        // Live, but its check at the host did not pass: deployed all the same.
        if (r.code === 'smoke-failed' && !r.upToDate)
          return { result: 'deployed', deployId: r.receipt.deployId, reason: 'Its check at the host did not pass.' };
        return { result: r.code === 'outcome-unknown' ? 'unknown' : 'next-publish', reason: r.message };
      },
      replied: () => running.sync.wake()
    };
  }
}
