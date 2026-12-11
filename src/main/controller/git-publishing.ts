/**
 * Publishing to a Git repository, moved out of the Controller (#3714): the remote a project's publication is pushed
 * to (#1157), its credentials and receipts, and the editor's way to publish there (#2289).
 */
import { isGitHubRepository } from '@shared/scheduled-publish';
import { designSeen, onDesignAsked } from '../design-asked';
import { app } from 'electron';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { ProjectState } from '@shared/types';
import { passwordDeliveryStop } from '@shared/site-visibility';
import { PAGE_PASSWORD_GIT_STOP, protectedRoutes } from '@shared/route-protection';
import { publishedState } from '@engine/published-state';
import { runsOnNode } from '@shared/deploy-target';
import { isCloudHostingProvider } from '@shared/hosting';
import { ProjectSession } from '../project/session';
import { remoteGitClient } from '../git/process';
import { approveEndpoint, GitError, MIN_REMOTE_TOKEN, OID_RE, PUBLISH_BRANCH, type Oid } from '../git/protocol';
import {
  opaqueOk,
  readRemoteState,
  receiptOk,
  RemoteStateError,
  writeRemoteState,
  type DeploymentStatus,
  type PushPublicationResult,
  type RemoteBinding,
  type RemoteFailure,
  type RemoteResult,
  type RemoteState
} from '../remote/binding';
import {
  authorEmailProblem,
  authorNameProblem,
  checkedAuthor,
  DEFAULT_PUBLISH_BRANCH,
  EMPTY_REPOSITORY_BRANCH,
  isSharedBranch,
  publishBranchProblem,
  publishBranchRef,
  type GitPublicationAuthor,
  type GitPublicationAuthorResult,
  type GitRemote,
  type GitRemoteCheckResult,
  type GitRemoteFailure,
  type GitRemotePublishResult,
  type GitRemotePullResult,
  type GitRemoteResult,
  type GitSetPublicationAuthorResult
} from '@shared/git-publish';
import { gitConfigAuthor } from '../git-config-author';
import {
  createRemoteCredentialStore,
  REMOTE_CREDENTIALS_FILE,
  RemoteCredentialError,
  type CredentialOwner,
  type RemoteCredentialStore
} from '../remote/credentials';
import { httpsGitTransport, type RemotePushTransport } from '../remote/transport';
import { publishedTree } from '../publication';
import { redactSecrets } from '../sources/redact';
import { canonicalDir } from '../../runtime/policy';
import { publicationAuthor, setPublicationAuthor } from '../settings';
import { timed } from '../perf';
import type { ControllerContext, Coordinators } from './context';
import { READ_ONLY, STOPPED, sameBinding, type PublishCapture } from './shared';
import type { ExportCoordinator } from './export';

/** `v` with its address escapes undone, or as it is when they are not valid. */
function decodeURIComponentSafe(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    // A malformed escape anywhere stops the whole decode: each well-formed one is read on its own, so one bad escape
    // never hides a token spelled with the others.
    return v.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        // Bytes that are not all UTF-8: each sequence that is still reads as its character.
        return Buffer.from(run.match(/%[0-9a-f]{2}/gi)!.map((h) => parseInt(h.slice(1), 16))).toString('utf8');
      }
    });
  }
}

/** Said when an action asked for one connection to a host finds another (#2289): connected again, or changed on disk. */
/** How long a check of the branch taken in the background (#4622) may take, its wait for a turn included. */
const BACKGROUND_CHECK_MS = 30_000;
/** How long the secrets to keep out of a build-tools failure are waited for before it is said in fixed words (#4625). */
const TOOLS_SECRETS_MS = 5_000;
/** Why a check in the background was given up: it ran past BACKGROUND_CHECK_MS. */
const TIMED_OUT = 'timed-out';
const BINDING_CHANGED = 'Where this project publishes to has changed since. Check it, then try again.';

/** Said when the host's branch holds history of its own (#2289), with what can be done about it (#3896). */
const DIVERGED =
  'The branch at the host holds history of its own, which this project didn’t push, so nothing was sent and the branch was left as it is. Publish over it to keep that history under this website, or push to another branch.';

/** Said when the host's branch moved after the author was shown where it was (#3896). */
const HOST_MOVED = 'The branch at the host changed since it was checked, so nothing was changed. Check it again.';
/** A push to a shared branch holding commits that the author has not said yes to (#4623). */
const SHARED_UNCONFIRMED = (branch: string) =>
  `The branch “${branch}” holds commits that others may build from, so nothing was sent. Push again to confirm pushing to it.`;

/** A Git repository's binding as the editor is shown it (#2289): never a credential. */
const shownRemote = (state: RemoteState | null, username: string | null = null): GitRemote | null =>
  state
    ? {
        bindingId: state.binding.id,
        url: state.binding.url,
        branch: state.binding.branch,
        username,
        acknowledged: state.acknowledged,
        scheduledRebuild: state.binding.scheduledRebuild === true
      }
    : null;

/** A failure as the editor is sent it: only its code, words and the commit it names. */
const shownRemoteFailure = (f: RemoteFailure): GitRemoteFailure => ({
  ok: false,
  code: f.code,
  message: f.message,
  ...(f.actual !== undefined ? { actual: f.actual } : {})
});

/**
 * What a push or a change to where the project is published says when it stops (#1157): the app's own words, which
 * name no credential (`secrets` are taken out of them all the same), and for a divergence the commit the host has.
 */
function remoteFailed(e: unknown, secrets: readonly string[] = []): RemoteFailure {
  if (e instanceof GitError)
    return {
      ok: false,
      code: e.code,
      message: redactSecrets(e.message, secrets),
      ...(e.actual !== undefined && (e.code === 'diverged' || e.code === 'conflict') ? { actual: e.actual } : {})
    };
  if (e instanceof RemoteCredentialError || e instanceof RemoteStateError)
    return { ok: false, code: 'failed', message: redactSecrets(e.message, secrets) };
  return { ok: false, code: 'failed', message: 'The publication could not be pushed.' };
}

/** Pushes the open project's publication to its Git repository. */
export class GitPublishing {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  private get exports(): ExportCoordinator {
    return this.peers.exports;
  }

