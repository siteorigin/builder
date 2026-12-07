/**
 * The open project's contributor mailbox (#4341): while a writable project bound to one is open here, its sync runs
 * (editorial/sync.ts), and what it keeps is approved unattended where the owner's trust covers it
 * (editorial/approval.ts), and deployed where the owner allowed that too (editorial/deploy.ts). It stops as the
 * project closes, letting the mailbox's lease go so another opening need not wait it out.
 *
 * The owner's word on a grant (issuing it, revoking it, or the trust in it) is taken here: in this process at once
 * (TrustFence), so an unattended save already under way is stopped by it, then in the key store, then at the relay
 * (where what could not be said yet is said again by the sync until it is).
 */
import { join } from 'node:path';
import type { EditOperation, ApplyResult } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { runsOnNode } from '@shared/deploy-target';
import { websitePrint } from '../later-edits';
import type { ProjectSession } from '../project/session';
import { sanitizeContributorPictureInWorker } from '../project/assets';
import { considerUnattended, TrustFence, type ApprovalDeps, type DeployResult } from '../editorial/approval';
import { createInvitation } from '@shared/editorial/bootstrap';
import type { InvitationPayload } from '@shared/editorial/briefs';
import { applyPageProposal } from '../editorial/apply-pages';
import { decideEntryProposal } from '../editorial/entries';
import { EDITORIAL_SPOOL, stageSubmission } from '../editorial/intake';
import {
  createEditorialKeyStore,
  EDITORIAL_KEYS_FILE,
  NO_TRUST,
  type EditorialKeyStore,
  type PublishedAttest,
  type TrustPolicy,
  type WorkingCopy
} from '../editorial/keys';
import { createMailboxClient } from '../editorial/mailbox-client';
import { createEditorialStaging, type EditorialStaging } from '../editorial/staging';
import { startMailboxSync, type MailboxSync } from '../editorial/sync';
import type { EditorialSyncGrant } from '@engine/editorial-sync';
import type { AssetRecord } from '@shared/types';
import type { HostingPublishOutcome, HostingPublishRequest } from '@shared/hosting';
import { printDigest, type DeployBaseline, type EditorialDeployGuard } from '../editorial/deploy';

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
  ): Promise<(DeployBaseline & { revision: number }) | { reason: string }>;
  publishEditorial(request: HostingPublishRequest & { intent?: undefined }, guard: EditorialDeployGuard): Promise<HostingPublishOutcome>;
  log(message: string): void;
}

export class EditorialService {
  /** The owner's word on trust, as it stands in this process. */
  readonly fence = new TrustFence();
  private readonly keys: EditorialKeyStore;
  private running: { session: ProjectSession; copy: WorkingCopy; sync: MailboxSync; queue: Promise<void> } | null = null;

  constructor(private readonly host: EditorialHost) {
    this.keys = createEditorialKeyStore(() => join(host.userData(), EDITORIAL_KEYS_FILE));
  }

  /** A project opened: its mailbox's sync starts, when it is writable and this folder consumes the mailbox. */
  async opened(s: ProjectSession): Promise<void> {
    await this.closed();
    if (s.readOnly || !this.host.stillOpen(s)) return;
    const copy: WorkingCopy = { projectId: s.state.manifest.projectId, dir: s.dir };
    const binding = await this.keys.binding(copy).catch(() => null);
    if (binding?.state !== 'bound' || !this.host.stillOpen(s)) return;
    const staging = createEditorialStaging(s.dir);
    const spoolRoot = join(this.host.userData(), EDITORIAL_SPOOL);
    const running: NonNullable<EditorialService['running']> = {
      session: s,
      copy,
      queue: Promise.resolve(),
      sync: startMailboxSync({
        copy,
        keys: this.keys,
        staging,
        stage: (incoming) => stageSubmission({ keys: this.keys, spoolRoot, sanitize: sanitizeContributorPictureInWorker }, copy, incoming),
        client: (a) => createMailboxClient({ relay: a.relay, mailboxId: a.mailboxId, owner: a.owner.signing }),
        event: (e) => {
          if (e.kind === 'refused') return;
          // Holding the lease (again): what was kept before and never finished is looked at once more.
          if (e.kind === 'holding') return this.recover(running, staging, binding.mailboxId);
          // One at a time, after what came before: an Editor's acceptance is looked at once its submission was.
          running.queue = running.queue
            .then(() =>
              this.running === running ? considerUnattended(this.approvalDeps(running), binding.mailboxId, e.submissionId) : undefined
            )
            .catch((err: unknown) => this.host.log(`editorial approval: ${(err as Error).message}`));
        },
        log: (m) => this.host.log(m)
      })
    };
    this.running = running;
  }

  /** Each submission kept and not yet decided, looked at once more, in turn with the rest. */
  private recover(running: NonNullable<EditorialService['running']>, staging: EditorialStaging, mailboxId: string): void {
    running.queue = running.queue.then(async () => {
      for (const d of await staging.deliveries().catch(() => [])) {
        if (this.running !== running) return;
        if (d.mailboxId === mailboxId && d.relay.kind === 'submission')
          await considerUnattended(this.approvalDeps(running), d.mailboxId, d.submissionId).catch((err: unknown) =>
            this.host.log(`editorial approval: ${(err as Error).message}`)
          );
      }
    });
  }

