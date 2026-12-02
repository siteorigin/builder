/**
 * From a section that shows a collection to Content, and back (#3018). A placed section's connected list, a collection
 * loop, and one of their items picked on the canvas open the collection's list in Content, its new-entry form, or the
 * entry an item shows in the writer, each guarded as the command menu's way there (actions openInContent): the entry
 * open in the writer saves everything it holds first, and stays when it can't. Content's Back returns to the page or
 * layout the jump began on, selecting the same card while it still shows the same entry, else the section. The entry
 * is only ever changed in Content's writer: nothing here edits one.
 */
import type { ElementRef, NodeTree, ProjectState } from '@shared/types';
import { parentMap } from '@engine/locks';
import { getState, setState, toast, type State } from '../store';
import { OPEN_ENTRY_NOT_SAVED, contentChoiceCount, noteContentChoice, openInContent, revealSection, selectPage } from './actions';
import { entryNounLower, isReadOnlyCollection } from './content';
import { entryAt, type ContentReturn, type EntryAt } from './entry-source';
import { refExists, treeFor } from './model';
import { flushOpenPost, saveOpenPost } from './post-draft';
import { guestHeld, isRemoteShell, remoteLeftTabs, shellRole } from './remote-session';
import { sampleEntries } from './template-view';
import { activeWorkspace } from './workspace';

/**
 * Whether the editor offers the ways from a section to Content: over this computer's own project, and to a live
 * session's guest whose role has Content (a collaborator, a copy editor). A viewer, who has no Content, has none.
 */
export const contentJumpsOffered = (s: Pick<State, 'remote' | 'snapshot'>): boolean => !isRemoteShell(s) || remoteLeftTabs(shellRole(s)).has('posts');

/** Whether it offers a new entry of `collection` from there: never one synced from a source, nor while a guest is held. */
export const entryAddOffered = (s: Pick<State, 'remote' | 'snapshot'>, collection: Parameters<typeof isReadOnlyCollection>[0]): boolean => !!collection && contentJumpsOffered(s) && !isReadOnlyCollection(collection) && !guestHeld(s);

/** An entry's title as a jump names it ("Edit Hannah Wells"): its own, or "Untitled team member" while it has none. */
export const entryTitle = (at: Pick<EntryAt, 'collection' | 'entry'>): string => (typeof at.entry.title === 'string' && at.entry.title.trim()) || `Untitled ${entryNounLower(at.collection)}`;

/** The section an element is in, in its owner's tree: the placement it is part of, or the tree's top-level node above it. */
export function sectionOf(state: ProjectState, ref: ElementRef): ElementRef {
  if (ref.instancePath.length) return { owner: ref.owner, instancePath: [], nodeId: ref.instancePath[0] };
  const tree: NodeTree | undefined = treeFor(state, ref.owner);
  if (!tree) return { owner: ref.owner, instancePath: [], nodeId: ref.nodeId };
  const up = parentMap(tree);
  let id = ref.nodeId;
  const seen = new Set<string>();
  for (let next = up.get(id); next && !seen.has(next); next = up.get(next)) seen.add((id = next));
  return { owner: ref.owner, instancePath: [], nodeId: id };
}

/**
 * Where a jump from `from` begins, for Back: the page shown, or the collection's layout and the entry it is shown on,
 * with the section (and the item, when it began on one) to select there again. Null where there is no page to return
 * to: a component edited everywhere, or the project not open.
 */
export function jumpOrigin(s: State, from: { section: ElementRef; item?: ElementRef }): ContentReturn | null {
  const opening = s.snapshot?.workspaceKey;
  if (!opening || !s.snapshot || s.definitionMode || activeWorkspace(s)) return null;
  const t = s.templateMode;
  const view: ContentReturn['view'] | null = t ? { kind: 'layout', collectionId: t.collectionId, entryId: t.entryId, archive: !!t.archive } : s.pageId ? { kind: 'page', pageId: s.pageId } : null;
  if (!view) return null;
  const at = from.item ? entryAt(s.snapshot.state, from.item, t?.entryId ?? null) : null;
  return { opening, view, section: from.section, ...(from.item && at ? { item: { ref: from.item, entryId: at.entry.id } } : {}) };
}

let requests = 0;

/**
 * Open the collection a section's list or loop shows (`collectionId`, "This collection" already read as the layout's
 * own) in Content's list; with `request`, its new-entry form ready and focused (nothing is made until it is
 * submitted), or its drafts. True when it opened.
 */
