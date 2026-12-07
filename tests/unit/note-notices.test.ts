/**
 * A live session's host working with Notes & tasks closed is told of a note a guest leaves (#4038): named and quoted,
 * counted when several arrive together, and never for notes being read, the host's own, or other changes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveNote, LiveNotes } from '@shared/live/notes';

type Handler = (payload: unknown) => void;
const handlers = new Map<string, Set<Handler>>();
let listed: Record<string, LiveNote[]> = {};
/** Holds the answer to the notes reads, while set. */
let held: Promise<void> | null = null;

vi.stubGlobal('window', {
  builder: {
    platform: 'test',
    on: (channel: string, handler: Handler) => {
      const set = handlers.get(channel) ?? new Set<Handler>();
      handlers.set(channel, set.add(handler));
      return () => void set.delete(handler);
    },
    notes: {
      list: async (key: string): Promise<LiveNotes> => {
        await held;
        return { notes: listed[key] ?? [], guestNotes: true };
      }
    }
  }
});

const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => { toasts: Array<{ id: number; text: string; kind: string }>; notes: unknown; guestNotesRetired: number };
  setState: (s: object) => void;
};
const feed = (await load('../../src/renderer/src/lib/notes-feed')) as { followNotes: () => () => void; refreshNotes: () => void };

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

const flush = () => vi.advanceTimersByTimeAsync(0);
const changed = (notes: LiveNote[], added?: { noteId: string; guestId: string }) =>
  handlers.get('notes:changed')?.forEach((h) => h({ notes, guestNotes: true, ...(added ? { added } : {}) }));
/** The guest `guestId` leaves `note`: the newest of the notes, as the main process says it. */
const leftBy = (guestId: string, note: LiveNote, ...before: LiveNote[]) => changed([note, ...before], { noteId: note.id, guestId });
/** The same, one guest to a name. */
const left = (note: LiveNote, ...before: LiveNote[]) => leftBy(note.authorName, note, ...before);
const guest = (guestId: string, displayName: string) => ({ guestId, displayName, status: 'admitted' });
const said = () => store.getState().toasts.map((t) => t.text);
const hosting = (workspaceKey: string) => ({ phase: 'active', workspaceKey, runId: 'run-1', participants: [] });
const open = async (workspaceKey: string) => {
  store.setState({ snapshot: { workspaceKey }, live: hosting(workspaceKey) });
  await flush();
};

let off: () => void;
const old = note('old');

beforeEach(async () => {
  vi.useFakeTimers();
  listed = { w1: [old] };
  store.setState({ toasts: [], snapshot: null, notesOpen: false, live: { phase: 'idle', lastError: null } });
  off = feed.followNotes();
  await open('w1');
});
afterEach(() => {
  off();
  vi.useRealTimers();
});

