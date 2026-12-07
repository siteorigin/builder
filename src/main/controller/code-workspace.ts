/**
 * The code workspace (#1483), moved out of the Controller (#3715): the project's own code files, the hand-off to the
 * author's code editor, the Svelte and test checks, and the preview's log.
 */
import { app, dialog, shell, type OpenDialogOptions } from 'electron';
import { randomUUID } from 'node:crypto';
import type { AppSettings } from '@shared/api';
import { maskSecrets } from '../../runtime/build-diagnostics';
import { defFile } from '@shared/component-paths';
import { ProjectSession } from '../project/session';
import { readIfExists } from '../project/fsutil';
import { dependenciesReady, npmCliPath, projectEnv } from '../runtime/manager';
import { declaredTestScript, findTestFile, isTestFile, NO_TEST_FILES, runProjectTests } from '../runtime/project-tests';
import { declaredVersion } from '../runtime/packages';
import {
  codeFilePath,
  createCodeFile,
  deleteCodeFile,
  listCodeFiles,
  projectFile,
  readCodeFile,
  renameCodeFile,
  saveCodeFile,
  type CodeChangeOptions
} from '../project/code-files';
import { shapesGeneration } from '../project/page-module';
import { checkEditorApp, desktopHandOff, openInEditor } from '../external-editor';
import { compileFile, type Compile } from '../compile-file';
import {
  MAX_CODE_FILES,
  PROJECT_TEST_TIMEOUT_MS,
  type CodeFileChange,
  type CodeFileRefusal,
  type CodeFileList,
  type CodeFileRead,
  type CodeFileSave,
  type EditorOpenResult,
  type EditorTarget,
  type PreviewLogLine,
  type ProjectCheckProblem,
  type ProjectCheckRun
} from '@shared/code-workspace';
import { isTrusted, loadSettings, setExternalEditor } from '../settings';
import { svelteCompiler } from '../lazy-packages';
import type { ControllerContext, Coordinators } from './context';
import { toolsLocation } from '../runtime/project-tools';
import { codeIntelQueryProblem, type CodeIntelQuery, type CodeIntelReply } from '@shared/code-intel';
import { CHECKS_END_MS, TRUST_CHANGED, configHash } from './shared';

/** A refusal from the project's code files (code-files.ts), as the code workspace is told it. */
type CodeFileRefused = { ok: false; reason: CodeFileRefusal; message: string; target?: true };

/** The open project's code files, its editor hand-off and its checks. */
export class CodeWorkspace {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** The code workspace's checks (#1483), each with its opening, as they last stood, and how to stop one still running. */
  private codeChecks = new Map<string, { run: ProjectCheckRun; abort: AbortController; done: Promise<void> }>();
  /** Checks stopped and still ending: a close waits for each, so no test of the project outlives its lock. */
  private checksEnding = new Set<Promise<void>>();
  /**
   * Moves on whenever what the workspace may do changes under a call already under way (Developer mode turned off, the
   * project taken over, the editor gone): a save or a hand-off begun before then does nothing.
   */
  codeEpoch = 0;
  /** Code intelligence questions asked so far, numbered in the order the editor asked them. */
  private codeIntelAsked = 0;

  // -------------------------------------------------------------------------
  // Code workspace (#1483)
  // -------------------------------------------------------------------------

  /**
   * The open project, for a code workspace call made in `opening`: only in Developer mode, and only while that opening
   * is the open project's and it is not closing. Otherwise why not.
   */
  private async codeSession(
    opening: unknown
  ): Promise<{ ok: true; session: ProjectSession } | { ok: false; reason: 'closed' | 'read-only'; message: string }> {
    const s = this.context.session;
    if (!s || typeof opening !== 'string' || opening !== this.context.workspaceKey || this.context.closing)
      return { ok: false, reason: 'closed', message: 'The project was closed, so its code can’t be reached from here.' };
    if (!(await loadSettings()).settings.developerMode)
      return { ok: false, reason: 'read-only', message: 'The code workspace needs Developer mode. Turn it on in Settings.' };
    if (this.context.session !== s || opening !== this.context.workspaceKey || this.context.closing)
      return { ok: false, reason: 'closed', message: 'The project was closed, so its code can’t be reached from here.' };
    return { ok: true, session: s };
  }

