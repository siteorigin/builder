/**
 * An archive's pictures read for an import in the import reader's process, not the main process (#4283): opened, its
 * password checked, and each picture written to a private folder a picture at a time, read back and removed there,
 * behaving as reading it in place did, and ended when it is closed, stopped, stuck or gone.
 */
import { existsSync, mkdirSync, mkdtempSync, promises, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { identifyImport } from '../../src/main/import-kind';
import { readDuplicator } from '../../src/main/posts-import/duplicator-read';
import { readWpressBackup } from '../../src/main/posts-import/wpress-backup';
import { archiveStamp } from '../../src/main/posts-import/files';
import {
  createArchivePictures,
  isArchiveOrigin,
  type ArchiveOrigin,
  type PictureHandle,
  type PictureReply,
  type PictureRequest
} from '../../src/main/posts-import/picture-client';
import type { ParsedSource } from '../../src/main/posts-import/source';
import { duplicatorDaf } from './duplicator-fixture';
import { encryptedPackage, siteFiles, wpress } from './fixtures/wpress';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'posts-import-picture-client-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const state = createStarterState('business', 'Riverside Bakery', false);
const pages = Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));
const PASSWORD = 'Rye-sentinel-pässword✓';

// The utility process's port, as Electron gives it: the worker listens on it as soon as it loads. Its answers go to
// the reader started last, as each archive's pictures have a reader of their own.
let deliver!: (ev: { data: PictureRequest }) => void;
let answer: (m: PictureReply) => void = () => undefined;
(process as unknown as { parentPort: unknown }).parentPort = {
  on: (_: 'message', cb: (ev: { data: PictureRequest }) => void) => void (deliver = cb),
  postMessage: (m: PictureReply) => answer(m)
};
await import('../../src/main/posts-import/worker');

/** The import reader as the client starts it: worker.ts, in this process, ended by `kill`. */
function startWorker(): { spawn: () => PictureHandle; sent: PictureRequest[]; killed: () => number } {
  const sent: PictureRequest[] = [];
  let killed = 0;
  const spawn = (): PictureHandle => {
    const listeners: Record<string, Array<(m?: PictureReply) => void>> = {};
    const emit = (e: string, m?: PictureReply) => (listeners[e] ?? []).forEach((l) => l(m));
    let alive = true;
    answer = (m) => alive && emit('message', m);
    return {
      postMessage: (m) => {
        sent.push(m);
        if (alive) setTimeout(() => deliver({ data: structuredClone(m) }));
      },
      on: (e: string, l: (m: never) => void) => void (listeners[e] ??= []).push(l as (m?: PictureReply) => void),
      kill: () => {
        alive = false;
        ++killed;
        setTimeout(() => emit('exit'));
        return true;
      }
    } as PictureHandle;
  };
  return { spawn, sent, killed: () => killed };
}

/** Where reviews are kept, and the client makes its private folders for pictures. */
const ROOT = join(scratch, 'post-reviews');
/** The private folders the client has made for pictures and not yet removed. */
const stagings = () => (existsSync(ROOT) ? readdirSync(ROOT) : []);

/** The bytes of each picture a backup holds. */
const PICTURES = { '2019/03/loaf.jpg': Buffer.from('loaf'), '2019/03/snow.jpg': Buffer.from('snow') };

let made = 0;
/**
 * An All-in-One WP Migration backup of `pictures`, compressed (#3708) and encrypted with `password` (#3709) when said,
 * read as the review reads it.
 */
async function wpressSource(pictures: Record<string, Buffer>, compression?: 'gzip' | 'bzip2', password?: string) {
  const file = join(scratch, `site-${++made}.wpress`);
  const over = {
    ...(password ? encryptedPackage(password) : {}),
    ...(compression ? { Compression: { Enabled: true, Type: compression } } : {})
  };
  writeFileSync(
    file,
    wpress(siteFiles(pictures, {}, over), { ...(password ? { password } : {}), ...(compression ? { compression, chunk: 1000 } : {}) })
  );
  const stamp = archiveStamp(statSync(file, { bigint: true }));
  const r = await readWpressBackup(
    file,
    pages,
    undefined,
    undefined,
    true,
    undefined,
    undefined,
    undefined,
    stamp,
    undefined,
    undefined,
    password
  );
  if ('sites' in r) throw new Error('read for its sites');
  return { file, source: r as ParsedSource };
}

