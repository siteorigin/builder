/**
 * Documents saved before that are missing when a project opens (#6376). A post whose file a sync left out, or that was
 * moved away while the project was closed, is held as a conflict with the version last saved, said as the project
 * opens, and settled in Project health: put back, or kept deleted. A document removed in SiteOrigin Studio, or with
 * the siteorigin command-line tool, stays removed.
 */
import { createHash } from 'node:crypto';
import { existsSync, promises as fsp, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { AUTHORS_FILE } from '@shared/authors';
import { BRIEF_FILE } from '@shared/brief';
import { HANDOVER_FILE } from '@shared/handover-note';
import { TASKS_FILE } from '@shared/tasks';
import { entryDocPath } from '../../src/main/project/documents';
import { ProjectSession } from '../../src/main/project/session';
import {
  absentFiles,
  cameBack,
  copiedNote,
  expectedDocuments,
  laterAwaited,
  historyBehind,
  isRecordedPath,
  MISSING_AT_OPEN,
  missingNote,
  readSavedDocuments,
  removedWithCli,
  SAVED_DOCUMENTS_FILE,
  type SavedDocuments
} from '../../src/main/project/saved-documents';
import type { HistoryEntry, HistoryFile } from '../../src/main/project/session-types';

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-saved-docs-')));
  dirs.push(d);
  return d;
};

const h = (c: string) => c.repeat(64);
const PAGE = 'siteorigin/pages/home.json';
const POST = 'siteorigin/collections/posts/entries/en_post1.json';
const DRAFT = 'siteorigin/collections/posts/entries/en_draft1.json';

function entry(id: string, revision: number, docs: HistoryEntry['docs']): HistoryEntry {
  return { id, label: id, source: 'user', time: '2026-12-14T00:00:00.000Z', revision, docs };
}
const history = (entries: HistoryEntry[], cursor = entries.length): HistoryFile => ({ schemaVersion: 1, entries, cursor });
const record = (over: Partial<SavedDocuments> = {}): SavedDocuments => ({
  revision: 10,
  listed: 10,
  awaited: null,
  removed: null,
  came: {},
  applied: [],
  cli: null,
  docs: { [PAGE]: h('a'), [POST]: h('b') },
  ...over
});

