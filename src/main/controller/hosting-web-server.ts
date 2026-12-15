/**
 * The author's own web server (#2659, #5720): testing and keeping its address, folder and credential, browsing its
 * folders, trusting it, the Node.js app it runs, and signing a publish in to it.
 */
import { app } from 'electron';
import { randomBytes } from 'node:crypto';
import type { WebServerHostReport } from '@shared/web-server-app';
import { NODE_SERVER_MIN_VERSION } from '@shared/deploy-target';
import {
  WEB_SERVER_STARTUP_FILE,
  webServerAppAddress,
  webServerAppRoot,
  webServerAppSetupKey,
  webServerNodeUnavailableMessage,
  webServerSameNodeAccount,
  type WebServerNodeApp
} from '@shared/web-server-app';
import { ProjectSession } from '../project/session';
import { opaqueOk } from '../remote/binding';
import {
  DEPLOY_BINDING_ID_RE,
  readDeployBinding,
  readDeployBindingsToReplace,
  writeDeployBindings,
  type DeployOwner
} from '../hosting/binding';
import { HostingError } from '../hosting/provider';
import { publicUrl, siteMount } from '@shared/public-url';
import {
  credentialSecrets,
  listWebServerFolders,
  MissingFolderError,
  NodeAppsUnavailableError,
  reasonOf,
  testWebServer,
  WebServerError
} from '../hosting/web-server';
import { webServerCredentialOk, type WebServerCredential, type WebServerCredentialOwner } from '../hosting/web-server-credentials';
import { openWebServerLog, type WebServerLog } from '../hosting/web-server-log';
import { createWebServerHost, webServerTarget, type WebServerHostAdapter } from '../hosting/web-server-host';
import { nodeAppWanted } from '../hosting/web-server-node-app';
import {
  HOSTING_PUBLISH_MODES,
  isHostingPublishMode,
  type HostingPublishMode,
  type HostingBinding,
  type HostingBindings,
  type HostingBindingResult,
  type HostingFailure,
  type HostingPublishResult,
  WEB_SERVER_DEFAULT_PORTS,
  WEB_SERVER_BROWSE_MAX,
  WEB_SERVER_FINGERPRINT_RE,
  WEB_SERVER_PROTOCOLS,
  webServerAccountId,
  webServerFolder,
  webServerHost,
  webServerPublicUrl,
  webServerAddressProblem,
  webServerAddressStandIn,
  webServerSiteName,
  webServerUsernameOk,
  type WebServerBindingRequest,
  type WebServerBindingResult,
  type WebServerBrowseRequest,
  type WebServerBrowseResult,
  type WebServerFolder,
  type WebServerIdentityShown
} from '@shared/hosting';
import { holdsSecretValue } from '@shared/sources';
import { READ_ONLY } from './shared';
import { HostingState } from './hosting-state';
import { HostingSites } from './hosting-sites';

/** Sets up the web server a project publishes to, and signs in to it. */
export class WebServerSetup extends HostingSites {
  /** Whether two web server folders sign in as the same user on the same server, whatever the protocol, port or way of signing in (#3294). */
  private static webServerSameLogin(a: Pick<WebServerFolder, 'host' | 'username'>, b: Pick<WebServerFolder, 'host' | 'username'>): boolean {
    return a.host === b.host && a.username === b.username;
  }

  /**
   * The password or key kept for signing in as `server` says, when none is given: the one kept for `own` (this way of
   * publishing's target) for the same user signing in the same way, at any protocol or port (#3294); else the one kept
   * for `other` (the other way's, #3339), for the very same sign-in alone: its protocol, host, port, user and how. With
   * the target it is kept for.
   */
  private async webServerKeptCredential(
    s: ProjectSession,
    own: HostingBinding | null,
    other: HostingBinding | null,
    server: Pick<WebServerFolder, 'protocol' | 'host' | 'port' | 'username' | 'auth'>
  ): Promise<{ credential: WebServerCredential; from: HostingBinding } | null> {
    for (const b of [own, other]) {
      if (!b?.server || !WebServerSetup.webServerSameLogin(b.server, server) || b.server.auth !== server.auth) continue;
      if (b === other && HostingState.webServerEndpoint(b.server) !== HostingState.webServerEndpoint(server)) continue;
      const credential = await this.webServerCredentials.resolve(b.id, this.webServerOwner(s, b.server)).catch(() => null);
      if (credential) return { credential, from: b };
    }
    return null;
  }

  /** Who a web server folder's credential is kept for: the project in its folder, and the server account and folder. */
  protected webServerOwner(s: ProjectSession, server: WebServerFolder): WebServerCredentialOwner {
    const owner = this.deployOwner(s);
    return { projectId: owner.projectId, dir: owner.dir, account: webServerAccountId(server), folder: server.folder };
  }

