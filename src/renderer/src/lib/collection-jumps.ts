/**
 * From a section that shows a collection to Content, and back (#3018). A placed section's connected list, a collection
 * loop, and one of their items picked on the canvas open the collection's list in Content, its new-entry form, or the
 * entry an item shows in the writer, each guarded as the command menu's way there (actions openInContent): the entry
 * open in the writer saves everything it holds first, and stays when it can't. Content's Back returns to the page or
 * layout the jump began on, selecting the same card while it still shows the same entry, else the section. The entry
 * is only ever changed in Content's writer: nothing here edits one.
 */
import type { ElementRef, ProjectState } from '@shared/types';
import { hasArchivePages, inSentence } from '@shared/collections';
import { entryFieldLabel } from '@shared/entry-fields';
import { possessive } from './sources';
import { getState, latestOwnRevision, setState, shownAt, toast, type State } from '../store';
import { OPEN_ENTRY_NOT_SAVED, contentChoiceCount, noteContentChoice, openInContent, revealSection, selectPage } from './actions';
import { entryNounLower, isReadOnlyCollection } from '@shared/content';
import { returnTarget, sectionOf, shownEntryAt, type ContentRequest, type ContentReturn, type EntryAt } from './entry-source';
import { flushOpenPost, saveOpenPost } from './post-draft';
import { newEntryAsk } from './new-entry';
import { guestHeld, isRemoteShell, remoteLeftTabs, shellRole } from './remote-session';
import { sourceOfCollection } from '@shared/sources';
import { sampleEntries } from '@shared/template-view';
import { activeWorkspace } from './workspace';

/**
 * Whether the editor offers the ways from a section to Content: over this computer's own project, and to a live
 * session's guest whose role has Content (a collaborator, a copy editor). A viewer, who has no Content, has none.
 */
export const contentJumpsOffered = (s: Pick<State, 'remote' | 'snapshot'>): boolean =>
  !isRemoteShell(s) || remoteLeftTabs(shellRole(s)).has('posts');

/**
 * Whether it offers a new entry of `collection` from there: never one synced from a source, nor one connected to a
 * source whose first sync brings its entries in (#3187), nor while a guest is held.
 */
export const entryAddOffered = (s: Pick<State, 'remote' | 'snapshot'>, collection: Parameters<typeof isReadOnlyCollection>[0]): boolean =>
  !!collection &&
  contentJumpsOffered(s) &&
  !isReadOnlyCollection(collection) &&
  !(s.snapshot && sourceOfCollection(s.snapshot.state, collection.settings.id)) &&
  !guestHeld(s);

/** An entry's title as a jump names it ("Edit Hannah Wells"): its own, or "Untitled team member" while it has none. */
export const entryTitle = (at: Pick<EntryAt, 'collection' | 'entry'>): string =>
  (typeof at.entry.title === 'string' && at.entry.title.trim()) || `Untitled ${entryNounLower(at.collection)}`;

export { returnTarget, sectionOf };

/**
 * Where a jump from `from` begins, for Back: the page shown, or the collection's layout and the entry it is shown on,
 * with the section (and the item, when it began on one) to select there again. Null where there is no page to return
 * to: a component edited everywhere, or the project not open.
 */
export function jumpOrigin(s: State, from: { section: ElementRef; item?: ElementRef }): ContentReturn | null {
  const opening = s.snapshot?.workspaceKey;
  if (!opening || !s.snapshot || s.definitionMode || activeWorkspace(s)) return null;
  const t = s.templateMode;
  const view: ContentReturn['view'] | null = t
    ? { kind: 'layout', collectionId: t.collectionId, entryId: t.entryId, archive: !!t.archive }
    : s.pageId
      ? { kind: 'page', pageId: s.pageId }
      : null;
  if (!view) return null;
  // Asked from a page or layout no longer shown (a note left up while another was opened): nowhere to go back to.
  const o = from.section.owner;
  if (o.kind === 'page' && (view.kind !== 'page' || o.id !== view.pageId)) return null;
  if (
    (o.kind === 'template' || o.kind === 'archive') &&
    (view.kind !== 'layout' || o.id !== view.collectionId || (o.kind === 'archive') !== view.archive)
  )
    return null;
  const at = from.item ? shownEntryAt(s.snapshot.state, from.item, t?.entryId ?? null) : null;
  return { opening, view, section: from.section, ...(from.item && at ? { item: { ref: from.item, entryId: at.entry.id } } : {}) };
}

let requests = 0;

/**
 * Open the collection a section's list or loop shows (`collectionId`, "This collection" already read as the layout's
 * own) in Content's list; with `request`, a new entry begun there, its form ready and focused in that list (nothing is
 * made until it is sent, lib/new-entry), or its drafts or scheduled entries. True when it opened.
 */
export function openSourceCollection(
  collectionId: string,
  from: { section: ElementRef; item?: ElementRef },
  request?: 'add' | ContentRequest['kind']
): Promise<boolean> {
  const back = jumpOrigin(getState(), from);
  return openInContent(collectionId, undefined, () => {
    const opening = getState().snapshot?.workspaceKey;
    return {
      contentReturn: back,
      contentRequest: request && request !== 'add' && opening ? { opening, collectionId, kind: request, seq: ++requests } : null,
      // In the same change as the list it is begun in, so nothing chosen in between takes it elsewhere.
      ...(request === 'add' ? newEntryAsk(getState(), collectionId, 'list') : {})
    };
  });
}

