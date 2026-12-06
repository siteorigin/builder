/**
 * Publishing to a folder on the author's own web server (#2659) as the app publishes to any host: an adapter
 * (provider.ts) made for one publish, from the target's folder and the credential kept for it, whose deployFiles hands
 * the built website to the SFTP/FTPS uploader (web-server.ts). A full site goes to a Node.js app already set up in
 * cPanel's Setup Node.js App (#3339): deployServer uploads its build (adapter-node's, laid out as the app's own folder:
 * node-server-layout.ts) the same way, then asks the app to restart. A web server has no API: no accounts or sites to
 * list, no deployments to read back, and the address visitors reach is the Public URL the author gave for the folder.
 *
 * What only a web server asks of the author is kept on the adapter for the caller to say: an identity to accept (its
 * SSH host key, or an FTPS certificate that does not verify), or a website already in the folder that Builder didn't
 * put there. With the author's word to replace that website, the files the upload replaces are backed up first
 * (web-server-backup.ts), and the backup is kept on the adapter too, whatever the upload comes to.
 */
import { randomBytes } from 'node:crypto';
import type { HostingCapabilities, WebServerBackup, WebServerFolder, WebServerIdentityShown } from '@shared/hosting';
import { HostingError, type DeployFile, type DeployRequest, type HostingProviderAdapter } from './provider';
import {
  credentialSecrets,
  ExistingSiteError,
  existingSiteMessage,
  inspectWebServer,
  normalizeFolder,
  restartWebServerApp,
  uploadToWebServer,
  WebServerError,
  type WebServerConnector,
  type WebServerTarget
} from './web-server';
import { writeWebServerBackup } from './web-server-backup';
import type { WebServerLog } from './web-server-log';
import type { WebServerCredential } from './web-server-credentials';
import { nodeAppWanted } from './web-server-node-app';
import { newRelease, type AppRelease } from './web-server-release';

/**
 * What a web server takes: a static site, in a folder; a full site, in a Node.js app the author set up in cPanel (#3339),
 * whose variables are read and set through the server's Node.js selector where Builder sets the app up, and named for
 * the author to set in cPanel anywhere else (#3342).
 */
export const WEB_SERVER_CAPABILITIES: HostingCapabilities = {
  targets: { folder: { modes: ['static'], env: false, domains: false }, app: { modes: ['full'], env: true, domains: false } }
};

/** What a publish to a web server says when it stopped while files were going into place. */
export const WEB_SERVER_OUTCOME_UNKNOWN =
  'Publishing stopped while files were going into place, so the server may have part of the new version. Publish again to finish it: the upload picks up where it stopped.';

/** The uploader's target: the folder as its binding keeps it, signed in to with `credential`. */
export function webServerTarget(server: WebServerFolder, credential: WebServerCredential): WebServerTarget {
  return {
    protocol: server.protocol,
    host: server.host,
    port: server.port,
    username: server.username,
    folder: server.folder,
    ...(server.auth === 'key'
      ? { privateKey: credential.privateKey, ...(credential.passphrase ? { passphrase: credential.passphrase } : {}) }
      : { password: credential.password }),
    ...(server.trustedFingerprint ? { trustedFingerprint: server.trustedFingerprint } : {})
  };
}

/**
 * What a web server asks of the author before anything is sent: an identity to accept, or what to do about the website
 * there. `app`: the Node.js app in the folder as it was found, when the question is whether to change it (#3341).
 */
export type WebServerQuestion =
  | { code: 'untrusted-server'; message: string; identity: WebServerIdentityShown }
  | { code: 'existing-site'; message: string; found: string[]; app?: string };

