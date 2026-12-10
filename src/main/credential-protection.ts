/**
 * The files the app keeps credentials in (those of private-files.ts: API keys, source secrets, the Git, hosting and web
 * server sign-ins, the SiteOrigin AI session, and the keys behind contributor share links), and their encryption with a
 * key the operating system keeps (#3200): the macOS Keychain, Windows' data protection, or the Linux desktop's keyring.
 * Off until the person turns it on in App settings, so nothing asks for the keychain before that, and an automated
 * launch never reaches it at all.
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
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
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
/** What to do when the key didn't unlock `files`, however many there are. */
const keyAdvice = (files: string[]): string => {
  const names = files.length > 1 ? `${files.slice(0, -1).join(', ')} and ${files.at(-1)}` : files[0];
  return `They are encrypted with a key kept by ${keyPlace}, which didn’t unlock them. Quit SiteOrigin Builder, open it again, and allow access if you’re asked. If that key is gone for good, remove ${names} from the app’s data folder to start again.`;
};
/** Encrypted, and the key kept by the system did not unlock it: `file` is what to remove when that key is gone for good. */
class KeyDidNotUnlockError extends CredentialsLockedError {
  constructor(
    readonly file: string,
    options?: ErrorOptions
  ) {
    super(keyAdvice([file]), options);
  }
}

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
/** Every save asked for and not done, one held up by a change included. */
const saves = new Set<Promise<unknown>>();
/** Keep the app from quitting until `save` is done: one asked for, or one that still waits its turn to be (a renewed sign-in). */
export function holdQuit<T>(save: Promise<T>): Promise<T> {
  saves.add(save);
  return save.finally(() => saves.delete(save));
}
/** Every read under way: a store reads its file, then saves it changed. */
const reads = new Set<Promise<unknown>>();
/** The change the author asked for, from before the system is asked for its key. */
let changing: Promise<void> | null = null;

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

/** A credential file is written 0600 before the rename, so it is never briefly readable by other accounts (see strayStages). */
const put = (file: string, data: string | Buffer) => atomicWrite(file, data, { mode: 0o600, named: true });

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
const readBytes = (file: string): Promise<Buffer | null> =>
  fs.readFile(file).catch((e: unknown) => (missing(e) ? null : Promise.reject(e as Error)));
/** Whether the credentials in `dir` are to be encrypted. Rejects when that cannot be told: never taken for a no. */
const protectedIn = (dir: string): Promise<boolean> =>
  fs.stat(join(dir, PROTECTION_MARKER)).then(
    () => true,
    (e: unknown) => (missing(e) ? false : Promise.reject(e as Error))
  );

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
/**
 * What is encrypted for `bytes`, as the keys take text: their base64, after their digest. The macOS key's cipher does not
 * notice every change made to what it encrypted, nor does reading base64, and a damaged file is never taken for its store's.
 */
const pack = (bytes: Buffer) => `${digest(bytes)}:${bytes.toString('base64')}`;
function unpack(text: string): Buffer {
  const bytes = Buffer.from(text.slice(65), 'base64');
  if (text.slice(0, 65) !== `${digest(bytes)}:`) throw new Error('What was encrypted is damaged.');
  return bytes;
}

/** What `file` held before it was encrypted as `data`. */
async function unlock(file: string, data: Buffer): Promise<Buffer> {
  if (!keys) throw new CredentialsLockedError('They are encrypted, and an automated launch never uses this computer’s keychain.');
  try {
    return unpack(await keys.decrypt(data));
  } catch (e) {
    throw new KeyDidNotUnlockError(basename(file), { cause: e });
  }
}

/** `bytes` encrypted, or why not: `kept` says what came of it ("Nothing was saved"). */
async function encrypt(bytes: Buffer, kept: string): Promise<Buffer> {
  if (!keys)
    throw new CredentialsLockedError(
      `${kept}: saved credentials are encrypted, and an automated launch never uses this computer’s keychain.`
    );
  try {
    return await keys.encrypt(pack(bytes));
  } catch (e) {
    const why =
      e instanceof NoKeyringError
        ? 'no keyring answered on this desktop. Install or unlock GNOME Keyring or KWallet, then open SiteOrigin Builder again.'
        : `${keyPlace} didn’t give SiteOrigin Builder its key. Quit SiteOrigin Builder, open it again, and allow access if you’re asked.`;
    throw new CredentialsLockedError(`${kept}: ${why}`, { cause: e });
  }
}

