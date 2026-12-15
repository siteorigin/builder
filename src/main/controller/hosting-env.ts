/**
 * A full site's variables at its host or on its web server (#2522, #3342), and the project's own scripts run around a
 * publish (#4560).
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { ProjectSession } from '../project/session';
import { opaqueOk } from '../remote/binding';
import { DEPLOY_BINDING_ID_RE, readDeployBinding, readDeployBindingsToReplace, writeDeployBindings } from '../hosting/binding';
import { HostingError, HostingSignInRefused, type EnvTarget, type HostingProviders } from '../hosting/provider';
import { declaredScripts, readPackageJson } from '../hosting/publish-hooks';
import { credentialSecrets, type WebServerTarget } from '../hosting/web-server';
import { changeWebServerEnv, listWebServerEnv, type WebServerEnvAt } from '../hosting/web-server-env';
import type { WebServerCredential } from '../hosting/web-server-credentials';
import { openWebServerLog } from '../hosting/web-server-log';
import { webServerTarget } from '../hosting/web-server-host';
import {
  ownDeployIds,
  isHostingPublishMode,
  publishHookNameProblem,
  publishHooksProblem,
  type HostingPublishHooks,
  type HostingPublishScriptsResult,
  type HostingSetPublishHooksResult,
  type HostingEnvResult,
  type HostingEnvSetup,
  type HostingEnvVariable,
  type HostingSetEnvResult,
  type HostingRemoveEnvResult,
  type HostingBinding,
  type HostingFailure,
  type HostingProviderId,
  ENV_VALUE_WARNING_TEXT
} from '@shared/hosting';
import { holdsSecretValue } from '@shared/sources';
import { loadSettings } from '../settings';
import { envValueWarning } from '../project/env-value-warning';
import { LocalEnvReferenceError, readDeclaredEnvNames, readEndpointEnvironment, readLocalEnvValue } from '../project/endpoint-env';
import { envNameProblem, envValueProblem } from '@shared/endpoint-env';
import { timed } from '../perf';
import { READ_ONLY } from './shared';
import { HostingAccess } from './hosting-access';
import { DestinationPublishing } from './hosting-destinations';

/** A full site's target at a host reached with a token, for its variables (#2522). */
type HostEnvAt = {
  s: ProjectSession;
  binding: HostingBinding;
  target: EnvTarget;
  adapter: NonNullable<HostingProviders[HostingProviderId]>;
  token: string;
  web?: undefined;
};

/** A full site's Node.js app on the author's own web server, for its variables (#3342): signed in to as its target is. */
type WebEnvAt = { s: ProjectSession; binding: HostingBinding; web: { target: WebServerTarget; root: string; publicUrl: string } };

