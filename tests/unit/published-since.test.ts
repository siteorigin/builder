/**
 * Returning to a project after time away (#5310): what changed since its last publish, said a line each with where it
 * leads; History's mark at the last publish; and what waits in a project on its Welcome card (edits not published,
 * tasks to do, notes open), without opening it.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryInfo, PublishStatus } from '@shared/api';
import { historyRuns, publishedBoundary } from '../../src/renderer/src/lib/history-steps';
import { changedParts, removalSummary, shownPublishTarget } from '../../src/renderer/src/lib/published-changes';
import { recentStatus } from '../../src/renderer/src/lib/recent-status';
import { openWork } from '../../src/main/recent-work';
import { unexportedChanges, websitePrint } from '../../src/main/later-edits';
import { readPublishRecords } from '../../src/main/publish-status';
import { printDigest } from '../../src/main/editorial/deploy';
import { createStarterState } from '@catalogue/starters';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, isPackaged: false } }));

type Entry = HistoryInfo['entries'][number];
const entry = (id: string, revision: number, over: Partial<Entry> = {}): Entry => ({
  id,
  label: `Change ${id}`,
  source: 'user',
  time: '2026-12-01T10:00:00.000Z',
  revision,
  applied: true,
  runId: undefined,
  ...over
});
const day = (iso: string) => iso.slice(0, 10);

describe('History’s mark at the last publish (#5310)', () => {
  const entries = [entry('a', 1), entry('b', 2), entry('c', 3), entry('d', 4)];

  it('stands over the change History was at as what was published was taken', () => {
    expect(publishedBoundary(entries, { id: 'b', revision: 2 })).toEqual({ at: 1 });
    expect(publishedBoundary(entries, { id: 'd', revision: 4 })).toEqual({ at: 3 });
    // Found by the change, never by a revision another change shares.
    expect(publishedBoundary([entry('x', 2), entry('b', 2), entry('y', 3)], { id: 'b', revision: 2 })).toEqual({ at: 1 });
    // Whatever has been undone since: the mark stays where the publish was.
    expect(
      publishedBoundary(
        entries.map((e, i) => (i > 0 ? { ...e, applied: false } : e)),
        { id: 'c', revision: 3 }
      )
    ).toEqual({ at: 2 });
  });

  it('puts a change typed on after it was taken above the mark: it holds edits that weren’t published', () => {
    const typedOn = [entry('a', 1), entry('b', 6)];
    expect(publishedBoundary(typedOn, { id: 'b', revision: 2 })).toEqual({ at: 0, partway: true });
    expect(publishedBoundary([entry('b', 6)], { id: 'b', revision: 2 })).toEqual({ at: -1, partway: true });
    // Typed on is newer than it was taken; the same revision is the change as published.
    expect(publishedBoundary(typedOn, { id: 'b', revision: 6 })).toEqual({ at: 1 });
    // Only a later revision is typing on: an earlier one isn't partway.
    expect(publishedBoundary(typedOn, { id: 'b', revision: 9 })).toEqual({ at: 1 });
  });

  it('marks it under every change when none had been applied', () => {
    expect(publishedBoundary(entries, null)).toEqual({ at: -1 });
    // Whatever has been undone since.
    expect(
      publishedBoundary(
        entries.map((e) => ({ ...e, applied: false })),
        null
      )
    ).toEqual({ at: -1 });
  });

  it('marks nothing when it can’t be said: nothing known, or its change gone from History since', () => {
    expect(publishedBoundary(entries, undefined)).toBeNull();
    expect(publishedBoundary([entry('a', 1), entry('e', 9)], { id: 'c', revision: 3 })).toBeNull();
    // Published after the first change, which was undone and replaced: not before the change that replaced it.
    expect(publishedBoundary([entry('b', 3)], { id: 'a', revision: 1 })).toBeNull();
    // Nor before what History still keeps once it was trimmed away: the two can't be told apart.
    expect(publishedBoundary([entry('x', 40), entry('y', 41)], { id: 'gone', revision: 12 })).toBeNull();
    expect(publishedBoundary([], { id: 'c', revision: 3 })).toBeNull();
  });

  it('never lets a run of the same change cross the mark', () => {
    const same = ['a', 'b', 'c', 'd'].map((id, i) => entry(id, i + 1, { label: 'Nudge focus' }));
    expect(historyRuns(same, day).map((r) => [r.from, r.to])).toEqual([[0, 3]]);
    expect(historyRuns(same, day, 1).map((r) => [r.from, r.to])).toEqual([
      [0, 1],
      [2, 3]
    ]);
    expect(historyRuns(same, day, -1).map((r) => [r.from, r.to])).toEqual([[0, 3]]);
    // Nor midnight, with a mark or without.
    const nextDay = same.map((e, i) => (i >= 2 ? { ...e, time: '2026-12-02T10:00:00.000Z' } : e));
    expect(historyRuns(nextDay, day).map((r) => [r.from, r.to])).toEqual([
      [0, 1],
      [2, 3]
    ]);
    expect(historyRuns(nextDay, day, 0).map((r) => [r.from, r.to])).toEqual([
      [0, 0],
      [1, 1],
      [2, 3]
    ]);
  });
});

describe('what changed since the last publish, a line each (#5310)', () => {
  it('names each page and post with where it leads, and what their pages share', () => {
    const parts = changedParts(
      {
        pages: [
          { id: 'home', title: 'Home' },
          { id: 'new', title: ' ', added: true },
          { id: 'old', title: 'Old offer', removed: true },
          { id: 'drafted', title: 'Pricing', removed: true }
        ],
        entries: [
          { id: 'e1', title: 'Hello', collectionId: 'blog' },
          { id: 'e4', title: 'Launch', collectionId: 'blog', added: true },
          { id: 'e2', title: 'Deleted post', collectionId: 'blog', removed: true },
          { id: 'e3', title: 'Back to draft', collectionId: 'blog', removed: true }
        ],
        shared: [
          { kind: 'site' },
          { kind: 'styles' },
          { kind: 'header' },
          { kind: 'component', id: 'c1', name: 'Card' },
          { kind: 'endpoint', route: '/api/order', removed: true }
        ],
        authored: true
      },
      { page: (id) => id === 'drafted', entry: (id) => id === 'e3' }
    );
    expect(parts.map((p) => [p.label, p.kind, p.change ?? null, p.target])).toEqual([
      ['Home', 'Page', null, { kind: 'page', pageId: 'home' }],
      ['Untitled page', 'Page', 'new', { kind: 'page', pageId: 'new' }],
      // Gone from the website: said, and leads nowhere.
      ['Old offer', 'Page', 'removed', null],
      // A draft again, still in the project: said so, and it still opens.
      ['Pricing', 'Page', 'draft', { kind: 'page', pageId: 'drafted' }],
      ['Hello', 'Post', null, { kind: 'entry', entryId: 'e1' }],
      ['Launch', 'Post', 'new', { kind: 'entry', entryId: 'e4' }],
      ['Deleted post', 'Post', 'removed', null],
      ['Back to draft', 'Post', 'draft', { kind: 'entry', entryId: 'e3' }],
      ['Site settings', 'Settings', null, { kind: 'site' }],
      ['Site styles', 'Styles', null, { kind: 'styles' }],
      ['Header', 'Shared', null, null],
      ['Card', 'Component', null, null],
      ['/api/order', 'API endpoint', 'removed', null],
      ['Code files', 'Code', null, null]
    ]);
  });

  it('speaks of the host whenever one is bound, as the toolbar’s state does, else the Git repository', () => {
    const git: PublishStatus = {
      state: 'live',
      by: 'git',
      host: 'Git',
      site: 'github.com/a/b',
      address: 'https://github.com/a/b.git',
      publishedAt: '2026-12-02T10:00:00.000Z',
      history: { id: 'h2', revision: 2 }
    };
    expect(shownPublishTarget(git)).toEqual({
      by: 'git',
      state: 'live',
      host: 'Git',
      publishedAt: '2026-12-02T10:00:00.000Z',
      changes: undefined,
      history: { id: 'h2', revision: 2 }
    });
    const changes = { pages: [{ id: 'p', title: 'Home' }], entries: [], shared: [] };
    const both: PublishStatus = {
      ...git,
      hostTarget: {
        bindingId: 'hb_1',
        host: 'Netlify',
        site: 'books.example',
        provider: 'netlify',
        state: 'changes',
        publishedAt: '2026-12-01T10:00:00.000Z',
        changes,
        history: { id: 'h1', revision: 1 }
      }
    };
    expect(shownPublishTarget(both)).toEqual({
      state: 'changes',
      by: 'host',
      host: 'Netlify',
      publishedAt: '2026-12-01T10:00:00.000Z',
      changes,
      history: { id: 'h1', revision: 1 }
    });
    // A Git repository with changes waiting lists them.
    expect(shownPublishTarget({ ...git, state: 'changes', changes })).toMatchObject({ by: 'git', state: 'changes', changes });
    expect(shownPublishTarget(null)).toBeNull();
  });
});

describe('what waits in a project, on its Welcome card (#5310)', () => {
  const dirs: string[] = [];
  let root = '';
  beforeEach(() => {
    env.userData = realpathSync(mkdtempSync(join(tmpdir(), 'so-since-userdata-')));
    root = realpathSync(mkdtempSync(join(tmpdir(), 'so-since-sites-')));
    dirs.push(env.userData, root);
    vi.resetModules();
  });
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  /** A project folder with a manifest, and the to-do list and notes given. */
  function site(folder: string, files: { tasks?: unknown; notes?: unknown } = {}): string {
    const dir = join(root, folder);
    mkdirSync(join(dir, 'siteorigin'), { recursive: true });
    mkdirSync(join(dir, '.siteorigin'), { recursive: true });
    writeFileSync(join(dir, 'siteorigin.project.json'), '{}');
    if (files.tasks !== undefined) writeFileSync(join(dir, 'siteorigin', 'tasks.json'), JSON.stringify(files.tasks));
    if (files.notes !== undefined) writeFileSync(join(dir, '.siteorigin', 'notes.json'), JSON.stringify(files.notes));
    return dir;
  }
  const task = (id: string, done: boolean, sourceNoteId?: string) => ({
    id: `task_${id}`,
    title: `Task ${id}`,
    done,
    ...(sourceNoteId ? { sourceNoteId, sourceNoteText: `Note ${sourceNoteId}` } : {})
  });
  const note = (id: string, resolved: boolean) => ({
    id,
    text: `Note ${id}`,
    authorName: 'Sam',
    authorRole: 'host',
    createdAt: 1,
    pageId: 'home',
    target: null,
    resolved
  });

  it('counts the tasks to do and the notes open, a note made a task counted once, as the task', async () => {
    const dir = site('client', {
      tasks: { schemaVersion: 1, items: [task('aaaa', false), task('bbbb', true, 'n4'), task('cccc', false, 'n2')] },
      notes: { notes: [note('n1', false), note('n2', false), note('n3', true), note('n4', false)] }
    });
    // n2 is counted as its open task; n4's task is done, so it is a note open of its own.
    expect(await openWork(dir)).toEqual({ tasks: 2, notes: 2 });
    expect(await openWork(site('empty'))).toEqual({ tasks: 0, notes: 0 });
    // A note rewritten since its open task was made from it asks for something else, and counts on its own (#5749).
    const rewritten = site('rewritten', {
      tasks: { schemaVersion: 1, items: [{ ...task('cccc', false, 'n2'), sourceNoteText: 'What n2 said before' }] },
      notes: { notes: [note('n2', false)] }
    });
    expect(await openWork(rewritten)).toEqual({ tasks: 1, notes: 1 });
    // Files the editor wouldn't read as the project's count nothing.
    expect(await openWork(site('broken', { tasks: { items: 'no' }, notes: { notes: [{ id: 'n1' }] } }))).toEqual({ tasks: 0, notes: 0 });
  });

  it('lists them with the card, and keeps Edits waiting from the project’s last close across a restart and a reopening', async () => {
    let settings = await import('../../src/main/settings');
    const dir = site('client', {
      tasks: { schemaVersion: 1, items: [task('aaaa', false)] },
      notes: { notes: [note('n1', false), note('n2', false)] }
    });
    const quiet = site('quiet');
    await settings.addRecent(dir, 'Client', 'p1');
    await settings.addRecent(quiet, 'Quiet', 'p2');
    // Closed with edits waiting.
    await settings.renameRecent(dir, 'Client', true);
    const card = async (d: string) => (await settings.recents()).find((r) => r.dir === d)!;
    expect(await card(dir)).toMatchObject({ editsWaiting: true, openTasks: 1, openNotes: 2 });
    const plain = await card(quiet);
    for (const key of ['editsWaiting', 'openTasks', 'openNotes']) expect(plain).not.toHaveProperty(key);
    // Kept on disk, without the counts, which are read from the folder each time.
    const saved = JSON.parse(readFileSync(join(env.userData, 'settings.json'), 'utf8')).recents as Array<Record<string, unknown>>;
    expect(saved.find((r) => r.dir === dir)).toMatchObject({ editsWaiting: true });
    expect(saved.find((r) => r.dir === dir)).not.toHaveProperty('openTasks');
    vi.resetModules();
    settings = await import('../../src/main/settings');
    expect(await card(dir)).toMatchObject({ editsWaiting: true });
    // Opened again, it says so until it is closed; a close that doesn't know keeps it, one that does says it.
    await settings.addRecent(dir, 'Client', 'p1');
    expect(await card(dir)).toMatchObject({ editsWaiting: true });
    await settings.renameRecent(dir, 'Client', null);
    expect(await card(dir)).toMatchObject({ editsWaiting: true });
    await settings.renameRecent(dir, 'Client', false);
    expect(await card(dir)).not.toHaveProperty('editsWaiting');
    // Another project opened in its folder isn't taken to have them.
    await settings.renameRecent(dir, 'Client', true);
    await settings.addRecent(dir, 'Other', 'p9');
    expect(await card(dir)).not.toHaveProperty('editsWaiting');
  });

  it('says nothing of a project whose folder has gone', async () => {
    const settings = await import('../../src/main/settings');
    const dir = site('gone', { tasks: { schemaVersion: 1, items: [task('aaaa', false)] } });
    await settings.addRecent(dir, 'Gone', 'p1');
    await settings.renameRecent(dir, 'Gone', true);
    rmSync(dir, { recursive: true, force: true });
    const card = (await settings.recents()).find((r) => r.dir === dir)!;
    expect(card.missing).toBe(true);
    expect(recentStatus(card)).toEqual([]);
  });

  it('says them on the card as the toolbar does', () => {
    expect(recentStatus({ editsWaiting: true, openTasks: 1, openNotes: 3 }).map((b) => b.text)).toEqual([
      'Edits waiting',
      '1 task to do',
      '3 notes open'
    ]);
    expect(recentStatus({ openTasks: 2, openNotes: 1 }).map((b) => b.text)).toEqual(['2 tasks to do', '1 note open']);
    expect(recentStatus({})).toEqual([]);
  });
});

