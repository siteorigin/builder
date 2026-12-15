/**
 * Opening a project while History's file can't be read just then (#6424): denied, failing, emptied or moved away for a
 * moment. One there but unreadable stops the opening (the app opens it read-only instead), one moved away keeps every
 * step it may name for the session and is never written over once it is back, so every step undoes again.
 */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { entryDocPath } from '../../src/main/project/documents';
import { BRIEF_FILE } from '../../src/shared/brief';
import { TASKS_FILE } from '../../src/shared/tasks';
import { HistoryUnavailableError, ProjectSession } from '../../src/main/project/session';
import { HISTORY_BEHIND, HISTORY_RETURNED, HISTORY_UNREADABLE } from '../../src/main/project/session-shared';
import { SAVED_DOCUMENTS_FILE } from '../../src/main/project/saved-documents';

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
const restores: Array<() => void> = [];
afterEach(async () => {
  vi.restoreAllMocks();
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

/** The title of `path` in each of its saved copies (Project health), latest first. */
const copiesOf = (s: ProjectSession, dir: string, path: string): string[] =>
  s.savedCopies.filter((c) => c.path === path).map((c) => JSON.parse(readFileSync(join(dir, c.file), 'utf8')).title);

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
    await close(s);
    expect(blobs()).toEqual(expect.arrayContaining(stored));
    restore();
    s = await open(dir);
    expect(s.openNotes).toEqual([]);
    await undoesTheDelete(s);
  });

  const edit = (s: ProjectSession, entryId: string, title: string) =>
    s.apply(
      { operations: [{ type: 'entry.create', collectionId: 'posts', entryId, title, publishedAt: '2026-06-02', draft: true }] },
      { label: `New ${title}` }
    );

  it.each([
    ['before anything is written', false, false],
    ['after a list of its own is written', true, false],
    ['after its own list was recorded by a sweep', true, true]
  ])('never saves over a list put back while the project is open (%s)', async (_when, wrote, swept) => {
    const { dir, list, blobs } = await project();
    const stored = blobs();
    const restore = lose(list, 'removed');
    const s = await open(dir);
    // History begun again where there was none, written, then the list put back over it.
    if (wrote) expect((await edit(s, 'en_before1', 'Before')).ok).toBe(true);
    if (swept) await s.collectGarbage();
    restore();
    const kept = readFileSync(list, 'utf8');
    const lost: string[] = [];
    s.on('lock-lost', () => lost.push('lock-lost'));
    expect(await edit(s, 'en_after1', 'After')).toMatchObject({ ok: false, error: { message: HISTORY_RETURNED } });
    expect(s.state.collections.posts?.entries.en_after1).toBeUndefined();
    expect(existsSync(join(dir, entryDocPath('posts', 'en_after1')))).toBe(false);
    // Read-only from then on, and whatever was running in the project told once.
    expect(s.readOnly).toMatchObject({ reason: HISTORY_RETURNED, canUnlock: false });
    expect((await s.undo()).ok).toBe(false);
    expect(lost).toEqual(['lock-lost']);
    // Nor does anything else that writes History, collects what it names or records the documents beside it.
    await s.collectGarbage();
    await close(s);
    expect(readFileSync(list, 'utf8')).toBe(kept);
    expect(blobs()).toEqual(expect.arrayContaining(stored));
    // The record is of the documents as they were left, and names the list as the one to take up.
    const record = JSON.parse(readFileSync(join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE), 'utf8'));
    expect(record.awaited).toBe(JSON.parse(kept).revision);
    expect(Object.hasOwn(record.docs, entryDocPath('posts', 'en_before1'))).toBe(wrote);
    // Opened again it is edited as before, with every step of the list, and the work saved meanwhile still in the site.
    const again = await open(dir);
    if (wrote) expect(again.state.collections.posts?.entries.en_before1?.title).toBe('Before');
    await undoesTheDelete(again);
  });

  it('refuses an AI request, and leaves one at work to be rolled back, once a list is back', async () => {
    const { dir, list } = await project();
    const restore = lose(list, 'removed');
    let s = await open(dir);
    expect(await s.beginRun('run_back1')).toBeNull();
    const made = await s.apply(
      { operations: [{ type: 'site.update', name: 'By the AI' }] },
      { label: 'AI', source: 'ai', runId: 'run_back1', history: false }
    );
    expect(made.ok).toBe(true);
    restore();
    const kept = readFileSync(list, 'utf8');
    await expect(s.completeRun('AI: rename')).rejects.toThrow(HISTORY_RETURNED);
    expect(await s.beginRun('run_back2')).toBe(HISTORY_RETURNED);
    await close(s);
    expect(readFileSync(list, 'utf8')).toBe(kept);
    s = await open(dir);
    expect(s.state.site.name).toBe('Cafe');
    await undoesTheDelete(s);
  });

  it('keeps a list put back part way through a save, and the change that save made', async () => {
    const { dir, list } = await project();
    const restore = lose(list, 'removed');
    const s = await open(dir);
    // Announced once its documents are in place, before its History is.
    s.once('changed', restore);
    expect((await edit(s, 'en_during1', 'During')).ok).toBe(true);
    const kept = readFileSync(list, 'utf8');
    const revision = s.revision;
    expect(existsSync(join(dir, '.siteorigin', 'journal.json'))).toBe(false);
    expect(await edit(s, 'en_after1', 'After')).toMatchObject({ ok: false, error: { message: HISTORY_RETURNED } });
    await close(s);
    expect(readFileSync(list, 'utf8')).toBe(kept);
    const again = await open(dir);
    expect(again.state.collections.posts?.entries.en_during1?.title).toBe('During');
    expect(again.revision).toBeGreaterThanOrEqual(revision);
    await undoesTheDelete(again);
  });

  /** A copy of the project stopped (as a crash would) as its next save had its journal and documents on disk alone. */
  async function cutShort(dir: string, s: ProjectSession): Promise<{ copy: string; list: string }> {
    const copy = join(dir, '..', 'copy');
    s.once('changed', () => cpSync(dir, copy, { recursive: true }));
    expect((await edit(s, 'en_during1', 'During')).ok).toBe(true);
    rmSync(join(copy, '.siteorigin', 'lock.json'), { force: true });
    expect(existsSync(join(copy, '.siteorigin', 'journal.json'))).toBe(true);
    return { copy, list: join(copy, '.siteorigin', 'history', 'history.json') };
  }

  it.each([false, true])('finishes a save cut short without writing over a list put back since (written before: %s)', async (wrote) => {
    const { dir, list } = await project();
    const original = readFileSync(list);
    lose(list, 'removed');
    const s = await open(dir);
    if (wrote) expect((await edit(s, 'en_before1', 'Before')).ok).toBe(true);
    const cut = await cutShort(dir, s);
    writeFileSync(cut.list, original);
    const again = await open(cut.copy);
    expect(readFileSync(cut.list).equals(original)).toBe(true);
    expect(again.recoveryNotes.join(' ')).toMatch(/History’s file came back before an interrupted save was finished/);
    expect(again.state.collections.posts?.entries.en_during1?.title).toBe('During');
    await undoesTheDelete(again);
  });

  it.each([false, true])('finishes a save cut short with its History where no list came back (written before: %s)', async (wrote) => {
    const { dir, list } = await project();
    lose(list, 'removed');
    const s = await open(dir);
    if (wrote) expect((await edit(s, 'en_before1', 'Before')).ok).toBe(true);
    const cut = await cutShort(dir, s);
    expect(existsSync(cut.list)).toBe(wrote);
    const again = await open(cut.copy);
    expect(again.historyInfo().entries.map((e) => e.label)).toEqual([...(wrote ? ['New Before'] : []), 'New During']);
    expect((await again.undo()).ok).toBe(true);
    expect(again.state.collections.posts?.entries.en_during1).toBeUndefined();
  });

  it('leaves a save cut short to the next opening while the list there can’t be read', async () => {
    const { dir, list } = await project();
    const original = readFileSync(list);
    lose(list, 'removed');
    const cut = await cutShort(dir, await open(dir));
    writeFileSync(cut.list, '');
    await expect(ProjectSession.open(cut.copy, 'this-window')).rejects.toBeInstanceOf(HistoryUnavailableError);
    expect(existsSync(join(cut.copy, '.siteorigin', 'journal.json'))).toBe(true);
    expect(readFileSync(cut.list, 'utf8')).toBe('');
    writeFileSync(cut.list, original);
    const again = await open(cut.copy);
    expect(again.state.collections.posts?.entries.en_during1?.title).toBe('During');
    await undoesTheDelete(again);
  });

  it('takes its own list for its own however its file was touched, and any other for one that came back', async () => {
    const { dir, list } = await project();
    lose(list, 'removed');
    const s = await open(dir);
    expect((await edit(s, 'en_one1', 'One')).ok).toBe(true);
    // A sync puts the same bytes back as a new file, at another time.
    const own = readFileSync(list);
    rmSync(list);
    writeFileSync(list, own);
    utimesSync(list, new Date(0), new Date(0));
    expect((await edit(s, 'en_two1', 'Two')).ok).toBe(true);
    // Another list as long, at the very time of the one it replaced.
    const at = new Date(Date.now() - 60_000);
    utimesSync(list, at, at);
    expect((await edit(s, 'en_three1', 'Three')).ok).toBe(true);
    utimesSync(list, at, at);
    expect(await s.beginRun('run_look1')).toBeNull();
    await s.abortRun();
    const other = readFileSync(list, 'utf8').replace('New Three', 'New Seven');
    writeFileSync(list, other);
    utimesSync(list, at, at);
    expect(await edit(s, 'en_four1', 'Four')).toMatchObject({ ok: false, error: { message: HISTORY_RETURNED } });
    expect(readFileSync(list, 'utf8')).toBe(other);
  });

  it('never uses a revision again in a project opened without its list', async () => {
    const { dir, list } = await project();
    const first = await open(dir);
    expect((await edit(first, 'en_zero1', 'Zero')).ok).toBe(true);
    await close(first);
    const before = JSON.parse(readFileSync(list, 'utf8')).revision as number;
    // A save that records History leaves state.json behind it.
    expect(JSON.parse(readFileSync(join(dir, '.siteorigin', 'state.json'), 'utf8')).revision).toBeLessThan(before);
    lose(list, 'removed');
    const s = await open(dir);
    expect(s.revision).toBeGreaterThanOrEqual(before);
    expect((await edit(s, 'en_one1', 'One')).ok).toBe(true);
    expect(JSON.parse(readFileSync(list, 'utf8')).revision).toBeGreaterThan(before);
    await close(s);
    // Its own list is read as the latest, and the project stays open for editing.
    const again = await open(dir);
    expect(again.historyInfo().undoLabel).toBe('New One');
  });

  /** Runs `then` once, as the next write of the list at `list` has its temporary file made but not yet in place. */
  function asListIsStaged(list: string, then: () => void): () => boolean {
    const real = fsp.open.bind(fsp) as (...a: unknown[]) => Promise<unknown>;
    let ran = false;
    vi.spyOn(fsp, 'open').mockImplementation((async (path: unknown, ...rest: unknown[]) => {
      const opened = await real(path, ...rest);
      if (!ran && dirname(String(path)) === dirname(list) && String(path).endsWith('.tmp')) {
        ran = true;
        then();
      }
      return opened;
    }) as unknown as typeof fsp.open);
    return () => ran;
  }

  it('keeps a list put back as recovery is about to write the History of a save cut short', async () => {
    const { dir, list } = await project();
    const original = readFileSync(list);
    lose(list, 'removed');
    const cut = await cutShort(dir, await open(dir));
    const journal = JSON.parse(readFileSync(join(cut.copy, '.siteorigin', 'journal.json'), 'utf8'));
    const ran = asListIsStaged(cut.list, () => writeFileSync(cut.list, original));
    const again = await open(cut.copy);
    expect(ran()).toBe(true);
    expect(readFileSync(cut.list).equals(original)).toBe(true);
    expect(again.recoveryNotes.join(' ')).toMatch(/History’s file came back before an interrupted save was finished/);
    expect(again.state.collections.posts?.entries.en_during1?.title).toBe('During');
    expect(again.revision).toBeGreaterThanOrEqual(journal.revision);
    await undoesTheDelete(again);
  });

  it('leaves a save unfinished, its step in its journal, when the list can’t be read as its own is written', async () => {
    const { dir, list } = await project();
    lose(list, 'removed');
    const s = await open(dir);
    expect((await edit(s, 'en_one1', 'One')).ok).toBe(true);
    const aside = `${list}.own`;
    s.once('changed', () => {
      renameSync(list, aside);
      mkdirSync(list);
    });
    await expect(edit(s, 'en_two1', 'Two')).rejects.toThrow(/could not be read/);
    expect(s.saveUnfinished).toBe(true);
    expect(s.readOnly).toBeNull();
    expect(existsSync(join(dir, '.siteorigin', 'journal.json'))).toBe(true);
    rmSync(list, { recursive: true });
    renameSync(aside, list);
    expect(await s.retrySave()).toMatchObject({ ok: true });
    await close(s);
    expect((await open(dir)).historyInfo().entries.map((e) => e.label)).toEqual(['New One', 'New Two']);
  });

  it('never goes on in a Retry from its own list gone, or an earlier one of its own', async () => {
    const { dir, list } = await project();
    lose(list, 'removed');
    const s = await open(dir);
    expect((await edit(s, 'en_one1', 'One')).ok).toBe(true);
    const first = readFileSync(list);
    expect((await edit(s, 'en_two1', 'Two')).ok).toBe(true);
    const second = readFileSync(list);
    // A save whose journal holds no History, stopped once it was in place.
    (s as unknown as { unsettled: boolean }).unsettled = true;
    rmSync(list);
    expect(await s.retrySave()).toMatchObject({ ok: false, message: expect.stringMatching(/could not be read/) });
    writeFileSync(list, first);
    expect(await s.retrySave()).toMatchObject({ ok: false, message: expect.stringMatching(/earlier copy/) });
    expect(s.historyInfo().undoLabel).toBe('New Two');
    writeFileSync(list, second);
    expect(await s.retrySave()).toMatchObject({ ok: true });
    expect(s.historyInfo().undoLabel).toBe('New Two');
  });

  it('tells an earlier list of its own from the one that was moved away', async () => {
    const { dir, list } = await project();
    const original = readFileSync(list);
    lose(list, 'removed');
    const s = await open(dir);
    expect((await edit(s, 'en_one1', 'One')).ok).toBe(true);
    const first = readFileSync(list);
    expect((await edit(s, 'en_two1', 'Two')).ok).toBe(true);
    await close(s);
    writeFileSync(list, first);
    await expect(ProjectSession.open(dir, 'this-window')).rejects.toThrow(HISTORY_BEHIND);
    writeFileSync(list, original);
    await undoesTheDelete(await open(dir));
  });

  it('keeps the note changes of an AI turn cut short, in the list that came back', async () => {
    const { dir, list } = await project();
    const original = readFileSync(list);
    lose(list, 'removed');
    const s = await open(dir);
    expect(await s.beginRun('run_note1')).toBeNull();
    const copy = join(dir, '..', 'copy');
    // Stopped with the turn's completion in place, before its History is.
    const ran = asListIsStaged(list, () => cpSync(dir, copy, { recursive: true }));
    const changes = [{ kind: 'resolve' as const, id: 'n-back0001', resolved: true }];
    expect(await s.completeRun('AI: resolve a note', undefined, undefined, changes)).toBe(true);
    expect(ran()).toBe(true);
    vi.restoreAllMocks();
    rmSync(join(copy, '.siteorigin', 'lock.json'), { force: true });
    expect(existsSync(join(copy, '.siteorigin', 'journal.json'))).toBe(true);
    const copied = join(copy, '.siteorigin', 'history', 'history.json');
    writeFileSync(copied, original);
    const again = await open(copy);
    expect(again.notesPending()).toEqual([expect.objectContaining({ direction: 'forward', changes })]);
    expect(again.recoveryNotes.join(' ')).not.toMatch(/can be undone in one step/);
    await undoesTheDelete(again);
  });

  it('keeps what a later list names, and watches for it, when an opening reads the awaited one in its place', async () => {
    const { dir, list, blobs } = await project();
    const original = readFileSync(list);
    lose(list, 'removed');
    let s = await open(dir);
    expect((await edit(s, 'en_gone1', 'Gone')).ok).toBe(true);
    const remove = { type: 'entry.remove', collectionId: 'posts', entryId: 'en_gone1' } as const;
    expect((await s.apply({ operations: [remove] }, { label: 'Delete Gone' })).ok).toBe(true);
    await close(s);
    const later = readFileSync(list);
    const stored = blobs();
    writeFileSync(list, original);
    s = await open(dir);
    await s.collectGarbage();
    expect(blobs()).toEqual(expect.arrayContaining(stored));
    writeFileSync(list, later);
    expect(await edit(s, 'en_after1', 'After')).toMatchObject({ ok: false, error: { message: HISTORY_RETURNED } });
    await close(s);
    expect(readFileSync(list).equals(later)).toBe(true);
    s = await open(dir);
    expect(s.historyInfo().undoLabel).toBe('Delete Gone');
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.collections.posts?.entries.en_gone1?.title).toBe('Gone');
  });

  it('still holds a document gone from the folder when the awaited list comes back without its step', async () => {
    const { dir, list } = await project();
    const original = readFileSync(list);
    lose(list, 'removed');
    const s = await open(dir);
    expect((await edit(s, 'en_new1', 'New')).ok).toBe(true);
    await close(s);
    writeFileSync(list, original);
    rmSync(join(dir, entryDocPath('posts', 'en_new1')));
    const again = await open(dir);
    expect(again.state.collections.posts?.entries.en_new1?.title).toBe('New');
    expect(again.missingHeld()).toEqual([entryDocPath('posts', 'en_new1')]);
  });

  it('holds a document gone from the folder together with History’s file', async () => {
    const { dir, list } = await project();
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    lose(list, 'removed');
    rmSync(join(dir, entryDocPath('posts', 'en_new1')));
    const s = await open(dir);
    expect(s.state.collections.posts?.entries.en_new1?.title).toBe('New');
    expect(s.missingHeld()).toEqual([entryDocPath('posts', 'en_new1')]);
  });

  it('never brings back a document deleted before a sweep recorded anything, once the list is back', async () => {
    const { dir, list } = await project();
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const restore = lose(list, 'removed');
    const s = await open(dir);
    // Recorded with the post still there and no step of its own.
    await s.collectGarbage();
    const remove = { type: 'entry.remove', collectionId: 'posts', entryId: 'en_new1' } as const;
    expect((await s.apply({ operations: [remove] }, { label: 'Delete New' })).ok).toBe(true);
    restore();
    expect((await s.undo()).ok).toBe(false);
    await close(s);
    const again = await open(dir);
    expect(again.state.collections.posts?.entries.en_new1).toBeUndefined();
    expect(again.missingHeld()).toEqual([]);
  });

  it('still tells a list between the two once the first is back and opened, over openings that change nothing', async () => {
    const { dir, list } = await project();
    const original = readFileSync(list);
    lose(list, 'removed');
    const s = await open(dir);
    expect((await edit(s, 'en_one1', 'One')).ok).toBe(true);
    const between = readFileSync(list);
    expect((await edit(s, 'en_two1', 'Two')).ok).toBe(true);
    await close(s);
    const later = readFileSync(list);
    writeFileSync(list, original);
    // Over an opening with neither there too.
    for (const there of [true, true, false, true]) {
      if (there) writeFileSync(list, original);
      else rmSync(list);
      await close(await open(dir));
    }
    writeFileSync(list, between);
    await expect(ProjectSession.open(dir, 'this-window')).rejects.toThrow(HISTORY_BEHIND);
    writeFileSync(list, later);
    expect((await open(dir)).historyInfo().undoLabel).toBe('New Two');
  });

  it('brings back nothing deleted while a list lost twice was gone, with a later one known', async () => {
    const { dir, list } = await project();
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const original = readFileSync(list);
    rmSync(list);
    const other = await open(dir);
    expect((await edit(other, 'en_one1', 'One')).ok).toBe(true);
    await close(other);
    writeFileSync(list, original);
    await close(await open(dir));
    rmSync(list);
    const s = await open(dir);
    await s.collectGarbage();
    const remove = { type: 'entry.remove', collectionId: 'posts', entryId: 'en_new1' } as const;
    expect((await s.apply({ operations: [remove] }, { label: 'Delete New' })).ok).toBe(true);
    writeFileSync(list, original);
    expect((await s.undo()).ok).toBe(false);
    await close(s);
    const again = await open(dir);
    expect(again.state.collections.posts?.entries.en_new1).toBeUndefined();
    expect(again.state.collections.posts?.entries.en_one1?.title).toBe('One');
    expect(again.missingHeld()).toEqual([]);
  });

  it.each([
    ['found back only as the session closes', false],
    ['found back by an AI request that had added a page', true]
  ])('records the documents as they were saved when a list came back (%s)', async (_when, run) => {
    const { dir, list } = await project();
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const restore = lose(list, 'removed');
    const s = await open(dir);
    await s.collectGarbage();
    const remove = { type: 'entry.remove', collectionId: 'posts', entryId: 'en_new1' } as const;
    expect((await s.apply({ operations: [remove] }, { label: 'Delete New' })).ok).toBe(true);
    if (run) {
      expect(await s.beginRun('run_page1')).toBeNull();
      const opts = { label: 'AI', source: 'ai', runId: 'run_page1', history: false } as const;
      expect((await s.apply({ operations: [{ type: 'page.create', title: 'AI page' }] }, opts)).ok).toBe(true);
    }
    restore();
    if (run) await s.abortRun().catch(() => undefined);
    await close(s);
    const again = await open(dir);
    expect(again.state.collections.posts?.entries.en_new1).toBeUndefined();
    expect(Object.values(again.state.pages).map((p) => p.title)).not.toContain('AI page');
    expect(again.missingHeld()).toEqual([]);
    expect(again.conflicts).toEqual([]);
  });

  it.each([
    ['that only removed a post', 0, false],
    ['that only removed a post, state.json back too', 0, false, true],
    ['that renamed the site, state.json back too', 1, false, true],
    ['that only removed a post, state.json back after', 0, false, false, true],
    ['that took back all it did', 1, true],
    // Its own list is then at the very revision of the one that comes.
    ['that took back as much as the other saved', 2, true],
    ['that renamed the site', 1, false]
  ])(
    'holds a document the list tells of, where both came after an opening without local state %s',
    async (_how, renames, undone, stateToo = false, stateAfter = false) => {
      const { dir, list } = await project();
      const first = await open(dir);
      expect((await edit(first, 'en_kept1', 'Kept')).ok).toBe(true);
      expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
      await close(first);
      const local = join(dir, '.siteorigin');
      const kept = join(dir, '..', 'kept');
      renameSync(local, kept);
      const path = entryDocPath('posts', 'en_new1');
      rmSync(join(dir, path));
      const s = await open(dir);
      const remove = { type: 'entry.remove', collectionId: 'posts', entryId: 'en_kept1' } as const;
      expect((await s.apply({ operations: [remove] }, { label: 'Delete Kept' })).ok).toBe(true);
      for (let i = 0; i < renames; i++)
        expect((await s.apply({ operations: [{ type: 'site.update', name: `Bistro ${i}` }] }, { label: 'Rename' })).ok).toBe(true);
      // What was let go of its Undo steps says nothing of what it removed.
      const inner = s as unknown as { history: { entries: object[] }; installHistory(h: object): Promise<void> };
      if (undone) await inner.installHistory({ ...inner.history, entries: [], cursor: 0 });
      cpSync(join(kept, 'history', 'blobs'), join(local, 'history', 'blobs'), { recursive: true });
      // Its versions come before the list itself: a sweep leaves them.
      await s.collectGarbage();
      if (stateToo) {
        const state = JSON.parse(readFileSync(join(kept, 'state.json'), 'utf8'));
        writeFileSync(join(local, 'state.json'), JSON.stringify({ ...state, revision: state.revision + 10 }));
      }
      cpSync(join(kept, 'history', 'history.json'), list);
      const own = s.revision;
      await close(s);
      if (stateAfter) {
        // At the project's revision, as the list is.
        const { revision } = JSON.parse(readFileSync(list, 'utf8'));
        expect(revision).toBeGreaterThan(own);
        const state = JSON.parse(readFileSync(join(kept, 'state.json'), 'utf8'));
        writeFileSync(join(local, 'state.json'), JSON.stringify({ ...state, revision }));
      }
      const again = await open(dir);
      expect(again.missingHeld()).toEqual([path]);
      expect(again.state.collections.posts?.entries.en_new1?.title).toBe('New');
      // Nor is what that session did remove brought back.
      expect(again.state.collections.posts?.entries.en_kept1).toBeUndefined();
      expect(again.historyInfo().undoLabel).toBe('New New');
    }
  );

  it.each([
    ['later than its own', 1],
    ['later than its own, state.json back before it', 1, true],
    ['later than its own, state.json with it', 1, false, true],
    ['at the revision of its own', 5]
  ])(
    'holds a document the list tells of, where the list came after the session without it closed, %s',
    async (_how, saves, stateFirst = false, stateWith = false) => {
      const { dir, list } = await project();
      const first = await open(dir);
      expect((await edit(first, 'en_kept1', 'Kept')).ok).toBe(true);
      expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
      expect((await edit(first, 'en_new2', 'Newer')).ok).toBe(true);
      await close(first);
      const local = join(dir, '.siteorigin');
      const kept = join(dir, '..', 'kept');
      renameSync(local, kept);
      const path = entryDocPath('posts', 'en_new1');
      rmSync(join(dir, path));
      const s = await open(dir);
      const remove = { type: 'entry.remove', collectionId: 'posts', entryId: 'en_kept1' } as const;
      expect((await s.apply({ operations: [remove] }, { label: 'Delete Kept' })).ok).toBe(true);
      for (let i = 1; i < saves; i++)
        expect((await s.apply({ operations: [{ type: 'site.update', name: `Bistro ${i}` }] }, { label: 'Rename' })).ok).toBe(true);
      if (stateFirst) {
        const state = JSON.parse(readFileSync(join(kept, 'state.json'), 'utf8'));
        writeFileSync(join(local, 'state.json'), JSON.stringify({ ...state, revision: state.revision + 10 }));
      }
      await close(s);
      if (saves === 5)
        expect(JSON.parse(readFileSync(list, 'utf8')).revision).toBe(
          JSON.parse(readFileSync(join(kept, 'history', 'history.json'), 'utf8')).revision
        );
      cpSync(join(kept, 'history', 'blobs'), join(local, 'history', 'blobs'), { recursive: true });
      cpSync(join(kept, 'history', 'history.json'), list);
      if (stateWith) {
        const { revision } = JSON.parse(readFileSync(list, 'utf8'));
        expect(revision).toBeGreaterThan(s.revision);
        const state = JSON.parse(readFileSync(join(kept, 'state.json'), 'utf8'));
        writeFileSync(join(local, 'state.json'), JSON.stringify({ ...state, revision }));
      }
      const again = await open(dir);
      expect(again.missingHeld()).toEqual([path]);
      expect(again.state.collections.posts?.entries.en_kept1).toBeUndefined();
    }
  );

  it.each([
    ['with the list', true, false],
    ['without the list', false, false],
    ['with the list, the post there for a while and removed', true, true]
  ])('keeps what a record of saved documents that came back tells of, %s', async (_how, listToo, arrives) => {
    const { dir, list } = await project();
    const first = await open(dir);
    expect((await edit(first, 'en_kept1', 'Kept')).ok).toBe(true);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const local = join(dir, '.siteorigin');
    const kept = join(dir, '..', 'kept');
    renameSync(local, kept);
    const path = entryDocPath('posts', 'en_new1');
    const post = readFileSync(join(dir, path));
    rmSync(join(dir, path));
    const s = await open(dir);
    const remove = (entryId: string) => ({ type: 'entry.remove', collectionId: 'posts', entryId }) as const;
    expect((await s.apply({ operations: [remove('en_kept1')] }, { label: 'Delete Kept' })).ok).toBe(true);
    cpSync(join(kept, 'history', 'blobs'), join(local, 'history', 'blobs'), { recursive: true });
    cpSync(join(kept, SAVED_DOCUMENTS_FILE), join(local, SAVED_DOCUMENTS_FILE));
    if (arrives) {
      // Told of by a record written while it was missing, then brought and deleted before the next.
      await s.collectGarbage();
      expect(s.missingHeld()).toEqual([path]);
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), post);
      expect(await s.reloadChanged([path])).toEqual({ ok: true });
      expect((await s.apply({ operations: [remove('en_new1')] }, { label: 'Delete New' })).ok).toBe(true);
    }
    if (listToo) {
      // The step that made the post is no longer in Undo.
      const h = JSON.parse(readFileSync(join(kept, 'history', 'history.json'), 'utf8'));
      writeFileSync(list, JSON.stringify({ ...h, entries: [], cursor: 0 }));
    }
    await close(s);
    const again = await open(dir);
    expect(copiesOf(again, dir, path)).toEqual(arrives ? [] : ['New']);
    // Never a conflict, which would stand in the way of what has yet to come.
    expect(again.conflicts).toEqual([]);
    expect(again.recoveryNotes.join(' ')).toContain(arrives ? '' : 'kept under Saved copies in Project health');
    expect(again.state.collections.posts?.entries.en_kept1).toBeUndefined();
  });

  it('holds what was missing still, where a page only a record that came back names has no place in the project', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const record = join(local, SAVED_DOCUMENTS_FILE);
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const path = entryDocPath('posts', 'en_new1');
    const was = JSON.parse(readFileSync(record, 'utf8'));
    rmSync(list);
    rmSync(join(dir, path));
    const s = await open(dir);
    expect(s.missingHeld()).toEqual([path]);
    const home = Object.keys(was.docs).find((p) => p.startsWith('siteorigin/pages/'))!;
    const page = readFileSync(join(dir, home), 'utf8').replaceAll(home.split('/').pop()!.replace('.json', ''), 'pg_orphan1');
    const hash = createHash('sha256').update(page).digest('hex');
    writeFileSync(join(local, 'history', 'blobs', `${hash}.json`), page);
    const orphan = 'siteorigin/pages/pg_orphan1.json';
    writeFileSync(record, JSON.stringify({ ...was, docs: { ...was.docs, [orphan]: hash } }));
    await close(s);
    expect(JSON.parse(readFileSync(record, 'utf8')).came).toEqual({ [orphan]: hash });
    for (let i = 0; i < 2; i++) {
      const again = await open(dir);
      expect(again.missingHeld()).toEqual([path]);
      expect(again.state.collections.posts?.entries.en_new1?.title).toBe('New');
      // Kept once, however often the project opens.
      expect(again.savedCopies.map((c) => c.path)).toEqual([orphan]);
      await close(again);
    }
  });

  it('leaves a post whose creation is undone to Redo, though a record that came back names it', async () => {
    const { dir, list } = await project();
    const record = join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE);
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const named = readFileSync(record);
    const second = await open(dir);
    expect(await second.undo()).toMatchObject({ ok: true });
    await close(second);
    const steps = readFileSync(list);
    rmSync(list);
    rmSync(record);
    const s = await open(dir);
    writeFileSync(record, named);
    writeFileSync(list, steps);
    await close(s);
    const again = await open(dir);
    expect(again.missingHeld()).toEqual([]);
    expect(await again.redo()).toMatchObject({ ok: true });
    expect(again.state.collections.posts?.entries.en_new1?.title).toBe('New');
  });

  it.each(['later version', 'removal', 'later version, its copy only after'])(
    'takes a post from the list once it is back, though an earlier record came back before it: its %s',
    async (what) => {
      const { dir, list } = await project();
      const local = join(dir, '.siteorigin');
      const record = join(local, SAVED_DOCUMENTS_FILE);
      const path = entryDocPath('posts', 'en_new1');
      const first = await open(dir);
      expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
      await close(first);
      const named = readFileSync(record);
      const second = await open(dir);
      const op =
        what === 'removal'
          ? ({ type: 'entry.remove', collectionId: 'posts', entryId: 'en_new1' } as const)
          : ({ type: 'entry.update', collectionId: 'posts', entryId: 'en_new1', title: 'Newer' } as const);
      expect((await second.apply({ operations: [op] }, { label: 'Later' })).ok).toBe(true);
      await close(second);
      const steps = readFileSync(list);
      const later =
        what === 'removal'
          ? null
          : createHash('sha256')
              .update(readFileSync(join(dir, path)))
              .digest('hex');
      rmSync(list);
      rmSync(record);
      rmSync(join(local, 'state.json'));
      rmSync(join(dir, path), { force: true });
      const copy = later && join(local, 'history', 'blobs', `${later}.json`);
      const text = copy && readFileSync(copy);
      if (copy) rmSync(copy);
      const s = await open(dir);
      writeFileSync(record, named);
      await close(s);
      // Opened before the list is back: the version the record names is all there is.
      const between = await open(dir);
      expect(copiesOf(between, dir, path)).toEqual(['New']);
      expect(between.conflicts).toEqual([]);
      await close(between);
      writeFileSync(list, steps);
      if (what.endsWith('after')) {
        const without = await open(dir);
        expect(without.missingHeld()).toEqual([path]);
        expect(without.conflicts).toEqual([]);
        await close(without);
      }
      if (copy) writeFileSync(copy, text!);
      const again = await open(dir);
      expect(again.missingHeld()).toEqual(what === 'removal' ? [] : [path]);
      expect(again.state.collections.posts?.entries.en_new1?.title).toBe(what === 'removal' ? undefined : 'Newer');
    }
  );

  it('holds the latest text, its record back after an earlier one', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const record = join(local, SAVED_DOCUMENTS_FILE);
    const path = entryDocPath('posts', 'en_new1');
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const earlier = readFileSync(record);
    // Changed outside the app, so no step names the text.
    writeFileSync(join(dir, path), readFileSync(join(dir, path), 'utf8').replace('"New"', '"Newer"'));
    await close(await open(dir));
    const later = readFileSync(record);
    const steps = readFileSync(list);
    const copy = join(local, 'history', 'blobs', `${JSON.parse(String(later)).docs[path]}.json`);
    const text = readFileSync(copy);
    for (const file of [list, record, copy, join(local, 'state.json'), join(dir, path)]) rmSync(file);
    const s = await open(dir);
    writeFileSync(record, earlier);
    await close(s);
    const between = await open(dir);
    expect(copiesOf(between, dir, path)).toEqual(['New']);
    await close(between);
    writeFileSync(record, later);
    writeFileSync(copy, text);
    writeFileSync(list, steps);
    const again = await open(dir);
    expect(again.missingHeld()).toEqual([path]);
    expect(again.state.collections.posts?.entries.en_new1?.title).toBe('Newer');
    await close(again);
    expect(existsSync(copy)).toBe(true);
  });

  it('opens a post whose file came back with the list as it is, its Redo kept, after a copy of an earlier version', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const record = join(local, SAVED_DOCUMENTS_FILE);
    const path = entryDocPath('posts', 'en_new1');
    const rename = (title: string) => ({ type: 'entry.update', collectionId: 'posts', entryId: 'en_new1', title }) as const;
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const earlier = readFileSync(record);
    const second = await open(dir);
    for (const title of ['Newer', 'Newest']) expect((await second.apply({ operations: [rename(title)] }, { label: title })).ok).toBe(true);
    expect(await second.undo()).toMatchObject({ ok: true });
    await close(second);
    const steps = readFileSync(list);
    const post = readFileSync(join(dir, path));
    for (const file of [list, record, join(local, 'state.json'), join(dir, path)]) rmSync(file);
    const s = await open(dir);
    writeFileSync(record, earlier);
    await close(s);
    await close(await open(dir));
    writeFileSync(list, steps);
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), post);
    const again = await open(dir);
    expect(again.conflicts).toEqual([]);
    expect(again.state.collections.posts?.entries.en_new1?.title).toBe('Newer');
    expect(await again.redo()).toMatchObject({ ok: true });
    expect(again.state.collections.posts?.entries.en_new1?.title).toBe('Newest');
  });

  it('keeps a later version with no copy counted as missing, beside a copy of the earlier one a record brought back', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const record = join(local, SAVED_DOCUMENTS_FILE);
    const path = entryDocPath('posts', 'en_new1');
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const earlier = readFileSync(record);
    writeFileSync(join(dir, path), readFileSync(join(dir, path), 'utf8').replace('"New"', '"Newer"'));
    await close(await open(dir));
    const copy = join(local, 'history', 'blobs', `${JSON.parse(readFileSync(record, 'utf8')).docs[path]}.json`);
    const text = readFileSync(copy);
    for (const file of [list, copy, join(dir, path)]) rmSync(file);
    const s = await open(dir);
    expect(s.missingHeld()).toEqual([path]);
    writeFileSync(record, earlier);
    await close(s);
    const between = await open(dir);
    expect(between.missingHeld()).toEqual([path]);
    expect(between.conflicts).toEqual([]);
    expect(copiesOf(between, dir, path)).toEqual(['New']);
    await close(between);
    writeFileSync(copy, text);
    const again = await open(dir);
    expect(again.missingHeld()).toEqual([path]);
    expect(again.state.collections.posts?.entries.en_new1?.title).toBe('Newer');
  });

  it('opens a project with a post that came back in a folder that can’t be listed', async () => {
    const { dir, list } = await project();
    const record = join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE);
    const path = entryDocPath('posts', 'en_new1');
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const named = readFileSync(record);
    for (const file of [list, record, join(dir, path)]) rmSync(file);
    const s = await open(dir);
    writeFileSync(record, named);
    await close(s);
    const { came } = JSON.parse(readFileSync(record, 'utf8'));
    expect(Object.keys(came)).toEqual([path]);
    // Only the look for what is missing fails: the project itself reads well.
    const readdir = fsp.readdir.bind(fsp) as (...args: unknown[]) => Promise<never>;
    let refused = 0;
    const listing = vi.spyOn(fsp, 'readdir').mockImplementation((...args: unknown[]) => {
      if (!new Error().stack!.includes('copyCameBack')) return readdir(...args);
      refused++;
      return Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' }));
    });
    const again = await open(dir);
    expect(again.missingHeld()).toEqual([path]);
    expect(refused).toBeGreaterThan(1);
    listing.mockRestore();
    await close(again);
    expect(copiesOf(await open(dir), dir, path)).toEqual(['New']);
  });

  it('leaves one file for a copy however often adding it to the list fails, and lists it once', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const record = join(local, SAVED_DOCUMENTS_FILE);
    const path = entryDocPath('posts', 'en_new1');
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const named = readFileSync(record);
    for (const file of [list, record, join(dir, path)]) rmSync(file);
    const s = await open(dir);
    writeFileSync(record, named);
    await close(s);
    const came = readFileSync(record);
    const left = () => readdirSync(join(local, 'recovery')).filter((n) => n.endsWith('.builder'));
    const rename = fsp.rename.bind(fsp);
    const locked = vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('copies.json')) throw Object.assign(new Error('locked'), { code: 'EPERM' });
      return rename(from, to);
    });
    for (let i = 0; i < 3; i++) {
      const blocked = await open(dir);
      expect(blocked.missingHeld()).toEqual([path]);
      await close(blocked);
      expect(left()).toHaveLength(1);
    }
    locked.mockRestore();
    const again = await open(dir);
    expect(copiesOf(again, dir, path)).toEqual(['New']);
    await close(again);
    // A crash before the record said so, its text gone from History since.
    writeFileSync(record, came);
    rmSync(join(local, 'history', 'blobs', `${JSON.parse(String(came)).came[path]}.json`), { force: true });
    const last = await open(dir);
    expect(copiesOf(last, dir, path)).toEqual(['New']);
    expect(last.missingHeld()).toEqual([]);
    expect(left()).toHaveLength(1);
  });

  it('keeps copies of many posts with the list of copies written once', async () => {
    const { dir, list } = await project();
    const record = join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE);
    const ids = Array.from({ length: 12 }, (_, i) => `en_many${i}`);
    const first = await open(dir);
    for (const id of ids) expect((await edit(first, id, id)).ok).toBe(true);
    await close(first);
    const named = readFileSync(record);
    for (const file of [list, record, ...ids.map((id) => join(dir, entryDocPath('posts', id)))]) rmSync(file);
    const s = await open(dir);
    writeFileSync(record, named);
    await close(s);
    const read = vi.spyOn(fsp, 'readFile');
    const again = await open(dir);
    expect(ids.flatMap((id) => copiesOf(again, dir, entryDocPath('posts', id)))).toEqual(ids);
    // As the project opens, and before they are added.
    expect(read.mock.calls.filter(([file]) => String(file).endsWith('copies.json'))).toHaveLength(2);
  });

  it('keeps counting a post whose text is yet to come, or can’t be copied, until a copy is kept', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const record = join(local, SAVED_DOCUMENTS_FILE);
    const path = entryDocPath('posts', 'en_new1');
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const named = readFileSync(record);
    const copy = join(local, 'history', 'blobs', `${JSON.parse(String(named)).docs[path]}.json`);
    const text = readFileSync(copy);
    for (const file of [list, record, copy, join(dir, path)]) rmSync(file);
    const s = await open(dir);
    writeFileSync(record, named);
    await close(s);
    const waiting = await open(dir);
    expect(waiting.missingHeld()).toEqual([path]);
    expect(waiting.recoveryNotes.join(' ')).toContain('no copy of its text could be kept yet');
    await close(waiting);
    writeFileSync(copy, text);
    // The list of copies can't be read, so none is added to it.
    const copies = join(local, 'recovery', 'copies.json');
    mkdirSync(copies, { recursive: true });
    const blocked = await open(dir);
    expect(blocked.missingHeld()).toEqual([path]);
    // Nor is one left beside it, opening after opening.
    expect(readdirSync(join(local, 'recovery')).filter((n) => n.endsWith('.builder'))).toEqual([]);
    await close(blocked);
    rmSync(copies, { recursive: true });
    const again = await open(dir);
    expect(copiesOf(again, dir, path)).toEqual(['New']);
    expect(again.missingHeld()).toEqual([]);
  });

  it('keeps what a later record that came back tells of, where an earlier one was there at opening', async () => {
    const { dir, list } = await project();
    const record = join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE);
    const first = await open(dir);
    expect((await edit(first, 'en_kept1', 'Kept')).ok).toBe(true);
    await close(first);
    const earlier = readFileSync(record);
    const second = await open(dir);
    expect((await edit(second, 'en_new1', 'New')).ok).toBe(true);
    await close(second);
    const later = readFileSync(record);
    const path = entryDocPath('posts', 'en_new1');
    rmSync(join(dir, path));
    const h = JSON.parse(readFileSync(list, 'utf8'));
    rmSync(list);
    writeFileSync(record, earlier);
    const s = await open(dir);
    const remove = { type: 'entry.remove', collectionId: 'posts', entryId: 'en_kept1' } as const;
    expect((await s.apply({ operations: [remove] }, { label: 'Delete Kept' })).ok).toBe(true);
    writeFileSync(record, later);
    // The step that made the post is no longer in Undo.
    writeFileSync(list, JSON.stringify({ ...h, entries: [], cursor: 0 }));
    await close(s);
    const again = await open(dir);
    expect(copiesOf(again, dir, path)).toEqual(['New']);
    expect(again.state.collections.posts?.entries.en_kept1).toBeUndefined();
  });

  it('brings back nothing a later list removed, though a record from before it came back first', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const record = join(local, SAVED_DOCUMENTS_FILE);
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const earlier = readFileSync(record);
    const second = await open(dir);
    const remove = { type: 'entry.remove', collectionId: 'posts', entryId: 'en_new1' } as const;
    expect((await second.apply({ operations: [remove] }, { label: 'Delete New' })).ok).toBe(true);
    await close(second);
    const later = readFileSync(list);
    const kept = join(dir, '..', 'kept');
    renameSync(local, kept);
    const s = await open(dir);
    cpSync(join(kept, 'history', 'blobs'), join(local, 'history', 'blobs'), { recursive: true });
    writeFileSync(record, earlier);
    await s.collectGarbage();
    writeFileSync(list, later);
    await close(s);
    const again = await open(dir);
    expect(again.missingHeld()).toEqual([]);
    expect(again.state.collections.posts?.entries.en_new1).toBeUndefined();
    expect(again.historyInfo().undoLabel).toBe('Delete New');
  });

  it('takes the later text of a missing post whose earlier one was recorded, with neither to be found at opening', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const record = join(local, SAVED_DOCUMENTS_FILE);
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const earlier = readFileSync(record);
    const second = await open(dir);
    const change = { type: 'entry.update', collectionId: 'posts', entryId: 'en_new1', title: 'Newer' } as const;
    expect((await second.apply({ operations: [change] }, { label: 'Edit New' })).ok).toBe(true);
    await close(second);
    const kept = join(dir, '..', 'kept');
    cpSync(local, kept, { recursive: true });
    const path = entryDocPath('posts', 'en_new1');
    rmSync(join(dir, path));
    rmSync(join(local, 'history'), { recursive: true });
    writeFileSync(record, earlier);
    const s = await open(dir);
    expect(s.missingHeld()).toEqual([path]);
    cpSync(join(kept, 'history'), join(local, 'history'), { recursive: true });
    cpSync(join(kept, SAVED_DOCUMENTS_FILE), record);
    await close(s);
    const again = await open(dir);
    expect(again.missingHeld()).toEqual([path]);
    expect(again.state.collections.posts?.entries.en_new1?.title).toBe('Newer');
    expect(readFileSync(list, 'utf8')).toBe(readFileSync(join(kept, 'history', 'history.json'), 'utf8'));
  });

  it('takes up a later record of the same list, which names a post no step made', async () => {
    const { dir, list } = await project();
    const record = join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE);
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const path = entryDocPath('posts', 'en_new1');
    const later = JSON.parse(readFileSync(record, 'utf8'));
    const { [path]: hash, ...docs } = later.docs;
    expect(hash).toBeDefined();
    const { revision, schemaVersion } = JSON.parse(readFileSync(list, 'utf8'));
    rmSync(join(dir, path));
    rmSync(list);
    writeFileSync(record, JSON.stringify({ ...later, applied: [], docs }));
    const s = await open(dir);
    writeFileSync(record, JSON.stringify({ ...later, applied: [], revision: later.revision + 1 }));
    writeFileSync(list, JSON.stringify({ schemaVersion, revision, entries: [], cursor: 0 }));
    await close(s);
    const again = await open(dir);
    expect(copiesOf(again, dir, path)).toEqual(['New']);
  });

  it('never trusts a record something was saved after, at the opening after next either', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    // Deleted since, with nothing recorded but the revision.
    const { revision } = JSON.parse(readFileSync(join(local, SAVED_DOCUMENTS_FILE), 'utf8'));
    const state = JSON.parse(readFileSync(join(local, 'state.json'), 'utf8'));
    writeFileSync(join(local, 'state.json'), JSON.stringify({ ...state, revision: revision + 5 }));
    rmSync(join(dir, entryDocPath('posts', 'en_new1')));
    rmSync(list);
    for (let i = 0; i < 3; i++) {
      const s = await open(dir);
      expect(s.conflicts).toEqual([]);
      expect(s.state.collections.posts?.entries.en_new1).toBeUndefined();
      await close(s);
    }
  });

  it.each(['at opening', 'only since'])(
    'keeps a copy of a post a record that came back names, though state.json told of a later save, %s',
    async (when) => {
      const { dir, list } = await project();
      const local = join(dir, '.siteorigin');
      const record = join(local, SAVED_DOCUMENTS_FILE);
      const first = await open(dir);
      expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
      await close(first);
      const earlier = readFileSync(record);
      // Deleted since with no step, as a source's sync does: the same files as where it went missing and something else was saved.
      const state = JSON.parse(readFileSync(join(local, 'state.json'), 'utf8'));
      const later = JSON.stringify({ ...state, revision: JSON.parse(String(earlier)).revision + 2 });
      if (when === 'at opening') writeFileSync(join(local, 'state.json'), later);
      else rmSync(join(local, 'state.json'));
      rmSync(join(dir, entryDocPath('posts', 'en_new1')));
      rmSync(list);
      rmSync(record);
      const s = await open(dir);
      writeFileSync(join(local, 'state.json'), later);
      writeFileSync(record, earlier);
      await close(s);
      const again = await open(dir);
      expect(copiesOf(again, dir, entryDocPath('posts', 'en_new1'))).toEqual(['New']);
      expect(again.conflicts).toEqual([]);
    }
  );

  it('keeps what a record that came back tells of, where its state.json came only after the session closed', async () => {
    const { dir } = await project();
    const local = join(dir, '.siteorigin');
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const kept = join(dir, '..', 'kept');
    renameSync(local, kept);
    const path = entryDocPath('posts', 'en_new1');
    rmSync(join(dir, path));
    // Written later than its list, after a change that made no step.
    const came = JSON.parse(readFileSync(join(kept, SAVED_DOCUMENTS_FILE), 'utf8'));
    const revision = came.revision + 2;
    const s = await open(dir);
    cpSync(join(kept, 'history', 'blobs'), join(local, 'history', 'blobs'), { recursive: true });
    writeFileSync(join(local, SAVED_DOCUMENTS_FILE), JSON.stringify({ ...came, revision }));
    await close(s);
    const state = JSON.parse(readFileSync(join(kept, 'state.json'), 'utf8'));
    writeFileSync(join(local, 'state.json'), JSON.stringify({ ...state, revision }));
    const again = await open(dir);
    expect(copiesOf(again, dir, path)).toEqual(['New']);
  });

  it('keeps what a record that came back tells of, where a later list came with a state.json of its own', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const record = readFileSync(join(local, SAVED_DOCUMENTS_FILE));
    // An unrelated step since, saved with nothing recorded.
    const second = await open(dir);
    expect((await second.apply({ operations: [{ type: 'site.update', name: 'Bistro' }] }, { label: 'Rename' })).ok).toBe(true);
    const revision = second.revision;
    await close(second);
    const kept = join(dir, '..', 'kept');
    renameSync(local, kept);
    const path = entryDocPath('posts', 'en_new1');
    rmSync(join(dir, path));
    const s = await open(dir);
    cpSync(join(kept, 'history'), join(local, 'history'), { recursive: true });
    expect(existsSync(list)).toBe(true);
    writeFileSync(join(local, SAVED_DOCUMENTS_FILE), record);
    const state = JSON.parse(readFileSync(join(kept, 'state.json'), 'utf8'));
    writeFileSync(join(local, 'state.json'), JSON.stringify({ ...state, revision }));
    await close(s);
    const again = await open(dir);
    expect(again.missingHeld()).toEqual([path]);
    expect(again.state.collections.posts?.entries.en_new1?.title).toBe('New');
  });

  describe('whatever order the other’s files come back in', () => {
    const WHEN = ['before', 'during', 'after'] as const;
    const orders = [0, 4].flatMap((edits) =>
      WHEN.flatMap((record) => WHEN.flatMap((list) => WHEN.map((state) => ({ edits, record, list, state }))))
    );

    /** A project whose local files are kept aside, its post gone from the folder, and one opening of it as they come back. */
    async function comeBack(order: (typeof orders)[number], kind: 'kept' | 'removed', dirs: { dir: string; list: string }) {
      const { dir } = dirs;
      const local = join(dir, '.siteorigin');
      const path = entryDocPath('posts', 'en_new1');
      const first = await open(dir);
      expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
      await close(first);
      let record = readFileSync(join(local, SAVED_DOCUMENTS_FILE), 'utf8');
      let list = readFileSync(join(local, 'history', 'history.json'), 'utf8');
      let state = readFileSync(join(local, 'state.json'), 'utf8');
      if (kind === 'kept') {
        // A step since, its record not come yet.
        const second = await open(dir);
        expect((await second.apply({ operations: [{ type: 'site.update', name: 'Bistro' }] }, { label: 'Rename' })).ok).toBe(true);
        const { revision } = second;
        await close(second);
        list = readFileSync(join(local, 'history', 'history.json'), 'utf8');
        state = JSON.stringify({ ...JSON.parse(state), revision });
      } else {
        // Made and then removed by a source's sync, with no step: the record is from between the two.
        const was = JSON.parse(record);
        record = JSON.stringify({ ...was, applied: [], revision: was.revision + 1 });
        list = JSON.stringify({ ...JSON.parse(list), entries: [], cursor: 0 });
        state = JSON.stringify({ ...JSON.parse(state), revision: was.revision + 2 });
      }
      const blobs = join(dir, '..', 'blobs');
      cpSync(join(local, 'history', 'blobs'), blobs, { recursive: true });
      rmSync(local, { recursive: true });
      rmSync(join(dir, path));
      const come = (when: (typeof WHEN)[number]) => {
        mkdirSync(join(local, 'history', 'blobs'), { recursive: true });
        if (when === 'during') cpSync(blobs, join(local, 'history', 'blobs'), { recursive: true });
        if (order.record === when) writeFileSync(join(local, SAVED_DOCUMENTS_FILE), record);
        if (order.list === when) writeFileSync(join(local, 'history', 'history.json'), list);
        if (order.state === when) writeFileSync(join(local, 'state.json'), state);
      };
      come('before');
      const s = await open(dir);
      for (let n = 0; n < order.edits; n++)
        expect((await s.apply({ operations: [{ type: 'site.update', name: `Name ${n}` }] }, { label: 'Rename' })).ok).toBe(true);
      come('during');
      await close(s);
      come('after');
      const again = await open(dir);
      return { missing: again.missingHeld(), path };
    }

    it.each(orders)('holds a missing post: record $record, list $list, state $state, $edits edits', async (order) => {
      const opening = comeBack(order, 'kept', await project());
      // The list took the place of one the session wrote at a later revision, and no record names the revision it has: it
      // can't be told from an earlier copy, so the project opens read-only and everything is left as it is.
      const later =
        order.record === 'before'
          ? order.list !== 'before'
          : order.record === 'during' && order.state === 'before' && order.list === 'after';
      const unknown = order.edits > 0 && later;
      if (unknown) return expect(opening).rejects.toThrow(HISTORY_BEHIND);
      const { missing, path } = await opening;
      expect(missing).toEqual([path]);
    });

    // The same files as where a missing post's project had an unrelated save since, so it is asked about: as it is where
    // all of them are there at opening, with nothing lost.
    it.each(orders.filter((o) => o.record !== 'after' && o.list === 'before'))(
      'asks about a post removed with no step: record $record, list $list, state $state, $edits edits',
      async (order) => {
        const { missing, path } = await comeBack(order, 'removed', await project());
        expect(missing).toEqual(order.record === 'before' ? [path] : []);
      }
    );
  });

  it.each(['an unrelated save', 'an unrelated step undone for another'])(
    'keeps a post no step names, its record there at opening and its list come back after %s',
    async (since) => {
      const { dir, list } = await project();
      const local = join(dir, '.siteorigin');
      const record = join(local, SAVED_DOCUMENTS_FILE);
      const first = await open(dir);
      expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
      await close(first);
      const path = entryDocPath('posts', 'en_new1');
      const was = JSON.parse(readFileSync(record, 'utf8'));
      const steps = JSON.parse(readFileSync(list, 'utf8'));
      // The step that made it aged out of Undo.
      const entries = steps.entries.filter((e: { docs: object }) => !Object.hasOwn(e.docs, path));
      const undone = since.includes('undone');
      const applied = entries.map((e: { id: string }) => e.id);
      writeFileSync(record, JSON.stringify({ ...was, applied: undone ? [...applied, 'h_gone1'] : applied }));
      const revision = was.revision + 1;
      const listed = JSON.stringify({ ...steps, entries, cursor: entries.length, revision: undone ? revision : steps.revision });
      const kept = join(dir, '..', 'kept');
      renameSync(join(local, 'history'), kept);
      rmSync(join(dir, path));
      const s = await open(dir);
      cpSync(kept, join(local, 'history'), { recursive: true });
      writeFileSync(list, listed);
      writeFileSync(join(local, 'state.json'), JSON.stringify({ revision }));
      await close(s);
      const again = await open(dir);
      expect(again.missingHeld()).toEqual([path]);
      expect(again.state.collections.posts?.entries.en_new1?.title).toBe('New');
      expect(readFileSync(list, 'utf8')).toBe(listed);
    }
  );

  it.each(['back', 'there at opening'])(
    'keeps a post added outside the app that one of two records of the same revision names, the one %s',
    async (named) => {
      const { dir } = await project();
      const local = join(dir, '.siteorigin');
      const record = join(local, SAVED_DOCUMENTS_FILE);
      const first = await open(dir);
      expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
      await close(first);
      const path = entryDocPath('posts', 'en_new1');
      const later = JSON.parse(readFileSync(record, 'utf8'));
      const { [path]: hash, ...docs } = later.docs;
      expect(hash).toBeDefined();
      const steps = JSON.parse(readFileSync(join(local, 'history', 'history.json'), 'utf8'));
      const entries = steps.entries.filter((e: { docs: object }) => !Object.hasOwn(e.docs, path));
      const applied = entries.map((e: { id: string }) => e.id);
      const listed = JSON.stringify({ ...steps, entries, cursor: entries.length });
      const kept = join(dir, '..', 'kept');
      renameSync(join(local, 'history'), kept);
      rmSync(join(dir, path));
      const without = JSON.stringify({ ...later, applied, docs });
      const withIt = JSON.stringify({ ...later, applied });
      writeFileSync(record, named === 'back' ? without : withIt);
      const s = await open(dir);
      cpSync(kept, join(local, 'history'), { recursive: true });
      writeFileSync(join(local, 'history', 'history.json'), listed);
      writeFileSync(record, named === 'back' ? withIt : without);
      await close(s);
      const again = await open(dir);
      expect(named === 'back' ? copiesOf(again, dir, path) : again.missingHeld()).toEqual(named === 'back' ? ['New'] : [path]);
    }
  );

  it('keeps a post made again after the command-line tool removed it, as a later record that came back names it', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const record = join(local, SAVED_DOCUMENTS_FILE);
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const path = entryDocPath('posts', 'en_new1');
    const was = JSON.parse(readFileSync(record, 'utf8'));
    const steps = JSON.parse(readFileSync(list, 'utf8'));
    const bytes = readFileSync(join(dir, path));
    const files = [
      { path, before: bytes.toString('base64'), beforeSha256: createHash('sha256').update(bytes).digest('hex'), afterSha256: null }
    ];
    const entry = { id: 'tx1', command: 'entry remove', operations: [], at: new Date().toISOString(), files };
    mkdirSync(join(local, 'cli-journal'), { recursive: true });
    writeFileSync(
      join(local, 'cli-journal', 'history.json'),
      JSON.stringify({ schemaVersion: 1, lastTransactionId: 'tx1', entries: [entry] })
    );
    rmSync(list);
    rmSync(join(dir, path));
    const s = await open(dir);
    // Removed on purpose, as the record there tells with the tool's journal.
    expect(s.missingHeld()).toEqual([]);
    const revision = was.revision + 1;
    writeFileSync(record, JSON.stringify({ ...was, revision, listed: revision, cli: 'tx1' }));
    writeFileSync(list, JSON.stringify({ ...steps, revision }));
    await close(s);
    const again = await open(dir);
    expect(again.missingHeld()).toEqual([path]);
    expect(again.state.collections.posts?.entries.en_new1?.title).toBe('New');
  });

  it('keeps the text of a missing post known at opening, where a record of the same revision came back with another', async () => {
    const { dir } = await project();
    const local = join(dir, '.siteorigin');
    const record = join(local, SAVED_DOCUMENTS_FILE);
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const earlier = readFileSync(record);
    const path = entryDocPath('posts', 'en_new1');
    // Changed outside the app, which History tells nothing of.
    writeFileSync(join(dir, path), readFileSync(join(dir, path), 'utf8').replace('"New"', '"Newer"'));
    await close(await open(dir));
    const later = readFileSync(record);
    const revisions = [earlier, later].map((r) => JSON.parse(String(r)).revision);
    if (revisions[0] !== revisions[1]) writeFileSync(record, JSON.stringify({ ...JSON.parse(String(later)), revision: revisions[0] }));
    const kept = join(dir, '..', 'kept');
    renameSync(join(local, 'history'), kept);
    rmSync(join(dir, path));
    const s = await open(dir);
    cpSync(kept, join(local, 'history'), { recursive: true });
    writeFileSync(record, earlier);
    await close(s);
    const again = await open(dir);
    expect(again.state.collections.posts?.entries.en_new1?.title).toBe('Newer');
  });

  it('counts a post known missing for backups though a later state.json came before its list', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    const { revision } = first;
    await close(first);
    const path = entryDocPath('posts', 'en_new1');
    rmSync(list);
    rmSync(join(local, 'history', 'blobs'), { recursive: true });
    rmSync(join(dir, path));
    for (let i = 0; i < 2; i++) {
      const s = await open(dir);
      expect(s.missingHeld()).toEqual([path]);
      writeFileSync(join(local, 'state.json'), JSON.stringify({ revision: revision + 1 }));
      await s.collectGarbage();
      expect(s.missingHeld()).toEqual([path]);
      await close(s);
    }
  });

  it('counts a post known missing for backups at the opening after, with the session’s own list there', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const record = join(local, SAVED_DOCUMENTS_FILE);
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const path = entryDocPath('posts', 'en_new1');
    const was = JSON.parse(readFileSync(record, 'utf8'));
    rmSync(list);
    rmSync(join(local, 'history', 'blobs'), { recursive: true });
    rmSync(join(dir, path));
    const s = await open(dir);
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Bistro' }] }, { label: 'Rename' })).ok).toBe(true);
    // A later record and a later state.json still come, their list not yet.
    const revision = s.revision + 5;
    writeFileSync(record, JSON.stringify({ ...was, revision, listed: revision }));
    writeFileSync(join(local, 'state.json'), JSON.stringify({ revision: revision + 1 }));
    await close(s);
    for (let i = 0; i < 2; i++) {
      const again = await open(dir);
      expect(again.missingHeld()).toEqual([path]);
      await close(again);
    }
  });

  it.each(['a later record that never had it', 'a later state.json, its list not yet'])(
    'offers a post known missing at opening once its text came back, with %s',
    async (came) => {
      const { dir, list } = await project();
      const local = join(dir, '.siteorigin');
      const record = join(local, SAVED_DOCUMENTS_FILE);
      const first = await open(dir);
      expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
      await close(first);
      const path = entryDocPath('posts', 'en_new1');
      const was = JSON.parse(readFileSync(record, 'utf8'));
      const steps = JSON.parse(readFileSync(list, 'utf8'));
      // Added outside the app, so no step names it.
      const entries = steps.entries.filter((e: { docs: object }) => !Object.hasOwn(e.docs, path));
      const applied = entries.map((e: { id: string }) => e.id);
      writeFileSync(record, JSON.stringify({ ...was, applied }));
      const kept = join(dir, '..', 'kept');
      renameSync(join(local, 'history'), kept);
      rmSync(join(dir, path));
      const s = await open(dir);
      expect(s.missingHeld()).toEqual([path]);
      cpSync(join(kept, 'blobs'), join(local, 'history', 'blobs'), { recursive: true });
      if (came.includes('record')) {
        const { [path]: _, ...docs } = was.docs;
        writeFileSync(record, JSON.stringify({ ...was, applied, docs, revision: was.revision + 1 }));
        writeFileSync(list, JSON.stringify({ ...steps, entries, cursor: entries.length }));
      } else writeFileSync(join(local, 'state.json'), JSON.stringify({ revision: was.revision + 1 }));
      await close(s);
      const again = await open(dir);
      expect(again.conflicts.map((c) => c.path)).toEqual([path]);
      expect(again.state.collections.posts?.entries.en_new1?.title).toBe('New');
    }
  );

  it('counts a post for backups that a record names which came back after a later state.json', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const record = join(local, SAVED_DOCUMENTS_FILE);
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    const { revision } = first;
    await close(first);
    const came = readFileSync(record);
    const path = entryDocPath('posts', 'en_new1');
    for (const gone of [record, list, join(dir, path)]) rmSync(gone);
    writeFileSync(join(local, 'state.json'), JSON.stringify({ revision: revision + 1 }));
    const s = await open(dir);
    writeFileSync(record, came);
    await s.collectGarbage();
    expect(s.missingHeld()).toEqual([path]);
  });

  it('keeps a missing post where the command-line tool removed another text of it than the one recorded', async () => {
    const { dir } = await project();
    const local = join(dir, '.siteorigin');
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const path = entryDocPath('posts', 'en_new1');
    const older = readFileSync(join(dir, path), 'utf8').replace('"New"', '"Old"');
    const kept = join(dir, '..', 'kept');
    renameSync(join(local, 'history'), kept);
    rmSync(join(dir, path));
    const s = await open(dir);
    expect(s.missingHeld()).toEqual([path]);
    cpSync(kept, join(local, 'history'), { recursive: true });
    const beforeSha256 = createHash('sha256').update(older).digest('hex');
    const files = [{ path, before: Buffer.from(older).toString('base64'), beforeSha256, afterSha256: null }];
    const entry = { id: 'tx1', command: 'entry remove', operations: [], at: new Date().toISOString(), files };
    mkdirSync(join(local, 'cli-journal'), { recursive: true });
    writeFileSync(
      join(local, 'cli-journal', 'history.json'),
      JSON.stringify({ schemaVersion: 1, lastTransactionId: 'tx1', entries: [entry] })
    );
    await close(s);
    const again = await open(dir);
    expect(again.missingHeld()).toEqual([path]);
    expect(again.state.collections.posts?.entries.en_new1?.title).toBe('New');
  });

  it('keeps the later text of a missing post a session without a list recorded, beside the earlier one', async () => {
    const { dir, list } = await project();
    const local = join(dir, '.siteorigin');
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const path = entryDocPath('posts', 'en_new1');
    const kept = join(dir, '..', 'kept');
    renameSync(join(local, 'history'), kept);
    // Changed outside the app, then opened and closed with no list there.
    writeFileSync(join(dir, path), readFileSync(join(dir, path), 'utf8').replace('"New"', '"Newer"'));
    await close(await open(dir));
    const later = join(dir, '..', 'later');
    renameSync(join(local, 'history'), later);
    rmSync(join(dir, path));
    const s = await open(dir);
    expect(s.missingHeld()).toEqual([path]);
    for (const from of [later, kept]) cpSync(join(from, 'blobs'), join(local, 'history', 'blobs'), { recursive: true });
    cpSync(join(kept, 'history.json'), list);
    await close(s);
    const again = await open(dir);
    expect(again.missingHeld()).toEqual([path]);
    expect(again.state.collections.posts?.entries.en_new1?.title).toBe('Newer');
  });

  it('keeps the session’s own edit where another’s list, record and, after it closed, later state.json came', async () => {
    const { dir } = await project();
    const local = join(dir, '.siteorigin');
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const path = entryDocPath('posts', 'en_new1');
    const text = readFileSync(join(dir, path));
    const second = await open(dir);
    expect(
      (await second.apply({ operations: [{ type: 'entry.remove', collectionId: 'posts', entryId: 'en_new1' }] }, { label: 'Delete' })).ok
    ).toBe(true);
    await close(second);
    const kept = join(dir, '..', 'kept');
    renameSync(local, kept);
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
    const s = await open(dir);
    const change = { type: 'entry.update', collectionId: 'posts', entryId: 'en_new1', title: 'Mine' } as const;
    expect((await s.apply({ operations: [change] }, { label: 'Edit' })).ok).toBe(true);
    cpSync(join(kept, 'history'), join(local, 'history'), { recursive: true });
    cpSync(join(kept, SAVED_DOCUMENTS_FILE), join(local, SAVED_DOCUMENTS_FILE));
    rmSync(join(dir, path));
    await close(s);
    const { revision } = JSON.parse(readFileSync(join(local, SAVED_DOCUMENTS_FILE), 'utf8'));
    writeFileSync(join(local, 'state.json'), JSON.stringify({ revision: revision + 1 }));
    const again = await open(dir);
    expect(again.missingHeld()).toEqual([path]);
    expect(again.state.collections.posts?.entries.en_new1?.title).toBe('Mine');
  });

  it('holds a note the list tells of that only an AI request put back had written since', async () => {
    const { dir, list } = await project();
    const task = (title: string) => ({ type: 'task.add', taskId: 'task_photos01', title }) as const;
    const first = await open(dir);
    expect((await first.apply({ operations: [task('Add photos')] }, { label: 'To-do' })).ok).toBe(true);
    await close(first);
    const local = join(dir, '.siteorigin');
    const kept = join(dir, '..', 'kept');
    renameSync(local, kept);
    rmSync(join(dir, TASKS_FILE));
    const s = await open(dir);
    expect(await s.beginRun('run_undo1')).toBeNull();
    const ops = [task('By the AI')];
    const opts = { label: 'AI', source: 'ai', runId: 'run_undo1', history: false, taskWrite: { ops } } as const;
    expect((await s.apply({ operations: ops }, opts)).ok).toBe(true);
    await s.abortRun('run_undo1');
    cpSync(join(kept, 'history', 'blobs'), join(local, 'history', 'blobs'), { recursive: true });
    cpSync(join(kept, 'history', 'history.json'), list);
    await close(s);
    const again = await open(dir);
    expect(again.missingHeld()).toEqual([TASKS_FILE]);
    expect(JSON.stringify(again.state.tasks)).toContain('Add photos');
  });

  it('holds a note the list tells of that was written and cleared since, where both were undone', async () => {
    const { dir, list } = await project();
    const brief = (description: string) => ({ type: 'brief.update', description, notes: '' }) as const;
    const first = await open(dir);
    expect((await first.apply({ operations: [brief('A bistro')] }, { label: 'Brief' })).ok).toBe(true);
    await close(first);
    const local = join(dir, '.siteorigin');
    const kept = join(dir, '..', 'kept');
    renameSync(local, kept);
    rmSync(join(dir, BRIEF_FILE));
    const s = await open(dir);
    for (const text of ['A cafe', '']) expect((await s.apply({ operations: [brief(text)] }, { label: 'Brief' })).ok).toBe(true);
    // Recorded part way, as a sweep does.
    await s.collectGarbage();
    for (let i = 0; i < 2; i++) expect((await s.undo()).ok).toBe(true);
    cpSync(join(kept, 'history', 'blobs'), join(local, 'history', 'blobs'), { recursive: true });
    cpSync(join(kept, 'history', 'history.json'), list);
    await close(s);
    const again = await open(dir);
    expect(again.missingHeld()).toEqual([BRIEF_FILE]);
  });

  it('brings back no note written again and cleared after an opening without local state', async () => {
    const { dir, list } = await project();
    const brief = (description: string) => ({ type: 'brief.update', description, notes: '' }) as const;
    const first = await open(dir);
    expect((await first.apply({ operations: [brief('A bistro')] }, { label: 'Brief' })).ok).toBe(true);
    await close(first);
    const original = readFileSync(list);
    rmSync(join(dir, '.siteorigin'), { recursive: true });
    rmSync(join(dir, BRIEF_FILE));
    const s = await open(dir);
    for (const text of ['A cafe', '']) expect((await s.apply({ operations: [brief(text)] }, { label: 'Brief' })).ok).toBe(true);
    writeFileSync(list, original);
    await close(s);
    const again = await open(dir);
    expect(again.missingHeld()).toEqual([]);
    expect(again.state.brief).toBeUndefined();
  });

  it('brings back nothing removed of what a sync brought after an opening without local state', async () => {
    const { dir, list } = await project();
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const original = readFileSync(list);
    const path = entryDocPath('posts', 'en_new1');
    const post = readFileSync(join(dir, path));
    rmSync(join(dir, '.siteorigin'), { recursive: true });
    rmSync(join(dir, path));
    const s = await open(dir);
    writeFileSync(join(dir, path), post);
    expect(await s.reloadChanged([path])).toEqual({ ok: true });
    const remove = { type: 'entry.remove', collectionId: 'posts', entryId: 'en_new1' } as const;
    expect((await s.apply({ operations: [remove] }, { label: 'Delete New' })).ok).toBe(true);
    writeFileSync(list, original);
    await close(s);
    // However the list is ordered against the session's own, the post stays removed.
    const again = await open(dir);
    expect(again.state.collections.posts?.entries.en_new1).toBeUndefined();
    expect(again.missingHeld()).toEqual([]);
  });

  it('records what a save removed though the list was found back while it was at work', async () => {
    const { dir, list } = await project();
    const restore = lose(list, 'removed');
    const s = await open(dir);
    expect((await edit(s, 'en_new1', 'New')).ok).toBe(true);
    const inner = s as unknown as { removeCanonical(path: string): Promise<void>; listStillOwn(): Promise<boolean> };
    const real = inner.removeCanonical.bind(s);
    let found: boolean | null = null;
    inner.removeCanonical = async (path) => {
      restore();
      // As the preview asks, outside the command at work.
      found = await inner.listStillOwn();
      return real(path);
    };
    const remove = { type: 'entry.remove', collectionId: 'posts', entryId: 'en_new1' } as const;
    expect((await s.apply({ operations: [remove] }, { label: 'Delete New' })).ok).toBe(true);
    expect(found).toBe(false);
    await close(s);
    const again = await open(dir);
    expect(again.state.collections.posts?.entries.en_new1).toBeUndefined();
    expect(again.missingHeld()).toEqual([]);
  });

  it('never takes an earlier list of its own for one that came back, however many it wrote since', async () => {
    const { dir, list } = await project();
    rmSync(join(dir, '.siteorigin'), { recursive: true });
    const s = await open(dir);
    expect((await edit(s, 'en_many0', 'N0')).ok).toBe(true);
    const first = readFileSync(list);
    for (let i = 1; i <= 10; i++) expect((await edit(s, `en_many${i}`, `N${i}`)).ok).toBe(true);
    const last = readFileSync(list);
    writeFileSync(list, first);
    await close(s);
    expect(s.readOnly).toBeNull();
    await expect(ProjectSession.open(dir, 'this-window')).rejects.toThrow(HISTORY_BEHIND);
    writeFileSync(list, last);
    expect((await open(dir)).historyInfo().undoLabel).toBe('New N10');
  }, 30_000);

  it('still tells a document a sync removed as it put the list back, though it was read again meanwhile', async () => {
    const { dir, list } = await project();
    const restore = lose(list, 'removed');
    const s = await open(dir);
    expect((await edit(s, 'en_new1', 'New')).ok).toBe(true);
    const path = entryDocPath('posts', 'en_new1');
    restore();
    rmSync(join(dir, path));
    await s.reloadChanged([path]);
    await s.reloadChanged([path]);
    expect(s.readOnly).toMatchObject({ reason: HISTORY_RETURNED });
    await close(s);
    const again = await open(dir);
    expect(again.state.collections.posts?.entries.en_new1?.title).toBe('New');
    expect(again.missingHeld()).toEqual([path]);
  });

  it('waits for the list lost last when a second one is lost, and brings back nothing deleted meanwhile', async () => {
    const { dir, list } = await project();
    lose(list, 'removed');
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const second = readFileSync(list);
    rmSync(list);
    const s = await open(dir);
    const remove = { type: 'entry.remove', collectionId: 'posts', entryId: 'en_new1' } as const;
    expect((await s.apply({ operations: [remove] }, { label: 'Delete New' })).ok).toBe(true);
    writeFileSync(list, second);
    expect((await s.undo()).ok).toBe(false);
    await close(s);
    const again = await open(dir);
    expect(again.readOnly).toBeNull();
    expect(again.state.collections.posts?.entries.en_new1).toBeUndefined();
    expect(again.missingHeld()).toEqual([]);
    expect(again.historyInfo().undoLabel).toBe('New New');
  });

  it('keeps the step of a change made outside the app when its list could not be written, for the next save', async () => {
    const { dir } = await project();
    const s = await open(dir);
    const site = join(dir, 'siteorigin', 'site.json');
    writeFileSync(site, readFileSync(site, 'utf8').replace('"Cafe"', '"Bistro"'));
    const real = fsp.rename.bind(fsp);
    let failed = 0;
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('history.json') && ++failed) throw Object.assign(new Error('no'), { code: 'EIO' });
      return real(from, to);
    });
    await s.reloadChanged(['siteorigin/site.json']).catch(() => undefined);
    expect(failed).toBeGreaterThan(0);
    vi.restoreAllMocks();
    expect((await edit(s, 'en_next1', 'Next')).ok).toBe(true);
    await close(s);
    const again = await open(dir);
    expect(
      again
        .historyInfo()
        .entries.map((e) => e.label)
        .slice(-2)
    ).toEqual(['External change', 'New Next']);
    expect((await again.undo()).ok).toBe(true);
    expect((await again.undo()).ok).toBe(true);
    expect(again.state.site.name).toBe('Cafe');
  });

  it('never brings back a document deleted before a list nothing had recorded arrived', async () => {
    const { dir, list } = await project();
    const first = await open(dir);
    expect((await edit(first, 'en_new1', 'New')).ok).toBe(true);
    await close(first);
    const original = readFileSync(list);
    // A sync brought the documents first: none of the project's local state is here yet.
    rmSync(join(dir, '.siteorigin'), { recursive: true });
    const s = await open(dir);
    const remove = { type: 'entry.remove', collectionId: 'posts', entryId: 'en_new1' } as const;
    expect((await s.apply({ operations: [remove] }, { label: 'Delete New' })).ok).toBe(true);
    writeFileSync(list, original);
    expect((await s.undo()).ok).toBe(false);
    await close(s);
    const again = await open(dir);
    expect(again.readOnly).toBeNull();
    expect(again.historyInfo().undoLabel).toBe('New New');
    expect(again.state.collections.posts?.entries.en_new1).toBeUndefined();
    expect(again.missingHeld()).toEqual([]);
  });

  it('never brings back a document deleted before the awaited list came back, as the session closes or after a crash', async () => {
    const { dir, list } = await project();
    const restore = lose(list, 'removed');
    const s = await open(dir);
    expect((await edit(s, 'en_gone1', 'Gone')).ok).toBe(true);
    await s.collectGarbage();
    const remove = { type: 'entry.remove', collectionId: 'posts', entryId: 'en_gone1' } as const;
    expect((await s.apply({ operations: [remove] }, { label: 'Delete Gone' })).ok).toBe(true);
    restore();
    expect((await s.undo()).ok).toBe(false);
    // Stopped before it closes, the record still names the document.
    const crashed = join(dir, '..', 'crashed');
    cpSync(dir, crashed, { recursive: true });
    rmSync(join(crashed, '.siteorigin', 'lock.json'), { force: true });
    expect(readFileSync(join(crashed, '.siteorigin', SAVED_DOCUMENTS_FILE), 'utf8')).toContain('en_gone1');
    await close(s);
    expect(readFileSync(join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE), 'utf8')).not.toContain('en_gone1');
    for (const at of [crashed, dir]) {
      const again = await open(at);
      expect(again.state.collections.posts?.entries.en_gone1).toBeUndefined();
      expect(again.missingHeld()).toEqual([]);
      await undoesTheDelete(again);
    }
  });

  it('takes a list emptied as its own is written for one it can’t read, never for one that came back', async () => {
    const { dir, list } = await project();
    lose(list, 'removed');
    const s = await open(dir);
    expect((await edit(s, 'en_one1', 'One')).ok).toBe(true);
    s.once('changed', () => writeFileSync(list, '\n'));
    await expect(edit(s, 'en_two1', 'Two')).rejects.toThrow(/could not be read/);
    expect(s.saveUnfinished).toBe(true);
    expect(s.readOnly).toBeNull();
  });

  it('keeps a step whose list is in place though its folder could not be flushed', async () => {
    const { dir } = await project();
    const s = await open(dir);
    const site = join(dir, 'siteorigin', 'site.json');
    writeFileSync(site, readFileSync(site, 'utf8').replace('"Cafe"', '"Bistro"'));
    const inner = s as unknown as { installHistory(h: object): Promise<void>; history: { entries: object[] } };
    const real = fsp.rename.bind(fsp);
    let landed = false;
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      await real(from, to);
      if (String(to).endsWith('history.json')) landed = true;
    });
    const openReal = fsp.open.bind(fsp) as (...a: unknown[]) => Promise<unknown>;
    vi.spyOn(fsp, 'open').mockImplementation((async (path: unknown, ...rest: unknown[]) => {
      if (landed && String(path) === join(dir, '.siteorigin', 'history')) throw Object.assign(new Error('flush'), { code: 'EIO' });
      return openReal(path, ...rest);
    }) as unknown as typeof fsp.open);
    await s.reloadChanged(['siteorigin/site.json']).catch(() => undefined);
    expect(landed).toBe(true);
    vi.restoreAllMocks();
    expect(inner.history.entries.at(-1)).toMatchObject({ label: 'External change' });
  });

  it('keeps the note changes of an Undo in its journal when a list comes back as its own is written', async () => {
    const { dir, list } = await project();
    const restore = lose(list, 'removed');
    const s = await open(dir);
    expect(await s.beginRun('run_note2')).toBeNull();
    const renamed = await s.apply(
      { operations: [{ type: 'site.update', name: 'By the AI' }] },
      { label: 'AI', source: 'ai', runId: 'run_note2', history: false }
    );
    expect(renamed.ok).toBe(true);
    const changes = [{ kind: 'resolve' as const, id: 'n-back0002', resolved: true }];
    expect(await s.completeRun('AI: rename', undefined, undefined, changes)).toBe(true);
    await s.notesApplied(s.notesPending().map((p) => p.id));
    expect(s.notesPending()).toEqual([]);
    s.once('changed', restore);
    await s.undo().catch(() => undefined);
    expect(s.readOnly).toMatchObject({ reason: HISTORY_RETURNED });
    expect(existsSync(join(dir, '.siteorigin', 'journal.json'))).toBe(true);
    await close(s);
    const again = await open(dir);
    expect(again.state.site.name).toBe('Cafe');
    expect(again.notesPending()).toEqual([expect.objectContaining({ direction: 'back', changes })]);
    await undoesTheDelete(again);
  });

  it('never shows History a change to it that was refused', async () => {
    const { dir, list } = await project();
    const restore = lose(list, 'removed');
    const s = await open(dir);
    expect((await edit(s, 'en_one1', 'One')).ok).toBe(true);
    const before = s.historyInfo();
    const shown: unknown[] = [];
    s.on('history', () => shown.push(s.historyInfo().entries));
    restore();
    const inner = s as unknown as { history: object; installHistory(h: object): Promise<void> };
    await expect(inner.installHistory({ ...inner.history, entries: [], cursor: 0 })).rejects.toThrow(HISTORY_RETURNED);
    expect(shown).toEqual([before.entries]);
    expect(s.historyInfo().entries).toEqual(before.entries);
  });

  it('announces a change made outside the app though a list came back as its step was kept', async () => {
    const { dir, list } = await project();
    const restore = lose(list, 'removed');
    const s = await open(dir);
    const site = join(dir, 'siteorigin', 'site.json');
    writeFileSync(site, readFileSync(site, 'utf8').replace('"Cafe"', '"Bistro"'));
    const told: number[] = [];
    s.on('changed', (ev: { revision: number }) => told.push(ev.revision));
    const ran = asListIsStaged(list, restore);
    expect(await s.reloadChanged(['siteorigin/site.json'])).toEqual({ ok: true });
    expect(ran()).toBe(true);
    expect(s.state.site.name).toBe('Bistro');
    expect(told).toEqual([s.revision]);
    expect(s.readOnly).toMatchObject({ reason: HISTORY_RETURNED });
  });

  it('opens for editing once a list that can’t be put right is moved out of the project', async () => {
    const { dir, list } = await project();
    writeFileSync(list, '');
    await expect(ProjectSession.open(dir, 'this-window')).rejects.toThrow(/move it out of the project folder/);
    renameSync(list, join(dir, '..', 'history.json'));
    const s = await open(dir);
    expect((await edit(s, 'en_one1', 'One')).ok).toBe(true);
    await close(s);
    expect((await (await open(dir)).undo()).ok).toBe(true);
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
