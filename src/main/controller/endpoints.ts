/**
 * The project's own API endpoints and the secrets its data sources sign in with, moved out of the Controller (#3715):
 * the +server.js and +server.ts files, test requests to the preview, the environment variables they read (#1481), and
 * the source secrets linked to those variables (#3045).
 */
import { app, dialog } from 'electron';
import { holdingMode } from '@shared/site-visibility';
import { ProjectSession } from '../project/session';
import { written } from '../project/save-error';
import { sourceStores } from '../sources/process';
import { linkedValue } from '../sources/secrets';
import { isSecretName, MIN_SECRET_LENGTH } from '@shared/sources';
import type { EndpointToolHost } from '@agent/endpoint-tools';
import { createAgentEndpoints, staticExportEndpoints } from '../project/agent-endpoints';
import { waitForEndpointRoute } from '../../runtime/preview-ready';
import { loadSettings } from '../settings';
import { loopbackPreview } from '../live/preview-proxy';
import {
  createEndpoint,
  deleteEndpoint,
  listEndpoints,
  readEndpoint,
  saveEndpoint,
  type EndpointDelete,
  type EndpointWrite
} from '../project/endpoints';
import {
  changeEndpointVariable,
  localEnvOverride,
  publicEnvAlias,
  readDeclaredEnvNames,
  readEndpointEnvironment,
  readPublicEnvValues,
  type EnvChange
} from '../project/endpoint-env';
import { sendEndpointRequest, type EndpointRequest, type EndpointResponse } from '../runtime/endpoint-request';
import { endpointFileFor, endpointProbe, newEndpointParams, type EndpointFile } from '@shared/endpoints';
import {
  envLinkProblem,
  envNameProblem,
  isPublicEnvName,
  type EndpointEnvironment,
  type EndpointVariableChange,
  type PublicEnvResult
} from '@shared/endpoint-env';
import type { ControllerContext, Coordinators } from './context';

/** The open project's API endpoints, their environment and its source secrets. */
export class EndpointCoordinator {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  // -------------------------------------------------------------------------
  // API endpoints (#1481): the project's own +server.js and +server.ts files, tested against its preview, and the
  // environment variables they read. The developer's code, so only with Developer mode, and only in the opening the
  // editor asked in.
  // -------------------------------------------------------------------------

  /**
   * The test request under way, called off by the next, by stopEndpointRequest, and when the project closes; and each
   * request sent with an id, by that id, from the moment it is sent (its project still being checked) until it is
   * answered, so stopping it by its id stops it before it starts as well as under way (#3056).
   */
  private endpointRequest: AbortController | null = null;
  private endpointRequestsNamed = new Map<string, AbortController>();

  /** The open project, when the Endpoints panel may use it in the opening `opening`; else why not. */
  async endpointsSession(opening: unknown, opts: { write?: boolean } = {}): Promise<{ s: ProjectSession } | { message: string }> {
    const s = this.context.session;
    const current = () =>
      this.context.session === s && !this.context.closing && typeof opening === 'string' && opening === this.context.workspaceKey;
    if (!s || !current()) return { message: 'No project is open.' };
    if (!(await loadSettings()).settings.developerMode)
      return { message: 'API endpoints are custom code, which needs Developer mode. Turn it on in Settings.' };
    if (!current()) return { message: 'No project is open.' };
    if (opts.write && s.readOnly) return { message: s.readOnly.reason };
    return { s };
  }