export interface WebServerHostAdapter extends HostingProviderAdapter {
  /** Every value of the credential, which nothing said or published may hold. */
  readonly secrets: string[];
  /** What the server asked of the author, as the last connection found it. */
  question: WebServerQuestion | null;
  /** The files the upload replaced that Builder didn't put there, backed up first. */
  backup: WebServerBackup | null;
  /**
   * The release a full site's publish named in the app's folder (#3340), once the app was asked to restart: what the
   * app is to answer as, privately, when it runs the files just published (web-server-release.ts). Never said or kept.
   */
  release: AppRelease | null;
  /**
   * Ask the app to restart again for publish `deployId` (#3340), with nothing uploaded: refused once the app's folder
   * holds another publish's files. Gives back the release the app is to answer as.
   */
  restartApp(deployId: string, signal: AbortSignal): Promise<AppRelease>;
  /**
   * Sign in and look at the folder before anything is built: the question for the author, a failure to sign in or
   * reach the folder, or null when the upload can go ahead. Changes nothing on the server.
   */
  inspect(signal: AbortSignal): Promise<WebServerQuestion | HostingError | null>;
}

export interface WebServerHostOptions {
  server: WebServerFolder;
  credential: WebServerCredential;
  connect: WebServerConnector;
  /** The author confirmed replacing a website already in the folder, for this publish. */
  replaceSite: boolean;
  /** Where backups go (userData/web-server-backups). */
  backupRoot: string;
  /** The project publishing (its ID), which the record in the folder names: another project's record is another website. */
  owner: string;
  /** The publish's log: the check before building and the upload are both in it. */
  log?: WebServerLog;
  /**
   * The folder is a Node.js app's (a full site's target, #3339): never made, looked at for an app of the author's own
   * there, and the app asked to restart once a full site's build is in place. Only such a target takes one.
   */
  app?: boolean;
  /**
   * The app's folder as cPanel names it (#3341): where the server's Node.js selector can set the app up, the check
   * before the build finds so, and the publish creates the app, changes it as the build needs, and restarts it there.
   */
  appRoot?: string;
  /** The app in the folder the author agreed to change, as they were shown it (WebServerQuestion's `app`), with `replaceSite`. */
  replaceApp?: string | null;
}

/** The identity a server showed, with only what is shown to the author. */
const shownIdentity = (e: WebServerError): WebServerIdentityShown | null =>
  e.identity
    ? {
        kind: e.identity.kind,
        fingerprint: e.identity.fingerprint,
        changed: e.identity.changed,
        ...(e.identity.reason ? { reason: e.identity.reason.slice(0, 80) } : {})
      }
    : null;

