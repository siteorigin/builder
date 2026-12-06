/**
 * The passwords and private keys the app signs in to the author's own web servers with (#2659): a file of the user's
 * own (`userData/web-server-credentials.json`), readable only by their account, as API keys, source secrets, Git
 * publishing credentials and hosting tokens are, and encrypted when they turned that on in App settings
 * (credential-protection.ts); never a project, its history, logs, exports or the editor's window.
 *
 * Each is kept for one deployment target (its binding's random ID, which the project's `.siteorigin/deploy.json`
 * holds), and given out only for that target of that very project, in that very folder, at that very server, user and
 * server folder, as Git publishing's are (remote/credentials.ts). A copy of the project made outside the app carries
 * the binding's ID but is in another folder, so it gets none; a target moved to another server or folder gets none.
 */
import { isAbsolute } from 'node:path';
import { readCredentialFile, unreadableCredentials, writeCredentialFile } from '../credential-protection';
import { DEPLOY_BINDING_ID_RE } from './binding';
import { WEB_SERVER_SECRET_MAX } from '@shared/hosting';
import { privateKeyLines } from './web-server';

/** The credential file's name in the app's data folder (private-files.ts keeps it, and copies of it, out of projects). */
export const WEB_SERVER_CREDENTIALS_FILE = 'web-server-credentials.json';

/** How the author signs in: a password, or (SFTP) a private key and the passphrase it is locked with. */
export interface WebServerCredential {
  password?: string;
  privateKey?: string;
  passphrase?: string;
}

/** What a credential is kept for: a project, the folder it is in (canonical), and the server account and folder it signs in to. */
export interface WebServerCredentialOwner {
  projectId: string;
  dir: string;
  /** webServerAccountId of the target: protocol, user, host and port. */
  account: string;
  /** The folder on the server. */
  folder: string;
}

type Entry = WebServerCredentialOwner & WebServerCredential;
/** Credentials by binding ID. */
type CredentialFile = Record<string, Entry>;

export interface WebServerCredentialStore {
  /** Keep `credential` for binding `binding` of `owner`, in place of any kept for it. */
  set(binding: string, owner: WebServerCredentialOwner, credential: WebServerCredential): Promise<void>;
  /** The credential kept for binding `binding`, only when it was kept for exactly `owner`; null otherwise. */
  resolve(binding: string, owner: WebServerCredentialOwner): Promise<WebServerCredential | null>;
  /**
   * Forget the credential kept for binding `binding`, only when it was kept for `owner`'s project in `owner`'s folder: a
   * copy of the project made outside the app carries the binding's ID, and changing its target leaves the original's
   * credential as it is.
   */
  forget(binding: string, owner: Pick<WebServerCredentialOwner, 'projectId' | 'dir'>): Promise<void>;
  /** Every password, key and passphrase kept, for what is published or exported to be searched for: never shown, logged or sent. */
  values(): Promise<string[]>;
}

export class WebServerCredentialError extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, opts: { oneLine: boolean }) =>
  typeof v === 'string' && v.length > 0 && v.length <= WEB_SERVER_SECRET_MAX && !v.includes('\0') && (!opts.oneLine || !/[\r\n]/.test(v));

/** Whether `c` is a credential as the app keeps one: a password (one line, as FTP sends it in a command), or a private key with an optional passphrase. */
export function webServerCredentialOk(c: unknown): c is WebServerCredential {
  if (!isRecord(c)) return false;
  const { password, privateKey, passphrase } = c;
  if (password !== undefined && !text(password, { oneLine: true })) return false;
  if (privateKey !== undefined && !text(privateKey, { oneLine: false })) return false;
  if (passphrase !== undefined && (privateKey === undefined || !text(passphrase, { oneLine: true }))) return false;
  return password !== undefined || privateKey !== undefined;
}