  /**
   * The routes of the project's own endpoints a static website's build would stop at (#2141), for the Export dialog to
   * warn of before it builds: asked with Developer mode off too, as it says no endpoint's code, and only in the opening
   * the dialog was shown in. Named whichever way the site is set to build, since the Publish dialog says why Static site
   * is unavailable for a site set to run as a server too (#2525). With them, `hook`: the project's own server hook, when
   * it has one (#2798), the other server code the Publish dialog picks a site with a server for. The generated hook every
   * site has is not one.
   */
  async staticExportEndpoints(
    opening: unknown
  ): Promise<{ ok: true; routes: string[]; complete: boolean; hook?: string } | { ok: false; message: string }> {
    const s = this.context.session;
    if (!s || this.context.closing || typeof opening !== 'string' || opening !== this.context.workspaceKey)
      return { ok: false, message: 'No project is open.' };
    try {
      const found = await staticExportEndpoints(s.dir);
      if (this.context.session !== s || this.context.closing || opening !== this.context.workspaceKey)
        return { ok: false, message: 'No project is open.' };
      const hook = s.ownServerHook();
      return { ok: true, ...found, ...(hook ? { hook } : {}) };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  /**
   * The public variables the open project declares (#3041), and whether .env on this computer gives each a value, for
   * the Publish dialog's review of a static website, which has them built in from there: asked with Developer mode off
   * too, and only in the opening the dialog was shown in. Never a value, and never a private variable's name.
   */
  async publicEnv(opening: unknown): Promise<PublicEnvResult> {
    const s = this.context.session;
    if (!s || this.context.closing || typeof opening !== 'string' || opening !== this.context.workspaceKey)
      return { ok: false, message: 'No project is open.' };
    // Held (Coming soon or Maintenance, #2616), the website is its holding page alone, built with none of them.
    if (holdingMode(s.state.site) !== null) return { ok: true, variables: [] };
    try {
      const names = (await readDeclaredEnvNames(s.dir)).filter(isPublicEnvName);
      const { missing } = await readPublicEnvValues(s.dir, names);
      if (this.context.session !== s || this.context.closing || opening !== this.context.workspaceKey)
        return { ok: false, message: 'No project is open.' };
      return { ok: true, variables: names.map((name) => ({ name, local: !missing.includes(name) })) };
    } catch (e) {
      return { ok: false, message: `The site’s public variables could not be read. ${e instanceof Error ? e.message : ''}`.trim() };
    }
  }

  /** The project's own API endpoints, by route. */
  async listEndpoints(opening: unknown): Promise<{ ok: true; endpoints: EndpointFile[] } | { ok: false; message: string }> {
    const at = await this.endpointsSession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    try {
      return { ok: true, endpoints: await listEndpoints(at.s.dir) };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  /** One endpoint's text, with the hash its save names. */
  async readEndpoint(file: unknown, opening: unknown): Promise<{ ok: true; text: string; hash: string } | { ok: false; message: string }> {
    const at = await this.endpointsSession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    if (typeof file !== 'string') return { ok: false, message: 'Choose an endpoint.' };
    return readEndpoint(at.s.dir, file);
  }

  /** Save an endpoint's text, while it still holds what was read (`hash`). The preview picks it up as any edit. */
  async saveEndpoint(file: unknown, text: unknown, hash: unknown, opening: unknown): Promise<EndpointWrite> {
    const at = await this.endpointsSession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    if (typeof file !== 'string' || typeof text !== 'string' || typeof hash !== 'string') return { ok: false, message: 'Nothing to save.' };
    return this.landEndpoint(at.s, [file], (fence) => saveEndpoint(at.s.dir, file, text, hash, fence));
  }

  /** Make a new endpoint under /api/, with a starter handler. */
  async createEndpoint(route: unknown, language: unknown, opening: unknown): Promise<EndpointWrite> {
    const at = await this.endpointsSession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    if (typeof route !== 'string' || (language !== 'ts' && language !== 'js'))
      return { ok: false, message: 'Give the endpoint an address and a language.' };
    const probe = newEndpointParams(route).length ? endpointProbe(route, await listEndpoints(at.s.dir).catch(() => null)) : route;
    return this.landEndpoint(at.s, [endpointFileFor(route, language)], (fence) => createEndpoint(at.s.dir, route, language, fence), probe);
  }

  /**
   * Delete an endpoint the author has open, while it still holds what was read (`hash`), and the folders it leaves
   * empty. The preview stops answering it as it would after any deletion.
   */
  async deleteEndpoint(file: unknown, hash: unknown, opening: unknown): Promise<EndpointDelete> {
    const at = await this.endpointsSession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    if (typeof file !== 'string' || typeof hash !== 'string') return { ok: false, message: 'Choose an endpoint.' };
    return this.landEndpoint(at.s, [file], (fence) => deleteEndpoint(at.s.dir, file, hash, fence));
  }

  /**
   * Run an endpoint write (`write`, given the fence to write through) so the preview runs what it wrote before this
   * resolves (#2234): its files land with the preview's hot updates held and are then handed to it, as a save's are,
   * so Vite takes them at once (a file made in a folder made just now is otherwise missed by the watcher, and a test
   * request answers 404). A preview of a private copy brings the copy up to date instead. A new endpoint's `route` is
   * waited for too, as SvelteKit adds a route to its list a moment after Vite has the file.
   */
  private async landEndpoint<T extends EndpointWrite | EndpointDelete>(
    s: ProjectSession,
    files: string[],
    write: (fence: (write: () => Promise<void>) => Promise<boolean>) => Promise<T>,
    route?: string
  ): Promise<T> {
    const fence = this.context.writeFence(s);
    let release: ((files: string[]) => void) | null = null;
    let r: T | null = null;
    let broke = false;
    try {
      r = await write((change) =>
        fence(async () => {
          release = this.context.stage ? null : ((await s.previewHold?.().catch(() => null)) ?? null);
          try {
            await change();
          } catch (e) {
            // Stopped part way: what it left on disk is handed over too (a file that was there already is not its).
            broke = (e as NodeJS.ErrnoException).code !== 'EEXIST';
            throw e;
          }
        })
      );
    } finally {
      // Only what was written is handed over: a refused save or a route already taken changed nothing.
      (release as ((files: string[]) => void) | null)?.(r?.ok || broke ? files : []);
    }
    if (!r.ok || this.context.session !== s) return r;
    await this.peers.exports.readEndpoints(s);
    if (this.context.session !== s || this.context.closing) return r;
    if (this.context.stage) {
      this.context.syncStage(s);
      await this.context.stageSync.catch(() => undefined);
    } else this.context.notifyPreview(s.revision);
    const dev = this.context.dev;
    if (
      !(await this.context.previewPublished(s.revision, 10_000)) ||
      !route ||
      !('endpoint' in r) ||
      this.context.session !== s ||
      this.context.dev !== dev ||
      dev?.status.state !== 'ready'
    )
      return r;
    const at = dev.url;
    const preview = loopbackPreview(at);
    if (preview)
      await waitForEndpointRoute(`http://127.0.0.1:${preview.port}`, route, r.endpoint.methods, {
        live: () => this.context.session === s && this.context.dev === dev && dev.url === at && !this.context.closing
      });
    return r;
  }

  /**
   * Send one test request to the project's preview server, calling off any still under way. Its answer is given only
   * while the project is still the one it was sent in.
   */
  async sendEndpointRequest(req: unknown, opening: unknown, id?: unknown): Promise<EndpointResponse> {
    const named = typeof id === 'string' && id ? id : null;
    const job = new AbortController();
    if (named) this.endpointRequestsNamed.set(named, job);
    try {
      const at = await this.endpointsSession(opening);
      if ('message' in at) return { ok: false, message: at.message };
      if (job.signal.aborted) return { ok: false, message: 'The request was stopped.' };
      const preview = loopbackPreview(this.context.dev?.url);
      if (!preview) return { ok: false, message: 'The preview is not running yet. Wait for it to start, then send the request again.' };
      this.endpointRequest?.abort();
      this.endpointRequest = job;
      try {
        const answer = await sendEndpointRequest(`http://127.0.0.1:${preview.port}`, req as EndpointRequest, { signal: job.signal });
        return this.context.session === at.s && opening === this.context.workspaceKey
          ? answer
          : { ok: false, message: 'The project was closed before the answer came.' };
      } finally {
        if (this.endpointRequest === job) this.endpointRequest = null;
      }
    } finally {
      if (named && this.endpointRequestsNamed.get(named) === job) this.endpointRequestsNamed.delete(named);
    }
  }

  /**
   * Call off the test request under way: the one sent with `id` only, when given, so a tester never stops another's
   * request; one not under way yet is stopped before it starts.
   */
  stopEndpointRequest(id?: unknown) {
    const named = typeof id === 'string' && id ? id : null;
    if (named) this.endpointRequestsNamed.get(named)?.abort();
    else this.endpointRequest?.abort();
  }

  /** The endpoints' environment variables: names, and whether each has a local value. Never a value. */
  async endpointEnvironment(opening: unknown): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }> {
    const at = await this.endpointsSession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    try {
      return { ok: true, environment: await this.withSourceSecrets(at.s, await readEndpointEnvironment(at.s.dir)) };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  /**
   * Why source secret `secret`'s value cannot go into endpoint variable `env` in `s`'s folder, or null: a local
   * environment file the preview reads in place of .env sets it too, so the source and the endpoints would sign in with
   * two different values; or a public variable is made from it, which would send the source's credential to browsers.
   */
  private async envOverrideProblem(s: ProjectSession, env: string, secret: string, copied: boolean): Promise<string | null> {
    try {
      // The project's own declarations decide which variables are public, which nothing here can tell: a saved value is
      // not copied there. A new one typed for a shared secret goes there as one typed in the Endpoints panel would.
      if (copied && (await readEndpointEnvironment(s.dir)).declarations === 'own')
        return `This project declares its variables itself (in its own src/env.js or src/env.ts), which decides whether ${env}’s value is sent to browsers, so "${secret}" is not given to ${env} from here. Give ${env} its value in the Endpoints panel.`;
      const over = await localEnvOverride(s.dir, env);
      if (over)
        return `${over} sets ${env} too, and the preview reads that value in place of the one in .env, so "${secret}" cannot share it. Remove ${env} from ${over} first.`;
      const alias = await publicEnvAlias(s.dir, env);
      return alias
        ? `${alias} is made from ${env}, and a public variable’s value is sent to browsers, so "${secret}" is not given to ${env}.`
        : null;
    } catch (e) {
      return `The files that could set ${env} could not be read, so "${secret}" cannot share it: ${(e as Error).message}`;
    }
  }

  /**
   * `environment` with the project's source secrets beside it (#3045): those with values of their own, which a variable
   * can be given, and those linked to a variable. Without them when they cannot be read: the variables are still shown.
   */
  private async withSourceSecrets(s: ProjectSession, environment: EndpointEnvironment): Promise<EndpointEnvironment> {
    const entries = await sourceStores(s)
      .secrets.entries(s.state.manifest.projectId)
      .catch(() => null);
    if (!entries) return environment;
    return {
      ...environment,
      sourceSecrets: {
        own: entries.filter((e) => e.env === undefined).map((e) => e.name),
        linked: entries.flatMap((e) => (e.env === undefined ? [] : [{ name: e.name, env: e.env }]))
      }
    };
  }

  /**
   * Declare a variable, or take its declaration away, and set or remove its local value in .env. The preview starts
   * again after a change, since the server reads its environment only as it starts. With `fromSourceSecret`, the value
   * is that source secret's own (#3045), never sent through the editor, and the secret is then linked to the variable,
   * so the credential is kept once, in .env, and changing it here changes what the source signs in with too.
   */
  async changeEndpointVariable(
    change: unknown,
    opening: unknown
  ): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }> {
    const at = await this.endpointsSession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    const { fromSourceSecret: from, ...rest } = (change && typeof change === 'object' ? change : {}) as EndpointVariableChange;
    if (from === undefined) {
      const r = await changeEndpointVariable(at.s.dir, change as EnvChange, this.context.writeFence(at.s));
      if (!r.ok) return r;
      if (r.changed) this.restartForEnvironment(at.s);
      return { ok: true, environment: await this.withSourceSecrets(at.s, r.environment) };
    }
    if (!isSecretName(from) || rest.value !== undefined) return { ok: false, message: 'That source secret cannot be used here.' };
    // Never into a public variable, whose value goes to every visitor (#3041): refused before the value is copied.
    const linkProblem = typeof rest.name === 'string' ? envLinkProblem(rest.name) : null;
    if (linkProblem) return { ok: false, message: linkProblem };
    const projectId = at.s.state.manifest.projectId;
    const secrets = sourceStores(at.s).secrets;
    let value: string;
    try {
      const kept = (await secrets.entries(projectId)).find((e) => e.name === from);
      if (!kept) return { ok: false, message: `The source secret "${from}" is not saved for this project’s folder.` };
      if (kept.env !== undefined) return { ok: false, message: `The source secret "${from}" already takes its value from ${kept.env}.` };
      value = (await secrets.resolve(projectId, [from]))[from];
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
    // Refused before anything is written: shared with a variable the preview reads from elsewhere, the secret could
    // not sign in with it, and its own value would be gone.
    const over =
      typeof rest.name === 'string' && !envNameProblem(rest.name) ? await this.envOverrideProblem(at.s, rest.name, from, true) : null;
    if (over) return { ok: false, message: over };
    // Added as a new variable, it never replaces the value of one already there, which the panel may not have shown yet:
    // checked as .env is written, so two added at once cannot both.
    const r = await changeEndpointVariable(
      at.s.dir,
      { ...rest, value },
      this.context.writeFence(at.s),
      rest.declare === true
        ? { ifUnset: `${rest.name} already has a value here: give it ${from}’s value with its Change value instead.` }
        : {}
    );
    if (!r.ok) return r;
    if (r.changed) this.restartForEnvironment(at.s);
    const partly = (why: string) => ({
      ok: false as const,
      message: `${rest.name} has the value of "${from}" now, but "${from}" was not linked to it, so it keeps its own copy: ${why}`
    });
    try {
      // Linked only while it still holds the value copied and the project is still open, both checked as the link is
      // written: a value saved meanwhile is kept, and a project closed meanwhile is left as it was.
      await secrets.set(
        projectId,
        from,
        { env: rest.name },
        { expected: value, still: () => this.context.session === at.s && !this.context.closing }
      );
    } catch (e) {
      return partly((e as Error).message);
    }
    return { ok: true, environment: await this.withSourceSecrets(at.s, r.environment) };
  }

  /**
   * Start the preview again so its server reads the environment as it is now: after .env was changed outside the app,
   * which the dev server does not watch. Says what the panel shows of it.
   */
  async reloadEndpointEnvironment(
    opening: unknown
  ): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }> {
    const at = await this.endpointsSession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    this.restartForEnvironment(at.s);
    return this.endpointEnvironment(opening);
  }

  /** A preview restart asked for by an environment change, and not yet begun: later changes share it. */
  private environmentRestart: ProjectSession | null = null;

  /**
   * Start `s`'s preview again once the preview work under way is done, for the environment its server reads as it
   * starts. Changes made before that restart begins are read by it, so they ask for no other; one made after asks again.
   */
  restartForEnvironment(s: ProjectSession) {
    if (this.context.session !== s || this.environmentRestart === s) return;
    this.environmentRestart = s;
    void this.context.runtimeQueue.then(() => {
      if (this.environmentRestart === s) this.environmentRestart = null;
      if (this.context.session === s && !this.context.closing) return this.context.startRuntime();
    });
  }

  /**
   * The assistant's endpoint tools (#1974) for run `runId` in `session`, the project it started in, ended with `signal`:
   * null when that is no longer the open project. Each call asks again that it still is, in the same opening, and that
   * Developer mode is still on (turning it off ends the code checks' epoch too).
   */
  agentEndpoints(session: unknown, runId: string, signal: AbortSignal): EndpointToolHost | null {
    const s = this.context.session;
    if (!s || s !== session || this.context.closing) return null;
    const opening = this.context.workspaceKey;
    const epoch = this.peers.code.codeEpoch;
    const current = () =>
      this.context.session === s && !this.context.closing && this.context.workspaceKey === opening && this.peers.code.codeEpoch === epoch;
    return createAgentEndpoints({
      session: s,
      runId,
      signal,
      blocked: async (write) => {
        if (signal.aborted) return 'Canceled';
        if (!current()) return 'The project was closed.';
        if (!(await loadSettings()).settings.developerMode)
          return 'API endpoints are custom code, which needs Developer mode, and it was turned off. Tell the author.';
        if (!current()) return 'The project was closed.';
        if (write && s.readOnly) return s.readOnly.reason;
        return null;
      },
      preview: () => {
        const p = current() ? loopbackPreview(this.context.dev?.url) : null;
        return p ? `http://127.0.0.1:${p.port}` : null;
      },
      stillAllowed: () => current() && !signal.aborted,
      restartPreview: () => this.restartForEnvironment(s)
    });
  }

  /** The names of the secrets the open project's sources can sign in with, never their values. */
  async sourceSecretNames(opening: string): Promise<string[]> {
    const s = this.context.session;
    return s && opening === this.context.workspaceKey ? sourceStores(s).secrets.names(s.state.manifest.projectId) : [];
  }

  /**
   * Keep `value` as the open project's source secret `name`, in the user's own source-secrets.json, or forget it (null):
   * for the project in its own folder only, so a copy of it elsewhere keeps the secrets it has (#1543).
   */
  async setSourceSecret(name: string, value: string | null, opening: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s || opening !== this.context.workspaceKey || this.context.closing) return { ok: false, message: 'No project is open.' };
    // A project open only to look at changes nothing it signs in with, as it saves and syncs no source.
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    try {
      const secrets = sourceStores(s).secrets;
      // A secret linked to an endpoint variable has its value there (#3045): a new one changes the variable, so the
      // source and the endpoints keep signing in with the same credential.
      const env =
        typeof value === 'string' ? (await secrets.entries(s.state.manifest.projectId)).find((e) => e.name === name)?.env : undefined;
      if (env !== undefined && typeof value === 'string') {
        const v = value.trim();
        if (v.length < MIN_SECRET_LENGTH) return { ok: false, message: `A secret is at least ${MIN_SECRET_LENGTH} characters.` };
        const over = await this.envOverrideProblem(s, env, name, false);
        if (over) return { ok: false, message: over };
        const r = await this.changeEndpointVariable({ name: env, value: v }, opening);
        return r.ok ? { ok: true } : { ok: false, message: r.message };
      }
      await secrets.set(s.state.manifest.projectId, name, value);
      return { ok: true };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  /**
   * The open project's source secrets linked to an endpoint variable (#3045), each with why it cannot sign in now, if
   * it cannot; and the variables a secret can be linked to: those .env gives a value, while Developer mode is on and the
   * project can be changed (null otherwise). Never a value.
   */
  async sourceSecretLinks(
    opening: string
  ): Promise<{ links: Array<{ name: string; env: string; problem: string | null }>; variables: string[] | null }> {
    const s = this.context.session;
    if (!s || opening !== this.context.workspaceKey || this.context.closing) return { links: [], variables: null };
    const entries = await sourceStores(s)
      .secrets.entries(s.state.manifest.projectId)
      .catch(() => []);
    const links = entries.flatMap((e) => (e.env === undefined ? [] : [{ name: e.name, env: e.env, problem: e.problem }]));
    const at = await this.endpointsSession(opening, { write: true });
    if ('message' in at) return { links, variables: null };
    const environment = await readEndpointEnvironment(at.s.dir).catch(() => null);
    return { links, variables: environment ? environment.variables.filter((v) => v.local).map((v) => v.name) : [] };
  }

  /**
   * Link the open project's source secret `name` to endpoint variable `env` (#3045): it then signs in with the value
   * the project's .env gives the variable, kept once, there, so changing it for the endpoints changes it for the source
   * too. Any value of its own is forgotten. With `env` null, the secret keeps a copy of the variable's value as its own
   * instead, from then on apart from the variable; or none, when the variable has no value it can sign in with. Linking
   * needs Developer mode, as the variable's value is changed in the Endpoints panel; keeping a copy does not.
   */
  async linkSourceSecret(name: string, env: string | null, opening: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s || opening !== this.context.workspaceKey || this.context.closing) return { ok: false, message: 'No project is open.' };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (!isSecretName(name)) return { ok: false, message: 'That secret cannot be linked.' };
    const projectId = s.state.manifest.projectId;
    const secrets = sourceStores(s).secrets;
    try {
      if (env === null) {
        const kept = (await secrets.entries(projectId)).find((e) => e.name === name);
        if (kept?.env === undefined) return { ok: true };
        // A .env that cannot be read now leaves the link as it is: once it can be, the secret signs in with it again.
        const linked = await linkedValue(s.dir, name, kept.env);
        if (linked.value === null && 'unreadable' in linked) return { ok: false, message: linked.problem };
        if (this.context.session !== s || this.context.closing) return { ok: false, message: 'No project is open.' };
        // With no value to copy, the link goes and the secret is not saved: a value of its own can then be given.
        await secrets.set(projectId, name, linked.value);
        return { ok: true };
      }
      const problem = typeof env === 'string' ? envLinkProblem(env) : 'Name the endpoint variable.';
      if (problem) return { ok: false, message: problem };
      const at = await this.endpointsSession(opening, { write: true });
      if ('message' in at) return { ok: false, message: at.message };
      // Only to a variable whose value it can sign in with now: one it could not would leave the source unable to sync.
      const linked = await linkedValue(s.dir, name, env);
      if (linked.problem !== null) return { ok: false, message: linked.problem };
      if (this.context.session !== s || this.context.closing) return { ok: false, message: 'No project is open.' };
      await secrets.set(projectId, name, { env });
      return { ok: true };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  /** The project is closing, or its exports end: a test request to its endpoints is the project's too. */
  abortRequests() {
    this.endpointRequest?.abort();
    for (const job of this.endpointRequestsNamed.values()) job.abort();
  }
}
