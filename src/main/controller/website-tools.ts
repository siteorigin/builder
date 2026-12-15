/**
 * The open project's website tools: setting them up, reinstalling them, adding a host's build tools, and why a website
 * cannot be built with them yet. A new project's tools, and those New project sets up while it is open, are held here
 * until its preview takes them.
 */
import { existsSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { WebsiteTools } from '@shared/api';
import { HOSTING_PROVIDER_LABELS, type HostingProviderId } from '@shared/hosting';
import type { ProjectSession } from '../project/session';
import { readIfExists } from '../project/fsutil';
import {
  dependenciesReady,
  prepareDependencies,
  prepareSharedTools,
  resolvePackageFiles,
  retireStoreTools,
  starterTools,
  unmarkTools,
  type PackageFiles,
  type StagedDependencies
} from '../runtime/manager';
import {
  hostToolSpecs,
  hostToolsFailure,
  hostToolsLockProblem,
  hostToolsOf,
  hostToolsResolvedProblem,
  missingHostTools,
  seededHostToolsLock
} from '../runtime/host-tools';
import { NETWORK_CODES } from '../runtime/availability';
import { toolsLocation } from '../runtime/project-tools';
import { realFileInside } from '../../runtime/policy';
import { isTrusted, trust } from '../settings';
import { perf, timed } from '../perf';
import type { ControllerContext, Coordinators } from './context';
import {
  READ_ONLY,
  TRUST_CHANGED,
  resourcesDir,
  CONFIG_FILES,
  readConfig,
  hashConfig,
  configHash,
  TOOLS_SETTING_UP,
  TOOLS_MISSING
} from './shared';
import { readNpmrc, writePackageFiles } from './package-files';

/** A host's build tools (#3820) asked for in an opening that has since closed, or by a build since called off. */
const HOST_TOOLS_CLOSED = 'The project was closed before its build tools were added.';
const HOST_TOOLS_CANCELLED = 'Adding the build tools was called off.';

/** How a host's build tools are added (ensureHostTools). */
export interface HostToolsOptions {
  signal?: AbortSignal;
  onSetup?: () => void;
  declareOnly?: boolean;
}

/** The files every new project starts from. */
export function templateFiles(): string {
  return join(resourcesDir(), 'templates', 'sveltekit-brochure', 'files');
}

/** The starter's lock with every host's build tools resolved in it, which adding a host's tools starts npm from (#3823). */
function hostToolsReferenceLock(): string {
  return join(resourcesDir(), 'templates', 'sveltekit-brochure', 'host-tools', 'package-lock.json');
}

/** A website build asked for once setting the tools up has failed (#1395): Project health has the details and the way back. */
const TOOLS_FAILED =
  'The website tools could not be set up, so the website cannot be built. Open Project health and choose Reinstall website tools, then try again.';

/**
 * Whether a line from setting the website tools up is written for people (the app's own, such as a saved copy being
 * downloaded again) rather than npm's output, which the preview would otherwise show in its place.
 */
export function plainSetupLine(line: string): boolean {
  return /^[A-Z]/.test(line) && !/\bnpm\b/i.test(line);
}

/** Plain-language explanations for setup failures; the technical detail stays available in diagnostics. */
export function friendlyError(msg: string): string {
  // npm was stopped for making no progress (#3835): whatever its last lines name, that is what happened.
  if (/npm made no progress for \d+ minutes?/.test(msg))
    return 'Setting up the website tools stopped making progress, so it was stopped. A proxy, a network sign-in page or another program holding a file can cause this. Try again.';
  if (/Downloading the website tools failed|network|offline|ENOTCACHED/i.test(msg) || NETWORK_CODES.some((code) => msg.includes(code)))
    return 'The website tools could not be downloaded. Check your internet connection and try again. A connection is only needed once.';
  if (/ENOSPC/i.test(msg)) return 'Your disk is full. Free up some space and try again.';
  if (/EACCES|EPERM/i.test(msg))
    return 'SiteOrigin Studio does not have permission to write to that folder. Choose a folder in your projects folder and try again.';
  if (/^Canceled$/.test(msg)) return 'Canceled.';
  return msg.length > 200 || /^Installing dependencies failed/.test(msg)
    ? 'Setting up the website tools failed. Open Project health for the details, then choose Reinstall website tools.'
    : msg;
}

export class ToolSetup {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /**
   * The New project form's hold on the website tools set up while it is open (websiteTools, #4393): its id, and what
   * ends it.
   */
  private toolsHold: { id: string; end: AbortController } | null = null;

  /**
   * New projects being made that may yet wait on the website tools set up while New project is open (#4393): each
   * settles once its creation has looked (seedUnderWay), been cancelled, or ended.
   */
  mayJoinTools = new Set<Promise<void>>();

  /** Cancels a dependency install into the project when another app takes it over. */
  prepareAbort: AbortController | null = null;

  /**
   * A new project's website tools, still being set up when its editor opened (#3830): the install staged beside it
   * while its photos were encoded (`staged`, or none), its own abort, and the span that times the setup. The first
   * start of that project's preview takes them (startRuntimeChecked); a close or a takeover first stops them.
   */
  createdTools: {
    session: ProjectSession;
    staged: StagedDependencies | null;
    abort: AbortController;
    settled: (() => void) | null;
  } | null = null;

  /**
   * The website tools being set up or reinstalled in the open project's folder (#1395): how many such jobs are under
   * way, and how many have ever begun, so a website build can tell that its copy of the tools was made while none was
   * changing them.
   */
  toolsWork = { running: 0, begun: 0 };

  /** The openings whose preview has looked at their website tools: until it has, tools not set up are about to be. */
  toolsLooked = new WeakSet<ProjectSession>();

  /**
   * Whether creating a project downloads website tools, decided by the same check setup makes. `hold`: the id of the
   * New project form asking, which holds the starter's tools being set up from the ones shipped with the app until it
   * lets go (releaseWebsiteTools) or another form asks: the answer never waits for that.
   */
  websiteTools(hold?: string): Promise<WebsiteTools> {
    this.toolsHold?.end.abort();
    this.toolsHold = hold ? { id: hold, end: new AbortController() } : null;
    const seed = this.toolsHold?.end.signal;
    return timed(
      'controller.websiteTools',
      () => starterTools(templateFiles(), seed),
      (t) => ({ tools: t ?? null })
    )();
  }

  /**
   * The New project form `hold` has closed (or, with none, whichever is open has gone with its window): the tools set
   * up for it stop, unless a Create waits on them. A form that has been replaced since is no longer the one held. A
   * Create pressed before then keeps them going until it has looked for them: it waits on them itself only once its
   * package files are written (seedUnderWay), and its window can close before that. One cancelled, or ended, has none.
   */
  releaseWebsiteTools(hold?: string): void {
    const held = this.toolsHold;
    if (!held || (hold !== undefined && held.id !== hold)) return;
    this.toolsHold = null;
    const looking = [...this.mayJoinTools];
    if (!looking.length) held.end.abort();
    else void Promise.all(looking).then(() => held.end.abort());
  }

  /**
   * Set the website tools of `session`'s project up for its package files, as the preview does before it starts: never
   * while it is read-only or no longer this app's, and stopped by a close or takeover (prepareAbort) or by `signal`.
   * `unservableHere` is what keeps the preview from running in its folder, said in place of a failed setup's error. Not
   * ok when it did not finish: `error` is npm's when the setup failed, none when it was stopped or not begun. A new
   * project's install staged beside it (`held.created`, #3830) is moved in (or, when it cannot be, run here) and taken.
   * `onLine` is given every line of the setup's, npm's own included.
   */
  async setUpTools(
    session: ProjectSession,
    unservableHere: string | null,
    signal?: AbortSignal,
    held?: { created: ToolSetup['createdTools'] },
    onLine?: (line: string) => void
  ): Promise<{ ok: true } | { ok: false; error?: unknown }> {
    if (session.readOnly) return this.setUpSharedTools(session, signal);
    // The lock is read again first: a takeover the heartbeat has not seen yet must not get an install.
    if (!(await session.stillOwner()) || this.context.session !== session) return { ok: false };
    this.peers.runtime.status({ state: 'preparing', message: 'Setting up website tools…' });
    // Without a lock, npm writes one from the trusted package.json: that lock is the install's own, not an edit.
    const unlocked = existsSync(join(session.dir, 'package-lock.json')) ? null : await readConfig(session.dir);
    // A new project's install staged beside it is moved in (or, when it cannot be, run here), stopped as any other.
    const created = held?.created ?? null;
    if (held) held.created = null;
    const abort = (this.prepareAbort = created?.abort ?? new AbortController());
    const settingUp = created ? (created.settled ?? perf.span('create.dependencies')) : null;
    const stop = () => abort.abort();
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    const done = this.changingTools();
    // A line written for people replaces the last one; npm's own output never does (the preview shows it as written).
    const line = (l: string) => {
      if (this.context.session !== session || abort.signal.aborted) return;
      // Every line, npm's own included, for whatever asked to see them (a change to the packages' log, #4634).
      onLine?.(l);
      if (!plainSetupLine(l)) return;
      this.peers.runtime.status({ state: 'preparing', message: l.slice(0, 120) });
    };
    const mayWrite = async () => this.context.session === session && (await session.stillOwner());
    try {
      if (created?.staged) await created.staged.adopt(line, { mayWrite, whileOwner: (fn) => session.whileOwner(fn) });
      else
        await prepareDependencies(
          session.dir,
          line,
          abort.signal,
          mayWrite,
          // Their native modules are loaded once in the background (which runs their code) only while the package
          // files are the ones trusted: a change while npm ran is looked at below, before anything else runs.
          async () => isTrusted(session.dir, await configHash(session.dir))
        );
    } catch (e) {
      // Taken over by another app or closed: a restart already queued previews it from a copy instead.
      if (abort.signal.aborted) return { ok: false };
      this.peers.runtime.status(
        unservableHere
          ? { state: 'unavailable', message: unservableHere }
          : { state: 'error', message: friendlyError((e as Error).message), detail: (e as Error).message }
      );
      this.peers.snapshots.broadcast();
      return { ok: false, error: e };
    } finally {
      settingUp?.();
      if (!abort.signal.aborted) this.toolsLooked.add(session);
      done();
      signal?.removeEventListener('abort', stop);
      if (this.prepareAbort === abort) this.prepareAbort = null;
    }
    // Setting the tools up takes a while: the configuration the preview is about to run must still be the one trusted.
    // A lock npm wrote for a project with none is trusted with it, when nothing else changed from what was trusted.
    const now = await readConfig(session.dir);
    if (
      unlocked &&
      CONFIG_FILES.every((f) => f === 'package-lock.json' || now[f] === unlocked[f]) &&
      (await isTrusted(session.dir, hashConfig(unlocked)))
    )
      await trust(session.dir, hashConfig(now));
    else if (!(await isTrusted(session.dir, hashConfig(now)))) {
      if (this.context.session === session) this.peers.runtime.status({ state: 'error', message: TRUST_CHANGED });
      return { ok: false, error: new Error(TRUST_CHANGED) };
    }
    return { ok: true };
  }

  /**
   * Set up the website tools of a project open read-only (setUpTools), whose preview runs from a private copy: the
   * shared store's install for its package files, installed there once when it is not, nothing written into the
   * project. A project the store does not serve has tools of its own, which only a writable session sets up.
   */
  private async setUpSharedTools(session: ProjectSession, signal?: AbortSignal): Promise<{ ok: true } | { ok: false; error?: unknown }> {
    const unset = () =>
      this.peers.runtime.status({
        state: 'error',
        message: 'The preview is not available while this project is read-only, because its website tools are not set up.'
      });
    if (this.context.session !== session) return { ok: false };
    const abort = (this.prepareAbort = new AbortController());
    const stop = () => abort.abort();
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    const line = (l: string) => {
      if (this.context.session !== session || abort.signal.aborted || !plainSetupLine(l)) return;
      this.peers.runtime.status({ state: 'preparing', message: l.slice(0, 120) });
    };
    try {
      this.peers.runtime.status({ state: 'preparing', message: 'Setting up website tools…' });
      if (await prepareSharedTools(session.dir, line, abort.signal)) return { ok: true };
      // Closed or called off meanwhile: the editor has been told already, and is told nothing more.
      if (!abort.signal.aborted && this.context.session === session) unset();
      return { ok: false };
    } catch (e) {
      if (abort.signal.aborted) return { ok: false };
      this.peers.runtime.status({ state: 'error', message: friendlyError((e as Error).message), detail: (e as Error).message });
      return { ok: false, error: e };
    } finally {
      if (!abort.signal.aborted) this.toolsLooked.add(session);
      signal?.removeEventListener('abort', stop);
      if (this.prepareAbort === abort) this.prepareAbort = null;
    }
  }

  /** A new project's tools handed to its preview and not set up by it: stopped, and the stage beside it removed. */
  async endCreatedTools(created: NonNullable<ToolSetup['createdTools']>) {
    created.abort.abort();
    try {
      await created.staged?.discard();
    } finally {
      created.settled?.();
    }
  }

  /** Stop a new project's tools not yet taken by its preview (the project closed, or another app took it over). */
  async dropCreatedTools(session?: ProjectSession | null) {
    const created = this.createdTools;
    if (!created || (session !== undefined && created.session !== session)) return;
    this.createdTools = null;
    await this.endCreatedTools(created);
  }

  /**
   * Reinstall the website's tools from scratch (the dependency manager's repair action). It runs with the other preview
   * work, so closing waits for it, and stops at each step once the project is closed or taken over.
   */
  repairDependencies(): Promise<void> {
    return this.peers.runtime.enqueue(async () => {
      const s = this.context.session;
      if (!s || s.readOnly) return;
      await this.peers.runtime.stopPreview();
      // The tools belong to whoever holds the project now.
      const owned = async () => this.context.session === s && (await s.stillOwner());
      if (!(await owned())) return;
      this.peers.runtime.status({ state: 'preparing', message: 'Reinstalling website tools…' });
      // While the files go, a website build copies none of the tools. They are unmarked first (the marker, npm's own record
      // and the app's note of it), so tools left part removed are never taken for set up, nor kept by the setup that
      // follows, which installs them all from nothing; it is
      // tracked as every install is (startRuntimeChecked).
      const done = this.changingTools();
      const stillOwned = async () => {
        if (!(await owned())) throw new Error('Canceled');
      };
      try {
        await unmarkTools(s.dir, stillOwned);
        await stillOwned();
        // Only an install the project owns (project-tools.ts) is removed: one it shares is never this project's to clear.
        const tools = toolsLocation(s.dir);
        if (tools.owner === 'project') await fs.rm(tools.modules, { recursive: true, force: true });
        // Of tools kept outside the project only its view goes, made again by the setup that follows: its links, never
        // what they lead to. The shared store's install for its lock goes too, installed again by that setup, unless
        // another project, or a copy of one, is served by it now.
        else {
          await fs.rm(tools.view, { recursive: true, force: true });
          await retireStoreTools(s.dir);
        }
        // Vite's cache is always the project's own, and goes too: what it optimized from the old tools is no use to the new.
        // Only while it really is inside the project (never through a link out of it), and a cache that cannot go stops
        // nothing: the setup that follows is what matters.
        await stillOwned();
        if (realFileInside(s.dir, tools.viteCache)) await fs.rm(tools.viteCache, { recursive: true, force: true }).catch(() => undefined);
      } catch (e) {
        // Taken over or closed meanwhile: the tools are someone else's now.
        if ((e as Error).message === 'Canceled') return;
        this.peers.runtime.status({ state: 'error', message: friendlyError((e as Error).message), detail: (e as Error).message });
        return;
      } finally {
        // The tools are about to be set up again, not missing, until the preview has looked at them once more.
        this.toolsLooked.delete(s);
        done();
      }
      await this.peers.runtime.startRuntimeNow();
    });
  }

  /**
   * Give the project open as `s` the build tools a site with a server needs for `provider` (#3820), before a build for
   * that host: the packages it lacks in package.json are worked out by npm in a private folder at the versions the
   * app pins (HOST_TOOL_VERSIONS), from the project's lock seeded with the reference lock's packages (#3823; as
   * reviewPackageChange works one out, with the preview running on), written with the lock as every write into the project
   * is, trusted as written, and the website tools set up for them; tools it declares but that are not set up (a download
   * that failed last time) are set up again. A new project has none of them (#3823). A project that has them is left as
   * it is: no npm, no write, no preview restart. `onSetup` is called once, as the
   * work begins; `signal` calls it off; `declareOnly` (a Git push, built by the host from the package files alone)
   * adds what package.json lacks and leaves setting the tools up to the preview. Null when the build can go ahead,
   * else why not.
   */
  async ensureHostTools(s: ProjectSession, provider: HostingProviderId, opts: HostToolsOptions = {}): Promise<string | null> {
    if (!hostToolsOf(provider).length) return null;
    // Looked at first outside the preview's queue, so a project that has them waits for no preview work. One with no
    // package.json (or one that can't be read) has nothing to add them to: it is built as it is, and the build says why not.
    const pkg = await readIfExists(join(s.dir, 'package.json')).catch(() => null);
    if (pkg === null || (!missingHostTools(pkg, provider).length && (opts.declareOnly || !(await this.hostToolsUnset(s, provider)))))
      return null;
    let result: string | null = HOST_TOOLS_CLOSED;
    await this.peers.runtime.enqueue(async () => {
      result = await this.ensureHostToolsNow(s, provider, opts);
    });
    return result;
  }

  /**
   * The package files (their config hash) whose host build tools were written into a project, until the website tools
   * have been set up for them: a setup that failed or stopped part way is set up again by the next build for a host.
   */
  private readonly hostToolsPending = new WeakMap<ProjectSession, string>();

  /**
   * Whether the website tools are not set up for the project's package files, and either the host build tools were
   * written into them and not yet set up (hostToolsPending), or any of `provider`'s build tools is missing from them.
   * Tools that are set up are taken as they are, as every build takes them.
   */
  private async hostToolsUnset(s: ProjectSession, provider: HostingProviderId): Promise<boolean> {
    if (await dependenciesReady(s.dir)) {
      this.hostToolsPending.delete(s);
      return false;
    }
    const pending = this.hostToolsPending.get(s);
    if (pending !== undefined && pending === (await configHash(s.dir))) return true;
    // In the install that serves the project, wherever it is (project-tools.ts).
    const { modules } = toolsLocation(s.dir);
    const found = await Promise.all(
      hostToolsOf(provider).map((name) =>
        fs.stat(join(modules, name, 'package.json')).then(
          () => true,
          () => false
        )
      )
    );
    return found.includes(false);
  }

  private async ensureHostToolsNow(s: ProjectSession, provider: HostingProviderId, opts: HostToolsOptions): Promise<string | null> {
    const { signal } = opts;
    const host = HOSTING_PROVIDER_LABELS[provider];
    // Read when said, not narrowed by the look at it below: the project can become read-only while npm runs.
    const readOnlyReason = (): string => s.readOnly?.reason ?? READ_ONLY;
    const gone = () => this.context.session !== s || !!this.peers.lifecycle.closing;
    const stopped = () => (gone() ? HOST_TOOLS_CLOSED : signal?.aborted ? HOST_TOOLS_CANCELLED : null);
    const halt = stopped();
    if (halt) return halt;
    const before = await readConfig(s.dir);
    if (before['package.json'] === null) return null;
    const missing = missingHostTools(before['package.json'], provider);
    // Being set up by something else (a new project's install, say): the build waits for that as it always has.
    if (!missing.length && (opts.declareOnly || this.toolsWork.running > 0 || !(await this.hostToolsUnset(s, provider)))) return null;
    // A read-only project's build runs from a copy, with what it has: one that declares them says the rest as ever.
    if (s.readOnly)
      return missing.length
        ? `This project is read-only, so the build tools for ${host} can’t be added to it, and the site can’t be built for ${host}.`
        : null;
    // What npm starts from is what was trusted, byte for byte.
    if (!(await isTrusted(s.dir, hashConfig(before)))) return TRUST_CHANGED;
    opts.onSetup?.();
    let files: PackageFiles | null = null;
    let npmrc: string | null = null;
    let specs: string[] = [];
    let reference = '';
    if (missing.length) {
      // Registered before anything is waited for: a close or takeover from here on stops npm, as it stops an install.
      const abort = new AbortController();
      this.prepareAbort = abort;
      const stop = () => abort.abort();
      if (signal?.aborted) stop();
      else signal?.addEventListener('abort', stop, { once: true });
      try {
        try {
          specs = hostToolSpecs(missing);
          reference = await fs.readFile(hostToolsReferenceLock(), 'utf8');
          // Read to see it unchanged when the files are written: npm settings that can't be read are never taken for none.
          npmrc = await readNpmrc(s.dir);
        } catch (e) {
          return `The build tools for ${host} couldn’t be added to the project: ${(e as Error).message}`;
        }
        const halted = stopped();
        if (halted) return halted;
        try {
          // Worked out from the public registry alone, whatever any npm settings say (but the network ones): the lock is trusted unreviewed.
          files = await resolvePackageFiles(
            {
              'package.json': before['package.json'],
              'package-lock.json': seededHostToolsLock(before['package-lock.json'] ?? '', reference),
              '.npmrc': npmrc
            },
            'install',
            ['--save-dev', '--save-exact'],
            specs,
            abort.signal,
            { publicRegistry: true }
          );
        } catch (e) {
          return stopped() ?? (abort.signal.aborted ? readOnlyReason() : hostToolsFailure(provider, e));
        }
      } finally {
        signal?.removeEventListener('abort', stop);
        if (this.prepareAbort === abort) this.prepareAbort = null;
      }
      const problem = hostToolsResolvedProblem(before['package.json'], files['package.json'], specs);
      if (problem) return `The build tools for ${host} weren’t added: ${problem}`;
      const source = hostToolsLockProblem(provider, before['package-lock.json'] ?? '', files['package-lock.json']);
      if (source) return source;
      const halted = stopped();
      if (halted) return halted;
    }
    await this.peers.runtime.stopPreview();
    // The preview starts again unless setting the tools up failed: it would only fail the same way, and says why already.
    let failed = false;
    try {
      if (files) {
        const resolved = files;
        let said: string | null = null;
        let done: (() => void) | null = null;
        try {
          const wrote = await this.peers.assets.writeFence(s)(async () => {
            if (gone()) return void (said = HOST_TOOLS_CLOSED);
            // Called off while the preview stopped: nothing is written.
            if (signal?.aborted) return void (said = HOST_TOOLS_CANCELLED);
            // The website tools are changing from here: a website build copying them meanwhile is called off (toolsWork).
            done = this.changingTools();
            // Right before the files are replaced, the build settings and npm settings are still what npm started from.
            const ready = async () => {
              const now = await readConfig(s.dir);
              return !CONFIG_FILES.some((f) => now[f] !== before[f]) && (await readNpmrc(s.dir).catch(() => undefined)) === npmrc;
            };
            if (!(await writePackageFiles(s.dir, resolved, before, ready)))
              return void (said = `The project’s build settings changed while the build tools for ${host} were being worked out, so nothing was changed. Publish again.`);
            this.toolsLooked.delete(s);
            // Set up for these files from here on, by this build or, should it stop or fail, by the next.
            this.hostToolsPending.set(s, hashConfig({ ...before, ...resolved }));
            try {
              // Trusted as written, with the rest of the build settings as they were trusted.
              await trust(s.dir, hashConfig({ ...before, ...resolved }));
            } catch (e) {
              said = `The build tools for ${host} were added, but saving the package files as trusted failed (${(e as Error).message}). Restart SiteOrigin Studio to review them.`;
            }
          });
          if (!wrote) said ??= stopped() ?? readOnlyReason();
        } catch (e) {
          said = `The project’s package files couldn’t be written: ${friendlyError((e as Error).message)}`;
        } finally {
          (done as (() => void) | null)?.();
        }
        if (said) return said;
      }
      const halted = stopped();
      if (halted) return halted;
      // The host builds from the package files: the preview, starting again, sets the tools up here.
      if (opts.declareOnly) return null;
      const set = await this.setUpTools(s, null, signal);
      if (set.ok) {
        this.hostToolsPending.delete(s);
        return null;
      }
      if ('error' in set && set.error !== undefined && !gone() && !signal?.aborted) {
        failed = true;
        return hostToolsFailure(provider, set.error);
      }
      return stopped() ?? readOnlyReason();
    } finally {
      // Queued behind this work, not waited for: the build goes ahead while the preview starts again.
      if (!failed && !gone()) void this.peers.runtime.startRuntime().catch(() => undefined);
    }
  }

  /** The website tools in the project's folder are being changed until the function returned is called (toolsWork). */
  changingTools(): () => void {
    this.toolsWork.running++;
    this.toolsWork.begun++;
    // Code intelligence reads the packages being changed: what it is answering, or has waiting, is answered as stopped
    // now rather than from a half-installed set, and nothing is asked until the change is done (CodeWorkspace.codeIntel).
    this.context.codeIntelClient?.stop();
    let ended = false;
    return () => {
      if (!ended) this.toolsWork.running--;
      ended = true;
    };
  }

  /**
   * Why the website cannot be built with the open project's tools now, or null (#1395): they are being set up or
   * reinstalled, or they are not set up, because setting them up failed or has not begun yet. A build copies them first,
   * so one started meanwhile would build from a half-installed copy and fail in ways that name nothing of the project.
   */
  async toolsUnready(s: ProjectSession): Promise<string | null> {
    if (this.toolsWork.running > 0) return TOOLS_SETTING_UP;
    if (await dependenciesReady(s.dir)) return null;
    if (this.toolsWork.running > 0) return TOOLS_SETTING_UP;
    // Not set up, and nothing setting them up. The preview stopped before setting them up (it says why, and Project
    // health shows it), or has not looked at them yet for this opening, which it is about to; or it found them set up
    // and they have changed since, which only a reinstall puts right.
    const runtime = this.context.session === s ? this.peers.runtime.runtimeStatus() : null;
    if (runtime?.state === 'error' && runtime.message === TRUST_CHANGED) return TRUST_CHANGED;
    // The package files are part of what the author trusted: changed outside the app, they are reviewed before any
    // reinstall removes the tools they replace.
    if (!(await isTrusted(s.dir, await configHash(s.dir)))) return TRUST_CHANGED;
    if (runtime?.state === 'error') return TOOLS_FAILED;
    return this.toolsLooked.has(s) ? TOOLS_MISSING : TOOLS_SETTING_UP;
  }
}