  // -------------------------------------------------------------------------
  // Pushing the publication to a host (#1157)
  // -------------------------------------------------------------------------

  /** How publications are pushed to hosts: HTTPS Git, through the push worker. Tests give one of their own. */
  remoteTransport: RemotePushTransport = httpsGitTransport(remoteGitClient);

  /**
   * Who publications are by (#2662): the author the user saved, kept in the app's settings for every project, and what
   * to suggest before they have, from their own Git settings. Tests give their own.
   */
  publicationAuthors: {
    saved(): Promise<GitPublicationAuthor | null>;
    save(author: unknown): Promise<GitPublicationAuthor>;
    suggested(): Promise<Partial<GitPublicationAuthor>>;
  } = {
    // Read when called, not when the controller is made, so settings mocked without them (in tests) still load.
    saved: () => publicationAuthor(),
    save: (author) => setPublicationAuthor(author),
    suggested: () => gitConfigAuthor()
  };

  /** The credentials pushes sign in with: the user's own file in the app's data folder, never the project. */
  remoteCredentials: RemoteCredentialStore = createRemoteCredentialStore(() => join(app.getPath('userData'), REMOTE_CREDENTIALS_FILE));

  /** Who a credential for the open project is kept for: the project, its folder as it is now, and the repository address and branch. */
  credentialOwner(s: ProjectSession, binding: Pick<RemoteBinding, 'url' | 'branch'>): CredentialOwner {
    return { projectId: s.state.manifest.projectId, dir: canonicalDir(s.dir), url: binding.url, branch: binding.branch };
  }

