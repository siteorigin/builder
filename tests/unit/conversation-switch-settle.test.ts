/**
 * Opening another conversation puts its design on the site and gives the site's saves to it (#5170), so whatever the
 * author was typing lands first (#5403): an inline edit still open on the canvas is handed back, a field's change still
 * being saved is waited for, and only then is main asked to open the conversation, with the site held until it has.
 * What can't be saved keeps the conversation from opening, and says why; a move asked for meanwhile overtakes one still
 * settling, and the screen never stays on a conversation whose design the site no longer has.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '@shared/api';

const events: string[] = [];
/** The conversation main has open. */
let mainShows = 'c_a';
const opens = async (id: string): Promise<Conversation> => {
  events.push(`open ${id}`);
  mainShows = id;
  return conversation(id);
};
const project = {
  apply: vi.fn(async () => ({ ok: true, revision: 2, results: [] })),
  undo: vi.fn(async () => ({ ok: true, revision: 2 })),
  resync: vi.fn(async () => true)
};
/** The conversation main shows, once its moves under way are done, as main has it now. */
const shownNow = async () => {
  events.push(`shown ${mainShows}`);
  return { ...conversation(mainShows), title: `${mainShows} now` };
};
const ai = {
  openConversation: vi.fn(opens),
  shownConversation: vi.fn(shownNow)
};

/** A field or editable text with focus: inside the chat (`#editor-ai`), the Conversations manager or another dialog, or
 *  elsewhere in the editor. */
class Field {
  tagName = 'TEXTAREA';
  isContentEditable = false;
  blur = vi.fn(() => void (focused.activeElement = null));
  constructor(private readonly within: string | null) {}
  closest(selector: string) {
    return this.within && selector.split(',').some((s) => s.trim() === this.within) ? {} : null;
  }
}
const focused: { activeElement: Field | null } = { activeElement: null };

// The editor's store reads the preload's API; loaded untyped, as other tests load it, so the node project's type check
// never takes in the renderer's own files.
vi.stubGlobal('window', {
  builder: { platform: 'test', ai, project },
  addEventListener: () => undefined,
  removeEventListener: () => undefined
});
vi.stubGlobal('document', focused);
vi.stubGlobal('HTMLElement', Field);
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => {
    conversation: Conversation | null;
    siteHeld: readonly string[];
    conversationsOpening: readonly string[];
    toasts: { id: number; text: string; kind: string; action?: { label: string; run: () => void } }[];
  };
  setState: (s: Record<string, unknown>) => void;
  openThread: (pick: Promise<Conversation> | ((current: () => boolean) => Promise<Conversation>), opening: string) => Promise<boolean>;
  afterEditsOpen: (id: string) => (current: () => boolean) => Promise<Conversation>;
  openRunThread: (id?: string | null) => Promise<boolean>;
  applyOps: (operations: unknown[], label: string) => Promise<unknown[] | null>;
  switchingIn: (opening: string | undefined) => boolean;
  projectHistory: (action: 'undo' | 'redo') => void;
  openConversationAfterEdits: (id: string, current?: () => boolean, unsaved?: 'refuse' | 'keepSite') => Promise<Conversation>;
  replaceThread: (c: Conversation) => void;
  followSite: (e: { workspaceKey: string }) => void;
  FOLLOW_OVERTOOK: string;
  EditsNotSaved: new (message: string) => Error;
};
type Outcome = { ok: boolean; message?: string };
const pending = (await load('../../src/renderer/src/lib/pending')) as {
  CANVAS_DRAFT: string;
  CODE_DRAFT: string;
  HELD_DRAFT: string;
  resetPendingForTests: () => void;
  setCanvasCommit: (fn: (() => void) | null, open?: () => boolean) => void;
  setDraft: (key: string, on: boolean) => boolean;
  trackApply: (p: Promise<Outcome>) => void;
  registerFlush: (fn: () => unknown) => () => void;
  trackAssetWrite: (opening: string, p: Promise<unknown>) => void;
  settle: (deps: { blur: () => void; wait: (ms: number) => Promise<void> }) => Promise<{ problems: string[]; finish: () => void }>;
};