  /**
   * Choose a folder on the author's own web server as where the open project's static site is published (#2659), or a
   * Node.js app already set up there in cPanel's Setup Node.js App as where its full site is (#3339): its server, how it
   * is reached, the folder (an app's, as the connection sees it, and as cPanel names it), and the Public URL visitors
   * reach it at, with the password or private key to sign in with. Each way of publishing keeps its own target. The credential is kept for this target alone, in the user's own file, and never sent back. The same
   * server, user, folder and address again keeps the target as it is, with its receipt, and takes a new password only
   * when one is given: over SFTP or FTPS, at any port, with a password or a key, since those change only how SiteOrigin Studio
   * signs in (#3294). The identity the author accepted is kept only on the same protocol and port. Another folder on
   * the same server keeps that identity, and, given no password, the one kept for the target it replaces. Test and connect (#3161): nothing is saved until
   * it signs in, finds the folder (made only when `makeFolder` says so) and puts a file there and deletes it again
   * (testWebServer). A server whose identity the author hasn't accepted answers `untrusted-server` first, before the
   * password is sent: saving again with that very fingerprint accepts it. A website already in the folder is saved
   * with, and asked about at the first publish.
   */
  hostingSetWebServer(request: unknown): Promise<WebServerBindingResult> {
    // One save at a time, so a save that fails puts back only the password it replaced, never a later save's. For the
    // project open as it was asked: one opened while it waited is never given another project's server.
    const asked = this.context.session;
    const abort = new AbortController();
    this.webServerSaves.add(abort);
    const closed: HostingFailure = { ok: false, code: 'closed', message: 'No project open.' };
    return this.hostingOne(() =>
      this.context.session === asked && !abort.signal.aborted
        ? this.hostingSetWebServerNow(request, abort.signal)
        : Promise.resolve<WebServerBindingResult>(closed)
    ).finally(() => this.webServerSaves.delete(abort));
  }

