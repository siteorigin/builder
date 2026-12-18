/**
 * Taking up where a project published before, as a copy or in another folder: what is found, offered and adopted
 * (#5720).
 */
import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { runsOnNode } from '@shared/deploy-target';
import { ProjectSession } from '../project/session';
import { readRemoteState, writeRemoteState, type RemoteState } from '../remote/binding';
import { readFormerDeployBindings, writeDeployBindings } from '../hosting/binding';
import type {
  HostingPublishMode,
  HostingBinding,
  HostingBindings,
  AdoptPublishingRequest,
  AdoptPublishingResult,
  FormerPublishingResult,
  HostingFailure
} from '@shared/hosting';
import { holdsSecretValue } from '@shared/sources';
import { canonicalDir } from '../../runtime/policy';
import { READ_ONLY, sameBinding } from './shared';
import { HostingAccess } from './hosting-access';
import { WebServerSetup } from './hosting-web-server';

/** Offers and adopts where a project published before. */
export class FormerPublishing extends WebServerSetup {
  /**
   * The targets the open project published to from another folder (#2654): its deployment target, and its Git
   * repository's credential, kept for the folder it was in. `copy` when either folder is still there (or can't be
   * told to be gone): the original still publishes there. Null when there are none, or the project is open read-only.
   */
  private async formerPublishing(s: ProjectSession): Promise<{
    copy: boolean;
    host: { bindings: HostingBindings; binding: HostingBinding; dir: string } | null;
    git: { state: RemoteState; dir: string } | null;
  } | null> {
    if (s.readOnly) return null;
    const owner = this.deployOwner(s);
    const kept = await readFormerDeployBindings(s.dir, owner).catch(() => null);
    let host: { bindings: HostingBindings; binding: HostingBinding; dir: string } | null = null;
    // A target edited by hand to name a token is never offered, as hostingBinding never shows one. Each way of
    // publishing's target is kept (#2530); the one named to the author is Site settings › Deployment's, else the other.
    if (kept) {
      const tokens = await this.hostingSecretValues().catch(() => null);
      const clean = (b: HostingBinding | null) => (b && tokens && !holdsSecretValue(HostingAccess.bindingText(b), tokens) ? b : null);
      const bindings: HostingBindings = { static: clean(kept.bindings.static), full: clean(kept.bindings.full) };
      const mode: HostingPublishMode = runsOnNode(s.state.site) ? 'full' : 'static';
      const binding = bindings[mode] ?? bindings[mode === 'full' ? 'static' : 'full'];
      if (binding) host = { bindings, binding, dir: kept.dir };
    }
    let git: { state: RemoteState; dir: string } | null = null;
    const state = await readRemoteState(s.dir).catch(() => null);
    if (state) {
      const credOwner = this.git.credentialOwner(s, state.binding);
      // Signed in here already: nothing to offer.
      const here = await this.git.remoteCredentials.resolve(state.binding.id, credOwner).catch(() => null);
      const dir = here ? null : await this.git.remoteCredentials.former(state.binding.id, credOwner).catch(() => null);
      if (dir) git = { state, dir };
    }
    if (!host && !git) return null;
    const there = async (dir: string) => {
      try {
        await fs.stat(dir);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        // Gone: moved or renamed. Anything else (no access, say) may be the original, so it counts as there.
        if (code === 'ENOENT' || code === 'ENOTDIR') return false;
        return true;
      }
      // The same folder by another way to it: not a copy.
      return canonicalDir(dir) !== owner.dir;
    };
    const copy = (!!host && (await there(host.dir))) || (!!git && (await there(git.dir)));
    return { copy, host, git };
  }

  /** What the author was last shown of the targets the open project published to from another folder: exactly what a yes keeps. */
  formerOffer: { s: ProjectSession; opening: string; seen: string } | null = null;

