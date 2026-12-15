/**
 * Changes to the open project's npm packages: working one out for review, making it as reviewed, checking it and
 * putting it back (#4634), with the Vitest setup that changes the same files (#3821). Each runs in the preview's
 * queue, and only while the opening it began in is open.
 */
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type {
  PackageSpot,
  PackageUsage,
  PackageChangePhase,
  PackageChangeProgress,
  PackageChangeResult,
  PackageDiffEntry,
  PackageReviewResult
} from '@shared/api';
import type { ProjectSession } from '../project/session';
import { atomicWrite, safeJoin } from '../project/fsutil';
import { dependenciesReady, resolvePackageFiles, type PackageFiles } from '../runtime/manager';
import { batchFailure, declaredVersion, packageAsks, packageFailure, placeOf, type PackageAsk } from '../runtime/packages';
import { checkPackageImports, lockedVersions, packageDiff, PackageLog, VERIFY_LIMIT_MS, type ImportCheck } from '../runtime/package-review';
import { declaredTestScript, VITEST, withVitestScript } from '../runtime/project-tests';
import { toolsLocation } from '../runtime/project-tools';
import { isTrusted, loadSettings, trust } from '../settings';
import type { ControllerContext, Coordinators } from './context';
import { READ_ONLY, TRUST_CHANGED, CONFIG_FILES, readConfig, hashConfig, configHash, type ConfigFiles } from './shared';
import { friendlyError } from './website-tools';
import { readStrict, readNpmrc, writePackageFiles } from './package-files';

/** A change to the project's packages asked for in an opening that has since closed (#1480). */
const PACKAGES_CLOSED = 'The project was closed before its packages could be changed.';
const PACKAGES_BUSY = 'The project’s packages are already being changed. Wait for that to finish, then try again.';
/** Package work the author stopped before anything of the project changed (#4634). */
const PACKAGES_STOPPED = 'Stopped. Nothing was changed.';
/** Package work the author stopped once the files were written (#4634): they are put back. */
const PACKAGES_STOPPED_LATE = 'Stopped.';
const ROLLBACK_CHANGED = 'The project’s build settings changed after the change was made, so the package files weren’t put back over them.';
const TOOLS_NOT_SET = ', but the website tools couldn’t be set up for them: Project health says why';
/** The steps of a change to the project's packages, in order (#4634); putting the files back takes the last one's place. */
const PACKAGE_STEPS: readonly PackageChangePhase[] = ['resolving', 'installing', 'verifying'];
/** How often npm's lines for package work are sent on, at most. */
const PROGRESS_EVERY_MS = 100;

/** Package work running (#4634): its stop, its step, and npm's lines for it. */
interface PackageWork {
  s: ProjectSession;
  opening: string;
  id: string;
  abort: AbortController;
  phase: PackageChangePhase;
  /** Whether a stop is still taken: not once the files are being put back, or the change is done. */
  cancellable: boolean;
  log: PackageLog;
  timer: NodeJS.Timeout | null;
}

/** A change npm worked out, waiting to be made as reviewed (#4634). */
interface PendingPackageReview {
  opening: string;
  token: string;
  /** The build settings npm started from, its npm settings, and the package files it made. */
  before: ConfigFiles;
  npmrc: string | null;
  files: PackageFiles;
  reqs: PackageAsk[];
  batch: boolean;
  diff: PackageDiffEntry[];
}

/** What a change made can be put back to (#4634): the build settings before it, and the package files it wrote. */
interface PackageUndo {
  opening: string;
  token: string;
  before: ConfigFiles;
  npmrc: string | null;
  files: PackageFiles;
}

/** What was asked, as the review is titled (#4634). */
function reviewTitle(reqs: readonly PackageAsk[], batch: boolean): string {
  if (batch)
    return reqs.length === 1
      ? `Update “${reqs[0].name}” to ${reqs[0].spec.slice(reqs[0].name.length + 1)}`
      : `Update ${reqs.length} packages`;
  const { verb, name } = reqs[0];
  return verb === 'remove' ? `Remove “${name}”` : verb === 'add' ? `Add “${name}”` : `Update “${name}”`;
}

/** What a change made, said once it is done (#4634). */
function changeDone(reqs: readonly PackageAsk[], batch: boolean, files: PackageFiles, diff: readonly PackageDiffEntry[]): string {
  if (batch) {
    const n = diff.filter((d) => d.change === 'changed').length;
    return n ? `Updated ${n === 1 ? '1 package' : `${n} packages`}.` : 'Updated the packages the project’s packages use.';
  }
  const { verb, name } = reqs[0];
  if (verb === 'remove') return `Removed “${name}”.`;
  return `${verb === 'add' ? 'Added' : 'Updated'} “${name}” ${declaredVersion(files['package.json'], name)}.`;
}