describe('what the project last saved', () => {
  it('keeps pages, components, collections and entries, the brief, to-do list, welcome note and authors, and nothing else', () => {
    expect(isRecordedPath(PAGE)).toBe(true);
    for (const note of [BRIEF_FILE, TASKS_FILE, HANDOVER_FILE, AUTHORS_FILE]) expect(isRecordedPath(note)).toBe(true);
    expect(isRecordedPath('siteorigin/published.json')).toBe(false);
    expect(isRecordedPath('siteorigin/assets.json')).toBe(false);
    expect(isRecordedPath('siteorigin/tasks.json.bak')).toBe(false);
    expect(isRecordedPath('siteorigin/components/hero/component.json')).toBe(true);
    expect(isRecordedPath('siteorigin/collections/posts/collection.json')).toBe(true);
    expect(isRecordedPath(POST)).toBe(true);
    expect(isRecordedPath('siteorigin/site.json')).toBe(false);
    expect(isRecordedPath('src/lib/siteorigin/custom/Hero.svelte')).toBe(false);
    expect(isRecordedPath('siteorigin/pages/../site.json')).toBe(false);
  });

  it('is the record where no step of History moved since it was written', () => {
    const steps = [entry('h1', 4, { [POST]: { before: null, after: h('9') } })];
    expect(expectedDocuments(record({ applied: ['h1'] }), history(steps))).toEqual(
      new Map([
        [PAGE, h('a')],
        [POST, h('b')]
      ])
    );
  });

  it('takes a document as History has it once a step made, removed or carried on since', () => {
    const steps = [
      entry('h1', 4, { [POST]: { before: h('b'), after: h('c') } }),
      entry('h2', 11, { [DRAFT]: { before: null, after: h('d') } }),
      entry('h3', 12, { [PAGE]: { before: h('a'), after: null } })
    ];
    // h1 carried on since (joined by edits after the record was written): its revision moved past the record's.
    steps[0].revision = 13;
    expect(expectedDocuments(record({ applied: ['h1'] }), history(steps))).toEqual(
      new Map([
        [POST, h('c')],
        [DRAFT, h('d')]
      ])
    );
  });

  it('takes an undo or redo since as History leaves it', () => {
    const made = entry('h1', 4, { [DRAFT]: { before: null, after: h('d') } });
    const edited = entry('h2', 5, { [POST]: { before: h('b'), after: h('e') } });
    const then = record({ applied: ['h1', 'h2'], docs: { [PAGE]: h('a'), [POST]: h('e'), [DRAFT]: h('d') } });
    // Both undone since: the draft made in SiteOrigin Studio is gone again, the post as it was before.
    expect(expectedDocuments(then, history([made, edited], 0))).toEqual(
      new Map([
        [PAGE, h('a')],
        [POST, h('b')]
      ])
    );
    // Written with both undone, then both redone.
    const undone = record({ applied: [], docs: { [PAGE]: h('a'), [POST]: h('b') } });
    expect(expectedDocuments(undone, history([made, edited]))).toEqual(
      new Map([
        [PAGE, h('a')],
        [POST, h('e')],
        [DRAFT, h('d')]
      ])
    );
    // A step made and undone since the record changes nothing it holds.
    expect(expectedDocuments(undone, history([made], 0))).toEqual(
      new Map([
        [PAGE, h('a')],
        [POST, h('b')]
      ])
    );
  });

  it('is what History has with no record', () => {
    const steps = [
      entry('h1', 1, { [POST]: { before: null, after: h('b') }, 'siteorigin/site.json': { before: h('0'), after: h('1') } }),
      entry('h2', 2, { [DRAFT]: { before: null, after: h('d') } })
    ];
    expect(expectedDocuments(null, history(steps, 1))).toEqual(new Map([[POST, h('b')]]));
    expect(expectedDocuments(null, history([]))).toEqual(new Map());
    // A post edited, then the edit undone: it is there as it was before the edit.
    expect(expectedDocuments(null, history([entry('h1', 1, { [POST]: { before: h('b'), after: h('c') } })], 0))).toEqual(
      new Map([[POST, h('b')]])
    );
  });

  it('names none once History no longer has the last step the record was written after', () => {
    // h2, applied as the record was written, was undone and let go since (a crash before the record caught up): what it
    // made or removed is not known, so nothing is held.
    const steps = [
      entry('h1', 4, { [POST]: { before: null, after: h('b') } }),
      entry('h3', 12, { [DRAFT]: { before: null, after: h('d') } })
    ];
    expect(expectedDocuments(record({ applied: ['h1', 'h2'] }), history(steps))).toEqual(new Map());
    // Steps let go from History's far end while the last stays: the record stands.
    expect(expectedDocuments(record({ applied: ['h0', 'h1'] }), history(steps))).toEqual(
      new Map([
        [PAGE, h('a')],
        [POST, h('b')],
        [DRAFT, h('d')]
      ])
    );
  });

  it('takes the version an Undo put back over an older step, the post changed outside the app between them', () => {
    // Made as A, changed to B outside the app, edited to C, and that edit undone since the record: B is back.
    const steps = [
      entry('h1', 4, { [POST]: { before: null, after: h('a') } }),
      entry('h2', 12, { [POST]: { before: h('b'), after: h('c') } })
    ];
    expect(expectedDocuments(record({ applied: ['h1', 'h2'], docs: { [POST]: h('c') } }), history(steps, 1))).toEqual(
      new Map([[POST, h('b')]])
    );
  });

  it('tells a list written before the one the record was written after (#6532)', () => {
    expect(historyBehind(record({ listed: 12 }), 11)).toBe(true);
    // The list the record was written after, or one written since (a crash before the record caught up).
    expect(historyBehind(record({ listed: 12 }), 12)).toBe(false);
    expect(historyBehind(record({ listed: 12 }), 13)).toBe(false);
    expect(historyBehind(record({ listed: 12, awaited: 5 }), 4)).toBe(true);
    // With an earlier one back in the place of the later one, which is awaited in turn: either of them, and none between.
    for (const [at, behind] of [
      [2, false],
      [4, true],
      [5, false],
      [6, false],
      [1, true]
    ] as const)
      expect(historyBehind(record({ listed: 2, awaited: 5 }), at)).toBe(behind);
    expect([2, 4, 5, 6].map((at) => laterAwaited(record({ listed: 2, awaited: 5 }), at))).toEqual([true, false, false, false]);
    // Written last itself, it is no list come back in another's place.
    expect(laterAwaited(record({ listed: 12, awaited: 12 }), 12)).toBe(false);
    // With no record, or one written with no list there, nothing tells.
    expect(historyBehind(null, 0)).toBe(false);
    expect(historyBehind(record({ listed: null }), 0)).toBe(false);
    // The one a session without a list was waiting for (#6424), though it wrote later ones: no other earlier one.
    for (const awaited of [0, 5]) {
      expect(historyBehind(record({ listed: 12, awaited }), awaited)).toBe(false);
      expect(historyBehind(record({ listed: 12, awaited }), awaited + 1)).toBe(true);
      expect(laterAwaited(record({ listed: 12, awaited }), awaited)).toBe(true);
      expect(laterAwaited(record({ listed: 12, awaited }), awaited + 1)).toBe(false);
    }
  });

  it('reads only a record this app wrote', () => {
    expect(readSavedDocuments(JSON.stringify(record()))).toEqual(record());
    for (const bad of [
      null,
      '',
      '{',
      '[]',
      JSON.stringify({ ...record(), revision: -1 }),
      JSON.stringify({ ...record(), listed: undefined }),
      JSON.stringify({ ...record(), listed: 1.5 }),
      JSON.stringify({ ...record(), awaited: undefined }),
      JSON.stringify({ ...record(), removed: [1] }),
      JSON.stringify({ ...record(), came: undefined }),
      JSON.stringify({ ...record(), came: { [PAGE]: 'short' } }),
      JSON.stringify({ ...record(), applied: [1] }),
      JSON.stringify({ ...record(), cli: 3 }),
      JSON.stringify({ ...record(), docs: { [PAGE]: 'short' } }),
      JSON.stringify({ ...record(), docs: { 'siteorigin/site.json': h('a') } })
    ])
      expect(readSavedDocuments(bad)).toBeNull();
  });

  it('takes as meant what the command-line tool removed since the record, and left removed', () => {
    const journal = {
      lastTransactionId: 't3',
      entries: [
        { id: 't1', files: [{ path: PAGE, afterSha256: null }] },
        { id: 't2', files: [{ path: POST, afterSha256: null }] },
        { id: 't3', files: [{ path: DRAFT, afterSha256: null }] }
      ]
    };
    expect(removedWithCli(journal, 't1')).toEqual(new Set([POST, DRAFT]));
    expect(removedWithCli(journal, 't3')).toEqual(new Set());
    // A change the journal no longer has (or an undo's): every change it still has counts.
    expect(removedWithCli(journal, 'gone')).toEqual(new Set([PAGE, POST, DRAFT]));
    expect(
      removedWithCli(
        { ...journal, entries: [...journal.entries, { id: 't4', files: [{ path: POST, afterSha256: h('f') }] }], lastTransactionId: 't4' },
        't1'
      )
    ).toEqual(new Set([DRAFT]));
    expect(removedWithCli(null, 't1')).toEqual(new Set());
  });

  it('says what it kept a copy of, and what is yet to come', () => {
    expect(copiedNote([], 0)).toBeNull();
    const text = JSON.stringify({ title: 'Hello' });
    expect(copiedNote([{ path: POST, text }], 0)).toContain('Its text is kept under Saved copies in Project health.');
    expect(copiedNote([{ path: POST, text }], 1)).toContain('Another document SiteOrigin Studio had saved is not in the project folder');
    expect(copiedNote([], 2)).toContain(
      '2 documents SiteOrigin Studio had saved are not in the project folder, and no copy of their text could be kept yet.'
    );
  });

  it('keeps a copy of what a record that came back names, but for what a step or the command-line tool removed', () => {
    const came = { [PAGE]: h('a'), [POST]: h('b'), [DRAFT]: h('c') };
    const gone = entry('h1', 4, { [PAGE]: { before: h('a'), after: null } });
    const again = entry('h2', 5, { [PAGE]: { before: null, after: h('a') } });
    expect(cameBack(came, history([]), null)).toEqual(new Map(Object.entries(came)));
    expect([...cameBack(came, history([gone]), null).keys()]).toEqual([POST, DRAFT]);
    // One whose creation is undone is left to Redo.
    const made = entry('h3', 6, { [PAGE]: { before: null, after: h('a') } });
    expect(cameBack(came, history([made, entry('h4', 7, { [PAGE]: { before: h('a'), after: h('e') } })], 0), null).has(PAGE)).toBe(false);
    // Undone, or made again since, it is not removed.
    for (const steps of [history([gone], 0), history([gone, again])]) expect(cameBack(came, steps, null).has(PAGE)).toBe(true);
    const removal = (hash: string) => ({
      lastTransactionId: 't1',
      entries: [{ id: 't1', files: [{ path: POST, beforeSha256: hash, afterSha256: null }] }]
    });
    expect(cameBack(came, history([]), removal(h('b'))).has(POST)).toBe(false);
    // Another text of it than the tool removed is another account's.
    expect(cameBack(came, history([]), removal(h('e'))).has(POST)).toBe(true);
  });

  it('finds the files missing by listing each folder once', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'siteorigin/collections/posts/entries'), { recursive: true });
    writeFileSync(join(dir, POST), '{}');
    expect(await absentFiles(dir, [POST, DRAFT, PAGE, 'siteorigin/collections/gone/entries/en_x1.json'])).toEqual(
      ['siteorigin/collections/gone/entries/en_x1.json', DRAFT, PAGE].sort()
    );
  });

  it('names what it held for the author', () => {
    const post = (title: string) => ({ path: POST, text: JSON.stringify({ title }) });
    expect(missingNote([post('Last reservation')], 0)).toBe(
      '“Last reservation” was missing from the project folder when it opened, though SiteOrigin Studio had saved it. It is kept as last saved until you choose in Project health: put it back, or keep it deleted if it was removed on purpose. Until then, automatic backups keep the last backup that has it.'
    );
    expect(
      missingNote([post('A'), post('B'), { path: 'siteorigin/collections/posts/collection.json', text: '{"name":"Posts"}' }, post('D')], 1)
    ).toBe(
      '4 documents SiteOrigin Studio had saved were missing from the project folder when it opened: “A”, “B”, “Posts” and 1 more. They are kept as last saved until you choose in Project health: put them back, or keep them deleted if they were removed on purpose. Until then, automatic backups keep the last backup that has them. Another document SiteOrigin Studio had saved was missing too, and no copy of it was left in History. An older backup may still have it.'
    );
    expect(missingNote([], 2)).toBe(
      '2 documents SiteOrigin Studio had saved were missing from the project folder when it opened, and no copy of them was left in History. An older backup may still have them.'
    );
  });
});