  /** The project is closing: its sync stops and lets the lease go; nothing more is approved in it. */
  async closed(): Promise<void> {
    const running = this.running;
    this.running = null;
    if (!running) return;
    await running.sync.stop();
  }

  /**
   * Revoke a grant: in this process first, so an unattended save already under way stops, then in the key store, then
   * at the relay (best-effort here: the sync's next pass is no different, as the local revocation refuses its messages).
   */
  async revoke(grantId: string, generation: number): Promise<void> {
    this.fence.revoke(grantId, generation);
    const running = this.running;
    if (!running) throw new Error('No project with a contributor mailbox is open.');
    await this.keys.updateGrant(running.copy, grantId, generation, (g) => void (g.revoked = true));
    // Told to the relay by the sync, now and on every pass until the relay has it.
    running.sync.wake();
  }

  /**
   * Issue a grant from `payload` (an invitation the owner made, InvitationPayload): kept first, with its sealed invitation
   * until the relay has its registration, then registered at the relay by the sync (again, the very same, until it
   * is). Gives back the link's fragment, the secret the owner hands the writer and that is never kept.
   */
  async issueGrant(payload: InvitationPayload, name?: string): Promise<{ fragment: string }> {
    const running = this.running;
    if (!running) throw new Error('No project with a contributor mailbox is open.');
    const a = await this.keys.authority(running.copy);
    if (!a || payload.mailboxId !== a.mailboxId) throw new Error('That invitation is for another mailbox.');
    const link = await createInvitation(payload, a.owner.signing);
    const { generation } = payload.grant.scope;
    // The trust an approval under way rests on changes with it, in the same turn as the change is queued: an approval
    // that starts after this reads the grants once it has landed.
    this.fence.changed();
    await this.keys.putGrant(
      running.copy,
      {
        registration: link.registration,
        briefs: payload.assignments.map((x) => x.brief),
        ...(name ? { name } : {}),
        deviceKey: null,
        claimedBefore: null,
        revoked: false,
        policy: NO_TRUST,
        unregistered: link.sealed
      },
      // Asked in turn with every other change to the grants: only ever a later generation of a grant, and never over a
      // revocation the relay has not had, since a reissue replaces the grant's one record here and what it replaced
      // must be out of use first.
      (was) => {
        if (!was) return;
        if (was.registration.header.grant.generation >= generation)
          throw new Error('That grant was issued at this generation or a later one already.');
        if (was.revoked && !was.revokeConfirmed) throw new Error('The relay has not been told of that grant’s revocation yet.');
      }
    );
    running.sync.wake();
    return { fragment: link.fragment };
  }

  /** A publish to the bound host was recorded (HostingPublishing.onPublished): kept as this app's own word of it. */
  async attest(s: ProjectSession, slot: 'host' | 'hostFull', attest: PublishedAttest): Promise<void> {
    await this.keys.attestPublished({ projectId: s.state.manifest.projectId, dir: s.dir }, slot, attest);
  }

  /** Set the owner's trust in a grant (TrustPolicy): any approval under way on the trust before stops. */
  async setTrust(grantId: string, generation: number, policy: TrustPolicy): Promise<void> {
    this.fence.changed();
    const running = this.running;
    if (!running) throw new Error('No project with a contributor mailbox is open.');
    await this.keys.updateGrant(running.copy, grantId, generation, (g) => void (g.policy = policy));
  }

  private approvalDeps(running: NonNullable<EditorialService['running']>): ApprovalDeps {
    const s = running.session;
    const host = this.host;
    const open = () => this.running === running && host.stillOpen(s) && !host.aiBusy();
    return {
      copy: running.copy,
      keys: this.keys,
      staging: createEditorialStaging(s.dir),
      fence: this.fence,
      holding: () => running.sync.period,
      approveEntry: (ref, proposal, still) =>
        host.serialImport(() =>
          decideEntryProposal(
            {
              session: {
                get state() {
                  return s.state;
                },
                get revision() {
                  return s.revision;
                },
                apply: (
                  batch: { operations: EditOperation[]; expectedRevision?: number },
                  opts: { label: string; source: 'user'; editorialSync: EditorialSyncGrant; stillWanted: () => boolean }
                ): Promise<ApplyResult> =>
                  s.apply(batch, { ...opts, stillWanted: () => opts.stillWanted() && still(), codeAllowed: false }),
                withImport: (fn) => s.withImport(fn)
              },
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
              {
                dir: s.dir,
                state: (): ProjectState => s.state,
                revision: () => s.revision,
                open: () => open() && still(),
                importPicture: (image, known) => host.importPicture(s, image, known),
                apply: (batch, opts) => s.apply(batch, { ...opts, source: 'user', codeAllowed: false })
              },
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
        const print = websitePrint(s.state);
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