describe('a note a guest leaves while Notes & tasks is closed', () => {
  it('is said, naming the guest and quoting the note, and the editor’s notes follow', () => {
    left(note('a', { text: 'Swap this photo' }), old);
    expect(store.getState().toasts).toMatchObject([{ kind: 'info', guestNotes: true, text: 'Ann left a note: “Swap this photo”' }]);
    expect(store.getState().notes).toEqual({ notes: [note('a', { text: 'Swap this photo' }), old], guestNotes: true, opening: 'w1' });
    vi.advanceTimersByTime(4000);
    expect(said()).toEqual([]);
  });

  it('is said even when it lands before the first read of the notes has', async () => {
    let release!: () => void;
    held = new Promise<void>((r) => (release = r));
    await open('w2');
    left(note('a'), note('x'));
    release();
    held = null;
    await flush();
    expect(said()).toEqual(['Ann left a note: “Note a”']);
    // The older read that answers afterwards is not taken over it.
    expect(store.getState().notes).toMatchObject({ notes: [note('a'), note('x')] });
  });

  it('is quoted only as far as fits, never splitting a character', () => {
    left(note('a', { text: '😀'.repeat(80) }), old);
    expect(said()).toEqual([`Ann left a note: “${'😀'.repeat(59)}…”`]);
  });

  it('is never cut inside a joined emoji', () => {
    const family = '👨\u200d👩\u200d👧';
    left(note('a', { text: `${'x'.repeat(58)}${family}and more` }), old);
    expect(said()).toEqual([`Ann left a note: “${'x'.repeat(58)}${family}…”`]);
  });

  it('is not counted once resolved, and names only two of several guests', () => {
    const a = note('a');
    const b = note('b', { authorName: 'Mo' });
    left(a, old);
    left(b, { ...a, resolved: true }, old);
    expect(said()).toEqual(['Mo left a note: “Note b”']);
    const c = note('c', { authorName: 'Kit' });
    left(c, b, old);
    left(note('d', { authorName: 'Lou' }), c, b, old);
    expect(said()).toEqual(['3 new notes from Lou, Kit and 1 more']);
  });

  it('tells apart two guests going by one name, as Share does', () => {
    store.setState({ live: { ...hosting('w1'), participants: [guest('g1', 'Ann'), guest('g2', 'Ann')] } });
    const a = note('a');
    const b = note('b');
    leftBy('g2', a, old);
    expect(said()).toEqual(['Ann (2) left a note: “Note a”']);
    leftBy('g1', b, a, old);
    expect(said()).toEqual(['2 new notes from Ann and Ann (2)']);
    // Another from one of them counts the note, not another person.
    leftBy('g1', note('c'), b, a, old);
    expect(said()).toEqual(['3 new notes from Ann and Ann (2)']);
  });

  it('keeps them apart when the first has left before the second writes', () => {
    store.setState({ live: { ...hosting('w1'), participants: [guest('g1', 'Ann'), guest('g2', 'Ann')] } });
    const a = note('a');
    leftBy('g1', a, old);
    store.setState({ live: { ...hosting('w1'), participants: [guest('g2', 'Ann')] } });
    leftBy('g2', note('b'), a, old);
    expect(said()).toEqual(['2 new notes from Ann and Ann (2)']);
  });

  it('keeps them apart when the one who just wrote has already left', () => {
    store.setState({ live: { ...hosting('w1'), participants: [guest('g1', 'Ann'), guest('g2', 'Ann')] } });
    const a = note('a');
    leftBy('g2', a, old);
    store.setState({ live: { ...hosting('w1'), participants: [guest('g2', 'Ann')] } });
    leftBy('g1', note('b'), a, old);
    expect(said()).toEqual(['2 new notes from Ann (2) and Ann']);
  });

  it('names the ones still there as Share does now, never two alike', () => {
    store.setState({ live: { ...hosting('w1'), participants: [guest('g1', 'Ann'), guest('g2', 'Ann'), guest('g3', 'Ann')] } });
    const a = note('a');
    leftBy('g2', a, old);
    expect(said()).toEqual(['Ann (2) left a note: “Note a”']);
    store.setState({ live: { ...hosting('w1'), participants: [guest('g2', 'Ann'), guest('g3', 'Ann')] } });
    leftBy('g3', note('b'), a, old);
    expect(said()).toEqual(['2 new notes from Ann (2) and Ann']);
  });

  it('never lets one who has left take a name Share gives someone still there', () => {
    const typed = { authorName: 'Ann (2)' };
    store.setState({
      live: { ...hosting('w1'), participants: [guest('g1', 'Ann'), guest('g2', 'Ann'), guest('g3', 'Ann (2)')] }
    });
    const a = note('a', typed);
    leftBy('g3', a, old);
    store.setState({ live: { ...hosting('w1'), participants: [guest('g1', 'Ann'), guest('g2', 'Ann')] } });
    leftBy('g2', note('b'), a, old);
    expect(said()).toEqual(['2 new notes from Ann (2) and Ann (2) (2)']);
  });

  it('is not counted with one left in an earlier session', () => {
    left(note('a'), old);
    store.setState({ live: { ...hosting('w1'), runId: 'run-2' } });
    left(note('b'), note('a'), old);
    expect(said()).toEqual(['Ann left a note: “Note b”']);
  });

  it('is counted with the others that arrive while the notice still shows', () => {
    const a = note('a');
    const b = note('b');
    left(a, old);
    left(b, a, old);
    expect(said()).toEqual(['2 new notes from Ann']);
    // The notice that took its place is shown its own full time.
    vi.advanceTimersByTime(3000);
    left(note('c', { authorName: 'Mo', authorRole: 'collaborator' }), b, a, old);
    expect(said()).toEqual(['3 new notes from Mo and Ann']);
    vi.advanceTimersByTime(3000);
    expect(said()).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    left(note('d'), b, a, old);
    expect(said()).toEqual(['Ann left a note: “Note d”']);
  });

  it('is not said while Notes & tasks is open', () => {
    store.setState({ notesOpen: true });
    left(note('a'), old);
    expect(said()).toEqual([]);
  });

  it('has its notice put away when Notes & tasks opens, and is not counted again', () => {
    left(note('a'), old);
    const [{ id }] = store.getState().toasts;
    store.setState({ notesOpen: true });
    expect(said()).toEqual([]);
    expect(store.getState().guestNotesRetired).toBe(id);
    store.setState({ notesOpen: false });
    left(note('b'), note('a'), old);
    expect(said()).toEqual(['Ann left a note: “Note b”']);
  });

  it('is said while the session is reconnecting, but not without a session', () => {
    store.setState({ live: { ...hosting('w1'), phase: 'reconnecting' } });
    left(note('a'), old);
    expect(said()).toHaveLength(1);
    store.setState({ toasts: [], live: { phase: 'idle', lastError: null } });
    left(note('b'), note('a'), old);
    expect(said()).toEqual([]);
  });
});

describe('what brings no notice', () => {
  it('notes already there when the project opens, or read again', async () => {
    listed = { w1: [old], w2: [note('x'), note('y')] };
    await open('w2');
    expect(store.getState().notes).toMatchObject({ notes: listed.w2 });
    listed.w2 = [note('z'), ...listed.w2];
    feed.refreshNotes();
    await flush();
    expect(store.getState().notes).toMatchObject({ notes: listed.w2 });
    expect(said()).toEqual([]);
  });

  it('a change that adds no guest’s note: one resolved, deleted, or pinned by the host', () => {
    changed([{ ...old, resolved: true }]);
    changed([]);
    changed([note('mine', { authorName: 'Host', authorRole: 'host' }), old]);
    // Nor were either marked as added.
    changed([note('mine', { authorName: 'Host', authorRole: 'host' }), old], { noteId: 'mine', guestId: 'g1' });
    changed([{ ...old, resolved: true }], { noteId: 'old', guestId: 'g1' });
    expect(said()).toEqual([]);
  });

  it('a session another opening is hosting', () => {
    store.setState({ live: hosting('w9') });
    left(note('a'), old);
    expect(said()).toEqual([]);
  });

  it('another project’s notice, once the editor has moved on', async () => {
    left(note('a'), old);
    await open('w2');
    expect(said()).toEqual([]);
  });
});
