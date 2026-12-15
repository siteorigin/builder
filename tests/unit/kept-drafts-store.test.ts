/**
 * Drafts typed in the editor and not yet in their project, kept in the app's data folder (#3839): a store opened again
 * over the same folder (the app restarted after it was killed) finds what was kept, each project's copy apart from
 * every other's, the newest version of each draft only, and nothing that was dropped, even when an older write of it
 * arrives after the drop.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fsp, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KeptDraftStore, keptDraftsKey, readDraft, type KeptProject } from '../../src/main/kept-drafts';

let root: string;
const project: KeptProject = { dir: '/projects/acme', projectId: 'p_1' };
const draft = (id: string, seq: number, text = `words ${seq}`, at = Date.now()) => ({ id, kind: 'canvas-text', seq, at, data: { text } });
const texts = async (store: KeptDraftStore, p = project) =>
  (await store.list(p)).map((d) => `${d.id}:${(d.data as { text: string }).text}`);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kept-drafts-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

/** The project's file fails to be read, as a disk or a permission briefly withheld does, until `restore` is called. */
const failReads = (call: 'readFile' | 'stat' = 'readFile', times = Infinity) => {
  const file = join(root, `${keptDraftsKey(project)}.json`);
  const real = fsp[call].bind(fsp) as (...a: unknown[]) => Promise<unknown>;
  let failing = true;
  const spy = vi.spyOn(fsp, call).mockImplementation(((path: unknown, ...rest: unknown[]) => {
    if (failing && String(path) === file && times-- > 0) return Promise.reject(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }));
    return real(path, ...rest);
  }) as never);
  return { restore: () => void (failing = false), spy };
};

