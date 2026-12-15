/**
 * Opening a project while History's file can't be read just then (#6424): denied, failing, emptied or moved away for a
 * moment. Nothing History's steps need is collected, opening says History could not be read, and a list that is only
 * unreadable is never written over, so every step undoes again once the list is back.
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
import { SCHEMA_VERSION } from '@shared/types';
import { applyOperations } from '@pipeline/apply';
import { entryDocPath } from '../../src/main/project/documents';
import { ProjectSession } from '../../src/main/project/session';
import { HISTORY_UNREADABLE } from '../../src/main/project/session-shared';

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
  it.each<Outage>(['denied', 'failing', 'emptied', 'removed'])('keeps every step for when the list is back (%s)', async (how) => {
    if (how === 'denied' && rootUser) return;
    const { dir, list, blobs } = await project();
    const stored = blobs();
    const restore = lose(list, how);
    let s = await open(dir);
    // Shown as an empty History, and said, unless nothing tells a list moved away from one never written.
    expect(s.historyInfo().entries).toEqual([]);
    const notes = [...s.recoveryNotes, ...s.openNotes];
    if (how === 'removed') expect(notes).toEqual([]);
    else expect(notes).toEqual([HISTORY_UNREADABLE]);
    await s.collectGarbage();
    await close(s);
    // Nothing the steps name was collected, and the list is as it was.
    expect(blobs()).toEqual(expect.arrayContaining(stored));
    restore();
    s = await open(dir);
    expect(s.openNotes).toEqual([]);
    await undoesTheDelete(s);
  });

  it.each<Outage>(['denied', 'failing'])(
    'never writes over a list it could not read, and keeps what changed meanwhile undoable while open (%s)',
    async (how) => {
      if (how === 'denied' && rootUser) return;
      const { dir, list, blobs } = await project();
      const stored = blobs();
      const restore = lose(list, how);
      let s = await open(dir);
      const made = await s.apply(
        {
          operations: [
            {
              type: 'entry.create',
              collectionId: 'posts',
              entryId: 'en_meanwhile1',
              title: 'Meanwhile',
              publishedAt: '2026-06-02',
              draft: true
            }
          ]
        },
        { label: 'New post' }
      );
      expect(made.ok).toBe(true);
      expect(s.historyInfo().undoLabel).toBe('New post');
      expect((await s.undo()).ok).toBe(true);
      expect(s.state.collections.posts?.entries.en_meanwhile1).toBeUndefined();
      expect((await s.redo()).ok).toBe(true);
      expect(s.state.collections.posts?.entries.en_meanwhile1?.title).toBe('Meanwhile');
      // Its revision is recorded on its own.
      expect(JSON.parse(readFileSync(join(dir, '.siteorigin', 'state.json'), 'utf8')).revision).toBe(s.revision);
      // Nor is space freed from it.
      expect((await s.storageInfo()).blocked).toBe(HISTORY_UNREADABLE);
      expect(await s.reclaimStorage('any')).toEqual({ ok: false, message: HISTORY_UNREADABLE });
      await s.collectGarbage();
      await close(s);
      expect(blobs()).toEqual(expect.arrayContaining(stored));
      restore();
      s = await open(dir);
      // The post made meanwhile is the site's; the list's own steps are back.
      expect(s.state.collections.posts?.entries.en_meanwhile1?.title).toBe('Meanwhile');
      await undoesTheDelete(s);
    }
  );

  it('never installs History from a save journaled while it could not be read', async () => {
    const { dir, list } = await project();
    const kept = readFileSync(list, 'utf8');
    // A save cut short in a session that could not read History, which is readable again by the reopening that finishes it.
    const history = { schemaVersion: SCHEMA_VERSION, entries: [], cursor: 0 };
    const journal = { schemaVersion: SCHEMA_VERSION, writes: [], deletes: [], history, revision: 40, historyHeld: true };
    writeFileSync(join(dir, '.siteorigin', 'journal.json'), JSON.stringify(journal));
    const s = await open(dir);
    expect(existsSync(join(dir, '.siteorigin', 'journal.json'))).toBe(false);
    expect(readFileSync(list, 'utf8')).toBe(kept);
    expect(s.revision).toBeGreaterThanOrEqual(40);
    await undoesTheDelete(s);
  });

  it('collects as before once History is read again', async () => {
    const { dir, list, blobs } = await project();
    const restore = lose(list, 'failing');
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