  /** Why where `s` is published to cannot be changed now (it is not the open project, or is open read-only), or null. */
  async remoteBlocked(s: ProjectSession | null): Promise<RemoteFailure | null> {
    if (!s || this.context.session !== s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (s.readOnly || !(await s.stillOwner())) return { ok: false, code: 'read-only', message: s.readOnly?.reason ?? READ_ONLY };
    return null;
  }

  /**
   * Change the remote state of `s` with `f`: only while it is the open project, writable and the app's, and only when
   * it is connected through `binding` still, to the same address and branch (null: through any). Says whether it was
   * written; a failure to write is no failure of what it records, which the next push or status finds again.
   */
  async recordRemote(s: ProjectSession, binding: RemoteBinding | null, f: (state: RemoteState) => RemoteState): Promise<boolean> {
    if (s.readOnly) return false;
    let wrote = false;
    try {
      // Read and written while this app holds the project, so another that took it over meanwhile is never written over.
      await this.context.writeFence(s)(async () => {
        const state = await readRemoteState(s.dir);
        if (!state || (binding !== null && !sameBinding(state.binding, binding))) return;
        await writeRemoteState(s.dir, f(state));
        wrote = true;
      });
    } catch {
      return false;
    }
    return wrote;
  }

  /** Where the open project is published to and what is known of it, never a credential: null when it is not connected. */
  remoteStatus(): Promise<RemoteResult> {
    const s = this.context.session;
    return this.exports.onePublication(async () => {
      if (!s || this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
      try {
        return { ok: true, state: await readRemoteState(s.dir) };
      } catch (e) {
        return remoteFailed(e);
      }
    });
  }

  /**
   * Connect the open project to a host: its repository at `url` (HTTPS, approved), published to on `branch` there
   * (`siteorigin-publish` when none is named; #2289), signed in to with `username` and `token`, which are kept in the
   * user's own credential file under a new binding, never in the project. A binding it had goes, with its credential
   * and what was known of it. The editor sends the token only here (gitRemoteConnect), and is never sent it back.
   *
   * `branch` null has the host asked which (#2662): for an empty repository, the branch its HEAD names (`main` when
   * it names none), so the publication lands where hosts deploy from; for one with history, `siteorigin-publish`, so
   * nothing of its own is in the way. The host is told nothing but the request for its branches. `test`: that request is
   * made with a branch named too, so the sign-in and the address are known good before they are kept (Test and connect).
   */
  bindRemote(opts: {
    url: string;
    username: string;
    token: string;
    branch?: string | null;
    site?: string | null;
    test?: boolean;
  }): Promise<RemoteResult> {
    const s = this.context.session;
    return this.exports.onePublication(async (): Promise<RemoteResult> => {
      const blocked = await this.remoteBlocked(s);
      if (blocked || !s) return blocked!;
      let url: string;
      try {
        url = approveEndpoint(opts.url);
      } catch (e) {
        return remoteFailed(e);
      }
      const site = opts.site ?? null;
      if (site !== null && !opaqueOk(site)) return { ok: false, code: 'invalid', message: 'That is not a site name the app can keep.' };
      // The project keeps the address, the branch and the site's name: none may carry the token, as it is or as an address spells it.
      const token = typeof opts.token === 'string' ? opts.token.trim() : '';
      const holdsToken = (values: string[]) =>
        token.length >= MIN_REMOTE_TOKEN &&
        values.some((v) => redactSecrets(v, [token]) !== v || decodeURIComponentSafe(v).includes(token));
      const tokenMessage = 'The repository address, branch or site name holds the token. Give the token on its own.';
      if (opts.branch !== null) {
        const problem = publishBranchProblem(opts.branch ?? DEFAULT_PUBLISH_BRANCH);
        if (problem) return { ok: false, code: 'invalid', message: problem };
      }
      // Checked before the host is asked anything, so a token in the address is never sent there.
      if (holdsToken([url, opts.branch ?? '', site ?? ''])) return { ok: false, code: 'invalid', message: tokenMessage };
      let branch = opts.branch ?? DEFAULT_PUBLISH_BRANCH;
      if (opts.branch === null || opts.test) {
        // The credential as it is kept (trimmed, as the credential store keeps it), so the host is asked with what publishes.
        const credential = { username: typeof opts.username === 'string' ? opts.username.trim() : '', token };
        try {
          const head = await this.remoteTransport.head({
            endpoint: url,
            binding: '',
            credentials: async (u) => (u === url ? credential : null)
          });
          if (opts.branch === null) branch = head.empty ? (head.head ?? EMPTY_REPOSITORY_BRANCH) : DEFAULT_PUBLISH_BRANCH;
        } catch (e) {
          return remoteFailed(e, [token, opts.token]);
        }
        // The project closed or was taken over while the host was asked: nothing is connected.
        const after = await this.remoteBlocked(s);
        if (after) return after;
        const problem = publishBranchProblem(branch);
        if (problem) return { ok: false, code: 'invalid', message: problem };
        if (holdsToken([branch])) return { ok: false, code: 'invalid', message: tokenMessage };
      }
      const state: RemoteState = {
        binding: { id: `rb_${randomBytes(12).toString('hex')}`, provider: 'https-git', url, branch, site },
        content: null,
        acknowledged: null,
        receipt: null
      };
      const owner = this.credentialOwner(s, state.binding);
      try {
        await this.remoteCredentials.set(state.binding.id, owner, { username: opts.username, token: opts.token });
      } catch (e) {
        return remoteFailed(e);
      }
      let old: RemoteState | null = null;
      let failed = false;
      const wrote = await this.context
        .writeFence(s)(async () => {
          old = await readRemoteState(s.dir).catch(() => null);
          await writeRemoteState(s.dir, state);
        })
        .catch(() => ((failed = true), false));
      if (!wrote) {
        await this.remoteCredentials.forget(state.binding.id, owner).catch(() => undefined);
        return failed
          ? { ok: false, code: 'failed', message: 'Where the project is published to could not be saved.' }
          : { ok: false, code: 'read-only', message: READ_ONLY };
      }
      const replaced = old as RemoteState | null;
      if (replaced)
        await this.remoteCredentials.forget(replaced.binding.id, this.credentialOwner(s, replaced.binding)).catch(() => undefined);
      await this.exports.refreshPublishing(s);
      return { ok: true, state };
    });
  }

  /**
   * Keep `username` and `token` as the sign-in for the open project's connection `bindingId` (#2289), in place of the one
   * kept for it, once the host takes them: asked for its branches with them first, as connecting is. The connection, its
   * branch and what it published stay as they are, so a token that expired is replaced without losing the last push.
   */
  replaceRemoteCredential(opts: { bindingId: string; username: string; token: string }): Promise<RemoteResult> {
    const s = this.context.session;
    return this.exports.onePublication(async (): Promise<RemoteResult> => {
      const blocked = await this.remoteBlocked(s);
      if (blocked || !s) return blocked!;
      const bound = async (): Promise<RemoteState | RemoteFailure> => {
        const state = await readRemoteState(s.dir).catch(() => null);
        if (!state) return { ok: false, code: 'not-bound', message: 'This project is not connected to a host yet.' };
        return state.binding.id === opts.bindingId ? state : { ok: false, code: 'not-bound', message: BINDING_CHANGED };
      };
      const before = await bound();
      if ('ok' in before) return before;
      const url = before.binding.url;
      const token = typeof opts.token === 'string' ? opts.token.trim() : '';
      const credential = { username: typeof opts.username === 'string' ? opts.username.trim() : '', token };
      try {
        await this.remoteTransport.head({ endpoint: url, binding: '', credentials: async (u) => (u === url ? credential : null) });
      } catch (e) {
        return remoteFailed(e, [token, opts.token]);
      }
      // The project closed, was taken over, or connected elsewhere while the host was asked: nothing is kept.
      const after = await this.remoteBlocked(s);
      if (after) return after;
      const now = await bound();
      if ('ok' in now) return now;
      try {
        await this.remoteCredentials.set(now.binding.id, this.credentialOwner(s, now.binding), {
          username: opts.username,
          token: opts.token
        });
      } catch (e) {
        return remoteFailed(e, [token, opts.token]);
      }
      return { ok: true, state: now };
    });
  }

  /** Disconnect the open project from its host: its binding goes, and the credential kept for it. */
  unbindRemote(): Promise<RemoteResult> {
    const s = this.context.session;
    return this.exports.onePublication(async (): Promise<RemoteResult> => {
      const blocked = await this.remoteBlocked(s);
      if (blocked || !s) return blocked!;
      let old: RemoteState | null = null;
      let failed = false;
      const wrote = await this.context
        .writeFence(s)(async () => {
          old = await readRemoteState(s.dir).catch(() => null);
          await writeRemoteState(s.dir, null);
        })
        .catch(() => ((failed = true), false));
      if (!wrote)
        return failed
          ? { ok: false, code: 'failed', message: 'Where the project is published to could not be forgotten.' }
          : { ok: false, code: 'read-only', message: READ_ONLY };
      const removed = old as RemoteState | null;
      // Only this project's, in this folder: a copy of it made outside the app leaves the original's credential alone.
      if (removed) await this.remoteCredentials.forget(removed.binding.id, this.credentialOwner(s, removed.binding)).catch(() => undefined);
      await this.exports.refreshPublishing(s);
      return { ok: true, state: null };
    });
  }

  /**
   * Push the open project's prepared publication to its host: `commit` (by default the publication last prepared),
   * which must be the publication branch's commit, sent to the branch the project is connected to, fast-forward only. A host
   * already holding it is sent nothing; a reply lost once the push was sent is settled by the host's branch; a host
   * whose branch went its own way is left as it is (`diverged`, with the commit it has). Once the host holds the
   * commit, the project's remote state says so.
   */
  pushPublication(opts: { commit?: Oid; signal?: AbortSignal } = {}): Promise<PushPublicationResult> {
    const s = this.context.session;
    return this.exports.onePublication(() =>
      timed(
        'controller.pushPublication',
        () => this.pushPublicationNow(s, opts),
        (r) => ({ ok: r?.ok ?? false })
      )()
    );
  }

  /**
   * `binding`: the binding the push was asked for: one changed since pushes nothing. `sending`: told that the push is
   * about to be sent, before the last check that it still may be.
   */
  private async pushPublicationNow(
    s: ProjectSession | null,
    opts: { commit?: Oid; signal?: AbortSignal; binding?: string; sending?: () => Promise<void>; over?: Oid }
  ): Promise<PushPublicationResult> {
    const blocked = await this.remoteBlocked(s);
    if (blocked || !s) return blocked!;
    let state: RemoteState | null;
    let tip: Oid | null;
    try {
      state = await readRemoteState(s.dir);
      if (!state) return { ok: false, code: 'not-bound', message: 'This project is not connected to a host yet.' };
      if (opts.binding !== undefined && state.binding.id !== opts.binding)
        return { ok: false, code: 'not-bound', message: BINDING_CHANGED };
      tip = (await publishedTree(this.exports.repository(s.dir)))?.commit ?? null;
    } catch (e) {
      return remoteFailed(e);
    }
    if (!tip) return { ok: false, code: 'not-prepared', message: 'Prepare the publication first, then push it.' };
    // Password protected (#2618): one prepared before the site was protected would still put it live with no password.
    const locked =
      passwordDeliveryStop(s.state.site, 'git') ?? (protectedRoutes(publishedState(s.state)).length ? PAGE_PASSWORD_GIT_STOP : null);
    if (locked) return { ok: false, code: 'failed', message: locked };
    const commit = opts.commit ?? tip;
    if (commit !== tip)
      return {
        ok: false,
        code: 'conflict',
        message: 'That is not the publication last prepared, so it was not pushed. Prepare the publication again, then push it.',
        actual: tip
      };
    const { binding } = state;
    // The credential kept for this binding of this project, in this folder, at this address, is what approved the
    // address: without one (a copy of the folder, an address changed outside the app) the host is never contacted.
    let credential: Awaited<ReturnType<RemoteCredentialStore['resolve']>>;
    try {
      credential = await this.remoteCredentials.resolve(binding.id, this.credentialOwner(s, binding));
    } catch (e) {
      return remoteFailed(e);
    }
    if (!credential)
      return {
        ok: false,
        code: 'auth-rejected',
        message: 'No credential is saved for this project here, so nothing was sent to the host. Connect the project to its host again.'
      };
    // Looked for in everything sent: a publication was searched only for those saved when it was prepared.
    const secrets = await this.exports.publicationSecrets(s);
    if ('failed' in secrets)
      return { ok: false, code: 'failed', message: secrets.failed.replace('so it was not prepared', 'so it was not pushed') };
    const tokens = [credential.token, ...secrets.values];
    await opts.sending?.();
    // The project closed, or another app took it over, while the credential and secrets were read: nothing is sent.
    if (this.context.session !== s || this.context.closing || s.readOnly || opts.signal?.aborted || !(await s.stillOwner()))
      return { ok: false, code: 'closed', message: 'The project was closed before it was published, so nothing was sent.' };
    try {
      const outcome = await this.remoteTransport.push(s.dir, {
        endpoint: binding.url,
        binding: binding.id,
        ref: publishBranchRef(binding.branch),
        commit,
        // Only for the binding's own address.
        credentials: async (url) => (url === binding.url ? credential : null),
        secrets: secrets.values,
        ...(opts.over !== undefined ? { over: opts.over } : {}),
        ...(opts.signal ? { signal: opts.signal } : {})
      });
      const at = new Date().toISOString();
      await this.recordRemote(s, binding, (st) => ({ ...st, acknowledged: { commit, at }, receipt: outcome.receipt ?? st.receipt }));
      // A publish from the editor records what it sent first (gitRemotePublish), then reads.
      if (opts.binding === undefined) await this.exports.refreshPublishing(s);
      return { ok: true, commit, uploaded: outcome.uploaded, reconciled: outcome.reconciled };
    } catch (e) {
      return remoteFailed(e, tokens);
    }
  }

  /**
   * Keep what the open project's provider said of the commit its host took going live (building, live, or failed),
   * apart from the upload, which stands whatever the build does. Only for the commit the host last acknowledged.
   */
  recordDeploymentReceipt(receipt: { commit: Oid; status: DeploymentStatus; id?: string | null }): Promise<RemoteResult> {
    const s = this.context.session;
    return this.exports.onePublication(async (): Promise<RemoteResult> => {
      const blocked = await this.remoteBlocked(s);
      if (blocked || !s) return blocked!;
      const r = { commit: receipt.commit, status: receipt.status, id: receipt.id ?? null, at: new Date().toISOString() };
      if (!receiptOk(r)) return { ok: false, code: 'invalid', message: 'That is not a deployment receipt the app can keep.' };
      let state: RemoteState | null;
      try {
        state = await readRemoteState(s.dir);
      } catch (e) {
        return remoteFailed(e);
      }
      if (!state) return { ok: false, code: 'not-bound', message: 'This project is not connected to a host yet.' };
      if (state.acknowledged?.commit !== r.commit)
        return {
          ok: false,
          code: 'conflict',
          message: 'A deployment is only kept for the commit the host last took.',
          actual: state.acknowledged?.commit ?? null
        };
      const next = { ...state, receipt: r };
      if (!(await this.recordRemote(s, state.binding, () => next)))
        return { ok: false, code: 'failed', message: 'The deployment could not be kept.' };
      return { ok: true, state: next };
    });
  }

  // -------------------------------------------------------------------------
  // The editor's way to publish to a Git repository (#2289)
  // -------------------------------------------------------------------------

  /** The publish to a Git repository under way: called off when its project closes, is taken over, or its editor goes away, or at the author's word (gitRemoteCancel). */
  gitPublishRun: AbortController | null = null;
  /** The checks of the branch asked for and not yet answered: a push checking it again first is stopped with them (#4623). */
  private gitCheckRuns = new Set<AbortController>();

  /**
   * Stop the publish to a Git repository under way, at the author's word: a push the host already took is said as
   * unknown, never as stopped. The checks of the branch waiting or under way are called off too, so a push stopped while
   * it checked the branch leaves nothing holding the queue (#4623).
   */
  gitRemoteCancel(): void {
    this.gitPublishRun?.abort(STOPPED);
    this.cancelGitChecks();
  }

  /** Call off the checks of the branch waiting or under way: stopped at the author's word, or their project going away. */
  cancelGitChecks(): void {
    for (const run of this.gitCheckRuns) run.abort(STOPPED);
  }

  /** The Git repository the open project publishes to, and what the host last acknowledged, or null: never a credential. */
  async gitRemoteStatus(): Promise<GitRemoteResult> {
    const s = this.context.session;
    const r = await this.remoteStatus();
    if (!r.ok) return shownRemoteFailure(r);
    // Connected from the folder the project was in before (#2654), and not kept for this one: not connected here, so a
    // repository can be chosen for it, until its author keeps that one (publishingAdopt).
    let here: { username: string } | null = null;
    if (r.state && s && this.context.session === s) {
      const owner = this.credentialOwner(s, r.state.binding);
      here = await this.remoteCredentials.resolve(r.state.binding.id, owner).catch(() => null);
      if (!here && (await this.remoteCredentials.former(r.state.binding.id, owner).catch(() => null))) return { ok: true, remote: null };
    }
    return { ok: true, remote: shownRemote(r.state, here?.username ?? null) };
  }

  /**
   * Connect the open project to the Git repository the editor names (bindRemote): `url`, `branch` there, and the
   * `username` and `token` to sign in with. The host is asked for its branches either way, as Test and connect says it
   * is tested: with none named (#2662), to choose one; with one named, so a refused sign-in or an address that isn't a
   * repository is said now, at the form, rather than at the first push.
   */
  async gitRemoteConnect(request: unknown): Promise<GitRemoteResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    if (
      typeof r.url !== 'string' ||
      typeof r.username !== 'string' ||
      typeof r.token !== 'string' ||
      (r.branch !== undefined && typeof r.branch !== 'string') ||
      (r.keep !== undefined && (typeof r.keep !== 'string' || !r.keep))
    )
      return { ok: false, code: 'invalid', message: 'Give the repository’s address, a user name and an access token.' };
    let { username, token } = r as { username: string; token: string };
    // A new sign-in for the connection there is: tested, then kept in place of the one the host no longer takes.
    if (typeof r.keep === 'string') {
      if (!token.trim()) return { ok: false, code: 'invalid', message: 'Give an access token that can push to the repository.' };
      const kept = await this.replaceRemoteCredential({ bindingId: r.keep, username, token });
      return kept.ok ? { ok: true, remote: shownRemote(kept.state, username.trim()) } : shownRemoteFailure(kept);
    }
    // No token: another branch of the repository connected now, signed in to with the credential kept for it.
    if (!token) {
      const kept = await this.keptCredential(r.url);
      if (!kept) return { ok: false, code: 'invalid', message: 'Give an access token that can push to the repository.' };
      ({ username, token } = kept);
    }
    const bound = await this.bindRemote({
      url: r.url,
      username,
      token,
      branch: r.branch === undefined ? null : r.branch,
      test: true
    });
    return bound.ok ? { ok: true, remote: shownRemote(bound.state, username.trim()) } : shownRemoteFailure(bound);
  }

  /** The credential kept for the open project's connection, when `url` is the repository it is connected to; else null. */
  private async keptCredential(url: string): Promise<{ username: string; token: string } | null> {
    const s = this.context.session;
    if (!s) return null;
    const state = await readRemoteState(s.dir).catch(() => null);
    let address: string;
    try {
      address = approveEndpoint(url);
    } catch {
      return null;
    }
    if (!state || state.binding.url !== address) return null;
    return this.remoteCredentials.resolve(state.binding.id, this.credentialOwner(s, state.binding)).catch(() => null);
  }

  /**
   * Who the user's publications are by (#2662): the author saved for every project (null: not asked yet), and what to
   * suggest, from their own Git settings. Reads nothing of the project, so it answers with none open.
   */
  async gitPublicationAuthor(): Promise<GitPublicationAuthorResult> {
    const [saved, suggested] = await Promise.all([
      this.publicationAuthors.saved().catch(() => null),
      this.publicationAuthors.suggested().catch(() => ({}))
    ]);
    return { ok: true, saved, suggested };
  }

  /** Keep who the user's publications are by, for every project (checkedAuthor): each one prepared from now on names them as its author. */
  async gitSetPublicationAuthor(author: unknown): Promise<GitSetPublicationAuthorResult> {
    const checked = checkedAuthor(author);
    if (!checked) {
      const a = (author && typeof author === 'object' ? author : {}) as Record<string, unknown>;
      return {
        ok: false,
        code: 'invalid',
        message: authorNameProblem(a.name) ?? authorEmailProblem(a.email) ?? 'Give a name and one email address to push as.'
      };
    }
    try {
      return { ok: true, author: await this.publicationAuthors.save(checked) };
    } catch (e) {
      return (e as { code?: string })?.code === 'invalid'
        ? { ok: false, code: 'invalid', message: (e as Error).message }
        : { ok: false, code: 'failed', message: 'Who you push as could not be saved.' };
    }
  }

  /**
   * Turn publishing scheduled entries from the repository (#5510) on or off for the open project's connection
   * `bindingId`: kept with the connection, and carried out by the next publication prepared. Only while the project is
   * open writable, and connected through that connection still.
   */
  async gitRemoteSetScheduled(request: unknown): Promise<GitRemoteResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    if (typeof r.bindingId !== 'string' || typeof r.on !== 'boolean')
      return { ok: false, code: 'invalid', message: 'Say which connection, and whether to publish scheduled entries from it.' };
    const s = this.context.session;
    const blocked = await this.remoteBlocked(s);
    if (blocked) return shownRemoteFailure(blocked);
    const on = r.on;
    return this.exports.onePublication(async () => {
      let state: RemoteState | null;
      try {
        state = await readRemoteState(s!.dir);
      } catch (e) {
        return shownRemoteFailure(remoteFailed(e));
      }
      if (!state || state.binding.id !== r.bindingId)
        return {
          ok: false,
          code: 'conflict',
          message: 'The project is connected to another repository now. Check the connection, then try again.'
        };
      if (on && !isGitHubRepository(state.binding.url))
        return {
          ok: false,
          code: 'invalid',
          message: 'Scheduled posts can be published from a GitHub repository only, by a GitHub Actions workflow.'
        };
      const { scheduledRebuild: _was, ...binding } = state.binding;
      void _was;
      const next = { ...state, binding: on ? { ...binding, scheduledRebuild: true as const } : binding };
      if (!(await this.recordRemote(s!, state.binding, () => next)))
        return { ok: false, code: 'failed', message: 'Whether to publish scheduled entries from the repository could not be saved.' };
      const here = await this.remoteCredentials.resolve(next.binding.id, this.credentialOwner(s!, next.binding)).catch(() => null);
      return { ok: true, remote: shownRemote(next, here?.username ?? null) };
    });
  }