const ownerOk = (o: unknown): o is WebServerCredentialOwner => {
  const v = o as WebServerCredentialOwner;
  return (
    isRecord(v) &&
    typeof v.projectId === 'string' &&
    !!v.projectId &&
    typeof v.dir === 'string' &&
    isAbsolute(v.dir) &&
    typeof v.account === 'string' &&
    !!v.account &&
    typeof v.folder === 'string' &&
    !!v.folder
  );
};
const sameOwner = (a: WebServerCredentialOwner, b: WebServerCredentialOwner) =>
  a.projectId === b.projectId && a.dir === b.dir && a.account === b.account && a.folder === b.folder;
const entryOk = (e: unknown): e is Entry =>
  ownerOk(e) &&
  webServerCredentialOk({ password: (e as Entry).password, privateKey: (e as Entry).privateKey, passphrase: (e as Entry).passphrase });
/** Only a credential's own fields, each when given. */
const plain = (c: WebServerCredential): WebServerCredential => ({
  ...(c.password !== undefined ? { password: c.password } : {}),
  ...(c.privateKey !== undefined ? { privateKey: c.privateKey } : {}),
  ...(c.passphrase !== undefined ? { passphrase: c.passphrase } : {})
});

export function createWebServerCredentialStore(file: () => string): WebServerCredentialStore {
  // Writes go one after another, so two changes at once never lose one of them.
  let writes: Promise<unknown> = Promise.resolve();
  /**
   * The file as stored. Only a file that is not there is an empty store: one that cannot be read, or is damaged, stops
   * the read, so the next change never writes over every other credential.
   */
  const read = async (): Promise<CredentialFile> => {
    const raw = await readCredentialFile(file()).catch((e: unknown) =>
      Promise.reject(new WebServerCredentialError(unreadableCredentials('Your saved web server passwords', e)))
    );
    if (raw === null) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    if (!isRecord(parsed) || !Object.entries(parsed).every(([k, v]) => DEPLOY_BINDING_ID_RE.test(k) && entryOk(v)))
      throw new WebServerCredentialError(
        `Your saved web server passwords are damaged, so they were left as they are. Remove ${WEB_SERVER_CREDENTIALS_FILE} from the app’s data folder to start again.`
      );
    return parsed as CredentialFile;
  };
  const change = (f: (all: CredentialFile) => void): Promise<void> => {
    const write = writes.then(async () => {
      const all = await read();
      f(all);
      await writeCredentialFile(file(), JSON.stringify(all));
    });
    writes = write.catch(() => undefined);
    return write;
  };
  const settled = () => writes.then(() => undefined);
  return {
    set(binding, owner, credential) {
      // Checked before anything is read or written, so a refused credential leaves the saved one as it was.
      if (!DEPLOY_BINDING_ID_RE.test(binding))
        return Promise.reject(new WebServerCredentialError('A password belongs to a deployment target.'));
      if (!ownerOk(owner)) return Promise.reject(new WebServerCredentialError('A password belongs to a project, a server and a folder.'));
      if (!webServerCredentialOk(credential))
        return Promise.reject(new WebServerCredentialError('Enter a password of one line, or a private key.'));
      const entry: Entry = {
        projectId: owner.projectId,
        dir: owner.dir,
        account: owner.account,
        folder: owner.folder,
        ...plain(credential)
      };
      return change((all) => {
        all[binding] = entry;
      });
    },
    async resolve(binding, owner) {
      await settled();
      if (!DEPLOY_BINDING_ID_RE.test(binding)) return null;
      const all = await read();
      const e = Object.hasOwn(all, binding) ? all[binding] : null;
      return e && sameOwner(e, owner) ? plain(e) : null;
    },
    forget(binding, owner) {
      if (!DEPLOY_BINDING_ID_RE.test(binding)) return Promise.resolve();
      return change((all) => {
        const e = Object.hasOwn(all, binding) ? all[binding] : null;
        if (e && e.projectId === owner.projectId && e.dir === owner.dir) delete all[binding];
      });
    },
    async values() {
      await settled();
      // A private key's lines too: a page may hold one line of it without the rest.
      return Object.values(await read()).flatMap((e) => [
        ...[e.password, e.privateKey, e.passphrase].filter((v): v is string => typeof v === 'string'),
        ...(e.privateKey ? privateKeyLines(e.privateKey) : [])
      ]);
    }
  };
}