/** The package files that still differ from before a change that couldn't be put back, named (#4634). */
const stillDifferText = (files: readonly string[]) =>
  `${files.join(' and ')} still ${files.length === 1 ? 'differs' : 'differ'} from before the change.`;

/** Where a spot is, as the author knows the place: a code component by name, a script by its name, a file by its path. */
const spotPlace = (s: PackageSpot): string =>
  s.component ? `the code component “${s.component.name}”` : s.script ? `the “${s.script}” script in package.json` : s.file;

/**
 * Why a package can't be removed (#4633), or null when it can: the project's code or scripts still use it (each place
 * named once, the first few listed), or the scan stopped short of all of it, so a use may be in what it didn't read.
 */
export function packageInUse(usage: PackageUsage): string | null {
  const places = [...new Set(usage.spots.map(spotPlace))];
  if (!places.length)
    return usage.complete
      ? null
      : `Not all of the project’s code and scripts could be read to find where “${usage.name}” is used, and no direct use was found in what was read. Make sure nothing uses it, then remove it with npm in a terminal.`;
  const shown = places.slice(0, 5);
  const more = places.length - shown.length;
  const list =
    shown.length === 1
      ? shown[0]
      : `${shown.slice(0, -1).join(', ')}${more ? `, ${shown[shown.length - 1]}` : ` and ${shown[shown.length - 1]}`}`;
  return `“${usage.name}” is still used by ${list}${more ? ` and ${more} more` : ''}. Remove ${places.length === 1 ? 'that use' : 'those uses'} first.`;
}

