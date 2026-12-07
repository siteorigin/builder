/**
 * The external media hosts' credential file (#4643): one file in the app's data folder, mode 0600, holding each
 * project's connections for that project in that folder alone; what the editor is told never holds a secret; a damaged
 * file is never written over; and changes made at once all land.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMediaHostStore, MEDIA_HOST_CREDENTIALS_FILE, type MediaHostPlace } from '../../src/main/media-hosts/store';
import { isPrivateFileName } from '../../src/main/project/private-files';

let dir: string;
const file = () => join(dir, MEDIA_HOST_CREDENTIALS_FILE);
const owner = { projectId: 'p1', dir: '/sites/one' };
const SECRET = 'wJalrXUtnFEMI-K7MDENG-bPxRfiCYEXAMPLEKEY';
const s3: MediaHostPlace = {
  provider: 's3',
  label: 'media',
  publicBaseUrl: 'https://cdn.example.com/',
  endpoint: 'https://s3.example.com',
  region: 'us-east-1',
  bucket: 'media',
  addressing: 'path'
};
const bunny: MediaHostPlace = {
  provider: 'bunny',
  label: 'zone',
  publicBaseUrl: null,
  zone: 'zone',
  storageHost: 'ny.storage.bunnycdn.com'
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'so-media-hosts-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('media host credential store', () => {
  it('keeps a connection in a 0600 file, and tells the editor where it is, never how it signs in', async () => {
    const store = createMediaHostStore(file);
    const saved = await store.save(owner, s3, { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: SECRET });
    expect(saved).toEqual({ id: expect.stringMatching(/^mh_[0-9a-f]{24}$/), ...s3 });
    expect(JSON.stringify(saved)).not.toContain(SECRET);
    expect(JSON.stringify(saved)).not.toContain('AKIDEXAMPLE');
    expect(JSON.stringify(await store.list(owner))).not.toMatch(/AKIDEXAMPLE|wJalr/);
    expect(readFileSync(file(), 'utf8')).toContain(SECRET);
    if (process.platform !== 'win32') expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(await store.access(saved.id, owner)).toEqual({
      connection: saved,
      secret: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: SECRET }
    });
    expect(await store.values()).toEqual([SECRET]);
    expect(isPrivateFileName(MEDIA_HOST_CREDENTIALS_FILE)).toBe(true);
    expect(isPrivateFileName('media-host-credentials (1).json')).toBe(true);
  });

  it('gives a project’s connections to that project in that folder alone', async () => {
    const store = createMediaHostStore(file);
    const saved = await store.save(owner, bunny, { password: 'zone-password' });
    // A copy of the project made in another folder, and another project in the same one, see none.
    for (const other of [
      { ...owner, dir: '/sites/copy' },
      { ...owner, projectId: 'p2' }
    ]) {
      expect(await store.list(other)).toEqual([]);
      expect(await store.access(saved.id, other)).toBeNull();
      expect(await store.forget(saved.id, other)).toBe(false);
    }
    expect(await store.list(owner)).toHaveLength(1);
    expect(await store.forget(saved.id, owner)).toBe(true);
    expect(await store.list(owner)).toEqual([]);
    expect(await store.values()).toEqual([]);
  });

  it('keeps one connection per bucket or zone, replaced in place when it is connected again', async () => {
    const store = createMediaHostStore(file);
    const first = await store.save(owner, bunny, { password: 'old' });
    const again = await store.save(owner, { ...bunny, publicBaseUrl: 'https://zone.b-cdn.net/' }, { password: 'new' });
    expect(again.id).toBe(first.id);
    expect(await store.list(owner)).toEqual([again]);
    expect(await store.values()).toEqual(['new']);
  });

  it('lands every change made at once', async () => {
    const store = createMediaHostStore(file);
    await Promise.all(
      Array.from({ length: 8 }, (_, i) => store.save(owner, { ...bunny, label: `z${i}`, zone: `z${i}` }, { password: `pw${i}` }))
    );
    expect((await store.list(owner)).map((c) => c.label).sort()).toEqual(['z0', 'z1', 'z2', 'z3', 'z4', 'z5', 'z6', 'z7']);
  });

  it('never writes over a damaged file', async () => {
    writeFileSync(file(), '{"connections":[{"id":"nope"}]}');
    const store = createMediaHostStore(file);
    await expect(store.save(owner, bunny, { password: 'pw' })).rejects.toThrow(/damaged/);
    await expect(store.list(owner)).rejects.toThrow(/damaged/);
    expect(readFileSync(file(), 'utf8')).toBe('{"connections":[{"id":"nope"}]}');
  });

  it('refuses a secret of the wrong kind or with a line break, before anything is written', async () => {
    const store = createMediaHostStore(file);
    await expect(store.save(owner, bunny, { accessKeyId: 'a', secretAccessKey: 'b' })).rejects.toThrow();
    await expect(store.save(owner, s3, { password: 'pw' })).rejects.toThrow();
    await expect(store.save(owner, bunny, { password: 'a\nb' })).rejects.toThrow();
    await expect(
      store.save(owner, { ...s3, endpoint: 'http://s3.example.com' }, { accessKeyId: 'a', secretAccessKey: 'b' })
    ).rejects.toThrow();
    expect(() => statSync(file())).toThrow();
  });
});