export function openSourceCollection(collectionId: string, from: { section: ElementRef; item?: ElementRef }, request?: 'add' | 'drafts'): Promise<boolean> {
  const back = jumpOrigin(getState(), from);
  return openInContent(collectionId, undefined, () => {
    const opening = getState().snapshot?.workspaceKey;
    return { contentReturn: back, contentRequest: request && opening ? { opening, collectionId, kind: request, seq: ++requests } : null };
  });
}

/** Open the entry an item on the page shows in Content's writer, from the section (and the item) it was asked from. */
export function openEntryFrom(at: Pick<EntryAt, 'collection' | 'entry'>, from: { section: ElementRef; item?: ElementRef }): Promise<boolean> {
  const back = jumpOrigin(getState(), from);
  return openInContent(at.collection.settings.id, at.entry.id, () => ({ contentReturn: back, contentRequest: null }));
}

/** What Back selects: the card the jump began on while it still shows the same entry, else the section, else nothing. */
export function returnTarget(state: ProjectState, back: ContentReturn): ElementRef | null {
  const sample = back.view.kind === 'layout' ? back.view.entryId : null;
  if (back.item && refExists(state, back.item.ref) && entryAt(state, back.item.ref, sample)?.entry.id === back.item.entryId) return back.item.ref;
  return refExists(state, back.section) ? back.section : null;
}

/** Back's words: the page's own title, or the layout. Null while there is nowhere to go back to. */
export function backLabel(s: Pick<State, 'contentReturn' | 'snapshot'>): string | null {
  const back = s.contentReturn;
  const state = s.snapshot?.state;
  if (!back || !state || back.opening !== s.snapshot?.workspaceKey) return null;
  if (back.view.kind === 'layout') return Object.hasOwn(state.collections, back.view.collectionId) ? 'Back to the layout' : null;
  return Object.hasOwn(state.pages, back.view.pageId) ? `Back to ${state.pages[back.view.pageId].title}` : null;
}

/**
 * Content's Back (#3018): everything the entry open in the writer holds is saved first, and it stays when something
 * could not be, as the command menu says; a choice made while that save runs (another entry, a collection, another
 * view) wins. Then the page or layout the jump began on shows again, with the card selected and scrolled into view
 * while it still shows the same entry, or else the section. True when it went back.
 */
export async function backFromContent(): Promise<boolean> {
  const s = getState();
  const back = s.contentReturn;
  if (!back || back.opening !== s.snapshot?.workspaceKey) return false;
  noteContentChoice();
  const choice = contentChoiceCount();
  const view = (x: State) => JSON.stringify([x.snapshot?.workspaceKey, x.workspace ?? x.leftTab, x.mode, x.postView, x.post?.collectionId, x.post?.entryId, x.contentCollection, x.templateMode]);
  const from = view(s);
  const still = () => view(getState()) === from && contentChoiceCount() === choice && getState().contentReturn === back && !getState().modal && !getState().postOpening;
  const saved = (await saveOpenPost()) && (await flushOpenPost());
  if (!still()) return false;
  if (!saved) {
    toast(OPEN_ENTRY_NOT_SAVED, 'error');
    return false;
  }
  const state = getState().snapshot?.state;
  if (!state) return false;
  const v = back.view;
  if (v.kind === 'page' ? !Object.hasOwn(state.pages, v.pageId) : !Object.hasOwn(state.collections, v.collectionId)) {
    setState({ contentReturn: null });
    toast(v.kind === 'page' ? 'That page is no longer in the site.' : 'That collection is no longer in the site.', 'info');
    return false;
  }
  const target = returnTarget(state, back);
  if (v.kind === 'page') {
    // Opening the page puts the writer away (selectPage); the target is scrolled to even when it is selected already.
    if (target) revealSection(v.pageId, target);
    else selectPage(v.pageId, null);
    return true;
  }
  // The layout stays open under Content: leaving Content shows it again, on the entry it was shown on.
  setState({ leftTab: 'layers' });
  const t = getState().templateMode;
  if (!t || t.collectionId !== v.collectionId || !!t.archive !== v.archive) {
    const entryId = v.archive ? null : v.entryId && sampleEntries(state, v.collectionId).some((e) => e.id === v.entryId) ? v.entryId : (sampleEntries(state, v.collectionId)[0]?.id ?? null);
    setState({ templateMode: { collectionId: v.collectionId, entryId, ...(v.archive ? { archive: true } : {}) }, definitionMode: null, previewReturn: null });
  }
  setState({ mode: 'edit', selection: target, rightTab: 'inspect', dockOpen: true, showSelection: getState().showSelection + 1 });
  return true;
}