  private async hostingSetWebServerNow(request: unknown, signal: AbortSignal): Promise<WebServerBindingResult> {
    const s = this.context.session;
    const blocked = await this.git.remoteBlocked(s);
    if (blocked || !s) return blocked as HostingFailure;
    if (this.hostingRun || this.settingEnv(s))
      return {
        ok: false,
        code: 'busy',
        message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.'
      };
    const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof WebServerBindingRequest, unknown>>;
    const invalid = (message: string): HostingFailure => ({ ok: false, code: 'invalid', message });
    if (!isHostingPublishMode(r.mode)) return invalid('Choose whether the web server takes the static site or the site with a server.');
    const mode = r.mode;
    const otherMode: HostingPublishMode = mode === 'full' ? 'static' : 'full';
    // A full site goes to a Node.js app the author already set up in cPanel's Setup Node.js App (#3339).
    const full = mode === 'full';
    const conn = WebServerSetup.webServerConnection(r);
    if (!conn.ok) return conn;
    const { protocol, host, port, username, auth, given } = conn;
    const folder = webServerFolder(r.folder);
    if (!folder)
      return invalid(
        full
          ? 'Enter the app’s folder, such as apps/mysite, without “..”.'
          : 'Enter the folder the website is served from, such as public_html, without “..”.'
      );
    // The app's folder as cPanel names it, which an FTP account limited to it may see as another (shared/web-server-app.ts).
    const appRoot = full ? webServerAppRoot(r.appRoot) : null;
    if (full && !appRoot)
      return invalid(
        'Enter the app’s folder as cPanel’s Setup Node.js App names it (its Application root), such as apps/mysite: a folder inside your home folder, without “..”.'
      );
    // cPanel makes an app's folder as it sets the app up: one that isn't there is no app.
    if (full && r.makeFolder === true) return invalid('Set the app up in cPanel’s Setup Node.js App first: it makes the app’s folder.');
    const address = webServerPublicUrl(r.publicUrl);
    if (!address)
      return invalid(
        full
          ? 'Enter the address visitors reach the app at, starting with https://.'
          : 'Enter the address visitors reach that folder at, starting with https://.'
      );
    // A placeholder or local address counts as no Public URL at publish, so a folder saved at one could never publish (#4728).
    const stand = webServerAddressProblem(address, full);
    if (stand) return invalid(stand);
    if (full && !webServerAppAddress(address))
      return invalid(
        'Enter the address the app is reached at as cPanel’s Setup Node.js App shows it: https://, its domain and the path it is mounted at, with no port.'
      );
    const server: WebServerFolder = { protocol, host, port, username, folder, publicUrl: address, auth, trustedFingerprint: null };
    // What a full site's target keeps of its app: SiteOrigin Studio's build always starts from the same file, and needs the same Node.js.
    // Who sets it up is what Test and connect finds the server can run (#3343).
    const nodeApp: WebServerNodeApp | null = appRoot
      ? { root: appRoot, startupFile: WEB_SERVER_STARTUP_FILE, minNode: NODE_SERVER_MIN_VERSION, manualSetup: null, nodeUnavailable: null }
      : null;
    const target = {
      provider: 'web-server' as const,
      accountId: webServerAccountId(server),
      kind: nodeApp ? ('app' as const) : ('folder' as const),
      siteId: nodeApp?.root ?? folder,
      siteName: webServerSiteName(server),
      mode
    };
    if (!opaqueOk(target.accountId) || !opaqueOk(target.siteId) || !opaqueOk(target.siteName))
      return invalid('The server’s address, user name or folder is too long.');
    let secrets: string[];
    try {
      secrets = await this.hostingSecretValues();
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    // The project keeps the target: none of it may be a saved token or password, nor this one.
    const shown = `${host}\n${username}\n${folder}\n${appRoot ?? ''}\n${address}`;
    if (holdsSecretValue(shown, [...secrets, ...(given ? Object.values(given) : [])]))
      return invalid('The server’s address, user name, folder or Public URL holds a password or token. Check what was typed in each box.');
    const owner = this.deployOwner(s);
    const credOwner = this.webServerOwner(s, server);
    const before = await readDeployBindingsToReplace(s.dir, owner).catch((): HostingBindings => ({ static: null, full: null }));
    // This way of publishing's web server target, which the save replaces.
    const was = before[mode]?.server ? before[mode] : null;
    // The other way's, on the same server: its password and the identity accepted there are offered to this one too.
    const kin = before[otherMode]?.server ? before[otherMode] : null;
    // The same user on the same server (#3294): over SFTP or FTPS, at any port, it is the account its password is for.
    const sameLogin = !!was && WebServerSetup.webServerSameLogin(was.server!, server);
    // The same site: that account's folder (an app's, by its folder as cPanel names it too), at the same address. How
    // SiteOrigin Studio signs in to it (protocol, port, password or key) is not the site, so changing it keeps the target, and the
    // receipt of what is live there.
    const same = sameLogin && was!.siteId === target.siteId && was!.server!.folder === folder && was!.server!.publicUrl === address;
    // The same server (protocol, host and port): the identity the author accepted there holds for any folder on it.
    const onServer = (b: HostingBinding | null) =>
      !!b && b.server!.protocol === protocol && b.server!.host === host && b.server!.port === port;
    const id = same ? was!.id : `hb_${randomBytes(12).toString('hex')}`;
    const wasOwner = was ? this.webServerOwner(s, was.server!) : null;
    // Given none, the password or key kept for this way's target, else the other way's for the very same sign-in.
    const kept = given ? null : await this.webServerKeptCredential(s, was, kin, server);
    const credential = given ?? kept?.credential ?? null;
    // Kept for another target than this one: kept for this one too once it is saved.
    const borrowed = !!kept && kept.from !== was;
    if (!credential) return invalid(r.auth === 'key' ? 'Paste the private key to sign in with.' : 'Enter the password to sign in with.');
    // The identity to sign in with: one this very server showed a browse or a save from this project, which the author
    // then accepted (#2660, #3161), else the one accepted for a target on the same server. Any other fingerprint is
    // not taken: the server is asked again, and what it shows is what the author accepts.
    const endpoint = HostingState.webServerEndpoint(server);
    const pinned = onServer(was) ? was!.server!.trustedFingerprint : onServer(kin) ? kin!.server!.trustedFingerprint : null;
    const asked =
      typeof r.trustedFingerprint === 'string' && WEB_SERVER_FINGERPRINT_RE.test(r.trustedFingerprint) ? r.trustedFingerprint : null;
    const shownHere = [this.webServerBrowseShown.get(endpoint), this.webServerBrowseTrust.get(endpoint)].some(
      (x) => x?.s === s && x.fingerprint === asked
    );
    const browsed = asked && asked !== pinned && shownHere ? asked : null;
    const fingerprint = browsed ?? pinned;
    // Test and connect (#3161): signed in, the folder found and a file put there and taken away, before anything is kept.
    const tested = webServerTarget({ ...server, trustedFingerprint: fingerprint }, credential);
    const testSecrets = [...secrets, ...credentialSecrets(tested)];
    const closed: HostingFailure = { ok: false, code: 'closed', message: 'No project open.' };
    if (signal.aborted || this.context.closing || this.context.session !== s) return closed;
    let found: string[];
    let hostReport: WebServerHostReport;
    // Until what it found is kept (#3343): a full site's publish started meanwhile could go to a server found to run no apps.
    if (full) this.webServerTestingFull.set(s, (this.webServerTestingFull.get(s) ?? 0) + 1);
    try {
      try {
        ({ found, host: hostReport } = await testWebServer(tested, this.webServerConnect, signal, {
          owner: s.state.manifest.projectId,
          makeFolder: !full && r.makeFolder === true,
          app: full,
          // An app's folder that isn't there yet is the first publish's to make, where the server can set the app up (#3341).
          ...(nodeApp ? { nodeApp: nodeAppWanted(nodeApp.root, address) ?? undefined } : {}),
          log: openWebServerLog(this.webServerLog, 'Test and connect', tested),
          builder: app.getVersion()
        }));
      } catch (e) {
        if (signal.aborted || this.context.closing || this.context.session !== s) return closed;
        // No app's folder, on a server found to run no Node.js apps: said as that, which is why there is none (#3343).
        if (e instanceof NodeAppsUnavailableError) return await this.webServerNodeRefused(s, owner, server, e.host, signal);
        if (e instanceof WebServerError && e.code === 'untrusted-server' && e.identity) {
          const identity: WebServerIdentityShown = {
            kind: e.identity.kind,
            fingerprint: e.identity.fingerprint,
            changed: e.identity.changed,
            ...(e.identity.reason ? { reason: e.identity.reason.slice(0, 80) } : {})
          };
          // What the server shows now is what may be accepted; an identity accepted before for it no longer holds.
          this.webServerBrowseShown.set(endpoint, { s, fingerprint: identity.fingerprint });
          if (this.webServerBrowseTrust.get(endpoint)?.fingerprint !== identity.fingerprint) this.webServerBrowseTrust.delete(endpoint);
          return { ok: false, code: 'untrusted-server', message: reasonOf(e, testSecrets), identity };
        }
        // A message of the app's own, with the server's reply last and already cut short: room for a long folder's name too.
        const message = reasonOf(e, testSecrets, 2500);
        if (e instanceof MissingFolderError) return { ok: false, code: 'not-found', message, canMakeFolder: true };
        if (e instanceof WebServerError && e.hostReport) return { ok: false, code: e.code, message, hostReport: e.hostReport };
        if (e instanceof HostingError) return { ok: false, code: e.code, message };
        return { ok: false, code: 'failed', message: 'The web server could not be reached.' };
      }
      if (signal.aborted || this.context.closing || this.context.session !== s) return closed;
      // A site with a server never goes to a server found to run no Node.js apps (#3343): said with why.
      if (full && hostReport.status === 'unavailable') return await this.webServerNodeRefused(s, owner, server, hostReport, signal);
    } finally {
      if (full) {
        const left = (this.webServerTestingFull.get(s) ?? 0) - 1;
        if (left > 0) this.webServerTestingFull.set(s, left);
        else this.webServerTestingFull.delete(s);
      }
    }
    if (this.hostingRun || this.settingEnv(s))
      return {
        ok: false,
        code: 'busy',
        message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.'
      };
    // No publish starts while the credential and the target change together (#3294): the credential is kept for how the
    // target signs in, so a publish started in between could find none for the target it read.
    this.webServerSaving.add(s);
    try {
      const next: HostingBinding = {
        id,
        ...target,
        // A web server has no hosting connection: its credential is kept for the target itself (web-server-credentials.ts).
        // The binding still names a connection of its own, which no token is ever kept under.
        connectionId: same ? was!.connectionId : `hc_${randomBytes(12).toString('hex')}`,
        replaces: null,
        receipt: same ? was!.receipt : null,
        // The scripts its publish runs (#4560) stay with the same target.
        ...(same && was!.publishHooks ? { publishHooks: was!.publishHooks } : {}),
        // The identity it just signed in with.
        server: { ...server, trustedFingerprint: fingerprint },
        // Set up by the author in cPanel where SiteOrigin Studio can't see the server's Node.js apps (#3343), until they say it is.
        ...(nodeApp ? { app: { ...nodeApp, manualSetup: hostReport.status === 'available' ? null : { confirmed: false } } } : {})
      };
      // The credential first, so the target is never kept without one; taken back when the target can't be, or put back
      // as it was when the same target was saved with a new password, or now signs in to the account another way (it is
      // kept for the account it signs in to, which names the protocol and port).
      const credentialChanged = !same || !!given || borrowed || was!.accountId !== target.accountId;
      // What the same target keeps now, to put back: the credential it was just tested with when none was given, else
      // read first. One that can't be read stops the save before anything changes, rather than being forgotten later.
      let previous: WebServerCredential | null = null;
      if (same && credentialChanged) {
        try {
          previous = given || borrowed ? await this.webServerCredentials.resolve(id, wasOwner!) : credential;
        } catch (e) {
          return { ok: false, code: 'failed', message: (e as Error).message };
        }
      }
      /**
       * Put the same target's credential back as it was, unless the target written landed signing in another way
       * (#3294): the credential is kept for the way it signs in, and one put back for the way before is found by nothing.
       */
      const putBack = async () => {
        const now = await readDeployBinding(s.dir, owner, mode).catch(() => undefined);
        const how = (f: WebServerFolder) => `${f.protocol}:${f.port}:${f.auth}`;
        if (now?.id === id && now.server && how(now.server) === how(server) && how(server) !== how(was!.server!)) return;
        await (previous ? this.webServerCredentials.set(id, wasOwner!, previous) : this.webServerCredentials.forget(id, owner)).catch(
          () => undefined
        );
      };
      if (credentialChanged) {
        try {
          await this.webServerCredentials.set(id, credOwner, credential);
        } catch (e) {
          // It may have failed once the file was replaced.
          if (same) await putBack();
          return { ok: false, code: 'failed', message: (e as Error).message };
        }
      }
      let busy = false;
      let failed = false;
      let calledOff = false;
      /** What is written: `next`, with the receipt of a publish that finished while the server was tested. */
      let written = next;
      const wrote = await this.context
        .writeFence(s)(async () => {
          if (this.hostingRun || this.settingEnv(s)) return void (busy = true);
          const all = await readDeployBindingsToReplace(s.dir, owner);
          // Called off (the project closing, its editor gone) while the credential was kept or the target read: nothing is saved.
          if (signal.aborted || this.context.closing || this.context.session !== s) return void (calledOff = true);
          // Changed meanwhile: chosen again from what it is now. So is an identity accepted for it at a publish while the
          // server was tested: the save signed in with the one before.
          if ((all[mode]?.id ?? null) !== (before[mode]?.id ?? null)) return void (busy = true);
          if ((all[mode]?.server?.trustedFingerprint ?? null) !== (before[mode]?.server?.trustedFingerprint ?? null))
            return void (busy = true);
          if (same && all[mode]) written = { ...next, receipt: all[mode]!.receipt, publishHooks: all[mode]!.publishHooks };
          // The author's word that the app is set up holds for the very same app, reached the same way (#3343).
          const prior = same ? all[mode] : null;
          // Not once its server was found to run no Node.js apps: a test that can't tell since asks for their word again.
          if (
            written.app?.manualSetup &&
            prior?.app?.manualSetup?.confirmed &&
            !prior.app.nodeUnavailable &&
            webServerAppSetupKey(prior) === webServerAppSetupKey(written)
          )
            written = { ...written, app: { ...written.app, manualSetup: { confirmed: true } } };
          // What a static site's test found its server runs is the full site's target's too, on the same account.
          await writeDeployBindings(s.dir, owner, {
            ...all,
            [mode]: written,
            ...(mode === 'static' ? { full: WebServerSetup.nodeAppsFound(all.full, server, hostReport) } : {})
          });
        })
        .catch(() => ((failed = true), false));
      if (!wrote || busy || calledOff) {
        if (!same) {
          // Only when the target written is not this one: a write that landed but could not be confirmed keeps its credential.
          const landed = await readDeployBinding(s.dir, owner, mode).catch(() => undefined);
          if (landed !== undefined && landed?.id !== id) await this.webServerCredentials.forget(id, owner).catch(() => undefined);
        } else if (credentialChanged) await putBack();
        if (calledOff || signal.aborted || this.context.closing) return closed;
        if (busy)
          return {
            ok: false,
            code: 'busy',
            message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.'
          };
        return failed
          ? { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' }
          : { ok: false, code: 'read-only', message: READ_ONLY };
      }
      // The web server target it replaces lets go of its credential.
      if (was && was.id !== id) await this.webServerCredentials.forget(was.id, owner).catch(() => undefined);
      this.webServerSeen.delete(id);
      if (browsed) this.webServerBrowseTrust.delete(endpoint);
      await this.exports.refreshPublishing(s);
      return { ok: true, binding: written, existingSite: found.length > 0, hostReport };
    } finally {
      this.webServerSaving.delete(s);
    }
  }

  /**
   * A site with a server refused for a server Test and connect found to run no Node.js apps (#3343): said with why, and
   * with the host report. The full site's target already on the same account (the same user on the same server, over
   * SFTP or FTPS) keeps why, so nothing more is published to it until it is saved again where it can run.
   */
  private async webServerNodeRefused(
    s: ProjectSession,
    owner: DeployOwner,
    server: WebServerFolder,
    hostReport: WebServerHostReport & { status: 'unavailable' },
    signal: AbortSignal
  ): Promise<WebServerBindingResult> {
    let changed = false;
    // Kept while a publish runs too: its receipt is written back onto the target as it is then, keeping this.
    await this.context
      .writeFence(s)(async () => {
        const all = await readDeployBindingsToReplace(s.dir, owner);
        // Called off (the project closing, its editor gone) meanwhile: nothing is kept.
        if (signal.aborted || this.context.closing || this.context.session !== s) return;
        const full = WebServerSetup.nodeAppsFound(all.full, server, hostReport);
        if (full === all.full) return;
        await writeDeployBindings(s.dir, owner, { ...all, full });
        changed = true;
      })
      .catch(() => false);
    if (changed) await this.exports.refreshPublishing(s);
    return { ok: false, code: 'unsupported-target', message: webServerNodeUnavailableMessage(hostReport.reason), hostReport };
  }

  /**
   * The full site's target `full` with what a test of `server` found of the account's Node.js apps (#3343): that they
   * are unavailable, and why, or that they run after all. The very same `full` when it is no Node.js app on the same
   * account (webServerSameNodeAccount), when the test couldn't tell, or nothing changes.
   */
  private static nodeAppsFound(full: HostingBinding | null, server: WebServerFolder, report: WebServerHostReport): HostingBinding | null {
    if (
      report.status === 'unknown' ||
      full?.provider !== 'web-server' ||
      !full.server ||
      !full.app ||
      !webServerSameNodeAccount(full.server, server)
    )
      return full;
    const nodeUnavailable = report.status === 'unavailable' ? report.reason : null;
    return full.app.nodeUnavailable === nodeUnavailable ? full : { ...full, app: { ...full.app, nodeUnavailable } };
  }

  /**
   * The server and sign-in of a web server request, as the form sent them (#2659): its protocol, host, port, user name
   * and how it signs in, with the password or key given (null when left empty), or why they can't be used.
   */
  private static webServerConnection(r: Partial<Record<keyof WebServerBindingRequest, unknown>>):
    | {
        ok: true;
        protocol: WebServerFolder['protocol'];
        host: string;
        port: number;
        username: string;
        auth: WebServerFolder['auth'];
        given: WebServerCredential | null;
      }
    | HostingFailure {
    const invalid = (message: string): HostingFailure => ({ ok: false, code: 'invalid', message });
    if (!WEB_SERVER_PROTOCOLS.includes(r.protocol as never))
      return invalid('Choose SFTP or FTPS. Plain FTP sends the password unencrypted, so SiteOrigin Studio doesn’t use it.');
    const protocol = r.protocol as WebServerFolder['protocol'];
    const host = webServerHost(r.host);
    if (!host) return invalid('Enter the server’s host name (such as ftp.example.com) or IP address.');
    const port = r.port === undefined || r.port === null ? WEB_SERVER_DEFAULT_PORTS[protocol] : r.port;
    if (typeof port !== 'number' || !Number.isSafeInteger(port) || port < 1 || port > 65535)
      return invalid('Enter a port number from 1 to 65535.');
    if (!webServerUsernameOk(r.username)) return invalid('Enter the user name you sign in to the server with.');
    if (r.auth !== 'password' && r.auth !== 'key') return invalid('Choose whether to sign in with a password or a private key.');
    if (r.auth === 'key' && protocol !== 'sftp')
      return invalid('A private key signs in over SFTP only. Choose SFTP, or sign in with a password.');
    const given: WebServerCredential | null =
      r.auth === 'key'
        ? r.privateKey === undefined || r.privateKey === ''
          ? null
          : {
              privateKey: r.privateKey as string,
              ...(typeof r.passphrase === 'string' && r.passphrase ? { passphrase: r.passphrase } : {})
            }
        : r.password === undefined || r.password === ''
          ? null
          : { password: r.password as string };
    if (given && !webServerCredentialOk(given))
      return invalid(r.auth === 'key' ? 'That private key or passphrase can’t be used.' : 'Enter a password of one line.');
    return { ok: true, protocol, host, port, username: r.username as string, auth: r.auth, given };
  }

  /**
   * The folders in a folder on the author's own web server (#2660), for choosing where the open project's website goes:
   * signed in with the password or key the form holds, or, given none, the one kept for the project's target on the
   * same account. The account's home folder when no folder is named. A server new to SiteOrigin Studio (or showing another
   * identity) asks for the author's word first, before anything is sent; once a browse signs in with the identity the
   * author accepted, saving the target keeps it (hostingSetWebServer). Nothing on the server changes.
   */
  async hostingBrowseWebServer(request: unknown): Promise<WebServerBrowseResult> {
    const s = this.context.session;
    // One browse at a time: a new one calls off the one before (the author moved on), so connections never pile up.
    for (const b of this.webServerBrowses) b.abort();
    const abort = new AbortController();
    this.webServerBrowses.add(abort);
    const closed: HostingFailure = { ok: false, code: 'closed', message: 'No project open.' };
    try {
      const blocked = await this.git.remoteBlocked(s);
      if (blocked || !s) return blocked as HostingFailure;
      const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof WebServerBrowseRequest, unknown>>;
      const conn = WebServerSetup.webServerConnection(r);
      if (!conn.ok) return conn;
      const { protocol, host, port, username, auth, given } = conn;
      const directory = webServerFolder(r.directory === undefined ? '.' : r.directory);
      if (!directory) return { ok: false, code: 'invalid', message: 'That is not a folder on the server.' };
      const endpoint = HostingState.webServerEndpoint({ protocol, host, port });
      // The targets the open project publishes to now on a web server, the way asked for first (#3339): for the same user
      // on the server, its credential, and the identity accepted there.
      const mode: HostingPublishMode = r.mode === 'full' ? 'full' : 'static';
      const [own, other] = await Promise.all(
        ([mode, mode === 'full' ? 'static' : 'full'] as const).map((m) =>
          readDeployBinding(s.dir, this.deployOwner(s), m).then(
            (b) => (b?.server ? b : null),
            () => null
          )
        )
      );
      // As saving it would find it (hostingSetWebServer).
      const credential =
        given ?? (await this.webServerKeptCredential(s, own, other, { protocol, host, port, username, auth }))?.credential ?? null;
      if (!credential)
        return {
          ok: false,
          code: 'invalid',
          message: auth === 'key' ? 'Paste the private key to sign in with.' : 'Enter the password to sign in with.'
        };
      const pinned =
        [own, other].find((b) => !!b && HostingState.webServerEndpoint(b.server!) === endpoint)?.server!.trustedFingerprint ?? null;
      // The identity to sign in with: the one accepted for the target, or one this server showed a browse from this
      // project and the author then accepted. Any other fingerprint is not taken: the server is asked again, and its
      // answer (an identity to show) is what the author accepts. So nothing the server never showed is ever trusted.
      const asked =
        typeof r.trustedFingerprint === 'string' && WEB_SERVER_FINGERPRINT_RE.test(r.trustedFingerprint) ? r.trustedFingerprint : null;
      const shownHere = this.webServerBrowseShown.get(endpoint);
      const fingerprint = asked && asked !== pinned && shownHere?.s === s && shownHere.fingerprint === asked ? asked : null;
      const server: WebServerFolder = {
        protocol,
        host,
        port,
        username,
        folder: directory,
        publicUrl: '',
        auth,
        trustedFingerprint: fingerprint ?? pinned
      };
      const target = webServerTarget(server, credential);
      const secrets = [...(await this.hostingSecretValues()), ...credentialSecrets(target)];
      // Called off (another browse, the project closing) while the credential was read: nothing is sent.
      if (abort.signal.aborted || this.context.closing || this.context.session !== s) return closed;
      try {
        const folders = await listWebServerFolders(
          target,
          this.webServerConnect,
          directory,
          abort.signal,
          undefined,
          openWebServerLog(this.webServerLog, 'browse folders', target)
        );
        if (this.context.session !== s) return closed;
        if (!folders)
          return {
            ok: false,
            code: 'not-found',
            message: `The server has no folder ${directory === '.' ? 'home' : directory}, or won’t list it.`
          };
        // Signed in with the identity the author accepted here: saving this server keeps it.
        if (fingerprint) this.webServerBrowseTrust.set(endpoint, { s, fingerprint });
        const own = credentialSecrets(target).filter((v): v is string => !!v && v.length >= 3);
        const listed = folders.filter((name) => !holdsSecretValue(name, secrets) && !own.some((v) => name.includes(v)));
        // At the account's home, public_html is kept in a list cut short: it is the folder suggested.
        let cut = listed.slice(0, WEB_SERVER_BROWSE_MAX);
        if (directory === '.' && listed.length > WEB_SERVER_BROWSE_MAX && listed.includes('public_html') && !cut.includes('public_html'))
          cut = [...cut.slice(0, -1), 'public_html'];
        return { ok: true, directory, folders: cut, truncated: listed.length > WEB_SERVER_BROWSE_MAX };
      } catch (e) {
        if (this.context.session !== s) return closed;
        if (e instanceof WebServerError && e.code === 'untrusted-server' && e.identity) {
          const identity: WebServerIdentityShown = {
            kind: e.identity.kind,
            fingerprint: e.identity.fingerprint,
            changed: e.identity.changed,
            ...(e.identity.reason ? { reason: e.identity.reason.slice(0, 80) } : {})
          };
          // What the server shows now is what may be accepted; an identity accepted before for it no longer holds.
          this.webServerBrowseShown.set(endpoint, { s, fingerprint: identity.fingerprint });
          if (this.webServerBrowseTrust.get(endpoint)?.fingerprint !== identity.fingerprint) this.webServerBrowseTrust.delete(endpoint);
          return { ok: false, code: 'untrusted-server', message: reasonOf(e, secrets), identity };
        }
        if (e instanceof HostingError) return { ok: false, code: e.code, message: reasonOf(e, secrets) };
        return { ok: false, code: 'failed', message: 'The web server could not be reached.' };
      }
    } catch (e) {
      return { ok: false, code: 'failed', message: e instanceof Error ? e.message : 'The web server could not be reached.' };
    } finally {
      this.webServerBrowses.delete(abort);
    }
  }

  /**
   * Accept the identity a web server showed for the open project's target (#2659): its SSH host key, or a certificate
   * that does not verify. Only the very fingerprint its last connection from this project showed, for that target, is
   * kept; anything else asks the server again by publishing again.
   */
  async hostingTrustServer(bindingId: unknown, fingerprint: unknown): Promise<HostingBindingResult> {
    const s = this.context.session;
    const blocked = await this.git.remoteBlocked(s);
    if (blocked || !s) return blocked as HostingFailure;
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId) || typeof fingerprint !== 'string')
      return { ok: false, code: 'invalid', message: 'That is not a server to trust.' };
    if (this.hostingRun) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish.' };
    // Nor while the app's variables are being changed on the server (#3342): that change signs in as accepted before.
    if (this.settingEnv(s)) return { ok: false, code: 'busy', message: 'Wait for the change being made at the host to finish.' };
    const seen = this.webServerSeen.get(bindingId);
    const changed: HostingFailure = {
      ok: false,
      code: 'not-bound',
      message: 'The server’s identity changed since it was shown. Publish again to see it.'
    };
    if (!seen || seen.s !== s || seen.identity.fingerprint !== fingerprint) return changed;
    const owner = this.deployOwner(s);
    let next: HostingBinding | null = null;
    let failed = false;
    const wrote = await this.context
      .writeFence(s)(async () => {
        const all = await readDeployBindingsToReplace(s.dir, owner);
        // The static site's target or the full site's (#3339), whichever it is.
        const mode = HOSTING_PUBLISH_MODES.find((m) => all[m]?.id === bindingId);
        const now = mode ? all[mode] : null;
        // Still the very server it was shown for: a target whose server changed meanwhile (on disk, under the same ID) asks again.
        if (!mode || !now?.server || HostingState.webServerEndpoint(now.server) !== seen.endpoint) return;
        next = { ...now, server: { ...now.server, trustedFingerprint: fingerprint } };
        // An identity accepted before that changed may be another server behind the same name (#3343): the Node.js app
        // the author set up in cPanel is asked about again for it.
        if (next.app?.manualSetup?.confirmed && now.server.trustedFingerprint !== null && now.server.trustedFingerprint !== fingerprint)
          next = { ...next, app: { ...next.app, manualSetup: { confirmed: false } } };
        await writeDeployBindings(s.dir, owner, { ...all, [mode]: next });
      })
      .catch(() => ((failed = true), false));
    if (!wrote)
      return failed
        ? { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' }
        : { ok: false, code: 'read-only', message: READ_ONLY };
    if (!next)
      return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    this.webServerSeen.delete(bindingId);
    await this.exports.refreshPublishing(s);
    return { ok: true, binding: next };
  }

  /**
   * The author's word that the Node.js app of the open project's full site target on a web server is set up in cPanel's
   * Setup Node.js App (#3343), with the values that were shown for `setup` (webServerAppSetupKey): kept with the target,
   * and the next publish goes ahead. Given for a target that has changed since (another server, identity, folder,
   * address or app, on disk under the same ID), it is not taken.
   */
  async hostingConfirmWebServerApp(bindingId: unknown, setup: unknown): Promise<HostingBindingResult> {
    const s = this.context.session;
    const blocked = await this.git.remoteBlocked(s);
    if (blocked || !s) return blocked as HostingFailure;
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId) || typeof setup !== 'string')
      return { ok: false, code: 'invalid', message: 'That is not a Node.js app to confirm.' };
    if (this.hostingRun || this.webServerSaving.has(s))
      return { ok: false, code: 'busy', message: 'Wait for the publish, or the web server being saved, to finish.' };
    const owner = this.deployOwner(s);
    let next: HostingBinding | null = null;
    let failed = false;
    const wrote = await this.context
      .writeFence(s)(async () => {
        const all = await readDeployBindingsToReplace(s.dir, owner);
        const now = all.full;
        // Still the very app the values were shown for, set up by the author.
        if (!now || now.id !== bindingId || !now.app?.manualSetup || webServerAppSetupKey(now) !== setup) return;
        next = now.app.manualSetup.confirmed ? now : { ...now, app: { ...now.app, manualSetup: { confirmed: true } } };
        if (next !== now) await writeDeployBindings(s.dir, owner, { ...all, full: next });
      })
      .catch(() => ((failed = true), false));
    if (!wrote)
      return failed
        ? { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' }
        : { ok: false, code: 'read-only', message: READ_ONLY };
    if (!next)
      return {
        ok: false,
        code: 'not-bound',
        message: 'The web server’s Node.js app has changed since its values were shown. Check them, then confirm again.'
      };
    await this.exports.refreshPublishing(s);
    return { ok: true, binding: next };
  }

