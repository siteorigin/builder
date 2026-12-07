/**
 * A new entry being named in Content (#4078): one title, typed for one new entry of one collection, in the opening it
 * was typed in. Two forms can show it: the sidebar's, under its head, and the main list's, under its New, each where
 * its own New was pressed. Pressing either New resumes the same title there, so what is typed is never lost, and never
 * made twice. The main list's form shows it only while that list shows its collection; otherwise the sidebar does.
 * Nothing is made until the form is sent; then the entry opens in the writer, with what was typed meanwhile (#1394).
 */
import { flushSync } from 'react-dom';
import { collectionHasBody } from '@shared/collections';
import { entryNounLower, withArticle } from '@shared/content';
import { commitIfUnchanged, commitOps, getState, setState, shownAt, toast, useStore, markDraft, type State } from '../store';
import { contentChoiceCount, noteContentChoice } from './actions';
import { saveOpenPost, startOpenPost } from './post-draft';
import { newPostOps, postAt, type PostRef } from './posts';
import { typedAhead, typedAheadSettled } from './typed-ahead';
import { trackApply } from './pending';

/** One new entry being named, wherever its form shows. */
export interface NewEntryDraft {
  /** The opening it was begun in: another project's never shows it, nor makes it. */
  opening: string;
  /** The collection it is made in, whichever one the list shows by then. */
  collectionId: string;
  title: string;
  /** Where its form shows: the sidebar, or the main list while that list shows its collection. */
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
let creating = false;

/** The new entry being named in the project open now, if one is. */
export const newEntryOf = (s: Pick<State, 'newEntry' | 'snapshot'>): NewEntryDraft | null =>
  s.newEntry && s.newEntry.opening === s.snapshot?.workspaceKey ? s.newEntry : null;

/** Whether the main list shows the collection `d` is for, so its form there can show it. */
const listShows = (s: Pick<State, 'entryListShown'>, d: NewEntryDraft) =>
  s.entryListShown?.opening === d.opening && s.entryListShown.collectionId === d.collectionId;

/** Where the new entry's form shows now: the main list, while it shows the draft's collection, else the sidebar. */
export function newEntryShownAt(s: Pick<State, 'newEntry' | 'snapshot' | 'entryListShown'>): 'sidebar' | 'list' | null {
  const d = newEntryOf(s);
  if (!d) return null;
  return d.at === 'list' && listShows(s, d) ? 'list' : 'sidebar';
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
 * title already typed is resumed as it is, never emptied: in the sidebar whichever collection it was begun for (its
 * heading says which); in the main list only for that list's own collection, since the list is the collection's own
 * place. One begun for another collection is said, and focused where it shows.
 */
export function startNewEntry(collectionId: string, at: 'sidebar' | 'list'): void {
  const s = getState();
  const opening = s.snapshot?.workspaceKey;
  if (!opening || !s.snapshot || !Object.hasOwn(s.snapshot.state.collections, collectionId)) return;
  const d = newEntryOf(s);
  const seq = ++asks;
  if (d && (d.title.trim() || d.busy)) {
    if (d.busy || at === 'sidebar' || d.collectionId === collectionId) return setState({ newEntry: { ...d, at: d.busy ? d.at : at, seq } });
    const cols = s.snapshot.state.collections;
    const other = Object.hasOwn(cols, d.collectionId) ? cols[d.collectionId] : undefined;
    // A new entry begun for another collection is never turned into one of this: it is said, and resumed where it shows.
    if (other)
      toast(
        `The new ${entryNounLower(other)} begun in ${other.settings.name} is still open. Create or cancel it, then add ${withArticle(entryNounLower(cols[collectionId]))}.`,
        'info'
      );
    return setState({ newEntry: { ...d, seq } });
  }
  setState({ newEntry: { opening, collectionId, title: '', at, busy: false, id: ++drafts, seq } });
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
  if (!d || !t || d.busy || creating) return;
  if (getState().postOpening) return void toast(OPENING_NOW, 'info');
  creating = true;
  setState({ newEntry: { ...d, busy: true } });
  // Until the new entry opens, the writer keeps the one before it, which takes nothing typed: what is typed meanwhile
  // (straight on after Enter, or with a click on the writer) goes into a field for the new one's text (#1394).
  const opening = { label: `Opening “${t}”…`, field: `Text for “${t}”` };
  // In the writer, shown now (not the post's preview), for that field to have focus.
  setState({ postOpening: opening, postView: 'write' });
  try {
    await createIn(d, t, opening);
  } finally {
    creating = false;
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
