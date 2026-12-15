/**
 * Copies of text typed and not saved yet (#3838), as the editor keeps them: what each field holds goes to the main
 * process within a couple of seconds as a whole set, copies read back wait for their field, and only what settles a
 * copy (a save, a discard, the project left without it) lets it go, never an editor failing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DraftCopy } from '@shared/draft-copies';
import { holdsCredential, readDraftCopies, UNKEPT_PROPS, unkeptProp } from '@shared/draft-copies';
import {
  attachDraftCopies,
  beginDraftCopies,
  COPY_IDLE_MS,
  COPY_MOST_MS,
  detachDraftCopies,
  discardDraftCopies,
  draftCopyCards,
  dropDraftCopy,
  dropDraftCopyLater,
  flushDraftCopies,
  freezeDraftCopies,
  liveDraftCopy,
  noDraftCopies,
  orphanDraftCopy,
  releaseDraftCopy,
  unparkDraftCopies,
  writeDraftCopiesNow,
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
const copy = (key: string, text: string, over: Partial<DraftCopy> = {}): DraftCopy => ({
  key,
  label: `Edit ${key}`,
  text,
  base: '',
  revision: 3,
  at: 1,
  ...over
});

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

  it('keeps a copy read back beside one already set aside for the same field', () => {
    beginDraftCopies(OPENING);
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'new', base: '', revision: 3 });
    attachDraftCopies(OPENING, 'token-1', [copy('field:a~', 'older'), copy('field:a', 'old')]);
    expect(texts()).toEqual({ 'field:a': 'new', 'field:a~': 'older', 'field:a~~': 'old' });
  });

  it('sets a copy read back aside when its field or editor is typed in without taking it up, still to look at', () => {
    open([copy('field:a', 'offered', { base: 'Hi' })]);
    reviewDraftCopy('field:a');
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'typed since', base: 'Hello', revision: 3 });
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(texts()).toEqual({ 'field:a': 'typed since', 'field:a~': 'offered' });
    expect(recoveredDraftCopy('field:a~')?.state).toBe('changed');
  });

  it('lets a copy whose save was sent go only once it lands, and not if it was kept again meanwhile', async () => {
    open();
    let land = () => {};
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'one', base: '', revision: 3 });
    dropDraftCopyLater('field:a', new Promise<void>((r) => (land = r)));
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(texts()).toEqual({ 'field:a': 'one' });
    land();
    await Promise.resolve();
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(last().copies).toEqual([]);

    keepDraftCopy(OPENING, 'field:b', { label: 'B', text: 'sent', base: '', revision: 3 });
    dropDraftCopyLater('field:b', new Promise<void>((r) => (land = r)));
    // Refused once it arrived: the field keeps the same text again.
    keepDraftCopy(OPENING, 'field:b', { label: 'B', text: 'sent', base: '', revision: 3 });
    land();
    await Promise.resolve();
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(texts()).toEqual({ 'field:b': 'sent' });
  });

  it('brings a copy set aside before back still to look at, not to put back', () => {
    open([copy('code:file:a.ts', 'newer'), copy('code:file:a.ts~', 'older')]);
    expect(recoveredDraftCopy('code:file:a.ts')?.state).toBe('waiting');
    expect(recoveredDraftCopy('code:file:a.ts~')?.state).toBe('changed');
  });

  it('takes a copy read back as live again when its editor holds that very text (a dialog reopened on its kept form)', () => {
    open([copy('code:source:c1:converter', 'same')]);
    keepDraftCopy(OPENING, 'code:source:c1:converter', { label: 'S', text: 'same', base: '', revision: 3 });
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(texts()).toEqual({ 'code:source:c1:converter': 'same' });
    expect(waitingDraftCopies()).toBe(0);
  });

  it('keeps a copy whose editor closed keeping its text, with nothing left to call on that editor', async () => {
    open([copy('code:file:a.ts', 'kept')]);
    const revert = vi.fn();
    takeDraftCopy('code:file:a.ts', revert);
    releaseDraftCopy('code:file:a.ts');
    expect(draftCopyCards()).toEqual([]);
    settleDraftCopy('code:file:a.ts');
    expect(revert).not.toHaveBeenCalled();
    await flushDraftCopies();
    expect(texts()).toEqual({ 'code:file:a.ts': 'kept' });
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
    open([copy('field:a', 'Hello there', { base: 'Hello' }), copy('field:b', 'Two')]);
    expect(waitingDraftCopies()).toBe(2);
    settleDraftCopy('field:b');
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
    const gone = vi.fn();
    takeDraftCopy('field:a', gone);
    returnDraftCopy('field:a');
    expect(recoveredDraftCopy('field:a')?.state).toBe('waiting');
    expect(waitingDraftCopies()).toBe(1);
    // Discarded from its notice now, it goes from the list: the field that went is not asked.
    settleDraftCopy('field:a');
    expect(gone).not.toHaveBeenCalled();
    expect(waitingDraftCopies()).toBe(0);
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
  it('an editor that failed writes nothing more, so its fields unmounting take nothing from its reload', async () => {
    open();
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'a paragraph', base: '', revision: 3 });
    vi.advanceTimersByTime(COPY_IDLE_MS);
    const before = writes.length;
    freezeDraftCopies();
    dropDraftCopy('field:a');
    returnDraftCopy('field:a');
    settleDraftCopy('field:a');
    vi.advanceTimersByTime(COPY_MOST_MS * 2);
    await flushDraftCopies();
    await discardDraftCopies();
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
  it('discards every copy on disk before the leave goes on, keeps none meanwhile, and brings them back if it is called off', async () => {
    open([copy('field:b', 'waiting')]);
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'typed', base: '', revision: 3 });
    await discardDraftCopies();
    expect(last().copies).toEqual([]);
    expect(draftCopyCards()).toEqual([]);
    expect(waitingDraftCopies()).toBe(0);
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'typed after', base: '', revision: 3 });
    vi.advanceTimersByTime(COPY_MOST_MS);
    expect(last().copies).toEqual([]);
    resumeDraftCopies();
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(texts()).toEqual({ 'field:a': 'typed', 'field:b': 'waiting' });
    expect(waitingDraftCopies()).toBe(1);
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'kept again', base: '', revision: 3 });
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(texts()).toEqual({ 'field:a': 'kept again', 'field:b': 'waiting' });
  });

  it('goes on only once the main process has the empty set', async () => {
    open([copy('field:b', 'waiting')]);
    let answer = (_: boolean) => {};
    setDraftCopyWriter((opening, token, seq, copies) => {
      writes.push({ opening, token, seq, copies });
      return new Promise<boolean>((r) => (answer = r));
    });
    let left = false;
    const leaving = discardDraftCopies().then(() => (left = true));
    await Promise.resolve();
    expect(last().copies).toEqual([]);
    expect(left).toBe(false);
    answer(true);
    await leaving;
    expect(left).toBe(true);
  });

  it('with nothing unsaved, writes what the page still holds as the project is left, and goes on as before', async () => {
    open();
    keepDraftCopy(OPENING, 'code:source:c1:converter', { label: 'S', text: 'a script', base: '', revision: 3 });
    await writeDraftCopiesNow();
    expect(texts()).toEqual({ 'code:source:c1:converter': 'a script' });
    expect(liveDraftCopy('code:source:c1:converter')?.text).toBe('a script');
    dropDraftCopy('code:source:c1:converter');
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(last().copies).toEqual([]);
  });

  it('keeps what was discarded on leaving discarded when the project never goes, and keeps what is typed after', async () => {
    open([copy('field:b', 'read back')]);
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'typed', base: '', revision: 3 });
    await discardDraftCopies();
    expect(last().copies).toEqual([]);
    unparkDraftCopies();
    // Called off later still brings nothing back.
    resumeDraftCopies();
    expect(waitingDraftCopies()).toBe(0);
    keepDraftCopy(OPENING, 'field:c', { label: 'C', text: 'newer', base: '', revision: 3 });
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(texts()).toEqual({ 'field:c': 'newer' });
  });

  it('keeps text a gone field still holds for its next showing, never over what that showing holds', () => {
    open([copy('field:a', 'from before')]);
    orphanDraftCopy(OPENING, 'field:a', { label: 'A', text: 'refused', base: '', revision: 3 });
    expect(recoveredDraftCopy('field:a')).toMatchObject({ copy: { text: 'refused' }, state: 'waiting' });
    expect(recoveredDraftCopy('field:a~')).toMatchObject({ copy: { text: 'from before' }, state: 'changed' });
    keepDraftCopy(OPENING, 'field:b', { label: 'B', text: 'newer', base: '', revision: 3 });
    orphanDraftCopy(OPENING, 'field:b', { label: 'B', text: 'older refused', base: '', revision: 3 });
    expect(liveDraftCopy('field:b')?.text).toBe('newer');
    expect(recoveredDraftCopy('field:b')).toBeUndefined();
    orphanDraftCopy('/elsewhere#1', 'field:c', { label: 'C', text: 'x', base: '', revision: 3 });
    expect(recoveredDraftCopy('field:c')).toBeUndefined();
  });

  it('keeps refused text a gone field sent, though its own copy was still to go once the save landed', async () => {
    open();
    keepDraftCopy(OPENING, 'field:a', { label: 'A', text: 'refused', base: 'saved', revision: 3 });
    let land!: () => void;
    dropDraftCopyLater('field:a', new Promise<void>((r) => (land = r)));
    orphanDraftCopy(OPENING, 'field:a', { label: 'A', text: 'refused', base: 'saved', revision: 3 });
    land();
    await Promise.resolve();
    await Promise.resolve();
    expect(recoveredDraftCopy('field:a')).toMatchObject({ copy: { text: 'refused' }, state: 'waiting' });
    expect(liveDraftCopy('field:a')).toBeUndefined();
    vi.advanceTimersByTime(COPY_IDLE_MS);
    expect(texts()).toEqual({ 'field:a': 'refused' });
    expect(recoveredDraftCopy('field:c')).toBeUndefined();
  });

  it('waits for nothing when a project keeps no copies (open read-only)', async () => {
    beginDraftCopies(OPENING);
    noDraftCopies(OPENING);
    let left = false;
    const leaving = discardDraftCopies().then(() => (left = true));
    await vi.advanceTimersByTimeAsync(10);
    expect(left).toBe(true);
    await leaving;
    expect(writes).toHaveLength(0);
  });

  it('writes the empty set for a set read back after leaving stopped waiting for it', async () => {
    beginDraftCopies(OPENING);
    const leaving = discardDraftCopies();
    await vi.advanceTimersByTimeAsync(3_000);
    await leaving;
    expect(writes).toHaveLength(0);
    attachDraftCopies(OPENING, 'token-1', [copy('field:b', 'kept before')]);
    await Promise.resolve();
    expect(last()).toMatchObject({ token: 'token-1', copies: [] });
  });

  it('waits for a set still being read back, so the copies on disk go too', async () => {
    beginDraftCopies(OPENING);
    const leaving = discardDraftCopies();
    await Promise.resolve();
    expect(writes).toHaveLength(0);
    attachDraftCopies(OPENING, 'token-1', [copy('field:b', 'kept before')]);
    await leaving;
    expect(last()).toMatchObject({ token: 'token-1', copies: [] });
    expect(waitingDraftCopies()).toBe(0);
    // Called off: what was read back meanwhile comes back too.
    resumeDraftCopies();
    expect(waitingDraftCopies()).toBe(1);
  });
});

describe('the set as it crosses to the main process', () => {
  it('keeps no field copy that names a credential property or carries a credential in its text', () => {
    const read = readDraftCopies([
      copy('field:page:p1:node:f|prop:accessKey|text', 'key'),
      copy('field:default:c1:webhookSecret|text', 'secret'),
      copy('field:page:p1:node:a|text', 'see https://ann:pw@example.test/'),
      copy('code:endpoint:api/db.ts', 'const db = "postgres://ann:pw@db.example/app";'),
      copy('field:page:p1:node:a|title', 'fine')
    ]);
    expect(read?.map((c) => c.key)).toEqual(['code:endpoint:api/db.ts', 'field:page:p1:node:a|title']);
    // Nested in an object or a list row, or a design default's field, or in the saved text it replaces.
    const nested = readDraftCopies([
      copy('field:page:p1:node:f|prop:connection|field:apiKey', 'k1'),
      copy('field:page:p1:node:f|prop:accounts|item:r1:webhookSecret', 'k2'),
      copy('field:default:c1:connection:apiKey|text', 'k3'),
      copy('field:page:p1:node:a|url', 'https://:pw@example.test/'),
      copy('field:page:p1:node:a|tabbed', 'https://:pass\tword@example.test/'),
      copy('field:page:p1:node:a|repo', 'https://ghp_token@github.com/acme/site.git'),
      copy('field:page:p1:node:a|link', 'https://example.test/', { base: 'https://ann:pw@example.test/' }),
      copy('field:page:p1:node:f|prop:connection|field:host', 'db.example')
    ]);
    expect(nested?.map((c) => c.key)).toEqual(['field:page:p1:node:f|prop:connection|field:host']);
    expect(['apiKey', 'webhookSecret', 'accessToken', 'password', 'heading', 'title'].map(unkeptProp)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false
    ]);
    expect(holdsCredential('https://example.test/a@b')).toBe(false);
    expect(holdsCredential('mailto:ann@example.test')).toBe(false);
    // An address in prose followed by an email address is not a sign-in.
    expect(holdsCredential('See https://example.test or write to ann@example.test')).toBe(false);
    expect(holdsCredential('See https://example.test\nann@example.test')).toBe(false);
  });

  it('keeps at most the count limit', () => {
    const many = Array.from({ length: 205 }, (_, i) => copy(`field:f${i}`, 't'));
    expect(readDraftCopies(many)).toHaveLength(200);
  });

  it('keeps only well formed copies, one per key, within the limits', () => {
    expect(readDraftCopies('nope')).toBeNull();
    const read = readDraftCopies([
      copy('field:a', 'one'),
      { ...copy('field:a', 'two') },
      { key: 'other:x', label: '', text: '', base: '', revision: 0, at: 0 },
      { ...copy('code:file:a.ts', 'x'), revision: -1 },
      null,
      copy('code:file:b.ts', 'b')
    ]);
    expect(read?.map((c) => [c.key, c.text])).toEqual([
      ['field:a', 'two'],
      ['code:file:b.ts', 'b']
    ]);
  });

  it('never keeps the properties that hold a form credential', () => {
    expect([...UNKEPT_PROPS].sort()).toEqual([
      'accessKey',
      'beehiivForm',
      'buttondownUsername',
      'endpoint',
      'kitForm',
      'mailchimpAction',
      'mailerliteForm',
      'turnstileSiteKey'
    ]);
  });
});