describe('an archive’s pictures read in the import reader (#4283)', () => {
  it('reads each picture of a backup a picture at a time, as reading it in place does, and leaves nothing behind', async () => {
    const before = stagings();
    const { source } = await wpressSource(PICTURES, 'bzip2');
    const worker = startWorker();
    const reader = await createArchivePictures(worker.spawn).open(source.pictures as ArchiveOrigin, undefined, ROOT);
    // Opened in the reader, not here.
    expect(worker.sent[0]).toMatchObject({ open: { origin: { kind: 'wpress', compression: 'bzip2' } } });
    const made = stagings().filter((n) => !before.includes(n));
    expect(made).toHaveLength(1);
    const staging = join(ROOT, made[0]);
    try {
      for (const m of source.media.filter((x) => x.path)) {
        const bytes = PICTURES[m.path!.slice('uploads/'.length) as keyof typeof PICTURES];
        expect(await reader.read(m.path!, m.stamp, 1024)).toEqual({ bytes, name: m.path!.split('/').pop() });
        // Read back and removed before the next is asked for: never more than one picture there.
        expect(readdirSync(staging)).toEqual([]);
      }
      const m = source.media.find((x) => x.path)!;
      // Only the member the review found where it found it, and no more of it than is allowed: said as before, and
      // nothing left behind for a picture refused.
      await expect(reader.read('uploads/2019/03/other.jpg', m.stamp, 1024)).rejects.toThrow(
        'it is not the picture the review found in the backup.'
      );
      await expect(reader.read(m.path!, m.stamp, 2)).rejects.toThrow('it is larger than 0 MB.');
      expect(readdirSync(staging)).toEqual([]);
      // A refusal leaves the reader reading.
      expect((await reader.read(m.path!, m.stamp, 1024)).bytes.length).toBe(4);
    } finally {
      await reader.close();
    }
    // Closed: its reader ended and its folder gone by the time closing settles.
    expect(worker.killed()).toBe(1);
    expect(existsSync(staging)).toBe(false);
    await expect(reader.read(m0(source), undefined, 1024)).rejects.toThrow('the pictures were closed.');
  });

  it('says a backup changed after the review, or opened with the wrong password, as opening it in place does', async () => {
    const { file, source } = await wpressSource(PICTURES);
    writeFileSync(file, wpress(siteFiles({ '2019/03/loaf.jpg': Buffer.from('LOAF') })));
    const worker = startWorker();
    await expect(createArchivePictures(worker.spawn).open(source.pictures as ArchiveOrigin, undefined, ROOT)).rejects.toThrow(
      'the backup changed after the review.'
    );
    // Its reader is ended with it.
    expect(worker.killed()).toBe(1);

    // An encrypted DupArchive's password checked in the reader (its SHA-512 crypt), refused as before.
    const daf = join(scratch, `${++made}-riverside_archive.daf`);
    const LOAF = Buffer.from('loaf-picture-bytes');
    writeFileSync(
      daf,
      duplicatorDaf(
        { pictures: { 'wp-content/uploads/2026/03/loaf.jpg': LOAF }, layout: 'foldered', perTable: true },
        { password: PASSWORD }
      )
    );
    const kind = await identifyImport(daf);
    if (kind.kind !== 'wordpress' || !kind.backup) throw new Error('not a backup');
    const read = await readDuplicator(
      daf,
      pages,
      undefined,
      undefined,
      true,
      undefined,
      undefined,
      undefined,
      kind.backup.stamp,
      undefined,
      PASSWORD
    );
    if ('sites' in read) throw new Error('read for its sites');
    const origin = read.pictures as ArchiveOrigin;
    const pictures = createArchivePictures(startWorker().spawn);
    await expect(pictures.open(origin, 'wrong', ROOT)).rejects.toThrow('That password isn’t the one the backup was protected with.');
    await expect(pictures.open(origin, undefined, ROOT)).rejects.toThrow('the backup’s password is no longer known. Choose Import… again.');
    const reader = await pictures.open(origin, PASSWORD, ROOT);
    try {
      const loaf = read.media.find((m) => m.path === 'wp-content/uploads/2026/03/loaf.jpg')!;
      expect(await reader.read(loaf.path!, loaf.stamp, 1024)).toEqual({ bytes: LOAF, name: 'loaf.jpg' });
    } finally {
      await reader.close();
    }
  });

  it('reads an encrypted backup’s pictures with its password alone', async () => {
    const { source } = await wpressSource(PICTURES, 'gzip', PASSWORD);
    const pictures = createArchivePictures(startWorker().spawn);
    const wrong = await pictures.open(source.pictures as ArchiveOrigin, 'not it', ROOT);
    const m = source.media.find((x) => x.path)!;
    try {
      await expect(wrong.read(m.path!, m.stamp, 1000)).rejects.toThrow('it is damaged in the backup.');
    } finally {
      await wrong.close();
    }
    const reader = await pictures.open(source.pictures as ArchiveOrigin, PASSWORD, ROOT);
    try {
      const bytes = PICTURES[m.path!.slice('uploads/'.length) as keyof typeof PICTURES];
      expect(await reader.read(m.path!, m.stamp, 1000)).toEqual({ bytes, name: m.path!.split('/').pop() });
    } finally {
      await reader.close();
    }
  });
});