describe('kept drafts on this computer', () => {
  it('keeps a draft where a store opened again finds it, as the app restarted after a crash does', async () => {
    const store = new KeptDraftStore(root);
    expect(await store.put(project, draft('e1', 1, 'Hello'))).toBe(true);
    expect(await store.put(project, draft('e1', 2, 'Hello there'))).toBe(true);
    const again = new KeptDraftStore(root);
    expect(await texts(again)).toEqual(['e1:Hello there']);
    // Private to this computer's user, and named by no folder of the project's.
    const files = readdirSync(root);
    expect(files).toEqual([`${keptDraftsKey(project)}.json`]);
    expect(files[0]).toMatch(/^[0-9a-f]{40}\.json$/);
    // Windows keeps no such mode: the data folder's own permissions apply there.
    if (process.platform !== 'win32') expect(statSync(join(root, files[0])).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(root, files[0]), 'utf8')).toContain('Hello there');
  });

  it('never lets an older version replace a newer one', async () => {
    const store = new KeptDraftStore(root);
    await store.put(project, draft('e1', 3, 'newest'));
    expect(await store.put(project, draft('e1', 2, 'older'))).toBe(false);
    expect(await store.put(project, draft('e1', 3, 'same version'))).toBe(false);
    expect(await texts(new KeptDraftStore(root))).toEqual(['e1:newest']);
  });

  it('drops a draft up to the version named, keeping one typed again since, and removes the file once none is left', async () => {
    const store = new KeptDraftStore(root);
    await store.put(project, draft('e1', 1, 'first'));
    await store.put(project, draft('e1', 2, 'typed again'));
    await store.drop(project, 'e1', 1);
    expect(await texts(store)).toEqual(['e1:typed again']);
    expect(await texts(new KeptDraftStore(root))).toEqual(['e1:typed again']);
    await store.drop(project, 'e1', 2);
    expect(await texts(new KeptDraftStore(root))).toEqual([]);
    expect(readdirSync(root)).toEqual([]);
  });

  it('drops nothing of a draft dropped before any version of it was kept', async () => {
    const store = new KeptDraftStore(root);
    await store.drop(project, 'e1', 0);
    expect(await store.put(project, draft('e1', 1, 'first'))).toBe(true);
    expect(await texts(new KeptDraftStore(root))).toEqual(['e1:first']);
  });

  it('never brings back a draft dropped, when an older write of it arrives after the drop', async () => {
    const store = new KeptDraftStore(root);
    await store.put(project, draft('e1', 1));
    await store.drop(project, 'e1', 2);
    expect(await store.put(project, draft('e1', 2, 'late'))).toBe(false);
    expect(await texts(store)).toEqual([]);
    // A newer version still counts: the same draft put back and typed again.
    expect(await store.put(project, draft('e1', 3, 'put back'))).toBe(true);
    expect(await texts(store)).toEqual(['e1:put back']);
  });

  it('keeps each working copy apart: another folder with the same project, or another project in the same folder', async () => {
    const store = new KeptDraftStore(root);
    const copy = { dir: '/projects/acme copy', projectId: 'p_1' };
    const other = { dir: '/projects/acme', projectId: 'p_2' };
    await store.put(project, draft('e1', 1, 'mine'));
    await store.put(copy, draft('e2', 1, 'the copy'));
    await store.put(other, draft('e3', 1, 'another project'));
    const again = new KeptDraftStore(root);
    expect(await texts(again, project)).toEqual(['e1:mine']);
    expect(await texts(again, copy)).toEqual(['e2:the copy']);
    expect(await texts(again, other)).toEqual(['e3:another project']);
    expect(readdirSync(root)).toHaveLength(3);
  });

  it('counts a put or a drop as under way from the moment it is asked for, until its write has finished', async () => {
    const store = new KeptDraftStore(root);
    // Asked for before its project's file has even been read: closing or quitting waits for it.
    const putting = store.put(project, draft('e1', 1, 'last words'));
    expect(store.busy).toBe(true);
    let drained = false;
    const draining = store.settled().then(() => (drained = true));
    await Promise.resolve();
    expect(drained).toBe(false);
    await draining;
    expect(await putting).toBe(true);
    expect(store.busy).toBe(false);
    expect(await texts(new KeptDraftStore(root))).toEqual(['e1:last words']);

    const dropping = store.drop(project, 'e1');
    expect(store.busy).toBe(true);
    await store.settled();
    expect(store.busy).toBe(false);
    expect(readdirSync(root)).toEqual([]);
    await dropping;
  });

  it('writes changes made at once one at a time, the last state last', async () => {
    const store = new KeptDraftStore(root);
    await Promise.all([1, 2, 3, 4, 5].map((n) => store.put(project, draft(`e${n}`, 1, `t${n}`, n))));
    const dropping = store.drop(project, 'e3');
    await store.settled();
    expect(store.busy).toBe(false);
    expect(await texts(new KeptDraftStore(root))).toEqual(['e1:t1', 'e2:t2', 'e4:t4', 'e5:t5']);
    await dropping;
  });

  it('keeps only so many drafts a project, the oldest going first, and none too large in UTF-8', async () => {
    const store = new KeptDraftStore(root, { drafts: 2, bytes: 100 });
    await store.put(project, draft('a', 1, 'a', 1));
    await store.put(project, draft('b', 1, 'b', 2));
    await store.put(project, draft('c', 1, 'c', 3));
    expect(await texts(store)).toEqual(['b:b', 'c:c']);
    expect(await store.put(project, draft('d', 1, 'x'.repeat(200), 4))).toBe(false);
    // Fifty characters fit; fifty that take two bytes each do not.
    expect(await store.put(project, draft('e', 1, 'e'.repeat(50), 5))).toBe(true);
    expect(await store.put(project, draft('f', 1, 'é'.repeat(50), 6))).toBe(false);
    expect(await texts(new KeptDraftStore(root, { drafts: 2, bytes: 100 }))).toEqual(['c:c', `e:${'e'.repeat(50)}`]);
  });

  it('counts a file that is not one of its own as nothing kept', async () => {
    writeFileSync(join(root, `${keptDraftsKey(project)}.json`), '{"dir": "/projects/acme", "projectId": "p_1", "drafts": [{"id": "x"');
    expect(await texts(new KeptDraftStore(root))).toEqual([]);
    writeFileSync(
      join(root, `${keptDraftsKey(project)}.json`),
      JSON.stringify({ dir: '/elsewhere', projectId: 'p_1', drafts: [draft('e1', 1)] })
    );
    expect(await texts(new KeptDraftStore(root))).toEqual([]);
    expect(existsSync(root)).toBe(true);
  });

  it('reads no file larger than every draft a project keeps', async () => {
    const limits = { drafts: 1, bytes: 100 };
    const file = join(root, `${keptDraftsKey(project)}.json`);
    writeFileSync(
      file,
      JSON.stringify({ dir: project.dir, projectId: project.projectId, drafts: [draft('e1', 1, 'kept')], pad: 'x'.repeat(70 * 1024) })
    );
    expect(await texts(new KeptDraftStore(root, limits))).toEqual([]);
    writeFileSync(file, JSON.stringify({ dir: project.dir, projectId: project.projectId, drafts: [draft('e1', 1, 'kept')] }));
    expect(await texts(new KeptDraftStore(root, limits))).toEqual(['e1:kept']);
  });

  it('takes only drafts of the shape it keeps', () => {
    expect(readDraft(draft('e1', 1))).not.toBeNull();
    expect(readDraft({ ...draft('e1', 1), id: '../x' })).toBeNull();
    expect(readDraft({ ...draft('e1', 1), kind: 'Canvas Text' })).toBeNull();
    expect(readDraft({ ...draft('e1', 1), seq: -1 })).toBeNull();
    expect(readDraft({ ...draft('e1', 1), seq: 1.5 })).toBeNull();
    expect(readDraft({ ...draft('e1', 1), data: undefined })).toBeNull();
    expect(readDraft(null)).toBeNull();
  });

  describe('when its file returns while the project is open (#6551)', () => {
    const heading = draft('heading', 3, 'Reef trip 578 — 日本語 🌊', 1);
    const file = () => join(root, `${keptDraftsKey(project)}.json`);
    /** The project's file as the editor kept it before it was stopped, moved aside. */
    const keptAside = async () => {
      await new KeptDraftStore(root).put(project, heading);
      const text = readFileSync(file(), 'utf8');
      rmSync(file());
      return text;
    };

    for (const [opened, placeholder] of [
      ['missing', null],
      ['an empty placeholder', '']
    ] as const) {
      it(`keeps the returned drafts when another is typed, after opening with the file ${opened}`, async () => {
        const text = await keptAside();
        if (placeholder !== null) writeFileSync(file(), placeholder);
        const store = new KeptDraftStore(root);
        expect(await texts(store)).toEqual([]);
        writeFileSync(file(), text);
        expect(await store.put(project, draft('text', 1, 'Take the last ferry 237.', 2))).toBe(true);
        expect(await texts(new KeptDraftStore(root))).toEqual(['heading:Reef trip 578 — 日本語 🌊', 'text:Take the last ferry 237.']);
        // Once the other draft is committed, the returned one is still there to put back.
        await store.drop(project, 'text', 1);
        expect(await texts(new KeptDraftStore(root))).toEqual(['heading:Reef trip 578 — 日本語 🌊']);
        expect(await texts(store)).toEqual(['heading:Reef trip 578 — 日本語 🌊']);
      });
    }

    it('takes a returned draft out of the file when it is dropped', async () => {
      const text = await keptAside();
      const store = new KeptDraftStore(root);
      expect(await texts(store)).toEqual([]);
      writeFileSync(file(), text);
      await store.drop(project, 'heading', 3);
      expect(await texts(new KeptDraftStore(root))).toEqual([]);
    });

    it('never brings back a draft dropped before its file returned', async () => {
      const text = await keptAside();
      const store = new KeptDraftStore(root);
      expect(await texts(store)).toEqual([]);
      await store.drop(project, 'heading', 5);
      writeFileSync(file(), text);
      expect(await store.put(project, draft('text', 1, 'other', 2))).toBe(true);
      expect(await texts(new KeptDraftStore(root))).toEqual(['text:other']);
    });

    it('keeps the returned drafts when the file comes back while another is being written', async () => {
      const text = await keptAside();
      const store = new KeptDraftStore(root);
      expect(await texts(store)).toEqual([]);
      // The file returns after the write has read it and before its new file takes the path.
      const real = fsp.open.bind(fsp) as (...a: unknown[]) => Promise<unknown>;
      let returned = false;
      vi.spyOn(fsp, 'open').mockImplementation(((path: unknown, ...rest: unknown[]) => {
        if (!returned && String(path).startsWith(root) && String(path).endsWith('.tmp')) {
          returned = true;
          writeFileSync(file(), text);
        }
        return real(path, ...rest);
      }) as never);
      expect(await store.put(project, draft('text', 1, 'Take the last ferry 237.', 2))).toBe(true);
      expect(returned).toBe(true);
      expect(await texts(new KeptDraftStore(root))).toEqual(['heading:Reef trip 578 — 日本語 🌊', 'text:Take the last ferry 237.']);
    });

    it('takes a draft out of the file when it returns while a drop of it finds nothing to write', async () => {
      const text = await keptAside();
      const store = new KeptDraftStore(root);
      expect(await texts(store)).toEqual([]);
      // The file returns once the drop's write has found it missing.
      const real = fsp.stat.bind(fsp) as (...a: unknown[]) => Promise<unknown>;
      let looks = 0;
      vi.spyOn(fsp, 'stat').mockImplementation((async (path: unknown, ...rest: unknown[]) => {
        try {
          return await real(path, ...rest);
        } finally {
          if (String(path) === file() && ++looks === 2) writeFileSync(file(), text);
        }
      }) as never);
      await store.drop(project, 'heading', 3);
      expect(looks).toBeGreaterThan(2);
      expect(await texts(new KeptDraftStore(root))).toEqual([]);
    });

    it('remembers drops asked for while a write is under way until the file has them', async () => {
      const store = new KeptDraftStore(root);
      expect(await store.put(project, draft('x', 1, 'x', 1))).toBe(true);
      const real = fsp.open.bind(fsp) as (...a: unknown[]) => Promise<unknown>;
      let dropping: Promise<unknown> | null = null;
      vi.spyOn(fsp, 'open').mockImplementation(((path: unknown, ...rest: unknown[]) => {
        if (!dropping && String(path).startsWith(root) && String(path).endsWith('.tmp'))
          dropping = Promise.all([store.drop(project, 'x', 1), ...Array.from({ length: 300 }, (_, n) => store.drop(project, `o${n}`, 1))]);
        return real(path, ...rest);
      }) as never);
      expect(await store.put(project, draft('y', 1, 'y', 2))).toBe(true);
      await dropping;
      await store.settled();
      expect(await texts(new KeptDraftStore(root))).toEqual(['y:y']);
    });

    it('never brings back from the file a draft the limit let go, when the write that let it go failed', async () => {
      const limits = { drafts: 1, bytes: 100 };
      const store = new KeptDraftStore(root, limits);
      expect(await store.put(project, draft('a', 1, 'a', 1))).toBe(true);
      const fault = failReads();
      expect(await store.put(project, draft('b', 1, 'b', 2))).toBe(false);
      fault.restore();
      await store.drop(project, 'b', 1);
      expect(await texts(new KeptDraftStore(root, limits))).toEqual([]);
    });

    it('writes nothing over a returned file it cannot read', async () => {
      const text = await keptAside();
      const store = new KeptDraftStore(root);
      expect(await texts(store)).toEqual([]);
      writeFileSync(file(), text);
      const fault = failReads();
      expect(await store.put(project, draft('text', 1, 'other', 2))).toBe(false);
      expect(readFileSync(file(), 'utf8')).toBe(text);
      fault.restore();
      expect(await store.put(project, draft('text', 2, 'other', 2))).toBe(true);
      expect(await texts(new KeptDraftStore(root))).toEqual(['heading:Reef trip 578 — 日本語 🌊', 'text:other']);
    });
  });

  describe('when its file cannot be read for a moment (#6495)', () => {
    const kept = async () => {
      await new KeptDraftStore(root).put(project, draft('heading', 3, 'Reef trip 578 — 日本語 🌊', 1));
      return readFileSync(join(root, `${keptDraftsKey(project)}.json`), 'utf8');
    };

    for (const call of ['readFile', 'stat'] as const) {
      it(`keeps the drafts it could not read when another is typed once the ${call} works again`, async () => {
        await kept();
        const fault = failReads(call);
        const store = new KeptDraftStore(root);
        expect(await texts(store)).toEqual([]);
        fault.restore();
        expect(await store.put(project, draft('text', 1, 'Take the last ferry 237.', 2))).toBe(true);
        expect(await texts(new KeptDraftStore(root))).toEqual(['heading:Reef trip 578 — 日本語 🌊', 'text:Take the last ferry 237.']);
      });
    }

    it('writes nothing over the file while it still cannot be read, and keeps both once it can', async () => {
      const before = await kept();
      const file = join(root, `${keptDraftsKey(project)}.json`);
      const fault = failReads();
      const store = new KeptDraftStore(root);
      expect(await texts(store)).toEqual([]);
      expect(await store.put(project, draft('text', 1, 'Take the last ferry 237.', 2))).toBe(false);
      // Dropping the only draft it knows of removes no file it could not read.
      await store.drop(project, 'text', 1);
      expect(readFileSync(file, 'utf8')).toBe(before);
      fault.restore();
      expect(await store.put(project, draft('text', 2, 'Take the last ferry 237.', 2))).toBe(true);
      expect(await texts(store)).toEqual(['heading:Reef trip 578 — 日本語 🌊', 'text:Take the last ferry 237.']);
      expect(await texts(new KeptDraftStore(root))).toEqual(['heading:Reef trip 578 — 日本語 🌊', 'text:Take the last ferry 237.']);
    });

    it('offers the drafts again on the next listing once the file can be read', async () => {
      await kept();
      const fault = failReads();
      const store = new KeptDraftStore(root);
      expect(await texts(store)).toEqual([]);
      fault.restore();
      expect(await texts(store)).toEqual(['heading:Reef trip 578 — 日本語 🌊']);
    });

    it('offers the drafts at once when a single read fails', async () => {
      await kept();
      failReads('readFile', 1);
      expect(await texts(new KeptDraftStore(root))).toEqual(['heading:Reef trip 578 — 日本語 🌊']);
    });

    it('never brings back a draft dropped while its file could not be read', async () => {
      await kept();
      const fault = failReads();
      const store = new KeptDraftStore(root);
      await store.drop(project, 'heading', 3);
      fault.restore();
      expect(await store.put(project, draft('text', 1, 'other', 2))).toBe(true);
      expect(await texts(new KeptDraftStore(root))).toEqual(['text:other']);
    });

    it('takes a draft dropped while its file could not be read out of the file once it can be, without another change', async () => {
      await kept();
      await new KeptDraftStore(root).put(project, draft('text', 1, 'Take the last ferry 237.', 2));
      const fault = failReads();
      const store = new KeptDraftStore(root);
      await store.drop(project, 'heading', 3);
      fault.restore();
      // Quitting while the file is read again waits for the drop to reach it.
      const listing = store.list(project);
      expect(store.busy).toBe(true);
      await store.settled();
      expect(await texts(new KeptDraftStore(root))).toEqual(['text:Take the last ferry 237.']);
      expect((await listing).map((d) => d.id)).toEqual(['text']);
    });

    it('never brings back a draft dropped while its file could not be read, after many other drops', async () => {
      await kept();
      const fault = failReads();
      const store = new KeptDraftStore(root);
      await store.drop(project, 'heading', 3);
      for (let n = 0; n < 300; n++) await store.drop(project, `other${n}`, 1);
      fault.restore();
      await store.list(project);
      await store.settled();
      expect(await texts(new KeptDraftStore(root))).toEqual([]);
    });

    it('tries again to take a dropped draft out of the file when the drop is asked for again', async () => {
      await kept();
      const fault = failReads();
      const store = new KeptDraftStore(root);
      await store.drop(project, 'heading', 3);
      fault.restore();
      const rm = vi.spyOn(fsp, 'rm').mockRejectedValueOnce(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }));
      expect(await texts(store)).toEqual([]);
      await store.settled();
      expect(readdirSync(root)).toHaveLength(1);
      await store.drop(project, 'heading', 3);
      expect(rm).toHaveBeenCalledTimes(2);
      expect(readdirSync(root)).toEqual([]);
    });

    it('keeps a newer version on disk than the one dropped while its file could not be read', async () => {
      await new KeptDraftStore(root).put(project, draft('heading', 9, 'newest', 1));
      const fault = failReads();
      const store = new KeptDraftStore(root);
      expect(await store.put(project, draft('heading', 2, 'stale', 2))).toBe(false);
      await store.drop(project, 'heading', 2);
      fault.restore();
      expect(await texts(store)).toEqual(['heading:newest']);
      await store.settled();
      expect(await texts(new KeptDraftStore(root))).toEqual(['heading:newest']);
    });
  });
});