  /**
   * The adapter a publish to `binding`'s web server folder goes through (#2659), signed in to with the credential kept
   * for it; or why there is none (none kept for this target, in this folder: a copy of the project, say). The publish's
   * log is opened with it, as `logged.log`. `operation`: what the log names it (#3334), a publish unless it is the
   * app's restart (#3340).
   */
  protected async webServerHostFor(
    s: ProjectSession,
    binding: HostingBinding,
    replaceSite: boolean,
    logged: { log?: WebServerLog },
    replaceApp: string | null = null,
    operation = 'publish'
  ): Promise<WebServerHostAdapter | HostingFailure> {
    if (!binding.server) return { ok: false, code: 'invalid', message: 'That is not a web server folder.' };
    let credential: WebServerCredential | null;
    try {
      credential = await this.webServerCredentials.resolve(binding.id, this.webServerOwner(s, binding.server));
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    if (!credential)
      return {
        ok: false,
        code: 'not-connected',
        message: `No password is saved for ${binding.siteName} on this computer. Enter it again under Web server, then publish.`
      };
    logged.log = openWebServerLog(this.webServerLog, operation, webServerTarget(binding.server, credential));
    return createWebServerHost({
      server: binding.server,
      credential,
      connect: this.webServerConnect,
      replaceSite,
      backupRoot: this.webServerBackups(),
      owner: s.state.manifest.projectId,
      app: binding.kind === 'app',
      // Where the server's Node.js selector can set the app up, the publish does (#3341).
      ...(binding.kind === 'app' && binding.app ? { appRoot: binding.app.root, replaceApp } : {}),
      ...(logged.log ? { log: logged.log } : {})
    });
  }

  /** Why a site can't be published to `server` as it is: its Public URL (Site details) is not the address the folder is reached at. */
  protected static webServerUrlStop(site: Parameters<typeof publicUrl>[0], server: WebServerFolder): string | null {
    // A stand-in address is never one to publish at (#4728), whatever the Public URL: it is changed where it is set.
    const stand = webServerAddressStandIn(server.publicUrl);
    if (stand)
      return `The web server folder is reached at ${server.publicUrl}, and ${stand}, so nothing was published. Change its Website address under Web server, then publish again.`;
    const own = publicUrl(site) ?? '';
    if (own === server.publicUrl) return null;
    // A folder set alone (#2916) is a Public URL with no address in it.
    const folder = own ? '' : siteMount(site);
    if (folder)
      return `This website is built for the folder ${folder} with no address (Site details › Public URL), and the web server folder is reached at ${server.publicUrl}, so nothing was published. Set the Public URL to ${server.publicUrl}, then publish again.`;
    return own
      ? `This website is built for ${own} (Site details › Public URL), but the web server folder is reached at ${server.publicUrl}, so nothing was published. Make them the same, then publish again.`
      : `This website has no Public URL (Site details), and the web server folder is reached at ${server.publicUrl}, so nothing was published. Set the Public URL to it, then publish again.`;
  }

  /** What a web server asked of the author, said for the publish (#2659): an identity to accept is kept to accept by its fingerprint. */
  protected webServerAsked(
    s: ProjectSession,
    bound: HostingBinding,
    web: WebServerHostAdapter,
    redact: (text: string) => string,
    warnings: string[]
  ): HostingPublishResult {
    const q = web.question!;
    // A backup made before the connection asked (a reconnect that met a changed identity) is still said, where it is.
    const backup = web.backup ? { backup: web.backup } : {};
    if (q.code === 'untrusted-server') {
      this.webServerSeen.set(bound.id, { s, endpoint: HostingState.webServerEndpoint(bound.server!), identity: q.identity });
      return { ok: false, code: 'untrusted-server', message: redact(q.message), identity: q.identity, warnings, ...backup };
    }
    this.webServerFound.set(bound.id, {
      s,
      endpoint: HostingState.webServerEndpoint(bound.server!),
      ...(q.app ? { app: q.app } : {})
    });
    return { ok: false, code: 'existing-site', message: redact(q.message), found: q.found, warnings, ...backup };
  }
}