const PUBLISHED = 'en_published1';
const OTHER = 'en_published2';
const at = (id: string) => entryDocPath('posts', id);

/** A closed project with two published posts, as SiteOrigin Studio leaves it. */
async function project(): Promise<string> {
  const dir = join(temp(), 'site');
  const state = applyOperations(createStarterState('blank', 'Cafe', false), [
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: PUBLISHED, title: 'Opening hours', publishedAt: '2026-01-01', draft: false },
    { type: 'entry.create', collectionId: 'posts', entryId: OTHER, title: 'Winter menu', publishedAt: '2026-01-02', draft: false }
  ]).state;
  await (await ProjectSession.create(dir, state)).close();
  return dir;
}

async function open(dir: string): Promise<ProjectSession> {
  const s = await ProjectSession.open(dir, 'this-window');
  sessions.push(s);
  return s;
}
async function close(s: ProjectSession) {
  sessions.splice(sessions.indexOf(s), 1);
  await s.close();
}
const entries = (s: ProjectSession) => Object.keys(s.state.collections.posts?.entries ?? {}).sort();
const held = (s: ProjectSession) => s.conflicts.filter((c) => c.reason === MISSING_AT_OPEN).map((c) => c.path);

describe('opening a project whose saved posts went missing', () => {
  it('holds them as last saved, says so, and puts back or keeps deleted each as the author chooses', async () => {
    const dir = await project();
    let s = await open(dir);
    // A draft written in the editor, saved, then the project closed.
    const made = await s.apply(
      {
        operations: [
          {
            type: 'entry.create',
            collectionId: 'posts',
            entryId: 'en_draft1',
            title: 'Reservations',
            publishedAt: '2026-02-01',
            draft: true
          }
        ]
      },
      { label: 'New post' }
    );
    expect(made.ok).toBe(true);
    const updated = await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_draft1', excerpt: 'Last reservation T-119.' }] },
      { label: 'Edit post' }
    );
    expect(updated.ok).toBe(true);
    await close(s);
    const draft = readFileSync(join(dir, at('en_draft1')), 'utf8');
    expect(draft).toContain('Last reservation T-119.');
    expect(existsSync(join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE))).toBe(true);

    // A partial sync leaves out the draft and a post never edited in this project.
    rmSync(join(dir, at('en_draft1')));
    rmSync(join(dir, at(PUBLISHED)));
    s = await open(dir);
    expect(held(s).sort()).toEqual([at('en_draft1'), at(PUBLISHED)].sort());
    // Shown as last saved meanwhile, never as gone.
    expect(entries(s)).toEqual(['en_draft1', PUBLISHED, OTHER].sort());
    expect(s.missingHeld()).toEqual([at('en_draft1'), at(PUBLISHED)].sort());
    expect(s.recoveryNotes.join(' ')).toContain(
      '2 documents SiteOrigin Studio had saved were missing from the project folder when it opened: “Reservations” and “Opening hours”.'
    );

    // Put back: the file is the version saved. Kept deleted: the post goes, as a step of History.
    expect(await s.resolveConflict(at('en_draft1'), 'restore')).toEqual({ ok: true });
    expect(readFileSync(join(dir, at('en_draft1')), 'utf8')).toBe(draft);
    expect(await s.resolveConflict(at(PUBLISHED), 'keep')).toEqual({ ok: true });
    expect(entries(s)).toEqual(['en_draft1', OTHER].sort());
    expect(s.missingHeld()).toEqual([]);
    await close(s);

    // Settled both ways, nothing is held again.
    s = await open(dir);
    expect(s.conflicts).toEqual([]);
    expect(s.recoveryNotes).toEqual([]);
    expect(entries(s)).toEqual(['en_draft1', OTHER].sort());
  });

  it('holds a whole collection that went, its settings and every entry', async () => {
    const dir = await project();
    await close(await open(dir));
    rmSync(join(dir, 'siteorigin/collections'), { recursive: true });
    const s = await open(dir);
    expect(held(s).sort()).toEqual(['siteorigin/collections/posts/collection.json', at(PUBLISHED), at(OTHER)].sort());
    expect(entries(s)).toEqual([PUBLISHED, OTHER].sort());
  });

  it('leaves a post removed in SiteOrigin Studio removed, however long ago the record was written', async () => {
    const dir = await project();
    let s = await open(dir);
    await close(s);
    // The record as the last sweep left it: what follows is told only by History, as after a crash.
    const before = readFileSync(join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE), 'utf8');
    s = await open(dir);
    expect(
      (await s.apply({ operations: [{ type: 'entry.remove', collectionId: 'posts', entryId: PUBLISHED }] }, { label: 'Delete post' })).ok
    ).toBe(true);
    const made = await s.apply(
      {
        operations: [
          { type: 'entry.create', collectionId: 'posts', entryId: 'en_made1', title: 'Made since', publishedAt: '2026-03-01', draft: true }
        ]
      },
      { label: 'New post' }
    );
    expect(made.ok).toBe(true);
    // Made, then undone: gone again in SiteOrigin Studio.
    const undoneToo = await s.apply(
      {
        operations: [
          { type: 'entry.create', collectionId: 'posts', entryId: 'en_undone1', title: 'Undone', publishedAt: '2026-03-02', draft: true }
        ]
      },
      { label: 'New post' }
    );
    expect(undoneToo.ok).toBe(true);
    expect((await s.undo()).ok).toBe(true);
    await close(s);
    writeFileSync(join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE), before);
    // And the post made since goes missing outside.
    rmSync(join(dir, at('en_made1')));
    s = await open(dir);
    expect(held(s)).toEqual([at('en_made1')]);
    expect(entries(s)).toEqual(['en_made1', OTHER].sort());
  });

  it('leaves a post removed with the command-line tool removed', async () => {
    const dir = await project();
    await close(await open(dir));
    const bytes = readFileSync(join(dir, at(PUBLISHED)));
    rmSync(join(dir, at(PUBLISHED)));
    rmSync(join(dir, at(OTHER)));
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    mkdirSync(join(dir, '.siteorigin/cli-journal'), { recursive: true });
    writeFileSync(
      join(dir, '.siteorigin/cli-journal/history.json'),
      JSON.stringify({
        schemaVersion: 1,
        lastTransactionId: 'tx1',
        entries: [
          {
            id: 'tx1',
            command: 'entry remove',
            operations: [],
            at: new Date().toISOString(),
            files: [{ path: at(PUBLISHED), before: bytes.toString('base64'), beforeSha256: sha(bytes), afterSha256: null }]
          }
        ]
      })
    );
    const s = await open(dir);
    // Only the one the tool didn't remove is held.
    expect(held(s)).toEqual([at(OTHER)]);
    expect(entries(s)).toEqual([OTHER]);
  });

  it('opens the folder as it is when a post was moved to another collection, holding nothing', async () => {
    const dir = await project();
    let s = await open(dir);
    expect((await s.apply({ operations: [{ type: 'collection.create', collectionId: 'news' }] }, { label: 'Add news' })).ok).toBe(true);
    await close(s);
    const text = readFileSync(join(dir, at(PUBLISHED)), 'utf8');
    rmSync(join(dir, at(PUBLISHED)));
    mkdirSync(join(dir, 'siteorigin/collections/news/entries'), { recursive: true });
    writeFileSync(join(dir, entryDocPath('news', PUBLISHED)), text);
    s = await open(dir);
    expect(s.conflicts).toEqual([]);
    expect(s.recoveryNotes).toEqual([]);
    expect(Object.keys(s.state.collections.news.entries)).toEqual([PUBLISHED]);
  });

  it('opens the folder as it is when a page went with its place in the page order, as a switch of Git branch leaves it', async () => {
    const dir = await project();
    let s = await open(dir);
    expect((await s.apply({ operations: [{ type: 'page.create', pageId: 'pg_menu', title: 'Menu' }] }, { label: 'Add Menu' })).ok).toBe(
      true
    );
    await close(s);
    const site = JSON.parse(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8')) as { pageOrder: string[] };
    writeFileSync(join(dir, 'siteorigin/site.json'), JSON.stringify({ ...site, pageOrder: site.pageOrder.filter((p) => p !== 'pg_menu') }));
    rmSync(join(dir, 'siteorigin/pages/pg_menu.json'));
    s = await open(dir);
    expect(s.conflicts).toEqual([]);
    expect(s.recoveryNotes).toEqual([]);
    expect(s.state.pages.pg_menu).toBeUndefined();
  });

  it('lets a hold from an earlier open go once a change outside the app leaves it inconsistent with the folder', async () => {
    const dir = await project();
    let s = await open(dir);
    expect((await s.apply({ operations: [{ type: 'page.create', pageId: 'pg_menu', title: 'Menu' }] }, { label: 'Add Menu' })).ok).toBe(
      true
    );
    await close(s);
    rmSync(join(dir, 'siteorigin/pages/pg_menu.json'));
    s = await open(dir);
    expect(s.conflicts.map((c) => c.path)).toEqual(['siteorigin/pages/pg_menu.json']);
    await close(s);
    // Left unsettled, then a switch of Git branch takes its place in the page order too.
    const site = JSON.parse(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8')) as { pageOrder: string[] };
    writeFileSync(join(dir, 'siteorigin/site.json'), JSON.stringify({ ...site, pageOrder: site.pageOrder.filter((p) => p !== 'pg_menu') }));
    s = await open(dir);
    expect(s.conflicts).toEqual([]);
    expect(s.state.pages.pg_menu).toBeUndefined();
  });

  it('counts a post missing with no copy left in History until its file is back, though nothing can hold it', async () => {
    const dir = await project();
    await close(await open(dir));
    const saved = readSavedDocuments(readFileSync(join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE), 'utf8'))!;
    const text = readFileSync(join(dir, at(PUBLISHED)), 'utf8');
    rmSync(join(dir, at(PUBLISHED)));
    rmSync(join(dir, '.siteorigin/history/blobs', `${saved.docs[at(PUBLISHED)]}.json`));
    let s = await open(dir);
    expect(s.conflicts).toEqual([]);
    expect(s.recoveryNotes.join(' ')).toContain('A document SiteOrigin Studio had saved was missing from the project folder');
    expect(s.missingHeld()).toEqual([at(PUBLISHED)]);
    await close(s);
    // Still recorded, so still counted as the project opens again; once the file is back, neither.
    s = await open(dir);
    expect(s.missingHeld()).toEqual([at(PUBLISHED)]);
    await close(s);
    writeFileSync(join(dir, at(PUBLISHED)), text);
    s = await open(dir);
    expect(s.missingHeld()).toEqual([]);
    expect(s.recoveryNotes).toEqual([]);
  });

  it('holds nothing in a project opened for the first time since it was kept', async () => {
    const dir = await project();
    rmSync(join(dir, at(PUBLISHED)));
    const s = await open(dir);
    expect(s.conflicts).toEqual([]);
    expect(entries(s)).toEqual([OTHER]);
  });
});

