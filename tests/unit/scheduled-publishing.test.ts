/**
 * Scheduled publishing (#5504): an entry out of drafts with a `publishAt` time still ahead is left out of the website
 * as a draft is (its page, the lists and feeds that show it, the sitemap, llms.txt and the site's search) and goes in
 * at that time; what is made for one moment is made again once a scheduled entry's time has come.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { generateProject } from '@generator/index';
import { GenerationCache } from '@generator/cache';
import { RSS_PATH } from '@generator/rss';
import { publishedState } from '@engine/published-state';
import { validateState } from '@pipeline/validate';
import { instantMs } from '@shared/dates';
import { validateOperation } from '@shared/ops';
import { isDraftEntry, isScheduledEntry, scheduleClock } from '@shared/collections';
import { inGenerationDay, nextScheduledTime } from '@shared/generation-day';
import { guestEditProblem } from '@engine/guest-edits';
import { parseRedirectImport } from '@shared/redirect-import';
import { planRedirectImport } from '@engine/redirect-import';
import { cellText } from '../../src/renderer/src/lib/entry-table';
import { leaveOutDrafts } from '../../src/main/export';
import { websitePrint } from '../../src/main/later-edits';
import { ProjectSession } from '../../src/main/project/session';
import {
  bulkStatusOps,
  dueEntries,
  dueEntriesNotice,
  futureDateWarning,
  futureDraftNote,
  localTimeValue,
  postCounts,
  postLive,
  postRows,
  postStatuses,
  publishReview,
  scheduledTimeOf
} from '../../src/renderer/src/lib/posts';
import { run, seoSite } from './fixtures/seo-site';

const AT = '2027-03-10T09:00:00.000Z';
const TIME = Date.parse(AT);
const BEFORE = TIME - 60_000;
const AFTER = TIME + 60_000;
const TITLE = 'Kiln opening night';
const PAGE = 'src/routes/blog/kiln-opening-night/+page.svelte';
const SEARCH = 'src/lib/siteorigin/runtime/search-index.js';

const create = (entryId: string, title: string, fields: Record<string, unknown> = {}): EditOperation =>
  ({ type: 'entry.create', collectionId: 'posts', entryId, title, draft: false, ...fields }) as EditOperation;
const update = (entryId: string, fields: Record<string, unknown>): EditOperation =>
  ({ type: 'entry.update', collectionId: 'posts', entryId, ...fields }) as EditOperation;

/** The blog with one post scheduled for AT, and the site's search on its Home page. */
function scheduledSite(): ProjectState {
  const { state, home } = seoSite();
  return run(
    state,
    { type: 'node.insert', owner: { kind: 'page', id: home }, componentId: 'site.search' },
    create('en_kiln', TITLE, { publishedAt: '2027-03-10', publishAt: '2027-03-10T19:00:00+10:00', excerpt: 'The new kiln’s first firing.' })
  );
}