const ENCRYPTED_WHILE_OFF = 'They are encrypted, but encryption is turned off in App settings. Turn it on there to unlock them.';

/**
 * The text a store keeps in `file`, decrypted when it is encrypted, or null when there is no file. Rejects with
 * CredentialsLockedError when it is encrypted and cannot be read now, and with the file system's own error when it is
 * there but unreadable: neither is ever taken for an empty store, which the next save would write over it.
 */
export function readCredentialFile(file: string): Promise<string | null> {
  const run = read(file);
  reads.add(run);
  return run.finally(() => reads.delete(run));
}

async function read(file: string): Promise<string | null> {
  const bytes = await readBytes(file);
  const data = bytes && sealed(bytes);
  if (!data) return bytes && bytes.toString('utf8');
  // The key is used only for someone who turned protection on. Without the marker, protection was turned off since the
  // file was read, so it is plain by now, or the marker is gone and turning protection on again is their yes.
  if (!(await protectedIn(dirname(file)))) {
    const now = await readBytes(file);
    if (!now || !sealed(now)) return now && now.toString('utf8');
    throw new CredentialsLockedError(ENCRYPTED_WHILE_OFF);
  }
  return (await unlock(file, data)).toString('utf8');
}

/** Keep `text` as `file`, readable only by the user's account, and encrypted while protection is on. */
export const writeCredentialFile = (file: string, text: string): Promise<void> => holdQuit(write(file, text));

async function write(file: string, text: string): Promise<void> {
  // A change of the setting reads and writes every file: a write meanwhile waits, and lands in the form it settled on.
  while (switching) await switching.catch(() => undefined);
  const run = (async () => {
    let data = text;
    if (await protectedIn(dirname(file))) data = envelope(await encrypt(Buffer.from(text, 'utf8'), 'Nothing was saved'));
    await put(file, data);
  })();
  writing.add(run);
  try {
    await run;
  } finally {
    writing.delete(run);
  }
}

/** Why `what` (“Your API keys”) could not be read, for a person: locked, or unreadable. */
export const unreadableCredentials = (what: string, e: unknown): string =>
  e instanceof CredentialsLockedError ? `${what} are locked. ${e.message}` : `${what} could not be read.`;

const LABELS: Record<string, string> = {
  'api-keys': 'Your API keys',
  'source-secrets': 'Your saved source secrets',
  'remote-credentials': 'Your saved publishing credentials',
  'hosting-credentials': 'Your saved hosting connections',
  'web-server-credentials': 'Your saved web server passwords',
  'media-host-credentials': 'Your saved media host connections',
  'siteorigin-ai-session': 'Your SiteOrigin AI session',
  'figma-credentials': 'Your saved Figma credentials',
  'editorial-keys': 'Your contributor link keys'
};
const filesIn = (dir: string) =>
  CREDENTIAL_STEMS.map((stem) => ({ file: join(dir, `${stem}.json`), label: LABELS[stem] ?? 'Your saved credentials' }));

/**
 * Keep the credential files in `dir` (`files`, or all of them) the way `on` says, with no write of one landing meanwhile.
 * Everything is read, and made ready in memory, before anything is written, so a file that cannot be read changes
 * nothing. A write that fails puts the files back as they were; should that fail too, the marker stays and each file is
 * still read as what it is.
 */
