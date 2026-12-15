/**
 * Opening a project while History's file reads as an earlier, valid list (#6532): a sync that has not caught up yet, or
 * one read of the file that returns its older bytes. What the current list's steps need is never collected while the
 * earlier one is there: the project opens read-only (HistoryUnavailableError), so no change is made that the current
 * list doesn't know of, and every step undoes again once it is back.
 */
import { promises as fsp, mkdirSync, readdirSync, readFileSync, realpathSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { entryDocPath } from '../../src/main/project/documents';
import { SAVED_DOCUMENTS_FILE } from '../../src/main/project/saved-documents';
import { HistoryUnavailableError, ProjectSession } from '../../src/main/project/session';
import { HISTORY_BEHIND } from '../../src/main/project/session-shared';

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const DRAFT = 'en_picnic1';
const TEXT = 'Picnic at the inlet with 71 hand-painted boats';

async function open(dir: string): Promise<ProjectSession> {
  const s = await ProjectSession.open(dir, 'this-window');
  sessions.push(s);
  return s;
}
async function close(s: ProjectSession) {
  sessions.splice(sessions.indexOf(s), 1);
  await s.close();
}

/**
 * A closed project whose only copy of a deleted draft's text is the Undo step that deleted it, with History's file as it
 * was saved before the draft was made.
 */
async function project(): Promise<{ dir: string; list: string; earlier: Buffer; current: Buffer; blobs: () => string[] }> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'so-history-stale-')));
  dirs.push(root);
  const dir = join(root, 'site');
  const state = applyOperations(createStarterState('blank', 'Cafe', false), [{ type: 'collection.create', collectionId: 'posts' }]).state;
  await (await ProjectSession.create(dir, state)).close();
  const list = join(dir, '.siteorigin', 'history', 'history.json');
  let s = await open(dir);
  const first = await s.apply(
    {
      operations: [
        { type: 'entry.create', collectionId: 'posts', entryId: 'en_welcome1', title: 'Welcome', publishedAt: '2026-05-01', draft: false }
      ]
    },
    { label: 'New post' }
  );
  expect(first.ok).toBe(true);
  await close(s);
  const earlier = readFileSync(list);
  s = await open(dir);
  const made = await s.apply(
    {
      operations: [
        { type: 'entry.create', collectionId: 'posts', entryId: DRAFT, title: 'Island picnic', publishedAt: '2026-06-01', draft: true },
        { type: 'entry.update', collectionId: 'posts', entryId: DRAFT, excerpt: TEXT }
      ]
    },
    { label: 'New post' }
  );
  expect(made.ok).toBe(true);
  const removed = await s.apply(
    { operations: [{ type: 'entry.remove', collectionId: 'posts', entryId: DRAFT }] },
    { label: 'Delete Island picnic' }
  );
  expect(removed.ok).toBe(true);
  await close(s);
  const current = readFileSync(list);
  expect(current.equals(earlier)).toBe(false);
  const blobDir = join(dir, '.siteorigin', 'history', 'blobs');
  return { dir, list, earlier, current, blobs: () => readdirSync(blobDir).sort() };
}

/** Undo brings the deleted draft back with its text. */
async function undoesTheDelete(s: ProjectSession) {
  expect(s.historyInfo().undoLabel).toBe('Delete Island picnic');
  const undone = await s.undo();
  expect(undone).toMatchObject({ ok: true });
  expect(s.state.collections.posts?.entries[DRAFT]?.excerpt).toBe(TEXT);
}

/** An opening that finds the earlier list is refused, saying so: the app opens the project read-only instead. */
async function openEarlier(dir: string) {
  const opening = ProjectSession.open(dir, 'this-window');
  await expect(opening).rejects.toBeInstanceOf(HistoryUnavailableError);
  await expect(opening).rejects.toThrow(HISTORY_BEHIND);
}

const recordOf = (dir: string) => readFileSync(join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE), 'utf8');

