/**
 * Opening a project whose bookkeeping records are damaged (#6421): the project's revision (state.json), History's list
 * and the manifest of the files the website is generated into. The documents are whole, so the site opens from them:
 * the damaged record is kept, set aside, and named as the project opens; what it stood for is taken as missing.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { ProjectSession } from '../../src/main/project/session';

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const DRAFT = 'en_ticket1';

async function open(dir: string): Promise<ProjectSession> {
  const s = await ProjectSession.open(dir, 'this-window');
  sessions.push(s);
  return s;
}
async function close(s: ProjectSession) {
  sessions.splice(sessions.indexOf(s), 1);
  await s.close();
}

const RECORDS = {
  state: '.siteorigin/state.json',
  history: '.siteorigin/history/history.json',
  manifest: 'siteorigin/generated-manifest.json'
} as const;
type RecordName = keyof typeof RECORDS;

/** A closed project with a draft edited twice, so Undo has a step to take back. */
async function project(): Promise<string> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'so-damaged-records-')));
  dirs.push(root);
  const dir = join(root, 'site');
  const state = applyOperations(createStarterState('blank', 'Cafe', false), [{ type: 'collection.create', collectionId: 'posts' }]).state;
  await (await ProjectSession.create(dir, state)).close();
  const s = await open(dir);
  const made = await s.apply(
    {
      operations: [
        { type: 'entry.create', collectionId: 'posts', entryId: DRAFT, title: 'Ticket order 560', publishedAt: '2026-06-01', draft: true }
      ]
    },
    { label: 'New post' }
  );
  expect(made.ok).toBe(true);
  const edited = await s.apply(
    { operations: [{ type: 'entry.update', collectionId: 'posts', entryId: DRAFT, title: 'Ticket order 677' }] },
    { label: 'Rename post' }
  );
  expect(edited.ok).toBe(true);
  await close(s);
  return dir;
}

/** The files kept in .siteorigin/recovery, by name. */
const recovery = (dir: string) => readdirSync(join(dir, '.siteorigin', 'recovery'));