const { canvasBranchRows } = (await load('../../src/renderer/src/panels/CanvasBranchStatus')) as {
  canvasBranchRows: (
    branch: { id: string; title: string; back: { id: string; title: string; main: boolean } },
    shown: { chatShowsIt: boolean; ai: boolean }
  ) => { id?: string; onSelect?: () => void }[];
};

const KEY = '/Users/ana/Sites/branches#1';
function conversation(id: string): Conversation {
  return { id, title: id, createdAt: '2026-12-10T00:00:00.000Z', messages: [] } as unknown as Conversation;
}
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Whether the site of the opening on screen is held (holdSite). */
const held = () => store.getState().siteHeld.includes(KEY);
/** A change on its way into the project, landing when `land` is called. */
function saving() {
  let land!: () => void;
  const promise = new Promise<Outcome>((r) => (land = () => (events.push('saved'), r({ ok: true }))));
  return { promise, land };
}

/** Main opens the next conversation asked for only when the test answers it. */
function answeredLater() {
  let answer!: (c: Conversation) => void;
  ai.openConversation.mockImplementationOnce((id: string) => {
    events.push(`open ${id}`);
    return new Promise<Conversation>((r) => (answer = r));
  });
  return (c: Conversation) => ((mainShows = c.id), answer(c));
}

beforeEach(() => {
  events.length = 0;
  ai.openConversation.mockReset().mockImplementation(opens);
  ai.shownConversation.mockReset().mockImplementation(shownNow);
  mainShows = 'c_a';
  project.apply.mockClear();
  project.undo.mockClear();
  project.resync.mockClear();
  focused.activeElement = null;
  store.setState({
    snapshot: { workspaceKey: KEY, revision: 1 },
    conversation: conversation('c_a'),
    leaving: false,
    aiRuns: {},
    runConversationId: null
  });
});
afterEach(() => pending.resetPendingForTests());