describe('opening while History reads as an earlier list', () => {
  it('keeps what the current list needs when only the opening read returns the earlier bytes', async () => {
    const { dir, list, earlier, current, blobs } = await project();
    const stored = blobs();
    const read = fsp.readFile.bind(fsp) as (...a: unknown[]) => Promise<unknown>;
    let served = false;
    vi.spyOn(fsp, 'readFile').mockImplementation(((path: unknown, ...rest: unknown[]) => {
      if (!served && path === list) {
        served = true;
        return Promise.resolve(rest[0] ? earlier.toString('utf8') : earlier);
      }
      return read(path, ...rest);
    }) as typeof fsp.readFile);
    await openEarlier(dir);
    expect(served).toBe(true);
    vi.restoreAllMocks();
    expect(readFileSync(list).equals(current)).toBe(true);
    expect(blobs()).toEqual(expect.arrayContaining(stored));
    await undoesTheDelete(await open(dir));
  });

  it('keeps what the current list needs over openings that find the earlier file, until it is back', async () => {
    const { dir, list, earlier, current, blobs } = await project();
    const stored = blobs();
    const record = recordOf(dir);
    writeFileSync(list, earlier);
    await openEarlier(dir);
    // A second opening before the sync catches up tells the list is behind as surely as the first.
    await openEarlier(dir);
    expect(blobs()).toEqual(expect.arrayContaining(stored));
    expect(recordOf(dir)).toBe(record);
    expect(readFileSync(list).equals(earlier)).toBe(true);
    writeFileSync(list, current);
    const s = await open(dir);
    expect(s.openNotes).toEqual([]);
    await undoesTheDelete(s);
  });

  it('tells an earlier list though a damaged one is kept aside', async () => {
    const { dir, list, earlier, current } = await project();
    const recovery = join(dir, '.siteorigin', 'recovery');
    mkdirSync(recovery, { recursive: true });
    writeFileSync(join(recovery, 'history-damaged-1-abcdef.json'), '{');
    writeFileSync(list, earlier);
    await openEarlier(dir);
    writeFileSync(list, current);
    await undoesTheDelete(await open(dir));
  });

  it('tells an earlier list from one that recorded a change made outside the app since', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'so-history-stale-')));
    dirs.push(root);
    const dir = join(root, 'site');
    // A draft the project was made with: no step of History names it.
    const state = applyOperations(createStarterState('blank', 'Cafe', false), [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: DRAFT, title: 'Island picnic', publishedAt: '2026-06-01', draft: true },
      { type: 'entry.update', collectionId: 'posts', entryId: DRAFT, excerpt: TEXT }
    ]).state;
    await (await ProjectSession.create(dir, state)).close();
    const list = join(dir, '.siteorigin', 'history', 'history.json');
    let s = await open(dir);
    const welcome = {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_welcome1',
      title: 'Welcome',
      publishedAt: '2026-05-01'
    } as const;
    expect((await s.apply({ operations: [welcome] }, { label: 'New post' })).ok).toBe(true);
    await close(s);
    const earlier = readFileSync(list);
    s = await open(dir);
    // Deleted in another app while the project is open: History takes it as a step of its own.
    rmSync(join(dir, entryDocPath('posts', DRAFT)));
    expect(await s.reloadChanged([entryDocPath('posts', DRAFT)])).toEqual({ ok: true });
    expect(s.historyInfo().undoLabel).toBe('External change');
    await close(s);
    const current = readFileSync(list);
    writeFileSync(list, earlier);
    await openEarlier(dir);
    writeFileSync(list, current);
    s = await open(dir);
    expect(s.historyInfo().undoLabel).toBe('External change');
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.collections.posts?.entries[DRAFT]?.excerpt).toBe(TEXT);
  });

  it('collects as before once the current list is read', async () => {
    const { dir, list, earlier, current, blobs } = await project();
    writeFileSync(list, earlier);
    await openEarlier(dir);
    writeFileSync(list, current);
    const s = await open(dir);
    expect(s.openNotes).toEqual([]);
    const loose = 'f'.repeat(64);
    writeFileSync(join(dir, '.siteorigin', 'history', 'blobs', `${loose}.json`), JSON.stringify('unused'));
    await s.collectGarbage();
    expect(blobs()).not.toContain(`${loose}.json`);
    await undoesTheDelete(s);
  });
});
