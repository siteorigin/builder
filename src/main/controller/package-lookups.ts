/**
 * What Packages reads without changing anything: the open project's packages and where each is used, and, with the
 * author's consent, searches, updates and security advisories from the npm registry (#4631, #4632).
 */
import { app } from 'electron';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type {
  PackageUsage,
  ProjectPackages,
  PackageRegistryDetails,
  PackageSearchHit,
  PackageAdvisoriesCheck,
  PackageUpdatesCheck,
  RegistryResult
} from '@shared/api';
import { packageOf } from '../codecheck';
import type { ProjectSession } from '../project/session';
import { readIfExists } from '../project/fsutil';
import { projectEnv } from '../runtime/manager';
import { listPackages } from '../runtime/packages';
import { registryDetails, RegistryError, registryResult, searchRegistry } from '../runtime/package-registry';
import { ADVISORY_CONSENT_FILE, REGISTRY_CONSENT_FILE, registryConsentStore } from '../runtime/registry-consent';
import { advisoryQuery, fetchAdvisories, registryOverrides } from '../runtime/package-advisories';
import { checkUpdates } from '../runtime/package-updates';
import { loadSettings } from '../settings';
import type { ControllerContext, Coordinators } from './context';
import { readStrict, readNpmrc } from './package-files';

const REGISTRY_CLOSED = 'The project was closed, so its packages weren’t looked up.';
const REGISTRY_OFF = 'Looking packages up on the npm registry isn’t turned on for this project.';
const ADVISORIES_OFF = 'The security check isn’t turned on for this project.';
const CHECK_STOPPED = 'The check was stopped.';
/** A check of the project's packages (#4632): for updates, or for security advisories. */
type PackageCheckKind = 'updates' | 'advisories';
/** A check's answer, kept with the package files it read so it is never shown for files changed since. */
interface KeptCheck<T> {
  inputs: string;
  result: T;
}
/** What a check reads, as one digest: package.json, package-lock.json and the npm settings. */
const checkInputs = (files: ReadonlyArray<string | null>) => {
  const h = createHash('sha256');
  for (const f of files) h.update(f === null ? '\u0000' : `\u0001${f.length}\u0001${f}`);
  return h.digest('hex');
};
/**
 * Whose consent to ask the registry is (#4631): the project, by its ID, in its folder. A copy of the project elsewhere
 * (same ID, another folder) is asked again.
 */
const consentKey = (s: ProjectSession) => `${s.state.manifest.projectId}\n${s.dir}`;
/** A line of npm settings naming a registry (`registry=`, or a scope's `@scope:registry=`). */
const OWN_REGISTRY = /^\s*(?:@[^:\s]+:)?registry\s*=/m;

export class PackageLookups {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** The open project's npm packages (#1480), as Project health lists them, and why they can't be changed now. */
  async projectPackages(): Promise<ProjectPackages> {
    const s = this.context.session;
    if (!s)
      return {
        packages: [],
        locked: 'No project is open.',
        registryAllowed: false,
        ownRegistry: false,
        advisoriesAllowed: false,
        updates: null,
        advisories: null
      };
    // A package.json that is there but can't be read is said so, never listed as one with no packages.
    const pkg = await fs
      .readFile(join(s.dir, 'package.json'), 'utf8')
      .catch((e: NodeJS.ErrnoException) =>
        e.code === 'ENOENT' ? null : Promise.reject(new Error(`package.json can’t be read: ${e.message}`))
      );
    const packages = await listPackages(s.dir, pkg);
    const npmrc = await readNpmrc(s.dir).catch(() => null);
    const [registryAllowed, advisoriesAllowed] = await Promise.all([
      this.registryConsent.allowed(consentKey(s)),
      this.advisoryConsent.allowed(consentKey(s))
    ]);
    // A check's answer is shown only for the package files it read, and only while its consent stands.
    const kept = this.packageChecks.get(s);
    const read = kept?.updates || kept?.advisories ? await this.checkInputsOf(s).catch(() => null) : null;
    const locked = await this.peers.packages.packagesLocked(s);
    // Another project opened meanwhile: this one's answers are never given for it.
    const inputs = this.context.session === s ? read : null;
    return {
      packages,
      locked,
      registryAllowed,
      ownRegistry: !!npmrc && OWN_REGISTRY.test(npmrc),
      advisoriesAllowed,
      updates: registryAllowed && kept?.updates && kept.updates.inputs === inputs ? kept.updates.result : null,
      advisories: advisoriesAllowed && kept?.advisories && kept.advisories.inputs === inputs ? kept.advisories.result : null
    };
  }