  /** Disconnect the open project from its Git repository (unbindRemote), forgetting the credential kept for it. */
  async gitRemoteDisconnect(): Promise<GitRemoteResult> {
    const r = await this.unbindRemote();
    return r.ok ? { ok: true, remote: null } : shownRemoteFailure(r);
  }

  /**
   * Ask the host where the branch of connection `bindingId` stands against the project's publications (RemoteComparison):
   * whether publishing would make it, move it forward, or find history of its own there and leave it. Sends nothing
   * and writes nothing, so a project open read-only can be checked too. Given `{ background: true }`, a refresh while Git
   * Publish is open (#4622): it gives way to any publication asked for after it, and gives up after BACKGROUND_CHECK_MS,
   * the wait for its turn included, so it never holds a push up.
   */
  gitRemoteCheck(bindingId: unknown, options?: unknown): Promise<GitRemoteCheckResult> {
    const s = this.context.session;
    const run = new AbortController();
    this.gitCheckRuns.add(run);
    const background = !!options && typeof options === 'object' && (options as { background?: unknown }).background === true;
    const deadline = background ? setTimeout(() => run.abort(TIMED_OUT), BACKGROUND_CHECK_MS) : null;
    const stoppedFailure: GitRemoteFailure = { ok: false, code: 'cancelled', message: 'Checking the branch was stopped.' };
    const timedOut: GitRemoteFailure = { ok: false, code: 'timeout', message: 'The host took too long to say what the branch holds.' };
    const stopped = () => (run.signal.reason === TIMED_OUT ? timedOut : stoppedFailure);
    const queued = this.exports
      .onePublication(
        async (): Promise<GitRemoteCheckResult> => {
          if (run.signal.aborted) return stopped();
          if (!s || this.context.session !== s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
          let state: RemoteState | null;
          try {
            state = await readRemoteState(s.dir);
          } catch (e) {
            return shownRemoteFailure(remoteFailed(e));
          }
          if (!state) return { ok: false, code: 'not-bound', message: 'This project is not connected to a Git repository.' };
          if (state.binding.id !== bindingId) return { ok: false, code: 'not-bound', message: BINDING_CHANGED };
          const { binding } = state;
          let credential: Awaited<ReturnType<RemoteCredentialStore['resolve']>>;
          try {
            credential = await this.remoteCredentials.resolve(binding.id, this.credentialOwner(s, binding));
          } catch (e) {
            return shownRemoteFailure(remoteFailed(e));
          }
          if (!credential)
            return {
              ok: false,
              code: 'auth-rejected',
              message:
                'No credential is saved for this project here, so the host was not asked. Connect the project to its repository again.'
            };
          try {
            const c = await this.remoteTransport.compare(s.dir, {
              endpoint: binding.url,
              binding: binding.id,
              ref: publishBranchRef(binding.branch),
              credentials: async (url) => (url === binding.url ? credential : null),
              signal: run.signal
            });
            // One in the background called off while it was answered says it was stopped, as it already has (below).
            if (background && run.signal.aborted) return stopped();
            return { ok: true, relation: c.relation, tip: c.tip, local: c.local };
          } catch (e) {
            if (run.signal.aborted) return stopped();
            return shownRemoteFailure(remoteFailed(e, [credential.token]));
          }
        },
        background ? run : undefined
      )
      .finally(() => {
        if (deadline) clearTimeout(deadline);
        this.gitCheckRuns.delete(run);
      });
    if (!background) return queued;
    // Answered as soon as it is called off or runs out of time, though its turn in the queue may come later, when it does
    // nothing: the editor is never left waiting on a check that gave way.
    const called = new Promise<GitRemoteCheckResult>((resolve) =>
      run.signal.addEventListener('abort', () => resolve(stopped()), { once: true })
    );
    return Promise.race([queued, called]);
  }

  /**
   * Publish the open project to its Git repository, at the editor's word, through connection `bindingId` (#2289): its
   * publication prepared from the website as it is now (preparePublication) and that very commit pushed to the branch
   * (pushPublication), in one turn of the publication queue, so no other publication or connection comes between them.
   */
  gitRemotePublish(request: unknown): Promise<GitRemotePublishResult> {
    // The design it was asked for (#5406): a switch landing before the project is captured stops it.
    const seen = request && typeof request === 'object' ? designSeen((request as { designSeen?: unknown }).designSeen) : undefined;
    return onDesignAsked(this.context.session, seen, () => this.gitRemotePublishAsked(request));
  }

  private gitRemotePublishAsked(request: unknown): Promise<GitRemotePublishResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    if (typeof r.bindingId !== 'string' || !r.bindingId)
      return Promise.resolve({ ok: false, code: 'invalid', message: 'Choose the repository to push to.' });
    if (r.over !== undefined && (typeof r.over !== 'string' || !OID_RE.test(r.over)))
      return Promise.resolve({ ok: false, code: 'invalid', message: 'Check the branch again, then choose to publish over it.' });
    const bindingId = r.bindingId;
    if (r.host !== undefined && !isCloudHostingProvider(r.host))
      return Promise.resolve({
        ok: false,
        code: 'invalid',
        message: 'Choose Cloudflare, Netlify or Vercel to import the repository into.'
      });
    const host = r.host;
    const over = r.over as Oid | undefined;
    const sharedConfirmed = r.sharedBranchConfirmed === true;
    const closed: GitRemoteFailure = { ok: false, code: 'closed', message: 'The project was closed before it was pushed.' };
    // Asked of the opening the author saw: a request that arrives once that project was closed (and opened again) is not its.
    if (typeof r.opening !== 'string' || !this.context.workspaceKey || r.opening !== this.context.workspaceKey)
      return Promise.resolve(closed);
    if (this.gitPublishRun) return Promise.resolve({ ok: false, code: 'busy', message: 'The website is already being pushed.' });
    const s = this.context.session;
    const run = new AbortController();
    this.gitPublishRun = run;
    const stopped = (): GitRemoteFailure =>
      run.signal.reason === STOPPED ? { ok: false, code: 'cancelled', message: 'Pushing was stopped, so nothing was sent.' } : closed;
    // What it sends is captured as it is staged, and kept until it is recorded or given up.
    const publishing: { held: Array<() => void>; sent?: PublishCapture; live?: ProjectState; day?: string; warnings: string[] } = {
      held: [],
      warnings: []
    };
    const publish = async (): Promise<GitRemotePublishResult> => {
      if (run.signal.aborted) return stopped();
      const blocked = await this.remoteBlocked(s);
      if (blocked || !s) return shownRemoteFailure(blocked!);
      let state: RemoteState | null;
      try {
        state = await readRemoteState(s.dir);
      } catch (e) {
        return shownRemoteFailure(remoteFailed(e));
      }
      if (!state) return { ok: false, code: 'not-bound', message: 'This project is not connected to a Git repository.' };
      if (state.binding.id !== bindingId) return { ok: false, code: 'not-bound', message: BINDING_CHANGED };
      // Who it is by (#2662): the person publishing, asked once before the first publish, read once for this one.
      const author = await this.publicationAuthors.saved().catch(() => null);
      if (!author)
        return {
          ok: false,
          code: 'no-author',
          message: 'Say who you push as (your name and email) first, so the host credits the push to you.'
        };
      // What the host's branch holds first: a branch with history of its own stops it before anything is prepared, and
      // the publication follows the one the host holds, so one prepared here and never sent is never sent with it.
      const { binding } = state;
      let after: { commit: Oid; tree: Oid; adopted?: boolean } | null;
      let credential: Awaited<ReturnType<RemoteCredentialStore['resolve']>> = null;
      try {
        credential = await this.remoteCredentials.resolve(binding.id, this.credentialOwner(s, binding));
        if (!credential)
          return {
            ok: false,
            code: 'auth-rejected',
            message:
              'No credential is saved for this project here, so nothing was sent to the host. Connect the project to its repository again.'
          };
        const held = credential;
        const request = {
          endpoint: binding.url,
          binding: binding.id,
          ref: publishBranchRef(binding.branch),
          credentials: async (url: string) => (url === binding.url ? held : null),
          signal: run.signal
        };
        const c = await this.remoteTransport.compare(s.dir, request);
        // Publishing over the host's own history (#3896) is only ever for the commit the author was shown.
        if (over !== undefined && c.tip !== over) return { ok: false, code: 'conflict', message: HOST_MOVED, actual: c.tip };
        // A shared branch holding commits (#4623) is pushed to only at the author's word, given after it was checked: one
        // that gained them since is refused here, before anything is pulled, prepared or sent.
        if (over === undefined && c.tip && c.relation !== 'diverged' && isSharedBranch(binding.branch) && !sharedConfirmed)
          return { ok: false, code: 'confirm-shared', message: SHARED_UNCONFIRMED(binding.branch), actual: c.tip };
        // Asked to publish over the commit the host is at, it is, whatever the check makes of it now: a branch the push
        // would refuse as another's (one at history published over before) is never offered the way out in vain.
        if (c.relation === 'diverged' || (over !== undefined && c.tip)) {
          if (over === undefined) return { ok: false, code: 'diverged', message: DIVERGED, actual: c.tip };
          // The host's history brought here, for the publication to follow it: kept in the branch, its files replaced.
          after = { ...(await this.remoteTransport.adopt(s.dir, { ...request, tip: over })), adopted: true };
        } else if (c.relation === 'ahead' && c.tip && c.local) {
          // Publications made elsewhere since the last one here (#3896): brought here, and this one follows them.
          after = await this.remoteTransport.pull(s.dir, { ...request, local: c.local, tip: c.tip });
        } else after = c.tip ? { commit: c.tip, tree: (await this.exports.repository(s.dir).readCommit(c.tip)).tree } : null;
      } catch (e) {
        if (run.signal.aborted) return stopped();
        return shownRemoteFailure(remoteFailed(e, credential ? [credential.token] : []));
      }
      if (run.signal.aborted) return stopped();
      // The host that will build what is pushed (#3820): a site with a server needs that host's build tools in the
      // package files pushed, added here first; the host installs them, so none need setting up here. A static site
      // is built by every host with what it has.
      if (host && runsOnNode(s.state.site)) {
        const lacking = await this.context.ensureHostTools(s, host, { signal: run.signal, declareOnly: true });
        if (run.signal.aborted) return stopped();
        // What setting them up said may quote a package manager's own words (a dependency's name, a path): never a
        // secret, a key or a token, and never in its own words when those can't be read.
        if (lacking) {
          // Read for as long as it takes to say it, and no longer: a sign-in being renewed meanwhile, or a stop, leaves
          // the fixed words, so the publication queue is never held after the work has failed.
          let wait: ReturnType<typeof setTimeout> | undefined;
          let stop: (() => void) | undefined;
          const secrets = await Promise.race([
            this.exports.publicationSecrets(s),
            new Promise<{ failed: string }>((resolve) => {
              stop = () => resolve({ failed: 'unread' });
              wait = setTimeout(stop, TOOLS_SECRETS_MS);
              run.signal.addEventListener('abort', stop, { once: true });
            })
          ]).finally(() => {
            clearTimeout(wait);
            if (stop) run.signal.removeEventListener('abort', stop);
          });
          if (run.signal.aborted) return stopped();
          return {
            ok: false,
            code: 'tools',
            message:
              'values' in secrets
                ? redactSecrets(lacking, [...(credential ? [credential.token] : []), ...secrets.values])
                : 'The build tools for the host couldn’t be added, so nothing was pushed. Publish again.'
          };
        }
      }
      const prepared = await this.exports.preparePublicationNow(s, run.signal, after, author, publishing);
      if (run.signal.aborted) return stopped();
      // A branch another Git held, or a worker out of time, is said as such: trying again may be all it takes (#4625).
      if (!prepared.ok) return { ok: false, code: prepared.code ?? 'not-prepared', message: prepared.message };
      let notSent: (() => Promise<void>) | null = null;
      const sending = async () => void (notSent = s ? await this.exports.publishSending(s, 'git', bindingId) : null);
      const pushed = await this.pushPublicationNow(s, {
        commit: prepared.commit,
        signal: run.signal,
        binding: bindingId,
        sending,
        ...(after?.adopted ? { over: after.commit } : {})
      });
      if (!pushed.ok) {
        if (pushed.code !== 'outcome-unknown') await (notSent as (() => Promise<void>) | null)?.();
        if (s) await this.exports.refreshPublishing(s);
        // Stopped before anything was sent; a push stopped once sent stays unknown (outcome-unknown), for Check to settle.
        return run.signal.aborted && (pushed.code === 'cancelled' || pushed.code === 'closed') ? stopped() : shownRemoteFailure(pushed);
      }
      const warnings = publishing.warnings;
      if (publishing.sent) {
        const delivered = { bindingId, url: binding.url, delivery: pushed.commit, publishedAt: new Date().toISOString() };
        await this.exports.recordPublished(s, 'git', 'Git', delivered, publishing.sent, (...said) => warnings.push(...said));
        // The addresses it delivered, so a page, post or archive that moves from one keeps it working (#890, #3093).
        if (publishing.live) {
          const warn = (...said: string[]) => warnings.push(...said);
          await this.exports.notePublished(s, publishing.live, warn, undefined, publishing.day);
        }
      }
      await this.exports.refreshPublishing(s);
      return {
        ok: true,
        commit: pushed.commit,
        uploaded: pushed.uploaded,
        reconciled: pushed.reconciled,
        ...(warnings.length ? { warnings } : {})
      };
    };
    return this.exports
      .onePublication(() =>
        timed('controller.gitRemotePublish', publish, (x) => ({ ok: x?.ok ?? false, ...(x && !x.ok ? { code: x.code } : {}) }))()
      )
      .finally(() => {
        publishing.held.forEach((release) => release());
        if (this.gitPublishRun === run) this.gitPublishRun = null;
      });
  }