/**
 * Open the entry an item on the page shows in Content's writer, from the section (and the item) it was asked from: at
 * `field` when the item shows that one field of it (shownEntryField, #6933), its control in view and focused.
 */
export async function openEntryFrom(
  at: Pick<EntryAt, 'collection' | 'entry'>,
  from: { section: ElementRef; item?: ElementRef },
  field?: string
): Promise<boolean> {
  const back = jumpOrigin(getState(), from);
  const collectionId = at.collection.settings.id;
  const ok = await openInContent(collectionId, at.entry.id, () => ({ contentReturn: back, contentRequest: null }));
  // Loaded only when asked for: the Inspector's ways there are more than this module needs.
  if (ok && field) (await import('./open-destination')).revealEntryField(collectionId, at.entry.id, field);
  return ok;
}

/**
 * What a way to an entry says (#6933): Edit ‹entry›, or View for one synced from its source, and the field it opens at
 * when it opens at one ("Edit Tune-ups’ featured image").
 */
export function entryJumpLabel(at: Pick<EntryAt, 'collection' | 'entry'>, field?: string | null): string {
  const verb = isReadOnlyCollection(at.collection) ? 'View' : 'Edit';
  const title = entryTitle(at);
  return field ? `${verb} ${possessive(title)} ${inSentence(entryFieldLabel(at.collection, field))}` : `${verb} ${title}`;
}

/**
 * Whether a collection's layout can still be shown, as the editor keeps one open (template-view keepTemplateValid): the
 * collection has it, and for its index layout, an index to show it on. Read on every change while Content shows Back.
 */
function layoutHolds(state: ProjectState, v: Extract<ContentReturn['view'], { kind: 'layout' }>): boolean {
  const settings = Object.hasOwn(state.collections, v.collectionId) ? state.collections[v.collectionId].settings : undefined;
  return !!settings && (v.archive ? !!settings.archiveTemplate && hasArchivePages(settings) : !!settings.template);
}

/** Back's words: the page's own title, or the layout. Null while there is nowhere to go back to. */
export function backLabel(s: Pick<State, 'contentReturn' | 'snapshot'>): string | null {
  const back = s.contentReturn;
  const state = s.snapshot?.state;
  if (!back || !state || back.opening !== s.snapshot?.workspaceKey) return null;
  // The layout itself, which its collection may have let go of since, or no longer have pages to show it on.
  if (back.view.kind === 'layout') return layoutHolds(state, back.view) ? 'Back to the layout' : null;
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
  const view = (x: State) =>
    JSON.stringify([
      x.snapshot?.workspaceKey,
      x.workspace ?? x.leftTab,
      x.mode,
      x.postView,
      x.post?.collectionId,
      x.post?.entryId,
      x.contentCollection,
      x.templateMode
    ]);
  const from = view(s);
  // A dialog opened meanwhile, the editor's or the writer's own (its picture dialog), is in the way, as for every way into Content.
  const still = () =>
    view(getState()) === from &&
    contentChoiceCount() === choice &&
    getState().contentReturn === back &&
    !getState().modal &&
    !getState().postOpening &&
    !document.querySelector('[role="dialog"][aria-modal="true"]');
  const saved = (await saveOpenPost()) && (await flushOpenPost());
  if (!still()) return false;
  if (!saved) {
    toast(OPEN_ENTRY_NOT_SAVED, 'error');
    return false;
  }
  // The save can answer before project:changed removes a card from a filtered list. Look for it in
  // the saved list. If the update never arrives, only the section is safe to select.
  const origin = back.item && !(await shownAt(latestOwnRevision(back.opening), back.opening)) ? { ...back, item: undefined } : back;
  if (!still()) return false;
  const state = getState().snapshot?.state;
  if (!state) return false;
  const v = back.view;
  if (v.kind === 'page' ? !Object.hasOwn(state.pages, v.pageId) : !layoutHolds(state, v)) {
    setState({ contentReturn: null });
    toast(
      v.kind === 'page'
        ? 'That page is no longer in the site.'
        : Object.hasOwn(state.collections, v.collectionId)
          ? 'That layout is no longer in the site.'
          : 'That collection is no longer in the site.',
      'info'
    );
    return false;
  }
  if (v.kind === 'page') {
    const target = returnTarget(state, origin);
    // Opening the page puts the writer away (selectPage); the target is scrolled to even when it is selected already.
    if (target) revealSection(v.pageId, target);
    else selectPage(v.pageId, null);
    return true;
  }
  // The layout stays open under Content: leaving Content shows it again, on the entry it was shown on, or on another
  // when that one has gone meanwhile. The card is looked for as the layout shows on that entry.
  const t = getState().templateMode;
  const kept = !!t && t.collectionId === v.collectionId && !!t.archive === v.archive;
  const samples = sampleEntries(state, v.collectionId);
  const entryId = kept
    ? t!.entryId
    : v.archive
      ? null
      : v.entryId && samples.some((e) => e.id === v.entryId)
        ? v.entryId
        : (samples[0]?.id ?? null);
  const target = returnTarget(state, origin, v.archive ? null : entryId);
  setState({ leftTab: 'layers' });
  if (!kept)
    setState({
      templateMode: { collectionId: v.collectionId, entryId, ...(v.archive ? { archive: true } : {}) },
      definitionMode: null,
      previewReturn: null
    });
  setState({ mode: 'edit', selection: target, rightTab: 'inspect', dockOpen: true, showSelection: getState().showSelection + 1 });
  return true;
}