export function createWebServerHost(opts: WebServerHostOptions): WebServerHostAdapter {
  const target = webServerTarget(opts.server, opts.credential);
  /** What the build needs of a full site's app, where the server can set it up; and whether the check before the build found it can (#3341). */
  const wanted = opts.app && opts.appRoot ? nodeAppWanted(opts.appRoot, opts.server.publicUrl) : null;
  let managed: boolean | 'unsure' = false;
  /** The app the author agreed to change, as they were shown it. */
  const approved = opts.replaceSite ? (opts.replaceApp ?? null) : null;
  const unavailable = () =>
    Promise.reject(new HostingError('unavailable', 'A web server is reached with its own password or key, not a token.'));
  /** Keeps what a failure asks of the author, and gives the failure back. */
  const asked = (e: unknown): unknown => {
    if (e instanceof ExistingSiteError)
      host.question = { code: 'existing-site', message: e.message, found: [...e.found], ...(e.app ? { app: e.app } : {}) };
    else if (e instanceof WebServerError && e.code === 'untrusted-server') {
      const identity = shownIdentity(e);
      if (identity) host.question = { code: 'untrusted-server', message: e.message, identity };
    }
    return e;
  };
  const host: WebServerHostAdapter = {
    id: 'web-server',
    capabilities: WEB_SERVER_CAPABILITIES,
    secrets: credentialSecrets(target),
    question: null,
    backup: null,
    release: null,
    verifyToken: unavailable,
    listSites: unavailable,
    createSite: unavailable,
    // A web server serves whatever is in the folder: there is no deployment to name.
    liveDeployment: () => Promise.resolve(null),
    async inspect(signal) {
      host.question = null;
      try {
        const looked = await inspectWebServer(target, opts.connect, signal, opts.owner, opts.log, opts.app === true, wanted ?? undefined);
        const { found, change } = looked;
        managed = looked.managed ?? false;
        // An app to change is asked about as it was found, with what else is there: the author's word is for that app alone.
        if (change && approved !== change.app) {
          asked(new ExistingSiteError(change.message, found.length ? found : [normalizeFolder(target.folder)], change.app));
          return host.question;
        }
        if (found.length && !opts.replaceSite) {
          const e = new ExistingSiteError(existingSiteMessage(normalizeFolder(target.folder), found, opts.app === true), found);
          asked(e);
          return host.question;
        }
        return null;
      } catch (e) {
        asked(e);
        if (host.question) return host.question;
        return e instanceof HostingError ? e : new HostingError('failed', 'The web server could not be reached.');
      }
    },
    deployFiles(_token, request) {
      // A static site's files go in a folder; a Node.js app's folder takes a full site's build alone.
      if (opts.app)
        return Promise.reject(
          new HostingError('unsupported-target', 'A Node.js app takes a site with a server, so nothing was published.')
        );
      return upload(request, request.files, false);
    },
    deployServer(_token, request) {
      if (!opts.app || request.kind !== 'app')
        return Promise.reject(new HostingError('unsupported-target', 'A web server folder takes a static site, so nothing was published.'));
      // The password check is not built for a web server: never put live without it (the controller stops it first).
      if (request.passwordGate)
        return Promise.reject(
          new HostingError('unsupported-target', 'SiteOrigin Builder can’t check a password on a web server yet, so nothing was published.')
        );
      // Its parts are in the app's own folder (node-server-layout.ts), so every file goes where its path says.
      const { assets, server, config } = request.artifact;
      return upload(request, [...assets.files, ...server.files, ...config.files], true);
    },
    async restartApp(deployId, signal) {
      if (!opts.app) throw new HostingError('unsupported-target', 'Only a Node.js app is restarted.');
      host.question = null;
      try {
        return await restartWebServerApp({ target, deployId, signal, ...(opts.log ? { log: opts.log } : {}) }, opts.connect);
      } catch (e) {
        throw asked(e);
      }
    }
  };
  /** The files to the folder as the uploader sends them, and for an app, the app asked to restart once they are in place. */
  async function upload(request: Omit<DeployRequest, 'files'>, files: readonly DeployFile[], app: boolean) {
    host.question = null;
    host.release = null;
    // The site is the folder's contents, served at the address the author gave: each publish is named afresh, and an
    // app's in its folder, with a release of its own (#3340).
    const deployId = `ws_${randomBytes(8).toString('hex')}`;
    try {
      const done = await uploadToWebServer(
        {
          target,
          files,
          signal: request.signal,
          ...(opts.log ? { log: opts.log } : {}),
          onProgress: (p) => {
            if (p.step === 'upload' && p.total > 0) request.onProgress?.(p.done, p.total);
          },
          existingSite: {
            owner: opts.owner,
            replace: opts.replaceSite,
            backup: async (backedUp) => {
              host.backup = await writeWebServerBackup(opts.backupRoot, opts.server.host, backedUp, new Date(), host.backup ?? undefined);
            }
          },
          ...(app ? { app: true as const, release: { release: newRelease(), deployId } } : {}),
          // Set up through the server's Node.js selector, as the check before the build found it can be (#3341).
          // Where it couldn't be found out, the upload looks again (#3341).
          ...(app && managed && wanted ? { nodeApp: { wanted, owner: opts.owner, approved, sure: managed === true } } : {})
        },
        opts.connect
      );
      host.release = done.release ?? null;
    } catch (e) {
      throw asked(e);
    }
    return { deployId, url: opts.server.publicUrl };
  }
  return host;
}