describe('What a publish takes off the live site (#6976)', () => {
  const removed = (id: string) => ({ id, title: id, removed: true as const });
  const post = (id: string) => ({ ...removed(id), collectionId: 'blog' });
  const changes = {
    pages: [{ id: 'edited', title: 'Edited' }, removed('page-draft'), removed('page-gone')],
    entries: [post('draft-1'), post('draft-2'), post('later'), post('gone')],
    shared: [{ kind: 'endpoint' as const, route: '/api/old', removed: true as const }]
  };
  const there = {
    page: (id: string) => id === 'page-draft',
    entry: (id: string) => id.startsWith('draft') || id === 'later',
    scheduled: (id: string) => id === 'later'
  };

  it('counts pages and posts by why they leave, and nothing else', () => {
    const parts = changedParts(changes, there);
    expect(removalSummary(parts)).toBe(
      'Publishing removes from the live site: 1 draft page, 2 draft posts, 1 scheduled post, 1 deleted page and 1 deleted post.'
    );
    expect(parts.find((p) => p.key === 'entry:later')).toMatchObject({ change: 'scheduled', target: { kind: 'entry' } });
  });

  it('counts more than one page of a kind', () => {
    const two = changedParts({ pages: [removed('a'), removed('b')], entries: [], shared: [] });
    expect(removalSummary(two)).toBe('Publishing removes from the live site: 2 deleted pages.');
  });

  it('says every page and post goes when the site has since turned to its holding page', () => {
    const parts = changedParts(changes, there);
    expect(removalSummary(parts, false, 'coming-soon')).toBe(
      'Publishing replaces every page and post on the live site with the Coming soon page.'
    );
    expect(removalSummary(parts, false, 'maintenance')).toBe(
      'Publishing replaces every page and post on the live site with the Maintenance page.'
    );
    expect(removalSummary(parts, true, 'maintenance')).toBeNull();
  });

  it('says nothing with no page or post leaving, or when the last publish only delivered the holding page', () => {
    expect(removalSummary(changedParts({ pages: [{ id: 'a', title: 'A', added: true }], entries: [], shared: [] }))).toBeNull();
    expect(removalSummary(changedParts({ pages: [{ id: 'a', title: 'A' }], entries: [], shared: [{ kind: 'header' }] }))).toBeNull();
    expect(removalSummary(changedParts(changes, there), true)).toBeNull();
  });

  it.each(['coming-soon', 'maintenance'] as const)('knows from the kept print that a %s publish delivered no page', async (visibility) => {
    const state = createStarterState('blank', 'Test Studio', false);
    const home = state.pages[state.site.homePageId];
    const about = { ...home, id: 'about', title: 'About', route: '/about/' };
    const project = {
      ...state,
      pages: { ...state.pages, about },
      site: { ...state.site, pageOrder: [...state.site.pageOrder, 'about'] }
    };
    const drafted = { ...project, pages: { ...project.pages, about: { ...about, draft: true } } };
    const held = { ...project, site: { ...project.site, visibility } };
    expect(unexportedChanges(websitePrint(project), websitePrint(drafted))).not.toHaveProperty('wasHeld');
    // As publish history keeps it: the mark has to survive being written and read back.
    const file = join(mkdtempSync(join(tmpdir(), 'so-held-')), 'publish.json');
    const record = { bindingId: 'b', dir: '/p', publishedAt: '2026-12-01T10:00:00.000Z', url: 'https://a.test/', delivery: 'd' };
    writeFileSync(file, JSON.stringify({ host: { ...record, print: websitePrint(held), authored: null } }));
    const kept = (await readPublishRecords(file)).records.host!.print;
    rmSync(dirname(file), { recursive: true });
    expect(unexportedChanges(kept, websitePrint(drafted))).toMatchObject({ wasHeld: true });
    // The mark alone is no change of the website: an approval made of it still stands.
    const unmarked = { ...kept, site: { h: kept.site.h } };
    expect(await printDigest(kept)).toBe(await printDigest(unmarked));
  });
});
