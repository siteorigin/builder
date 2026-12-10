/**
 * Saved credentials encrypted with a key the operating system keeps (#3200), once the author turns that on: off, nothing
 * reaches the keys and every store's file is plain; on, every one is encrypted in place and read and saved as before; off
 * again, they are the plain files they were. Keys that are locked, a write that fails halfway, a crash, and saves made
 * during the change lose nothing, and an automated launch never reaches the keys. The real stores over a stand-in for
 * the system's keys.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => env.userData, getVersion: () => '1.0.0' } }));
/** The writes to make fail, by file name, one after another (`late`: once the file is replaced), and a hold on every write. */
const fails = vi.hoisted(() => ({ names: [] as string[], late: false, hold: null as null | Promise<void>, held: 0 }));
vi.mock('../../src/main/project/fsutil', async (original) => {
  const real = await original<typeof import('../../src/main/project/fsutil')>();
  return {
    ...real,
    atomicWrite: async (path: string, data: string | Buffer, opts?: Parameters<typeof real.atomicWrite>[2]) => {
      if (fails.hold) {
        fails.held++;
        await fails.hold;
      }
      if (fails.names[0] && path.endsWith(fails.names[0])) {
        fails.names.shift();
        if (fails.late) await real.atomicWrite(path, data, opts);
        throw new Error('ENOSPC: no space left on device');
      }
      return real.atomicWrite(path, data, opts);
    }
  };
});

const {
  CredentialsLockedError,
  credentialProtection,
  credentialWritesBusy,
  credentialWritesSettled,
  MOCK_KEYCHAIN,
  NoKeyringError,
  osCredentialKeys,
  PROTECTION_MARKER,
  readCredentialFile,
  resumeCredentialProtection,
  setCredentialProtection,
  useCredentialKeys,
  writeCredentialFile
} = await import('../../src/main/credential-protection');
const { getKey, keyValues, localEndpoint, providerStatuses, setKey } = await import('../../src/main/settings');
const { createSecretStore } = await import('../../src/main/sources/secrets');
const { createHostingCredentialStore } = await import('../../src/main/hosting/credentials');
const { createWebServerCredentialStore } = await import('../../src/main/hosting/web-server-credentials');
const { createRemoteCredentialStore } = await import('../../src/main/remote/credentials');
const { createMediaHostStore } = await import('../../src/main/media-hosts/store');
const { CREDENTIAL_STEMS, isPrivateFileName } = await import('../../src/main/project/private-files');
const { createSiteOriginSession } = await import('../../src/main/siteorigin-session');
const { createEditorialKeyStore, newOwnerKeys } = await import('../../src/main/editorial/keys');
const { createFigmaTokenStore } = await import('../../src/main/figma/tokens');
const { newId } = await import('../../src/shared/editorial/bytes');

const KEY = 'sk-ant-notARealKey-0123456789';
const SOURCE = 'source-token-9f8e7d6c';
const HOST = 'vcl_4f9a2c7e1b3d5f6a8c0e2b4d';
const PASSWORD = 'correct horse battery';
const GIT = 'ghp_8B2d6F0h4J8l2N6p0R4t8V2x';
const SID = `sid_${'Q7'.repeat(21)}x`;
// A contributor mailbox's administration credential and the owner's private keys (#4329).
const OWNER = await newOwnerKeys();
const MAILBOX = newId();
const MEDIA = 'bunny-zone-password-5e1f';
// The Figma access token Insert imports frames by link with (#5378).
const FIGMA = 'figd_notARealToken-0123456789';
const SECRETS = [KEY, SOURCE, HOST, PASSWORD, GIT, SID, MEDIA, FIGMA, OWNER.encryption.privateKey, OWNER.signing.privateKey];
const BINDING = `hb_${'0'.repeat(24)}`;
const REMOTE = `rb_${'0'.repeat(24)}`;

/** Stand-in keys that count how often they are asked, and refuse while `locked`. */
function fakeKeys(opts: { locked?: boolean } = {}) {
  const k = {
    asked: 0,
    locked: !!opts.locked,
    encrypt: async (text: string) => {
      k.asked++;
      if (k.locked) throw new Error('Error while encrypting the text provided.');
      return Buffer.from(Buffer.from(text, 'utf8').map((b) => b ^ 0x5a));
    },
    decrypt: async (data: Buffer) => {
      k.asked++;
      if (k.locked) throw new Error('safeStorage.decryptStringAsync is temporarily unavailable. Please try again.');
      return Buffer.from(data.map((b) => b ^ 0x5a)).toString('utf8');
    }
  };
  return k;
}