export class PackageChanges {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** Why the open project's npm packages can't be changed now (#1480), or null when they can. */
  async packagesLocked(s: ProjectSession): Promise<string | null> {
    if (s.readOnly) return s.readOnly.reason;
    if (!(await loadSettings()).settings.developerMode) return 'Turn on Developer mode in Settings to change the project’s packages.';
    // The package files are part of what the author trusted: changed outside the app, they are reviewed first.
    if (!(await isTrusted(s.dir, await configHash(s.dir)))) return TRUST_CHANGED;
    return null;
  }

  /** The package work running now (#4634): one at a time, stopped by cancelPackageChange. */
  private packageWork: PackageWork | null = null;
  /** The change worked out and waiting to be made, by project (#4634): one at a time, let go by the next review. */
  private readonly packageReviews = new WeakMap<ProjectSession, PendingPackageReview>();
  /** What the last change made can be put back to, by project (#4634), until the next change or a rollback. */
  private readonly packageUndos = new WeakMap<ProjectSession, PackageUndo>();

  /**
   * Begin package work named `id` for `s` open as `opening`, its stop registered before anything is waited for; null
   * when other package work is running.
   */
  private beginPackageWork(s: ProjectSession, opening: string, id: unknown): PackageWork | null {
    if (this.packageWork) return null;
    const work: PackageWork = {
      s,
      opening,
      id: typeof id === 'string' ? id.slice(0, 200) : '',
      abort: new AbortController(),
      phase: 'resolving',
      cancellable: true,
      log: new PackageLog(),
      timer: null
    };
    this.packageWork = work;
    return work;
  }

  /** Package work ended: output still waiting to be sent is sent, and nothing more. */
  private endPackageWork(work: PackageWork) {
    if (work.timer) {
      clearTimeout(work.timer);
      this.sendPackageProgress(work);
    }
    if (this.packageWork === work) this.packageWork = null;
  }

  /** Tell the editor where `work` has got to: at once for a new step, else at most every PROGRESS_EVERY_MS for its log. */
  private packageProgress(work: PackageWork, phase?: PackageChangePhase) {
    if (this.packageWork !== work) return;
    if (phase) {
      work.phase = phase;
      if (work.timer) clearTimeout(work.timer);
      return this.sendPackageProgress(work);
    }
    work.timer ??= setTimeout(() => this.sendPackageProgress(work), PROGRESS_EVERY_MS);
  }

  private sendPackageProgress(work: PackageWork) {
    work.timer = null;
    this.context.send('packages:progress', {
      opening: work.opening,
      id: work.id,
      phase: work.phase,
      step: PACKAGE_STEPS.indexOf(work.phase === 'restoring' ? 'verifying' : work.phase) + 1,
      total: PACKAGE_STEPS.length,
      log: work.log.text(),
      trimmed: work.log.trimmed,
      cancellable: work.cancellable
    } satisfies PackageChangeProgress);
  }

  /** npm's line for `work`'s log, cleaned of secrets before it is kept. */
  private packageLine(work: PackageWork, line: string) {
    if (this.packageWork === work && work.log.add(line) !== null) this.packageProgress(work);
  }

  /**
   * Stop the package work named `id` of the project open as `opening` (#4634): before its files are written nothing
   * changes, after they are put back. With no `id`, a change waiting for review is let go, and so is one still being
   * worked out; a change being made goes on.
   */
  cancelPackageChange(opening: unknown, id?: unknown): void {
    const s = this.context.session;
    if (!s || typeof opening !== 'string' || opening !== this.peers.lifecycle.workspaceKey) return;
    this.packageReviews.delete(s);
    const work = this.packageWork;
    if (!work || work.opening !== opening || !work.cancellable) return;
    // Named, it is stopped wherever it is; unnamed (the dialog closed), only a change still being worked out is.
    if (typeof id === 'string' ? work.id === id : work.phase === 'resolving') work.abort.abort();
  }

  /**
   * Work out a change to one npm package of the project open as `opening` (#1480, #4634): add or update (`{ add }`),
   * remove (`{ remove }`), or update several of the project's own, each to the version chosen (`{ update }`, #4632). npm works the
   * change out in a private folder, while the preview runs on, so nothing of the project changes; what it would change
   * is kept to be made as reviewed (applyPackageChange), only while the project's build settings stay as npm read them.
   */
  async reviewPackageChange(change: unknown, opening: unknown, id: unknown): Promise<PackageReviewResult> {
    const s = this.context.session;
    if (!s || typeof opening !== 'string' || opening !== this.peers.lifecycle.workspaceKey) return { ok: false, message: PACKAGES_CLOSED };
    const work = this.beginPackageWork(s, opening, id);
    if (!work) return { ok: false, message: PACKAGES_BUSY };
    // A new review lets go of the one before, and of putting back the change before it.
    this.packageReviews.delete(s);
    this.packageUndos.delete(s);
    let result: PackageReviewResult = { ok: false, message: PACKAGES_CLOSED };
    try {
      this.packageProgress(work, 'resolving');
      await this.peers.runtime.enqueue(async () => {
        result = await this.reviewPackageChangeNow(s, opening, change, work);
      });
    } finally {
      this.endPackageWork(work);
    }
    return result;
  }

  private async reviewPackageChangeNow(
    s: ProjectSession,
    opening: string,
    change: unknown,
    work: PackageWork
  ): Promise<PackageReviewResult> {
    const closed = { ok: false as const, message: PACKAGES_CLOSED };
    // Registered before anything is waited for: a close or takeover from here on stops npm (prepareAbort), as it stops
    // an install, and so does a stop of the author's (cancelPackageChange).
    const abort = new AbortController();
    this.peers.tools.prepareAbort = abort;
    const onStop = () => abort.abort();
    if (work.abort.signal.aborted) onStop();
    else work.abort.signal.addEventListener('abort', onStop, { once: true });
    const gone = () => this.context.session !== s || this.peers.lifecycle.workspaceKey !== opening || !!this.peers.lifecycle.closing;
    const stopped = (): { ok: false; message: string } | null =>
      gone()
        ? closed
        : work.abort.signal.aborted
          ? { ok: false, message: PACKAGES_STOPPED }
          : abort.signal.aborted
            ? { ok: false, message: s.readOnly?.reason ?? READ_ONLY }
            : null;
    let reqs: PackageAsk[];
    let batch: boolean;
    let before: ConfigFiles;
    let npmrc: string | null;
    let files: PackageFiles;
    try {
      const halt = stopped();
      if (halt) return halt;
      const locked = await this.packagesLocked(s);
      if (locked) return stopped() ?? { ok: false, message: locked };
      before = await readConfig(s.dir);
      // What npm starts from is what was trusted, byte for byte.
      if (!(await isTrusted(s.dir, hashConfig(before)))) return stopped() ?? { ok: false, message: TRUST_CHANGED };
      if (before['package.json'] === null)
        return { ok: false, message: 'The project has no package.json, so it has no packages to change.' };
      const asked = packageAsks(change, before['package.json']);
      if (!asked.ok) return asked;
      reqs = asked.reqs;
      batch = asked.batch;
      const req = reqs[0];
      const inUse = req.verb === 'remove' ? packageInUse(await s.packageUsage(req.name)) : null;
      if (inUse) return stopped() ?? { ok: false, message: inUse };
      // The project's own npm settings (its registry) decide what npm finds: settings it can't read are never taken for none.
      try {
        npmrc = await readNpmrc(s.dir);
      } catch (e) {
        return { ok: false, message: `The project’s npm settings (.npmrc) can’t be read: ${(e as Error).message}` };
      }
      const again = stopped();
      if (again) return again;
      try {
        files = await resolvePackageFiles(
          { 'package.json': before['package.json'], 'package-lock.json': before['package-lock.json'] ?? '', '.npmrc': npmrc },
          req.command,
          // Every package of a batch is updated where package.json keeps it, as npm keeps one when told no section.
          batch ? ['--save-exact'] : req.options,
          batch ? reqs.map((r) => r.spec) : req.spec,
          abort.signal,
          { onLine: (line) => this.packageLine(work, line) }
        );
      } catch (e) {
        return stopped() ?? { ok: false, message: batch ? batchFailure(e) : packageFailure(req, e) };
      }
    } finally {
      work.abort.signal.removeEventListener('abort', onStop);
      if (this.peers.tools.prepareAbort === abort) this.peers.tools.prepareAbort = null;
    }
    const halt = stopped();
    if (halt) return halt;
    const locked = batch ? lockedVersions(files['package-lock.json']) : null;
    for (const req of reqs) {
      // npm says it succeeded: what it wrote must say so too (an `.npmrc` of the author's can tell it to change nothing).
      if ((req.verb === 'remove') !== (declaredVersion(files['package.json'], req.name) === null))
        return {
          ok: false,
          message: `npm didn’t change the project’s package files for “${req.name}”, so nothing was changed. Check the project’s npm settings (.npmrc).`
        };
      // An update keeps the package where package.json had it (npm settings can move one: `save-prod` turns a peer into a dependency).
      if (req.verb === 'update' && placeOf(files['package.json'], req.name) !== placeOf(before['package.json'], req.name))
        return {
          ok: false,
          message: `npm would move “${req.name}” to another part of package.json (the project’s npm settings ask for that), so nothing was changed. Check the project’s .npmrc.`
        };
      // Each version chosen is the one npm settled on, never another in its place (#4632).
      const chosen = req.spec.slice(req.name.length + 1);
      if (locked && (declaredVersion(files['package.json'], req.name) !== chosen || locked.get(req.name) !== chosen))
        return {
          ok: false,
          message: `npm didn’t settle on “${req.name}” ${chosen}, so nothing was changed. Check for updates again, then choose again.`
        };
    }
    if (files['package.json'] === before['package.json'] && files['package-lock.json'] === before['package-lock.json'])
      return {
        ok: true,
        message: batch
          ? 'The project already has those versions of its packages.'
          : `The project already has that version of “${reqs[0].name}”.`
      };
    const diff = packageDiff(before, files);
    const token = randomUUID();
    this.packageReviews.set(s, { opening, token, before, npmrc, files, reqs, batch, diff });
    return { ok: true, review: { token, title: reviewTitle(reqs, batch), diff } };
  }

  /**
   * Make the change reviewed as `token` for the project open as `opening` (#4634), as reviewed: the preview stops, the
   * two files are written as every write into the project is (writeFence), only when the build settings are still the
   * ones npm started from, Developer mode is still on, and a package being removed is still imported by no code
   * component. They are trusted as written, with the rest of the build settings as they were trusted, so one changed
   * meanwhile outside the app is still reviewed. The website tools are then set up for them, and the code components'
   * imports of the changed packages checked against them: a check that finds one gone, a setup that fails, or a stop
   * (cancelPackageChange) puts the files back as they were. The preview starts again either way.
   */
  async applyPackageChange(opening: unknown, token: unknown, id: unknown): Promise<PackageChangeResult> {
    const s = this.context.session;
    if (!s || typeof opening !== 'string' || opening !== this.peers.lifecycle.workspaceKey) return { ok: false, message: PACKAGES_CLOSED };
    const review = this.packageReviews.get(s);
    if (!review || review.token !== token || review.opening !== opening)
      return { ok: false, message: 'That change is no longer waiting to be made. Choose it again to see what it changes.' };
    const work = this.beginPackageWork(s, opening, id);
    if (!work) return { ok: false, message: PACKAGES_BUSY };
    // Made once: asking again works it out again.
    this.packageReviews.delete(s);
    let result: PackageChangeResult = { ok: false, message: PACKAGES_CLOSED };
    try {
      this.packageProgress(work, 'installing');
      await this.peers.runtime.enqueue(async () => {
        result = await this.applyPackageChangeNow(s, opening, review, work);
      });
    } finally {
      this.endPackageWork(work);
    }
    return result;
  }

  private async applyPackageChangeNow(
    s: ProjectSession,
    opening: string,
    review: PendingPackageReview,
    work: PackageWork
  ): Promise<PackageChangeResult> {
    const closed = { ok: false, message: PACKAGES_CLOSED };
    const gone = () => this.context.session !== s || this.peers.lifecycle.workspaceKey !== opening || !!this.peers.lifecycle.closing;
    if (gone()) return closed;
    if (work.abort.signal.aborted) return { ok: false, message: PACKAGES_STOPPED };
    const { before, npmrc, files, reqs } = review;
    const names = new Set(review.diff.map((d) => d.name));
    // What the code's imports of the changed packages find now, so the check after counts only what the change broke.
    const baseline = new Set((await this.checkImports(s, names)).problems);
    const wrote = await this.writePackageChange(
      s,
      opening,
      before,
      npmrc,
      files,
      async () => {
        if (work.abort.signal.aborted) return PACKAGES_STOPPED;
        const remove = reqs.find((r) => r.verb === 'remove');
        return remove ? packageInUse(await s.packageUsage(remove.name)) : null;
      },
      work.abort.signal
    );
    if (!wrote.landed) {
      // The preview starts again as it was.
      if (!gone()) await this.peers.runtime.startRuntimeNow();
      return { ok: false, message: wrote.message ?? PACKAGES_CLOSED };
    }
    const undo: PackageUndo = { opening, token: randomUUID(), before, npmrc, files };
    const what = changeDone(reqs, review.batch, files, review.diff);
    try {
      // Saving them as trusted failed: what can't be trusted for later is put back now, before anything runs from it.
      if (wrote.message) return await this.putBack(s, opening, undo, work, 'Saving the new package files as trusted failed.');
      // Set up for the new files, with npm's lines in the change's log; a stop calls the setup off.
      const set = await this.peers.tools.setUpTools(s, null, work.abort.signal, undefined, (line) => this.packageLine(work, line));
      if (gone()) return { ok: true, message: `${what} The website tools are set up for it when the project opens again.` };
      if (work.abort.signal.aborted) return await this.putBack(s, opening, undo, work, `${PACKAGES_STOPPED_LATE}`);
      if (!set.ok)
        return await this.putBack(
          s,
          opening,
          undo,
          work,
          `The website tools couldn’t be set up for the change${set.error ? ` (${friendlyError((set.error as Error).message ?? String(set.error))})` : ''}.`
        );
      this.packageProgress(work, 'verifying');
      const check = await this.checkImports(s, names, work.abort.signal);
      if (gone()) return { ok: true, message: what };
      if (work.abort.signal.aborted) return await this.putBack(s, opening, undo, work, PACKAGES_STOPPED_LATE);
      const problems = check.problems.filter((p) => !baseline.has(p));
      if (problems.length)
        return {
          ...(await this.putBack(
            s,
            opening,
            undo,
            work,
            'The code components’ imports were checked against the change, and some no longer work.'
          )),
          problems
        };
      // Checked last with nothing waited for after it: a stop that came in time puts the change back, one after it is too late.
      if (work.abort.signal.aborted) return await this.putBack(s, opening, undo, work, PACKAGES_STOPPED_LATE);
      work.cancellable = false;
      // Said at once: no stop is taken from here, though the preview is still starting again.
      this.sendPackageProgress(work);
      this.packageUndos.set(s, undo);
      return {
        ok: true,
        message: check.timedOut
          ? `${what} The check of the code components’ imports didn’t finish in time, so roll the change back if the preview shows a problem.`
          : what,
        undo: undo.token
      };
    } finally {
      if (!gone()) await this.peers.runtime.startRuntimeNow();
    }
  }

  /** The code components of `s`, with their code, for checkPackageImports. */
  private async checkImports(s: ProjectSession, names: ReadonlySet<string>, signal?: AbortSignal): Promise<ImportCheck> {
    if (!names.size) return { problems: [], timedOut: false };
    const sources = Object.values(s.state.components).flatMap((d) =>
      d.kind === 'code' && typeof d.source === 'string' ? [{ name: d.name, source: d.source }] : []
    );
    if (!sources.length) return { problems: [], timedOut: false };
    return checkPackageImports(toolsLocation(s.dir).modules, sources, names, { deadline: Date.now() + VERIFY_LIMIT_MS, signal }).catch(
      () => ({ problems: [], timedOut: true })
    );
  }

  /**
   * Put the package files back as they were before the change `undo` made (#4634), for `why`, and say how that went.
   * No stop is taken from here.
   */
  private async putBack(
    s: ProjectSession,
    opening: string,
    undo: PackageUndo,
    work: PackageWork,
    why: string
  ): Promise<PackageChangeResult> {
    const r = await this.restorePackageFiles(s, opening, undo, work);
    if (r.ok)
      return {
        ok: false,
        message: `${why} The package files were put back as they were${r.toolsSet ? '' : TOOLS_NOT_SET}.`,
        rolledBack: true
      };
    return { ok: false, message: `${why} ${r.message}`, ...(r.stillDiffer?.length ? { stillDiffer: r.stillDiffer } : {}) };
  }

  /**
   * Put back the package files of the project open as `opening` as they were before the change that answered with
   * `undo` (#4634), and set the website tools up for them; the preview starts again after.
   */
  async rollbackPackageChange(opening: unknown, undo: unknown, id: unknown): Promise<PackageChangeResult> {
    const s = this.context.session;
    if (!s || typeof opening !== 'string' || opening !== this.peers.lifecycle.workspaceKey) return { ok: false, message: PACKAGES_CLOSED };
    const kept = this.packageUndos.get(s);
    if (!kept || kept.token !== undo || kept.opening !== opening)
      return { ok: false, message: 'That change can no longer be rolled back: the packages were changed since.' };
    const work = this.beginPackageWork(s, opening, id);
    if (!work) return { ok: false, message: PACKAGES_BUSY };
    this.packageUndos.delete(s);
    let result: PackageChangeResult = { ok: false, message: PACKAGES_CLOSED };
    try {
      await this.peers.runtime.enqueue(async () => {
        if (this.context.session !== s || this.peers.lifecycle.workspaceKey !== opening || this.peers.lifecycle.closing) return;
        const r = await this.restorePackageFiles(s, opening, kept, work);
        result = r.ok
          ? {
              ok: true,
              message: `Rolled the change back: the package files are as they were${r.toolsSet ? '' : TOOLS_NOT_SET}.`,
              rolledBack: true
            }
          : { ok: false, message: r.message, ...(r.stillDiffer?.length ? { stillDiffer: r.stillDiffer } : {}) };
        if (this.context.session === s && this.peers.lifecycle.workspaceKey === opening && !this.peers.lifecycle.closing)
          await this.peers.runtime.startRuntimeNow();
      });
    } finally {
      this.endPackageWork(work);
    }
    return result;
  }

  /**
   * Write the package files back as `undo` kept them, in the write fence, only while the project's build settings and
   * npm settings are still what the change left (an edit made since, inside or outside the app, is never written over),
   * then trust them and set the website tools up for them. When they can't be put back, the files that still differ
   * from before the change are named. Run in the runtime queue, the preview stopped first.
   */
  private async restorePackageFiles(
    s: ProjectSession,
    opening: string,
    undo: PackageUndo,
    work: PackageWork
  ): Promise<{ ok: true; toolsSet: boolean } | { ok: false; message: string; stillDiffer?: string[] }> {
    work.cancellable = false;
    this.packageProgress(work, 'restoring');
    const gone = () => this.context.session !== s || this.peers.lifecycle.workspaceKey !== opening || !!this.peers.lifecycle.closing;
    const after = { ...undo.before, ...undo.files } as ConfigFiles;
    const differs = async () => {
      const now = await readConfig(s.dir).catch(() => null);
      return (['package.json', 'package-lock.json'] as const).filter((f) => !now || now[f] !== undo.before[f]);
    };
    const failed = async (message: string) => ({ ok: false as const, message, stillDiffer: await differs() });
    await this.peers.runtime.stopPreview();
    let said: string | null = null;
    let done: (() => void) | null = null;
    try {
      const wrote = await this.peers.assets.writeFence(s)(async () => {
        if (gone()) return void (said = PACKAGES_CLOSED);
        // Right before the files are replaced, the build settings and npm settings are still what the change left.
        const ready = async () => {
          const now = await readConfig(s.dir);
          return !CONFIG_FILES.some((f) => now[f] !== after[f]) && (await readNpmrc(s.dir).catch(() => undefined)) === undo.npmrc;
        };
        if (!(await ready())) return void (said = ROLLBACK_CHANGED);
        done = this.peers.tools.changingTools();
        const lock = undo.before['package-lock.json'];
        const pkg = undo.before['package.json'];
        if (pkg === null) return void (said = 'The project had no package.json before the change, so there is nothing to put back.');
        if (lock !== null) {
          if (!(await writePackageFiles(s.dir, { 'package.json': pkg, 'package-lock.json': lock }, after, ready)))
            return void (said = ROLLBACK_CHANGED);
        } else {
          // It had no lock: package.json goes back, then the lock the change wrote goes, while it is still that one.
          const pkgPath = safeJoin(s.dir, 'package.json');
          const lockPath = safeJoin(s.dir, 'package-lock.json');
          if (!(await atomicWrite(pkgPath, pkg, { beforeReplace: ready, within: s.dir }))) return void (said = ROLLBACK_CHANGED);
          if ((await readStrict(lockPath)) === undo.files['package-lock.json']) await fs.rm(lockPath, { force: true });
        }
        this.peers.tools.toolsLooked.delete(s);
        try {
          // Trusted as they were, with the rest of the build settings as they are.
          await trust(s.dir, hashConfig(undo.before));
        } catch (e) {
          said = `The package files were put back, but saving them as trusted failed (${(e as Error).message}). They are used until SiteOrigin Studio restarts, which then asks to review them.`;
        }
      });
      if (!wrote) said ??= gone() ? PACKAGES_CLOSED : (s.readOnly?.reason ?? READ_ONLY);
    } catch (e) {
      said = `The package files couldn’t be put back: ${friendlyError((e as Error).message)}`;
    } finally {
      (done as (() => void) | null)?.();
    }
    const left = await differs();
    if (left.length) return failed(`${said ?? 'The package files couldn’t be put back.'} ${stillDifferText(left)}`);
    if (said) return { ok: false, message: said };
    if (gone()) return { ok: true, toolsSet: false };
    const set = await this.peers.tools.setUpTools(s, null, undefined, undefined, (line) => this.packageLine(work, line));
    return { ok: true, toolsSet: set.ok };
  }

  /**
   * Write the package files npm worked out (`files`, from the project's `before` and its npm settings `npmrc`) into the
   * project `s` open as `opening`, as every change to its packages lands (#1480): the preview stops, and the two files
   * are written in the write fence only while Developer mode is on, `still` finds nothing against the change (it says
   * why not), and the build settings and npm settings are still what npm started from. They are trusted as written,
   * with the rest of the build settings as they were trusted, so one changed meanwhile outside the app is still
   * reviewed. The preview then sets the website tools up for the new files, as for any changed lock, and starts again.
   * Run in the runtime queue.
   */
  private async commitPackageFiles(
    s: ProjectSession,
    opening: string,
    before: ConfigFiles,
    npmrc: string | null,
    files: PackageFiles,
    still: () => Promise<string | null>
  ): Promise<{ ok: boolean; message?: string }> {
    const wrote = await this.writePackageChange(s, opening, before, npmrc, files, still);
    // The preview starts again either way: on the new files, setting the website tools up for them first, or as it was.
    if (this.context.session === s && this.peers.lifecycle.workspaceKey === opening && !this.peers.lifecycle.closing)
      await this.peers.runtime.startRuntimeNow();
    return wrote.landed && !wrote.message ? { ok: true } : { ok: false, message: wrote.message ?? PACKAGES_CLOSED };
  }

  /**
   * commitPackageFiles' write, the preview stopped and not started again: `landed` says the two files were replaced,
   * and `message` why not, or, when they landed, why saving them as trusted failed.
   */
  private async writePackageChange(
    s: ProjectSession,
    opening: string,
    before: ConfigFiles,
    npmrc: string | null,
    files: PackageFiles,
    still: () => Promise<string | null>,
    stop?: AbortSignal
  ): Promise<{ landed: boolean; message?: string }> {
    const closed = { landed: false, message: PACKAGES_CLOSED };
    const gone = () => this.context.session !== s || this.peers.lifecycle.workspaceKey !== opening || !!this.peers.lifecycle.closing;
    await this.peers.runtime.stopPreview();
    // Set in the write, which TypeScript does not follow into.
    let result = null as { landed: boolean; message?: string } | null;
    let done: (() => void) | null = null;
    try {
      const wrote = await this.peers.assets.writeFence(s)(async () => {
        if (gone()) return void (result = closed);
        // Settings changed meanwhile: what was asked with Developer mode on lands only while it still is.
        if (!(await loadSettings()).settings.developerMode)
          return void (result = { landed: false, message: 'Developer mode was turned off, so the project’s packages were not changed.' });
        const refused = await still();
        if (refused) return void (result = { landed: false, message: refused });
        const changedMeanwhile = {
          landed: false,
          message: 'The project’s build settings changed while the package was being worked out, so nothing was changed. Try again.'
        };
        // The website tools are changing from here: a website build copying them meanwhile is called off (toolsWork).
        done = this.peers.tools.changingTools();
        // Right before the files are replaced, the build settings and npm settings are still what npm started from. The
        // tools' marker stays: it is for the files as they were, so it says nothing of the new ones, and the tools are
        // still set up for the old ones should the change not land.
        // A stop that comes before the first file is replaced (`stop`) still writes nothing.
        const ready = async () => {
          const now = await readConfig(s.dir);
          return (
            !stop?.aborted &&
            !CONFIG_FILES.some((f) => now[f] !== before[f]) &&
            (await readNpmrc(s.dir).catch(() => undefined)) === npmrc &&
            !stop?.aborted
          );
        };
        if (!(await writePackageFiles(s.dir, files, before, ready)))
          return void (result = stop?.aborted ? { landed: false, message: PACKAGES_STOPPED } : changedMeanwhile);
        // Set up again for the new files, not missing, until the preview has looked at them once more.
        this.peers.tools.toolsLooked.delete(s);
        try {
          // Trusted as written, with the rest of the build settings as they were trusted.
          await trust(s.dir, hashConfig({ ...before, ...files }));
        } catch (e) {
          return void (result = {
            landed: true,
            message: `The package files changed, but saving them as trusted failed (${(e as Error).message}). They are used until SiteOrigin Studio restarts, which then asks to review them.`
          });
        }
        result = { landed: true };
      });
      if (!wrote) result ??= gone() ? closed : { landed: false, message: s.readOnly?.reason ?? READ_ONLY };
    } catch (e) {
      result = { landed: false, message: `The project’s package files couldn’t be written: ${friendlyError((e as Error).message)}` };
    } finally {
      (done as (() => void) | null)?.();
    }
    return result ?? closed;
  }

  /**
   * Give the project `s`, open as `opening`, Vitest and the `test` script that runs it (#3821), when it has no test
   * script of its own: what its first test needs, since a project is made without them. npm works Vitest into the
   * package files away from the project, as for any change to its packages (#1480), and the preview then sets the
   * website tools up for them, showing its progress as for any install. `changed` says the package files were changed,
   * and `message` then how. A stop (`signal`) before they are written leaves the project as it was.
   */
  async setUpVitest(
    s: ProjectSession,
    opening: string,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; changed?: boolean; message?: string; warning?: string }> {
    if (this.context.session !== s || this.peers.lifecycle.workspaceKey !== opening || this.peers.lifecycle.closing)
      return { ok: false, message: PACKAGES_CLOSED };
    let result: { ok: boolean; changed?: boolean; message?: string; warning?: string } = { ok: false, message: PACKAGES_CLOSED };
    await this.peers.runtime.enqueue(async () => {
      result = await this.setUpVitestNow(s, opening, signal);
    });
    return result;
  }

  private async setUpVitestNow(
    s: ProjectSession,
    opening: string,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; changed?: boolean; message?: string; warning?: string }> {
    const closed = { ok: false, message: PACKAGES_CLOSED };
    // A close or takeover stops npm (prepareAbort), as it stops an install; so does a stop of whatever asked.
    const abort = new AbortController();
    this.peers.tools.prepareAbort = abort;
    const onStop = () => abort.abort();
    signal?.addEventListener('abort', onStop, { once: true });
    const gone = () => this.context.session !== s || this.peers.lifecycle.workspaceKey !== opening || !!this.peers.lifecycle.closing;
    const stopped = () =>
      gone()
        ? closed
        : signal?.aborted
          ? { ok: false, message: 'Stopped before Vitest was set up.' }
          : abort.signal.aborted
            ? { ok: false, message: s.readOnly?.reason ?? READ_ONLY }
            : null;
    const cannot = (why: string) => ({ ok: false, message: `Vitest, which runs the project’s tests, couldn’t be set up: ${why}` });
    let before: ConfigFiles;
    let npmrc: string | null;
    let files: PackageFiles;
    let added = `Added Vitest ${VITEST.version} and the test script "${VITEST.script}" to package.json.`;
    try {
      const halt = stopped();
      if (halt) return halt;
      before = await readConfig(s.dir);
      const pkg = before['package.json'];
      if (pkg === null) return cannot('the project has no package.json.');
      // A test script of the project's own runs its tests, whatever runs them.
      if (declaredTestScript(pkg)) return { ok: true, changed: false };
      const locked = await this.packagesLocked(s);
      if (locked) return stopped() ?? { ok: false, message: locked };
      // What npm starts from is what was trusted, byte for byte.
      if (!(await isTrusted(s.dir, hashConfig(before)))) return stopped() ?? { ok: false, message: TRUST_CHANGED };
      const scripted = withVitestScript(pkg);
      if (scripted === null) return cannot('its package.json can’t be read.');
      try {
        npmrc = await readNpmrc(s.dir);
      } catch (e) {
        return cannot(`the project’s npm settings (.npmrc) can’t be read: ${(e as Error).message}`);
      }
      const again = stopped();
      if (again) return again;
      if (declaredVersion(pkg, VITEST.name) !== null) {
        // The project has a Vitest of its own, at the version it chose: only the script that runs it is added.
        const lock = before['package-lock.json'];
        if (lock === null)
          return cannot(
            `the project has Vitest but no package-lock.json. Add a test script, such as "test": "${VITEST.script}", to its package.json.`
          );
        files = { 'package.json': scripted, 'package-lock.json': lock };
        added = `Added the test script "${VITEST.script}" to package.json.`;
      } else {
        const spec = `${VITEST.name}@${VITEST.version}`;
        try {
          files = await resolvePackageFiles(
            { 'package.json': scripted, 'package-lock.json': before['package-lock.json'] ?? '', '.npmrc': npmrc },
            'install',
            ['--save-exact', '--save-dev'],
            spec,
            abort.signal
          );
        } catch (e) {
          return (
            stopped() ?? {
              ok: false,
              message: packageFailure({ ok: true, verb: 'add', name: VITEST.name, command: 'install', options: [], spec }, e)
            }
          );
        }
      }
    } finally {
      signal?.removeEventListener('abort', onStop);
      if (this.peers.tools.prepareAbort === abort) this.peers.tools.prepareAbort = null;
    }
    const halt = stopped();
    if (halt) return halt;
    // npm says it succeeded: what it wrote must say so too (an `.npmrc` of the author's can tell it to change nothing).
    if (declaredVersion(files['package.json'], VITEST.name) === null || !declaredTestScript(files['package.json']))
      return cannot('npm didn’t add it to the project’s package files. Check the project’s npm settings (.npmrc).');
    const result = await this.commitPackageFiles(s, opening, before, npmrc, files, async () =>
      signal?.aborted ? 'Stopped before Vitest was set up.' : null
    );
    if (!result.ok) return result;
    // The package files changed; the website tools may not have been set up for them (npm couldn't download Vitest).
    if (gone() || (await dependenciesReady(s.dir).catch(() => false))) return { ok: true, changed: true, message: added };
    return {
      ok: true,
      changed: true,
      message: added,
      warning: 'Vitest was added, but the website tools couldn’t be set up for it yet: Project health says why.'
    };
  }
}
