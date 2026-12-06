/**
 * Copies of text typed and not saved yet (#3838), as the editor keeps them: what each field holds goes to the main
 * process within a couple of seconds as a whole set, copies read back wait for their field, and only what settles a
 * copy (a save, a discard, the project left without it) lets it go, never an editor failing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DraftCopy } from '@shared/draft-copies';
import { readDraftCopies, UNKEPT_PROPS } from '@shared/draft-copies';
import {
  attachDraftCopies,
  beginDraftCopies,
  COPY_IDLE_MS,
  COPY_MOST_MS,
  detachDraftCopies,
  discardDraftCopies,
  draftCopyCards,
  dropDraftCopy,
  freezeDraftCopies,
  keepDraftCopy,
  recoveredDraftCopy,
  resetDraftCopiesForTests,
  resumeDraftCopies,
  returnDraftCopy,
  reviewDraftCopy,
  setDraftCopyWriter,
  settleDraftCopy,
  takeDraftCopy,
  waitingDraftCopies
} from '../../src/renderer/src/lib/draft-copies';

const OPENING = '/sites/bakery#1';
const copy = (key: string, text: string, over: Partial<DraftCopy> = {}): DraftCopy => ({ key, label: `Edit ${key}`, text, base: '', revision: 3, at: 1, ...over });

let writes: Array<{ opening: string; token: string; seq: number; copies: DraftCopy[] }>;
const last = () => writes[writes.length - 1];
const texts = () => Object.fromEntries(last().copies.map((c) => [c.key, c.text]));

beforeEach(() => {
  vi.useFakeTimers();
  resetDraftCopiesForTests();
  writes = [];
  setDraftCopyWriter((opening, token, seq, copies) => {
    writes.push({ opening, token, seq, copies });
    return Promise.resolve(true);
  });
});
afterEach(() => {
  vi.useRealTimers();
});

const open = (copies: DraftCopy[] = []) => {
  beginDraftCopies(OPENING);
  attachDraftCopies(OPENING, 'token-1', copies);
};

describe('keeping what is typed', () => {
  it('sends the whole set a moment after typing pauses, and at most a little into steady typing', () => {
    open();
    keepDraftCopy(OPENING, 'field:page:p1:title', { label: 'Edit Title', text: 'Our sto', base: 'About', revision: 3 });
    vi.advanceTimersByTime(COPY_IDLE_MS - 1);
    expect(writes).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(texts()).toEqual({ 'field:page:p1:title': 'Our sto' });
    // Typing that never pauses still goes out within COPY_MOST_MS.
    for (let t = 0; t < COPY_MOST_MS; t += COPY_IDLE_MS / 2) {
      keepDraftCopy(OPENING, 'field:page:p1:title', { label: 'Edit Title', text: `Our story ${t}`, base: 'About', revision: 3 });
      vi.advanceTimersByTime(COPY_IDLE_MS / 2);
    }
    expect(writes.length).toBeGreaterThanOrEqual(2);
    expect(writes.map((w) => w.seq)).toEqual(writes.map((_, i) => i + 1));
    expect(last()).toMatchObject({ opening: OPENING, token: 'token-1' });
  });

  it('lets a copy go once its field holds nothing unsaved, in the next set', () => {
    open();
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'one', base: '', revision: 3 });
    keepDraftCopy(OPENING, 'field:b', { label: 'B', text: 'two', base: '', revision: 3 });
    vi.advanceTimersByTime(COPY_IDLE_MS);
    dropDraftCopy('field:a');
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(texts()).toEqual({ 'field:b': 'two' });
  });

  it('writes nothing until the set kept for the project has been read back, then what was typed meanwhile with it', () => {
    beginDraftCopies(OPENING);
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'typed while loading', base: '', revision: 3 });
    vi.advanceTimersByTime(COPY_MOST_MS * 2);
    expect(writes).toHaveLength(0);
    attachDraftCopies(OPENING, 'token-1', [copy('field:b', 'kept from before')]);
    expect(texts()).toEqual({ 'field:a': 'typed while loading', 'field:b': 'kept from before' });
  });

  it('keeps a copy read back for a field already typed in beside the new text, to look at, never replacing either', () => {
    beginDraftCopies(OPENING);
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'new', base: '', revision: 3 });
    attachDraftCopies(OPENING, 'token-1', [copy('field:a', 'old')]);
    expect(texts()).toEqual({ 'field:a': 'new', 'field:a~': 'old' });
    expect(recoveredDraftCopy('field:a~')?.state).toBe('changed');
    expect(recoveredDraftCopy('field:a')).toBeUndefined();
  });

  it('ignores what a field of another opening says', () => {
    open();
    keepDraftCopy('/sites/other#2', 'field:a', { label: 'A', text: 'elsewhere', base: '', revision: 3 });
    vi.advanceTimersByTime(COPY_MOST_MS);
    expect(writes).toHaveLength(0);
  });
});

describe('copies read back', () => {
  it('wait for their field, hold the project open as unsaved, and show a notice each', () => {
    open([copy('field:a', 'Hello there', { base: 'Hello' })]);
    expect(waitingDraftCopies()).toBe(1);
    expect(draftCopyCards()).toEqual([{ key: 'field:a', label: 'Edit field:a', text: 'Hello there', state: 'waiting' }]);
  });

  it('taken back by their field are its copies from then on, and go when it saves them', () => {
    open([copy('field:a', 'Hello there', { base: 'Hello' })]);
    const discard = vi.fn();
    expect(takeDraftCopy('field:a', discard)?.text).toBe('Hello there');
    expect(waitingDraftCopies()).toBe(0);
    expect(draftCopyCards()).toEqual([{ key: 'field:a', label: 'Edit field:a', text: 'Hello there', state: 'back' }]);
    keepDraftCopy(OPENING, 'field:a', { label: 'Edit field:a', text: 'Hello there!', base: 'Hello', revision: 3 });
    expect(draftCopyCards()[0]).toMatchObject({ text: 'Hello there!', state: 'back' });
    dropDraftCopy('field:a');
    expect(draftCopyCards()).toEqual([]);
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(last().copies).toEqual([]);
  });

  it('discarded from a notice while back in a field are discarded by that field', () => {
    open([copy('field:a', 'Hello there', { base: 'Hello' })]);
    const discard = vi.fn(() => dropDraftCopy('field:a'));
    takeDraftCopy('field:a', discard);
    settleDraftCopy('field:a');
    expect(discard).toHaveBeenCalledOnce();
    expect(draftCopyCards()).toEqual([]);
  });

  it('wait again when the field that took them back goes before they were saved or typed in', () => {
    open([copy('field:a', 'Hello there', { base: 'Hello' })]);
    takeDraftCopy('field:a', () => undefined);
    returnDraftCopy('field:a');
    expect(recoveredDraftCopy('field:a')?.state).toBe('waiting');
    expect(waitingDraftCopies()).toBe(1);
  });

  it('whose field changed since stay to look at, and go only when discarded', () => {
    open([copy('field:a', 'Hello there', { base: 'Hi' })]);
    reviewDraftCopy('field:a');
    expect(draftCopyCards()).toEqual([{ key: 'field:a', label: 'Edit field:a', text: 'Hello there', state: 'changed' }]);
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(texts()).toEqual({ 'field:a': 'Hello there' });
    settleDraftCopy('field:a');
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(last().copies).toEqual([]);
    expect(waitingDraftCopies()).toBe(0);
  });
});

describe('what never lets a copy go', () => {
  it('an editor that failed writes nothing more, so its fields unmounting take nothing from its reload', () => {
    open();
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'a paragraph', base: '', revision: 3 });
    vi.advanceTimersByTime(COPY_IDLE_MS);
    const before = writes.length;
    freezeDraftCopies();
    dropDraftCopy('field:a');
    returnDraftCopy('field:a');
    settleDraftCopy('field:a');
    vi.advanceTimersByTime(COPY_MOST_MS * 2);
    expect(writes).toHaveLength(before);
    expect(texts()).toEqual({ 'field:a': 'a paragraph' });
  });

  it('a new opening in the same page keeps copies again', () => {
    open();
    freezeDraftCopies();
    detachDraftCopies();
    beginDraftCopies('/sites/bakery#2');
    attachDraftCopies('/sites/bakery#2', 'token-2', []);
    keepDraftCopy('/sites/bakery#2', 'field:a', { label: 'A', text: 'again', base: '', revision: 0 });
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(last()).toMatchObject({ token: 'token-2', copies: [expect.objectContaining({ text: 'again' })] });
  });
});

describe('leaving the project', () => {
  it('discards every copy on disk before the leave goes on, and keeps none again until it is called off', async () => {
    open([copy('field:b', 'waiting')]);
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'typed', base: '', revision: 3 });
    await discardDraftCopies();
    expect(last().copies).toEqual([]);
    expect(draftCopyCards()).toEqual([]);
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'typed after', base: '', revision: 3 });
    vi.advanceTimersByTime(COPY_MOST_MS);
    expect(last().copies).toEqual([]);
    resumeDraftCopies();
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'kept again', base: '', revision: 3 });
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(texts()).toEqual({ 'field:a': 'kept again' });
  });
});

describe('the set as it crosses to the main process', () => {
  it('keeps only well formed copies, one per key, within the limits', () => {
    expect(readDraftCopies('nope')).toBeNull();
    const read = readDraftCopies([copy('field:a', 'one'), { ...copy('field:a', 'two') }, { key: 'other:x', label: '', text: '', base: '', revision: 0, at: 0 }, { ...copy('code:file:a.ts', 'x'), revision: -1 }, null, copy('code:file:b.ts', 'b')]);
    expect(read?.map((c) => [c.key, c.text])).toEqual([
      ['field:a', 'two'],
      ['code:file:b.ts', 'b']
    ]);
  });

  it('never keeps the properties that hold a form credential', () => {
    expect([...UNKEPT_PROPS].sort()).toEqual(['accessKey', 'endpoint', 'turnstileSiteKey']);
  });
});