const at = (name: string) => join(env.userData, name);
const FILES = CREDENTIAL_STEMS.map((s) => `${s}.json`);
const raw = () => Object.fromEntries(FILES.filter((f) => existsSync(at(f))).map((f) => [f, readFileSync(at(f), 'utf8')]));
const allRaw = () => Object.values(raw()).join('\n');

const sources = () => createSecretStore(() => at('source-secrets.json')).in('/site');
const hosting = (renew?: Parameters<typeof createHostingCredentialStore>[1]) =>
  createHostingCredentialStore(() => at('hosting-credentials.json'), renew);
const web = () => createWebServerCredentialStore(() => at('web-server-credentials.json'));
const remote = () => createRemoteCredentialStore(() => at('remote-credentials.json'));
const media = () => createMediaHostStore(() => at('media-host-credentials.json'));
const mediaOwner = { projectId: 'p1', dir: '/site' };
const mediaPlace = { provider: 'bunny', label: 'z', publicBaseUrl: null, zone: 'z', storageHost: 'storage.bunnycdn.com' } as const;
// The free SiteOrigin AI tier's session (#3865): its installation secret, read and written as the session does.
const free = () =>
  createSiteOriginSession({
    origin: 'https://ai.siteorigin.com',
    file: at('siteorigin-ai-session.json'),
    fetch: () => Promise.reject(new Error('Nothing is sent.'))
  });
const editorial = () => createEditorialKeyStore(() => at('editorial-keys.json'));
const figma = () => createFigmaTokenStore(() => at('figma-credentials.json'));
/** The project's folder, a real one: the binding records which folder it is. */
const workingCopy = () => ({ projectId: 'p1', dir: env.userData });
const webOwner = { projectId: 'p1', dir: '/site', account: 'sftp://me@example.com:22', folder: '/www' };
const remoteOwner = { projectId: 'p1', dir: '/site', url: 'https://github.com/me/site.git', branch: 'main' };

/** One credential in each store. */
async function saveAll() {
  await setKey('anthropic', KEY);
  await sources().set('p1', 'api', SOURCE);
  await hosting().connect('vercel', 'Me', { kind: 'token', token: HOST });
  await web().set(BINDING, webOwner, { password: PASSWORD });
  await remote().set(REMOTE, remoteOwner, { username: 'me', token: GIT });
  await media().save(mediaOwner, mediaPlace, { password: MEDIA });
  await writeCredentialFile(at('siteorigin-ai-session.json'), JSON.stringify({ installations: { 'https://ai.siteorigin.com': SID } }));
  await editorial().enroll(workingCopy(), { mailboxId: MAILBOX, relay: 'https://siteorigin.link', owner: OWNER });
  await figma().save(FIGMA);
}
/** Every credential, read as the app reads each. */
async function readAll() {
  return {
    ai: (await getKey('anthropic'))?.key,
    source: (await sources().resolve('p1', ['api'])).api,
    host: (await hosting().values())[0],
    web: (await web().resolve(BINDING, webOwner))?.password,
    git: (await remote().resolve(REMOTE, remoteOwner))?.token,
    media: (await media().values())[0],
    free: (await free().secrets())[0],
    // The owner's keys open only when their private halves are read back whole.
    editorial: (await editorial().authority(workingCopy()))?.owner.encryptionKeyId,
    figma: await figma().token()
  };
}
const ALL = {
  ai: KEY,
  source: SOURCE,
  host: HOST,
  web: PASSWORD,
  git: GIT,
  media: MEDIA,
  free: SID,
  editorial: OWNER.encryption.keyId,
  figma: FIGMA
};

beforeEach(() => {
  env.userData = mkdtempSync(join(tmpdir(), 'so-protect-'));
});
afterEach(() => {
  useCredentialKeys(null);
  Object.assign(fails, { names: [], late: false, hold: null, held: 0 });
  rmSync(env.userData, { recursive: true, force: true });
});

describe('protection off, as every launch starts', () => {
  it('keeps plain 0600 files and never asks the system for a key', async () => {
    const keys = fakeKeys();
    useCredentialKeys(keys);
    await saveAll();
    expect(await readAll()).toEqual(ALL);
    await resumeCredentialProtection(env.userData);
    expect(await credentialProtection(env.userData)).toEqual({ on: false, available: true, problem: null });
    expect((await providerStatuses()).find((p) => p.id === 'anthropic')?.configured).toBe(true);
    for (const s of SECRETS) expect(allRaw()).toContain(s);
    if (process.platform !== 'win32') for (const f of FILES) expect(statSync(at(f)).mode & 0o777).toBe(0o600);
    expect(existsSync(at(PROTECTION_MARKER))).toBe(false);
    expect(keys.asked).toBe(0);
  });
});

