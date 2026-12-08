/**
 * An AI turn's changes on its result card (#4549): where each stands, the lines each added and took out, the words
 * for it and what changed in it, where opening it goes, and what a turn some of whose changes were undone on their own
 * says and offers.
 */
import { describe, expect, it } from 'vitest';
import type { AiTurnRow, ChatMessage } from '../../src/shared/api';
import { canCarryOn, itemsUndone, turnState } from '../../src/shared/turns';
import { standingNote } from '../../src/renderer/src/lib/result';
import {
  countsText,
  rowChangeText,
  rowCounts,
  rowKindText,
  rowStanding,
  rowTarget,
  turnCounts
} from '../../src/renderer/src/lib/turn-changes';
import { fixLines } from '../../src/renderer/src/lib/conflict-versions';

const row = (over: Partial<AiTurnRow>): AiTurnRow => ({
  key: 'siteorigin/pages/pg_home.json',
  kind: 'page',
  name: 'Home',
  change: 'changed',
  changes: [],
  ...over
});

describe('a turn’s changes on its card (#4549)', () => {
  it('says where each change stands: undone on its own, kept, waiting to be kept when asked to be asked, or applied', () => {
    const at = { undone: new Set(['a']), kept: ['a', 'b'], ask: true };
    expect(rowStanding('a', at)).toBe('undone');
    expect(rowStanding('b', at)).toBe('kept');
    expect(rowStanding('c', at)).toBe('pending');
    expect(rowStanding('c', { ...at, ask: false })).toBe('applied');
  });

  it('counts the lines of code, else of each text changed from one value to another, and none of a change without either', () => {
    const code = row({ kind: 'code', text: { before: 'one\ntwo\nthree\n', after: 'one\nTWO\nthree\nfour\n' } });
    expect(rowCounts(code)).toEqual({ added: 2, removed: 1 });
    const page = row({
      changes: [
        { owner: 'Home', property: 'Title', change: 'changed', before: 'Home', after: 'Welcome home' },
        { owner: 'Home', property: 'Section', change: 'added', after: 'Hero' },
        { owner: 'Home', property: 'Intro', change: 'changed', before: 'a\nb', after: 'a\nb\nc' }
      ]
    });
    expect(rowCounts(page)).toEqual({ added: 2, removed: 1 });
    expect(rowCounts(row({ changes: [{ owner: 'Site settings', property: 'Dark mode', change: 'changed', detail: 'on' }] }))).toEqual({
      added: 0,
      removed: 0
    });
    expect(turnCounts([code, page])).toEqual({ added: 4, removed: 2 });
    expect(countsText({ added: 4, removed: 2 })).toBe('4 lines added, 2 lines taken out');
    expect(countsText({ added: 1, removed: 0 })).toBe('1 line added');
    expect(countsText({ added: 0, removed: 0 })).toBe('');
  });

  it('counts every line changed, past the ones it shows', () => {
    const before = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n');
    const after = Array.from({ length: 200 }, (_, i) => `LINE ${i}`).join('\n');
    const d = fixLines(before, after, 10);
    expect(d.lines).toHaveLength(10);
    expect([d.added, d.removed]).toEqual([200, 200]);
  });

  it('names what each change is, and lists what changed in it without repeating its name', () => {
    expect(rowKindText({ kind: 'page', change: 'added' })).toBe('Page added');
    expect(rowKindText({ kind: 'code', change: 'changed' })).toBe('Code component changed');
    expect(rowKindText({ kind: 'site', change: 'changed' })).toBe('Changed');
    expect(rowChangeText({ owner: 'Home', property: 'Title', change: 'changed', before: 'Home', after: 'Welcome' }, 'Home')).toBe(
      'Title: “Home” → “Welcome”'
    );
    // Another owner in the same row keeps its name.
    expect(rowChangeText({ owner: 'Header', property: 'Link', change: 'added', after: 'FAQ' }, 'Site settings')).toBe(
      'Link in Header: added “FAQ”'
    );
  });

  it('opens a change at the element the turn changed when it changed one element there, and at the page otherwise', () => {
    const home = row({ target: { label: 'Home', pageId: 'pg_home' } });
    expect(rowTarget(home, [{ label: 'Changed the heading', pageId: 'pg_home', nodeId: 'n_1' }])).toEqual({
      label: 'Home',
      pageId: 'pg_home',
      nodeId: 'n_1'
    });
    expect(
      rowTarget(home, [
        { label: 'Changed the heading', pageId: 'pg_home', nodeId: 'n_1' },
        { label: 'Changed the button', pageId: 'pg_home', nodeId: 'n_2' }
      ])
    ).toEqual({ label: 'Home', pageId: 'pg_home' });
    // A change somewhere else, or one the turn took in History for the author, says nothing about the page.
    expect(
      rowTarget(home, [
        { label: 'Changed the heading', pageId: 'pg_about', nodeId: 'n_3' },
        { label: 'Undid a step', pageId: 'pg_home', nodeId: 'n_4', historyStep: 'undo' }
      ])
    ).toEqual({ label: 'Home', pageId: 'pg_home' });
    expect(rowTarget(row({ target: undefined }), [])).toBeUndefined();
  });

  it('reads a turn some of whose changes were undone on their own as applied but not whole, and not to be carried on', () => {
    const m: Pick<ChatMessage, 'runId' | 'result' | 'text'> = {
      runId: 'run_a',
      text: 'Done.',
      result: { status: 'partial', summary: 'Done.', changes: [], validation: [], canUndo: true, incomplete: true }
    };
    const whole = { entries: [{ runId: 'run_a', applied: true }] };
    expect(turnState(m, whole)).toMatchObject({ standing: 'applied', partlyUndone: false });
    expect(canCarryOn(turnState(m, whole))).toBe(true);
    const part = {
      entries: [...whole.entries, { applied: true, revertsItems: { runId: 'run_a', keys: ['siteorigin/pages/pg_home.json'] } }]
    };
    expect([...itemsUndone('run_a', part)]).toEqual(['siteorigin/pages/pg_home.json']);
    expect(turnState(m, part)).toMatchObject({ standing: 'applied', partlyUndone: true });
    expect(canCarryOn(turnState(m, part))).toBe(false);
    expect(standingNote(m, part, true)).toBe(
      'Some of these changes were undone, so this request can only be continued once they are back.'
    );
    expect(standingNote(m, part, false)).toBeUndefined();
    // The partial undo itself undone in History: whole again.
    const back = { entries: [whole.entries[0], { ...part.entries[1], applied: false }] };
    expect(turnState(m, back)).toMatchObject({ partlyUndone: false });
  });
});