  /** The files a check of `s`'s packages reads (#4632), and their digest. */
  private async checkFiles(s: ProjectSession) {
    const [pkg, packageLock, shrinkwrap, npmrc, userNpmrc] = await Promise.all([
      readIfExists(join(s.dir, 'package.json')),
      readIfExists(join(s.dir, 'package-lock.json')),
      readStrict(join(s.dir, 'npm-shrinkwrap.json')),
      readNpmrc(s.dir),
      // The author's own npm settings decide which registry npm uses too, from the home folder resolvePackageFiles runs
      // npm with (projectEnv): settings that can't be read are never taken for none.
      readStrict(join(process.env.HOME ?? app.getPath('home'), '.npmrc'))
    ]);
    // The lock npm installs from: a shrinkwrap when there is one (projectTools).
    const lock = shrinkwrap ?? packageLock;
    return { pkg, lock, npmrc, userNpmrc, inputs: checkInputs([pkg, packageLock, shrinkwrap, npmrc, userNpmrc]) };
  }

  private async checkInputsOf(s: ProjectSession): Promise<string> {
    return (await this.checkFiles(s)).inputs;
  }

  /** The last checks of each project's packages (#4632), while it is open. */
  private readonly packageChecks = new WeakMap<
    ProjectSession,
    { updates?: KeptCheck<PackageUpdatesCheck>; advisories?: KeptCheck<PackageAdvisoriesCheck> }
  >();
  /** Checks running, by kind and opening: one of each at a time, a second ask joining it. */
  private readonly checkRuns = new Map<
    string,
    { opening: string; kind: PackageCheckKind; abort: AbortController; done: Promise<unknown> }
  >();
  /** Which projects' security check may send their public packages to npm (#4632), kept apart from looking them up. */
  private readonly advisoryConsent = registryConsentStore(() => join(app.getPath('userData'), ADVISORY_CONSENT_FILE));

  /** Stop the checks of the project open as `opening` (#4632), of `kind` or both: their answers are no longer wanted. */
  cancelPackageChecks(opening: unknown, kind?: PackageCheckKind): void {
    for (const run of this.checkRuns.values()) if (run.opening === opening && (!kind || run.kind === kind)) run.abort.abort();
  }

  /**
   * Run the check of `kind` for the project open as `opening` (#4632), or join the one running: `run` reads the
   * package files and asks the registry. Its answer is kept for the files it read, and given, only while the same
   * project is open, its consent still stands and nobody stopped it.
   */
  private packageCheck<T>(
    opening: unknown,
    kind: PackageCheckKind,
    run: (s: ProjectSession, files: Awaited<ReturnType<PackageLookups['checkFiles']>>, signal: AbortSignal) => Promise<T>
  ): Promise<RegistryResult<T>> {
    const key = `${kind}\n${String(opening)}`;
    const running = this.checkRuns.get(key);
    // A stopped check is never joined: its answer is for no one.
    if (running && !running.abort.signal.aborted) return running.done as Promise<RegistryResult<T>>;
    const abort = new AbortController();
    let entry: { opening: string; kind: PackageCheckKind; abort: AbortController; done: Promise<unknown> } | null = null;
    const allowed = (s: ProjectSession) => (kind === 'updates' ? this.registryConsent : this.advisoryConsent).allowed(consentKey(s));
    const off = kind === 'updates' ? REGISTRY_OFF : ADVISORIES_OFF;
    const done = (async (): Promise<RegistryResult<T>> => {
      try {
        const at = await this.registryOpening(opening, false);
        if ('message' in at) return { ok: false, message: at.message, retry: false };
        if (!(await allowed(at.s))) return { ok: false, message: off, retry: false };
        const gone = () => this.context.session !== at.s || this.peers.lifecycle.workspaceKey !== opening;
        let files: Awaited<ReturnType<PackageLookups['checkFiles']>>;
        try {
          files = await this.checkFiles(at.s);
        } catch (e) {
          return { ok: false, message: `The project’s package files can’t be read: ${(e as Error).message}`, retry: true };
        }
        const r = abort.signal.aborted ? null : await registryResult(() => run(at.s, files, abort.signal));
        const still = !!r && (await allowed(at.s));
        // Everything checked after the last wait: closed, stopped or taken back meanwhile, the answer is for no one now.
        if (gone()) return { ok: false, message: REGISTRY_CLOSED, retry: false };
        if (!r || abort.signal.aborted) return { ok: false, message: CHECK_STOPPED, retry: true };
        if (!still) return { ok: false, message: off, retry: false };
        if (r.ok) {
          const kept = this.packageChecks.get(at.s) ?? {};
          (kept as Record<PackageCheckKind, KeptCheck<T>>)[kind] = { inputs: files.inputs, result: r.value };
          this.packageChecks.set(at.s, kept);
        }
        return r;
      } finally {
        if (this.checkRuns.get(key) === entry) this.checkRuns.delete(key);
      }
    })();
    entry = { opening: String(opening), kind, abort, done };
    this.checkRuns.set(key, entry);
    return done;
  }