describe('turning protection on and off', () => {
  it('encrypts every credential file in place, reads and saves through them, and writes back the very files they were', async () => {
    useCredentialKeys(fakeKeys());
    await saveAll();
    const before = raw();
    expect(Object.keys(before).sort()).toEqual([...FILES].sort());

    await setCredentialProtection(env.userData, true);
    expect(await credentialProtection(env.userData)).toEqual({ on: true, available: true, problem: null });
    for (const s of SECRETS) expect(allRaw()).not.toContain(s);
    if (process.platform !== 'win32') for (const f of FILES) expect(statSync(at(f)).mode & 0o777).toBe(0o600);
    expect(await readAll()).toEqual(ALL);
    expect(await keyValues()).toEqual([KEY, SID]);

    // A file saved first while protection is on is encrypted too, and every save keeps what was there.
    await setKey('openai', 'sk-proj-notARealKey-9876543210');
    expect((await getKey('openai'))?.key).toBe('sk-proj-notARealKey-9876543210');
    expect(allRaw()).not.toContain('notARealKey');
    await setKey('openai', null);
    expect(await readAll()).toEqual(ALL);

    await setCredentialProtection(env.userData, false);
    expect(raw()).toEqual(before);
    expect(existsSync(at(PROTECTION_MARKER))).toBe(false);
    if (process.platform !== 'win32') for (const f of FILES) expect(statSync(at(f)).mode & 0o777).toBe(0o600);
    expect(await readAll()).toEqual(ALL);
    expect(readdirSync(env.userData).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('encrypts what is saved first once it is on, with nothing saved before', async () => {
    useCredentialKeys(fakeKeys());
    await setCredentialProtection(env.userData, true);
    expect(raw()).toEqual({});
    await saveAll();
    for (const s of SECRETS) expect(allRaw()).not.toContain(s);
    expect(await readAll()).toEqual(ALL);
  });

  it('keeps a damaged file’s bytes through both, still reported as damaged by its store', async () => {
    useCredentialKeys(fakeKeys());
    writeFileSync(at('source-secrets.json'), '{"p1": {"/site": {"api": "source-tok');
    // Not even text: every byte comes back all the same.
    const bytes = Buffer.from([0x7b, 0xff, 0x00, 0xc3, 0x28]);
    writeFileSync(at('api-keys.json'), bytes);
    await setCredentialProtection(env.userData, true);
    for (const f of ['source-secrets.json', 'api-keys.json'])
      expect(Object.keys(JSON.parse(readFileSync(at(f), 'utf8')))).toEqual(['encrypted', 'data']);
    await expect(sources().names('p1')).rejects.toThrow(/damaged/);
    await setCredentialProtection(env.userData, false);
    expect(readFileSync(at('source-secrets.json'), 'utf8')).toBe('{"p1": {"/site": {"api": "source-tok');
    expect(readFileSync(at('api-keys.json'))).toEqual(bytes);
  });

  it('changes nothing when the system gives no key', async () => {
    useCredentialKeys(fakeKeys({ locked: true }));
    await saveAll();
    const before = raw();
    await expect(setCredentialProtection(env.userData, true)).rejects.toThrow(
      /^Nothing was changed: .*didn’t give SiteOrigin Builder its key/
    );
    expect(raw()).toEqual(before);
    expect(existsSync(at(PROTECTION_MARKER))).toBe(false);
    expect(await credentialProtection(env.userData)).toEqual({ on: false, available: true, problem: null });
  });

  it('is not turned on by keys that encrypt but do not give back what they were given', async () => {
    useCredentialKeys({ ...fakeKeys(), decrypt: async () => 'something else' });
    await expect(setCredentialProtection(env.userData, true)).rejects.toThrow(/didn’t give back what it was given/);
    expect(existsSync(at(PROTECTION_MARKER))).toBe(false);
  });

  it('never takes damaged ciphertext for a store’s text, nor writes it back plain', async () => {
    const keys = fakeKeys();
    useCredentialKeys(keys);
    await saveAll();
    await setCredentialProtection(env.userData, true);
    const good = JSON.parse(readFileSync(at('api-keys.json'), 'utf8')) as { encrypted: string; data: string };
    // Decrypts as nothing; and as text with a character of its base64 changed, which the key's cipher may not notice.
    const changed = Buffer.from(good.data, 'base64');
    changed[80]! ^= 1;
    for (const data of ['!', changed.toString('base64')]) {
      const damaged = JSON.stringify({ ...good, data });
      writeFileSync(at('api-keys.json'), damaged);
      await expect(getKey('anthropic')).rejects.toThrow(/locked/);
      await expect(setCredentialProtection(env.userData, false)).rejects.toThrow(/^Your API keys are locked\..*Nothing was changed/);
      expect(readFileSync(at('api-keys.json'), 'utf8')).toBe(damaged);
    }
  });

  it('puts every file back when a write fails, in either direction', async () => {
    useCredentialKeys(fakeKeys());
    await saveAll();
    const plain = raw();
    fails.names = ['hosting-credentials.json'];
    await expect(setCredentialProtection(env.userData, true)).rejects.toThrow(/stay as they were/);
    expect(raw()).toEqual(plain);
    expect(existsSync(at(PROTECTION_MARKER))).toBe(false);

    await setCredentialProtection(env.userData, true);
    const encrypted = raw();
    fails.names = ['web-server-credentials.json'];
    await expect(setCredentialProtection(env.userData, false)).rejects.toThrow(/stay as they were/);
    expect(raw()).toEqual(encrypted);
    expect((await credentialProtection(env.userData)).on).toBe(true);
    // A write can fail after the file was replaced, and the marker's removal after it is gone.
    Object.assign(fails, { names: ['hosting-credentials.json'], late: true });
    await expect(setCredentialProtection(env.userData, false)).rejects.toThrow(/stay as they were/);
    expect(raw()).toEqual(encrypted);
    expect(await readAll()).toEqual(ALL);
  });

  it('puts every file back when the marker will not go, though it cannot be rewritten either', async () => {
    useCredentialKeys(fakeKeys());
    await saveAll();
    await setCredentialProtection(env.userData, true);
    const encrypted = raw();
    // Neither removable nor replaceable as a file is, but there.
    rmSync(at(PROTECTION_MARKER));
    mkdirSync(at(PROTECTION_MARKER));
    await expect(setCredentialProtection(env.userData, false)).rejects.toThrow(/stay as they were/);
    expect(raw()).toEqual(encrypted);
    expect((await credentialProtection(env.userData)).on).toBe(true);
  });

  it('puts every file back though the marker cannot be looked for again', async () => {
    useCredentialKeys(fakeKeys());
    await saveAll();
    await setCredentialProtection(env.userData, true);
    const encrypted = raw();
    const stat = fsp.stat;
    let looked = 0;
    const watch = vi
      .spyOn(fsp, 'stat')
      .mockImplementation(((path: string) =>
        path.endsWith(PROTECTION_MARKER) && ++looked > 1 ? Promise.reject(new Error('EIO')) : stat(path)) as typeof fsp.stat);
    fails.names = ['hosting-credentials.json', PROTECTION_MARKER];
    await expect(setCredentialProtection(env.userData, false).finally(() => watch.mockRestore())).rejects.toThrow(/stay as they were/);
    expect(raw()).toEqual(encrypted);
  });

  it('still reads every credential when putting the files back fails too, and the next launch finishes encrypting', async () => {
    useCredentialKeys(fakeKeys());
    await saveAll();
    // The last file is not encrypted, then one encrypted before it is not put back: the others are all the same.
    fails.names = ['web-server-credentials.json', 'api-keys.json'];
    await expect(setCredentialProtection(env.userData, true)).rejects.toThrow(/some may be encrypted while others are not/);
    for (const s of SECRETS) expect(allRaw().includes(s)).toBe(s !== KEY);
    expect(await readAll()).toEqual(ALL);
    expect((await credentialProtection(env.userData)).on).toBe(true);
    await resumeCredentialProtection(env.userData);
    for (const s of SECRETS) expect(allRaw()).not.toContain(s);
    expect(await readAll()).toEqual(ALL);
  });

  it('finishes at the next launch what a crash left plain, and says so while the keys are locked', async () => {
    const keys = fakeKeys();
    useCredentialKeys(keys);
    await saveAll();
    const plain = readFileSync(at('api-keys.json'), 'utf8');
    await setCredentialProtection(env.userData, true);
    // As turning it off, or on, was cut off: the marker is there and one file is plain.
    writeFileSync(at('api-keys.json'), plain);
    expect(await readAll()).toEqual(ALL);
    keys.locked = true;
    for (const f of FILES.filter((f) => f !== 'api-keys.json')) rmSync(at(f));
    await expect(resumeCredentialProtection(env.userData)).rejects.toThrow(/^Nothing was changed/);
    expect(await credentialProtection(env.userData)).toEqual({
      on: true,
      available: true,
      problem: expect.stringMatching(/^Your API keys are not encrypted yet\./)
    });
    keys.locked = false;
    await resumeCredentialProtection(env.userData);
    expect(allRaw()).not.toContain(KEY);
    expect((await getKey('anthropic'))?.key).toBe(KEY);
    expect(await credentialProtection(env.userData)).toEqual({ on: true, available: true, problem: null });
  });
});

describe('what an earlier launch left', () => {
  it('encrypts each plain file whatever came of the others, and removes the temporary files of a write cut off', async () => {
    useCredentialKeys(fakeKeys());
    await saveAll();
    const plain = raw();
    await setCredentialProtection(env.userData, true);
    writeFileSync(at('web-server-credentials.json'), plain['web-server-credentials.json']!);
    rmSync(at('source-secrets.json'));
    mkdirSync(at('source-secrets.json'));
    // A plain copy a crash left between its writing and its rename, and another file's, perhaps being written.
    writeFileSync(at('.api-keys.json.0123456789ab.tmp'), plain['api-keys.json']!);
    writeFileSync(at('.ba9876543210.tmp'), 'settings');
    await expect(resumeCredentialProtection(env.userData)).rejects.toThrow(/source secrets could not be read/);
    expect(readFileSync(at('web-server-credentials.json'), 'utf8')).not.toContain(PASSWORD);
    expect(readdirSync(env.userData).filter((n) => n.endsWith('.tmp'))).toEqual(['.ba9876543210.tmp']);
    expect((await web().resolve(BINDING, webOwner))?.password).toBe(PASSWORD);
  });

  it('says in Settings when a temporary copy of the credentials would not go', async () => {
    useCredentialKeys(fakeKeys());
    await saveAll();
    // Not removable as a file is.
    mkdirSync(at('.api-keys.json.0123456789ab.tmp'));
    await setCredentialProtection(env.userData, true);
    expect((await credentialProtection(env.userData)).problem).toMatch(/temporary copy.*\.api-keys\.json\.0123456789ab\.tmp/);
    rmSync(at('.api-keys.json.0123456789ab.tmp'), { recursive: true });
    expect(await credentialProtection(env.userData)).toEqual({ on: true, available: true, problem: null });
  });

  it('says in Settings when it could not look for one', async () => {
    useCredentialKeys(fakeKeys());
    await saveAll();
    await setCredentialProtection(env.userData, true);
    const scan = vi.spyOn(fsp, 'readdir').mockRejectedValue(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    const status = await credentialProtection(env.userData).finally(() => scan.mockRestore());
    expect(status).toMatchObject({ on: true, available: true, problem: expect.stringMatching(/couldn’t check for temporary copies/) });
  });

  it('writes credentials through a temporary file that is told apart from others, and private by its name', async () => {
    const stages: string[] = [];
    const watch = vi
      .spyOn(fsp, 'rename')
      .mockImplementation(async (from, to) => (stages.push(basename(String(from))), renameSync(String(from), String(to))));
    await writeCredentialFile(at('api-keys.json'), '{}').finally(() => watch.mockRestore());
    expect(stages).toEqual([expect.stringMatching(/^\.api-keys\.json\.[0-9a-f]{12}\.tmp$/)]);
    expect(isPrivateFileName(stages[0]!)).toBe(true);
  });
});

describe('saves made during a change', () => {
  it('loses no save of any store, whichever way the change goes', async () => {
    useCredentialKeys(fakeKeys());
    await saveAll();
    const secrets = sources();
    for (const on of [true, false, true]) {
      const change = setCredentialProtection(env.userData, on);
      expect(
        (
          await Promise.all([
            change,
            setKey('openai', `sk-proj-${on}-0123456789`),
            setKey('local', `local-${on}`),
            ...Array.from({ length: 10 }, (_, i) => secrets.set('p1', `s${i}`, `value-${i}-${on}`))
          ])
        ).length
      ).toBe(13);
      expect((await getKey('openai'))?.key).toBe(`sk-proj-${on}-0123456789`);
      expect((await getKey('local'))?.key).toBe(`local-${on}`);
      expect(
        await secrets.resolve(
          'p1',
          Array.from({ length: 10 }, (_, i) => `s${i}`)
        )
      ).toEqual(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`s${i}`, `value-${i}-${on}`])));
      expect(allRaw().includes('value-3')).toBe(!on);
      expect(await readAll()).toEqual(ALL);
    }
  });

  it('holds quitting until a save the change held up is on disk', async () => {
    useCredentialKeys(fakeKeys());
    await saveAll();
    let release!: () => void;
    fails.hold = new Promise((r) => (release = r));
    const change = setCredentialProtection(env.userData, true);
    await vi.waitFor(() => expect(fails.held).toBe(1));
    const save = writeCredentialFile(at('api-keys.json'), JSON.stringify({ openai: 'sk-proj-late-0123456789' }));
    expect(credentialWritesBusy()).toBe(true);
    let settled = false;
    // However long: past the patience a change alone is given.
    const quit = credentialWritesSettled(10).then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 50));
    // Only the change's own write is under way: the save waits for it, and quitting for both.
    expect([fails.held, settled]).toEqual([1, false]);
    fails.hold = null;
    release();
    await quit;
    expect((await getKey('openai'))?.key).toBe('sk-proj-late-0123456789');
    expect(allRaw()).not.toContain('sk-proj-late');
    await Promise.all([change, save]);
    expect(credentialWritesBusy()).toBe(false);
  });

  it('holds quitting for a key whose save has not got further than its read, and for the one queued behind it', async () => {
    const first = setKey('openai', 'sk-proj-first-0123456789');
    const second = setKey('anthropic', KEY);
    await credentialWritesSettled();
    expect(JSON.parse(readFileSync(at('api-keys.json'), 'utf8'))).toEqual({ openai: 'sk-proj-first-0123456789', anthropic: KEY });
    await Promise.all([first, second]);
  });

  it('gives a save queued behind a slow one the full patience once its turn comes', async () => {
    let release!: () => void;
    fails.hold = new Promise((r) => (release = r));
    const first = setKey('openai', 'sk-proj-first-0123456789');
    await vi.waitFor(() => expect(fails.held).toBe(1));
    const second = setKey('anthropic', KEY);
    const quit = credentialWritesSettled(100);
    await new Promise((r) => setTimeout(r, 200));
    fails.hold = null;
    release();
    await quit;
    expect(JSON.parse(readFileSync(at('api-keys.json'), 'utf8'))).toEqual({ openai: 'sk-proj-first-0123456789', anthropic: KEY });
    await Promise.all([first, second]);
  });

  it('holds quitting for a sign-in renewed too late, while another’s renewal holds the queue', async () => {
    const answers: Array<(r: { accessToken: string; refreshToken: string; expiresAt: number }) => void> = [];
    const store = hosting({ renew: () => new Promise((resolve) => answers.push(resolve)), now: () => 1_000_000, renewTimeoutMs: 200 });
    const signIn = (n: string) =>
      store.connect('cloudflare', n, {
        kind: 'cloudflare-oauth',
        accessToken: `cfat_${n}0123456789`,
        refreshToken: `cfrt_${n}0123456789`,
        expiresAt: 1_000_001,
        grantedScopes: ['account-settings.read', 'offline_access']
      });
    const [a, b] = [await signIn('a'), await signIn('b')];
    expect(await store.access(a.id)).toMatchObject({ ok: false });
    const other = store.access(b.id);
    await vi.waitFor(() => expect(answers.length).toBe(2));
    answers[0]!({ accessToken: 'cfat_late0123456789', refreshToken: 'cfrt_late0123456789', expiresAt: 9_000_000 });
    await credentialWritesSettled(0);
    expect(readFileSync(at('hosting-credentials.json'), 'utf8')).toContain('cfrt_late0123456789');
    await other;
  });

  it('does not hold quitting for a change alone, which the next launch finishes', async () => {
    useCredentialKeys(fakeKeys());
    await saveAll();
    let release!: () => void;
    fails.hold = new Promise((r) => (release = r));
    const change = setCredentialProtection(env.userData, true);
    await vi.waitFor(() => expect(fails.held).toBe(1));
    await credentialWritesSettled(10);
    expect(credentialWritesBusy()).toBe(true);
    fails.hold = null;
    release();
    await change;
  });

  it('holds no save up for a key the system is being asked for, to say how the credentials are kept', async () => {
    const keys = fakeKeys();
    useCredentialKeys(keys);
    await saveAll();
    await setCredentialProtection(env.userData, true);
    let answer!: () => void;
    const asked = new Promise<void>((r) => (answer = r));
    const decrypt = keys.decrypt;
    useCredentialKeys({ ...keys, decrypt: async (data) => (await asked, decrypt(data)) });
    const status = credentialProtection(env.userData);
    await writeCredentialFile(at('api-keys.json'), '{}');
    answer();
    expect(await status).toEqual({ on: true, available: true, problem: null });
  });

  it('keeps the refresh token a renewal rotated while the change was made, and only that one', async () => {
    useCredentialKeys(fakeKeys());
    let answer!: (r: { accessToken: string; refreshToken: string; expiresAt: number }) => void;
    const store = hosting({ renew: () => new Promise((resolve) => (answer = resolve)), now: () => 1_000_000 });
    const c = await store.connect('cloudflare', 'Me', {
      kind: 'cloudflare-oauth',
      accessToken: 'cfat_old0123456789',
      refreshToken: 'cfrt_old0123456789',
      expiresAt: 1_000_001,
      grantedScopes: ['account-settings.read', 'offline_access']
    });
    const access = store.access(c.id);
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    let release!: () => void;
    fails.hold = new Promise((r) => (release = r));
    const change = setCredentialProtection(env.userData, true);
    await vi.waitFor(() => expect(fails.held).toBe(1));
    // Answered while the files are being rewritten: its save waits, then lands encrypted.
    answer({ accessToken: 'cfat_new0123456789', refreshToken: 'cfrt_new0123456789', expiresAt: 9_000_000 });
    await new Promise((r) => setTimeout(r, 50));
    expect(fails.held).toBe(1);
    fails.hold = null;
    release();
    await change;
    expect(await access).toMatchObject({ ok: true, token: 'cfat_new0123456789' });
    expect(allRaw()).not.toContain('cfrt_');
    expect(await hosting().values()).toEqual(['cfat_new0123456789', 'cfrt_new0123456789']);
  });
});

