/**
 * Publishing to a folder on the author's own web server (#2659) as the app publishes to any host: an adapter
 * (provider.ts) made for one publish, from the target's folder and the credential kept for it, whose deployFiles hands
 * the built website to the SFTP/FTPS uploader (web-server.ts). A web server has no API: no accounts or sites to list,
 * no deployments to read back, and the address visitors reach is the Public URL the author gave for the folder.
 *
 * What only a web server asks of the author is kept on the adapter for the caller to say: an identity to accept (its
 * SSH host key, or an FTPS certificate that does not verify), or a website already in the folder that Builder didn't
 * put there. With the author's word to replace that website, the files the upload replaces are backed up first
 * (web-server-backup.ts), and the backup is kept on the adapter too, whatever the upload comes to.
 */
import { randomBytes } from 'node:crypto';
import type { HostingCapabilities, WebServerBackup, WebServerFolder, WebServerIdentityShown } from '@shared/hosting';
import { HostingError, type HostingProviderAdapter } from './provider';
import { credentialSecrets, ExistingSiteError, existingSiteMessage, inspectWebServer, normalizeFolder, uploadToWebServer, WebServerError, type WebServerConnector, type WebServerTarget } from './web-server';
import { writeWebServerBackup } from './web-server-backup';
import type { WebServerLog } from './web-server-log';
import type { WebServerCredential } from './web-server-credentials';

/** What a web server takes: a static site, in a folder. */
export const WEB_SERVER_CAPABILITIES: HostingCapabilities = { targets: { folder: { modes: ['static'], env: false, domains: false } } };

/** What a publish to a web server says when it stopped while files were going into place. */
export const WEB_SERVER_OUTCOME_UNKNOWN = 'Publishing stopped while files were going into place, so the server may have part of the new version. Publish again to finish it: the upload picks up where it stopped.';

/** The uploader's target: the folder as its binding keeps it, signed in to with `credential`. */
export function webServerTarget(server: WebServerFolder, credential: WebServerCredential): WebServerTarget {
  return {
    protocol: server.protocol,
    host: server.host,
    port: server.port,
    username: server.username,
    folder: server.folder,
    ...(server.auth === 'key' ? { privateKey: credential.privateKey, ...(credential.passphrase ? { passphrase: credential.passphrase } : {}) } : { password: credential.password }),
    ...(server.trustedFingerprint ? { trustedFingerprint: server.trustedFingerprint } : {})
  };
}

/** What a web server asks of the author before anything is sent: an identity to accept, or what to do about the website there. */
export type WebServerQuestion = { code: 'untrusted-server'; message: string; identity: WebServerIdentityShown } | { code: 'existing-site'; message: string; found: string[] };

export interface WebServerHostAdapter extends HostingProviderAdapter {
  /** Every value of the credential, which nothing said or published may hold. */
  readonly secrets: string[];
  /** What the server asked of the author, as the last connection found it. */
  question: WebServerQuestion | null;
  /** The files the upload replaced that Builder didn't put there, backed up first. */
  backup: WebServerBackup | null;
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
}

/** The identity a server showed, with only what is shown to the author. */
const shownIdentity = (e: WebServerError): WebServerIdentityShown | null =>
  e.identity ? { kind: e.identity.kind, fingerprint: e.identity.fingerprint, changed: e.identity.changed, ...(e.identity.reason ? { reason: e.identity.reason.slice(0, 80) } : {}) } : null;

export function createWebServerHost(opts: WebServerHostOptions): WebServerHostAdapter {
  const target = webServerTarget(opts.server, opts.credential);
  const unavailable = () => Promise.reject(new HostingError('unavailable', 'A web server is reached with its own password or key, not a token.'));
  /** Keeps what a failure asks of the author, and gives the failure back. */
  const asked = (e: unknown): unknown => {
    if (e instanceof ExistingSiteError) host.question = { code: 'existing-site', message: e.message, found: [...e.found] };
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
    verifyToken: unavailable,
    listSites: unavailable,
    createSite: unavailable,
    // A web server serves whatever is in the folder: there is no deployment to name.
    liveDeployment: () => Promise.resolve(null),
    async inspect(signal) {
      host.question = null;
      try {
        const { found } = await inspectWebServer(target, opts.connect, signal, opts.owner, opts.log);
        if (found.length && !opts.replaceSite) {
          const e = new ExistingSiteError(existingSiteMessage(normalizeFolder(target.folder), found), found);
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
    async deployFiles(_token, request) {
      host.question = null;
      try {
        await uploadToWebServer(
          {
            target,
            files: request.files,
            signal: request.signal,
            ...(opts.log ? { log: opts.log } : {}),
            onProgress: (p) => {
              if (p.step === 'upload' && p.total > 0) request.onProgress?.(p.done, p.total);
            },
            existingSite: {
              owner: opts.owner,
              replace: opts.replaceSite,
              backup: async (files) => {
                host.backup = await writeWebServerBackup(opts.backupRoot, opts.server.host, files, new Date(), host.backup ?? undefined);
              }
            }
          },
          opts.connect
        );
      } catch (e) {
        throw asked(e);
      }
      // The site is the folder's contents, served at the address the author gave: each publish is named afresh.
      return { deployId: `ws_${randomBytes(8).toString('hex')}`, url: opts.server.publicUrl };
    }
  };
  return host;
}
