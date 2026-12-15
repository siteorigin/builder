/**
 * Getting a project's files onto this computer before it opens: unpacking a project ZIP file, one at a time, downloading
 * the files a cloud drive keeps only online, and what an unpacking left when the app was stopped before it was done.
 */
import { app, dialog, shell } from 'electron';
import { existsSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import type { InterruptedUnpack, Downloading, UnpackCancel, Unpacking } from '@shared/api';
import { slugify } from '@shared/routes';
import { UnpackRecords } from '../unpack-records';
import { expectedFolder, filesWritten, NOT_A_PROJECT_ZIP, readProjectZip, unpackProject, WEBSITE_ZIP, ZipError } from '../unzip';
import { trustSummary } from '../project/trust-summary';
import { downloadCloudOnly } from '../runtime/cloud-files';
import { canonicalDir } from '../../runtime/policy';
import { unservableLocation } from '../project-location';
import { untrust } from '../settings';
import { trace } from '../trace';
import type { ControllerContext, Coordinators } from './context';
import { configHash, isInside } from './shared';
import { defaultProjectsFolder, type OpenResult } from './support';
import { NEITHER_ZIP } from '../wordpress-start';
import { nativeText as t } from '../i18n';
import { droppedWordPress } from './chosen-project';
import { inFolder, actionable } from './opening-shared';

export class ProjectUnpacking {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /**
   * The open whose ZIP file is being unpacked now: the one the unpacking dialog's Cancel means, and whether its project
   * is already moving into its folder, too late for a cancel to stop it (#6450); `late` once a cancel was told so.
   */
  private unpacking: { abort: AbortController; placing: boolean; late: boolean } | null = null;

  /** The open whose project's files are being downloaded from a cloud drive now (#3413), by the id its dialog shows. */
  private downloading: { id: number; abort: AbortController } | null = null;

  /** The last id given a download, so a Cancel pressed for one that has ended never calls off another. */
  private downloads = 0;

  /** What unpacking a project ZIP file left when the app was stopped before it was done (#6451). */
  private unpacks = new UnpackRecords(() => join(app.getPath('userData'), 'unpacking'));

  /** Project ZIP files are opened one at a time, each after the last has finished or cleaned up. */
  private zipOpens: Promise<unknown> = Promise.resolve();

  /**
   * Open a project ZIP file (#263). A website export, or any other ZIP file, is explained instead. For an editable
   * project the author chooses where the working copy goes; it is unpacked into a new folder there (never into one that
   * exists) and then asks for trust like any project from another computer. The ZIP file is only read, and calling
   * off the folder picker or the unpacking leaves nothing behind. One is opened at a time: another waits until it is
   * done, so the unpacking dialog only ever describes one.
   */
  openZip(file: string, abort: AbortController, dropped = false): Promise<OpenResult> {
    const run = this.zipOpens.then(() => this.openZipNow(file, abort, dropped));
    this.zipOpens = run.catch(() => undefined);
    return run;
  }

  private async openZipNow(file: string, abort: AbortController, dropped = false): Promise<OpenResult> {
    if (abort.signal.aborted) return { ok: false };
    let project: Awaited<ReturnType<typeof readProjectZip>>;
    try {
      project = await readProjectZip(file);
    } catch (e) {
      // A WordPress backup dropped on Welcome may be one a project is never read from (too large for the classic list).
      if (dropped && abort.signal.aborted) return { ok: false };
      const wordpress = dropped && e instanceof ZipError ? await droppedWordPress(file) : null;
      if (dropped && abort.signal.aborted) return { ok: false };
      if (wordpress && 'damaged' in wordpress) return { ok: false, message: wordpress.damaged };
      if (wordpress) return { ok: false, wordpress };
      if (e instanceof ZipError) return { ok: false, message: e.message };
      if (actionable(e) === 'denied')
        return {
          ok: false,
          message: `SiteOrigin Studio does not have permission to read ${basename(file)}. Copy it into your projects folder (${defaultProjectsFolder()}), then open the copy.`
        };
      return { ok: false, message: `Could not read the ZIP file: ${(e as Error).message}` };
    }
    // Its window went while the ZIP file was read: no picker is shown over whatever replaced it.
    if (abort.signal.aborted) return { ok: false };
    if (project.kind === 'website') return { ok: false, message: WEBSITE_ZIP };
    if (project.kind !== 'project') {
      // Dropped on Welcome, it may be a WordPress site to start a new project from (#3698); otherwise Welcome says what
      // it takes. Open project… takes only projects.
      if (!dropped) return { ok: false, message: NOT_A_PROJECT_ZIP };
      const wordpress = await droppedWordPress(file);
      if (abort.signal.aborted) return { ok: false };
      if (wordpress && 'damaged' in wordpress) return { ok: false, message: wordpress.damaged };
      return wordpress ? { ok: false, wordpress } : { ok: false, message: NEITHER_ZIP };
    }
    const name = project.name || basename(file).replace(/\.zip$/i, '');
    const r = await dialog.showOpenDialog(this.context.getWindow()!, {
      title: t('dialogs.project.unpackTitle', { name }),
      message: t('dialogs.project.unpackMessage', { name }),
      defaultPath: existsSync(defaultProjectsFolder()) ? defaultProjectsFolder() : app.getPath('home'),
      buttonLabel: t('dialogs.project.unpackButton'),
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths[0] || this.context.quitting || abort.signal.aborted) return { ok: false };
    // Resolved first: a link or shortcut chosen as the folder must not lead into the open project (whose preview runs).
    const parent = canonicalDir(r.filePaths[0]);
    if (this.context.session && isInside(this.context.session.dir, parent))
      return { ok: false, message: 'Choose a location outside the open project’s folder.' };
    // Nothing is unpacked where the preview could not run (#1366).
    const unservable = unservableLocation(parent);
    if (unservable) return { ok: false, message: unservable };
    // A trust given to an earlier folder of the same name (since deleted) never carries over to this one.
    const slug = slugify(name) || 'website';
    // The empty folder an unpacking that was stopped left by this name goes first, so this copy gets the name (#6451).
    await this.unpacks.freeName(parent, slug);
    // The dialog names the folder it will be in, a number added already when a folder by its name is there.
    const folder = expectedFolder(parent, slug);
    // The dialog counts the files as they are written, a few times a second at most.
    let sent = 0;
    const progress = (done: number, total: number) => {
      const now = Date.now();
      if (done !== 0 && done !== total && now - sent < 150) return;
      sent = now;
      this.context.send('projects:unpacking', { name, dir: parent, folder, done, total } satisfies Unpacking);
    };
    const unpacked = filesWritten(project.entries, project.root);
    const log = this.unpacks.start({ name, zip: file, parent, root: project.root, unpacked });
    const unpacking = { abort, placing: false, late: false };
    const run = unpackProject(file, project, parent, slug, {
      signal: abort.signal,
      log,
      onPlacing: (placing) => (unpacking.placing = placing),
      beforePublish: async (dir, staged) => {
        const at = canonicalDir(dir);
        await untrust(at);
        // Nor do the backups recorded for a project once in a folder by that name: this copy has none yet (#6439). They
        // go back should the copy not land there (a full disk, a cancel): that project may return to the folder (#6472),
        // even after the app stops before it knows (#6533).
        return this.peers.backups.forgetFolder(at, staged);
      },
      onProgress: progress,
      handover: true
    });
    // Quitting calls it off and waits for it, as for a new project being made.
    this.peers.creation.creations.set(run, abort);
    this.unpacking = unpacking;
    progress(0, unpacked.length);
    let dir: string;
    try {
      dir = await run;
    } catch (e) {
      await log.end(null);
      // A damaged file, or files a cancelled unpacking could not remove, are explained; a cancel alone is not.
      if (e instanceof ZipError) return { ok: false, message: e.message };
      // Told it was too late to cancel, but the move failed and the copy was removed after all (#6450).
      if (unpacking.late)
        return { ok: false, message: `${name} was not unpacked: no copy of it was kept in ${parent}, and the ZIP file is unchanged.` };
      if (abort.signal.aborted) return { ok: false };
      const cause = actionable(e);
      if (cause === 'full')
        return {
          ok: false,
          message: `There is not enough space to unpack ${name} in ${parent}. Free up some space, or open the ZIP file again and choose a folder on another drive.`
        };
      if (cause === 'denied')
        return {
          ok: false,
          message: `SiteOrigin Studio does not have permission to write to ${parent}. Open the ZIP file again and choose another folder, such as your projects folder (${defaultProjectsFolder()}).`
        };
      return { ok: false, message: `Could not unpack ${name} into ${parent}: ${(e as Error).message}` };
    } finally {
      this.peers.creation.creations.delete(run);
      if (this.unpacking === unpacking) this.unpacking = null;
      this.context.send('projects:unpacking', null);
    }
    const copy = canonicalDir(dir);
    const summary = await trustSummary(copy);
    this.peers.opener.trustAsked.set(copy, await configHash(copy));
    await log.end(copy);
    return { ok: false, needsTrust: { dir: copy, name, reason: 'unpacked', summary } };
  }

  /**
   * What unpackings of project ZIP files left when the app was stopped before they were done (#6451), for Welcome. Each
   * folder listed may be shown in its own.
   */
  async interruptedUnpacks(): Promise<InterruptedUnpack[]> {
    const found = await this.unpacks.list();
    for (const u of found) for (const path of [u.files, u.empty, u.finished, u.copy]) if (path) this.peers.lifecycle.exportPaths.add(path);
    return found;
  }

  /** Clear what the unpacking `id` left: its unfinished files to the Trash, while nothing else is with them, and its empty folder. */
  clearUnpack(id: string): Promise<{ ok: true } | { ok: false; message: string }> {
    return this.unpacks.clear(id, (path) => shell.trashItem(path));
  }

  /** Leave what the unpacking `id` left where it is, and list it no more. */
  dismissUnpack(id: string): Promise<void> {
    return this.unpacks.dismiss(id);
  }

  /**
   * The unpacking dialog's Cancel: call off the ZIP file being unpacked (any other open waiting goes on). Answers
   * 'cancelled' when that removes everything unpacked, 'late' when the project was already moving into its folder and is
   * kept should it get there (#6450), and null with nothing being unpacked.
   */
  cancelUnpacking(): UnpackCancel {
    const unpacking = this.unpacking;
    if (!unpacking) return null;
    unpacking.abort.abort();
    if (unpacking.placing) unpacking.late = true;
    return unpacking.placing ? 'late' : 'cancelled';
  }

  /** The downloading dialog's Cancel: call off the open whose files download `id` is (#3413), if it still is. */
  cancelDownload(id: number) {
    if (this.downloading?.id === id) this.downloading.abort.abort();
  }

  /**
   * Download the files of the project in `dir` a cloud drive left in the cloud only (#3413), before anything of it is
   * read: many at once, in seconds, where the open's reads would download them one after another, for minutes. The
   * dialog counts them (`projects:downloading`), and its Cancel calls the open off. Null when the open goes on, with
   * nothing to download or all of it down; otherwise what the open answers.
   */
  async downloadOffloaded(dir: string, abort: AbortController): Promise<OpenResult | null> {
    const began = Date.now();
    // The dialog is this download's from its first count; one that began since takes it over, and only the download
    // it shows ever takes it away. Counts are sent a few times a second at most, as unpacking's are, but a change in
    // the total (more found by a second look) and the last of a look always go.
    const mine = { id: ++this.downloads, abort };
    let sent = 0;
    let found = 0;
    const progress = (done: number, total: number) => {
      const more = total !== found;
      if (more)
        trace(
          'open',
          `${total - found} ${total - found === 1 ? 'file is' : 'files are'} in the cloud only: downloading ${found ? 'them too' : 'them first'}`
        );
      if (!found) this.downloading = mine;
      found = total;
      const now = Date.now();
      if (this.downloading !== mine || (!more && done !== total && now - sent < 150)) return;
      sent = now;
      this.context.send('projects:downloading', { id: mine.id, name: basename(dir), dir, done, total } satisfies Downloading);
    };
    let r: Awaited<ReturnType<typeof downloadCloudOnly>>;
    try {
      r = await downloadCloudOnly(dir, { signal: abort.signal, onProgress: progress });
    } finally {
      if (this.downloading === mine) {
        this.downloading = null;
        this.context.send('projects:downloading', null);
      }
    }
    if (r.state === 'none') return null;
    if (r.state === 'unanswered') {
      trace('open', `the look for files in the cloud only stopped answering after ${Date.now() - began}ms`);
      return {
        ok: false,
        message: inFolder(
          'SiteOrigin Studio couldn’t check whether this project’s files are on this Mac: its folder stopped responding, as it does when a cloud drive can’t be reached. Check that this Mac is connected to the internet, then open the project again',
          dir
        )
      };
    }
    if (r.state === 'cancelled') {
      trace('open', `downloading called off after ${Date.now() - began}ms`);
      return { ok: false };
    }
    if (r.state === 'failed') {
      trace(
        'open',
        `downloading failed after ${Date.now() - began}ms, ${r.done} of ${r.total} down: ${relative(dir, r.file)} could not be downloaded`
      );
      return {
        ok: false,
        message: inFolder(
          'Some of this project’s files are stored only in the cloud, and they could not be downloaded. Check that this Mac is connected to the internet, then open the project again',
          dir
        )
      };
    }
    trace('open', `downloaded ${r.total} ${r.total === 1 ? 'file' : 'files'} in ${Date.now() - began}ms`);
    return null;
  }
}
