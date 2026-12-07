/**
 * Drafts typed in the editor and not yet in their project, kept in the app's data folder (#3839): a store opened again
 * over the same folder (the app restarted after it was killed) finds what was kept, each project's copy apart from
 * every other's, the newest version of each draft only, and nothing that was dropped, even when an older write of it
 * arrives after the drop.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
  rmSync(root, { recursive: true, force: true });
});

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
});