async function convert(dir: string, on: boolean, files = filesIn(dir)): Promise<void> {
  const was = await protectedIn(dir);
  // Off already, and no key is asked for while it is.
  if (!on && !was) return;
  const changes: Array<{ file: string; from: Buffer; to: string | Buffer }> = [];
  for (const { file, label } of files) {
    const refuse = (e: unknown) => Promise.reject(new Error(`${unreadableCredentials(label, e)} Nothing was changed.`, { cause: e }));
    const from = await readBytes(file).catch(refuse);
    const data = from && sealed(from);
    // Every byte of a store's file is kept, a damaged one's too: its store still says so, and nothing it holds is lost.
    if (on && from?.length && !data) changes.push({ file, from, to: envelope(await encrypt(from, 'Nothing was changed')) });
    if (!on && from && data) changes.push({ file, from, to: await unlock(file, data).catch(refuse) });
  }
  const marker = join(dir, PROTECTION_MARKER);
  const mark = () => atomicWrite(marker, '{}', { mode: 0o600 });
  const unmark = async () => {
    await fs.rm(marker, { force: true });
    unmarked = true;
    await syncDir(dir);
  };
  let unmarked = false;
  let begun = 0;
  try {
    if (on && !was) await mark();
    for (const c of changes) {
      begun++;
      await put(c.file, c.to);
    }
    if (!on) await unmark();
  } catch (e) {
    // Each step whatever came of the others, but the marker is there before anything is encrypted again, and goes only
    // once everything is plain. The file that failed is put back too: a write can fail after the file was replaced.
    let undone = true;
    const undo = (step: Promise<unknown>) => step.catch(() => void (undone = false));
    if (unmarked) await undo(mark());
    if (undone) for (const c of changes.slice(0, begun)) await undo(put(c.file, c.from));
    if (undone && !was) await undo(unmark());
    const outcome = undone
      ? 'so they stay as they were'
      : 'and some may be encrypted while others are not. SiteOrigin Builder can still read all of them';
    throw new Error(
      `Your saved credentials could not all be rewritten, ${outcome}. Check that this computer has free space, then try again.`,
      { cause: e }
    );
  }
}

/** What writes cut off by a crash left beside the files in `dir`, which may hold credentials in plain. Only with no write under way (alone). */
const STAGE = new RegExp(`^\\.(${CREDENTIAL_STEMS.join('|')})\\.json\\.[0-9a-f]{12}\\.tmp$`);
const strayStages = async (dir: string): Promise<string[]> =>
  (await fs.readdir(dir).catch((e: unknown) => (missing(e) ? [] : Promise.reject(e as Error))))
    .filter((name) => STAGE.test(name))
    .map((name) => join(dir, name));
/** Remove them. One that will not go is said in Settings (credentialProtection). */
const sweepStages = async (dir: string): Promise<void> =>
  void (await Promise.allSettled((await strayStages(dir).catch(() => [])).map((stage) => fs.rm(stage, { force: true }))));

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

/** What keeps `bytes`, the file read, from being readable, or encrypted though protection is `on`, or null. No key is reached while it is off. */
async function problemWith(
  file: string,
  label: string,
  bytes: Buffer | Error | null,
  on: boolean
): Promise<{ text: string; lost?: string } | null> {
  try {
    if (bytes instanceof Error) throw bytes;
    const data = bytes && sealed(bytes);
    if (data && !on) throw new CredentialsLockedError(ENCRYPTED_WHILE_OFF);
    if (data) await unlock(file, data);
    // What a crash during a change left, where the launch after it could not finish (resumeCredentialProtection).
    else if (on && bytes?.length)
      return { text: `${label} are not encrypted yet. Quit SiteOrigin Builder, open it again, and allow access if you’re asked.` };
    return null;
  } catch (e) {
    return { text: unreadableCredentials(label, e), ...(e instanceof KeyDidNotUnlockError ? { lost: e.file } : {}) };
  }
}

/**
 * Whether the credentials in `dir` are encrypted, whether this launch can change that, and what is wrong if anything is:
 * once a change under way is done, so a Settings opened again while the system asks the author shows what came of it.
 */
