/**
 * The files the app keeps credentials in (the five of private-files.ts: API keys, source secrets, and the Git, hosting
 * and web server sign-ins), and their encryption with a key the operating system keeps (#3200): the macOS Keychain,
 * Windows' data protection, or the Linux desktop's keyring. Off until the person turns it on in App settings, so
 * nothing asks for the keychain before that, and an automated launch never reaches it at all.
 *
 * Each file says for itself how it is kept: the plain JSON of its store, or one envelope holding that text encrypted. So
 * it is always read by what it is, however far a change of the setting got. The setting itself is a marker beside them,
 * there while protection is on: written before the first file is encrypted, and removed after the last is plain again. A
 * change cut off by a crash therefore leaves the marker, and the next launch encrypts what is still plain. It is not in
 * the ordinary settings, which start from the defaults when they cannot be read.
 *
 * No electron import: index.ts passes what it needs (osCredentialKeys), so this is tested with stand-ins. Until it
 * does, and in every automated launch, there are no keys: plain files work as ever and encrypted ones stay locked.
 */
import { promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { CredentialProtection } from '@shared/api';
import { atomicWrite, syncDir } from './project/fsutil';
import { CREDENTIAL_STEMS } from './project/private-files';

/** The marker's name in the app's data folder: there while saved credentials are encrypted. It holds nothing secret. */
export const PROTECTION_MARKER = 'credential-protection.json';

/** Encrypts and decrypts with the one key the operating system keeps for the app. */
export interface CredentialKeys {
  encrypt(text: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}

/** Saved credentials that are there, but encrypted and not readable now. The message says why, in the author's words. */
export class CredentialsLockedError extends Error {}

const KEY_PLACES: Partial<Record<NodeJS.Platform, string>> = { darwin: 'the macOS Keychain', win32: 'Windows data protection' };
/** Where this computer keeps the key. */
const keyPlace = KEY_PLACES[process.platform] ?? 'your desktop’s keyring';

let keys: CredentialKeys | null = null;
/** Encrypt and decrypt with `next` from now on; null: never reach the operating system's keys (an automated launch). */
export function useCredentialKeys(next: CredentialKeys | null): void {
  keys = next;
}

/** The writes of credential files under way, and the change of the setting that waits for them and holds up new ones. */
const writing = new Set<Promise<unknown>>();
let switching: Promise<unknown> | null = null;

const KIND = 'os-keychain';
const envelope = (data: Buffer) => JSON.stringify({ encrypted: KIND, data: data.toString('base64') });
/** The encrypted bytes `file` holds, or null when it is a store's own text (damaged or not). */
function sealed(file: Buffer): Buffer | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.toString('utf8'));
  } catch {
    return null;
  }
  const v = parsed as { encrypted?: unknown; data?: unknown } | null;
  if (!v || typeof v !== 'object' || Object.keys(v).length !== 2 || v.encrypted !== KIND || typeof v.data !== 'string') return null;
  return Buffer.from(v.data, 'base64');
}

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
const readBytes = (file: string): Promise<Buffer | null> => fs.readFile(file).catch((e: unknown) => (missing(e) ? null : Promise.reject(e as Error)));
/** Whether the credentials in `dir` are to be encrypted. Rejects when that cannot be told: never taken for a no. */
const protectedIn = (dir: string): Promise<boolean> =>
  fs.stat(join(dir, PROTECTION_MARKER)).then(
    () => true,
    (e: unknown) => (missing(e) ? false : Promise.reject(e as Error))
  );

/** What `file` held before it was encrypted as `data`. The keys take text, so its bytes are encrypted as base64 (see encrypt). */
async function unlock(file: string, data: Buffer): Promise<Buffer> {
  if (!keys) throw new CredentialsLockedError('They are encrypted, and an automated launch never uses this computer’s keychain.');
  try {
    return Buffer.from(await keys.decrypt(data), 'base64');
  } catch (e) {
    throw new CredentialsLockedError(
      `They are encrypted with a key kept by ${keyPlace}, which didn’t unlock them. Quit SiteOrigin Builder, open it again, and allow access if you’re asked. If that key is gone for good, remove ${basename(file)} from the app’s data folder to start again.`,
      { cause: e }
    );
  }
}

/** `bytes` encrypted, or why not: `kept` says what came of it ("Nothing was saved"). */
async function encrypt(bytes: Buffer, kept: string): Promise<Buffer> {
  if (!keys) throw new CredentialsLockedError(`${kept}: saved credentials are encrypted, and an automated launch never uses this computer’s keychain.`);
  try {
    return await keys.encrypt(bytes.toString('base64'));
  } catch (e) {
    const why =
      e instanceof NoKeyringError
        ? 'no keyring answered on this desktop. Install or unlock GNOME Keyring or KWallet, then open SiteOrigin Builder again.'
        : `${keyPlace} didn’t give SiteOrigin Builder its key. Quit SiteOrigin Builder, open it again, and allow access if you’re asked.`;
    throw new CredentialsLockedError(`${kept}: ${why}`, { cause: e });
  }
}

