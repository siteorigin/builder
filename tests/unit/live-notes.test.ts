import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { checkRpcRequest } from '@shared/live/capabilities';
import { encodeFrame } from '@shared/live/messages';
import { NOTE_TEXT_MAX, normalizeNoteText } from '@shared/live/note-text';
import {
  fitNotePlace,
  isGuestNotes,
  isLiveNotes,
  MAX_NOTES,
  MAX_NOTES_BYTES,
  NOTE_DRAFT_SCHEMA,
  NOTE_PATH_MAX,
  NOTE_PLACE_MAX,
  NOTES_CHANGED,
  type LiveNote
} from '@shared/live/notes';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { applyOperations } from '@pipeline/apply';
import { entryRoute } from '@shared/collections';
import { notePreviewPaths } from '@shared/noteHandoff';
import { makeNote, notePlace, NotesStore } from '../../src/main/project/notes';

/** Pinned notes (#770): the contract guests are held to, and how the host keeps them on disk. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir() {
  const d = mkdtempSync(join(tmpdir(), 'so-notes-'));
  dirs.push(d);
  return d;
}

const owner = async (fn: () => Promise<unknown>) => (await fn(), true);
const note = (id: string, extra: Partial<LiveNote> = {}): LiveNote => ({
  id,
  text: `Note ${id}`,
  authorName: 'Ann',
  authorRole: 'viewer',
  createdAt: 1,
  pageId: 'p1',
  target: null,
  resolved: false,
  ...extra
});

function project(): { state: ProjectState; home: string; about: string } {
  const state = createStarterState('blank', 'Acme', false);
  const home = state.site.homePageId;
  const about = 'p_about';
  state.pages[about] = { ...structuredClone(state.pages[home]), id: about, title: 'About', route: '/about-us/' };
  return { state, home, about };
}

describe('the notes contract', () => {
  it('keeps a note to 280 characters once spaces are run together, with nothing hidden in it', () => {
    expect(normalizeNoteText('  Swap   this\nphoto ')).toBe('Swap this photo');
    expect(normalizeNoteText('a'.repeat(NOTE_TEXT_MAX))).toBe('a'.repeat(NOTE_TEXT_MAX));
    expect(normalizeNoteText('a'.repeat(NOTE_TEXT_MAX + 1))).toBeNull();
    // Characters, not UTF-16 units: an emoji is one.
    expect(normalizeNoteText('😀'.repeat(NOTE_TEXT_MAX))).not.toBeNull();
    for (const bad of ['', '   ', 'a\u0000b', 'a‮b', '​']) expect(normalizeNoteText(bad), JSON.stringify(bad)).toBeNull();
  });

  it('takes a note’s text, and one of a page or an address, and nothing a guest may not choose', () => {
    expect(checkRpcRequest('viewer', 'notes.add', [{ text: 'Hi', previewPath: '/about-us/' }])).toEqual({
      ok: true,
      value: { method: 'notes.add', args: [{ text: 'Hi', previewPath: '/about-us/' }] }
    });
    expect(checkRpcRequest('viewer', 'notes.list', [])).toEqual({ ok: true, value: { method: 'notes.list', args: [] } });
    expect(checkRpcRequest('collaborator', 'notes.resolve', ['n1', true])).toEqual({
      ok: true,
      value: { method: 'notes.resolve', args: ['n1', true] }
    });
    expect(checkRpcRequest('collaborator', 'notes.delete', ['n1'])).toEqual({ ok: true, value: { method: 'notes.delete', args: ['n1'] } });
    // Clear resolved (#4033) deletes only while a note is still resolved.
    expect(checkRpcRequest('collaborator', 'notes.delete', ['n1', true])).toEqual({
      ok: true,
      value: { method: 'notes.delete', args: ['n1', true] }
    });
    expect(checkRpcRequest('collaborator', 'notes.delete', ['n1', false])).toEqual({
      ok: true,
      value: { method: 'notes.delete', args: ['n1', false] }
    });
    for (const args of [
      [{ text: 'Hi' }],
      [{ text: 'Hi', pageId: 'p1', previewPath: '/' }],
      [{ text: 'Hi', pageId: 'p1', createdAt: 1 }],
      [{ text: 'Hi', pageId: 'p1', authorName: 'Host' }],
      [{ text: 'Hi', previewPath: '//evil.example/' }],
      [{ text: 'Hi', pageId: 'p1', target: { owner: { kind: 'page', id: 'p1' } } }]
    ])
      expect(checkRpcRequest('viewer', 'notes.add', args), JSON.stringify(args)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_ARGUMENT' }
      });
    // A collection's entry is the host's editor's to name (#4035), whatever the guest's role.
    for (const role of ['viewer', 'copy-editor', 'collaborator'] as const)
      expect(checkRpcRequest(role, 'notes.add', [{ text: 'Hi', collectionId: 'posts', entryId: 'en_1' }]), role).toMatchObject({
        ok: false,
        error: { code: 'INVALID_ARGUMENT' }
      });
    expect(checkRpcRequest('viewer', 'notes.list', ['x'])).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(checkRpcRequest('collaborator', 'notes.resolve', ['n1'])).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(checkRpcRequest('collaborator', 'notes.delete', ['../x'])).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    for (const args of [['n1', 'yes'], ['n1', true, true], ['../x', true], []])
      expect(checkRpcRequest('collaborator', 'notes.delete', args), JSON.stringify(args)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_ARGUMENT' }
      });
    expect(checkRpcRequest('viewer', 'notes.delete', ['n1'])).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
  });

  it('carries the change of notes, and the notes themselves, in frames each side reads', () => {
    expect(encodeFrame('host-to-relay', { type: 'rpc:event', event: 'notes:changed', payload: NOTES_CHANGED }).ok).toBe(true);
    expect(
      encodeFrame('guest-to-relay', { type: 'rpc:request', requestId: 'r1', method: 'notes.add', args: [{ text: 'Hi', previewPath: '/' }] })
        .ok
    ).toBe(true);
    expect(isLiveNotes({ notes: [note('n1')], guestNotes: true })).toBe(true);
    expect(isLiveNotes({ notes: [{ ...note('n1'), extra: 1 }], guestNotes: true })).toBe(false);
  });
});

describe('a note’s place and width for guests (#2188)', () => {
  it('takes the width a note was written at, a whole number of pixels a view can be', () => {
    expect(checkRpcRequest('viewer', 'notes.add', [{ text: 'Hi', previewPath: '/', viewportWidth: 390 }])).toMatchObject({
      ok: true,
      value: { args: [{ viewportWidth: 390 }] }
    });
    for (const viewportWidth of [199, 8193, 390.5, '390', null])
      expect(
        checkRpcRequest('viewer', 'notes.add', [{ text: 'Hi', previewPath: '/', viewportWidth }]),
        String(viewportWidth)
      ).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(
      makeNote({ text: 'Hi', pageId: 'p1', viewportWidth: 390 }, { pageId: 'p1', target: null }, { name: 'Ann', role: 'viewer' })
    ).toMatchObject({ viewportWidth: 390 });
    expect(makeNote({ text: 'Hi', pageId: 'p1' }, { pageId: 'p1', target: null }, { name: 'AI', role: 'host' })).not.toHaveProperty(
      'viewportWidth'
    );
    expect(isLiveNotes({ notes: [note('n1', { viewportWidth: 834 })], guestNotes: true })).toBe(true);
    expect(isLiveNotes({ notes: [note('n1', { viewportWidth: 10 })], guestNotes: true })).toBe(false);
  });

  it('cuts a place’s name to fit, at a whole character', () => {
    expect(fitNotePlace('Hero on Home')).toBe('Hero on Home');
    const long = fitNotePlace(`${'a'.repeat(NOTE_PLACE_MAX - 2)}😀😀`);
    expect(long.length).toBeLessThanOrEqual(NOTE_PLACE_MAX);
    expect(long.endsWith('…')).toBe(true);
    expect(long).not.toMatch(/[\uD800-\uDBFF]…$/);
    expect(fitNotePlace('x'.repeat(NOTE_PLACE_MAX))).toHaveLength(NOTE_PLACE_MAX);
  });

  it('sends a guest the notes at their cap, each place named at its longest, in one frame', () => {
    const deep = Array.from({ length: 16 }, (_, i) => `${i}`.padEnd(128, 'x'));
    const target = { owner: { kind: 'page' as const, id: 'p1' }, instancePath: deep, nodeId: 'n', itemPath: deep };
    const id = (i: number) => `${i}`.padStart(64, 'n');
    const notes: LiveNote[] = [];
    while (
      notes.length < MAX_NOTES &&
      Buffer.byteLength(JSON.stringify([...notes, note(id(notes.length), { target, viewportWidth: 8192 })])) <= MAX_NOTES_BYTES
    )
      notes.push(note(id(notes.length), { target, viewportWidth: 8192 }));
    const places = Object.fromEntries(notes.map((n) => [n.id, fitNotePlace('"€'.repeat(NOTE_PLACE_MAX))]));
    // Each note's page at the longest address it is given (#4039).
    const longest = `/${'%E2%82%AC'.repeat(Math.floor((NOTE_PATH_MAX - 2) / 9))}/`.padEnd(NOTE_PATH_MAX - 1, 'a').concat('/');
    expect(longest).toHaveLength(NOTE_PATH_MAX);
    const paths = Object.fromEntries(notes.map((n) => [n.id, longest]));
    const result = { notes, guestNotes: true, places, paths };
    expect(isGuestNotes(result)).toBe(true);
    expect(isGuestNotes({ ...result, places: { ...places, [notes[0].id]: 'x'.repeat(NOTE_PLACE_MAX + 1) } })).toBe(false);
    expect(isGuestNotes({ ...result, paths: { ...paths, [notes[0].id]: `${longest}a` } })).toBe(false);
    expect(isGuestNotes({ ...result, paths: { [notes[0].id]: 'https://elsewhere.test/' } })).toBe(false);
    expect(isGuestNotes({ ...result, paths: { [notes[0].id]: '/<b>/' } })).toBe(false);
    expect(isGuestNotes({ notes, guestNotes: true, places })).toBe(false);
    expect(isGuestNotes({ notes, guestNotes: true })).toBe(false);
    expect(
      encodeFrame('host-to-relay', { type: 'rpc:response', guestId: 'g1', requestId: 'q1', method: 'notes.list', ok: true, result }).ok
    ).toBe(true);
  });

  // #4039: with every note there can be, each a place and an address at their longest beside it, the place in characters
  // JSON writes six bytes for each.
  it('sends a guest the most notes there can be, at their cap, each place and address at its longest, in one frame', () => {
    const id = (i: number) => `${i}`.padStart(64, 'n');
    const notesOf = (segments: number, text: string) => {
      const deep = Array.from({ length: segments }, (_, j) => `${j}`.padEnd(128, 'x'));
      const target = { owner: { kind: 'page' as const, id: 'p1' }, instancePath: deep, nodeId: 'n', itemPath: deep };
      return Array.from({ length: MAX_NOTES }, (_, i) => note(id(i), { text, target, viewportWidth: 8192 }));
    };
    const size = (notes: LiveNote[]) => Buffer.byteLength(JSON.stringify(notes));
    let segments = 16;
    while (segments > 0 && size(notesOf(segments, 'x')) > MAX_NOTES_BYTES) segments--;
    const spare = MAX_NOTES_BYTES - size(notesOf(segments, 'x'));
    const notes = notesOf(segments, 'x'.repeat(Math.min(NOTE_TEXT_MAX, 1 + Math.floor(spare / MAX_NOTES))));
    expect(notes).toHaveLength(MAX_NOTES);
    expect(size(notes)).toBeLessThanOrEqual(MAX_NOTES_BYTES);
    expect(size(notes)).toBeGreaterThan(MAX_NOTES_BYTES - MAX_NOTES);
    const places = Object.fromEntries(notes.map((n) => [n.id, fitNotePlace('\u0001'.repeat(NOTE_PLACE_MAX))]));
    expect(Buffer.byteLength(JSON.stringify(places[notes[0].id]))).toBe(NOTE_PLACE_MAX * 6 + 2);
    const longest = `/${'%E2%82%AC'.repeat(Math.floor((NOTE_PATH_MAX - 2) / 9))}/`.padEnd(NOTE_PATH_MAX - 1, 'a').concat('/');
    expect(longest).toHaveLength(NOTE_PATH_MAX);
    const result = { notes, guestNotes: true, places, paths: Object.fromEntries(notes.map((n) => [n.id, longest])) };
    expect(isGuestNotes(result)).toBe(true);
    expect(
      encodeFrame('host-to-relay', { type: 'rpc:response', guestId: 'g1', requestId: 'q1', method: 'notes.list', ok: true, result }).ok
    ).toBe(true);
  });
});

describe('where a note is', () => {
  it('finds the page by its address, whatever its query or trailing slash', () => {
    const { state, home, about } = project();
    expect(notePlace(state, { text: 'x', previewPath: '/about-us/' })).toEqual({ pageId: about, target: null });
    expect(notePlace(state, { text: 'x', previewPath: '/about-us?ref=1' })).toEqual({ pageId: about, target: null });
    expect(notePlace(state, { text: 'x', previewPath: '/' })).toEqual({ pageId: home, target: null });
    expect(typeof notePlace(state, { text: 'x', previewPath: '/nowhere/' })).toBe('string');
    expect(typeof notePlace(state, { text: 'x', pageId: 'p_gone' })).toBe('string');
  });

  // #2186: a guest in the browser viewer on a blog post, a case study or a collection's index could write a note, and
  // was then told it was on none of the site's pages.
  it('finds a collection’s entry, or its index and the index’s later pages and archives, by its address', () => {
    const run = (st: ProjectState, ...ops: EditOperation[]) => applyOperations(st, ops).state;
    const post = (entryId: string, title: string, extra: Record<string, unknown> = {}) =>
      ({
        type: 'entry.create',
        collectionId: 'posts',
        entryId,
        title,
        publishedAt: '2026-04-01',
        draft: false,
        body: [`${title}.`],
        ...extra
      }) as EditOperation;
    const state = run(
      project().state,
      {
        type: 'collection.create',
        collectionId: 'posts',
        pageSize: 1,
        taxonomies: { categories: { label: 'Categories', terms: { news: { label: 'News' }, craft: { label: 'Craft' } } } }
      } as EditOperation,
      post('en_kiln', 'New kiln', { terms: { categories: ['news'] } }),
      post('en_glaze', 'Glaze night'),
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_draft',
        title: 'Secret plans',
        publishedAt: '2026-05-01'
      } as EditOperation,
      { type: 'collection.create', collectionId: 'work', name: 'Case studies' } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'work',
        entryId: 'en_grid',
        title: 'Nordic grid',
        publishedAt: '2026-04-01',
        draft: false,
        body: ['Grid.']
      } as EditOperation
    );
    const blog = state.collections.posts;
    const kiln = entryRoute(blog, blog.entries.en_kiln)!;
    const index = blog.settings.route!;
    expect(notePlace(state, { text: 'x', previewPath: kiln })).toEqual({ collectionId: 'posts', entryId: 'en_kiln', target: null });
    expect(notePlace(state, { text: 'x', previewPath: `${kiln.slice(0, -1)}?ref=1` })).toEqual({
      collectionId: 'posts',
      entryId: 'en_kiln',
      target: null
    });
    // Another spelling of its address is no page of the website's (its routes are matched as they are spelled).
    expect(typeof notePlace(state, { text: 'x', previewPath: kiln.toUpperCase() })).toBe('string');
    const work = state.collections.work;
    expect(notePlace(state, { text: 'x', previewPath: entryRoute(work, work.entries.en_grid)! })).toEqual({
      collectionId: 'work',
      entryId: 'en_grid',
      target: null
    });
    expect(notePlace(state, { text: 'x', previewPath: work.settings.route! })).toEqual({ collectionId: 'work', target: null });
    // A draft shows in the preview the guests see, as a draft page does.
    expect(notePlace(state, { text: 'x', previewPath: entryRoute(blog, blog.entries.en_draft)! })).toEqual({
      collectionId: 'posts',
      entryId: 'en_draft',
      target: null
    });
    expect(notePlace(state, { text: 'x', previewPath: index })).toEqual({ collectionId: 'posts', target: null });
    expect(notePlace(state, { text: 'x', previewPath: `${index}page/2/` })).toEqual({ collectionId: 'posts', target: null });
    expect(notePlace(state, { text: 'x', previewPath: `${index}category/news/` })).toEqual({ collectionId: 'posts', target: null });
    expect(typeof notePlace(state, { text: 'x', previewPath: `${index}PAGE/2/` })).toBe('string');
    // Pages the index does not have (the draft is not listed, so two posts make two pages), and an archive of a category
    // with nothing in it, are none of the site's.
    expect(typeof notePlace(state, { text: 'x', previewPath: `${index}page/3/` })).toBe('string');
    expect(typeof notePlace(state, { text: 'x', previewPath: `${index}category/craft/` })).toBe('string');
    expect(typeof notePlace(state, { text: 'x', previewPath: `${index}no-such-post/` })).toBe('string');
    // Nothing on a collection's page is one of the project's elements to pin a note to.
    expect(
      notePlace(state, {
        text: 'x',
        previewPath: kiln,
        target: { owner: { kind: 'page', id: state.site.homePageId }, instancePath: [], nodeId: 'n1' }
      })
    ).toMatch(/cannot be pinned/);

    const made = makeNote(
      { text: 'Swap the photo', previewPath: kiln },
      { collectionId: 'posts', entryId: 'en_kiln', target: null },
      { name: 'Ann', role: 'viewer' },
      42
    );
    expect(made).toMatchObject({ collectionId: 'posts', entryId: 'en_kiln', target: null });
    expect(made).not.toHaveProperty('pageId');
    expect(isLiveNotes({ notes: [made], guestNotes: true })).toBe(true);
    const onIndex = makeNote(
      { text: 'Tidy the list', previewPath: index },
      { collectionId: 'posts', target: null },
      { name: 'Ann', role: 'viewer' }
    );
    expect(onIndex).toMatchObject({ collectionId: 'posts', target: null });
    expect(onIndex).not.toHaveProperty('entryId');
    expect(onIndex).not.toHaveProperty('pageId');
    expect(isLiveNotes({ notes: [onIndex], guestNotes: true })).toBe(true);
  });

  it('gives a note the archive page the website writes over a draft page at its address', () => {
    const state = applyOperations(project().state, [
      { type: 'collection.create', collectionId: 'posts', pageSize: 1 },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_a', title: 'A', publishedAt: '2026-04-01', draft: false, body: ['A.'] },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_b', title: 'B', publishedAt: '2026-03-01', draft: false, body: ['B.'] }
    ] as EditOperation[]).state;
    const second = `${state.collections.posts.settings.route}page/2/`;
    state.pages.p_draft = {
      ...structuredClone(state.pages[state.site.homePageId]),
      id: 'p_draft',
      title: 'Old page two',
      route: second,
      draft: true
    };
    expect(notePlace(state, { text: 'x', previewPath: second })).toEqual({ collectionId: 'posts', target: null });
    // A published page there holds the address, and the index's series stops before it.
    state.pages.p_draft.draft = false;
    expect(notePlace(state, { text: 'x', previewPath: second })).toEqual({ pageId: 'p_draft', target: null });
  });

  // #4039: a guest in the browser goes to a note's page by clicking it, so the host says where each one is.
  it('gives guests the address of each note’s page that the preview still shows there, and none for one gone', () => {
    let state = applyOperations(project().state, [
      { type: 'collection.create', collectionId: 'posts', pageSize: 1 },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_a', title: 'A', publishedAt: '2026-04-01', draft: false, body: ['A.'] },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_b', title: 'B', publishedAt: '2026-03-01', draft: false, body: ['B.'] }
    ] as EditOperation[]).state;
    const home = state.site.homePageId;
    const about = 'p_about';
    state.site.pageOrder.push(about);
    const blog = state.collections.posts;
    const index = blog.settings.route!;
    const second = `${index}page/2/`;
    // A draft page where the index's second page is: the website writes the archive page over it.
    state.pages.p_draft = { ...structuredClone(state.pages[home]), id: 'p_draft', title: 'Old page two', route: second, draft: true };
    state.site.pageOrder.push('p_draft');
    // A page whose address has letters a URL encodes.
    state.pages.p_cafe = { ...structuredClone(state.pages[home]), id: 'p_cafe', title: 'Café', route: '/café/' };
    state.site.pageOrder.push('p_cafe');
    // A page with a long address in letters a URL encodes nine characters at a time, and one whose address is longer
    // than a guest is given.
    const kana = (n: number) => `/${'あ'.repeat(n)}/`;
    const fits = Math.floor((NOTE_PATH_MAX - 2) / 9);
    state.pages.p_long = { ...structuredClone(state.pages[home]), id: 'p_long', title: 'Long', route: kana(fits) };
    state.pages.p_too_long = { ...structuredClone(state.pages[home]), id: 'p_too_long', title: 'Too long', route: kana(fits + 1) };
    state.site.pageOrder.push('p_long', 'p_too_long');
    // A page the site does not list is not in the preview.
    state.pages.p_unlisted = { ...structuredClone(state.pages[home]), id: 'p_unlisted', title: 'Unlisted', route: '/unlisted/' };
    state = { ...state };
    const notes = [
      note('n_home', { pageId: home }),
      note('n_about', { pageId: about }),
      note('n_cafe', { pageId: 'p_cafe' }),
      note('n_long', { pageId: 'p_long' }),
      note('n_too_long', { pageId: 'p_too_long' }),
      note('n_entry', { pageId: undefined, collectionId: 'posts', entryId: 'en_a' }),
      note('n_index', { pageId: undefined, collectionId: 'posts' }),
      note('n_draft', { pageId: 'p_draft' }),
      note('n_unlisted', { pageId: 'p_unlisted' }),
      note('n_gone', { pageId: 'p_gone' }),
      note('n_entry_gone', { pageId: undefined, collectionId: 'posts', entryId: 'en_gone' }),
      note('n_collection_gone', { pageId: undefined, collectionId: 'gone' })
    ];
    const paths = notePreviewPaths(state, notes);
    expect(paths).toEqual({
      n_home: '/',
      n_about: '/about-us/',
      n_cafe: '/caf%C3%A9/',
      n_long: encodeURI(kana(fits)),
      n_entry: entryRoute(blog, blog.entries.en_a),
      n_index: index
    });
    // Each address is one the guest's browser may go to, and the host finds the note's own place there again.
    for (const n of notes.filter((x) => Object.hasOwn(paths, x.id))) {
      const at = notePlace(state, { text: 'x', previewPath: paths[n.id] });
      expect(at, n.id).toEqual(
        n.pageId !== undefined
          ? { pageId: n.pageId, target: null }
          : { collectionId: n.collectionId, ...(n.entryId ? { entryId: n.entryId } : {}), target: null }
      );
    }
    expect(isGuestNotes({ notes, guestNotes: true, places: {}, paths })).toBe(true);
    expect(encodeURI(kana(fits)).length).toBeLessThanOrEqual(NOTE_PATH_MAX);
    expect(encodeURI(kana(fits + 1)).length).toBeGreaterThan(NOTE_PATH_MAX);
    // Published, the page holds its address, and its note leads there.
    state.pages.p_draft.draft = false;
    expect(notePreviewPaths(state, notes).n_draft).toBe(second);
    expect(notePreviewPaths(state, [])).toEqual({});
  });

  // #4035: the host's editor names the post its writer or preview shows, which may be a draft or have no address.
  it('keeps a note on the collection entry an editor names, whatever its address, and nothing else with it', () => {
    const state = applyOperations(project().state, [
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_draft',
        title: 'Secret plans',
        publishedAt: '2026-04-01',
        body: ['Shh.']
      },
      // A collection whose entries have no page of their own, so no address.
      { type: 'collection.create', collectionId: 'team', pages: { detail: false, archive: false } },
      {
        type: 'entry.create',
        collectionId: 'team',
        entryId: 'en_ann',
        title: 'Ann',
        publishedAt: '2026-04-01',
        draft: false,
        body: ['Ann.']
      }
    ] as EditOperation[]).state;
    expect(state.collections.posts.entries.en_draft.draft).not.toBe(false);
    expect(entryRoute(state.collections.team, state.collections.team.entries.en_ann)).toBeUndefined();
    const { home } = project();
    const draft = { text: 'Tighten the intro', collectionId: 'posts', entryId: 'en_draft' };
    expect(NOTE_DRAFT_SCHEMA.safeParse(draft).success).toBe(true);
    expect(NOTE_DRAFT_SCHEMA.safeParse({ ...draft, target: null }).success).toBe(true);
    expect(notePlace(state, draft)).toEqual({ collectionId: 'posts', entryId: 'en_draft', target: null });
    expect(notePlace(state, { ...draft, target: null })).toEqual({ collectionId: 'posts', entryId: 'en_draft', target: null });
    expect(notePlace(state, { text: 'x', collectionId: 'team', entryId: 'en_ann' })).toEqual({
      collectionId: 'team',
      entryId: 'en_ann',
      target: null
    });
    const kept = makeNote(draft, { collectionId: 'posts', entryId: 'en_draft', target: null }, { name: 'Host', role: 'host' }, 5);
    expect(kept).toMatchObject({ collectionId: 'posts', entryId: 'en_draft', target: null, authorRole: 'host' });
    expect(kept).not.toHaveProperty('pageId');
    expect(isLiveNotes({ notes: [kept], guestNotes: false })).toBe(true);
    // Gone, in another collection, or in none: refused.
    expect(notePlace(state, { ...draft, entryId: 'en_gone' })).toBe('That entry is no longer in the site.');
    expect(notePlace(state, { ...draft, collectionId: 'team' })).toBe('That entry is no longer in the site.');
    expect(notePlace(state, { ...draft, collectionId: 'work' })).toBe('That entry is no longer in the site.');
    expect(notePlace(state, { ...draft, collectionId: 'toString' })).toBe('That entry is no longer in the site.');
    expect(notePlace(state, { ...draft, entryId: 'toString' })).toBe('That entry is no longer in the site.');
    // Exactly one place, the pair whole, and no element on an entry, whoever checks it.
    const element = { owner: { kind: 'page' as const, id: home }, instancePath: [], nodeId: 'n1' };
    expect(notePlace(state, { ...draft, target: element })).toBe('A note on a collection’s entry cannot be pinned to something on it.');
    for (const bad of [
      { text: 'x', entryId: 'en_draft' },
      { text: 'x', collectionId: 'posts' },
      { text: 'x', collectionId: 'posts', pageId: home },
      { ...draft, pageId: home },
      { ...draft, previewPath: '/' },
      { ...draft, target: element }
    ])
      expect(NOTE_DRAFT_SCHEMA.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it('holds a note to exactly one place, and an element only on a page', () => {
    const ok = (n: Partial<LiveNote>) => isLiveNotes({ notes: [{ ...note('a'), pageId: undefined, ...n }], guestNotes: true });
    expect(ok({ pageId: 'p1' })).toBe(true);
    expect(ok({ pageId: 'p1', target: { owner: { kind: 'page', id: 'p1' }, instancePath: [], nodeId: 'n1' } })).toBe(true);
    expect(ok({ collectionId: 'posts', entryId: 'en_1' })).toBe(true);
    expect(ok({})).toBe(false);
    expect(ok({ pageId: 'p1', collectionId: 'posts' })).toBe(false);
    expect(ok({ entryId: 'en_1' })).toBe(false);
    expect(ok({ pageId: 'p1', entryId: 'en_1' })).toBe(false);
    expect(ok({ collectionId: 'posts', target: { owner: { kind: 'page', id: 'p1' }, instancePath: [], nodeId: 'n1' } })).toBe(false);
  });

  it('keeps an element only on the note’s page or in the shared header and footer', () => {
    // A starter with elements on its pages and in its header.
    const state = createStarterState('business', 'Acme', false);
    const home = state.site.homePageId;
    const about = 'p_about';
    state.pages[about] = { ...structuredClone(state.pages[home]), id: about, title: 'About', route: '/about-us/' };
    const onAbout = { owner: { kind: 'page' as const, id: about }, instancePath: [], nodeId: Object.keys(state.pages[about].nodes)[0] };
    const header = {
      owner: { kind: 'shell' as const, id: 'header' },
      instancePath: [],
      nodeId: Object.keys(state.site.shell.header!.nodes)[0]
    };
    expect(notePlace(state, { text: 'x', pageId: about, target: onAbout })).toEqual({ pageId: about, target: onAbout });
    expect(notePlace(state, { text: 'x', pageId: home, target: header })).toEqual({ pageId: home, target: header });
    expect(notePlace(state, { text: 'x', previewPath: '/about-us/', target: onAbout })).toEqual({ pageId: about, target: onAbout });
    expect(typeof notePlace(state, { text: 'x', pageId: home, target: onAbout })).toBe('string');
    expect(
      typeof notePlace(state, {
        text: 'x',
        pageId: home,
        target: { owner: { kind: 'component', id: 'c1' }, instancePath: [], nodeId: 'n' }
      })
    ).toBe('string');
    // Only what the page shows now (#2188): an element since removed, or a header the page no longer shows, is no pin.
    expect(notePlace(state, { text: 'x', pageId: about, target: { ...onAbout, nodeId: 'n_gone' } })).toMatch(/no longer on that page/);
    state.pages[about].showHeader = false;
    expect(notePlace(state, { text: 'x', previewPath: '/about-us/', target: header })).toMatch(/no longer on that page/);
    expect(notePlace(state, { text: 'x', pageId: home, target: header })).toEqual({ pageId: home, target: header });
    // An item the page makes as it shows (a language switcher's link) is no reason to refuse the element it is in.
    expect(notePlace(state, { text: 'x', pageId: home, target: { ...header, itemPath: ['lang-fr'] } })).toEqual({
      pageId: home,
      target: { ...header, itemPath: ['lang-fr'] }
    });
    // The footer as the header, and another language's own header is none of this page's.
    const footer = {
      owner: { kind: 'shell' as const, id: 'footer' },
      instancePath: [],
      nodeId: Object.keys(state.site.shell.footer!.nodes)[0]
    };
    state.pages[home].showFooter = false;
    expect(notePlace(state, { text: 'x', pageId: home, target: footer })).toMatch(/no longer on that page/);
    const root = state.site.shell.header!.rootIds[0];
    expect(notePlace(state, { text: 'x', pageId: home, target: { ...header, nodeId: root } })).toEqual({
      pageId: home,
      target: { ...header, nodeId: root }
    });
    state.site.shell.header!.nodes[root] = { ...state.site.shell.header!.nodes[root], language: 'fr' } as never;
    expect(notePlace(state, { text: 'x', pageId: home, target: { ...header, nodeId: root } })).toMatch(/no longer on that page/);
  });

  it('makes a note of normalized text, stamped by its keeper', () => {
    const made = makeNote(
      { text: '  Fix   the price ', pageId: 'p1' },
      { pageId: 'p1', target: null },
      { name: 'Ann', role: 'viewer' },
      42
    );
    expect(made).toMatchObject({
      text: 'Fix the price',
      authorName: 'Ann',
      authorRole: 'viewer',
      createdAt: 42,
      pageId: 'p1',
      resolved: false
    });
    expect(
      makeNote({ text: 'x'.repeat(NOTE_TEXT_MAX + 1), pageId: 'p1' }, { pageId: 'p1', target: null }, { name: 'Ann', role: 'viewer' })
    ).toMatch(/at most/);
    expect(makeNote({ text: '   ', pageId: 'p1' }, { pageId: 'p1', target: null }, { name: 'Ann', role: 'viewer' })).toMatch(
      /Write something/
    );
  });
});

describe('keeping notes', () => {
  it('keeps notes newest first, across a new store for the same file', async () => {
    const file = join(tempDir(), 'notes.json');
    const store = new NotesStore(file, owner);
    expect(await store.list()).toEqual([]);
    expect(existsSync(file)).toBe(false);
    await store.add(note('a'));
    await store.add(note('b'));
    expect(await store.resolve('a', true)).toMatchObject({ ok: true });
    const again = new NotesStore(file, owner);
    expect((await again.list()).map((n) => [n.id, n.resolved])).toEqual([
      ['b', false],
      ['a', true]
    ]);
    expect(await again.delete('b')).toMatchObject({ ok: true });
    expect(await again.delete('b')).toMatchObject({ ok: false, message: expect.stringMatching(/already been deleted/) });
    expect(await again.resolve('b', true)).toMatchObject({ ok: false });
    expect(JSON.parse(readFileSync(file, 'utf8')).notes.map((n: LiveNote) => n.id)).toEqual(['a']);
  });

  it('deletes a note only while it is still resolved when asked to, so a reopen on its way first is never undone (#4033)', async () => {
    const file = join(tempDir(), 'notes.json');
    const store = new NotesStore(file, owner);
    await store.add(note('open'));
    await store.add(note('done', { resolved: true }));
    await store.add(note('reopened', { resolved: true }));
    // A reopen reaches the store first, then the delete Clear resolved sent while the note still showed resolved.
    const reopen = store.resolve('reopened', false);
    const cleared = store.delete('reopened', undefined, true);
    expect(await reopen).toMatchObject({ ok: true });
    expect(await cleared).toMatchObject({ ok: true });
    // An open note, and one already gone, are left as they are without a refusal; a resolved one goes.
    expect(await store.delete('open', undefined, true)).toMatchObject({ ok: true });
    expect(await store.delete('gone', undefined, true)).toMatchObject({ ok: true });
    expect(await store.delete('done', undefined, true)).toMatchObject({ ok: true });
    expect(JSON.parse(readFileSync(file, 'utf8')).notes.map((n: LiveNote) => [n.id, n.resolved])).toEqual([
      ['reopened', false],
      ['open', false]
    ]);
    // Access taken away still refuses it.
    expect(await store.delete('reopened', () => 'Not now.', true)).toEqual({ ok: false, message: 'Not now.' });
  });

  it('edits only the text of a host’s note, in place, held to what a new note’s text is (#4036)', async () => {
    const file = join(tempDir(), 'notes.json');
    const store = new NotesStore(file, owner);
    const mine = note('mine', {
      authorRole: 'host',
      authorName: 'Host',
      text: 'Typo hree',
      viewportWidth: 390,
      resolved: true,
      target: { owner: { kind: 'page', id: 'p1' }, instancePath: [], nodeId: 'n1' }
    });
    await store.add(note('guest'));
    await store.add(mine);
    const edited = await store.edit('mine', '  Typo   here\n');
    expect(edited).toMatchObject({ ok: true });
    // Everything but the text is as it was, and the order is kept.
    expect((await new NotesStore(file, owner).list()).map((n) => n.id)).toEqual(['mine', 'guest']);
    expect((await store.list())[0]).toEqual({ ...mine, text: 'Typo here' });
    // Refused, and the note unchanged: empty, over the limit, a control character, not text.
    for (const bad of ['   ', '', 'x'.repeat(NOTE_TEXT_MAX + 1), 'a\u0000b', 7, null]) {
      expect(await store.edit('mine', bad)).toMatchObject({ ok: false });
    }
    expect(await store.edit('mine', 'x'.repeat(NOTE_TEXT_MAX + 1))).toMatchObject({ message: expect.stringMatching(/at most 280/) });
    expect(await store.edit('mine', '  ')).toMatchObject({ message: expect.stringMatching(/Write something/) });
    expect((await store.list())[0].text).toBe('Typo here');
    // A guest's note is never rewritten; a note gone says so.
    expect(await store.edit('guest', 'Rewritten')).toMatchObject({ ok: false, message: expect.stringMatching(/guest wrote/) });
    expect((await store.list())[1].text).toBe('Note guest');
    expect(await store.edit('nope', 'Hello')).toMatchObject({ ok: false, message: expect.stringMatching(/already been deleted/) });
    // The same text writes nothing, and access taken away lands nothing.
    const before = readFileSync(file, 'utf8');
    expect(await store.edit('mine', 'Typo here')).toMatchObject({ ok: true });
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(await store.edit('mine', 'Another', () => 'Not now.')).toEqual({ ok: false, message: 'Not now.' });
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('makes changes one at a time, so none is lost to another made at once', async () => {
    const store = new NotesStore(join(tempDir(), 'notes.json'), owner);
    await Promise.all(Array.from({ length: 12 }, (_, i) => store.add(note(`n${i}`))));
    await Promise.all([store.resolve('n3', true), store.delete('n4'), store.add(note('late'))]);
    const ids = (await new NotesStore(store.path, owner).list()).map((n) => n.id);
    expect(ids).toHaveLength(12);
    expect(ids).not.toContain('n4');
    expect(ids[0]).toBe('late');
  });

  it('refuses a note past the most a project keeps', async () => {
    const file = join(tempDir(), 'notes.json');
    writeFileSync(file, JSON.stringify({ notes: Array.from({ length: MAX_NOTES }, (_, i) => note(`n${i}`)) }));
    const store = new NotesStore(file, owner);
    expect(await store.add(note('more'))).toMatchObject({ ok: false });
    await store.delete('n0');
    expect(await store.add(note('more'))).toMatchObject({ ok: true });
  });

  it('writes nothing when access is taken away while the change waited, or the project is no longer this app’s', async () => {
    const file = join(tempDir(), 'notes.json');
    let allowed = true;
    const store = new NotesStore(file, owner);
    await store.add(note('a'));
    // Refused as its turn comes, and when it comes to be written.
    expect(await store.add(note('b'), () => (allowed ? null : 'Gone'))).toMatchObject({ ok: true });
    allowed = false;
    expect(await store.delete('a', () => (allowed ? null : 'You were removed.'))).toEqual({ ok: false, message: 'You were removed.' });
    let asked = 0;
    expect(await store.delete('a', () => (++asked > 1 ? 'Made a viewer.' : null))).toEqual({ ok: false, message: 'Made a viewer.' });
    const notOwner = new NotesStore(file, async () => false);
    expect(await notOwner.add(note('c'))).toMatchObject({ ok: false });
    expect(JSON.parse(readFileSync(file, 'utf8')).notes.map((n: LiveNote) => n.id)).toEqual(['b', 'a']);
  });

  it('never follows a link to another file’s notes, and never writes over a file it could not set aside', async () => {
    const file = join(tempDir(), 'notes.json');
    const theirs = join(tempDir(), 'notes.json');
    writeFileSync(theirs, JSON.stringify({ notes: [note('theirs')] }));
    symlinkSync(theirs, file);
    expect(await new NotesStore(file, owner).list()).toEqual([]);
    expect(readFileSync(theirs, 'utf8')).toContain('theirs');
    // Unreadable, and not this app's to move (another app holds the project, or it is read-only): left exactly as it is.
    const broken = join(tempDir(), 'notes.json');
    writeFileSync(broken, '{"notes": [ broken');
    const notOwner = new NotesStore(broken, async () => false);
    await expect(notOwner.list()).rejects.toThrow();
    expect(await notOwner.add(note('a'))).toMatchObject({ ok: false, unavailable: true });
    expect(readFileSync(broken, 'utf8')).toBe('{"notes": [ broken');
  });

  it('reads nothing through a local folder that is a link, and leaves a file it cannot read now where it is', async () => {
    const project = tempDir();
    const elsewhere = tempDir();
    writeFileSync(join(elsewhere, 'notes.json'), JSON.stringify({ notes: [note('theirs')] }));
    symlinkSync(elsewhere, join(project, '.siteorigin'));
    const linked = new NotesStore(join(project, '.siteorigin', 'notes.json'), owner);
    await expect(linked.list()).rejects.toThrow(/not a plain folder/);
    expect(await linked.add(note('mine'))).toMatchObject({ ok: false, unavailable: true });
    expect(JSON.parse(readFileSync(join(elsewhere, 'notes.json'), 'utf8')).notes.map((n: LiveNote) => n.id)).toEqual(['theirs']);
    // Not readable now (its permissions): an error, not a list to start again.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const dir = tempDir();
      const file = join(dir, 'notes.json');
      writeFileSync(file, JSON.stringify({ notes: [note('kept')] }));
      chmodSync(file, 0o000);
      try {
        await expect(new NotesStore(file, owner).list()).rejects.toThrow();
        expect(readdirSync(dir)).toEqual(['notes.json']);
      } finally {
        chmodSync(file, 0o600);
      }
    }
  });

  it('reads a notes file put back after it was missing, rather than writing over it', async () => {
    const file = join(tempDir(), 'notes.json');
    const store = new NotesStore(file, owner);
    expect(await store.list()).toEqual([]);
    // A sync puts the file back after the store found none.
    writeFileSync(file, JSON.stringify({ notes: [note('synced')] }));
    expect(await store.add(note('mine'))).toMatchObject({ ok: true });
    expect(JSON.parse(readFileSync(file, 'utf8')).notes.map((n: LiveNote) => n.id)).toEqual(['mine', 'synced']);
  });

  it('keeps a list at the cap readable after a resolved note is opened again', async () => {
    const file = join(tempDir(), 'notes.json');
    const deep = Array.from({ length: 16 }, (_, i) => `${i}`.padEnd(128, 'x'));
    const target = { owner: { kind: 'page' as const, id: 'p1' }, instancePath: deep, nodeId: 'n', itemPath: deep };
    const bytes = (list: LiveNote[]) => Buffer.byteLength(JSON.stringify(list));
    // Resolved notes up to the cap, the last filled to it exactly.
    const notes: LiveNote[] = [];
    while (notes.length < MAX_NOTES - 1 && bytes([...notes, note(`n${notes.length}`, { target, resolved: true })]) <= MAX_NOTES_BYTES - 400)
      notes.push(note(`n${notes.length}`, { target, resolved: true }));
    // Then short notes, the last of them as long as it must be to reach the cap exactly.
    for (let i = 0; ; i++) {
      const fill = note(`f${i}`, { text: 'x', resolved: true });
      const room = MAX_NOTES_BYTES - bytes([...notes, fill]) + 1;
      fill.text = 'x'.repeat(Math.min(NOTE_TEXT_MAX, room));
      notes.push(fill);
      if (room <= NOTE_TEXT_MAX) break;
    }
    expect(bytes(notes)).toBe(MAX_NOTES_BYTES);
    writeFileSync(file, JSON.stringify({ notes }));
    const store = new NotesStore(file, owner);
    for (const n of notes) expect(await store.resolve(n.id, false)).toMatchObject({ ok: true });
    expect(bytes(JSON.parse(readFileSync(file, 'utf8')).notes)).toBeGreaterThan(MAX_NOTES_BYTES);
    expect(await new NotesStore(file, owner).list()).toHaveLength(notes.length);
  });

  it('counts an edit in bytes, so a text of fewer characters never takes the notes past the cap, and lets a list past it shrink (#4036)', async () => {
    const dir = tempDir();
    const deep = Array.from({ length: 16 }, (_, i) => `${i}`.padEnd(128, 'x'));
    const target = { owner: { kind: 'page' as const, id: 'p1' }, instancePath: deep, nodeId: 'n', itemPath: deep };
    const bytes = (list: LiveNote[]) => Buffer.byteLength(JSON.stringify(list));
    const last = note('last', { authorRole: 'host', text: 'a' });
    const notes: LiveNote[] = [last];
    // Deep notes, then plain ones, until fewer than 400 bytes are left under the cap.
    while (notes.length < MAX_NOTES - 1 && bytes([...notes, note(`d${notes.length}`, { target })]) <= MAX_NOTES_BYTES)
      notes.push(note(`d${notes.length}`, { target }));
    while (notes.length < MAX_NOTES - 1 && MAX_NOTES_BYTES - bytes(notes) > 400)
      notes.push(note(`f${notes.length}`, { text: 'x'.repeat(NOTE_TEXT_MAX) }));
    const room = MAX_NOTES_BYTES - bytes(notes);
    expect(room).toBeGreaterThan(0);
    expect(room).toBeLessThanOrEqual(400);
    const file = join(dir, 'notes.json');
    writeFileSync(file, JSON.stringify({ notes }));
    const store = new NotesStore(file, owner);
    // Emoji: as many characters (and, in UTF-16, fewer units) as the room left in bytes, but four bytes each.
    expect(await store.edit('last', '😀'.repeat(Math.min(NOTE_TEXT_MAX / 2 - 1, Math.floor((room + 1) / 2))))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/too large/)
    });
    expect((await store.list()).find((n) => n.id === 'last')?.text).toBe('a');
    expect(await new NotesStore(file, owner).list()).toHaveLength(notes.length);
    // What fits is kept, to the last byte.
    expect(await store.edit('last', 'a'.repeat(room + 1))).toMatchObject({ ok: true });
    expect(await store.edit('last', 'a'.repeat(room + 2))).toMatchObject({ ok: false });

    // A list reopening notes took a few bytes past the cap can only be shortened or kept the same size.
    const over = (await store.list()).map((n) => (n.id === 'last' ? { ...n, text: 'a' } : n));
    const need = 1 + MAX_NOTES_BYTES + 3 - bytes(over);
    const long = '😀'.repeat(Math.floor(need / 4)) + 'a'.repeat(need % 4);
    writeFileSync(file, JSON.stringify({ notes: over.map((n) => (n.id === 'last' ? { ...n, text: long } : n)) }));
    const past = new NotesStore(file, owner);
    expect(bytes(await past.list().then((l) => [...l]))).toBe(MAX_NOTES_BYTES + 3);
    expect(await past.edit('last', `${long}a`)).toMatchObject({ ok: false, message: expect.stringMatching(/too large/) });
    expect(await past.edit('last', long.slice(0, -1))).toMatchObject({ ok: true });
    expect(bytes([...(await past.list())])).toBeLessThanOrEqual(MAX_NOTES_BYTES + 2);
  });

  it('sets aside a file holding more than a guest could be sent at once', async () => {
    const dir = tempDir();
    const file = join(dir, 'notes.json');
    const deep = Array.from({ length: 16 }, (_, i) => `${i}`.padEnd(128, 'x'));
    const target = { owner: { kind: 'page' as const, id: 'p1' }, instancePath: deep, nodeId: 'n', itemPath: deep };
    writeFileSync(
      file,
      JSON.stringify({ notes: Array.from({ length: MAX_NOTES }, (_, i) => note(`n${i}`, { text: 'é'.repeat(NOTE_TEXT_MAX), target })) })
    );
    expect(await new NotesStore(file, owner).list()).toEqual([]);
    expect(readdirSync(dir).some((n) => n.startsWith('notes-unreadable-'))).toBe(true);
  });

  it('reads the file again after a write that failed part way, so a note that reached the disk is never written over', async () => {
    const file = join(tempDir(), 'notes.json');
    let failAfter = false;
    const store = new NotesStore(file, async (fn) => {
      await fn();
      if (failAfter) throw new Error('The folder could not be flushed.');
      return true;
    });
    await store.add(note('a'));
    failAfter = true;
    expect(await store.add(note('b'))).toMatchObject({ ok: false, unavailable: true });
    failAfter = false;
    expect(await store.add(note('c'))).toMatchObject({ ok: true });
    expect(JSON.parse(readFileSync(file, 'utf8')).notes.map((n: LiveNote) => n.id)).toEqual(['c', 'b', 'a']);
  });

  it('sets an unreadable file aside rather than writing over it', async () => {
    const dir = tempDir();
    const file = join(dir, 'notes.json');
    writeFileSync(file, '{"notes": [ broken');
    const store = new NotesStore(file, owner);
    expect(await store.list()).toEqual([]);
    const aside = readdirSync(dir).filter((n) => n.startsWith('notes-unreadable-'));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(dir, aside[0]), 'utf8')).toBe('{"notes": [ broken');
    expect(await store.add(note('a'))).toMatchObject({ ok: true });
  });
});