describe('opening a project whose brief, to-do list, welcome note or author directory went missing (#6483)', () => {
  const NOTES = [BRIEF_FILE, TASKS_FILE, HANDOVER_FILE, AUTHORS_FILE].sort();

  /** The posts project with a brief, two tasks, a welcome note and an author a post credits, saved and closed. */
  async function withNotes(): Promise<string> {
    const dir = await project();
    const s = await open(dir);
    const steps = [
      { type: 'brief.update', description: 'A cafe by the harbour.', notes: 'Catering for groups.' },
      { type: 'task.add', taskId: 'task_menu1', title: 'Photograph the winter menu' },
      { type: 'task.add', taskId: 'task_order1', title: 'Orders for 36 people K132' },
      { type: 'handover.update', note: 'Edit the menu under Pages.' },
      { type: 'author.create', authorId: 'au_sam1', name: 'Sam Harbour' },
      { type: 'entry.update', collectionId: 'posts', entryId: PUBLISHED, authors: [{ authorId: 'au_sam1' }] }
    ];
    for (const op of steps) expect((await s.apply({ operations: [op as never] }, { label: op.type })).ok).toBe(true);
    await close(s);
    for (const path of NOTES) expect(existsSync(join(dir, path))).toBe(true);
    return dir;
  }
  const tasks = (s: ProjectSession) => (s.state.tasks?.items ?? []).map((t) => t.title);

  it('holds each as last saved, names it, and puts it back or keeps it deleted as the author chooses', async () => {
    const dir = await withNotes();
    const saved = new Map(NOTES.map((path) => [path, readFileSync(join(dir, path), 'utf8')]));
    for (const path of NOTES) rmSync(join(dir, path));
    let s = await open(dir);
    expect(held(s).sort()).toEqual(NOTES);
    // Held as a document with two versions to choose between: backups wait for the choice (#6419).
    expect(s.conflicts.every((c) => c.kind === 'canonical')).toBe(true);
    // Shown as last saved meanwhile, and counted for backups, so the last backup that has them is kept.
    expect(tasks(s)).toEqual(['Photograph the winter menu', 'Orders for 36 people K132']);
    expect(s.state.brief?.description).toBe('A cafe by the harbour.');
    expect(s.state.handover?.note).toBe('Edit the menu under Pages.');
    expect(Object.keys(s.state.authors?.authors ?? {})).toEqual(['au_sam1']);
    expect(s.missingHeld()).toEqual(NOTES);
    expect(s.recoveryNotes.join(' ')).toContain(
      '4 documents SiteOrigin Studio had saved were missing from the project folder when it opened: the author directory, the project brief, the welcome note and 1 more.'
    );

    expect(await s.resolveConflict(TASKS_FILE, 'restore')).toEqual({ ok: true });
    expect(readFileSync(join(dir, TASKS_FILE), 'utf8')).toBe(saved.get(TASKS_FILE));
    expect(await s.resolveConflict(AUTHORS_FILE, 'restore')).toEqual({ ok: true });
    expect(readFileSync(join(dir, AUTHORS_FILE), 'utf8')).toBe(saved.get(AUTHORS_FILE));
    expect(await s.resolveConflict(BRIEF_FILE, 'keep')).toEqual({ ok: true });
    expect(s.state.brief).toBeUndefined();
    expect(await s.resolveConflict(HANDOVER_FILE, 'keep')).toEqual({ ok: true });
    expect(s.state.handover).toBeUndefined();
    expect(s.missingHeld()).toEqual([]);
    await close(s);

    // Settled both ways, nothing is held again.
    s = await open(dir);
    expect(s.conflicts).toEqual([]);
    expect(s.recoveryNotes).toEqual([]);
    expect(tasks(s)).toEqual(['Photograph the winter menu', 'Orders for 36 people K132']);
    expect(s.state.brief).toBeUndefined();
    expect(s.state.handover).toBeUndefined();
  });

  it('names one alone for the author', async () => {
    const dir = await withNotes();
    rmSync(join(dir, TASKS_FILE));
    const s = await open(dir);
    expect(held(s)).toEqual([TASKS_FILE]);
    expect(s.recoveryNotes.join(' ')).toContain(
      'The to-do list was missing from the project folder when it opened, though SiteOrigin Studio had saved it.'
    );
  });

  it('leaves each cleared in SiteOrigin Studio absent, however long ago the record was written', async () => {
    const dir = await withNotes();
    let s = await open(dir);
    await close(s);
    // The record as the last sweep left it: the clearing that follows is told only by History, as after a crash.
    const before = readFileSync(join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE), 'utf8');
    s = await open(dir);
    const clear = [
      { type: 'brief.update', description: '', notes: '' },
      { type: 'task.remove', taskId: 'task_menu1' },
      { type: 'task.remove', taskId: 'task_order1' },
      { type: 'handover.update', note: '' },
      { type: 'entry.update', collectionId: 'posts', entryId: PUBLISHED, authors: null },
      { type: 'author.remove', authorId: 'au_sam1' }
    ];
    for (const op of clear) expect((await s.apply({ operations: [op as never] }, { label: op.type })).ok).toBe(true);
    await close(s);
    for (const path of NOTES) expect(existsSync(join(dir, path))).toBe(false);
    writeFileSync(join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE), before);
    s = await open(dir);
    expect(s.conflicts).toEqual([]);
    expect(s.recoveryNotes).toEqual([]);
    expect(s.missingHeld()).toEqual([]);
    expect(s.state.tasks).toBeUndefined();
    expect(s.state.brief).toBeUndefined();
  });

  it('never keeps the author directory deleted while posts still credit its authors', async () => {
    const dir = await withNotes();
    const saved = readFileSync(join(dir, AUTHORS_FILE), 'utf8');
    rmSync(join(dir, AUTHORS_FILE));
    const s = await open(dir);
    expect(held(s)).toEqual([AUTHORS_FILE]);
    expect(await s.resolveConflict(AUTHORS_FILE, 'keep')).toEqual({
      ok: false,
      message:
        'Keeping the author directory deleted would take away authors the site still credits. Sam Harbour is still credited by “Opening hours”. Put the author directory back, then credit those to someone else before you remove the authors.'
    });
    expect(held(s)).toEqual([AUTHORS_FILE]);
    expect(s.missingHeld()).toEqual([AUTHORS_FILE]);
    expect(await s.resolveConflict(AUTHORS_FILE, 'restore')).toEqual({ ok: true });
    expect(readFileSync(join(dir, AUTHORS_FILE), 'utf8')).toBe(saved);
    expect(s.missingHeld()).toEqual([]);
  });

  it('holds the to-do list still when a page that went with its place in the page order lets the rest go', async () => {
    const dir = await withNotes();
    let s = await open(dir);
    expect((await s.apply({ operations: [{ type: 'page.create', pageId: 'pg_menu', title: 'Menu' }] }, { label: 'Add Menu' })).ok).toBe(
      true
    );
    await close(s);
    const site = JSON.parse(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8')) as { pageOrder: string[] };
    writeFileSync(join(dir, 'siteorigin/site.json'), JSON.stringify({ ...site, pageOrder: site.pageOrder.filter((p) => p !== 'pg_menu') }));
    rmSync(join(dir, 'siteorigin/pages/pg_menu.json'));
    rmSync(join(dir, TASKS_FILE));
    s = await open(dir);
    expect(s.state.pages.pg_menu).toBeUndefined();
    expect(held(s)).toEqual([TASKS_FILE]);
    expect(tasks(s)).toEqual(['Photograph the winter menu', 'Orders for 36 people K132']);
    expect(s.missingHeld()).toEqual([TASKS_FILE]);
    expect(s.recoveryNotes.join(' ')).toContain('The to-do list was missing from the project folder when it opened');
    await close(s);
    // Left unsettled, the hold stands as saved: the page stays let go, and nothing is said of the list again.
    s = await open(dir);
    expect(held(s)).toEqual([TASKS_FILE]);
    expect(s.state.pages.pg_menu).toBeUndefined();
    expect(tasks(s)).toEqual(['Photograph the winter menu', 'Orders for 36 people K132']);
    expect(s.recoveryNotes.join(' ')).not.toContain('to-do list');
  });

  it('holds none in a project that never had them', async () => {
    const dir = await project();
    await close(await open(dir));
    const s = await open(dir);
    expect(s.conflicts).toEqual([]);
    expect(s.missingHeld()).toEqual([]);
  });
});

