/**
 * The Figma personal access token Insert's Import from Figma fetches frames with (#5378): one for the whole app, kept in
 * a file of the user's own (`userData/figma-credentials.json`), readable only by their account, as API keys and hosting
 * tokens are, and encrypted when they turned that on in App settings (credential-protection.ts); never a project, its
 * history, logs, exports or the editor's window, which is told only whether one is saved.
 */
import { readCredentialFile, unreadableCredentials, writeCredentialFile } from '../credential-protection';
import { FIGMA_TOKEN_MAX, figmaTokenProblem } from '@shared/figma-link';

/** The credential file's name in the app's data folder (private-files.ts keeps it, and copies of it, out of projects). */
export const FIGMA_CREDENTIALS_FILE = 'figma-credentials.json';

export class FigmaCredentialError extends Error {}

export interface FigmaTokenStore {
  /** The saved token, or null when there is none. Rejects (FigmaCredentialError) when it is there but can't be read. */
  token(): Promise<string | null>;
  /**
   * Keep `token` (trimmed) in place of the saved one, or with null remove it. Refuses a token that isn't one, and a file
   * that is there but locked or can't be read, which is left as it is (as API keys are): a damaged one is replaced.
   * `still` is asked once the save's turn comes, just before it writes: false leaves the file as it is. Resolves to
   * whether it was written.
   */
  save(token: string | null, still?: () => boolean): Promise<boolean>;
  /** The saved token, for what is published to be searched for: never shown, logged or sent. */
  values(): Promise<string[]>;
}

const isToken = (v: unknown): v is string => typeof v === 'string' && v.length <= FIGMA_TOKEN_MAX && figmaTokenProblem(v) === null;

export function createFigmaTokenStore(file: () => string): FigmaTokenStore {
  // Saves go one after another, and a read waits for those before it, so what is read is what was last saved.
  let writes: Promise<unknown> = Promise.resolve();
  const readRaw = () =>
    readCredentialFile(file()).catch((e: unknown) =>
      Promise.reject(new FigmaCredentialError(unreadableCredentials('Your saved Figma credentials', e), { cause: e }))
    );
  const read = async (): Promise<string | null> => {
    await writes;
    const raw = await readRaw();
    if (raw === null) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    const o = parsed as { token?: unknown } | null | undefined;
    if (o && typeof o === 'object' && !Array.isArray(o)) {
      const keys = Object.keys(o);
      if (keys.length === 0) return null;
      if (keys.length === 1 && isToken(o.token) && o.token === o.token.trim()) return o.token;
    }
    throw new FigmaCredentialError(
      `Your saved Figma credentials are damaged, so they were left as they are. Replace the token or remove it to start again.`
    );
  };
  return {
    token: read,
    save(token, still = () => true) {
      // Checked before anything is written, so a refused token leaves the saved one as it was.
      if (token !== null && (typeof token !== 'string' || figmaTokenProblem(token)))
        return Promise.reject(
          new FigmaCredentialError(typeof token === 'string' ? figmaTokenProblem(token)! : 'Paste your Figma access token.')
        );
      // The whole file is the one token: a new one (or none) replaces what was there, a damaged file included, but never
      // one that is locked (turning protection back on unlocks it) or can't be read.
      const run = writes.then(async () => {
        await readRaw();
        if (!still()) return false;
        await writeCredentialFile(file(), JSON.stringify(token === null ? {} : { token: token.trim() }));
        return true;
      });
      writes = run.catch(() => undefined);
      return run;
    },
    async values() {
      const t = await read();
      return t ? [t] : [];
    }
  };
}
