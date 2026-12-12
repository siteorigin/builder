/**
 * A new entry being named in Content (#4078): one title, typed for one new entry of one collection, in the opening it
 * was typed in. Two forms can show it: the sidebar's, under its head, and the main list's, under its New, each where
 * its own New was pressed. Pressing either New resumes the same title there, so what is typed is never lost, and never
 * made twice. One begun in the main list stays there while Content shows a list, whichever collection it shows (its
 * heading names its own when they differ), as the sidebar's stays over another collection's entries; with no list on
 * screen (an entry open), the sidebar's form shows it. Nothing is made until the form is sent; then the entry opens in
 * the writer, with what was typed meanwhile (#1394).
 */
import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import type { Collection, ProjectState } from '@shared/types';
import { collectionHasBody } from '@shared/collections';
import { entryNounLower, isReadOnlyCollection, withArticle } from '@shared/content';
import { sourceOfCollection } from '@shared/sources';
import { commitIfUnchanged, commitOps, getState, setState, shownAt, toast, useStore, markDraft, type State } from '../store';
import { contentChoiceCount, noteContentChoice } from './actions';
import { saveOpenPost, startOpenPost } from './post-draft';
import { newPostOps, postAt, type PostRef } from './posts';
import { typedAhead, typedAheadSettled } from './typed-ahead';
import { registerUnsent, trackApply } from './pending';

/** One new entry being named, wherever its form shows. */
export interface NewEntryDraft {
  /** The opening it was begun in: another project's never shows it, nor makes it. */
  opening: string;
  /** The collection it is made in, whichever one the list shows by then. */
  collectionId: string;
  title: string;
  /** Where its form shows: the sidebar, or the main list while one is on screen. */
  at: 'sidebar' | 'list';
  /** On its way: made once, while the form holds still. */
  busy: boolean;
  /** This draft, against one begun after it. */
  id: number;
  /** Each time a New asks for it: the form showing it then takes focus. */
  seq: number;
}

/** Said when another entry is asked to open while one is still opening (#1394). */
export const OPENING_NOW = 'An entry is still opening. Try again once it has.';

let drafts = 0;
let asks = 0;
/** The opening whose new entry is on its way: one at a time there, never holding up another project's. */
let creating: string | null = null;

/**
 * How many new entry forms are on screen. While one is, its Create draft is the one filled action: the writer's own
 * (Add to next publish) and the toolbar's Publish show outlined until the form is sent or put away.
 */
let formsShown = 0;
const formWatchers = new Set<() => void>();
const formsChanged = (by: number) => {
  formsShown += by;
  for (const fn of formWatchers) fn();
};
/** Count a form as on screen; returns what counts it gone, for an effect's cleanup. */
export function noteNewEntryFormShown(): () => void {
  formsChanged(1);
  return () => formsChanged(-1);
}
const watchForms = (fn: () => void) => (formWatchers.add(fn), () => void formWatchers.delete(fn));
/** Whether a new entry form is on screen now. */
export function useNewEntryFormShown(): boolean {
  const shown = () => formsShown > 0;
  return useSyncExternalStore(watchForms, shown, shown);
}

/** The new entry being named in the project open now, if one is. */
export const newEntryOf = (s: Pick<State, 'newEntry' | 'snapshot'>): NewEntryDraft | null =>
  s.newEntry && s.newEntry.opening === s.snapshot?.workspaceKey ? s.newEntry : null;

/**
 * Where the new entry's form shows now: the main list, while one is on screen for a draft begun there (or begun in the
 * sidebar, while the Table view has put the sidebar away: #5308), else the sidebar.
 */
export function newEntryShownAt(s: Pick<State, 'newEntry' | 'snapshot' | 'entryListShown' | 'entryTableShown'>): 'sidebar' | 'list' | null {
  const d = newEntryOf(s);
  if (!d) return null;
  return (d.at === 'list' || s.entryTableShown === d.opening) && s.entryListShown === d.opening ? 'list' : 'sidebar';
}

/**
 * Save the post open in the writer before another takes its place. False, said in a notice, when its text could not
 * be saved: the writer keeps it, with what to do about it above the text.
 */
export async function openSaved(): Promise<boolean> {
  // Its fields as well as its text (#675): a record's form may hold a value that could not be saved.
  if (await saveOpenPost()) return true;
  toast('The entry you are writing has a change that is not saved yet. See the note beside it.', 'error');
  return false;
}

/**
 * New ‹entry› of `collectionId`, asked for from the sidebar or the main list: its form there, ready and focused. A
 * title already typed is resumed as it is there, never emptied, and still for the collection it was begun for (its
 * heading says which); asked for from the main list, which is one collection's own place, that is said too. Nothing
 * moves while the entry is on its way. The change to make, for a caller to make with its own (a jump's navigation).
 */