/** The draft's text as last saved, from History's store. */
const savedText = (dir: string) => {
  const record = readSavedDocuments(readFileSync(join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE), 'utf8'))!;
  return readFileSync(join(dir, '.siteorigin/history/blobs', `${record.docs[at('en_supper1')]}.json`), 'utf8');
};

/** A closed project with a draft saved beside the two published posts, its file since moved out of the folder. */
async function draftGone(): Promise<string> {
  const dir = await project();
  const s = await open(dir);
  const made = await s.apply(
    {
      operations: [
        {
          type: 'entry.create',
          collectionId: 'posts',
          entryId: 'en_supper1',
          title: 'Winter supper',
          publishedAt: '2026-02-01',
          draft: true
        }
      ]
    },
    { label: 'New post' }
  );
  expect(made.ok).toBe(true);
  await close(s);
  rmSync(join(dir, at('en_supper1')));
  return dir;
}

/**
 * One EIO from listing the posts' entries folder (#6469): the first listing `when` picks (by the functions on the call's
 * stack, and whether the opening has looked for missing documents yet), every other listing as it is.
 */
function failOneListing(dir: string, when: (stack: string, looked: boolean) => boolean) {
  const folder = join(dir, 'siteorigin/collections/posts/entries');
  const readdir = fsp.readdir.bind(fsp);
  let looked = false;
  let failed = false;
  vi.spyOn(fsp, 'readdir').mockImplementation(((path: string, ...rest: unknown[]) => {
    const stack = new Error().stack ?? '';
    if (!failed && String(path) === folder && when(stack, looked)) {
      failed = true;
      return Promise.reject(
        Object.assign(new Error(`EIO: i/o error, scandir '${folder}'`), { code: 'EIO', errno: -5, syscall: 'scandir' })
      );
    }
    if (String(path) === folder && stack.includes('absentFiles')) looked = true;
    return (readdir as (...a: unknown[]) => unknown)(path, ...rest);
  }) as typeof fsp.readdir);
  return () => failed;
}