/** The generated files of the website as visitors get it at `at` that mention the scheduled post. */
function mentioning(s: ProjectState, at: number): string[] {
  vi.setSystemTime(at);
  const files = generateProject(publishedState(s), { instrument: false });
  return [...files].filter(([, content]) => content.includes(TITLE) || content.includes('kiln-opening-night')).map(([path]) => path);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('a scheduled time', () => {
  it('is an ISO 8601 time with its offset, on a real day', () => {
    expect(instantMs('2027-03-10T19:00:00+10:00')).toBe(TIME);
    expect(instantMs('2027-03-10T09:00Z')).toBe(TIME);
    expect(instantMs('2027-03-10T09:00:00.000Z')).toBe(TIME);
    expect(instantMs('2027-03-10T04:00:00-05:00')).toBe(TIME);
    // No offset names no one moment; nor does an impossible day or time.
    for (const bad of ['2027-03-10T09:00', '2027-03-10', '2027-02-30T09:00Z', '2027-03-10T24:00Z', '2027-03-10T09:60Z', 'soon', 5])
      expect(instantMs(bad), String(bad)).toBeUndefined();
  });

  it('is stored in UTC, cleared with null, and refused without an offset', () => {
    const s = scheduledSite();
    expect(s.collections.posts.entries.en_kiln.publishAt).toBe(AT);
    const cleared = run(s, update('en_kiln', { publishAt: null }));
    expect(cleared.collections.posts.entries.en_kiln.publishAt).toBeUndefined();
    expect(() => run(s, update('en_kiln', { publishAt: '2027-03-10T09:00' }))).toThrow();
    // The operation's own schema refuses it before the engine sees it, and takes a time or null.
    expect(validateOperation(update('en_kiln', { publishAt: '2027-03-10T09:00' })).ok).toBe(false);
    expect(validateOperation(update('en_kiln', { publishAt: AT })).ok).toBe(true);
    expect(validateOperation(update('en_kiln', { publishAt: null })).ok).toBe(true);
    // Other edits keep it.
    expect(run(s, update('en_kiln', { title: 'Kiln night' })).collections.posts.entries.en_kiln.publishAt).toBe(AT);
  });

  it('leaves an entry out of drafts but not yet due out of the website, and a draft a draft', () => {
    const s = scheduledSite();
    const kiln = s.collections.posts.entries.en_kiln;
    expect(isScheduledEntry(kiln, BEFORE)).toBe(true);
    expect(isDraftEntry(kiln, BEFORE)).toBe(true);
    // At its time and after, it is on the website.
    expect(isDraftEntry(kiln, TIME)).toBe(false);
    expect(isDraftEntry(kiln, AFTER)).toBe(false);
    // A draft keeps its time for when it comes out of drafts: still a draft, not scheduled.
    const draft = { ...kiln, draft: true };
    expect(isScheduledEntry(draft, BEFORE)).toBe(false);
    expect(isDraftEntry(draft, AFTER)).toBe(true);
    expect(scheduleClock(s, BEFORE)).toBe('');
    expect(scheduleClock(s, AFTER)).toBe('en_kiln');
    // Every entry whose time has come, by ID; the next time still to come.
    const two = run(s, create('en_glaze', 'Glaze notes', { publishAt: new Date(AFTER + 60_000).toISOString() }));
    expect(scheduleClock(two, AFTER)).toBe('en_kiln');
    expect(scheduleClock(two, AFTER + 60_000)).toBe('en_glaze,en_kiln');
    expect(nextScheduledTime(two, BEFORE)).toBe(TIME);
    expect(nextScheduledTime(two, TIME)).toBe(AFTER + 60_000);
    expect(nextScheduledTime(two, AFTER + 60_000)).toBeUndefined();
  });

  it('keeps a clock for the span it holds, across moments either way, without walking the entries again', () => {
    const two = run(scheduledSite(), create('en_glaze', 'Glaze notes', { publishAt: new Date(AFTER + 60_000).toISOString() }));
    // Each collection's entries counted as they are read.
    let reads = 0;
    const collections = Object.fromEntries(
      Object.entries(two.collections).map(([id, c]) => {
        const copy = { ...c };
        Object.defineProperty(copy, 'entries', { enumerable: true, get: () => (reads++, c.entries) });
        return [id, copy];
      })
    );
    const s = { ...two, collections } as ProjectState;
    // Moments out of order: later, earlier, at each time exactly, and back.
    const asked: Array<[number, string]> = [
      [AFTER + 120_000, 'en_glaze,en_kiln'],
      [BEFORE, ''],
      [TIME, 'en_kiln'],
      [AFTER + 60_000, 'en_glaze,en_kiln'],
      [AFTER, 'en_kiln'],
      [TIME - 1, '']
    ];
    for (const [at, clock] of asked) expect(scheduleClock(s, at), String(at)).toBe(clock);
    // Inside the span the last answer holds for (from TIME up to the glaze's time), nothing is read again.
    scheduleClock(s, TIME);
    const before = reads;
    for (let at = TIME; at < AFTER + 60_000; at += 1_000) expect(scheduleClock(s, at)).toBe('en_kiln');
    // A run's copy of the state for a moment shares its documents, and so the clock kept for them.
    expect(scheduleClock({ ...s }, AFTER)).toBe('en_kiln');
    expect(reads).toBe(before);
    // Past it, the entries are read again.
    expect(scheduleClock(s, AFTER + 60_000)).toBe('en_glaze,en_kiln');
    expect(reads).toBeGreaterThan(before);
  });

  it('holds back an entry whose stored time names no moment, with a warning', () => {
    const s = structuredClone(scheduledSite());
    s.collections.posts.entries.en_kiln.publishAt = 'next Tuesday';
    expect(isDraftEntry(s.collections.posts.entries.en_kiln, AFTER)).toBe(true);
    const found = validateState(s).find((d) => d.code === 'ENTRY_DATE_INVALID' && d.site === 'publishAt');
    expect(found?.severity).toBe('warning');
    expect(found?.message).toMatch(/scheduled time/);
    // A time that names one raises nothing.
    expect(validateState(scheduledSite()).some((d) => d.code === 'ENTRY_DATE_INVALID')).toBe(false);
  });

  it('is the host’s to set: a live session’s guest never schedules a draft', () => {
    const s = run(scheduledSite(), create('en_draft', 'Glaze notes', { draft: true }));
    expect(guestEditProblem(s, run(s, update('en_draft', { publishAt: AT })))).toMatch(/publishAt/);
    expect(guestEditProblem(s, run(s, create('en_new', 'New', { draft: true, publishAt: AT })))).toMatch(/Only the host/);
    expect(guestEditProblem(s, run(s, update('en_draft', { title: 'Glaze' })))).toBeNull();
  });

  it('is the moment of the generator run in progress, so one run agrees with itself', () => {
    const kiln = scheduledSite().collections.posts.entries.en_kiln;
    expect(inGenerationDay('2027-03-10', () => isDraftEntry(kiln), BEFORE)).toBe(true);
    expect(inGenerationDay('2027-03-10', () => isDraftEntry(kiln), AFTER)).toBe(false);
    // A run inside one keeps the outer run's moment.
    expect(inGenerationDay('2027-03-10', () => inGenerationDay('2027-03-10', () => isDraftEntry(kiln), AFTER), BEFORE)).toBe(true);
  });
});

describe('the website around a scheduled time', () => {
  it('leaves the post out of its page, the blog, the sitemap, RSS, llms.txt and search until its time, then has it in all of them', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = scheduledSite();
    expect(mentioning(s, BEFORE)).toEqual([]);
    const after = mentioning(s, AFTER);
    for (const path of [PAGE, RSS_PATH, 'static/sitemap.xml', 'static/llms.txt', SEARCH]) expect(after, path).toContain(path);
    // The blog's own list of posts.
    expect(after.some((p) => p.startsWith('src/routes/blog/+page'))).toBe(true);
    // Exactly at its time, too.
    expect(mentioning(s, TIME)).toEqual(after);
    // The print the publish status compares follows it, for the same state.
    vi.setSystemTime(BEFORE);
    expect(Object.keys(websitePrint(s))).not.toContain('entry:en_kiln');
    vi.setSystemTime(AFTER);
    expect(Object.keys(websitePrint(s))).toContain('entry:en_kiln');
  });

  it('keeps the scheduled post’s address: no other post can take it meanwhile', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE);
    expect(() => run(scheduledSite(), create('en_other', TITLE, { slug: 'kiln-opening-night' }))).toThrow();
    // Nor one given the same title, which gets an address of its own.
    const other = run(scheduledSite(), create('en_other', TITLE));
    expect(other.collections.posts.entries.en_other.slug).not.toBe('kiln-opening-night');
  });

  it('points a redirect pasted to the scheduled post’s address at the post itself, and says it waits for its time', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE);
    const p = planRedirectImport(scheduledSite(), parseRedirectImport('/old-kiln/ /blog/kiln-opening-night/'));
    expect(p.ops[0]).toMatchObject({ entryId: 'en_kiln' });
    expect(p.rows[0].note).toMatch(/is scheduled, so the website leaves this out until its time comes/);
  });

  it('makes the files again from the very same state once the time has come, cached or not', () => {
    const s = scheduledSite();
    const cache = new GenerationCache();
    const before = generateProject(s, { at: BEFORE }, cache);
    expect(before.get(RSS_PATH)).not.toContain(TITLE);
    const warm = generateProject(s, { at: AFTER }, cache);
    expect(warm.get(RSS_PATH)).toContain(TITLE);
    expect(warm).toEqual(generateProject(s, { at: AFTER }));
    // Asked for the earlier moment again, the cache makes that one again rather than keeping the later files.
    expect(generateProject(s, { at: BEFORE }, cache).get(RSS_PATH)).not.toContain(TITLE);
  });

  it('stages the files made before the time as they are at the export’s moment', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE);
    const dir = mkdtempSync(join(tmpdir(), 'so-scheduled-export-'));
    try {
      const s = scheduledSite();
      const session = await ProjectSession.create(dir, s);
      session.settleMs = 0;
      const madeAt = session.filesAt;
      expect(madeAt).toBe(BEFORE);
      await session.close();
      expect(readFileSync(join(dir, RSS_PATH), 'utf8')).not.toContain(TITLE);
      vi.setSystemTime(AFTER);
      await leaveOutDrafts(dir, s, publishedState(s), undefined, { madeAt });
      expect(readFileSync(join(dir, RSS_PATH), 'utf8')).toContain(TITLE);
      expect(readFileSync(join(dir, PAGE), 'utf8')).toContain(TITLE);
      expect(readFileSync(join(dir, RSS_PATH), 'utf8')).toBe(generateProject(publishedState(s), { instrument: false }).get(RSS_PATH));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the Posts workspace', () => {
  it('counts and filters published, scheduled and draft posts apart', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE);
    const s = run(scheduledSite(), create('en_draft', 'Glaze notes', { draft: true, publishAt: AT }));
    const posts = s.collections.posts;
    expect(postCounts(posts)).toEqual({ all: 3, published: 1, scheduled: 1, drafts: 1 });
    expect(postRows(posts, '', 'title', { status: 'scheduled' }).map((r) => r.id)).toEqual(['en_kiln']);
    expect(postRows(posts, '', 'title', { status: 'published' }).map((r) => r.id)).toEqual(['en_spring']);
    expect(postRows(posts, '', 'title', { status: 'drafts' }).map((r) => r.id)).toEqual(['en_draft']);
    expect(postRows(posts, 'kiln', 'title', {}).find((r) => r.id === 'en_kiln')).toMatchObject({ draft: false, scheduled: true });
    expect(postStatuses(postCounts(posts), 'all').map((x) => x.id)).toEqual(['all', 'published', 'scheduled', 'drafts']);
    // Its time come, it is published.
    vi.setSystemTime(AFTER);
    expect(postCounts(posts)).toEqual({ all: 3, published: 2, scheduled: 0, drafts: 1 });
    // A collection scheduling nothing keeps its three filters, but for the one chosen.
    expect(postStatuses(postCounts(posts), 'all').map((x) => x.id)).toEqual(['all', 'published', 'drafts']);
    expect(postStatuses(postCounts(posts), 'scheduled').map((x) => x.id)).toContain('scheduled');
  });

  it('says a scheduled post is scheduled, never a draft, even where it is still live', () => {
    expect(postLive('en_kiln', false, null, undefined, false, true)).toBe('scheduled');
    expect(postLive('en_kiln', false, null, undefined, false, false)).toBe('queued');
    expect(postLive('en_kiln', true, null, undefined, false, false)).toBe('draft');
    const host = { state: 'changes' as const, entries: { en_kiln: 'removed' as const } };
    expect(postLive('en_kiln', false, { hostTarget: host }, undefined, false, true)).toBe('scheduled');
    expect(postLive('en_kiln', true, { hostTarget: host }, undefined, false, false)).toBe('still-live');
    expect(postLive('en_kiln', false, { hostTarget: host }, undefined, true, true)).toBe('removing');
  });

  it('says Scheduled in the table’s status column, and sorts by it', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE);
    const s = scheduledSite();
    const posts = s.collections.posts;
    const status = { key: 'status', kind: 'status', label: 'Status' } as never;
    expect(cellText(s, posts, posts.entries.en_kiln, status)).toBe('Scheduled');
    expect(cellText(s, posts, posts.entries.en_spring, status)).toBe('Published');
    vi.setSystemTime(AFTER);
    expect(cellText(s, posts, posts.entries.en_kiln, status)).toBe('Published');
  });

  it('adds scheduled drafts to the next publish without asking about their dates, and counts them', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE);
    const s = run(
      scheduledSite(),
      create('en_draft', 'Glaze notes', { draft: true, publishedAt: '2027-04-01', publishAt: '2027-04-01T09:00:00Z' }),
      create('en_later', 'Wheel class', { draft: true, publishedAt: '2027-04-01' })
    );
    const plan = bulkStatusOps(s, 'posts', ['en_draft', 'en_later'], false, '2027-03-09');
    expect(plan.ops).toEqual([
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_draft', draft: false },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_later', draft: false }
    ]);
    expect(plan.future.map((f) => f.id)).toEqual(['en_later']);
    expect(plan.scheduled).toBe(1);
    const back = bulkStatusOps(s, 'posts', ['en_kiln'], true, '2027-03-09');
    expect(back.ops).toEqual([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_kiln', draft: true }]);
    expect(back.scheduled).toBe(0);
  });

  it('takes a date-and-time field’s value on this computer’s clock, and shows a stored time the same way', () => {
    const stored = scheduledTimeOf('2027-03-10T09:30')!;
    expect(stored).toMatch(/Z$/);
    expect(localTimeValue(stored)).toBe('2027-03-10T09:30');
    expect(scheduledTimeOf('2027-02-30T09:30')).toBeUndefined();
    expect(scheduledTimeOf('')).toBeUndefined();
    // A day of the month written with one digit is padded back, and a year before 100 stays one.
    expect(localTimeValue(scheduledTimeOf('2027-03-01T07:05'))).toBe('2027-03-01T07:05');
    expect(localTimeValue(scheduledTimeOf('0050-03-01T07:05'))).toBe('0050-03-01T07:05');
    expect(localTimeValue('soon')).toBe('');
  });

  it('asks nothing of a date ahead when the post waits for its time anyway', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE);
    const s = run(scheduledSite(), update('en_kiln', { draft: true, publishedAt: '2027-03-20' }));
    const posts = s.collections.posts;
    const kiln = posts.entries.en_kiln;
    // Its review asks only what it is missing, nothing of its date, and offers to schedule it, never to publish it now.
    const review = publishReview(s, posts, kiln, 'post', 'en', '2027-03-09', 'kiln.example', true);
    expect(review).not.toBeNull();
    expect(JSON.stringify(review)).not.toMatch(/has not come yet|Publish at/);
    expect(review).toMatchObject({ confirmLabel: expect.stringMatching(/^Schedule/), title: expect.stringMatching(/^Schedule this post/) });
    expect(review!.body).toMatch(/leaves it out until/);
    expect(futureDraftNote(kiln, 'post', '2027-03-09')).toBeNull();
    expect(futureDateWarning({ ...kiln, draft: false }, 'post', 'en', '2027-03-09')).toBeNull();
    // Without a time, the date ahead is asked about, and says what holds a post back.
    const unscheduled = { ...kiln, publishAt: undefined };
    expect(JSON.stringify(publishReview(s, posts, unscheduled, 'post', 'en', '2027-03-09'))).toMatch(
      /has not come yet\. The date alone holds nothing back: to keep it off the website until a time, set Publish at\./
    );
    expect(futureDraftNote(unscheduled, 'post', '2027-03-09')).toMatch(/set Publish at/);
  });

  it('names the scheduled entries whose time has come and that the last publish can’t have carried', () => {
    const s = scheduledSite();
    // Not yet due.
    expect(dueEntries(s, null, BEFORE)).toEqual([]);
    const due = [{ collectionId: 'posts', entryId: 'en_kiln', title: TITLE }];
    // Never published, or no target: due.
    expect(dueEntries(s, null, AFTER)).toEqual(due);
    // Published before its time: due.
    const before = new Date(BEFORE).toISOString();
    expect(dueEntries(s, { publishedAt: before }, AFTER)).toEqual(due);
    expect(dueEntries(s, { hostTarget: { publishedAt: before } }, AFTER)).toEqual(due);
    // The host's record of its next build decides where it has one: new there, it is due, whenever it last published.
    expect(dueEntries(s, { hostTarget: { publishedAt: before, entries: { en_kiln: 'new' } } }, AFTER)).toEqual(due);
    // Not listed, the host has it already (a live post rescheduled, whose time came round again).
    expect(dueEntries(s, { hostTarget: { publishedAt: before, entries: {} } }, AFTER)).toEqual([]);
    // Published exactly at its time, with no record of what it held: a publish begun before it may have left it out.
    expect(dueEntries(s, { hostTarget: { publishedAt: AT } }, AFTER)).toEqual(due);
    expect(dueEntries(s, { publishedAt: AT }, AFTER)).toEqual(due);
    // Published after its time, with the host's record of it: carried, and changed since is still there.
    const after = new Date(AFTER).toISOString();
    expect(dueEntries(s, { hostTarget: { publishedAt: after, entries: {} } }, AFTER + 1)).toEqual([]);
    expect(dueEntries(s, { hostTarget: { publishedAt: after, entries: { en_kiln: 'changed' } } }, AFTER + 1)).toEqual([]);
    // Publish showing Git, when the host was published to last: what Git has is not known, so the time says.
    const both = { by: 'host' as const, publishedAt: after, hostTarget: { publishedAt: after, entries: {} } };
    expect(dueEntries(s, both, AFTER + 1)).toEqual([]);
    expect(dueEntries(s, both, AFTER + 1, 'git')).toEqual(due);
    expect(dueEntries(s, { ...both, hostTarget: { publishedAt: after, entries: { en_kiln: 'new' as const } } }, AFTER + 1, 'host')).toEqual(
      due
    );
    expect(dueEntries(s, { ...both, by: 'git' as const }, AFTER + 1, 'git')).toEqual([]);
    // A publish begun before its time and heard to finish after it left it out: the record says it is new there.
    expect(dueEntries(s, { hostTarget: { publishedAt: after, entries: { en_kiln: 'new' } } }, AFTER + 1)).toEqual(due);
    // A Git repository says the same in its changes.
    expect(dueEntries(s, { publishedAt: after, changes: { entries: [{ id: 'en_kiln', added: true }] } }, AFTER + 1)).toEqual(due);
    expect(dueEntries(s, { publishedAt: after }, AFTER + 1)).toEqual([]);
    // Git's changes decide whenever it last published: not added there, it has it.
    expect(dueEntries(s, { publishedAt: before, changes: { entries: [] } }, AFTER)).toEqual([]);
    expect(dueEntries(s, { publishedAt: before, changes: { entries: [{ id: 'en_kiln' }] } }, AFTER)).toEqual([]);
    expect(dueEntries(s, { publishedAt: before, changes: { entries: [{ id: 'en_kiln', added: true }] } }, AFTER)).toEqual(due);
    expect(dueEntriesNotice(due)).toBe(`“${TITLE}” was scheduled for a time that has come. The next publish puts it on the website.`);
    expect(dueEntriesNotice([...due, { ...due[0], entryId: 'en_x' }])).toMatch(/^2 scheduled entries/);
    expect(dueEntriesNotice([])).toBeNull();
  });
});
