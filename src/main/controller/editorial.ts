/**
 * The open project's contributor mailbox (#4341): while a writable project bound to one is open here, its sync runs
 * (editorial/sync.ts), and what it keeps is approved unattended where the owner's trust covers it
 * (editorial/approval.ts), and deployed where the owner allowed that too (editorial/deploy.ts). It stops as the
 * project closes, letting the mailbox's lease go so another opening need not wait it out.
 *
 * The owner's word on a grant (revoking it, or the trust in it) is taken here: in this process at once (TrustFence),
 * so an unattended save already under way is stopped by it, then in the key store, then at the relay.
 */
import { join } from 'node:path';
import type { EditOperation, ApplyResult } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { runsOnNode } from '@shared/deploy-target';
import { websitePrint } from '../later-edits';
import type { ProjectSession } from '../project/session';
import { sanitizeContributorPictureInWorker } from '../project/assets';
import { considerUnattended, TrustFence, type ApprovalDeps, type DeployResult } from '../editorial/approval';
import { applyPageProposal } from '../editorial/apply-pages';
import { decideEntryProposal } from '../editorial/entries';
import { EDITORIAL_SPOOL, stageSubmission } from '../editorial/intake';
import {
  createEditorialKeyStore,
  EDITORIAL_KEYS_FILE,
  type EditorialKeyStore,
  type TrustPolicy,
  type WorkingCopy
} from '../editorial/keys';
import { createMailboxClient } from '../editorial/mailbox-client';
import { createEditorialStaging } from '../editorial/staging';
import { startMailboxSync, type MailboxSync } from '../editorial/sync';
import type { EditorialSyncGrant } from '@engine/editorial-sync';
import type { AssetRecord } from '@shared/types';
import type { HostingPublishOutcome, HostingPublishRequest } from '@shared/hosting';
import type { EditorialDeployGuard } from '../editorial/deploy';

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
  baseline(s: ProjectSession, bindingId: string): Promise<{ baseline: string; authored: string } | { reason: string }>;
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
    // What was kept before the app last stopped and never looked at: each looked at once more.
    running.queue = running.queue.then(async () => {
      for (const d of await staging.deliveries().catch(() => [])) {
        if (this.running !== running) return;
        if (d.mailboxId === binding.mailboxId && d.relay.kind === 'submission')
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
    this.fence.revoke(grantId);
    const running = this.running;
    if (!running) throw new Error('No project with a contributor mailbox is open.');
    await this.keys.updateGrant(running.copy, grantId, generation, (g) => void (g.revoked = true));
    const a = await this.keys.authority(running.copy);
    if (!a) return;
    try {
      await createMailboxClient({ relay: a.relay, mailboxId: a.mailboxId, owner: a.owner.signing }).revoke({ grantId, generation });
      await this.keys.updateGrant(running.copy, grantId, generation, (g) => void (g.revokeConfirmed = true));
    } catch (e) {
      this.host.log(`editorial: the relay was not told of a revocation yet: ${(e as Error).message}`);
    }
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
      baseline: (bindingId) => host.baseline(s, bindingId),
      deploy: async (bindingId, baseline, revision): Promise<DeployResult> => {
        if (!open() || s.revision !== revision) return { result: 'next-publish', reason: 'The project changed after the approval.' };
        const mode = runsOnNode(s.state.site) ? 'full' : 'static';
        const r = await host.publishEditorial(
          { bindingId, mode, checked: revision },
          { baseline: baseline.baseline, print: websitePrint(s.state), authored: baseline.authored }
        );
        if (r.ok && 'receipt' in r && !r.upToDate) return { result: 'deployed', deployId: r.receipt.deployId };
        if (r.ok) return { result: 'next-publish', reason: 'Nothing was sent.' };
        return { result: r.code === 'outcome-unknown' ? 'unknown' : 'next-publish', reason: r.message };
      },
      replied: () => running.sync.wake()
    };
  }
}