/**
 * The text a store keeps in `file`, decrypted when it is encrypted, or null when there is no file. Rejects with
 * CredentialsLockedError when it is encrypted and cannot be read now, and with the file system's own error when it is
 * there but unreadable: neither is ever taken for an empty store, which the next save would write over it.
 */
export async function readCredentialFile(file: string): Promise<string | null> {
  const bytes = await readBytes(file);
  const data = bytes && sealed(bytes);
  if (!data) return bytes && bytes.toString('utf8');
  // The key is used only for someone who turned protection on. Without the marker, protection was turned off since the
  // file was read, so it is plain by now, or the marker is gone and turning protection on again is their yes.
  if (!(await protectedIn(dirname(file)))) {
    const now = await readBytes(file);
    if (!now || !sealed(now)) return now && now.toString('utf8');
    throw new CredentialsLockedError('They are encrypted, but encryption is turned off in App settings. Turn it on there to unlock them.');
  }
  return (await unlock(file, data)).toString('utf8');
}

/** Keep `text` as `file`, readable only by the user's account, and encrypted while protection is on. */
export async function writeCredentialFile(file: string, text: string): Promise<void> {
  // A change of the setting reads and writes every file: a write meanwhile waits, and lands in the form it settled on.
  while (switching) await switching.catch(() => undefined);
  const write = (async () => {
    let data = text;
    if (await protectedIn(dirname(file))) data = envelope(await encrypt(Buffer.from(text, 'utf8'), 'Nothing was saved'));
    // Created with 0600 before the rename, so the credentials are never briefly readable by other accounts.
    await atomicWrite(file, data, { mode: 0o600 });
  })();
  writing.add(write);
  try {
    await write;
  } finally {
    writing.delete(write);
  }
}

/** Why `what` (“Your API keys”) could not be read, for a person: locked, or unreadable. */
export const unreadableCredentials = (what: string, e: unknown): string => (e instanceof CredentialsLockedError ? `${what} are locked. ${e.message}` : `${what} could not be read.`);

const LABELS: Record<string, string> = {
  'api-keys': 'Your API keys',
  'source-secrets': 'Your saved source secrets',
  'remote-credentials': 'Your saved publishing credentials',
  'hosting-credentials': 'Your saved hosting connections',
  'web-server-credentials': 'Your saved web server passwords'
};
const filesIn = (dir: string) => CREDENTIAL_STEMS.map((stem) => ({ file: join(dir, `${stem}.json`), label: LABELS[stem] ?? 'Your saved credentials' }));

/**
 * Keep every credential file in `dir` the way `on` says, with no write of one landing meanwhile. Everything is read, and
 * made ready in memory, before anything is written, so a file that cannot be read changes nothing. A write that fails
 * puts the files back as they were; should that fail too, the marker stays and each file is still read as what it is.
 */
async function convert(dir: string, on: boolean): Promise<void> {
  const was = await protectedIn(dir);
  const changes: Array<{ file: string; from: Buffer; to: string | Buffer }> = [];
  for (const { file, label } of filesIn(dir)) {
    const refuse = (e: unknown) => Promise.reject(new Error(`${unreadableCredentials(label, e)} Nothing was changed.`, { cause: e }));
    const from = await readBytes(file).catch(refuse);
    const data = from && sealed(from);
    // Every byte of a store's file is kept, a damaged one's too: its store still says so, and nothing it holds is lost.
    if (on && from?.length && !data) changes.push({ file, from, to: envelope(await encrypt(from, 'Nothing was changed')) });
    if (!on && from && data) changes.push({ file, from, to: await unlock(file, data).catch(refuse) });
  }
  const marker = join(dir, PROTECTION_MARKER);
  const unmark = async () => {
    await fs.rm(marker, { force: true });
    await syncDir(dir);
  };
  let begun = 0;
  try {
    if (on && !was) await atomicWrite(marker, '{}', { mode: 0o600 });
    for (const c of changes) {
      begun++;
      await atomicWrite(c.file, c.to, { mode: 0o600 });
    }
    if (!on) await unmark();
  } catch (e) {
    let outcome = 'so they stay as they were';
    try {
      // The marker is there before anything is encrypted again, and goes only once everything is plain.
      if (was) await atomicWrite(marker, '{}', { mode: 0o600 });
      // The one that failed too: a write can fail after the file was replaced.
      for (const c of changes.slice(0, begun)) await atomicWrite(c.file, c.from, { mode: 0o600 });
      if (!was) await unmark();
    } catch {
      outcome = 'and some are encrypted while others are not. SiteOrigin Builder can still read all of them';
    }
    throw new Error(`Your saved credentials could not all be rewritten, ${outcome}. Check that this computer has free space, then try again.`, { cause: e });
  }
}