describe('encrypted credentials that are locked', () => {
  it('are never taken for none, nor saved over, and say why', async () => {
    const keys = fakeKeys();
    useCredentialKeys(keys);
    await saveAll();
    await setKey('local', 'local-server-key');
    await setCredentialProtection(env.userData, true);
    expect((await localEndpoint()).apiKey).toBe('local-server-key');
    // The keys are read once for every provider's status, which holds none of them.
    keys.asked = 0;
    const statuses = JSON.stringify(await providerStatuses());
    expect(keys.asked).toBe(1);
    for (const s of [KEY, 'local-server-key']) expect(statuses).not.toContain(s);
    const before = raw();
    keys.locked = true;

    await expect(getKey('anthropic')).rejects.toThrow(/^Your API keys are locked\. .*open it again/);
    await expect(setKey('openai', 'sk-proj-0123456789')).rejects.toThrow(/locked/);
    await expect(setKey('anthropic', null)).rejects.toThrow(/locked/);
    await expect(keyValues()).rejects.toThrow(/locked/);
    await expect(sources().resolve('p1', ['api'])).rejects.toThrow(/source secrets are locked/);
    await expect(sources().set('p1', 'other', 'another-secret')).rejects.toThrow(/locked/);
    await expect(hosting().list()).rejects.toThrow(/hosting connections are locked/);
    await expect(web().resolve(BINDING, webOwner)).rejects.toThrow(/web server passwords are locked/);
    await expect(web().forget(BINDING, webOwner)).rejects.toThrow(/locked/);
    await expect(remote().values()).rejects.toThrow(/publishing credentials are locked/);
    await expect(setCredentialProtection(env.userData, false)).rejects.toThrow(/Nothing was changed/);
    expect(raw()).toEqual(before);

    // Each provider with a key says so, with no key and no value; a local server that needs none is still asked. The
    // free SiteOrigin tier takes no key, so locked keys say nothing about it (#3865).
    for (const p of await providerStatuses()) if (p.id !== 'siteorigin') expect(p.keysProblem).toMatch(/locked/);
    expect((await providerStatuses()).find((p) => p.id === 'siteorigin')).toMatchObject({ configured: true });
    expect((await providerStatuses()).find((p) => p.id === 'siteorigin')).not.toHaveProperty('keysProblem');
    expect((await providerStatuses()).filter((p) => p.id === 'openai' || p.id === 'anthropic').map((p) => p.configured)).toEqual([
      false,
      false
    ]);
    expect((await localEndpoint()).apiKey).toBeNull();
    expect(await credentialProtection(env.userData)).toMatchObject({ on: true, available: true, problem: expect.stringMatching(/locked/) });
    // One message names every locked file, so they are all removed in one go (#3998).
    const problem = (await credentialProtection(env.userData)).problem ?? '';
    for (const f of [
      'api-keys.json',
      'remote-credentials.json',
      'hosting-credentials.json',
      'web-server-credentials.json',
      'source-secrets.json'
    ])
      expect(problem).toContain(f);

    keys.locked = false;
    expect(await readAll()).toEqual(ALL);
    expect((await providerStatuses()).find((p) => p.id === 'openai')).not.toHaveProperty('keysProblem');
  });

  it('are not unlocked while protection is off, until the author turns it on', async () => {
    const keys = fakeKeys();
    useCredentialKeys(keys);
    await saveAll();
    await setCredentialProtection(env.userData, true);
    rmSync(at(PROTECTION_MARKER));
    keys.asked = 0;
    await expect(getKey('anthropic')).rejects.toThrow(/Turn it on there/);
    await expect(setKey('anthropic', KEY)).rejects.toThrow(/locked/);
    expect((await credentialProtection(env.userData)).problem).toMatch(/Turn it on there/);
    expect(keys.asked).toBe(0);
    // Asked for off, it is off already: still no key.
    await setCredentialProtection(env.userData, false);
    expect(keys.asked).toBe(0);
    await setCredentialProtection(env.userData, true);
    expect(await readAll()).toEqual(ALL);
  });

  it('keep keys that cannot be read off the disk from being saved over', async () => {
    useCredentialKeys(fakeKeys());
    // A folder where the file belongs: there, but no file to read.
    mkdirSync(at('api-keys.json'));
    await expect(setKey('anthropic', KEY)).rejects.toThrow('Your API keys could not be read.');
    expect((await providerStatuses()).find((p) => p.id === 'anthropic')!.keysProblem).toBe('Your API keys could not be read.');
  });
});

