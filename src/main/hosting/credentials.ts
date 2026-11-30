/**
 * The API tokens the app publishes to hosting providers with (#2492): a file of the user's own
 * (`userData/hosting-credentials.json`), readable only by their account, as API keys, source secrets and remote
 * publishing credentials are. Never the operating system keychain, so the app never asks for its access; never a
 * project, its history, logs, exports or the editor's window.
 *
 * A token is the user's, for a provider, not a project's: one token per provider serves every project that publishes
 * there. Which site a project publishes to is the project's own (binding.ts), and holds no token.
 */
import { promises as fs } from 'node:fs';
import { atomicWrite } from '../project/fsutil';
import { hostingTokenOk, isHostingProvider, type HostingProviderId } from '@shared/hosting';

/** The credential file's name in the app's data folder (private-files.ts keeps it, and copies of it, out of projects). */
export const HOSTING_CREDENTIALS_FILE = 'hosting-credentials.json';

/** Tokens by provider. */
type CredentialFile = Partial<Record<HostingProviderId, { token: string }>>;

export interface HostingCredentialStore {
  /** The providers a token is saved for. */
  connected(): Promise<HostingProviderId[]>;
  /** The token saved for `provider`, or null: for the main process alone. */
  get(provider: HostingProviderId): Promise<string | null>;
  /** Keep `token` for `provider`, in place of any kept for it. */
  set(provider: HostingProviderId, token: string): Promise<void>;
  /** Forget the token kept for `provider`. */
  forget(provider: HostingProviderId): Promise<void>;
  /** Every token kept, for a website to be searched for before it is published: never shown, logged or sent. */
  values(): Promise<string[]>;
}

export class HostingCredentialError extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function createHostingCredentialStore(file: () => string): HostingCredentialStore {
  // Writes go one after another, so two changes at once never lose one of them.
  let writes: Promise<unknown> = Promise.resolve();
  /**
   * The file as stored. Only a file that is not there is an empty store: one that cannot be read, or is damaged, stops
   * the read, so the next change never writes over every other provider's token.
   */
  const read = async (): Promise<CredentialFile> => {
    let text: string;
    try {
      text = await fs.readFile(file(), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw new HostingCredentialError('Your saved hosting tokens could not be read.');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (!isRecord(parsed) || !Object.entries(parsed).every(([k, v]) => isHostingProvider(k) && isRecord(v) && hostingTokenOk(v.token)))
      throw new HostingCredentialError(`Your saved hosting tokens are damaged, so they were left as they are. Remove ${HOSTING_CREDENTIALS_FILE} from the app’s data folder to start again.`);
    return parsed as CredentialFile;
  };
  const change = (f: (all: CredentialFile) => void): Promise<void> => {
    const write = writes.then(async () => {
      const all = await read();
      f(all);
      // Created with 0600 before the rename, so the tokens are never briefly readable by other accounts.
      await atomicWrite(file(), JSON.stringify(all), { mode: 0o600 });
    });
    writes = write.catch(() => undefined);
    return write;
  };
  const settled = () => writes.then(() => undefined);
  return {
    async connected() {
      await settled();
      return Object.keys(await read()).filter(isHostingProvider);
    },
    async get(provider) {
      await settled();
      if (!isHostingProvider(provider)) return null;
      const all = await read();
      return Object.hasOwn(all, provider) ? all[provider]!.token : null;
    },
    set(provider, token) {
      // Checked before anything is read or written, so a refused token leaves the saved one as it was.
      if (!isHostingProvider(provider)) return Promise.reject(new HostingCredentialError('That is not a hosting provider.'));
      const trimmed = typeof token === 'string' ? token.trim() : '';
      if (!hostingTokenOk(trimmed)) return Promise.reject(new HostingCredentialError('That is not an API token: a token is one line of letters, numbers and symbols, with no spaces.'));
      return change((all) => {
        all[provider] = { token: trimmed };
      });
    },
    forget(provider) {
      if (!isHostingProvider(provider)) return Promise.resolve();
      return change((all) => {
        delete all[provider];
      });
    },
    async values() {
      await settled();
      return Object.values(await read()).map((e) => e!.token);
    }
  };
}