  /**
   * Check the project open as `opening` for updates (#4632), once looking packages up is allowed for it: the latest
   * version of each of its own packages from the public registry, a few at a time within a budget.
   */
  checkPackageUpdates(opening: unknown): Promise<RegistryResult<PackageUpdatesCheck>> {
    return this.packageCheck(opening, 'updates', async (s, files, signal) => {
      if (files.pkg === null) throw new RegistryError('The project has no package.json, so it has no packages to check.', false);
      const packages = await listPackages(s.dir, files.pkg);
      return checkUpdates(packages, files.lock, { overrides: registryOverrides([files.npmrc, files.userNpmrc], projectEnv()), signal });
    });
  }

  /**
   * The security check of the project open as `opening` (#4632), once it is allowed for it: the advisories npm has for
   * the packages its lock resolves from the public registry, sent their names and versions alone.
   */
  checkPackageAdvisories(opening: unknown): Promise<RegistryResult<PackageAdvisoriesCheck>> {
    return this.packageCheck(opening, 'advisories', async (_s, files, signal) => {
      if (files.lock === null)
        throw new RegistryError('The project has no package-lock.json yet. Set up the website tools, then check again.', false);
      const query = advisoryQuery(files.lock, registryOverrides([files.npmrc, files.userNpmrc], projectEnv()));
      const { advisories, unreadable } = await fetchAdvisories(query, undefined, signal);
      return {
        checkedAt: Date.now(),
        advisories,
        checked: Object.keys(query.packages).length,
        skipped: query.skipped,
        over: query.over,
        unreadable
      };
    });
  }

  /** Let the security check send the project open as `opening`'s public packages to npm (#4632), or stop it. */
  async setPackageAdvisoryConsent(opening: unknown, allowed: unknown): Promise<{ ok: boolean; allowed: boolean; message?: string }> {
    if (allowed !== true) this.cancelPackageChecks(opening, 'advisories');
    const at = await this.registryOpening(opening, false);
    if ('message' in at) return { ok: false, allowed: false, message: at.message };
    const id = consentKey(at.s);
    await this.advisoryConsent.set(id, allowed === true);
    if (allowed !== true) delete this.packageChecks.get(at.s)?.advisories;
    return { ok: true, allowed: await this.advisoryConsent.allowed(id) };
  }

  /** Which projects' Packages may ask the public npm registry (#4631): kept in the app's settings folder, never the project. */
  private readonly registryConsent = registryConsentStore(() => join(app.getPath('userData'), REGISTRY_CONSENT_FILE));
  /** What Packages is asking the registry now, by the opening it asks for, so it can be stopped. */
  readonly registryAsks = new Set<{ opening: string; abort: AbortController }>();

  /**
   * The project open as `opening`, while Developer mode is on, when Packages may ask the registry for it (`asking`:
   * consent given), or why not. The session is the one asked in: a reply is never given to a project opened since.
   */
  private async registryOpening(opening: unknown, asking: boolean): Promise<{ s: ProjectSession } | { message: string }> {
    const s = this.context.session;
    if (!s || typeof opening !== 'string' || opening !== this.peers.lifecycle.workspaceKey) return { message: REGISTRY_CLOSED };
    if (!(await loadSettings()).settings.developerMode) return { message: 'Turn on Developer mode in Settings to look packages up.' };
    if (asking && !(await this.registryConsent.allowed(consentKey(s)))) return { message: REGISTRY_OFF };
    return this.context.session === s && this.peers.lifecycle.workspaceKey === opening ? { s } : { message: REGISTRY_CLOSED };
  }