describe('an automated launch', () => {
  it('uses no key: plain files work, encrypted ones stay as they are, and the setting cannot be changed', async () => {
    useCredentialKeys(fakeKeys());
    await saveAll();
    const plain = raw();
    await setCredentialProtection(env.userData, true);
    // One a crash left plain, which a launch with keys would encrypt.
    writeFileSync(at('remote-credentials.json'), plain['remote-credentials.json']!);
    const before = raw();
    useCredentialKeys(null);
    await expect(getKey('anthropic')).rejects.toThrow(/automated launch never uses/);
    await expect(setCredentialProtection(env.userData, false)).rejects.toThrow(/automated launch/);
    await expect(writeCredentialFile(at('api-keys.json'), '{}')).rejects.toBeInstanceOf(CredentialsLockedError);
    await resumeCredentialProtection(env.userData);
    expect(raw()).toEqual(before);
    expect(await credentialProtection(env.userData)).toEqual({ on: true, available: false, problem: null });

    rmSync(at(PROTECTION_MARKER));
    for (const f of FILES) rmSync(at(f));
    await saveAll();
    expect(await readAll()).toEqual(ALL);
    for (const s of SECRETS) expect(allRaw()).toContain(s);
  });
});

describe('the system’s keys through Electron', () => {
  /** Electron's safeStorage as it behaves: the key is had on the first ask, from the real keychain or its stand-in, and kept. */
  function electronParts(platform: NodeJS.Platform, tag = 'v10') {
    const switches = new Set([MOCK_KEYCHAIN]);
    const log: string[] = [];
    let from: string | null = null;
    let ready = false;
    const ask = () => (from ??= switches.has(MOCK_KEYCHAIN) ? 'stand-in' : 'real');
    return {
      log,
      switches,
      from: () => from,
      parts: {
        platform,
        ready: async () => {
          log.push('ready');
          ready = true;
        },
        commandLine: {
          hasSwitch: (n: string) => switches.has(n),
          removeSwitch: (n: string) => void switches.delete(n),
          appendSwitch: (n: string) => void switches.add(n)
        },
        safeStorage: {
          isAsyncEncryptionAvailable: async () => {
            if (!ready) return false;
            ask();
            return true;
          },
          encryptStringAsync: async (text: string) => {
            ask();
            return Buffer.from(tag + text);
          },
          decryptStringAsync: async (data: Buffer) => {
            ask();
            return { shouldReEncrypt: false, result: data.subarray(3).toString() };
          }
        }
      }
    };
  }

  it('asks nothing until a key is used, then asks the real keychain, and keeps Chromium’s own storage off it', async () => {
    const e = electronParts('darwin');
    const keys = osCredentialKeys(e.parts);
    expect(e.from()).toBeNull();
    expect(e.log).toEqual([]);
    const data = await keys.encrypt('hello');
    expect(e.from()).toBe('real');
    expect(e.switches.has(MOCK_KEYCHAIN)).toBe(true);
    expect(await keys.decrypt(data)).toBe('hello');
    expect(e.log).toEqual(['ready']);
  });

  it('refuses Chromium’s built-in key, which it falls back to on a Linux desktop without a keyring', async () => {
    const without = osCredentialKeys(electronParts('linux').parts);
    await expect(without.encrypt('hello')).rejects.toBeInstanceOf(NoKeyringError);
    useCredentialKeys(without);
    await saveAll();
    await expect(setCredentialProtection(env.userData, true)).rejects.toThrow(/^Nothing was changed: no keyring answered/);
    expect(await readAll()).toEqual(ALL);
    const kept = osCredentialKeys(electronParts('linux', 'v11').parts);
    expect(await kept.decrypt(await kept.encrypt('hello'))).toBe('hello');
  });
});

it('keeps the file names that never leave a project, encrypted or not', async () => {
  useCredentialKeys(fakeKeys());
  await saveAll();
  await setCredentialProtection(env.userData, true);
  expect(Object.keys(raw()).every(isPrivateFileName)).toBe(true);
  expect(await readCredentialFile(at('none.json'))).toBeNull();
});