/** Run `f` with no write of a credential file under way, nor any other change of the setting. */
async function alone<T>(f: () => Promise<T>): Promise<T> {
  while (switching) await switching.catch(() => undefined);
  const run = (async () => {
    await Promise.allSettled([...writing]);
    return f();
  })();
  switching = run;
  try {
    return await run;
  } finally {
    switching = null;
  }
}

/** Whether the credentials in `dir` are encrypted, whether this launch can change that, and what is wrong if anything is. */
export async function credentialProtection(dir: string): Promise<CredentialProtection> {
  let on = false;
  let problem: string | null = null;
  while (switching) await switching.catch(() => undefined);
  try {
    on = await protectedIn(dir);
    // Locked, unreadable and still plain ones are said where the setting is. While protection is off no key is reached for this.
    if (keys)
      for (const { file, label } of filesIn(dir)) {
        const read = await readCredentialFile(file).catch((e: unknown) => void (problem = unreadableCredentials(label, e)));
        // What a crash during a change left, where the launch after it could not finish (resumeCredentialProtection).
        if (on && read && !sealed((await readBytes(file)) ?? Buffer.alloc(0))) problem = `${label} are not encrypted yet. Quit SiteOrigin Builder, open it again, and allow access if you’re asked.`;
        if (problem) break;
      }
  } catch {
    problem = 'SiteOrigin Builder couldn’t tell whether your saved credentials are encrypted.';
  }
  return { on, available: !!keys, problem };
}

/** Encrypt every credential saved in `dir`, and those saved from now on, or write them all back as plain files. */
export async function setCredentialProtection(dir: string, on: boolean): Promise<void> {
  if (!keys) throw new Error('An automated launch never uses this computer’s keychain.');
  if (on) {
    // Asked before anything waits for it: the system may be asking the person to allow it.
    const sample = Buffer.from('SiteOrigin Builder');
    const data = await encrypt(sample, 'Nothing was changed');
    if (!(await unlock(PROTECTION_MARKER, data).catch(() => null))?.equals(sample)) throw new Error(`Nothing was changed: ${keyPlace} didn’t give back what it was given.`);
  }
  await alone(() => convert(dir, on));
}

/** At launch: encrypt what a change cut off by a crash left plain. Reaches no key unless protection is on and something is. */
export async function resumeCredentialProtection(dir: string): Promise<void> {
  if (keys && (await protectedIn(dir))) await alone(() => convert(dir, true));
}

/** Settles once no credential file is being written, nor the setting changed: for the app to quit after. */
export const credentialWritesSettled = async (): Promise<void> => void (await Promise.allSettled([switching, ...writing]));
export const credentialWritesBusy = (): boolean => !!switching || writing.size > 0;

/** What osCredentialKeys uses of Electron. */
export interface OsCredentialKeyParts {
  safeStorage: Pick<Electron.SafeStorage, 'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync'>;
  commandLine: Pick<Electron.CommandLine, 'hasSwitch' | 'removeSwitch' | 'appendSwitch'>;
  platform: NodeJS.Platform;
  /** Settles once Electron is ready: safeStorage has no key before that. */
  ready: () => Promise<unknown>;
}

/** The launch's switch that gives Chromium a stand-in for the macOS Keychain, whose password anyone can look up. */
export const MOCK_KEYCHAIN = 'use-mock-keychain';

/** The keys of Electron's safeStorage, which the system is first asked for when one is first used. */
export function osCredentialKeys({ safeStorage, commandLine, platform, ready }: OsCredentialKeyParts): CredentialKeys {
  let opened: Promise<void> | null = null;
  /**
   * Chromium decides between the real keychain and its stand-in when the key is first asked for, and keeps what it got
   * until the app quits. So the switch is off for that one ask, and back on after it for everything else Chromium keeps.
   */
  const open = () =>
    (opened ??= (async () => {
      await ready();
      const mocked = commandLine.hasSwitch(MOCK_KEYCHAIN);
      if (mocked) commandLine.removeSwitch(MOCK_KEYCHAIN);
      try {
        if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('This computer offers no encryption.');
      } finally {
        if (mocked) commandLine.appendSwitch(MOCK_KEYCHAIN);
      }
    })());
  return {
    async encrypt(text) {
      await open();
      const data = await safeStorage.encryptStringAsync(text);
      // Without a keyring Chromium on Linux encrypts with a key written in its source, and tags it v10. (On macOS v10 is the Keychain's.)
      if (platform === 'linux' && data.subarray(0, 3).toString('latin1') === 'v10') throw new NoKeyringError();
      return data;
    },
    async decrypt(data) {
      await open();
      return (await safeStorage.decryptStringAsync(data)).result;
    }
  };
}

/** No keyring answered on this Linux desktop. */
export class NoKeyringError extends Error {}