  /**
   * Where the project open as `opening` uses the npm package `name` (#4633), found offline in its own files, while
   * Developer mode is on; or why it can't be told. The answer is for the project it was asked in, never one opened since.
   */
  async packageUsage(opening: unknown, name: unknown): Promise<{ ok: true; usage: PackageUsage } | { ok: false; message: string }> {
    if (typeof name !== 'string' || packageOf(name) !== name) return { ok: false, message: 'That is not the name of an npm package.' };
    const at = await this.registryOpening(opening, false);
    if ('message' in at) return { ok: false, message: at.message };
    const usage = await at.s.packageUsage(name);
    return this.context.session === at.s && this.peers.lifecycle.workspaceKey === opening
      ? { ok: true, usage }
      : { ok: false, message: REGISTRY_CLOSED };
  }

  /** Stop what Packages is asking the registry for `opening` (#4631): its answers are no longer wanted. */
  cancelPackageLookups(opening: unknown): void {
    for (const ask of this.registryAsks) if (ask.opening === opening) ask.abort.abort();
  }

  /** Let Packages ask the public npm registry for the project open as `opening`, or stop it, and what it asks now (#4631). */
  async setPackageRegistryConsent(opening: unknown, allowed: unknown): Promise<{ ok: boolean; allowed: boolean; message?: string }> {
    if (allowed !== true) {
      this.cancelPackageLookups(opening);
      this.cancelPackageChecks(opening, 'updates');
    }
    const at = await this.registryOpening(opening, false);
    if ('message' in at) return { ok: false, allowed: false, message: at.message };
    const id = consentKey(at.s);
    await this.registryConsent.set(id, allowed === true);
    if (allowed !== true) delete this.packageChecks.get(at.s)?.updates;
    return { ok: true, allowed: await this.registryConsent.allowed(id) };
  }

  /** Packages the public npm registry finds for `query`, for the project open as `opening` once it is allowed (#4631). */
  async searchPackages(opening: unknown, query: unknown): Promise<RegistryResult<PackageSearchHit[]>> {
    return this.askRegistry(opening, (signal) => searchRegistry(typeof query === 'string' ? query : '', undefined, signal));
  }

  /** What the public npm registry says of `name` (at `version`, else its latest), for the project open as `opening` (#4631). */
  async packageDetails(opening: unknown, name: unknown, version: unknown): Promise<RegistryResult<PackageRegistryDetails>> {
    return this.askRegistry(opening, (signal) =>
      registryDetails(typeof name === 'string' ? name : '', typeof version === 'string' && version.length <= 100 ? version : null, {
        signal
      })
    );
  }

  /**
   * `run` for the project open as `opening` once its consent is given, stopped when asked to (cancelPackageLookups, the
   * consent taken back). An answer is given only while the same project is open and its consent still given.
   */
  private async askRegistry<T>(opening: unknown, run: (signal: AbortSignal) => Promise<T>): Promise<RegistryResult<T>> {
    const ask = { opening: String(opening), abort: new AbortController() };
    this.registryAsks.add(ask);
    try {
      const at = await this.registryOpening(opening, true);
      if ('message' in at) return { ok: false, message: at.message, retry: false };
      const r = ask.abort.signal.aborted ? null : await registryResult(() => run(ask.abort.signal));
      const still = !!r && (await this.registryConsent.allowed(consentKey(at.s)));
      // Everything checked after the last wait: closed, stopped or taken back meanwhile, the answer is for no one now.
      if (this.context.session !== at.s || this.peers.lifecycle.workspaceKey !== opening)
        return { ok: false, message: REGISTRY_CLOSED, retry: false };
      if (!r || ask.abort.signal.aborted) return { ok: false, message: 'The lookup was stopped.', retry: true };
      if (!still) return { ok: false, message: REGISTRY_OFF, retry: false };
      return r;
    } finally {
      this.registryAsks.delete(ask);
    }
  }
}
