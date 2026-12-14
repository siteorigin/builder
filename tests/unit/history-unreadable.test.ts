/**
 * Opening a project while History's file can't be read just then (#6424): denied, failing, emptied or moved away for a
 * moment. One there but unreadable stops the opening (the app opens it read-only instead), one moved away keeps every
 * step it may name for the session and is never written over once it is back, so every step undoes again.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { entryDocPath } from '../../src/main/project/documents';
import { HistoryUnavailableError, ProjectSession } from '../../src/main/project/session';
import { HISTORY_RETURNED, HISTORY_UNREADABLE } from '../../src/main/project/session-shared';

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
const restores: Array<() => void> = [];
afterEach(async () => {
  for (const restore of restores.splice(0)) restore();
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

/** A closed project whose only copy of a deleted draft's text is the Undo step that deleted it. */
async function project(): Promise<{ dir: string; list: string; blobs: () => string[] }> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'so-history-unreadable-')));
  dirs.push(root);
  const dir = join(root, 'site');
  const state = applyOperations(createStarterState('blank', 'Cafe', false), [{ type: 'collection.create', collectionId: 'posts' }]).state;
  await (await ProjectSession.create(dir, state)).close();
  const s = await open(dir);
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
  expect(s.historyInfo().undoLabel).toBe('Delete Island picnic');
  await close(s);
  expect(existsSync(join(dir, entryDocPath('posts', DRAFT)))).toBe(false);
  const blobDir = join(dir, '.siteorigin', 'history', 'blobs');
  return { dir, list: join(dir, '.siteorigin', 'history', 'history.json'), blobs: () => readdirSync(blobDir).sort() };
}

/** Undo brings the deleted draft back with its text. */
async function undoesTheDelete(s: ProjectSession) {
  expect(s.historyInfo().undoLabel).toBe('Delete Island picnic');
  const undone = await s.undo();
  expect(undone).toMatchObject({ ok: true });
  expect(s.state.collections.posts?.entries[DRAFT]?.excerpt).toBe(TEXT);
}

type Outage = 'denied' | 'failing' | 'emptied' | 'removed';
/** Makes History's file unusable the given way, and returns what puts it back as it was. */
function lose(list: string, how: Outage): () => void {
  const kept = readFileSync(list);
  const aside = `${list}.aside`;
  if (how === 'denied') chmodSync(list, 0o200);
  else if (how === 'emptied') writeFileSync(list, '');
  else {
    renameSync(list, aside);
    // Every read fails, as on a disk error: a folder where the file was is read only as an error other than its absence.
    if (how === 'failing') mkdirSync(list);
  }
  let done = false;
  const restore = () => {
    if (done) return;
    done = true;
    if (how === 'denied') chmodSync(list, 0o644);
    else if (how === 'emptied') writeFileSync(list, kept);
    else {
      rmSync(list, { recursive: true, force: true });
      renameSync(aside, list);
    }
    expect(readFileSync(list).equals(kept)).toBe(true);
  };
  restores.push(restore);
  return restore;
}

// Root reads a file whatever its mode says.
const rootUser = process.getuid?.() === 0 || process.platform === 'win32';

describe('opening while History can’t be read', () => {
  it.each<Outage>(['denied', 'failing', 'emptied'])('refuses to open a project whose list is there but unreadable (%s)', async (how) => {
    if (how === 'denied' && rootUser) return;
    const { dir, list, blobs } = await project();
    const stored = blobs();
    const restore = lose(list, how);
    const opening = ProjectSession.open(dir, 'this-window');
    await expect(opening).rejects.toBeInstanceOf(HistoryUnavailableError);
    await expect(opening).rejects.toThrow(HISTORY_UNREADABLE);
    // Nothing was collected or written over, and its lock was let go: it opens once the list is back.
    expect(blobs()).toEqual(stored);
    restore();
    await undoesTheDelete(await open(dir));
  });

  it('keeps every step a list moved away may name until it is back', async () => {
    const { dir, list, blobs } = await project();
    const stored = blobs();
    const restore = lose(list, 'removed');
    let s = await open(dir);
    // Nothing tells a list moved away from one that was never written.
    expect(s.historyInfo().entries).toEqual([]);
    expect([...s.recoveryNotes, ...s.openNotes]).toEqual([]);
    await s.collectGarbage();
    // Nor is space freed from History meanwhile.
    const blocked = 'Space can’t be freed from History until the project is opened again.';
    expect((await s.storageInfo()).blocked).toBe(blocked);
    expect(await s.reclaimStorage('any')).toEqual({ ok: false, message: blocked });
    await close(s);
    expect(blobs()).toEqual(expect.arrayContaining(stored));
    restore();
    s = await open(dir);
    expect(s.openNotes).toEqual([]);
    await undoesTheDelete(s);
  });

  it.each([false, true])('never saves over a list put back while the project is open (written meanwhile: %s)', async (wrote) => {
    const { dir, list } = await project();
    const restore = lose(list, 'removed');
    const s = await open(dir);
    const edit = (entryId: string, title: string) =>
      s.apply(
        { operations: [{ type: 'entry.create', collectionId: 'posts', entryId, title, publishedAt: '2026-06-02', draft: true }] },
        { label: `New ${title}` }
      );
    // History begun again where there was none, written, then the list put back over it.
    if (wrote) expect((await edit('en_before1', 'Before')).ok).toBe(true);
    restore();
    const kept = readFileSync(list, 'utf8');
    const refused = await edit('en_after1', 'After');
    expect(refused).toMatchObject({ ok: false, error: { code: 'CONFLICT', message: HISTORY_RETURNED } });
    expect(s.state.collections.posts?.entries.en_after1).toBeUndefined();
    // Nor does anything else that writes History.
    if (wrote) expect((await s.undo()).ok).toBe(false);
    await s.collectGarbage();
    expect(readFileSync(list, 'utf8')).toBe(kept);
    await close(s);
    expect(readFileSync(list, 'utf8')).toBe(kept);
    const again = await open(dir);
    await undoesTheDelete(again);
  });

  it('collects as before once History is read again', async () => {
    const { dir, list, blobs } = await project();
    const restore = lose(list, 'removed');
    await close(await open(dir));
    restore();
    const s = await open(dir);
    // An unused version written now goes at the next sweep, as History is the session's own again.
    const loose = 'f'.repeat(64);
    writeFileSync(join(dir, '.siteorigin', 'history', 'blobs', `${loose}.json`), JSON.stringify('unused'));
    await s.collectGarbage();
    expect(blobs()).not.toContain(`${loose}.json`);
    await undoesTheDelete(s);
  });
});