  /** Everything an offer of former targets rests on: whether it is a copy, the targets, and the folders they were kept for. */
  private static formerSeen(f: NonNullable<Awaited<ReturnType<FormerPublishing['formerPublishing']>>>): string {
    return JSON.stringify({
      copy: f.copy,
      host: f.host && { dir: f.host.dir, bindings: f.host.bindings },
      git: f.git && { dir: f.git.dir, binding: f.git.state.binding }
    });
  }

  /** Where the open project published to from the folder it was in before, for its author to confirm (#2654), or null. */
  async publishingFormer(): Promise<FormerPublishingResult> {
    const s = this.context.session;
    const opening = this.context.workspaceKey;
    if (!s || !opening || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    const former = await this.formerPublishing(s);
    if (this.context.session !== s || this.context.workspaceKey !== opening)
      return { ok: false, code: 'closed', message: 'No project open.' };
    this.formerOffer = former ? { s, opening, seen: FormerPublishing.formerSeen(former) } : null;
    if (!former) return { ok: true, former: null };
    const { host, git } = former;
    return {
      ok: true,
      former: {
        copy: former.copy,
        host: host && { bindingId: host.binding.id, provider: host.binding.provider, siteName: host.binding.siteName },
        git: git && { bindingId: git.state.binding.id, url: git.state.binding.url, branch: git.state.binding.branch }
      }
    };
  }

  /**
   * Keep publishing where the open project published to from the folder it was in before (#2654), at its author's
   * word: only the targets they were last shown (publishingFormer), as they were shown, in the opening they were shown
   * in, and only as the move or copy they were told of; anything changed since asks again. Moved or renamed, the
   * targets are kept for this folder as they were, receipts and all. A copy gets targets of its own, the same site and
   * repository under new bindings with nothing known of them yet, and the original's are left as they are, so it
   * still publishes there too. All of it is checked and written while this app holds the project, with no publish or
   * variable being set under way.
   */
  publishingAdopt(request: unknown): Promise<AdoptPublishingResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Partial<AdoptPublishingRequest>;
    if (
      typeof r.opening !== 'string' ||
      typeof r.copy !== 'boolean' ||
      (r.host !== null && typeof r.host !== 'string') ||
      (r.git !== null && typeof r.git !== 'string') ||
      (r.host === null && r.git === null)
    )
      return Promise.resolve({ ok: false, code: 'invalid', message: 'Say which targets to keep publishing to.' });
    const s = this.context.session;
    if (!s || r.opening !== this.context.workspaceKey) return Promise.resolve({ ok: false, code: 'closed', message: 'No project open.' });
    const changed: HostingFailure = {
      ok: false,
      code: 'not-bound',
      message: 'Where this project published to changed before it was kept, so nothing was changed. Check it again.'
    };
    const busyNow: HostingFailure = {
      ok: false,
      code: 'busy',
      message: 'Wait for the publish, or the change being made at the host, to finish, then try again.'
    };
    return this.exports.onePublication(async (): Promise<AdoptPublishingResult> => {
      const blocked = await this.git.remoteBlocked(s);
      if (blocked) return blocked as HostingFailure;
      if (this.hostingRun || this.settingEnv(s)) return busyNow;
      // Read again, the old folders looked for again: a move whose old folder is back (a copy now), or targets or
      // folders other than those shown, keep nothing. Looked for outside the project's writes, so an old folder on a
      // volume that stopped answering never holds up its saves. Whatever this says, the old folder's credential stays.
      const former = await this.formerPublishing(s);
      const offer = this.formerOffer;
      if (!former || !offer || offer.s !== s || offer.opening !== r.opening || offer.seen !== FormerPublishing.formerSeen(former))
        return changed;
      if ((former.host?.binding.id ?? null) !== r.host || (former.git?.state.binding.id ?? null) !== r.git || former.copy !== r.copy)
        return changed;
      const { copy } = former;
      let out: AdoptPublishingResult = changed;
      const wrote = await this.context
        .writeFence(s)(async () => {
          if (this.hostingRun || this.settingEnv(s)) return void (out = busyNow);
          let git = false;
          if (former.git) {
            const { state, dir } = former.git;
            const credOwner = this.git.credentialOwner(s, state.binding);
            const failed: HostingFailure = {
              ok: false,
              code: 'failed',
              message: 'The Git repository’s credential could not be kept for this folder, so nothing was changed. Try again.'
            };
            // A binding of its own for this folder, signed in with the credential kept for the old one, which stays: a
            // folder that looked moved may be the original on a volume that is offline. Moved or renamed, what is known
            // of the repository still holds; a copy starts with nothing known of it.
            const id = `rb_${randomBytes(12).toString('hex')}`;
            const kept = await this.git.remoteCredentials.adopt(state.binding.id, dir, id, credOwner).catch(() => null);
            if (kept === null) return void (out = failed);
            if (!kept) return;
            // Read again just before it is written, so a change made meanwhile (a sync of the folder, say) is never undone.
            const now = await readRemoteState(s.dir).catch(() => null);
            if (!now || !sameBinding(now.binding, state.binding)) {
              await this.git.remoteCredentials.forget(id, credOwner).catch(() => undefined);
              return;
            }
            try {
              await writeRemoteState(
                s.dir,
                copy
                  ? { binding: { ...now.binding, id }, content: null, acknowledged: null, receipt: null }
                  : { ...now, binding: { ...now.binding, id } }
              );
            } catch {
              // Written, though not confirmed on disk: the project may name the new binding, so its credential goes only
              // when the project is read back naming another.
              const back = await readRemoteState(s.dir).then(
                (r) => ({ id: r?.binding.id ?? null }),
                () => null
              );
              // A file not there (its volume gone a moment) says nothing either way.
              if (back && back.id !== null && back.id !== id) await this.git.remoteCredentials.forget(id, credOwner).catch(() => undefined);
              if (back?.id !== id) return void (out = failed);
            }
            git = true;
          }
          let host = false;
          if (former.host) {
            // Only the target the author was shown (the way Site settings › Deployment publishes, else the other): the
            // other way's is chosen again here, never kept unseen. A copy gets its own, under a new binding with nothing
            // known of it yet.
            const was = former.host.binding;
            // Nor its preview (#3882), which the original may still publish live or discard.
            const kept: HostingBinding = copy
              ? { ...was, id: `hb_${randomBytes(12).toString('hex')}`, receipt: null, preview: undefined }
              : was;
            const next: HostingBindings = { static: null, full: null, [kept.mode]: kept };
            // Read again just before it is written, so a target changed or added meanwhile (a sync of the folder, say) is
            // never undone: anything other than what was offered keeps nothing.
            const now = await readFormerDeployBindings(s.dir, this.deployOwner(s)).catch(() => null);
            if (!now || now.dir !== former.host.dir || JSON.stringify(now.bindings) !== JSON.stringify(former.host.bindings)) {
              out = git
                ? {
                    ok: false,
                    code: 'failed',
                    message:
                      'This project now publishes to its Git repository here, but the site it published to changed meanwhile. Choose its site again.'
                  }
                : changed;
              return;
            }
            try {
              await writeDeployBindings(s.dir, this.deployOwner(s), next);
              host = true;
            } catch {
              out = {
                ok: false,
                code: 'failed',
                message: git
                  ? 'This project now publishes to its Git repository here, but the site it publishes to could not be saved. Choose its site again.'
                  : 'Where the project publishes to could not be saved.'
              };
              return;
            }
          }
          this.formerOffer = null;
          out = { ok: true, host, git };
        })
        .catch(() => null);
      if (wrote === null) return { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' };
      if (!wrote) return { ok: false, code: 'read-only', message: READ_ONLY };
      // What the editor says of the target (its preview in Share, #6991) follows the one kept here now.
      // (Assigned inside the write above, which TypeScript can't follow.)
      const done = out as AdoptPublishingResult;
      if (done.ok && done.host) await this.exports.refreshPublishing(s);
      return done;
    });
  }
}