export function newEntryAsk(s: State, collectionId: string, at: 'sidebar' | 'list'): Pick<State, 'newEntry'> | null {
  const opening = s.snapshot?.workspaceKey;
  if (!opening || !s.snapshot || !Object.hasOwn(s.snapshot.state.collections, collectionId)) return null;
  const d = newEntryOf(s);
  // Nothing moves, and nothing new begins, while an entry is on its way: what is typed ahead for it keeps focus.
  if (d?.busy || s.postOpening) return null;
  const seq = ++asks;
  if (d && d.title.trim()) {
    const cols = s.snapshot.state.collections;
    const other = d.collectionId !== collectionId && Object.hasOwn(cols, d.collectionId) ? cols[d.collectionId] : undefined;
    // A new entry begun for another collection is never turned into one of this.
    if (other && at === 'list')
      toast(
        `The new ${entryNounLower(other)} begun in ${other.settings.name} is still open. Create or cancel it, then add ${withArticle(entryNounLower(cols[collectionId]))}.`,
        'info'
      );
    return { newEntry: { ...d, at, seq } };
  }
  // None begins for a collection whose entries come from a source (a jump's Add, asked before it was connected).
  if (!takesNewEntry(s.snapshot.state, s.snapshot.state.collections[collectionId])) return null;
  return { newEntry: { opening, collectionId, title: '', at, busy: false, id: ++drafts, seq } };
}

/**
 * Whether a new entry can be made in `collection` here: never in one synced from a source, nor one connected to a
 * source whose first sync brings its entries in (#3187). A form shown for one stays, to cancel, with Create held.
 */
export const takesNewEntry = (state: ProjectState, collection: Collection | undefined): boolean =>
  !!collection && !isReadOnlyCollection(collection) && !sourceOfCollection(state, collection.settings.id);

/** New ‹entry› from the sidebar or the main list (newEntryAsk), now. */
export function startNewEntry(collectionId: string, at: 'sidebar' | 'list'): void {
  const ask = newEntryAsk(getState(), collectionId, at);
  if (ask) setState(ask);
}

/** The title as typed: held still while the entry is made. */
export function setNewEntryTitle(title: string): void {
  const d = newEntryOf(getState());
  if (d && !d.busy) setState({ newEntry: { ...d, title } });
}

/** Its form shows where it is now worked on (the sidebar's, while the list that asked for it is gone). */
export function moveNewEntry(at: 'sidebar' | 'list'): void {
  const d = newEntryOf(getState());
  if (d && d.at !== at) setState({ newEntry: { ...d, at } });
}

/** Cancel: the form goes, and its title with it. Never while the entry is on its way. */
export function cancelNewEntry(): void {
  const d = newEntryOf(getState());
  if (d && !d.busy) setState({ newEntry: null });
}

/** A form opened and left with nothing typed goes when what it was opened over goes (another collection chosen). */
export function dropEmptyNewEntry(): void {
  const d = newEntryOf(getState());
  if (d && !d.busy && !d.title.trim()) setState({ newEntry: null });
}

/**
 * Make the new entry and open it. One at a time: a second press while the open entry saves makes no second draft, nor
 * one while a copy is made. Busy from the first wait, so the title, Cancel and Escape hold still while what was typed is
 * on its way.
 */
export async function createNewEntry(): Promise<void> {
  const d = newEntryOf(getState());
  const t = d?.title.trim();
  if (!d || !t || d.busy || creating === d.opening) return;
  if (getState().postOpening) return void toast(OPENING_NOW, 'info');
  creating = d.opening;
  setState({ newEntry: { ...d, busy: true } });
  // Until the new entry opens, the writer keeps the one before it, which takes nothing typed: what is typed meanwhile
  // (straight on after Enter, or with a click on the writer) goes into a field for the new one's text (#1394).
  const opening = { label: `Opening “${t}”…`, field: `Text for “${t}”` };
  // In the writer, shown now (not the post's preview), for that field to have focus.
  setState({ postOpening: opening, postView: 'write' });
  try {
    await createIn(d, t, opening);
  } finally {
    if (creating === d.opening) creating = null;
    // Not made: the form keeps its title, to send again or cancel.
    const now = getState().newEntry;
    if (now?.id === d.id && now.busy) setState({ newEntry: { ...now, busy: false } });
    if (getState().postOpening === opening) setState({ postOpening: null });
  }
}