describe('opening another conversation with an edit on its way (#5403)', () => {
  it('hands back an inline edit open on the canvas and waits for it to be saved, then opens the conversation', async () => {
    const save = saving();
    let open = true;
    pending.setCanvasCommit(
      // The page hands its edit back a moment after it is asked, as it does by message.
      () =>
        void setTimeout(() => {
          pending.setDraft(pending.CANVAS_DRAFT, false);
          open = false;
          pending.trackApply(save.promise);
        }, 30),
      () => open
    );
    pending.setDraft(pending.CANVAS_DRAFT, true);
    const shown = store.openThread(store.afterEditsOpen('c_b'), KEY);
    await wait(80);
    expect(open).toBe(false);
    expect(ai.openConversation).not.toHaveBeenCalled();
    save.land();
    expect(await shown).toBe(true);
    expect(events).toEqual(['saved', 'open c_b']);
    expect(store.getState().conversation?.id).toBe('c_b');
  });

  it('waits for a change still being saved when the status bar switches back to the main design (#5406)', async () => {
    const save = saving();
    pending.trackApply(save.promise);
    const branch = { id: 'c_a', title: 'Coastal', back: { id: 'c_b', title: 'Homepage', main: true } };
    canvasBranchRows(branch, { chatShowsIt: true, ai: false })[0].onSelect?.();
    await wait(80);
    expect(ai.openConversation).not.toHaveBeenCalled();
    save.land();
    await vi.waitFor(() => expect(store.getState().conversation?.id).toBe('c_b'));
    expect(events).toEqual(['saved', 'open c_b']);
  });

  it('waits for a field’s change still being saved before main is asked', async () => {
    const save = saving();
    pending.trackApply(save.promise);
    const opened = store.openConversationAfterEdits('c_b');
    await wait(50);
    expect(ai.openConversation).not.toHaveBeenCalled();
    save.land();
    expect((await opened).id).toBe('c_b');
    expect(events).toEqual(['saved', 'open c_b']);
  });

  it('waits for a picture on its way into the library before main is asked, as for a change', async () => {
    let done!: () => void;
    pending.trackAssetWrite(KEY, new Promise<void>((r) => (done = () => (events.push('imported'), r()))));
    // Another project's import is no matter of this one's.
    pending.trackAssetWrite('another#2', new Promise(() => undefined));
    const opened = store.openConversationAfterEdits('c_b');
    await wait(50);
    expect(ai.openConversation).not.toHaveBeenCalled();
    done();
    await opened;
    expect(events).toEqual(['imported', 'open c_b']);
  });

  it('commits the field being typed in on the site, and leaves the chat’s own and the manager’s focused', async () => {
    for (const where of [null, '[aria-modal="true"]']) {
      // The Inspector, or a dialog's field that saves as it is left (a category's description).
      const field = new Field(where);
      focused.activeElement = field;
      await store.openConversationAfterEdits('c_b');
      expect(field.blur).toHaveBeenCalledTimes(1);
    }
    for (const where of ['#editor-ai', '[data-conversations-manager]']) {
      const field = new Field(where);
      focused.activeElement = field;
      await store.openConversationAfterEdits('c_c');
      expect(field.blur).not.toHaveBeenCalled();
      expect(focused.activeElement).toBe(field);
    }
  });

  it('opens nothing while something typed can’t be saved, and says what', async () => {
    pending.setDraft(pending.CODE_DRAFT, true);
    const refused = store.openThread(store.afterEditsOpen('c_b'), KEY);
    await expect(refused).rejects.toBeInstanceOf(store.EditsNotSaved);
    await expect(refused).rejects.toThrow(
      'Your code changes have not been saved. Open the conversation again once that is saved or discarded.'
    );
    expect(ai.openConversation).not.toHaveBeenCalled();
    expect(store.getState().conversation?.id).toBe('c_a');
  });

  it('never asks main for a move overtaken while it settles', async () => {
    const save = saving();
    pending.trackApply(save.promise);
    const first = store.openThread(store.afterEditsOpen('c_b'), KEY);
    const second = store.openThread(() => Promise.resolve(conversation('c_c')), KEY);
    expect(await second).toBe(true);
    save.land();
    expect(await first).toBe(false);
    expect(ai.openConversation).not.toHaveBeenCalled();
    expect(store.getState().conversation?.id).toBe('c_c');
    // Nor one asked for in an opening that has gone meanwhile.
    const later = saving();
    pending.trackApply(later.promise);
    const gone = store.openThread(store.afterEditsOpen('c_b'), KEY);
    store.setState({ snapshot: { workspaceKey: 'another#2', revision: 1 } });
    later.land();
    expect(await gone).toBe(false);
    expect(ai.openConversation).not.toHaveBeenCalled();
  });

  it('holds the site from the canvas handing back its edit until main has opened the conversation and it shows', async () => {
    const save = saving();
    pending.trackApply(save.promise);
    const answer = answeredLater();
    const shown = store.openThread(store.afterEditsOpen('c_b'), KEY);
    await wait(30);
    // Waiting for the save: nothing typed into the site meanwhile is left out of it.
    expect(held()).toBe(true);
    save.land();
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledWith('c_b'));
    expect(held()).toBe(true);
    answer({ ...conversation('c_b'), checkout: { status: 'applied', revision: 5 } } as unknown as Conversation);
    await wait(20);
    // Its design is on the site, but not yet in the editor's panels.
    expect(held()).toBe(true);
    store.setState({ snapshot: { workspaceKey: KEY, revision: 5 } });
    expect(await shown).toBe(true);
    expect(held()).toBe(false);
    // Refused, it holds nothing.
    pending.setDraft(pending.CODE_DRAFT, true);
    await expect(store.openConversationAfterEdits('c_c')).rejects.toBeInstanceOf(store.EditsNotSaved);
    expect(held()).toBe(false);
  });

  it('holds the site until every move under way has been opened, and only in its own opening', async () => {
    const first = answeredLater();
    const one = store.openConversationAfterEdits('c_b');
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledTimes(1));
    const second = answeredLater();
    const two = store.openConversationAfterEdits('c_c');
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledTimes(2));
    first(conversation('c_b'));
    await one;
    expect(held()).toBe(true);
    second(conversation('c_c'));
    await two;
    expect(held()).toBe(false);
    // Another project opened meanwhile is never held by one still being opened in the project before it.
    const third = answeredLater();
    const three = store.openConversationAfterEdits('c_d');
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledTimes(3));
    expect(held()).toBe(true);
    store.setState({ snapshot: { workspaceKey: 'another#2', revision: 1 } });
    expect(store.getState().siteHeld).toEqual([KEY]);
    third(conversation('c_d'));
    await three;
    expect(store.getState().siteHeld).toEqual([]);
  });

  it.each([
    ['a change on its way', () => (pending.trackApply(new Promise<Outcome>(() => undefined)), () => undefined)],
    ['an editor’s own save (the post writer)', () => pending.registerFlush(() => new Promise(() => undefined))]
  ])('says %s is still being saved after a while, rather than waiting for it for ever', async (_, stuck) => {
    vi.useFakeTimers();
    const off: () => void = stuck();
    try {
      const opened = store.openConversationAfterEdits('c_b');
      const said = expect(opened).rejects.toThrow(
        'A change is still being saved. Open the conversation again once that is saved or discarded.'
      );
      await vi.advanceTimersByTimeAsync(10_500);
      await said;
      expect(ai.openConversation).not.toHaveBeenCalled();
      expect(held()).toBe(false);
    } finally {
      off();
      vi.useRealTimers();
    }
  });

  it('keeps a change given up on as still being saved to the switch, out of a Save waiting beside it', async () => {
    vi.useFakeTimers();
    try {
      const save = saving();
      pending.trackApply(save.promise);
      const opened = store.openConversationAfterEdits('c_b');
      const said = expect(opened).rejects.toThrow('A change is still being saved.');
      // Cmd+S waits for the change however long it takes.
      const saved = pending.settle({ blur: () => undefined, wait: (ms) => new Promise<void>((r) => setTimeout(r, ms)) });
      await vi.advanceTimersByTimeAsync(10_500);
      await said;
      save.land();
      await vi.advanceTimersByTimeAsync(500);
      const { problems, finish } = await saved;
      finish();
      expect(problems).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the panels back a minute after main was asked, should it not answer, though edits wait for it', async () => {
    vi.useFakeTimers();
    try {
      const save = saving();
      pending.trackApply(save.promise);
      const answer = answeredLater();
      const moving = store.openConversationAfterEdits('c_b');
      // Nine seconds waiting for the change count for nothing: the minute starts once main is asked.
      await vi.advanceTimersByTimeAsync(9_000);
      save.land();
      await vi.advanceTimersByTimeAsync(500);
      expect(ai.openConversation).toHaveBeenCalledWith('c_b');
      await vi.advanceTimersByTimeAsync(58_000);
      expect(held()).toBe(true);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(held()).toBe(false);
      // The panels take input again, but an edit made there is still refused: main has not said what the site has.
      expect(await store.applyOps([{ type: 'site.update', name: 'Typed meanwhile' }], 'Rename site')).toBeNull();
      expect(project.apply).not.toHaveBeenCalled();
      answer(conversation('c_b'));
      await moving;
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses an edit or a step through History made while main opens another conversation, until it shows', async () => {
    const answer = answeredLater();
    const moving = store.openConversationAfterEdits('c_b');
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledWith('c_b'));
    // From a key, a menu command or a dialog the hold leaves alone: never sent, as it would land on whichever design
    // the site has by then.
    expect(await store.applyOps([{ type: 'site.update', name: 'Typed meanwhile' }], 'Rename site')).toBeNull();
    store.projectHistory('undo');
    expect(project.apply).not.toHaveBeenCalled();
    expect(project.undo).not.toHaveBeenCalled();
    // As a code file saved from the code workspace is, in this opening only.
    expect([store.switchingIn(KEY), store.switchingIn('another#2')]).toEqual([true, false]);
    answer(conversation('c_b'));
    await moving;
    expect(store.switchingIn(KEY)).toBe(false);
    await store.applyOps([{ type: 'site.update', name: 'Typed after' }], 'Rename site');
    expect(project.apply).toHaveBeenCalledTimes(1);
  });

  it('never asks main to open a conversation once the project is being left', async () => {
    const save = saving();
    pending.trackApply(save.promise);
    const opened = store.openConversationAfterEdits('c_b');
    store.setState({ leaving: true });
    save.land();
    await expect(opened).rejects.toThrow('Another conversation was opened meanwhile.');
    expect(ai.openConversation).not.toHaveBeenCalled();
  });

  it('shows what an earlier move opened when a later one is refused before main hears of it', async () => {
    const answer = answeredLater();
    const toB = store.openThread(store.afterEditsOpen('c_b'), KEY);
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledWith('c_b'));
    // Something typed meanwhile can't be saved: the move to C is refused, and main never hears of it.
    pending.setDraft(pending.CODE_DRAFT, true);
    await expect(store.openThread(store.afterEditsOpen('c_c'), KEY)).rejects.toBeInstanceOf(store.EditsNotSaved);
    answer(conversation('c_b'));
    // B's own move was overtaken, so its answer is not what shows it: the site is B's, and so is the screen, read again
    // as main has it now.
    expect(await toB).toBe(false);
    await vi.waitFor(() => expect(store.getState().conversation?.title).toBe('c_b now'));
    expect(events).toEqual(['open c_b', 'shown c_b']);
  });

  it('says what an earlier move did to the site when a recovery shows it, as a design main could not put there', async () => {
    const answer = answeredLater();
    const toB = store.openThread(store.afterEditsOpen('c_b'), KEY);
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledWith('c_b'));
    const kept = 'The site keeps its design while it is being edited.';
    const blocked = { status: 'blocked', message: kept } as const;
    // Main opens B with its design left off the site, and says so with what it shows, before C is refused here.
    pending.setDraft(pending.CODE_DRAFT, true);
    const toC = store.openThread(store.afterEditsOpen('c_c'), KEY);
    ai.shownConversation.mockImplementationOnce(async () => ({ ...(await shownNow()), checkout: blocked }) as Conversation);
    answer({ ...conversation('c_b'), checkout: blocked } as Conversation);
    expect(await toB).toBe(false);
    await expect(toC).rejects.toBeInstanceOf(store.EditsNotSaved);
    await vi.waitFor(() => expect(store.getState().conversation?.title).toBe('c_b now'));
    const notice = store.getState().toasts.filter((t) => t.text === kept);
    expect(notice).toHaveLength(1);
    expect(notice[0].action?.label).toBe('Try again');
    // The thread keeps nothing of it. Try again lands edits first, as any move does: refused while one can't be saved.
    expect(store.getState().conversation).not.toHaveProperty('checkout');
    ai.openConversation.mockClear();
    const last = Math.max(0, ...store.getState().toasts.map((t) => t.id));
    notice[0].action!.run();
    await vi.waitFor(() => expect(store.getState().toasts.some((t) => t.id > last && t.kind === 'error')).toBe(true));
    expect(ai.openConversation).not.toHaveBeenCalled();
    pending.setDraft(pending.CODE_DRAFT, false);
    notice[0].action!.run();
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledWith('c_b'));
  });

  it('says what main now says of the conversation on screen when a move overtaking its open again fails', async () => {
    // B on screen, read while the site was another's; picked again, main gives it the saves with its design unread.
    store.setState({ conversation: conversation('c_b') });
    mainShows = 'c_b';
    const unread = { status: 'unchanged', message: 'This conversation’s saved design can’t be read.' } as const;
    const answer = answeredLater();
    const again = store.openThread(store.afterEditsOpen('c_b'), KEY);
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledWith('c_b'));
    pending.setDraft(pending.CODE_DRAFT, true);
    const toC = store.openThread(store.afterEditsOpen('c_c'), KEY);
    ai.shownConversation.mockImplementation(async () => ({ ...(await shownNow()), checkout: unread }) as Conversation);
    answer({ ...conversation('c_b'), checkout: unread } as Conversation);
    expect(await again).toBe(false);
    await expect(toC).rejects.toBeInstanceOf(store.EditsNotSaved);
    const said = () => store.getState().toasts.filter((t) => t.text === unread.message);
    await vi.waitFor(() => expect(said()).toHaveLength(1));
    expect(store.getState().conversation?.title).toBe('c_b');
    // Said once: another refusal over it says nothing again.
    await expect(store.openThread(store.afterEditsOpen('c_d'), KEY)).rejects.toBeInstanceOf(store.EditsNotSaved);
    await vi.waitFor(() => expect(ai.shownConversation).toHaveBeenCalledTimes(2));
    await wait(20);
    expect(said()).toHaveLength(1);
  });

  it('shows what main opened for a move overtaken by one that is itself overtaken by a refused one', async () => {
    const answer = answeredLater();
    const toB = store.openThread(store.afterEditsOpen('c_b'), KEY);
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledWith('c_b'));
    // C waits for a change still being saved; main answers B meanwhile, which C has overtaken.
    let fail!: () => void;
    pending.trackApply(new Promise<Outcome>((r) => (fail = () => r({ ok: false, message: 'The heading is too long to save.' }))));
    const toC = store.openThread(store.afterEditsOpen('c_c'), KEY);
    answer(conversation('c_b'));
    expect(await toB).toBe(false);
    // D overtakes C, and is refused once the change fails.
    const toD = store.openThread(store.afterEditsOpen('c_d'), KEY);
    fail();
    await expect(toD).rejects.toThrow('The heading is too long to save.');
    expect(await toC).toBe(false);
    await vi.waitFor(() => expect(store.getState().conversation?.title).toBe('c_b now'));
    expect(events).toEqual(['open c_b', 'shown c_b']);
  });

  it('shows what main opened for a move overtaken by one main itself refuses', async () => {
    const answer = answeredLater();
    const toB = store.openThread(store.afterEditsOpen('c_b'), KEY);
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledWith('c_b'));
    ai.openConversation.mockImplementationOnce(async (id: string) => {
      events.push(`open ${id}`);
      throw new Error('That conversation was deleted.');
    });
    await expect(store.openThread(store.afterEditsOpen('c_c'), KEY)).rejects.toThrow('deleted');
    // B's own move was overtaken by C, which main refused: what shows is what main opened, B.
    answer(conversation('c_b'));
    expect(await toB).toBe(false);
    await vi.waitFor(() => expect(store.getState().conversation?.title).toBe('c_b now'));
    expect(events).toEqual(['open c_b', 'open c_c', 'shown c_b']);
  });

  it('says a pick was not opened when the chat following History overtook it while it landed edits', async () => {
    const save = saving();
    pending.trackApply(save.promise);
    const toC = store.openThread(store.afterEditsOpen('c_c'), KEY);
    await wait(20);
    // Undo of a switch: main followed it, and the chat follows main.
    mainShows = 'c_h';
    store.followSite({ workspaceKey: KEY });
    await vi.waitFor(() => expect(store.getState().conversation?.title).toBe('c_h now'));
    save.land();
    expect(await toC).toBe(false);
    expect(ai.openConversation).not.toHaveBeenCalled();
    expect(store.getState().toasts.filter((t) => t.text === store.FOLLOW_OVERTOOK)).toHaveLength(1);
    // A pick overtaken by another pick says nothing of the kind.
    const save2 = saving();
    pending.trackApply(save2.promise);
    const toD = store.openThread(store.afterEditsOpen('c_d'), KEY);
    await wait(20);
    const toE = store.openThread(store.afterEditsOpen('c_e'), KEY);
    save2.land();
    expect(await toD).toBe(false);
    expect(await toE).toBe(true);
    expect(store.getState().toasts.filter((t) => t.text === store.FOLLOW_OVERTOOK)).toHaveLength(1);
  });

  it('takes edits again only once the editor shows the design main put on the site, however long that takes', async () => {
    vi.useFakeTimers();
    try {
      const answer = answeredLater();
      const shown = store.openThread(store.afterEditsOpen('c_b'), KEY);
      await vi.advanceTimersByTimeAsync(50);
      expect(ai.openConversation).toHaveBeenCalledWith('c_b');
      answer({ ...conversation('c_b'), checkout: { status: 'applied', revision: 5 } } as unknown as Conversation);
      expect(store.getState().conversationsOpening).toEqual([KEY]);
      await vi.advanceTimersByTimeAsync(60_500);
      // The conversation shows after a while, and the panels take input again; an edit waits for the design, and the
      // editor, behind, asks for the project whole.
      expect(await shown).toBe(true);
      expect(held()).toBe(false);
      expect(await store.applyOps([{ type: 'site.update', name: 'Typed meanwhile' }], 'Rename site')).toBeNull();
      expect(project.apply).not.toHaveBeenCalled();
      expect(store.getState().conversationsOpening).toEqual([KEY]);
      expect(project.resync).toHaveBeenCalledTimes(1);
      // Asked again while it stays behind.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(project.resync).toHaveBeenCalledTimes(2);
      // A later revision has the design in it too.
      store.setState({ snapshot: { workspaceKey: KEY, revision: 6 } });
      await vi.advanceTimersByTimeAsync(0);
      expect(store.switchingIn(KEY)).toBe(false);
      // Shown, it asks no more.
      await vi.advanceTimersByTimeAsync(120_000);
      expect(project.resync).toHaveBeenCalledTimes(2);
      expect(store.getState().conversationsOpening).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves on screen what a refused move goes on to open instead, as Hand off to parent does', async () => {
    const answer = answeredLater();
    const toB = store.openThread(store.afterEditsOpen('c_b'), KEY);
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledWith('c_b'));
    answer(conversation('c_b'));
    ai.openConversation.mockImplementationOnce(async (id: string) => {
      events.push(`open ${id}`);
      throw new Error('That conversation was deleted.');
    });
    // The parent is gone: a new conversation is asked for under the same move, after a while.
    const toNew = store.openThread(
      (current) => store.openConversationAfterEdits('c_c', current).catch(() => wait(30).then(() => conversation('c_new'))),
      KEY
    );
    expect(await toB).toBe(false);
    expect(await toNew).toBe(true);
    await wait(20);
    expect(store.getState().conversation?.id).toBe('c_new');
    expect(events).toEqual(['open c_b', 'open c_c']);
  });

  it('leaves a conversation shown at once over a recovery still reading what main opened', async () => {
    const answer = answeredLater();
    const toB = store.openThread(store.afterEditsOpen('c_b'), KEY);
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledWith('c_b'));
    let read!: () => void;
    ai.shownConversation.mockImplementationOnce(() => {
      events.push(`shown ${mainShows}`);
      return new Promise((r) => (read = () => r({ ...conversation('c_b'), title: 'c_b now' })));
    });
    pending.setDraft(pending.CODE_DRAFT, true);
    await expect(store.openThread(store.afterEditsOpen('c_c'), KEY)).rejects.toBeInstanceOf(store.EditsNotSaved);
    answer(conversation('c_b'));
    expect(await toB).toBe(false);
    await vi.waitFor(() => expect(events).toEqual(['open c_b', 'shown c_b']));
    // The command menu's Ask AI shows a new conversation at once, over any move still under way.
    store.replaceThread(conversation('c_new'));
    read();
    await wait(20);
    expect(store.getState().conversation?.id).toBe('c_new');
  });

  it('shows a new conversation main made for a move that a refused one overtook, as the command menu’s Ask AI asks', async () => {
    let made!: (c: Conversation) => void;
    const fresh = store.openThread(new Promise<Conversation>((r) => (made = r)), KEY);
    // A branch picked before main answers, over something typed that can't be saved.
    pending.setDraft(pending.CODE_DRAFT, true);
    const refused = store.openThread(store.afterEditsOpen('c_b'), KEY);
    // Main made it before it heard of the branch, which it never does: its answer comes later still.
    mainShows = 'c_new';
    await expect(refused).rejects.toBeInstanceOf(store.EditsNotSaved);
    await vi.waitFor(() => expect(store.getState().conversation?.title).toBe('c_new now'));
    made(conversation('c_new'));
    expect(await fresh).toBe(false);
    expect(events).toEqual(['shown c_new']);
  });

  it('leaves the screen as it is when what main has open is on it, or can’t be read', async () => {
    pending.setDraft(pending.CODE_DRAFT, true);
    await expect(store.openThread(store.afterEditsOpen('c_b'), KEY)).rejects.toBeInstanceOf(store.EditsNotSaved);
    await vi.waitFor(() => expect(events).toEqual(['shown c_a']));
    expect(ai.shownConversation).toHaveBeenCalledWith(KEY);
    expect(store.getState().conversation?.title).toBe('c_a');
    ai.shownConversation.mockImplementationOnce(async () => {
      events.push('shown ?');
      throw new Error('The project changed, so the conversation was not read.');
    });
    mainShows = 'c_b';
    await expect(store.openThread(store.afterEditsOpen('c_c'), KEY)).rejects.toBeInstanceOf(store.EditsNotSaved);
    await wait(50);
    expect(events).toEqual(['shown c_a', 'shown ?']);
    expect(store.getState().conversation?.id).toBe('c_a');
  });

  it('leaves a move asked for after the refusal on screen, rather than what the earlier move opened', async () => {
    const answer = answeredLater();
    const toB = store.openThread(store.afterEditsOpen('c_b'), KEY);
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledWith('c_b'));
    pending.setDraft(pending.CODE_DRAFT, true);
    await expect(store.openThread(store.afterEditsOpen('c_c'), KEY)).rejects.toBeInstanceOf(store.EditsNotSaved);
    expect(await store.openThread(() => Promise.resolve(conversation('c_new')), KEY)).toBe(true);
    answer(conversation('c_b'));
    expect(await toB).toBe(false);
    await wait(20);
    expect(store.getState().conversation?.id).toBe('c_new');
  });

  it('lands edits before going to a request’s thread, and opens it with the site kept over one that can’t be saved', async () => {
    store.setState({ runConversationId: 'c_run' });
    const save = saving();
    pending.trackApply(save.promise);
    // Typed while the AI was working: held until the author applies it, which may need the request's question answered.
    pending.setDraft(pending.HELD_DRAFT, true);
    const going = store.openRunThread();
    await wait(50);
    expect(ai.openConversation).not.toHaveBeenCalled();
    save.land();
    expect(await going).toBe(true);
    expect(events).toEqual(['saved', 'open c_run']);
    // Main decides as it opens it: never another design on the site, which keeps the held edit's.
    expect(ai.openConversation.mock.calls).toEqual([['c_run', { keepSite: true }]]);
    expect(store.getState().conversation?.id).toBe('c_run');
  });

  it('opens a request’s thread as any conversation once everything typed has landed', async () => {
    store.setState({ runConversationId: 'c_run' });
    expect(await store.openRunThread()).toBe(true);
    expect(ai.openConversation.mock.calls).toEqual([['c_run']]);
  });

  it('never keeps the site for any other move: one over an edit that can’t be saved is refused', async () => {
    pending.setDraft(pending.HELD_DRAFT, true);
    await expect(store.openConversationAfterEdits('c_b')).rejects.toBeInstanceOf(store.EditsNotSaved);
    expect(ai.openConversation).not.toHaveBeenCalled();
  });
});