/** Reads and changes the variables at a target, and keeps its publish scripts. */
export class HostingEnvironment extends DestinationPublishing {
  /**
   * The open project's target for its variables (#2522): bound as the author confirmed it (`bindingId`), for a full
   * site, at a host that can read and set them there, with the token saved for it; or a web server's Node.js app
   * (#3342), with the password or key kept for its target.
   */
  private async hostingEnvTarget(bindingId: unknown): Promise<HostEnvAt | WebEnvAt | HostingFailure> {
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId))
      return { ok: false, code: 'invalid', message: 'Choose the site to publish to.' };
    let binding: HostingBinding | null;
    try {
      // Variables are a full site's: only its target is read, never the static site's.
      binding = await readDeployBinding(s.dir, this.deployOwner(s), 'full');
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    if (!binding) return { ok: false, code: 'not-bound', message: 'Choose where this project publishes with a server first.' };
    if (binding.id !== bindingId)
      return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    if (binding.mode !== 'full')
      return {
        ok: false,
        code: 'unsupported-target',
        message: 'Variables are set on the host for a site with a server only: this project publishes a static site there.'
      };
    if (binding.provider === 'web-server') {
      if (binding.kind !== 'app' || !binding.server || !binding.app || !this.hostingCapabilities(binding.provider).targets.app?.env)
        return { ok: false, code: 'unsupported-target', message: 'The app cannot read or set variables on this host yet.' };
      // FTPS signs in for nothing here: its app's variables are set in cPanel.
      let credential: WebServerCredential | null = {};
      if (binding.server.protocol !== 'ftps') {
        try {
          credential = await this.webServerCredentials.resolve(binding.id, this.webServerOwner(s, binding.server));
        } catch (e) {
          return { ok: false, code: 'failed', message: (e as Error).message };
        }
        if (!credential)
          return {
            ok: false,
            code: 'not-connected',
            message: `No password is saved for ${binding.siteName} on this computer. Enter it again under Web server, then try again.`
          };
      }
      if (this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
      return {
        s,
        binding,
        web: { target: webServerTarget(binding.server, credential), root: binding.app.root, publicUrl: binding.server.publicUrl }
      };
    }
    const access = await this.hostingAccess(binding.provider, {
      connectionId: binding.connectionId,
      need: HostingAccess.kindFeature(binding.kind)
    });
    if ('ok' in access) return access;
    if (!this.hostingCapabilities(binding.provider).targets[binding.kind]?.env)
      return { ok: false, code: 'unsupported-target', message: 'The app cannot read or set variables on this host yet.' };
    if (this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
    return {
      s,
      binding,
      target: { accountId: binding.accountId, kind: binding.kind, siteId: binding.siteId },
      adapter: access.adapter,
      token: access.token
    };
  }

  /**
   * What went wrong reading, setting or removing (`op`) a variable on a host, in the app's own words: a host's message
   * could carry the value it was sent, so none is passed on. Anything but the host's definite answer, while setting or
   * removing one, leaves it open whether the host took the change.
   */
  private hostingEnvFailed(e: unknown, name: string | null, secrets: readonly string[] = [], op: 'set' | 'remove' = 'set'): HostingFailure {
    // An adapter's own remedy for a write the host refused, which names no value: said as it is (#2526), unless it holds
    // what it was sent all the same. Every other failure keeps the app's own words below.
    if (name && e instanceof HostingError && e.remedy && e.code === 'failed' && !holdsSecretValue(e.message, secrets))
      return { ok: false, code: e.code, message: e.message };
    const code = e instanceof HostingError ? e.code : name ? 'outcome-unknown' : 'failed';
    const removing = op === 'remove';
    switch (code) {
      case 'auth-rejected':
        // A sign-in the host no longer accepts says so in the app's own words (signedInAdapter).
        if (e instanceof HostingSignInRefused) return { ok: false, code, message: e.message };
        return { ok: false, code, message: 'The host refused the saved API token. Connect to it again.' };
      case 'not-found':
        return { ok: false, code, message: 'The site this project publishes to is not at the host any more. Choose its site again.' };
      case 'unsupported-target':
        // The host keeps the variable for the live site together with other environments: a change would reach them.
        if (name && removing)
          return {
            ok: false,
            code,
            message: `The host has ${name} for the live site together with other environments, so removing it would take it from them too. Remove it in the host’s settings instead.`
          };
        return {
          ok: false,
          code,
          message: name
            ? `The host has ${name} for the live site together with other environments, so a new value would reach them too. Give the live site its own ${name} in the host’s settings, then set it here.`
            : 'The host could not say which variables are set on the site. Try again.'
        };
      case 'cancelled':
        return {
          ok: false,
          code,
          message: name ? `${name} was not ${removing ? 'removed from' : 'set on'} the host.` : 'The host was not asked.'
        };
      case 'invalid':
        // The host keeps the variable where the site's server code cannot read it: setting it again would change nothing.
        if (name && removing)
          return {
            ok: false,
            code,
            message: `The host keeps ${name} where the site’s server code cannot read it, so it is left as it is. Remove it in the site’s settings at the host.`
          };
        if (name)
          return {
            ok: false,
            code,
            message: `The host keeps ${name} where the site’s server code cannot read it. Let its functions use it in the site’s settings at the host, then set it again.`
          };
        return { ok: false, code: 'failed', message: 'The host could not say which variables are set on the site. Try again.' };
      case 'outcome-unknown':
        if (name && removing)
          return {
            ok: false,
            code,
            message: `The host stopped answering while ${name} was removed, so it may or may not still have it. Check it at the host, or remove it again.`
          };
        return {
          ok: false,
          code,
          message: name
            ? `The host stopped answering while ${name} was set, so it may or may not have the new value. Check it at the host, or set it again.`
            : 'The host could not say which variables are set on the site. Try again.'
        };
      default:
        return {
          ok: false,
          code: 'failed',
          message: name
            ? `The host did not ${removing ? 'remove' : 'set'} ${name}. Try again.`
            : 'The host could not say which variables are set on the site. Try again.'
        };
    }
  }

  /**
   * Read or change a web server's Node.js app's variables (#3342) with `run`, signed in as its target is: called off when
   * the project closes, and logged as an operation of its own, in words that never hold a value.
   */
  private async webServerEnvRun<T>(s: ProjectSession, web: WebEnvAt['web'], run: (at: WebServerEnvAt) => Promise<T>): Promise<T> {
    const abort = new AbortController();
    this.webServerEnvRuns.add(abort);
    const log = openWebServerLog(this.webServerLog, 'variables', web.target);
    try {
      if (this.context.session !== s || this.context.closing) throw new HostingError('cancelled', 'No project open.');
      return await run({
        ...web,
        owner: s.state.manifest.projectId,
        connect: this.webServerConnect,
        signal: abort.signal,
        ...(log ? { log } : {})
      });
    } catch (e) {
      log?.stopped(e instanceof HostingError ? `${e.code}: ${e.message}` : 'failed');
      throw e;
    } finally {
      this.webServerEnvRuns.delete(abort);
    }
  }

  /** What a web server's app's variables came to when SiteOrigin Studio can't change them there (#3342): where the author does. */
  private static webServerEnvSetupSaid(setup: HostingEnvSetup, name: string, op: 'set' | 'remove'): HostingError {
    return new HostingError(
      'failed',
      setup === 'cpanel'
        ? `SiteOrigin Studio can’t ${op} ${name} on this web server. ${op === 'set' ? 'Add' : 'Remove'} it under the app in cPanel’s Setup Node.js App, then restart the app.`
        : `SiteOrigin Studio changes the app’s variables once it has published the site to it. Publish the site, then ${op} ${name}.`,
      { remedy: true }
    );
  }

  /**
   * Set `name` on a web server's app to `value`, or remove it (null), and restart the app (#3342): what to tell the
   * author once it is done but the app wasn't restarted, or undefined when it was.
   */
  private async webServerEnvChange(at: WebEnvAt, name: string, value: string | null): Promise<string | undefined> {
    const done = await this.webServerEnvRun(at.s, at.web, (op) => changeWebServerEnv(op, name, value));
    const removing = value === null;
    if ('setup' in done) throw HostingEnvironment.webServerEnvSetupSaid(done.setup, name, removing ? 'remove' : 'set');
    if (done.othersChanged)
      return `${name} is ${removing ? 'removed from' : 'set on'} the server, but the app’s other variables aren’t as SiteOrigin Studio sent them, so it didn’t restart the app. Check them under the app in cPanel’s Setup Node.js App, then restart the app there.`;
    if (done.restarted) return undefined;
    return removing
      ? `${name} is removed from the server, but SiteOrigin Studio couldn’t confirm the app restarted, so the live site may still use it. Restart the app in cPanel’s Setup Node.js App.`
      : `${name} is set on the server, but SiteOrigin Studio couldn’t confirm the app restarted, so the live site may not use it yet. Restart the app in cPanel’s Setup Node.js App.`;
  }

  /**
   * The variables the open project's endpoints read (src/env-names.json), and whether each is set on the target the
   * author confirmed (`bindingId`) and in the project's .env (#2522, #2526). Never a value: the host is asked only which
   * of the names it has. Where a web server's app can't be asked (#3342), the names alone, with where to set them.
   */
  hostingEnv(bindingId: unknown): Promise<HostingEnvResult> {
    return timed(
      'controller.hostingEnv',
      () => this.hostingEnvNow(bindingId),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  private async hostingEnvNow(bindingId: unknown): Promise<HostingEnvResult> {
    try {
      const at = await this.hostingEnvTarget(bindingId);
      if ('ok' in at) return at;
      const names = await readDeclaredEnvNames(at.s.dir);
      // Whether .env sets each is this computer's alone: a .env that cannot be read says none, and the host is still asked.
      const local = await readEndpointEnvironment(at.s.dir).then(
        (e) => new Set(e.variables.filter((v) => v.local).map((v) => v.name)),
        () => new Set<string>()
      );
      let listed: unknown;
      if (at.web) {
        const web = at.web;
        try {
          const read = names.length ? await this.webServerEnvRun(at.s, web, (op) => listWebServerEnv(op, names)) : { set: [] };
          if ('setup' in read) return { ok: true, setup: read.setup, names };
          listed = read.set;
        } catch (e) {
          // Its own words, which name no value, as they are: where it can't be asked otherwise says what to do.
          const secrets = credentialSecrets(web.target);
          if (e instanceof HostingError && e.remedy && !holdsSecretValue(e.message, secrets))
            return { ok: false, code: e.code, message: e.message };
          return this.hostingEnvFailed(e, null, secrets);
        }
      } else {
        try {
          listed = names.length ? await at.adapter.listEnv!(at.token, at.target, names) : [];
        } catch (e) {
          return this.hostingEnvFailed(e, null, [at.token]);
        }
      }
      // Only names it was asked about, whatever else the host says it has.
      const set = new Set(Array.isArray(listed) ? listed.filter((n): n is string => typeof n === 'string' && names.includes(n)) : []);
      return { ok: true, variables: names.map((name): HostingEnvVariable => ({ name, host: set.has(name), local: local.has(name) })) };
    } catch {
      return { ok: false, code: 'failed', message: 'The site’s variables could not be read.' };
    }
  }

  /**
   * The scripts the open project's package.json declares (#4560), which a target's publish can run: in Developer mode
   * alone. Those whose names npm would read as something else are not offered.
   */
  async hostingPublishScripts(): Promise<HostingPublishScriptsResult> {
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (!(await loadSettings()).settings.developerMode)
      return { ok: false, code: 'invalid', message: 'Publish scripts need Developer mode. Turn it on in Settings.' };
    const scripts = Object.keys(declaredScripts(await readPackageJson(s.dir))).filter((n) => publishHookNameProblem(n) === null);
    return { ok: true, scripts };
  }

  /**
   * Keep the package.json scripts a publish to the target the author confirmed (`bindingId`) runs (#4560): each a
   * script the project's package.json declares, or one the target already runs (so one taken out of package.json can
   * still be left in place while another is changed). In Developer mode, and not while a publish is under way.
   */
  async hostingSetPublishHooks(request: unknown): Promise<HostingSetPublishHooksResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    if (!isHostingPublishMode(r.mode))
      return { ok: false, code: 'invalid', message: 'Choose whether to publish a static site or a site with a server.' };
    const mode = r.mode;
    if (typeof r.bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(r.bindingId))
      return { ok: false, code: 'invalid', message: 'Choose the site to publish to.' };
    const bindingId = r.bindingId;
    const problem = publishHooksProblem(r.hooks);
    if (problem) return { ok: false, code: 'invalid', message: problem };
    const given = r.hooks as HostingPublishHooks;
    const hooks: HostingPublishHooks = { beforePublish: [...given.beforePublish], afterPublish: [...given.afterPublish] };
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    const busy: HostingSetPublishHooksResult = {
      ok: false,
      code: 'busy',
      message: 'Wait for the publish under way to finish, then choose its scripts.'
    };
    if (this.hostingRun || this.publishHooksSaving.has(s)) return busy;
    // No publish starts until they are kept, or not, from here: it would run the scripts kept before.
    this.publishHooksSaving.add(s);
    const owner = this.deployOwner(s);
    let out: HostingSetPublishHooksResult = busy;
    try {
      if (!(await loadSettings()).settings.developerMode)
        return { ok: false, code: 'invalid', message: 'Publish scripts need Developer mode. Turn it on in Settings.' };
      const wrote = await this.context.writeFence(s)(async () => {
        if (this.hostingRun || this.settingEnv(s)) return void (out = busy);
        if (this.context.session !== s || this.context.closing)
          return void (out = { ok: false, code: 'closed', message: 'The project was closed before its publish scripts were kept.' });
        const all = await readDeployBindingsToReplace(s.dir, owner);
        const now = all[mode];
        if (!now || now.id !== bindingId)
          return void (out = {
            ok: false,
            code: 'not-bound',
            message: 'The site this project publishes to has changed. Check it, then choose its scripts again.'
          });
        const declared = declaredScripts(await readPackageJson(s.dir));
        const kept = new Set([...(now.publishHooks?.beforePublish ?? []), ...(now.publishHooks?.afterPublish ?? [])]);
        const unknown = [...hooks.beforePublish, ...hooks.afterPublish].find((n) => !Object.hasOwn(declared, n) && !kept.has(n));
        if (unknown) return void (out = { ok: false, code: 'invalid', message: `The project’s package.json has no ${unknown} script.` });
        const next = { ...now, publishHooks: hooks };
        await writeDeployBindings(s.dir, owner, { ...all, [mode]: next });
        out = { ok: true, binding: (await readDeployBinding(s.dir, owner, mode)) ?? next };
      });
      if (!wrote) return { ok: false, code: 'closed', message: 'The project was closed before its publish scripts were kept.' };
      return out;
    } catch (e) {
      return { ok: false, code: 'failed', message: `The publish scripts could not be kept: ${(e as Error).message}` };
    } finally {
      this.publishHooksSaving.delete(s);
    }
  }

  /**
   * Set or replace one variable on the target the author confirmed (#2522, #2526): to the value they entered, or to
   * the one the project's .env holds (`source: 'local'`), read here and never sent to the editor. Only a name
   * src/env-names.json declares, and not while a publish is under way. The value reaches the host's adapter and
   * nothing else: never a result, a log or an error's message.
   */
  hostingSetEnv(request: unknown): Promise<HostingSetEnvResult> {
    return timed(
      'controller.hostingSetEnv',
      () => this.hostingSetEnvNow(request),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  private async hostingSetEnvNow(request: unknown): Promise<HostingSetEnvResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    if (typeof r.name !== 'string' || envNameProblem(r.name))
      return { ok: false, code: 'invalid', message: 'That is not a variable’s name.' };
    const name = r.name;
    if (r.source !== 'entered' && r.source !== 'local') return { ok: false, code: 'invalid', message: 'Say where the value comes from.' };
    if (r.source === 'local' && r.allow !== undefined && !(typeof r.allow === 'string' && /^[A-Za-z0-9_-]{43}$/.test(r.allow)))
      return { ok: false, code: 'invalid', message: 'That is not a confirmation to send the value.' };
    if (r.source === 'entered') {
      if (typeof r.value !== 'string') return { ok: false, code: 'invalid', message: 'A value must be text.' };
      if (r.value === '') return { ok: false, code: 'invalid', message: `Enter a value for ${name}.` };
      const problem = envValueProblem(r.value);
      if (problem) return { ok: false, code: 'invalid', message: problem };
    }
    if (this.hostingRun) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then set the variable.' };
    try {
      const at = await this.hostingEnvTarget(r.bindingId);
      if ('ok' in at) return at;
      if (!(await readDeclaredEnvNames(at.s.dir)).includes(name))
        return {
          ok: false,
          code: 'invalid',
          message: `${name} is not a variable the site’s endpoints read. Add it in the Endpoints panel first.`
        };
      let value: string | null;
      if (r.source === 'local') {
        try {
          value = await readLocalEnvValue(at.s.dir, name);
        } catch (e) {
          if (e instanceof LocalEnvReferenceError)
            return {
              ok: false,
              code: 'invalid',
              message: `${name} in this project’s .env is made from another variable, which the host would not read the same way. Enter its value instead.`
            };
          return { ok: false, code: 'failed', message: 'The project’s .env could not be read.' };
        }
        if (value === null) return { ok: false, code: 'invalid', message: `${name} has no value in this project’s .env.` };
        if (value === '')
          return { ok: false, code: 'invalid', message: `${name} is empty in this project’s .env. Enter a value for it instead.` };
        if (envValueProblem(value))
          return {
            ok: false,
            code: 'invalid',
            message: `${name}’s value in this project’s .env cannot be sent. Enter a value for it instead.`
          };
        // One for development rather than the live site goes only once the author confirms that kind (#3203): what the
        // editor is told is the kind alone, never the value or any part of it.
        const warning = envValueWarning(value);
        if (warning) {
          let opening = this.envConfirmOpenings.get(at.s);
          if (!opening) this.envConfirmOpenings.set(at.s, (opening = randomUUID()));
          const confirm = createHmac('sha256', this.envConfirmKey)
            .update(JSON.stringify([opening, at.s.dir, at.binding.id, name, value]))
            .digest('base64url');
          if (r.allow !== confirm)
            return {
              ok: false,
              code: 'dev-value',
              warning,
              confirm,
              message: `${name} in this project’s .env ${ENV_VALUE_WARNING_TEXT[warning]}.`
            };
          this.envConfirmKey = randomBytes(32);
        } else if (r.allow !== undefined) {
          // Sent anyway, but .env holds another value now: the author sends that one themselves, knowing it changed.
          return {
            ok: false,
            code: 'invalid',
            message: `${name} changed in this project’s .env since you were asked about it. Send it again to send the value it holds now.`
          };
        }
      } else value = r.value as string;
      const local = await readEndpointEnvironment(at.s.dir).then(
        (e) => e.variables.some((v) => v.name === name && v.local),
        () => r.source === 'local'
      );
      const sent: string = value;
      // A web server's app is restarted to use it (#3342): one that wasn't has it all the same, and the author is told.
      let notice: string | undefined;
      const refused = at.web
        ? await this.hostingEnvWrite(at, 'set', () => this.webServerEnvChange(at, name, sent).then((r) => void (notice = r)), name, [
            sent,
            ...credentialSecrets(at.web.target)
          ])
        : await this.hostingEnvWrite(at, 'set', (owned) => at.adapter.setEnv!(at.token, at.target, name, sent, undefined, owned), name, [
            sent,
            at.token
          ]);
      if (refused) return refused;
      return { ok: true, variable: { name, host: true, local }, ...(notice ? { notice } : {}) };
    } catch {
      return { ok: false, code: 'failed', message: `${name} could not be set on the host.` };
    }
  }

  /**
   * One variable's change on the target the author confirmed, made by `write` (#2522, #3202): counted from here until
   * the host answers, so no publish starts and no target is chosen meanwhile, and sent only while the project and its
   * target are still as they were. The deployment a host makes to change it is counted as the project's own (#2868).
   * A failure in the app's own words, or null once the host took it.
   */
  private async hostingEnvWrite(
    at: { s: ProjectSession; binding: HostingBinding },
    op: 'set' | 'remove',
    write: (owned: string[]) => Promise<unknown>,
    name: string,
    secrets: readonly string[]
  ): Promise<HostingFailure | null> {
    // A web server's app has its whole set sent for each change (#3342): one change at a time, so none sends another's set as it was.
    const web = at.binding.provider === 'web-server';
    if (web && this.settingEnv(at.s))
      return { ok: false, code: 'busy', message: `Wait for the change being made at the host to finish, then ${op} the variable.` };
    // Counted from here until the host answers: no publish starts and no target is chosen meanwhile.
    const writing = { owner: this.deployOwner(at.s) };
    this.hostingEnvWrites.add(writing);
    try {
      // Looked at last under the project's write lock, so a target chosen meanwhile is seen, and the project is still
      // this app's: the same project and target, and no publish begun.
      let refused = null as HostingFailure | null;
      const sameTarget = (now: HostingBinding | null): now is HostingBinding =>
        !!now &&
        now.id === at.binding.id &&
        now.connectionId === at.binding.connectionId &&
        now.provider === at.binding.provider &&
        now.accountId === at.binding.accountId &&
        now.kind === at.binding.kind &&
        now.siteId === at.binding.siteId &&
        now.mode === at.binding.mode &&
        // A web server's sign-in, the identity accepted for it and the app (#3342) as they were too.
        JSON.stringify(now.server ?? null) === JSON.stringify(at.binding.server ?? null) &&
        JSON.stringify(now.app ?? null) === JSON.stringify(at.binding.app ?? null);
      // What the project counts as its own at the target now: a host that deploys it again to set the value says so.
      let owned: string[] = [];
      const fenced = await this.context
        .writeFence(at.s)(async () => {
          if (this.hostingRun)
            return void (refused = {
              ok: false,
              code: 'busy',
              message: `Wait for the publish under way to finish, then ${op} the variable.`
            });
          if (web && this.webServerSaving.has(at.s))
            return void (refused = { ok: false, code: 'busy', message: `Wait for the web server to be saved, then ${op} the variable.` });
          const now = await readDeployBinding(at.s.dir, this.deployOwner(at.s), at.binding.mode).catch(() => null);
          if (!sameTarget(now))
            refused = {
              ok: false,
              code: 'not-bound',
              message: 'The site this project publishes to has changed. Check it, then try again.'
            };
          else owned = ownDeployIds(now);
        })
        .catch(() => false);
      if (refused) return refused;
      if (!fenced || this.context.session !== at.s || this.context.closing)
        return this.context.session !== at.s || this.context.closing
          ? { ok: false, code: 'closed', message: 'No project open.' }
          : { ok: false, code: 'read-only', message: at.s.readOnly?.reason ?? READ_ONLY };
      let said: unknown;
      try {
        said = await write(owned);
      } catch (e) {
        return this.hostingEnvFailed(e, name, secrets, op);
      }
      // The deployment the host made to set it is the project's own too (#2868), so the next publish and Check what's
      // live don't ask about it. Kept only while the target and what it counts as its own are as they were.
      const told = said && typeof said === 'object' ? (said as { redeployed?: unknown }).redeployed : null;
      const redeployed = opaqueOk(told) && !holdsSecretValue(told, secrets) ? told : null;
      if (redeployed && owned.length && !at.s.readOnly)
        await this.context
          .writeFence(at.s)(async () => {
            const owner = this.deployOwner(at.s);
            const all = await readDeployBindingsToReplace(at.s.dir, owner);
            const now = all[at.binding.mode];
            if (!sameTarget(now) || ownDeployIds(now).join('\n') !== owned.join('\n')) return;
            const next: HostingBinding = now.receipt
              ? { ...now, receipt: { ...now.receipt, envDeployId: redeployed } }
              : { ...now, replaces: redeployed };
            await writeDeployBindings(at.s.dir, owner, { ...all, [at.binding.mode]: next });
          })
          .catch(() => undefined);
    } finally {
      this.hostingEnvWrites.delete(writing);
    }
    return null;
  }

  /**
   * Remove one variable from the target the author confirmed (#3202), after they confirmed it in the dialog: only a name
   * src/env-names.json declares, and not while a publish is under way. Whatever the project's .env holds stays as it is.
   */
  hostingRemoveEnv(request: unknown): Promise<HostingRemoveEnvResult> {
    return timed(
      'controller.hostingRemoveEnv',
      () => this.hostingRemoveEnvNow(request),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  private async hostingRemoveEnvNow(request: unknown): Promise<HostingRemoveEnvResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    if (typeof r.name !== 'string' || envNameProblem(r.name))
      return { ok: false, code: 'invalid', message: 'That is not a variable’s name.' };
    const name = r.name;
    if (this.hostingRun) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then remove the variable.' };
    try {
      const at = await this.hostingEnvTarget(r.bindingId);
      if ('ok' in at) return at;
      if (!(await readDeclaredEnvNames(at.s.dir)).includes(name))
        return { ok: false, code: 'invalid', message: `${name} is not a variable the site’s endpoints read.` };
      const local = await readEndpointEnvironment(at.s.dir).then(
        (e) => e.variables.some((v) => v.name === name && v.local),
        () => false
      );
      let notice: string | undefined;
      const refused = at.web
        ? await this.hostingEnvWrite(
            at,
            'remove',
            () => this.webServerEnvChange(at, name, null).then((r) => void (notice = r)),
            name,
            credentialSecrets(at.web.target)
          )
        : await this.hostingEnvWrite(at, 'remove', (owned) => at.adapter.removeEnv!(at.token, at.target, name, undefined, owned), name, [
            at.token
          ]);
      if (refused) return refused;
      return { ok: true, variable: { name, host: false, local }, ...(notice ? { notice } : {}) };
    } catch {
      return { ok: false, code: 'failed', message: `${name} could not be removed from the host.` };
    }
  }
}
