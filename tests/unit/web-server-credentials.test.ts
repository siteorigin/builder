/**
 * The passwords and keys the app signs in to the author's own web servers with (#2659): a 0600 file in the app's data
 * folder, each kept for one target of one project in one folder at one server account and folder, given out for
 * exactly that, every value searched for in what is published, and the file kept out of projects like the app's other
 * credential files.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createWebServerCredentialStore,
  WEB_SERVER_CREDENTIALS_FILE,
  webServerCredentialOk
} from '../../src/main/hosting/web-server-credentials';
import { isCredentialFile } from '../../src/main/project/private-files';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const store = () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-web-server-credentials-'));
  dirs.push(dir);
  const file = join(dir, WEB_SERVER_CREDENTIALS_FILE);
  return { file, creds: createWebServerCredentialStore(() => file) };
};

const A = `hb_${'a'.repeat(24)}`;
const B = `hb_${'b'.repeat(24)}`;
const owner = { projectId: 'p1', dir: '/projects/bookshop', account: 'sftp://books@ftp.example.com:22', folder: 'public_html' };

describe('web server credentials', () => {
  it('keeps a password in a file only the user can read, and gives it out only for the very target it was kept for', async () => {
    const { file, creds } = store();
    await creds.set(A, owner, { password: 'correct horse battery staple' });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await creds.resolve(A, owner)).toEqual({ password: 'correct horse battery staple' });
    // A copy of the project in another folder, another server account or another folder on it gets none.
    expect(await creds.resolve(A, { ...owner, dir: '/projects/copy' })).toBeNull();
    expect(await creds.resolve(A, { ...owner, account: 'sftp://books@ftp.example.com:2222' })).toBeNull();
    expect(await creds.resolve(A, { ...owner, folder: 'public_html/new' })).toBeNull();
    expect(await creds.resolve(A, { ...owner, projectId: 'p2' })).toBeNull();
    expect(await creds.resolve(B, owner)).toBeNull();
  });

  it('keeps a private key and its passphrase, lists every value for the leak checks, and forgets only its own', async () => {
    const { creds } = store();
    const line = 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ';
    const key = `-----BEGIN OPENSSH PRIVATE KEY-----\n${line}\n-----END OPENSSH PRIVATE KEY-----\n`;
    await creds.set(A, owner, { privateKey: key, passphrase: 'open sesame' });
    await creds.set(B, { ...owner, folder: 'public_html/new' }, { password: 'hunter2hunter2' });
    expect(await creds.resolve(A, owner)).toEqual({ privateKey: key, passphrase: 'open sesame' });
    // Each line of the key's body too, for a page holding one line of it; never its armour.
    expect((await creds.values()).sort()).toEqual([key, line, 'hunter2hunter2', 'open sesame'].sort());
    // A copy elsewhere can't let go of the original's.
    await creds.forget(A, { projectId: 'p1', dir: '/projects/copy' });
    expect(await creds.resolve(A, owner)).not.toBeNull();
    await creds.forget(A, owner);
    expect(await creds.resolve(A, owner)).toBeNull();
    expect(await creds.values()).toEqual(['hunter2hunter2']);
  });

  it('refuses a password of more than one line, a passphrase without a key, and leaves a damaged file as it is', async () => {
    const { file, creds } = store();
    expect(webServerCredentialOk({ password: 'two\r\nUSER root' })).toBe(false);
    expect(webServerCredentialOk({ passphrase: 'lonely' })).toBe(false);
    expect(webServerCredentialOk({})).toBe(false);
    expect(webServerCredentialOk({ password: 'nul\0byte' })).toBe(false);
    await expect(creds.set(A, owner, { password: 'two\nlines' })).rejects.toThrow();
    writeFileSync(file, '{"not":"ours"}');
    await expect(creds.values()).rejects.toThrow('damaged');
    await expect(creds.set(A, owner, { password: 'fine' })).rejects.toThrow('damaged');
    expect(readFileSync(file, 'utf8')).toBe('{"not":"ours"}');
  });

  it('writes two changes at once without losing either', async () => {
    const { creds } = store();
    await Promise.all([creds.set(A, owner, { password: 'first-password' }), creds.set(B, owner, { password: 'second-password' })]);
    expect(await creds.resolve(A, owner)).toEqual({ password: 'first-password' });
    expect(await creds.resolve(B, owner)).toEqual({ password: 'second-password' });
  });

  it('is one of the app’s credential files, kept out of projects with its copies', () => {
    expect(isCredentialFile(WEB_SERVER_CREDENTIALS_FILE)).toBe(true);
    expect(isCredentialFile('web-server-credentials (1).json')).toBe(true);
    expect(isCredentialFile('.web-server-credentials.json.swp')).toBe(true);
    expect(isCredentialFile('Web-Server-Credentials.JSON')).toBe(true);
  });
});