describe('kept drafts of a project whose folder moved (#6531)', () => {
  const moved: KeptProject = { dir: '/projects/delivered/acme', projectId: 'p_1' };

  it('follow it to its new folder, where a store opened again finds them, and leave nothing in the old one', async () => {
    await new KeptDraftStore(root).put(project, draft('heading', 3, 'Reef trip 578 — 日本語 🌊'));
    const store = new KeptDraftStore(root);
    expect(await store.move(project, moved)).toEqual({ moved: ['heading'], behind: false });
    expect(await texts(store, moved)).toEqual(['heading:Reef trip 578 — 日本語 🌊']);
    expect(await texts(store)).toEqual([]);
    await store.settled();
    expect(readdirSync(root)).toEqual([`${keptDraftsKey(moved)}.json`]);
    expect(await texts(new KeptDraftStore(root), moved)).toEqual(['heading:Reef trip 578 — 日本語 🌊']);
    // And back again, as a folder moved back to its old place is.
    expect(await store.move(moved, project)).toEqual({ moved: ['heading'], behind: false });
    expect(await texts(new KeptDraftStore(root))).toEqual(['heading:Reef trip 578 — 日本語 🌊']);
  });

  it('leave a draft the new folder has a version of, or dropped, in each folder as it is, and move the rest', async () => {
    const store = new KeptDraftStore(root);
    await store.put(project, draft('heading', 5, 'old place', 1));
    await store.put(project, draft('intro', 1, 'intro', 2));
    await store.put(project, draft('footer', 1, 'footer', 3));
    await store.put(project, draft('aside', 3, 'aside here', 4));
    await store.put(moved, draft('heading', 3, 'new place', 5));
    await store.put(moved, draft('aside', 3, 'aside there', 6));
    await store.drop(moved, 'footer', 1);
    // Its own version of the heading is older: the newer one left behind is said.
    expect(await store.move(project, moved)).toEqual({ moved: ['intro'], behind: true });
    expect(await texts(store, moved)).toEqual(['intro:intro', 'heading:new place', 'aside:aside there']);
    expect(await texts(store)).toEqual(['heading:old place', 'footer:footer', 'aside:aside here']);
  });

  it('never move to another project, or when there is nothing to move', async () => {
    const store = new KeptDraftStore(root);
    await store.put(project, draft('heading', 1));
    expect(await store.move(project, { ...moved, projectId: 'p_2' })).toEqual({ moved: [], behind: false });
    expect(await store.move(project, project)).toEqual({ moved: [], behind: false });
    expect(await store.move(moved, project)).toEqual({ moved: [], behind: false });
    expect(await texts(store)).toEqual(['heading:words 1']);
  });

  it('stay where they were when the new folder’s file cannot be written', async () => {
    await new KeptDraftStore(root).put(project, draft('heading', 1));
    const store = new KeptDraftStore(root);
    const rename = vi.spyOn(fsp, 'rename').mockRejectedValue(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    await expect(store.move(project, moved)).rejects.toThrow('EACCES');
    rename.mockRestore();
    expect(await texts(store, moved)).toEqual([]);
    expect(await texts(store)).toEqual(['heading:words 1']);
    await store.settled();
    expect(await texts(new KeptDraftStore(root))).toEqual(['heading:words 1']);
    expect(await texts(new KeptDraftStore(root), moved)).toEqual([]);
  });

  it('stay only where they were when they cannot be taken out of the old folder’s file', async () => {
    await new KeptDraftStore(root).put(project, draft('heading', 1));
    const store = new KeptDraftStore(root);
    const rm = vi.spyOn(fsp, 'rm').mockRejectedValueOnce(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }));
    await expect(store.move(project, moved)).rejects.toThrow('EBUSY');
    rm.mockRestore();
    await store.settled();
    expect(await texts(store)).toEqual(['heading:words 1']);
    expect(await texts(store, moved)).toEqual([]);
    expect(await texts(new KeptDraftStore(root))).toEqual(['heading:words 1']);
    expect(await texts(new KeptDraftStore(root), moved)).toEqual([]);
  });

  it('move back only those named, as a move undone does, leaving the new folder’s own', async () => {
    const store = new KeptDraftStore(root);
    await store.put(project, draft('heading', 1, 'moved', 1));
    await store.put(moved, draft('intro', 1, 'its own', 2));
    const { moved: ids } = await store.move(project, moved);
    expect(ids).toEqual(['heading']);
    // A drop of an older version in the old folder doesn't hold it back.
    await store.drop(project, 'heading', 0);
    expect(await store.move(moved, project, ids)).toEqual({ moved: ['heading'], behind: false });
    expect(await texts(store)).toEqual(['heading:moved']);
    expect(await texts(store, moved)).toEqual(['intro:its own']);
  });

  it('move nothing, and push nothing out, when together they would be more than one project keeps', async () => {
    const store = new KeptDraftStore(root, { drafts: 2, bytes: 1024 });
    await store.put(project, draft('heading', 1, 'a', 1));
    await store.put(project, draft('intro', 1, 'b', 2));
    await store.put(moved, draft('footer', 1, 'c', 3));
    await expect(store.move(project, moved)).rejects.toThrow();
    expect(await texts(store)).toEqual(['heading:a', 'intro:b']);
    expect(await texts(store, moved)).toEqual(['footer:c']);
  });
});
