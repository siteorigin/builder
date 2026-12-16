/**
 * Opening a project: what was chosen or dropped, whether its setup files are trusted, the open itself with its preview
 * started early, and the publication that goes on once the project shows. An open of another folder closes the project
 * before it (ProjectLifecycle.makeWay) only once its own is ready to show.
 */
import { dialog } from 'electron';
import { heldSampleReviews } from '../project/held-sample-reviews';
import { existsSync, promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import type { LocalWorkspaceState, DamagedProject, SourceSyncStatus, TrustRequest } from '@shared/api';
import { themePinProblem } from '@catalogue/index';
import { adoptionProblem, themeRepairable, type ThemeAdoption } from '../packs/missing-theme';
import { lockPins } from '../packs/kept-releases';
import { EXPORT_HISTORY_FILE, readExportHistory, type ExportHistory } from '../export-history';
import { aroundChosen, notAProject } from '../near-project';
import { HistoryUnavailableError, NO_LOCK, ProjectLockedError, ProjectSession, ThemeUnavailableError } from '../project/session';
import { otherProjectIn, replacedReopenMessage } from '../project/replaced-project';
import { MANIFEST_FILE, InconsistentProjectError, ProjectFormatError } from '../project/documents';
import { trustSummary } from '../project/trust-summary';
import { repairsOpened } from '../project/repair';
import { readSourceSyncStatus, SOURCE_SYNC_FILE } from '../sources/sync-status';
import { canonicalDir } from '../../runtime/policy';
import { addRecent, isTrusted, wasTrusted, loadSettings, movedFrom, trust, recentUnavailable } from '../settings';
import { projectDisplayName } from '@shared/project-name';
import { themeHolds } from '../packs/theme-holds';
import { perf, timed } from '../perf';
import { trace, traced } from '../trace';
import type { ControllerContext, Coordinators } from './context';
import { configHash } from './shared';
import type { OpenResult } from './support';
import type { WarmRuntime } from './early-previews';
import {
  openProjectDialog,
  findFolderDialog,
  droppedWordPress,
  droppedWebsite,
  chosenFolder,
  isZipFile,
  projectNotFound,
  readManifestSummary,
  differentProject
} from './chosen-project';
import { workspaceUnread, reviewsTaken, INSTANCE_ID, inFolder, openFailure } from './opening-shared';

/**
 * The saved workspace with the page at `route` as the one shown, when the project has a page at that address; otherwise
 * as it was, and the author is told why (an open note, shown as the project opens).
 */
export function linkedPage(
  session: Pick<ProjectSession, 'state' | 'openNotes'>,
  workspace: LocalWorkspaceState,
  route: string
): LocalWorkspaceState {
  const pages = session.state.pages;
  const id = Object.keys(pages).find((k) => pages[k].route === route);
  if (id) return { ...workspace, pageId: id };
  session.openNotes.push(
    `The link asked for the page at ${route}, which this project doesn’t have, so the project opens where it was left.`
  );
  return workspace;
}

export class ProjectOpening {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** The setup files each trust prompt was shown for, by folder (configHash): trusting allows those alone (#6371). */
  trustAsked = new Map<string, string>();

  /**
   * Every open under way, so its window going can call it off. Once an open starts checking the
   * canonical folder for cloud-only files, fetching its picture need not start the same scan again.
   */
  openAborts = new Map<AbortController, string | undefined>();

  /**
   * Open a project folder, or a project ZIP file (#263). With no path, the author chooses one (`folder`: a folder).
   * `replaces` is the missing recent entry the author is finding this project for (#217): see addRecent. `page`: the
   * address of the page a siteorigin:// link asked to show (#4578), carried through a trust prompt.
   * `separately`: the ID of another project than that entry's, which the author was told of and opens all the same (#6371).
   */
  open(
    dirArg?: string,
    opts: { folder?: boolean; replaces?: string; separately?: string; dropped?: boolean; recent?: boolean; page?: string } = {}
  ): Promise<OpenResult> {
    return timed(
      'controller.open',
      () => this.openNow(dirArg, opts),
      (r) => ({ ok: r?.ok ?? false })
    )();
  }

  private async openNow(
    dirArg: string | undefined,
    opts: { folder?: boolean; replaces?: string; separately?: string; dropped?: boolean; recent?: boolean; page?: string }
  ): Promise<OpenResult> {
    // Called off from the start, so a window that goes while its picker is up never gets a ZIP file unpacked for it.
    const abort = new AbortController();
    this.openAborts.set(abort, undefined);
    // The preview started for the project pointed at on Welcome is this open's when it opens that project, and stops
    // now when it opens anything else; taken in this same turn, so no other open, and no later pointing, can have it.
    const warm = this.peers.earlyStarts.takeWarm(dirArg, opts);
    // Every exit is a structured result: a thrown error would reject the IPC call and leave the Welcome screen busy.
    try {
      // Chosen from Open Recent (#4146): a listed folder that no longer holds a project (moved, renamed, deleted, a file
      // now where it was, or a share that has stopped answering) is not opened, nor read as a ZIP file; the screen looks
      // for it as Find folder… does (#217). Nor is anything opened for a window that went while it was checked.
      if (opts.recent && dirArg !== undefined && (await recentUnavailable(dirArg))) return { ok: false, missing: true };
      if (abort.signal.aborted) return { ok: false };
      return await this.openChosen(
        dirArg,
        opts.folder === true,
        abort,
        opts.replaces,
        warm,
        opts.dropped === true,
        opts.recent === true,
        opts.page,
        opts.separately
      );
    } catch (e) {
      return { ok: false, message: openFailure(e, dirArg) ?? `Could not open the project: ${(e as Error).message}` };
    } finally {
      this.openAborts.delete(abort);
      // Not taken over (the open failed, asked for trust first, opened read-only, or its preview started afresh): it stops.
      if (warm && !warm.adopted) void this.peers.earlyStarts.endWarm(warm);
    }
  }

  private async openChosen(
    dirArg: string | undefined,
    folder: boolean,
    abort: AbortController,
    replaces?: string,
    warm?: WarmRuntime | null,
    dropped = false,
    recent = false,
    page?: string,
    separately?: string
  ): Promise<OpenResult> {
    let dir = dirArg;
    if (!dir) {
      const win = this.context.getWindow();
      const finding = replaces === undefined ? undefined : (await loadSettings()).recents.find((r) => r.dir === replaces)?.name;
      const r = await dialog.showOpenDialog(win!, replaces === undefined ? openProjectDialog(folder) : findFolderDialog(finding));
      if (r.canceled || !r.filePaths[0]) return { ok: false };
      dir = r.filePaths[0];
      if (basename(dir) === MANIFEST_FILE) dir = join(dir, '..');
    }
    // Open Recent's folder that became something else since openNow looked: still missing, never a ZIP file (#4146).
    if (recent && !existsSync(join(dir, MANIFEST_FILE))) return { ok: false, missing: true };
    if (await isZipFile(dir)) {
      if (replaces !== undefined)
        return { ok: false, message: 'Choose the folder the project is in now. A ZIP file would make a new copy of it.' };
      return this.peers.unpacker.openZip(dir, abort, dropped);
    }
    if (!existsSync(join(dir, MANIFEST_FILE))) {
      // A project folder that lost only its manifest, with saved versions that can still be read, is a damaged project
      // (#6370): offered those versions to restore from, as for a manifest that can't be read. Nothing is written to see.
      const lost = await this.peers.damaged.lostManifest(dir, abort.signal);
      if (abort.signal.aborted) return { ok: false };
      if (lost) return lost;
      // A file dropped on Welcome that Import reads as a WordPress site starts a new project from it (#3698).
      if (dropped && abort.signal.aborted) return { ok: false };
      const wordpress = dropped ? await droppedWordPress(dir) : null;
      // Its window went while the file was looked at: nothing is offered.
      if (abort.signal.aborted) return { ok: false };
      if (wordpress && 'damaged' in wordpress) return { ok: false, message: wordpress.damaged };
      if (wordpress) return { ok: false, wordpress };
      // A plain website's folder (#4562), never one SiteOrigin Studio exported (notAProject says what that is): dropped,
      // handed to the app, or chosen with Open project… (#4563), where its sections would otherwise be offered as sites.
      // Chosen, a folder inside a project offers that project first (#1433), whatever it holds.
      const chooser = dirArg === undefined && replaces === undefined;
      if (!dropped && chooser) {
        const { said } = await aroundChosen(dir);
        if (abort.signal.aborted) return { ok: false };
        if (said) return { ok: false, ...said };
      }
      const website = dropped || chooser ? await droppedWebsite(dir) : null;
      if (abort.signal.aborted) return { ok: false };
      if (website) return { ok: false, website };
      // A folder dropped on the window or handed to the app (#4563), or chosen with Open project…, that holds projects
      // or websites further down offers them to choose from; one inside a project offers that project (#1433).
      if (dropped || chooser) {
        const chosen = await chosenFolder(dir, abort.signal, dropped);
        return abort.signal.aborted ? { ok: false } : { ok: false, ...chosen };
      }
      // A folder or file chosen with Find folder… is most often beside the project: the project is named and offered.
      if (dirArg === undefined) return { ok: false, ...(await notAProject(dir)) };
      return { ok: false, message: projectNotFound(dir) };
    }
    // A project reached through a link (macOS: /var is /private/var) is opened by its real path. Trust is never
    // carried over from the linked name: that link could since have been pointed at a different folder.
    dir = canonicalDir(dir);
    trace('open', `asked to open ${dir}`);
    // Before anything of the project is read: its configuration is, next.
    this.openAborts.set(abort, dir);
    const offloaded = await this.peers.unpacker.downloadOffloaded(dir, abort);
    if (offloaded) return offloaded;
    // Another project than the one looked for (two clients' of one name, say) is said before it is trusted or opened.
    const looked = replaces === undefined ? null : await readManifestSummary(dir);
    const different = replaces === undefined ? null : await differentProject(dir, replaces, separately);
    if (abort.signal.aborted) return { ok: false };
    if (different) return different;
    if (!(await isTrusted(dir, await configHash(dir)))) {
      // The trust prompt names the project, so a manifest that cannot be read (a truncated copy, say) stops here.
      const manifest = await readManifestSummary(dir);
      trace('open', `not trusted: ${manifest.ok ? 'asking to trust it' : manifest.message}`);
      if (!manifest.ok)
        return manifest.damaged
          ? this.peers.damaged.damagedProject(dir, manifest.damaged, manifest.message)
          : { ok: false, message: manifest.message };
      // What it holds is said beside the warning (#2406), read without running anything.
      const [reason, summary] = await Promise.all([
        wasTrusted(dir).then((was): TrustRequest['reason'] => (was ? 'changed' : 'new')),
        trustSummary(dir)
      ]);
      // Read after the summary, so files changed while it was read are not trusted on what it says.
      this.trustAsked.set(dir, await configHash(dir));
      // Chosen with Find folder…, trust is asked for this very project, not whatever the folder holds by then (#6371).
      const found = replaces !== undefined && manifest.projectId ? { projectId: manifest.projectId } : {};
      return { ok: false, needsTrust: { dir, name: manifest.name, reason, summary, ...(page ? { page } : {}), ...found } };
    }
    return this.openTrusted(dir, { replaces, warm, page, project: looked?.ok ? looked.projectId : undefined });
  }

  /** Its window went: call off every project ZIP file being opened. Before a copy is in place, what it wrote is removed. */
  cancelOpen() {
    for (const abort of this.openAborts.keys()) abort.abort();
  }

  async trustAndOpen(
    opened: string,
    opts: { replaces?: string; projectId?: string; page?: string } = {}
  ): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    // Its window going calls off a download of the project's files, as for any open.
    const abort = new AbortController();
    this.openAborts.set(abort, undefined);
    try {
      const dir = canonicalDir(opened);
      trace('open', `trusted and opening ${dir}`);
      // Again: a cloud drive may have left files in the cloud only while the trust prompt was up (or it was never asked).
      this.openAborts.set(abort, dir);
      const offloaded = await this.peers.unpacker.downloadOffloaded(dir, abort);
      if (offloaded) return offloaded;
      const hash = await configHash(dir);
      if (opts.projectId && (await otherProjectIn(dir, opts.projectId)))
        return {
          ok: false,
          message: `The project in "${dir}" was replaced by another one, so it was not opened. Choose its folder again.`
        };
      // The folder asked about may also have become a link to another one, whose files were never shown.
      const asked = this.trustAsked.get(opened);
      if (asked !== undefined && (asked !== hash || dir !== opened))
        return { ok: false, message: `The setup files in "${dir}" changed, so it was not opened. Open it again to review them.` };
      await trust(dir, hash);
      return await this.openTrusted(dir, { replaces: opts.replaces, page: opts.page, project: opts.projectId });
    } catch (e) {
      return { ok: false, message: openFailure(e, opened) ?? `Could not open the project: ${(e as Error).message}` };
    } finally {
      this.openAborts.delete(abort);
    }
  }

  /**
   * Open a trusted project (openTrustedHeld), holding the registered themes until it is attached or the opening ends
   * (theme-holds.ts): its theme pin is checked against them and its files generated from them before the guard against
   * replacing a theme in use can see it, so an install or removal of a theme waits for it.
   */
  private async openTrusted(
    dir: string,
    opts: {
      force?: boolean | string;
      replaces?: string;
      warm?: WarmRuntime | null;
      page?: string;
      expect?: ProjectSession;
      adopt?: ThemeAdoption;
      /** The project the folder must still hold, by its ID: an Unlock reopens only the project open here (#6368). */
      project?: string;
    } = {}
  ): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    const releaseThemes = await themeHolds.hold();
    try {
      return await this.openTrustedHeld(dir, opts);
    } finally {
      releaseThemes();
    }
  }

  private async openTrustedHeld(
    dir: string,
    opts: {
      force?: boolean | string;
      replaces?: string;
      warm?: WarmRuntime | null;
      page?: string;
      expect?: ProjectSession;
      adopt?: ThemeAdoption;
      /** The project the folder must still hold, by its ID: an Unlock reopens only the project open here (#6368). */
      project?: string;
    }
  ): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    // A reopening asked for one session (reopenWithTheme) replaces only that one: another project opened, or this one
    // closed, while it waited for the themes, the read or leaving, stays as it is.
    const gone = () => !!opts.expect && (this.context.session !== opts.expect || this.peers.lifecycle.closing !== null);
    // What the project a reopening is for is called, to tell it from a different one found in its folder (#6368).
    const asked = opts.project && this.context.session ? projectDisplayName(this.context.session.state) : '';
    const GONE = { ok: false, message: 'The project was closed, so it was not reopened.' };
    if (opts.expect) {
      if (gone()) return GONE;
      // Checked again with the themes held, and its settings with them: the opening reads and checks its pin again. An
      // update the author asked for (#5350) is checked as the release it moves the project to instead.
      const pin = opts.adopt ? adoptionProblem(opts.expect.state, opts.adopt) : themePinProblem(opts.expect.state);
      if (pin) return { ok: false, message: pin };
      if (!(await isTrusted(dir, await configHash(dir))))
        return { ok: false, message: 'The project’s settings changed since it was trusted. Open it again to review them, then edit it.' };
      if (gone()) return GONE;
    }
    // Opening the folder that is open now (an unlock, say) reopens it: this app holds a folder's lock only once, so it
    // is left (what is being typed in it saved first) and closed before it opens again. Asked with the themes held, so
    // no theme change lands between the close and the reopening (a canceled install gives up its wait). A copy open
    // read-only for want of its theme holds no lock (ThemeUnavailableError lets it go), so its reopening opens beside it
    // like another project, and it stays open until an editable replacement has opened.
    else if (this.context.session?.dir === dir) {
      // Its manifest is read first, so a damaged one is explained with the project still open.
      const manifest = await readManifestSummary(dir);
      if (!manifest.ok)
        return manifest.damaged
          ? this.peers.damaged.damagedProject(dir, manifest.damaged, manifest.message)
          : { ok: false, message: manifest.message };
      // A different project put in its folder since (#6368) is never reopened in its place: that one is opened only by
      // choosing it. Looked for again once leaving is agreed, which can wait on the author for as long as they take.
      const replaced = async () => {
        const other = opts.project ? await otherProjectIn(dir, opts.project) : null;
        return other && { ok: false, message: replacedReopenMessage(other.name, asked) };
      };
      const before = await replaced();
      if (before) return before;
      if (!(await this.peers.lifecycle.mayLeave())) return { ok: false };
      const after = await replaced();
      if (after) return after;
      await this.peers.lifecycle.close();
    }
    // Any other project opens beside the one open now, which stays open, locked and previewing until the replacement
    // has opened: one that cannot be read leaves the author where they were.
    const since = this.peers.lifecycle.closings;
    // Opened from Welcome, the editor is given the project as soon as its documents are read and sound (attach, `shown`),
    // and its publication waits for that: generating and checking the website's files holds the main process for a
    // while. A project replacing another one (or another computer's shown as a guest) opens whole first, as before: its
    // handover (what is being typed saved, Keep editing, the close) comes after, and the new preview's start before it.
    let shown: () => void = () => {};
    const gate = new Promise<void>((r) => (shown = r));
    let ready!: (s: ProjectSession) => void;
    const readied = new Promise<{ session: ProjectSession; shownEarly: boolean }>(
      (r) => (ready = (session) => r({ session, shownEarly: true }))
    );
    const early = !this.context.session && !this.context.remote.active;
    const began = Date.now();
    trace(
      'open',
      `reading ${dir}${this.context.session ? ` (beside ${this.context.session.dir}, which stays open until it has opened)` : ''}`
    );
    // The picture kept from the project's last opening is checked against its files while they are read (#1766), and
    // the editor decodes it meanwhile, however the opening was asked for (a card fetched it already).
    if (this.peers.pictures.kept && !this.context.remote.active) {
      void this.peers.pictures.kept.check(dir, 3000);
      this.context.send('projects:opening', dir);
    }
    // A lock being taken in this folder for a warm start called off meanwhile is let go first, so this open never finds
    // it half written (and takes it for another app's).
    await this.peers.earlyStarts.leasings.get(dir);
    // A preview started for this project when it was pointed at is opened with the session holding its lock, so the lock
    // stays this app's from then until the project closes, and the opening's preview takes its server over.
    const warm = opts.warm && !opts.warm.ended && opts.warm.dir === dir && opts.warm.lease?.dir === dir ? opts.warm : null;
    if (warm) warm.handed = true;
    const preview = {
      prepare: (s: ProjectSession) => this.peers.earlyStarts.checkRuntime(s, warm),
      start: (s: ProjectSession) => this.peers.earlyStarts.prepareRuntime(s, warm),
      // An opening that fails stops whatever preview it had, the one started when it was pointed at too, before its lock goes.
      stop: async (s: ProjectSession) => {
        await this.peers.earlyStarts.dropEarly(s);
        if (warm && !warm.adopted && warm.lease === s) await this.peers.earlyStarts.endWarm(warm);
      }
    };
    const opening = ProjectSession.open(dir, INSTANCE_ID, {
      force: opts.force,
      projectId: opts.project,
      preview,
      sweepLater: true,
      ...(opts.adopt ? { adoptTheme: opts.adopt } : {}),
      // The texts its format scan read go with its lease, once: the open reads again whatever changed since.
      ...(warm?.lease ? { lease: warm.lease, scanned: warm.scan?.take() ?? null } : {}),
      ...(early ? { shown: (s: ProjectSession) => (ready(s), gate) } : {})
    });
    let session: ProjectSession;
    try {
      const first = await Promise.race([readied, opening.then((s) => ({ session: s, shownEarly: false }))]);
      session = first.session;
      trace(
        'open',
        `read in ${Date.now() - began}ms: revision ${typeof session.revision === 'number' ? session.revision : '?'}${session.readOnly ? ', read-only' : ''}, ${first.shownEarly ? 'shown before its publication' : 'opened whole'}`
      );
      if (first.shownEarly)
        void opening.then(
          () => trace('open', `publication done ${Date.now() - began}ms after the open began`),
          (e: unknown) => trace('open', `publication failed after ${Date.now() - began}ms: ${traced(e)}`)
        );
      // Shown before its publication: the preview waits for it (startRuntimeWork), the editor is told what it found.
      if (first.shownEarly) {
        this.publications.set(
          session,
          opening.then(
            () => undefined,
            () => undefined
          )
        );
        void this.afterPublication(session, opening).catch(() => undefined);
      }
    } catch (e) {
      trace('open', `could not be read after ${Date.now() - began}ms: ${(e as Error)?.constructor?.name ?? 'Error'}: ${traced(e)}`);
      const replacedBy = (e as { replacedBy?: string }).replacedBy;
      if (replacedBy !== undefined) return { ok: false, message: replacedReopenMessage(replacedBy, asked) };
      // A project another app is editing, whose theme is not here, or whose History can't be gone on from just now
      // (#6424), opens for inspection instead (spec 16.6, 18.1).
      const locked = e instanceof ProjectLockedError;
      const unread = e instanceof HistoryUnavailableError;
      if (locked || unread || e instanceof ThemeUnavailableError) {
        try {
          session = await ProjectSession.openReadOnly(dir, {
            reason: locked
              ? `${e.message} It is open read-only here. If that app is no longer running, unlock the project to edit it.`
              : unread
                ? e.message
                : `${e.message} It is open read-only.`,
            canUnlock: locked,
            lockToken: locked ? e.owner.token : undefined,
            ...(e instanceof ThemeUnavailableError ? { preview: `${e.message} The preview needs it too.` } : {}),
            ...(unread ? { preview: e.message } : {})
          });
          // As opening it for editing refuses one, which a saved version may repair: no History has anything to do with it.
          if (unread) session.assertConsistent();
          // A theme the catalogue could bring (#4993): its lock records the copy, and no theme the app ships has its ID,
          // unless that is a newer release SiteOrigin signed, which the project may be updated to (#5459).
          if (e instanceof ThemeUnavailableError && themeRepairable(session.state)) session.readOnly!.themeMissing = true;
        } catch (again) {
          // Behind another app's lock or an unreadable History, a damaged file is what really stops the project opening.
          if ((locked || unread) && again instanceof ProjectFormatError && again.damaged)
            return this.peers.damaged.damagedProject(dir, again.damaged, inFolder(again.message, dir));
          if (unread && again instanceof InconsistentProjectError)
            return this.peers.damaged.damagedProject(dir, { reason: again.message }, inFolder(again.message, dir));
          // Not open after all, so never said to be, read-only or not.
          return { ok: false, message: inFolder(unread ? (again as Error).message : e.message, dir) };
        }
      } else if (e instanceof ProjectFormatError) {
        if (e.damaged) return this.peers.damaged.damagedProject(dir, e.damaged, inFolder(e.message, dir));
        // Documents that each read but don't fit together (#6377) are still not opened, and offered its saved versions.
        if (e instanceof InconsistentProjectError)
          return this.peers.damaged.damagedProject(dir, { reason: e.message }, inFolder(e.message, dir));
        return { ok: false, message: inFolder(e.message, dir) };
      } else return { ok: false, message: openFailure(e, dir) ?? inFolder(`Could not open the project: ${(e as Error).message}`, dir) };
    }
    // Its own folder, moved (#6364): its automatic backups, kept by the folder they were set up in, go with it before
    // anything of this opening reads or writes them, and before its missing entry gives way. Not moved (the record
    // couldn't be written), the missing entry stays, so Find folder… can be chosen for it again.
    let moved: { id: string; from: string } | undefined;
    let keptFrom: { id: string; from: string; ids: string[] } | undefined;
    let replacedEntry = opts.replaces;
    if (replacedEntry !== undefined && !session.readOnly) {
      const id = session.state.manifest.projectId;
      const from = await movedFrom(dir, id, replacedEntry).catch(() => undefined);
      try {
        if (from !== undefined && (await this.peers.backups.moved(id, from, session.dir, session))) moved = { id, from };
      } catch {
        replacedEntry = undefined;
      }
      // And the text typed in it and kept on this computer, never saved (#6531), offered again in its new folder. Not
      // moved, the missing entry stays too, so Find folder… can try again.
      if (from !== undefined && this.peers.lifecycle.keptDrafts)
        try {
          const r = await this.peers.lifecycle.keptDrafts.move({ dir: from, projectId: id }, { dir: session.dir, projectId: id });
          if (r.moved.length) keptFrom = { id, from, ids: r.moved };
          // A newer version of one than the folder has, left where it was: its missing entry stays, the way back to it.
          if (r.behind) replacedEntry = undefined;
        } catch {
          replacedEntry = undefined;
        }
    }
    // A save the opening finished for a crash was never told of as saves are: owed a backup all the same (#6355), on
    // record before anything can drop this opening. Its note in the project goes only once it is (#6494): an opening the
    // app stops during before then, or one that can't write the record, leaves it owed to the next.
    if (session.finishedSaveOnOpen && (await this.peers.backups.owed(session).catch(() => false)))
      await session.backupOwedRecorded().catch(() => undefined);
    // A different project put in the folder while the one asked for closed (#6368) is never attached in its place.
    if (opts.project && session.state.manifest.projectId !== opts.project) {
      shown();
      await this.peers.earlyStarts.dropEarly(session);
      await session.close().catch(() => undefined);
      return { ok: false, message: replacedReopenMessage(projectDisplayName(session.state), asked) };
    }
    // A reopening to edit (reopenWithTheme) that would open read-only again (another app took the project, or its pin
    // is still not met) leaves the copy open now as it is, and says why.
    if (opts.expect && (session.readOnly || gone())) {
      const why = gone() ? GONE : { ok: false, message: session.readOnly!.reason };
      await this.peers.earlyStarts.dropEarly(session);
      await session.close().catch(() => undefined);
      return why;
    }
    // A project restored from a saved version (#3837), or whose restore stopped once it could be read (#6383), says where
    // its own files were kept, once it is open to edit.
    if (!session.readOnly) session.recoveryNotes.push(...(await repairsOpened(session.dir)));
    // Until attach takes it over, anything that ends this opening lets its publication go on (it waits under the lock).
    let handed = false;
    try {
      // Workspace layout and recents are conveniences: a broken file or a failed save never blocks opening.
      let workspace: LocalWorkspaceState = {};
      try {
        // Only an object is saved state: anything else in the file (`null`, a list) is read as none. A file that is
        // there but can't be read (EACCES, EISDIR) is none too, and unread: only a missing one is no saved state.
        const text = await fs.readFile(session.local('workspace.json'), 'utf8').then(
          (t) => (perf.count('files.read'), t),
          (e: NodeJS.ErrnoException) => {
            if (e?.code === 'ENOENT') return '{}';
            throw e;
          }
        );
        const saved: unknown = JSON.parse(text);
        if (saved && typeof saved === 'object' && !Array.isArray(saved)) workspace = saved as LocalWorkspaceState;
        else workspaceUnread.add(session);
      } catch {
        workspace = {};
        workspaceUnread.add(session);
      }
      // What the sender of an exported project kept of its sample content (#6374) is kept here too, from the first
      // snapshot on; attachShown saves it with this workspace.
      const reviewed = await heldSampleReviews(dir);
      if (reviewed.length) {
        const own = Array.isArray(workspace.keptSampleContent) ? workspace.keptSampleContent : [];
        workspace = { ...workspace, keptSampleContent: [...new Set([...own, ...reviewed])] };
        reviewsTaken.add(session);
      }
      // How its sources last synced (#1859), read now so its first snapshot says so.
      const read = await readSourceSyncStatus(session.local(SOURCE_SYNC_FILE));
      if (read.unread) this.peers.sources.syncStatusUnread.add(session);
      const syncStatus = read.statuses;
      // And its exports from this computer (#2137), so its first snapshot lists them and says what changed since.
      const kept = await readExportHistory(session.local(EXPORT_HISTORY_FILE));
      if (kept.unread) this.peers.exports.exportHistoryUnread.add(session);
      // The copy a reopening replaces still the open project, after reading its local files.
      const way = gone()
        ? GONE
        : await this.peers.lifecycle.makeWay(since).catch((e: Error) => ({
            ok: false,
            message: `The open project could not be closed: ${e.message}`
          }));
      trace('open', way.ok ? 'attaching' : `not attached: ${way.message ?? 'the project open now stays'}`);
      if (!way.ok) {
        shown();
        await this.peers.earlyStarts.dropEarly(session);
        await session.close().catch(() => undefined);
        // Not opened, so its missing entry stays: its backups go back to the folder it names.
        if (moved) await this.peers.backups.moved(moved.id, session.dir, moved.from).catch(() => undefined);
        // Its kept drafts too: those it moved, and none the folder had of its own.
        if (keptFrom && this.peers.lifecycle.keptDrafts)
          await this.peers.lifecycle.keptDrafts
            .move({ dir: session.dir, projectId: keptFrom.id }, { dir: keptFrom.from, projectId: keptFrom.id }, keptFrom.ids)
            .catch(() => undefined);
        return way;
      }
      handed = true;
      // The page a siteorigin:// link asked for (#4578) is the one shown, when the project has a page at that address.
      if (opts.page) workspace = linkedPage(session, workspace, opts.page);
      this.attachOpened(session, workspace, shown, syncStatus, kept.history);
    } finally {
      if (!handed) shown();
    }
    // Only an opening that is listed takes over a missing entry: one open read-only leaves the list as it was.
    if (!session.readOnly)
      await addRecent(
        dir,
        projectDisplayName(session.state),
        session.state.manifest.projectId,
        replacedEntry,
        lockPins(session.state)
      ).catch(() => undefined);
    trace('open', `answered ok ${Date.now() - began}ms after the open began`);
    // Taken over while it was handed over (its heartbeat saw another app's lock): open, but not to edit.
    if (opts.expect && session.readOnly) return { ok: false, message: session.readOnly.reason };
    // An unlock that could not take the lock (#6473) reopens the project read-only as before, and says it did not unlock.
    if (opts.force && session.readOnly) return { ok: false, message: `The project was not unlocked. ${session.readOnly.reason}` };
    return { ok: true };
  }

  /** Attach a session opened by openTrusted, closing it again, and saying so, should that fail. */
  private attachOpened(
    session: ProjectSession,
    workspace: LocalWorkspaceState,
    shown: () => void,
    syncStatus: Record<string, SourceSyncStatus>,
    history?: ExportHistory
  ) {
    // Attached in the same turn as the switch (attach makes it the open project before it waits on anything), so no
    // other switch can come between the two.
    void this.peers.lifecycle.attach(session, workspace, null, shown, syncStatus, history).catch(async (e) => {
      trace('open', `attaching failed: ${traced(e)}`);
      await this.peers.earlyStarts.dropEarly(session);
      if (this.context.session === session) await this.peers.lifecycle.close();
      else await session.close();
      this.context.send('runtime:status', { state: 'error', message: `The project could not be opened: ${(e as Error).message}` });
    });
  }

  /**
   * Reopen the project `opening` names for editing, once the theme it was open read-only for want of is installed
   * (#4993). Only that opening is reopened, and only while its pin is met by the themes registered now; the opening
   * reads the project and checks its pin again.
   */
  async reopenWithTheme(opening: string, adopt?: ThemeAdoption): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    const s = this.context.session;
    if (!s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing || !s.readOnly?.themeMissing)
      return { ok: false, message: 'The project was closed, so it was not reopened.' };
    // Its trust (its settings are part of what was trusted) and its pin are checked in the opening, with the themes held.
    // An update to the release installed (#5350) is recorded in its theme lock there, under the project's lock.
    return this.openTrusted(s.dir, { expect: s, project: s.state.manifest.projectId, ...(adopt ? { adopt } : {}) });
  }

  /** Take over a project another app holds (the user confirmed it is not running) and reopen it for editing. */
  async unlock(): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    const s = this.context.session;
    if (!s?.readOnly?.canUnlock) return { ok: false, message: 'This project is not locked.' };
    // Reopening closes this read-only session: a page being added in it is settled (or kept) first (see openTrusted).
    // Only the owner the user was shown is displaced: if another app took the project since, it is shown instead.
    // Only the project open here: a different one found in its folder is not unlocked (#6368).
    return this.openTrusted(s.dir, { force: s.readOnly.lockToken ?? NO_LOCK, project: s.state.manifest.projectId });
  }

  /** The publications of openings shown before them (openTrusted), each settled once it is done, never rejected. */
  publications = new WeakMap<ProjectSession, Promise<void>>();

  /**
   * Once the publication of an opening shown before it is done: what it found in the generated files (conflicts) shown,
   * or, should the opening itself fail after all, the project closed.
   */
  private async afterPublication(session: ProjectSession, opening: Promise<ProjectSession>): Promise<void> {
    const before = JSON.stringify(session.shownConflicts);
    try {
      await opening;
    } catch (e) {
      await this.peers.earlyStarts.dropEarly(session);
      if (this.context.session === session) await this.peers.lifecycle.close().catch(() => undefined);
      else await session.close().catch(() => undefined);
      this.context.send('runtime:status', { state: 'error', message: `The project could not be opened: ${(e as Error).message}` });
      return;
    }
    if (this.context.session !== session || this.peers.lifecycle.closing) return;
    if (JSON.stringify(session.shownConflicts) !== before) this.peers.snapshots.broadcast();
    // A folder the watch could not be put on when the project was attached (src/lib/siteorigin, static/), made since by
    // the publication: watched now, with a full look taken soon (what the watches being replaced were about to look at
    // goes with them), and the library's files looked at again.
    if ([...this.peers.external.unwatched].some((rel) => existsSync(join(session.dir, rel)))) {
      this.peers.external.watchExternalChanges(session, { owed: true, look: true });
      void this.peers.external.checkAssetFiles(session);
    }
  }
}