  /**
   * Bring the publications made elsewhere that the host's branch holds after the last one here into the open project
   * (#3896, `ahead`), through connection `bindingId`, from the publication `local` to the host's `tip`, both as the
   * author was shown them: the publication branch here moves to the host's, and nothing is sent. The website itself is
   * left as it is, and the next publish builds on what was brought in. Stopped as a publish is (gitRemoteCancel).
   */
  gitRemotePull(request: unknown): Promise<GitRemotePullResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    if (typeof r.bindingId !== 'string' || !r.bindingId)
      return Promise.resolve({ ok: false, code: 'invalid', message: 'Choose the repository to pull from.' });
    if (typeof r.local !== 'string' || !OID_RE.test(r.local) || typeof r.tip !== 'string' || !OID_RE.test(r.tip))
      return Promise.resolve({ ok: false, code: 'invalid', message: 'Check the branch again, then pull.' });
    const closed: GitRemoteFailure = {
      ok: false,
      code: 'closed',
      message: 'The project was closed before the host’s publications were brought in.'
    };
    if (typeof r.opening !== 'string' || !this.context.workspaceKey || r.opening !== this.context.workspaceKey)
      return Promise.resolve(closed);
    if (this.gitPublishRun) return Promise.resolve({ ok: false, code: 'busy', message: 'The website is already being pushed.' });
    const { bindingId, local, tip } = r as { bindingId: string; local: Oid; tip: Oid };
    const s = this.context.session;
    const run = new AbortController();
    this.gitPublishRun = run;
    const stopped = (): GitRemoteFailure =>
      run.signal.reason === STOPPED ? { ok: false, code: 'cancelled', message: 'Pulling was stopped, so nothing was changed.' } : closed;
    const pull = async (): Promise<GitRemotePullResult> => {
      if (run.signal.aborted) return stopped();
      const blocked = await this.remoteBlocked(s);
      if (blocked || !s) return shownRemoteFailure(blocked!);
      let state: RemoteState | null;
      try {
        state = await readRemoteState(s.dir);
      } catch (e) {
        return shownRemoteFailure(remoteFailed(e));
      }
      if (!state) return { ok: false, code: 'not-bound', message: 'This project is not connected to a Git repository.' };
      if (state.binding.id !== bindingId) return { ok: false, code: 'not-bound', message: BINDING_CHANGED };
      const { binding } = state;
      let credential: Awaited<ReturnType<RemoteCredentialStore['resolve']>> = null;
      try {
        credential = await this.remoteCredentials.resolve(binding.id, this.credentialOwner(s, binding));
        if (!credential)
          return {
            ok: false,
            code: 'auth-rejected',
            message: 'No credential is saved for this project here, so the host was not asked. Connect the project to its repository again.'
          };
        const held = credential;
        const pulled = await this.remoteTransport.pull(s.dir, {
          endpoint: binding.url,
          binding: binding.id,
          ref: publishBranchRef(binding.branch),
          credentials: async (url) => (url === binding.url ? held : null),
          signal: run.signal,
          local,
          tip
        });
        if (run.signal.aborted) return stopped();
        // Closed, or taken over by another app, while the host was read: the publication branch is not moved.
        const after = await this.remoteBlocked(s);
        if (after) return shownRemoteFailure(after);
        // Only from the publication the author was shown: one prepared here since is never left behind unseen.
        // Stopped while it waited for the project's other writes: the branch is not moved.
        let waitedOut = false;
        const moved = await this.context
          .writeFence(s)(async () => {
            if (run.signal.aborted) waitedOut = true;
            else await this.exports.repository(s.dir).advanceRef(PUBLISH_BRANCH, pulled.commit, local);
          })
          .catch((e: unknown) =>
            Promise.reject(
              e instanceof GitError && e.code === 'conflict'
                ? new GitError(
                    'conflict',
                    'A publication was prepared here since the branch was checked, so nothing was brought in. Check it again.',
                    e.actual
                  )
                : e
            )
          );
        if (waitedOut) return stopped();
        if (!moved) {
          // Not this app's to write now: closed meanwhile, or taken over.
          const blocked = await this.remoteBlocked(s);
          return blocked ? shownRemoteFailure(blocked) : { ok: false, code: 'read-only', message: READ_ONLY };
        }
        await this.exports.refreshPublishing(s);
        return { ok: true, commit: pulled.commit };
      } catch (e) {
        if (run.signal.aborted) return stopped();
        return shownRemoteFailure(remoteFailed(e, credential ? [credential.token] : []));
      }
    };
    return this.exports
      .onePublication(() =>
        timed('controller.gitRemotePull', pull, (x) => ({ ok: x?.ok ?? false, ...(x && !x.ok ? { code: x.code } : {}) }))()
      )
      .finally(() => {
        if (this.gitPublishRun === run) this.gitPublishRun = null;
      });
  }
}