  /** Why nothing of `s` can be saved, started or opened from the workspace, or null when it can. */
  private codeReadOnly(s: ProjectSession): string | null {
    return s.readOnly ? s.readOnly.reason : null;
  }

  async codeFiles(opening: unknown): Promise<CodeFileList> {
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, message: at.message };
    const { files, truncated } = await listCodeFiles(at.session.dir, at.session.appWrites());
    return { ok: true, files, truncated, readOnly: this.codeReadOnly(at.session) };
  }

  async readCodeFile(opening: unknown, path: unknown): Promise<CodeFileRead> {
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, reason: at.reason, message: at.message };
    const read = await readCodeFile(at.session.dir, path, at.session.appWrites());
    return read.ok ? { ...read, readOnly: this.codeReadOnly(at.session) } : read;
  }

  async saveCodeFile(opening: unknown, path: unknown, text: unknown, expectedHash: unknown): Promise<CodeFileSave> {
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, reason: at.reason, message: at.message };
    const s = at.session;
    const readOnly = this.codeReadOnly(s);
    if (readOnly) return { ok: false, reason: 'read-only', message: readOnly };
    const epoch = this.codeEpoch;
    // What the app writes is asked again at each check, as of the project then: a page added meanwhile takes its route.
    return saveCodeFile(s.dir, path, text, expectedHash, {
      appWrites: (p) => s.appWrites()(p),
      fence: this.context.writeFence(s),
      open: () =>
        this.context.session === s &&
        this.context.workspaceKey === opening &&
        !this.context.closing &&
        !s.readOnly &&
        this.codeEpoch === epoch
    }).finally(() => this.peers.exports.publishingSoon());
  }

  /**
   * The checks a creation, rename or delete of the project's own code files at `paths` makes, as a save's (above), in
   * the opening `opening` of `s`. One that changes which files the app generates (a server hook, a route file) brings
   * them up to date in the same turn of the project; `warning` then says when that could not be done.
   */
  private codeChange(
    s: ProjectSession,
    opening: unknown,
    paths: unknown[]
  ): { opts: CodeChangeOptions; finish: (r: { ok: true; path?: string } | CodeFileRefused) => CodeFileChange } {
    const epoch = this.codeEpoch;
    const fence = this.context.writeFence(s);
    const shaping = paths.some((p) => typeof p === 'string' && shapesGeneration(p));
    let warning: string | null = null;
    let landed = false;
    return {
      opts: {
        appWrites: (p) => s.appWrites()(p),
        fence: (write) =>
          fence(shaping ? async () => void (warning = await s.codeFilesChangedLocked(paths as string[], write, () => landed)) : write),
        open: () =>
          this.context.session === s &&
          this.context.workspaceKey === opening &&
          !this.context.closing &&
          !s.readOnly &&
          this.codeEpoch === epoch,
        trash: (abs) => shell.trashItem(abs),
        landed: () => void (landed = true)
      },
      // The change landed, perhaps with the generated files left behind; or it was refused, perhaps by the session.
      finish: (r) => {
        this.peers.exports.publishingSoon();
        return r.ok
          ? { ok: true, ...(r.path ? { path: r.path } : {}), ...(warning ? { warning } : {}) }
          : !landed && warning
            ? { ok: false, reason: 'read-only', message: warning }
            : r;
      }
    };
  }

  /** Make a new code file of the project's own (see code-files' createCodeFile). */
  async createCodeFile(opening: unknown, path: unknown): Promise<CodeFileChange> {
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, reason: at.reason, message: at.message };
    const readOnly = this.codeReadOnly(at.session);
    if (readOnly) return { ok: false, reason: 'read-only', message: readOnly };
    const change = this.codeChange(at.session, opening, [path]);
    const test = typeof path === 'string' && isTestFile(path);
    const made = change.finish(
      await createCodeFile(at.session.dir, path, { ...change.opts, ownTestRunner: test && (await this.ownTestRunner(at.session)) })
    );
    return test ? this.firstTest(at.session, opening as string, path as string, made) : made;
  }

  /** Whether project `s` runs its tests with a runner of its own: a test script, and no Vitest in its package.json. */
  private async ownTestRunner(s: ProjectSession): Promise<boolean> {
    const manifest = await projectFile(s.dir, 'package.json');
    const pkg = manifest.ok ? await readIfExists(manifest.abs).catch(() => null) : null;
    return !!declaredTestScript(pkg) && declaredVersion(pkg, 'vitest') === null;
  }

  /**
   * After a test file was made at `path` (or a file renamed to one) in project `s`: a project's first test is given
   * Vitest to run it (#3821), before the file opens. Create stays busy meanwhile, and the preview shows the website
   * tools being set up for it. What could not be done is said as the change's warning.
   */
  private async firstTest(s: ProjectSession, opening: string, path: string, made: CodeFileChange): Promise<CodeFileChange> {
    if (!made.ok) return made;
    // The file has changed whatever setting Vitest up comes to: a failure there is its warning, never the change's.
    const set = await this.context.setUpVitest(s, opening).catch((e: unknown) => ({
      ok: false,
      message: `Vitest, which runs the project’s tests, couldn’t be set up: ${e instanceof Error ? e.message : String(e)}`,
      warning: undefined
    }));
    const problem = set.ok ? set.warning : `${path} can’t be run yet. ${set.message ?? ''}`.trim();
    if (!problem) return made;
    return { ...made, warning: made.warning ? `${made.warning} ${problem}` : problem };
  }

  /** Rename one of the project's own code files, only while it holds what was read (see code-files' renameCodeFile). */
  async renameCodeFile(opening: unknown, from: unknown, to: unknown, expectedHash: unknown): Promise<CodeFileChange> {
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, reason: at.reason, message: at.message };
    const readOnly = this.codeReadOnly(at.session);
    if (readOnly) return { ok: false, reason: 'read-only', message: readOnly };
    const change = this.codeChange(at.session, opening, [from, to]);
    const renamed = change.finish(await renameCodeFile(at.session.dir, from, to, expectedHash, change.opts));
    // A file renamed into a test (helpers.ts to helpers.test.ts) may be the project's first.
    return typeof to === 'string' && isTestFile(to) && !(typeof from === 'string' && isTestFile(from))
      ? this.firstTest(at.session, opening as string, to, renamed)
      : renamed;
  }

  /** Move one of the project's own code files to the Trash, only while it holds what was read (see code-files' deleteCodeFile). */
  async deleteCodeFile(opening: unknown, path: unknown, expectedHash: unknown): Promise<CodeFileChange> {
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, reason: at.reason, message: at.message };
    const readOnly = this.codeReadOnly(at.session);
    if (readOnly) return { ok: false, reason: 'read-only', message: readOnly };
    const change = this.codeChange(at.session, opening, [path]);
    return change.finish(await deleteCodeFile(at.session.dir, path, expectedHash, change.opts));
  }

  /** Hand a file, a code component's file or the project's folder to the code editor chosen in Settings. */
  async openInEditor(opening: unknown, target: unknown): Promise<EditorOpenResult> {
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, message: at.message };
    const s = at.session;
    const readOnly = this.codeReadOnly(s);
    if (readOnly) return { ok: false, message: readOnly };
    const t = target as Partial<EditorTarget> | null;
    // Taken before anything is awaited: a change while the target is looked for (Developer mode off, a crash) counts.
    const epoch = this.codeEpoch;
    let abs: string;
    if (t?.kind === 'project') abs = s.dir;
    else if (t?.kind === 'manifest') {
      // package.json, where a script that uses a package is (#4633): the project's own file, never through a link.
      const found = await projectFile(s.dir, 'package.json');
      if (!found.ok) return { ok: false, message: found.message };
      abs = found.abs;
    } else if (t?.kind === 'file') {
      const found = await codeFilePath(s.dir, t.path, s.appWrites());
      if (!found.ok) return { ok: false, message: found.message };
      abs = found.abs;
    } else if (t?.kind === 'component' && typeof t.definitionId === 'string' && Object.hasOwn(s.state.components, t.definitionId)) {
      const def = s.state.components[t.definitionId];
      if (def.kind !== 'code' || def.owner !== 'project')
        return { ok: false, message: `${def.name} is made from its settings, so it has no file of its own to edit.` };
      const found = await projectFile(s.dir, defFile(def));
      if (!found.ok) return { ok: false, message: found.message };
      abs = found.abs;
    } else return { ok: false, message: 'There is nothing to open.' };
    const { externalEditor: editor, developerMode } = (await loadSettings()).settings;
    // Read again last: the project still this opening's and this app's, Developer mode still on.
    if (
      !developerMode ||
      !(await s.stillOwner()) ||
      this.context.session !== s ||
      opening !== this.context.workspaceKey ||
      this.context.closing ||
      this.codeEpoch !== epoch
    )
      return { ok: false, message: 'The project was closed, so nothing was opened.' };
    return openInEditor(
      editor,
      abs,
      desktopHandOff(
        (p) => shell.openPath(p),
        (p) => shell.showItemInFolder(p)
      )
    );
  }

  /** Choose the code editor from the system's chooser (Settings), checked to be an application that can be started. */
  async chooseExternalEditor(): Promise<{ ok: true; settings: AppSettings } | { ok: false; message: string } | null> {
    const win = this.context.getWindow();
    const platform = process.platform;
    const options: OpenDialogOptions = {
      title: 'Choose your code editor',
      ...(platform === 'darwin'
        ? { defaultPath: '/Applications', filters: [{ name: 'Applications', extensions: ['app'] }] }
        : platform === 'win32'
          ? { filters: [{ name: 'Programs', extensions: ['exe'] }] }
          : {}),
      properties: ['openFile']
    };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (r.canceled || !r.filePaths[0]) return null;
    const checked = checkEditorApp(r.filePaths[0]);
    if (!checked.ok) return checked;
    return { ok: true, settings: await setExternalEditor(checked.editor) };
  }

  /** The workspace's checks of this opening, newest first. */
  async projectChecks(opening: unknown): Promise<ProjectCheckRun[]> {
    if (typeof opening !== 'string' || opening !== this.context.workspaceKey) return [];
    return [...this.codeChecks.values()]
      .map((c) => c.run)
      .filter((r) => r.opening === opening)
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  /** Start a check of the project, or give back the one of the same kind still running. */
  async runProjectCheck(opening: unknown, task: unknown): Promise<{ ok: true; run: ProjectCheckRun } | { ok: false; message: string }> {
    if (task !== 'svelte' && task !== 'test') return { ok: false, message: 'That is not a check the workspace runs.' };
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, message: at.message };
    const s = at.session;
    const key = opening as string;
    for (const c of this.codeChecks.values())
      if (c.run.opening === key && c.run.task === task && c.run.status === 'running') return { ok: true, run: c.run };
    if (task === 'test' && this.codeReadOnly(s))
      return { ok: false, message: `${this.codeReadOnly(s)} Its tests can’t be run while it is.` };
    // One run of each kind is kept: a new one replaces the last.
    for (const [id, c] of this.codeChecks) if (c.run.task === task) this.codeChecks.delete(id);
    const run: ProjectCheckRun = {
      runId: randomUUID(),
      task,
      opening: key,
      status: 'running',
      lines: [],
      problems: [],
      startedAt: Date.now()
    };
    const abort = new AbortController();
    const update = (patch: Partial<ProjectCheckRun>) => {
      Object.assign(run, patch);
      // A run stopped (and forgotten), or of an opening since closed, tells nobody.
      if (this.context.workspaceKey === key && this.codeChecks.get(run.runId)?.run === run)
        this.context.send('project-check:update', { ...run });
    };
    const done = (task === 'svelte' ? this.checkSvelte(s, abort.signal, update) : this.runTests(s, key, abort.signal, update)).catch(
      (e: unknown) =>
        update({
          status: 'failed',
          summary: `The check could not finish: ${e instanceof Error ? e.message : String(e)}`,
          endedAt: Date.now()
        })
    );
    this.codeChecks.set(run.runId, { run, abort, done });
    return { ok: true, run: { ...run } };
  }

  /** Stop a check still running. */
  async stopProjectCheck(opening: unknown, runId: unknown): Promise<void> {
    const c = typeof runId === 'string' ? this.codeChecks.get(runId) : undefined;
    if (c && c.run.opening === opening) c.abort.abort();
  }

  /**
   * Stop every check still running and wait (a few seconds at most) for its processes to end: the project closing,
   * Developer mode turned off, or the editor that asked for them gone. What they found is forgotten.
   */
  async stopProjectChecks(): Promise<void> {
    this.codeEpoch++;
    // Code intelligence ends with the checks, at once: its worker reads the project, and its questions are this opening's.
    this.context.codeIntelClient?.stop();
    const running = [...this.codeChecks.values()];
    this.codeChecks.clear();
    for (const c of running) {
      // Said stopped now, while the opening is still shown (a takeover leaves it open): the run itself tells nobody more.
      if (c.run.status === 'running') {
        Object.assign(c.run, { status: 'cancelled', summary: 'Stopped.', endedAt: Date.now() });
        if (this.context.workspaceKey === c.run.opening) this.context.send('project-check:update', { ...c.run });
      }
      c.abort.abort();
      this.checksEnding.add(c.done);
      void c.done.finally(() => this.checksEnding.delete(c.done));
    }
    // Each run ends within moments of being stopped (runProjectTests kills what is left); one stuck past that (a read
    // the system never answers) is not let hold a close for ever.
    let cap: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all([...this.checksEnding]), new Promise<void>((r) => (cap = setTimeout(r, CHECKS_END_MS)))]);
    clearTimeout(cap);
  }

  /** Compile every Svelte file of the website and of the project's own code, as its build would, and list what fails. */
  private async checkSvelte(s: ProjectSession, signal: AbortSignal, update: (patch: Partial<ProjectCheckRun>) => void): Promise<void> {
    const stopped = () => update({ status: 'cancelled', summary: 'Stopped.', endedAt: Date.now() });
    const files = new Map<string, string>();
    for (const [path, source] of s.websiteFiles()) if (path.endsWith('.svelte')) files.set(path, source);
    const own = await listCodeFiles(s.dir, s.appWrites());
    const unread: string[] = [];
    for (const f of own.files) {
      if (signal.aborted) return stopped();
      if (!f.path.endsWith('.svelte')) continue;
      const read = await readCodeFile(s.dir, f.path, s.appWrites());
      if (read.ok) files.set(f.path, read.text);
      else unread.push(f.path);
    }
    if (signal.aborted) return stopped();
    const list = [...files];
    const aborted = new Promise<null>((r) => signal.addEventListener('abort', () => r(null), { once: true }));
    const batch = this.context.compileSvelte
      ? await Promise.race([this.context.compileSvelte(list), aborted])
      : { outcomes: list.map(() => undefined), runs: 0 };
    if (!batch || signal.aborted) return stopped();
    let compile: Compile | null = null;
    const problems: ProjectCheckProblem[] = [];
    for (let i = 0; i < list.length; i++) {
      if (signal.aborted) return stopped();
      let outcome = batch.outcomes[i];
      // What no worker answered for is compiled here.
      if (outcome === undefined) {
        compile ??= svelteCompiler().compile;
        outcome = compileFile(compile, list[i][0], list[i][1]);
      }
      if (outcome)
        problems.push({
          file: list[i][0],
          ...(outcome.start ? { line: outcome.start.line } : {}),
          message: outcome.message.split('\n')[0]
        });
    }
    // A file that could not be read, or one past what a listing holds, was not checked: the check says so, and does not pass.
    for (const path of unread) problems.push({ file: path, message: 'Could not be read, so it was not checked.' });
    if (own.truncated)
      problems.push({ message: `The project has more files than one check reads (${MAX_CODE_FILES}): those past it were not checked.` });
    const counted = `${list.length} Svelte file${list.length === 1 ? '' : 's'}`;
    const failed = problems.length - unread.length - (own.truncated ? 1 : 0);
    const incomplete = unread.length || own.truncated ? ' Some files were not checked.' : '';
    update({
      status: problems.length ? 'failed' : 'passed',
      problems,
      files: list.length,
      lines: problems.map((p) => `${p.file ?? ''}${p.line ? `:${p.line}` : ''}${p.file ? ': ' : ''}${p.message}`),
      summary: failed ? `${failed} of ${counted} did not compile.${incomplete}` : `All ${counted} compiled.${incomplete}`,
      endedAt: Date.now()
    });
  }

  /**
   * Run the project's own `npm test`, once its setup is still what its author trusted and its tools are set up. A project
   * with no test script that has a test file (its first, made outside the code workspace) is given Vitest to run it
   * first (#3821), the run showing that it is being set up.
   */
  private async runTests(
    s: ProjectSession,
    opening: string,
    signal: AbortSignal,
    update: (patch: Partial<ProjectCheckRun>) => void
  ): Promise<void> {
    const notStarted = (summary: string) => update({ status: 'not-started', summary, endedAt: Date.now() });
    const stopped = () => update({ status: 'cancelled', summary: 'Stopped before the tests started.', endedAt: Date.now() });
    // Only a plain file is read: anything else (a pipe) could hold the check, and the close waiting on it, for ever.
    const manifest = await projectFile(s.dir, 'package.json');
    if (!manifest.ok) return notStarted('This project has no package.json, so it has no tests to run.');
    // Lines said before the tests' own output: that Vitest was set up for them.
    let setup: string[] = [];
    if (!declaredTestScript(await readIfExists(manifest.abs))) {
      if (!(await findTestFile(s.dir, signal))) return signal.aborted ? stopped() : notStarted(NO_TEST_FILES);
      if (signal.aborted) return stopped();
      setup = ['Setting up Vitest to run the project’s tests…'];
      update({ lines: setup });
      // A stop ends the run at once; setting Vitest up stops before it writes anything, or ends as it would have.
      const aborted = new Promise<null>((r) => signal.addEventListener('abort', () => r(null), { once: true }));
      const set = await Promise.race([this.context.setUpVitest(s, opening, signal), aborted]);
      if (!set || signal.aborted) return stopped();
      if (!set.ok) return notStarted(set.message ?? 'Vitest, which runs the project’s tests, couldn’t be set up.');
      if (set.changed && set.message) setup = [...setup, set.message, ''];
      update({ lines: setup });
      if (set.warning) return notStarted(set.warning);
    }
    if (signal.aborted) return stopped();
    if (!(await isTrusted(s.dir, await configHash(s.dir)))) return notStarted(TRUST_CHANGED);
    if (!(await dependenciesReady(s.dir)))
      return notStarted('The website tools are not set up yet. Wait for the preview to start, then run the tests again.');
    // Read last, just before anything runs: still this app's project, still open, still asked for.
    if (signal.aborted || this.context.session !== s || s.readOnly || !(await s.stillOwner()) || signal.aborted) return stopped();
    const outcome = await this.context.projectTestRunner({
      dir: s.dir,
      npmCli: npmCliPath(),
      execPath: process.execPath,
      env: projectEnv(),
      toolsBin: toolsLocation(s.dir).bin,
      signal,
      timeoutMs: PROJECT_TEST_TIMEOUT_MS,
      onOutput: (lines) => update({ lines: [...setup, ...lines] })
    });
    update({ status: outcome.status, exitCode: outcome.exitCode, summary: outcome.summary, endedAt: Date.now() });
  }

  // -------------------------------------------------------------------------
  // Code intelligence (#4627)
  // -------------------------------------------------------------------------

  /**
   * Answer a code intelligence question about one of the project's own JavaScript or TypeScript files, in Developer mode
   * and only in the opening that asked (a read-only one too: nothing is written). The worker reads the project from the
   * disk, with the editor's text of the file asked about in place of the saved one.
   */
  async codeIntel(opening: unknown, query: unknown): Promise<CodeIntelReply> {
    // When the editor asked, among its questions: checking one can take longer than checking the next, and the newer
    // question of a kind about a file is the one answered whichever is checked first (client.ts).
    const order = ++this.codeIntelAsked;
    const problem = codeIntelQueryProblem(query);
    if (problem) return { ok: false, reason: 'refused', message: problem };
    const client = this.context.codeIntelClient;
    if (!client) return { ok: false, reason: 'unavailable', message: 'Code intelligence is not available here.' };
    // A stop while the question is being looked at (the project closing, Developer mode turned off) refuses it.
    const epoch = this.codeEpoch;
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, reason: 'refused', message: at.message };
    const s = at.session;
    const q = query as CodeIntelQuery;
    const file = await codeFilePath(s.dir, q.file, s.appWrites());
    if (!file.ok) return { ok: false, reason: 'refused', message: file.message };
    const gone = () =>
      epoch !== this.codeEpoch || this.context.session !== s || this.context.closing || opening !== this.context.workspaceKey;
    const closed: CodeIntelReply = {
      ok: false,
      reason: 'refused',
      message: 'The project was closed, so its code can’t be reached from here.'
    };
    if (gone()) return closed;
    // While the app is changing the project's packages, what is installed is half one thing and half another: nothing is
    // asked until it is done, and an answer read while it started is not given. Each change moves the graph on (tools).
    const settingUp: CodeIntelReply = {
      ok: false,
      reason: 'unavailable',
      message: 'Code intelligence waits while the website tools are being set up.'
    };
    const begun = this.context.toolsWork.begun;
    if (this.context.toolsWork.running > 0) return settingUp;
    // Packages kept outside the project are read where they are (runtime/project-tools.ts).
    const tools = toolsLocation(s.dir);
    const reply = await client.ask(
      opening as string,
      { dir: s.dir, ...(tools.placement === 'external' ? { modules: tools.modules } : {}), tools: begun },
      {
        kind: q.kind,
        file: q.file,
        ...(q.text !== undefined ? { text: q.text } : {}),
        ...(q.kind !== 'diagnostics' ? { offset: q.offset } : {}),
        ...(q.kind === 'completionDetails' && q.entry
          ? { entry: { name: q.entry.name, ...(q.entry.source !== undefined ? { source: q.entry.source } : {}) } }
          : {})
      },
      order
    );
    if (gone()) return closed;
    return this.context.toolsWork.begun !== begun ? settingUp : reply;
  }

  /** What the preview's server logged after line `since`, secrets masked, for the workspace's Preview log. */
  async previewLog(opening: unknown, since: unknown): Promise<PreviewLogLine[]> {
    const at = await this.codeSession(opening);
    if (!at.ok || !this.context.dev) return [];
    const after = typeof since === 'number' && Number.isFinite(since) ? since : 0;
    return this.context.dev.logs
      .filter((l) => l.seq > after && l.message.trim())
      .map((l) => ({
        seq: l.seq,
        level: l.level === 'error' ? 'error' : l.level === 'warn' || l.level === 'warning' ? 'warn' : 'info',
        message: maskSecrets(l.message).trimEnd().slice(0, 4000),
        time: l.time
      }));
  }
}