const m0 = (s: ParsedSource) => s.media.find((m) => m.path)!.path!;

describe('the archive pictures client (#4283)', () => {
  const ORIGIN: ArchiveOrigin = {
    kind: 'wpress',
    place: 'the backup',
    file: '/x/site.wpress',
    stamp: 's',
    compression: null,
    encrypted: false
  };

  it('takes a ZIP file’s and a backup’s pictures, never a folder’s, which is read where it is', () => {
    expect(isArchiveOrigin(ORIGIN)).toBe(true);
    expect(isArchiveOrigin({ kind: 'zip', place: 'the ZIP file', file: '/x/a.zip', stamp: 's', prefix: '' })).toBe(true);
    expect(isArchiveOrigin({ kind: 'zip', place: 'the backup', file: '/x/a.daf', stamp: 's', prefix: '', encrypted: true })).toBe(true);
    expect(isArchiveOrigin({ kind: 'folder', place: 'the chosen folder', root: '/x', realRoot: '/x' })).toBe(false);
  });

  /** A reader that answers as `reply` says, or not at all. */
  function fake(reply: (m: PictureRequest, w: { send: (r: unknown) => void; exit: () => void; staging?: string }) => void) {
    const state = { killed: 0, staging: '' };
    const spawn = (): PictureHandle => {
      const listeners: Record<string, Array<(x: unknown) => void>> = {};
      const emit = (e: string, x?: unknown) => (listeners[e] ?? []).forEach((l) => l(x));
      return {
        postMessage: (m) => {
          if ('open' in m) state.staging = m.open.staging;
          setTimeout(() => reply(m, { send: (r) => emit('message', r), exit: () => emit('exit', 1), staging: state.staging }));
        },
        on: (e: string, l: (x: never) => void) => void (listeners[e] ??= []).push(l as (x: unknown) => void),
        kill: () => (state.killed++, setTimeout(() => emit('exit', 0)), true)
      } as PictureHandle;
    };
    return { spawn, state };
  }

  it('ends a reader that doesn’t answer in time, however alive it is, and reads nothing more from it', async () => {
    const stuck = fake((m, w) => 'open' in m && w.send({ id: m.id, ok: true }));
    const reader = await createArchivePictures(stuck.spawn, { requestMs: 30 }).open(ORIGIN, undefined, ROOT);
    await expect(reader.read('uploads/a.jpg', '1:1:', 10)).rejects.toThrow(
      'reading the backup took more than 0 seconds, so it was stopped.'
    );
    expect(stuck.state.killed).toBe(1);
    await vi.waitFor(() => expect(existsSync(stuck.state.staging)).toBe(false));
    await expect(reader.read('uploads/a.jpg', '1:1:', 10)).rejects.toThrow('took more than');

    // Each request has its time of its own: several in a row, each in time, are read.
    const steady = fake((m, w) => {
      if ('open' in m) return w.send({ id: m.id, ok: true });
      setTimeout(() => {
        writeFileSync(join(w.staging!, String(m.read.n)), 'abc');
        w.send({ id: m.id, ok: true, name: 'a.jpg' });
      }, 20);
    });
    const slow = await createArchivePictures(steady.spawn, { requestMs: 200 }).open(ORIGIN, undefined, ROOT);
    try {
      for (let i = 0; i < 4; i++)
        expect(await slow.read('uploads/a.jpg', '1:1:', 10)).toEqual({ bytes: Buffer.from('abc'), name: 'a.jpg' });
    } finally {
      await slow.close();
    }
  });

  it('removes what a refused read left, and stops reading once a picture read back can’t be removed', async () => {
    const { spawn, state } = fake((m, w) => {
      if ('open' in m) return w.send({ id: m.id, ok: true });
      const at = join(w.staging!, String(m.read.n));
      if (m.read.path === 'uploads/part.jpg') {
        // Part of it written, then refused.
        writeFileSync(at, 'ab');
        return w.send({ id: m.id, ok: false, error: 'it is damaged in the backup.' });
      }
      // Something that can't be removed as a file is: a folder holding one.
      mkdirSync(at);
      writeFileSync(join(at, 'x'), 'x');
      w.send({ id: m.id, ok: true, name: 'a.jpg' });
    });
    const reader = await createArchivePictures(spawn).open(ORIGIN, undefined, ROOT);
    await expect(reader.read('uploads/part.jpg', undefined, 10)).rejects.toThrow('it is damaged in the backup.');
    expect(readdirSync(state.staging)).toEqual([]);
    await expect(reader.read('uploads/a.jpg', undefined, 10)).rejects.toThrow('the backup could not be read.');
    expect(state.killed).toBe(1);
    await expect(reader.read('uploads/b.jpg', undefined, 10)).rejects.toThrow(
      'the backup could not be read: a picture read from it could not be removed.'
    );
    await vi.waitFor(() => expect(existsSync(state.staging)).toBe(false));
  });

  it('keeps reading when a picture read back is held a moment before it can be removed', async () => {
    const { spawn, state } = fake((m, w) => {
      if ('open' in m) return w.send({ id: m.id, ok: true });
      writeFileSync(join(w.staging!, String(m.read.n)), 'abc');
      w.send({ id: m.id, ok: true, name: 'a.jpg' });
    });
    const reader = await createArchivePictures(spawn).open(ORIGIN, undefined, ROOT);
    const busy = Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' });
    const unlink = vi.spyOn(promises, 'unlink').mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
    try {
      expect(await reader.read('uploads/a.jpg', undefined, 10)).toEqual({ bytes: Buffer.from('abc'), name: 'a.jpg' });
      expect(unlink).toHaveBeenCalledTimes(3);
      expect(readdirSync(state.staging)).toEqual([]);
      expect(await reader.read('uploads/a.jpg', undefined, 10)).toEqual({ bytes: Buffer.from('abc'), name: 'a.jpg' });
    } finally {
      unlink.mockRestore();
      await reader.close();
    }
  });

  it('takes nothing read back once the import is stopped', async () => {
    let pictures!: ReturnType<typeof createArchivePictures>;
    const { spawn } = fake((m, w) => {
      if ('open' in m) return w.send({ id: m.id, ok: true });
      writeFileSync(join(w.staging!, String(m.read.n)), 'abc');
      w.send({ id: m.id, ok: true, name: 'a.jpg' });
      // Stopped as the answer arrives, before what it wrote is read back.
      queueMicrotask(() => pictures.stop());
    });
    pictures = createArchivePictures(spawn);
    const reader = await pictures.open(ORIGIN, undefined, ROOT);
    await expect(reader.read('uploads/a.jpg', undefined, 10)).rejects.toThrow('the import was stopped.');
  });

  it('refuses what a reader says it wrote unless it is a plain name and no more than was asked for', async () => {
    const { spawn } = fake((m, w) => {
      if ('open' in m) return w.send({ id: m.id, ok: true });
      writeFileSync(join(w.staging!, String(m.read.n)), 'abcdef');
      w.send({ id: m.id, ok: true, name: m.read.path === 'uploads/bad.jpg' ? '../bad.jpg' : 'a.jpg' });
    });
    const reader = await createArchivePictures(spawn).open(ORIGIN, undefined, ROOT);
    try {
      await expect(reader.read('uploads/bad.jpg', undefined, 10)).rejects.toThrow('the backup could not be read.');
      await expect(reader.read('uploads/a.jpg', undefined, 3)).rejects.toThrow('the backup could not be read.');
      expect(await reader.read('uploads/a.jpg', undefined, 10)).toEqual({ bytes: Buffer.from('abcdef'), name: 'a.jpg' });
    } finally {
      await reader.close();
    }
  });

  it('rejects what was asked when the reader stops, or the project no longer wants it, and every read after', async () => {
    const gone = fake((m, w) => ('open' in m ? w.send({ id: m.id, ok: true }) : w.exit()));
    const reader = await createArchivePictures(gone.spawn).open(ORIGIN, undefined, ROOT);
    await expect(reader.read('uploads/a.jpg', undefined, 10)).rejects.toThrow('the backup stopped being read: it may be damaged.');
    await expect(reader.read('uploads/a.jpg', undefined, 10)).rejects.toThrow('stopped being read');
    expect(gone.state.killed).toBe(1);

    const silent = fake((m, w) => 'open' in m && w.send({ id: m.id, ok: true }));
    const pictures = createArchivePictures(silent.spawn, { requestMs: 60_000 });
    const opened = await pictures.open(ORIGIN, undefined, ROOT);
    const reading = opened.read('uploads/a.jpg', undefined, 10);
    // Opening one stopped too: it never answers.
    const opening = createArchivePictures(fake(() => undefined).spawn);
    const late = opening.open(ORIGIN, undefined, ROOT);
    await new Promise((r) => setTimeout(r, 10));
    pictures.stop();
    opening.stop();
    await expect(reading).rejects.toThrow('the import was stopped.');
    await expect(late).rejects.toThrow('the import was stopped.');
    expect(silent.state.killed).toBe(1);
    await vi.waitFor(() => expect(existsSync(silent.state.staging)).toBe(false));
  });

  it('asks one picture at a time, in order, however many are asked for together', async () => {
    let busy = 0;
    let most = 0;
    const order: string[] = [];
    const { spawn } = fake((m, w) => {
      if ('open' in m) return w.send({ id: m.id, ok: true });
      most = Math.max(most, ++busy);
      order.push(m.read.path);
      setTimeout(() => {
        busy--;
        if (m.read.path.endsWith('b.jpg')) return w.send({ id: m.id, ok: false, error: 'it is damaged in the backup.' });
        writeFileSync(join(w.staging!, String(m.read.n)), m.read.path);
        w.send({ id: m.id, ok: true, name: m.read.path.split('/').pop() });
      }, 5);
    });
    const reader = await createArchivePictures(spawn).open(ORIGIN, undefined, ROOT);
    try {
      const got = await Promise.allSettled(['uploads/a.jpg', 'uploads/b.jpg', 'uploads/c.jpg'].map((p) => reader.read(p, undefined, 100)));
      expect(got.map((g) => (g.status === 'fulfilled' ? g.value.bytes.toString() : (g.reason as Error).message))).toEqual([
        'uploads/a.jpg',
        'it is damaged in the backup.',
        'uploads/c.jpg'
      ]);
      expect(order).toEqual(['uploads/a.jpg', 'uploads/b.jpg', 'uploads/c.jpg']);
      expect(most).toBe(1);
    } finally {
      await reader.close();
    }
  });
});