describe('opening a project whose saved post went missing, with a folder read failing (#6469)', () => {
  const recorded = (dir: string) =>
    Object.keys(readSavedDocuments(readFileSync(join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE), 'utf8'))!.docs);

  /** A clean reopen offers the draft as last saved, and putting it back restores the text saved. */
  async function stillOffered(dir: string, saved: string) {
    vi.restoreAllMocks();
    const s = await open(dir);
    expect(held(s)).toEqual([at('en_supper1')]);
    expect(entries(s)).toEqual(['en_supper1', PUBLISHED, OTHER].sort());
    expect(s.missingHeld()).toEqual([at('en_supper1')]);
    expect(recorded(dir)).toContain(at('en_supper1'));
    expect(await s.resolveConflict(at('en_supper1'), 'restore')).toEqual({ ok: true });
    expect(readFileSync(join(dir, at('en_supper1')), 'utf8')).toBe(saved);
  }

  it('lists the folder again when looking for missing documents fails once, and holds the draft', async () => {
    const dir = await draftGone();
    const saved = savedText(dir);
    const failed = failOneListing(dir, (stack) => stack.includes('absentFiles'));
    const s = await open(dir);
    expect(failed()).toBe(true);
    expect(held(s)).toEqual([at('en_supper1')]);
    expect(entries(s)).toEqual(['en_supper1', PUBLISHED, OTHER].sort());
    // Counted as missing, so a backup keeps the last one that has it.
    expect(s.missingHeld()).toEqual([at('en_supper1')]);
    expect(s.recoveryNotes.join(' ')).toContain('“Winter supper” was missing from the project folder when it opened');
    await close(s);
    expect(recorded(dir)).toContain(at('en_supper1'));
    await stillOffered(dir, saved);
  });

  it('stops opening when the folder still cannot be listed, the draft still recorded', async () => {
    const dir = await draftGone();
    const saved = savedText(dir);
    const folder = join(dir, 'siteorigin/collections/posts/entries');
    const readdir = fsp.readdir.bind(fsp);
    let tries = 0;
    vi.spyOn(fsp, 'readdir').mockImplementation(((path: string, ...rest: unknown[]) => {
      if (String(path) !== folder || !(new Error().stack ?? '').includes('absentFiles'))
        return (readdir as (...a: unknown[]) => unknown)(path, ...rest);
      tries++;
      return Promise.reject(Object.assign(new Error(`EIO: i/o error, scandir '${folder}'`), { code: 'EIO' }));
    }) as typeof fsp.readdir);
    await expect(open(dir)).rejects.toMatchObject({ code: 'EIO' });
    // Listed again once, then given up on.
    expect(tries).toBe(2);
    expect(recorded(dir)).toContain(at('en_supper1'));
    await stillOffered(dir, saved);
  });

  it('reads the project again when a passing fault makes a post read as missing, and holds the draft', async () => {
    const dir = await draftGone();
    const post = join(dir, at(PUBLISHED));
    const readFile = fsp.readFile.bind(fsp);
    let looked = false;
    let failed = false;
    vi.spyOn(fsp, 'readFile').mockImplementation(((path: string, ...rest: unknown[]) => {
      const stack = new Error().stack ?? '';
      if (stack.includes('absentFiles') || stack.includes('holdMissingDocuments')) looked = true;
      if (!failed && looked && String(path) === post && stack.includes('readStoredState')) {
        failed = true;
        return Promise.reject(Object.assign(new Error(`EIO: i/o error, open '${post}'`), { code: 'EIO' }));
      }
      return (readFile as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof fsp.readFile);
    const s = await open(dir);
    expect(failed).toBe(true);
    expect(held(s)).toEqual([at('en_supper1')]);
    expect(entries(s)).toEqual(['en_supper1', PUBLISHED, OTHER].sort());
    await close(s);
    expect(recorded(dir)).toContain(at('en_supper1'));
  });

  it('holds what History has and leaves the record as it is when the record cannot be read as the project opens', async () => {
    // The draft has a step in History; the published post has none, so only the record says it was saved.
    const dir = await draftGone();
    rmSync(join(dir, at(PUBLISHED)));
    const file = join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE);
    const before = readFileSync(file, 'utf8');
    const readFile = fsp.readFile.bind(fsp);
    let failed = false;
    vi.spyOn(fsp, 'readFile').mockImplementation(((path: string, ...rest: unknown[]) => {
      if (String(path) === file) {
        failed = true;
        return Promise.reject(Object.assign(new Error(`EIO: i/o error, open '${file}'`), { code: 'EIO' }));
      }
      return (readFile as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof fsp.readFile);
    let s = await open(dir);
    expect(failed).toBe(true);
    expect(held(s)).toEqual([at('en_supper1')]);
    await close(s);
    expect(readFileSync(file, 'utf8')).toBe(before);
    vi.restoreAllMocks();
    s = await open(dir);
    expect(held(s).sort()).toEqual([at('en_supper1'), at(PUBLISHED)].sort());
    expect(s.missingHeld()).toEqual([at('en_supper1'), at(PUBLISHED)].sort());
  });

  it('keeps the copy only the record names while the record cannot be read', async () => {
    // A post History has no step for, missing: only the record names its saved copy. (The draft gives the project a
    // History, so the sweep collects what nothing names.)
    const dir = await draftGone();
    rmSync(join(dir, at(PUBLISHED)));
    const blob = readSavedDocuments(readFileSync(join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE), 'utf8'))!.docs[at(PUBLISHED)];
    const file = join(dir, '.siteorigin', SAVED_DOCUMENTS_FILE);
    const readFile = fsp.readFile.bind(fsp);
    let faults = 0;
    vi.spyOn(fsp, 'readFile').mockImplementation(((path: string, ...rest: unknown[]) => {
      if (String(path) === file) {
        faults++;
        return Promise.reject(Object.assign(new Error(`EIO: i/o error, open '${file}'`), { code: 'EIO' }));
      }
      return (readFile as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof fsp.readFile);
    // Unreadable as the project opens and as it is swept: what the record names is never collected.
    await close(await open(dir));
    expect(faults).toBeGreaterThan(1);
    expect(existsSync(join(dir, '.siteorigin/history/blobs', `${blob}.json`))).toBe(true);
    vi.restoreAllMocks();
    const s = await open(dir);
    expect(held(s).sort()).toEqual([at('en_supper1'), at(PUBLISHED)].sort());
    expect(entries(s)).toEqual(['en_supper1', PUBLISHED, OTHER].sort());
  });

  it('stops opening when reading the project with the draft held cannot list its folder, the draft still held', async () => {
    const dir = await draftGone();
    const saved = savedText(dir);
    const failed = failOneListing(dir, (stack, looked) => looked && stack.includes('readStoredState'));
    await expect(open(dir)).rejects.toMatchObject({ code: 'EIO' });
    expect(failed()).toBe(true);
    expect(recorded(dir)).toContain(at('en_supper1'));
    expect(readFileSync(join(dir, '.siteorigin/conflicts.json'), 'utf8')).toContain(at('en_supper1'));
    await stillOffered(dir, saved);
  });
});