export async function credentialProtection(dir: string): Promise<CredentialProtection> {
  while (changing) await changing.catch(() => undefined);
  try {
    // Read together with no write under way. Unlocked after, as the system may ask the author, and no save waits for that.
    const { on, files, stray } = await alone(async () => ({
      on: await protectedIn(dir),
      files: keys
        ? await Promise.all(filesIn(dir).map(async (f) => ({ ...f, bytes: await readBytes(f.file).catch((e: unknown) => e as Error) })))
        : [],
      stray: keys ? await strayStages(dir).catch(() => null) : []
    }));
    let problem: string | null = null;
    // Every file is checked, so one message names all that are locked rather than one per launch.
    const found: { text: string; lost?: string }[] = [];
    for (const { file, label, bytes } of files) {
      const p = await problemWith(file, label, bytes, on);
      if (p) found.push(p);
    }
    const lost = found.flatMap((p) => (p.lost ? [p.lost] : []));
    // One message for everything found: the files the key didn't unlock together, then anything else.
    const texts = found.filter((p) => !p.lost).map((p) => p.text);
    if (lost.length > 1) texts.unshift(`Your saved credentials are locked. ${keyAdvice(lost)}`);
    else if (lost.length) texts.unshift(found.find((p) => p.lost)!.text);
    problem = texts.join(' ') || null;
    if (!problem && on && !stray) problem = 'SiteOrigin Builder couldn’t check for temporary copies of your saved credentials.';
    if (!problem && on && stray?.length)
      problem = `A temporary copy of your saved credentials could not be removed. Quit SiteOrigin Builder and delete ${basename(stray[0]!)} from the app’s data folder.`;
    return { on, available: !!keys, problem };
  } catch {
    return { on: false, available: false, problem: 'SiteOrigin Builder couldn’t tell whether your saved credentials are encrypted.' };
  }
}

/** Encrypt every credential saved in `dir`, and those saved from now on, or write them all back as plain files. */
export async function setCredentialProtection(dir: string, on: boolean): Promise<void> {
  if (!keys) throw new Error('An automated launch never uses this computer’s keychain.');
  while (changing) await changing.catch(() => undefined);
  changing = (async () => {
    if (on) {
      // Asked before anything waits for it: the system may be asking the person to allow it.
      const sample = Buffer.from('SiteOrigin Builder');
      const data = await encrypt(sample, 'Nothing was changed');
      if (!(await unlock(PROTECTION_MARKER, data).catch(() => null))?.equals(sample))
        throw new Error(`Nothing was changed: ${keyPlace} didn’t give back what it was given.`);
    }
    await alone(async () => {
      await convert(dir, on);
      if (on) await sweepStages(dir);
    });
  })();
  try {
    await changing;
  } finally {
    changing = null;
  }
}

/**
 * At launch: encrypt what a change cut off by a crash left plain, each file whatever came of the others. Reaches no key
 * unless protection is on and something is plain.
 */
export async function resumeCredentialProtection(dir: string): Promise<void> {
  if (!keys || !(await protectedIn(dir))) return;
  await alone(async () => {
    // Asked again now that nothing changes it: it may have been turned off since.
    if (!(await protectedIn(dir))) return;
    await sweepStages(dir);
    const failures: unknown[] = [];
    for (const f of filesIn(dir)) await convert(dir, true, [f]).catch((e: unknown) => failures.push(e));
    if (failures.length) throw failures[0];
  });
}

/** Whether a credential file is being saved, or read to be, or the setting is changing them. */
export const credentialWritesBusy = (): boolean => !!switching || saves.size > 0 || reads.size > 0;
/**
 * Settles once the app may quit. A save asked for is waited for however long it takes, the one a change holds up
 * included: the token it holds may be the only one left that works. A read, or a change alone (the next launch finishes
 * it), only for `patience` ms, as the system may be asking the author.
 */
export async function credentialWritesSettled(patience = 2000): Promise<void> {
  let end = performance.now() + patience;
  for (;;) {
    // A store saves what it just read, and the next change in its queue starts, before this looks.
    await turn();
    if (!credentialWritesBusy()) return;
    const left = end - performance.now();
    if (saves.size) await Promise.allSettled([...saves]).then(() => (end = performance.now() + patience));
    else if (left <= 0) return;
    else await Promise.race([Promise.allSettled([switching, ...reads]), new Promise((r) => setTimeout(r, left))]);
  }
}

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