describe('opening with a damaged record', () => {
  it.each<[RecordName, string]>([
    ['state', 'truncated'],
    ['history', 'truncated'],
    ['manifest', 'truncated'],
    ['state', 'null'],
    ['history', 'null'],
    ['manifest', 'null'],
    ['manifest', 'no files']
  ])('opens the site from its documents and keeps the %s record (%s)', async (record, how) => {
    const dir = await project();
    const path = join(dir, RECORDS[record]);
    const whole = readFileSync(path, 'utf8');
    const damaged = how === 'truncated' ? whole.slice(0, 10) : how === 'null' ? 'null' : '{"generator":1}';
    writeFileSync(path, damaged);
    const s = await open(dir);
    expect(s.state.collections.posts?.entries[DRAFT]?.title).toBe('Ticket order 677');
    // Named as the project opens.
    const notes = [...s.recoveryNotes, ...s.openNotes];
    expect(notes.some((n) => n.includes(RECORDS[record]))).toBe(true);
    // Kept byte for byte where the note says.
    const kept = recovery(dir).filter((n) => n.includes('damaged'));
    expect(kept).toHaveLength(1);
    expect(notes.some((n) => n.includes(kept[0]))).toBe(true);
    expect(readFileSync(join(dir, '.siteorigin', 'recovery', kept[0]), 'utf8')).toBe(damaged);
    // History's own steps are gone with its list; the others still undo.
    if (record === 'history') expect(s.historyInfo().entries).toEqual([]);
    else {
      expect((await s.undo()).ok).toBe(true);
      expect(s.state.collections.posts?.entries[DRAFT]?.title).toBe('Ticket order 560');
      expect((await s.redo()).ok).toBe(true);
    }
    // A later edit saves, and the project reopens without a note.
    const after = await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'posts', entryId: DRAFT, title: 'Ticket order 701' }] },
      { label: 'Rename post' }
    );
    expect(after.ok).toBe(true);
    await close(s);
    const again = await open(dir);
    expect([...again.recoveryNotes, ...again.openNotes]).toEqual([]);
    expect(again.state.collections.posts?.entries[DRAFT]?.title).toBe('Ticket order 701');
  });

  it('keeps every saved copy History named when its list is set aside', async () => {
    const dir = await project();
    const blobDir = join(dir, '.siteorigin', 'history', 'blobs');
    const stored = readdirSync(blobDir);
    expect(stored.length).toBeGreaterThan(0);
    const list = join(dir, RECORDS.history);
    writeFileSync(list, readFileSync(list, 'utf8').slice(0, 10));
    const s = await open(dir);
    await s.collectGarbage();
    // A new list is written, and the next opening still keeps them while the damaged one is kept.
    const after = await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'posts', entryId: DRAFT, title: 'Ticket order 701' }] },
      { label: 'Rename post' }
    );
    expect(after.ok).toBe(true);
    await close(s);
    const again = await open(dir);
    await again.collectGarbage();
    // Its new list is its own to write, though what the damaged one named is still kept.
    const more = await again.apply(
      { operations: [{ type: 'entry.update', collectionId: 'posts', entryId: DRAFT, title: 'Ticket order 702' }] },
      { label: 'Rename post' }
    );
    expect(more.ok).toBe(true);
    expect((await again.undo()).ok).toBe(true);
    expect(again.state.collections.posts?.entries[DRAFT]?.title).toBe('Ticket order 701');
    await close(again);
    expect(readdirSync(blobDir)).toEqual(expect.arrayContaining(stored));
  });

  it('never writes over a generated file edited by hand when the manifest is set aside', async () => {
    const dir = await project();
    const manifestPath = join(dir, RECORDS.manifest);
    const claimed = Object.keys((JSON.parse(readFileSync(manifestPath, 'utf8')) as { files: object }).files);
    const page = claimed.find((p) => p.endsWith('+page.svelte'));
    expect(page).toBeDefined();
    const mine = '<p>Edited by hand</p>\n';
    writeFileSync(join(dir, page!), mine);
    writeFileSync(manifestPath, '{"generat');
    const s = await open(dir);
    expect(s.state.collections.posts?.entries[DRAFT]?.title).toBe('Ticket order 677');
    expect(readFileSync(join(dir, page!), 'utf8')).toBe(mine);
    const after = await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'posts', entryId: DRAFT, title: 'Ticket order 701' }] },
      { label: 'Rename post' }
    );
    expect(after.ok).toBe(true);
    expect(readFileSync(join(dir, page!), 'utf8')).toBe(mine);
    expect(existsSync(manifestPath)).toBe(true);
  });

  it('claims its own generated files again when the manifest is set aside', async () => {
    const dir = await project();
    const manifestPath = join(dir, RECORDS.manifest);
    const claimed = Object.keys((JSON.parse(readFileSync(manifestPath, 'utf8')) as { files: object }).files).sort();
    writeFileSync(manifestPath, '{"generat');
    const s = await open(dir);
    expect(s.conflicts).toEqual([]);
    await close(s);
    const now = Object.keys((JSON.parse(readFileSync(manifestPath, 'utf8')) as { files: object }).files).sort();
    expect(now).toEqual(claimed);
  });

  it('sets aside a History list whose format is lost, keeping what its steps saved', async () => {
    const dir = await project();
    const list = join(dir, RECORDS.history);
    const { schemaVersion: _lost, ...rest } = JSON.parse(readFileSync(list, 'utf8')) as Record<string, unknown>;
    writeFileSync(list, JSON.stringify(rest));
    const s = await open(dir);
    expect(s.openNotes.some((n) => n.includes(RECORDS.history))).toBe(true);
    expect(recovery(dir).some((n) => n.startsWith('history-damaged-'))).toBe(true);
  });

  it('opens read-only with a damaged state record, moving nothing', async () => {
    const dir = await project();
    const path = join(dir, RECORDS.state);
    writeFileSync(path, 'null');
    const s = await ProjectSession.openReadOnly(dir, { reason: 'Another window has it open.', canUnlock: false });
    sessions.push(s);
    expect(s.state.collections.posts?.entries[DRAFT]?.title).toBe('Ticket order 677');
    expect(s.openNotes.some((n) => n.includes(RECORDS.state))).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe('null');
  });
});