async function createIn(d: NewEntryDraft, t: string, opening: object): Promise<void> {
  // Creating opens the new entry: a choice made while it saves (another collection, another entry) wins over that.
  noteContentChoice();
  const choice = contentChoiceCount();
  // Still the one the writer waits for, in the project it was typed in: another project opened meanwhile owns all that.
  const mine = () => getState().postOpening === opening && getState().snapshot?.workspaceKey === d.opening;
  // Nothing made: the form keeps its title, and what was typed for the entry is said to be gone, never quietly.
  const notMade = () =>
    void (mine() && typedAhead().text.trim() && toast(`What you typed for “${t}” was not kept: it was not made.`, 'error'));
  if (!(await openSaved())) return notMade();
  const s = getState().snapshot;
  if (!s) return;
  const target = d.collectionId;
  // Only ever into the collection it was typed for: one gone meanwhile (an Undo), or another project, keeps the title.
  if (s.workspaceKey !== d.opening || !Object.hasOwn(s.state.collections, target))
    return void (toast('The collection this was typed for is no longer in the project.', 'error'), notMade());
  // Its entries come from a source now (one connected meanwhile): none is made here.
  if (!takesNewEntry(s.state, s.state.collections[target]))
    return void (toast(`${s.state.collections[target].settings.name} takes its entries from its source now.`, 'error'), notMade());
  const noun = entryNounLower(s.state.collections[target]);
  const { ops, ref } = newPostOps(s.state, target, t);
  const r = await commitOps(ops, `New ${noun}`);
  if (!r) return notMade();
  // Made: the form goes, with its title.
  if (getState().newEntry?.id === d.id) setState({ newEntry: null });
  // In the editor's copy of the project before it opens, so its writer is there at once to take what was typed.
  const shown = await shownAt(r.revision, r.workspaceKey);
  if (!mine()) return;
  const saved = shown && (await openSaved());
  // A composition in progress where the text was typed ahead ends first, so all of it goes in, wherever it goes.
  await typedAheadSettled();
  if (!mine()) return;
  const typed = typedAhead();
  // Filters that would hide the new draft let go of it once it opens (the sidebar's reveal); a find it matches stays.
  // Something kept in the open entry, another choice made meanwhile, or typing gone on somewhere else (Find, a dialog,
  // left as they are): the new one waits in the list, with what was typed for it as its text.
  if (!saved || contentChoiceCount() !== choice || typed.elsewhere) return void keepTyped(ref, t, noun, typed.text);
  // Opened and started on in one go: no key typed between the two goes anywhere else.
  flushSync(() => setState({ post: ref, postView: 'write', postReveal: null, postOpening: null }));
  if (!startOpenPost(ref, typed.text)) void keepTyped(ref, t, noun, typed.text);
}

/**
 * What was typed for an entry made but not started on in the writer, saved as its text, so it is in the entry it was
 * typed for: only while that text is still as it was made (empty; nothing else wrote it meanwhile), and said either
 * way. Followed as a save in flight, so leaving the project waits for it.
 */
async function keepTyped(ref: PostRef, t: string, noun: string, text: string): Promise<void> {
  const body = text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => ({ type: 'p' as const, spans: [{ text: line }] }));
  if (!body.length) return;
  const s = getState().snapshot;
  const c = s && Object.hasOwn(s.state.collections, ref.collectionId) ? s.state.collections[ref.collectionId] : undefined;
  const e = s && postAt(s.state, ref);
  const outcome =
    s && c && e && collectionHasBody(c.settings) && !e.body?.length
      ? commitIfUnchanged(s, () =>
          commitOps([{ type: 'entry.update', collectionId: ref.collectionId, entryId: ref.entryId, body }], `Edit ${noun} text`)
        )
      : null;
  if (outcome) trackApply(outcome.then((o) => (o.kind === 'applied' ? { ok: true } : { ok: false })));
  const o = await outcome;
  if (o?.kind === 'applied') toast(`What you typed is saved in “${t}”.`, 'info');
  else toast(`What you typed for “${t}” was not kept: it could not be saved there.`, 'error');
}

// A title typed for a new entry is a change not made yet: Save and leaving the project say so, wherever its form is.
useStore.subscribe((s, prev) => {
  if (s.newEntry === prev.newEntry && s.snapshot?.workspaceKey === prev.snapshot?.workspaceKey) return;
  markDraft('new-entry', !!newEntryOf(s)?.title.trim());
});
// And one a live session takes away before it is sent is offered back to copy, wherever its form is (or none shows it).
registerUnsent(() => {
  const s = getState();
  const d = newEntryOf(s);
  if (!d?.title.trim()) return null;
  const c =
    s.snapshot && Object.hasOwn(s.snapshot.state.collections, d.collectionId) ? s.snapshot.state.collections[d.collectionId] : undefined;
  return { key: 'new-entry', label: `New ${entryNounLower(c)} title`, text: d.title, ...(d.busy ? { uncertain: true } : {}) };
});
