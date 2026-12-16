/** Read-only helpers for the AI result card: the status of each check, and where a change's link goes. */
import type { ChatChange, ChatChangeView, ChatCheck, ChatContext, ChatMessage, FieldLocation, LocatedDestination } from '@shared/api';
import { VIEWPORT_PRESETS, VIEWPORT_PRESET_NAMES, type ViewportPreset } from '@shared/styles';
import type { ElementRef, OwnerRef, ProjectState } from '@shared/types';
import { entryNoun, hasArchivePages, hasDetailPages, inSentence, postEntryNoun, withArticle } from '@shared/collections';
import { isLocatedDestination, locate, locateField } from '@engine/locate';
import { styleSection } from '@engine/tokens';
import { buttonStyleIds, hasButtonStyles } from '@shared/button-styles';
import { siteTheme } from '@catalogue/index';
import { hasDarkPalette } from '@shared/color-scheme';
import { refExists, resolveRef } from '@shared/model';
import { pageShowing, partName } from '@shared/page-shell';
import { layoutName, postTitle, requestComponentId, restoredGroup, targetableDesign } from './chatTarget';
import { keepTemplateValid } from '@shared/template-view';
import { collectionPages, indexRowId } from './collection-pages';
import { postAt } from './post-view';
import { canCarryOn, turnState, type TurnHistory } from '@shared/turns';

/** Checks that need attention, read from the wording of results stored before checks carried a status. */
/** Each check's text by status. A result without `checks` ran none (`validation` is their text alone). */
export function checksOf(r: Pick<NonNullable<ChatMessage['result']>, 'checks'>) {
  const checks = Array.isArray(r.checks) ? r.checks : [];
  return {
    issues: checks.filter((c) => c.status === 'issue').map((c) => c.text),
    unverified: checks.filter((c) => c.status === 'unverified').map((c) => c.text),
    passes: checks.filter((c) => c.status === 'pass').map((c) => c.text)
  };
}

/**
 * A finished turn's checks, grouped the way its card shows them (#6772): the part of the request still to do and why the
 * run stopped before it, what needs
 * a look (a problem a check found, then a check that could not run) and the checks that passed.
 */
export function checkGroups(r: Pick<NonNullable<ChatMessage['result']>, 'checks'>) {
  const checks = Array.isArray(r.checks) ? r.checks.filter((c) => !!c && typeof c.text === 'string') : [];
  return {
    left: checks.filter((c) => c.status === 'issue' && c.remaining === true && c.stop !== true),
    stops: checks.filter((c) => c.status === 'issue' && c.remaining === true && c.stop === true),
    attention: [...checks.filter((c) => c.status === 'issue' && c.remaining !== true), ...checks.filter((c) => c.status === 'unverified')],
    passes: checks.filter((c) => c.status === 'pass')
  };
}

/** Where a check measured a page, while the page is still in the site: its title, and the width to show it at. */
export function checkPlace(
  state: ProjectState | undefined,
  c: Pick<ChatCheck, 'pageId' | 'viewport'>
): { pageId: string; title: string; width: number | null; view: string | null } | null {
  if (!state || typeof c.pageId !== 'string' || !Object.hasOwn(state.pages, c.pageId)) return null;
  const preset = typeof c.viewport === 'string' && Object.hasOwn(VIEWPORT_PRESETS, c.viewport) ? (c.viewport as ViewportPreset) : null;
  const px = !preset && typeof c.viewport === 'string' && /^\d{3,4}$/.test(c.viewport) ? Number(c.viewport) : null;
  return {
    pageId: c.pageId,
    title: state.pages[c.pageId].title,
    width: preset ? VIEWPORT_PRESETS[preset] : px,
    view: preset ? `${VIEWPORT_PRESET_NAMES[preset].toLowerCase()} view` : px ? `${px} px` : null
  };
}

/** What a change says, and its technical detail (the raw operations, shown only in Developer mode). */
export function changeText(c: ChatChange): { label: string; operations: string[] } {
  return { label: c.label, operations: c.operations ?? [] };
}

/**
 * Whether a finished turn is an answer and nothing more: it changed nothing, and has nothing unfinished, nothing a check
 * found, no review edition to save, and nothing to recover (`offers`: Continue or Try again). It then reads as a reply rather than a result card, so a
 * card always means the site changed or something needs the author.
 */
export function answerOnly(r: NonNullable<ChatMessage['result']>, offers: boolean): boolean {
  if (r.status !== 'no-changes' || r.incomplete || offers || (Array.isArray(r.changes) && r.changes.length)) return false;
  // A client review edition the turn captured is offered on its card, to be saved (#1984).
  if (typeof r.reviewEdition?.editionId === 'string') return false;
  const { issues, unverified } = checksOf(r);
  return !issues.length && !unverified.length;
}

/** A layout owner: a collection's entry layout or its index layout. */
const isLayout = (o: OwnerRef | undefined): o is OwnerRef & { kind: 'template' | 'archive' } =>
  o?.kind === 'template' || o?.kind === 'archive';

/**
 * A change can be shown when it names a page, an element of the shared header or footer, a collection's layout, a
 * project component, an entry, a collection, or a view of the site's own (a section of Site styles, Assets, the brief).
 */
export const canOpen = (c: ChatChange) =>
  !!c.view ||
  !!c.pageId ||
  (c.owner?.kind === 'shell' && !!c.nodeId) ||
  isLayout(c.owner) ||
  (c.owner?.kind === 'component' && !!c.definitionId) ||
  !!c.collectionId;

export type ChangeTarget =
  | { error: string }
  /** A page, or the page showing the shared header or footer. */
  | { pageId: string; selection: ElementRef | null; note?: string }
  /** A collection's layout on the canvas, or a component in Component Studio, at the element when it is still there. */
  | { owner: OwnerRef; selection: ElementRef | null; note?: string }
  /** An entry, in the post writer. */
  | { entry: { collectionId: string; entryId: string } }
  /** A collection's entries, listed in Content. */
  | { collectionId: string }
  /** A section of Site styles (at a style), Assets (at a file), or Site settings' Project group (at a field). */
  | { view: ChatChangeView; note?: string };

/**
 * Where a site-level change is seen now: a style at the section it is edited in today, in the dark palette while the
 * site still has one, and a file while it is still in the library. One gone since opens its section or the library, and
 * says so.
 */
function viewTarget(state: ProjectState, v: ChatChangeView): ChangeTarget {
  if (v.kind === 'assets') {
    if (!v.assetId || Object.hasOwn(state.assets.assets, v.assetId)) return { view: v };
    return { view: { kind: 'assets' }, note: 'That file is no longer in Assets. Showing the library instead.' };
  }
  if (v.kind !== 'siteStyles') return { view: v };
  const notes: string[] = [];
  // A rename opens the author's own style at its name; any other style change, the section it is edited in now.
  const own = v.section === 'tok-custom' && !!v.tokenId && state.tokens.custom.some((t) => t.id === v.tokenId);
  const at = own ? 'tok-custom' : v.tokenId ? styleSection(state, v.tokenId) : null;
  if (v.tokenId && !at) notes.push('That style is no longer in the site. Showing Site styles instead.');
  // Buttons shows only while the theme has button styles: without them, the section is gone too.
  const buttons = buttonStyleIds(siteTheme(state).tokens);
  const section = at ?? (v.section === 'tok-buttons' && !hasButtonStyles(buttons) ? 'tok-basics' : v.section);
  const dark = v.scheme === 'dark' && hasDarkPalette(state.tokens);
  if (v.scheme === 'dark' && !dark) notes.push('The site no longer has a dark palette.');
  const view: ChatChangeView = {
    kind: 'siteStyles',
    section,
    ...(at ? { tokenId: v.tokenId } : {}),
    ...(dark ? { scheme: 'dark' as const } : {})
  };
  return notes.length ? { view, note: notes.join(' ') } : { view };
}

/** The element a change names, when it is still in that tree; else a note that it has gone. */
function elementIn(
  state: ProjectState,
  owner: OwnerRef,
  nodeId: string | undefined,
  where: string
): { selection: ElementRef | null; note?: string } {
  if (!nodeId) return { selection: null };
  const ref: ElementRef = { owner, instancePath: [], nodeId };
  let exists = false;
  try {
    exists = !!resolveRef(state, ref).node;
  } catch {
    exists = false;
  }
  return exists ? { selection: ref } : { selection: null, note: `That element is no longer in ${where}. Showing it instead.` };
}

/**
 * Where showing a change goes: a view of the site's own (see viewTarget), its page (for the shared header or footer, the page on screen when it shows
 * it, or else the first page that does), a collection's layout or a project component (at the element when it is
 * still there), an entry, or a collection's list. Null when there is nothing to show. Each is checked against the
 * site as it is now: one gone since is said, and never swapped for another.
 */
export function changeTarget(state: ProjectState, currentPageId: string | null, c: ChatChange): ChangeTarget | null {
  if (c.view) return viewTarget(state, c.view);
  const collections = state.collections ?? {};
  const collection = (id: string) => (Object.hasOwn(collections, id) ? collections[id] : undefined);
  if (!c.pageId && isLayout(c.owner)) {
    const owner = { kind: c.owner.kind, id: c.owner.id };
    const settings = collection(owner.id)?.settings;
    const name = `the “${settings?.name ?? owner.id}” ${owner.kind === 'archive' ? 'index layout' : 'entry layout'}`;
    // A layout shows only while its collection has pages to show it on: an index for the index layout (see
    // showArchiveLayout), entry pages for the entry layout (as Content's Edit layout).
    const there =
      !!settings &&
      (owner.kind === 'template'
        ? !!settings.template && hasDetailPages(settings)
        : !!settings.archiveTemplate && hasArchivePages(settings));
    if (!there)
      return {
        error: settings ? `${name[0].toUpperCase()}${name.slice(1)} is no longer in the site.` : 'That collection is no longer in the site.'
      };
    return { owner, ...elementIn(state, owner, c.nodeId, name) };
  }
  if (!c.pageId && c.owner?.kind === 'component' && c.definitionId) {
    const def = Object.hasOwn(state.components, c.definitionId) ? state.components[c.definitionId] : undefined;
    if (!def || def.owner !== 'project') return { error: 'That component can no longer be opened in Component Studio.' };
    const owner = { kind: 'component' as const, id: c.definitionId };
    return { owner, ...elementIn(state, owner, c.nodeId, `the “${def.name}” component`) };
  }
  if (!c.pageId && !c.owner && c.collectionId) {
    if (!collection(c.collectionId)) return { error: 'That collection is no longer in the site.' };
    if (!c.entryId) return { collectionId: c.collectionId };
    if (!postAt(state, { collectionId: c.collectionId, entryId: c.entryId })) return { error: 'That entry is no longer in the site.' };
    return { entry: { collectionId: c.collectionId, entryId: c.entryId } };
  }
  const owner = c.pageId ? { kind: 'page' as const, id: c.pageId } : c.owner?.kind === 'shell' ? c.owner : null;
  if (!owner) return null;
  const pageId =
    owner.kind === 'page'
      ? state.pages[owner.id]
        ? owner.id
        : undefined
      : pageShowing(state, owner.id, currentPageId, c.nodeId || undefined);
  if (!pageId) return { error: owner.kind === 'page' ? 'That page is no longer in the site.' : `No page shows ${partName(owner.id)}.` };
  if (!c.nodeId) return { pageId, selection: null };
  const ref: ElementRef = { owner, instancePath: [], nodeId: c.nodeId };
  let exists = false;
  try {
    exists = !!resolveRef(state, ref).node;
  } catch {
    exists = false;
  }
  if (exists) return { pageId, selection: ref };
  return {
    pageId,
    selection: null,
    note: `That element is no longer on ${owner.kind === 'page' ? state.pages[pageId].title : `the shared ${owner.id}`}. Showing the page instead.`
  };
}

/** The located places of a result read back from disk: anything malformed is left out, never shown broken. */
export function storedLocations(list: unknown): FieldLocation[] {
  if (!Array.isArray(list)) return [];
  return list.filter((l): l is FieldLocation => {
    if (!l || typeof l !== 'object') return false;
    const x = l as Partial<FieldLocation>;
    return isLocatedDestination(x.destination) && Array.isArray(x.path) && x.path.length > 0 && x.path.every((p) => typeof p === 'string');
  });
}

/**
 * Where a located place's button goes, worked out now: a component and list item are found by their IDs wherever
 * they have moved, and the field by the same rules the answer named it with; a page's, an entry's or a site's setting
 * is checked to still be there. A place that has gone, or is no longer shown, is never swapped for another one that
 * looks like it. A page's or the shared header's or footer's field opens on a page (the one being viewed when it shows
 * it); anything else opens where the editor edits it.
 */
export function locationTarget(
  state: ProjectState,
  currentPageId: string | null,
  l: FieldLocation
): { pageId: string; selection: ElementRef } | { destination: LocatedDestination } | { error: string } {
  const d = l.destination;
  const gone = (message: string) => ({ error: `${l.path.at(-1) ?? 'That field'} can no longer be opened. ${message}` });
  if (d.kind === 'prop' && (d.owner.kind === 'page' || d.owner.kind === 'shell')) {
    const found = locateField(state, d, currentPageId);
    if (!found.ok) return gone(found.message);
    if (found.pageId) return { pageId: found.pageId, selection: { owner: found.owner, instancePath: [], nodeId: d.nodeId } };
  }
  const found = locate(state, d, currentPageId);
  return found.ok ? { destination: d } : gone(found.message);
}

/**
 * The changes a turn made itself, which its Undo takes back and its rollback undoes: never the History step it took for
 * the author (#2012), which stays in History as the author's own Undo or Redo however the turn's changes end.
 */
export function ownChanges(changes: ChatChange[]): ChatChange[] {
  return changes.filter((c) => !c.historyStep);
}

/**
 * The result that offers Continue: the conversation's last message, when it is a request that ended unfinished.
 * An older unfinished card does not, since a newer request has moved on from it, and neither does one that changed
 * the site unless its changes are known to be in it: once undone, there is nothing to carry on from until a Redo.
 */
export function resumableId(messages: ChatMessage[], history?: TurnHistory | null): string | undefined {
  const last = messages.at(-1);
  if (last?.role !== 'assistant' || !last.result?.incomplete || (last.result.status !== 'partial' && last.result.status !== 'no-changes'))
    return undefined;
  return canCarryOn(turnState(last, history)) ? last.id : undefined;
}

/**
 * What a card says about where its turn's change stands, beyond its heading, when that changes what can be done
 * with it: a turn undone once by an earlier version, or an unfinished one that can no longer be continued.
 */
export function standingNote(
  m: Pick<ChatMessage, 'runId' | 'result' | 'text'>,
  history: TurnHistory | null | undefined,
  last = true
): string | undefined {
  const turn = turnState(m, history);
  if (!turn) return undefined;
  const unfinished = !!turn.result.incomplete && turn.result.canUndo && !canCarryOn(turn);
  // Only the conversation's last turn is ever continued: an earlier one gets no word on continuing.
  const again = last ? ' This request can no longer be continued: send it again to start over.' : '';
  if (!unfinished) return undefined;
  if (turn.standing === 'undone') {
    if (!last) return undefined;
    // Taken back on its own by a later step (issue 164): undoing that step puts them back.
    if (history?.entries.some((e) => e.applied && e.revertsRunId === m.runId))
      return 'These changes were reverted, so this request can only be continued once that revert is undone.';
    const redoable = !!history?.entries.some((e) => e.runId === m.runId && !e.applied);
    return redoable
      ? 'These changes were undone, so this request can only be continued once they are redone.'
      : `These changes were undone.${again}`;
  }
  // Some of them undone on their own (#4549): undoing that step puts them back.
  if (turn.partlyUndone)
    return last ? 'Some of these changes were undone, so this request can only be continued once they are back.' : undefined;
  // Its changes may or may not still be there: each is opened to see, before any of it is asked for again (#6772).
  return last
    ? 'History no longer holds these changes, so you can’t undo them or continue this request here. Check which are still in the site before asking for the rest.'
    : 'History no longer holds these changes, so they can’t be undone from here.';
}

/**
 * The turn whose Undo all is History's own Undo: the one whose step is the newest applied in History, whichever way History got
 * there. History undoes in order, so any later edit, manual or AI, takes it away, and a Redo from the toolbar or
 * History that reapplies the turn brings it back (issue 276).
 */
export function undoableId(messages: ChatMessage[], history: (TurnHistory & { canUndo: boolean }) | null | undefined): string | undefined {
  if (!history?.canUndo) return undefined;
  const top = [...history.entries].reverse().find((e) => e.applied)?.runId;
  return top ? messages.find((m) => m.role === 'assistant' && m.runId === top && !!m.result?.canUndo)?.id : undefined;
}

/**
 * The History step an AI turn's card offers to review there (issue 164): the turn's own step, while History still
 * holds it, on every card whose Undo all is not History's own Undo. A turn that changed nothing has none.
 */
export function reviewEntryId(
  m: Pick<ChatMessage, 'role' | 'runId' | 'result' | 'text'>,
  history: { entries: ReadonlyArray<{ id: string; runId?: string }> } | null | undefined,
  undoable: boolean
): string | undefined {
  if (undoable || m.role !== 'assistant' || !m.runId || !m.result?.canUndo) return undefined;
  return history?.entries.find((e) => e.runId === m.runId)?.id;
}

/**
 * Whether an AI turn that could be undone has lost its way back: History let its step go (aged out past its limit) with
 * the change still in the site, as it noted when it did. Read only from that note, so a History not loaded yet, or one
 * that never had the step, is never mistaken for it.
 */
export function undoDropped(m: Pick<ChatMessage, 'runId' | 'result'>, history: TurnHistory | null | undefined): boolean {
  const runId = m.runId;
  if (!runId || !m.result?.canUndo || !history?.droppedRuns || !Object.hasOwn(history.droppedRuns, runId)) return false;
  const dropped = history.droppedRuns[runId];
  return (dropped === 'applied' || dropped === 'partly') && !history.entries.some((e) => e.runId === runId);
}

/**
 * The History step whose components a result card pictures before and after its turn (#3477): the turn's own AI step,
 * when it changed components in place. Whether its Undo all is History's own Undo or it offers Review in history changes nothing.
 */
export function picturedEntryId(
  m: Pick<ChatMessage, 'role' | 'runId'>,
  history: { entries: ReadonlyArray<{ id: string; source: string; runId?: string; components?: number }> } | null | undefined
): string | undefined {
  if (m.role !== 'assistant' || !m.runId) return undefined;
  return history?.entries.find((e) => e.source === 'ai' && e.runId === m.runId && !!e.components)?.id;
}

/**
 * What Undo does on the latest card once later changes came after its turn, which it is in the site with: it keeps
 * them (#4549), as Review in history beside it shows, so Undo all is no longer History's own Undo (issue 164).
 */
export function reviewNote(
  m: Pick<ChatMessage, 'runId' | 'result' | 'text'>,
  history: TurnHistory | null | undefined,
  latest: boolean,
  reviewable: boolean
): string | undefined {
  if (!latest || !reviewable || turnState(m, history)?.standing !== 'applied') return undefined;
  return 'Changes were made after this turn. Undoing its changes here keeps those later ones where they don’t depend on it: review it in History to see what undoing it would take back.';
}

/**
 * The result that offers Try again: the conversation's last message, when its request failed because of the AI
 * setup (the server, the model or the key), or because the provider could not take it (offline, overloaded, rate
 * limiting: #3974), rather than anything in the request, so it can be sent again unchanged. Never a collaborator's
 * turn: sent from here it would be the host's request, with what only the host may do.
 */
export function retryableId(messages: ChatMessage[]): string | undefined {
  const last = messages.at(-1);
  return last?.role === 'assistant' && !last.guest && last.result?.status === 'failed' && (!!last.result.repair || !!last.result.resend)
    ? last.id
    : undefined;
}

/**
 * The context a Continue (or a Try again) is sent with: that of the request it continues, checked against the
 * project as it is now. When its page or selected element has gone, nothing is guessed (another page, or a
 * selection dropped so the request reaches the whole site): the user chooses where to carry on and does `next`.
 */
export function continueContext(
  user: ChatMessage | undefined,
  state: ProjectState,
  next = 'send "Continue"'
): { ctx: ChatContext } | { error: string } {
  const choose = `Choose what to change, then ${next}.`;
  if (user?.role !== 'user') return { error: choose };
  const ctx = user.context;
  // Every request is sent with its context: one without is no request to carry on.
  if (!ctx) return { error: choose };
  // A request about a post carries on with that post, whichever one is open now, while its collection still has it.
  let repairedPost: ChatContext['post'] | undefined;
  if (ctx.post !== undefined) {
    const post = ctx.post as unknown as Record<string, unknown> | null;
    const ok =
      !!post &&
      typeof post === 'object' &&
      typeof post.collectionId === 'string' &&
      typeof post.entryId === 'string' &&
      typeof post.title === 'string';
    if (!ok || !postAt(state, { collectionId: post.collectionId as string, entryId: post.entryId as string })) {
      const noun = inSentence(postEntryNoun(post, state));
      return {
        error: `${ok ? `The ${noun} “${postTitle(post.title)}”` : `That ${noun}`} is no longer in the site. Open ${withArticle(noun)}, then ${next}.`
      };
    }
    // A malformed optional noun on a live entry is repaired from the live collection so resend succeeds.
    if (post.noun !== undefined && typeof post.noun !== 'string') {
      const collectionId = post.collectionId as string;
      const col = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
      repairedPost = { collectionId, entryId: post.entryId as string, title: post.title as string, noun: entryNoun(col) };
    }
  }
  // So does a request about a collection's layout, while the collection still has it (#679).
  if (ctx.template !== undefined) {
    const t = ctx.template as unknown as Record<string, unknown> | null;
    const ok = !!t && typeof t === 'object' && typeof t.collectionId === 'string' && typeof t.name === 'string';
    // The same check as trying it again: an index layout counts while the collection has an index to show it on.
    const there =
      ok &&
      !!keepTemplateValid(state, {
        collectionId: t.collectionId as string,
        entryId: typeof t.entryId === 'string' ? t.entryId : null,
        ...(t.archive === true ? { archive: true as const } : {})
      });
    if (!there)
      return { error: `${ok ? `The ${layoutName(t)}` : 'That layout'} is no longer in the site. Open a layout or page, then ${next}.` };
  }
  if (ctx.listing !== undefined && (!ctx.listing || !collectionPages(state).has(indexRowId(ctx.listing.collectionId))))
    return { error: `That collection page is no longer in the site. Choose a page, then ${next}.` };
  const pageOk = !!ctx.pageId && Object.hasOwn(state.pages, ctx.pageId);
  // A request about a component edited everywhere carries on with that component, wherever it was shown.
  let page: Pick<ChatContext, 'pageId' | 'pageTitle'> | null = null;
  const componentId = requestComponentId(ctx);
  // The page under the writer, or behind a layout or the SEO view (#1962), was never what a post's, layout's or SEO
  // view's request was about, so another one does as well.
  if (ctx.post !== undefined || ctx.template !== undefined || ctx.seo !== undefined || ctx.listing !== undefined) {
    if (!pageOk) page = { pageId: state.site.homePageId, pageTitle: state.pages[state.site.homePageId]?.title ?? '' };
  } else if (componentId) {
    if (!targetableDesign(state, componentId))
      return { error: `${ctx.component?.name || ctx.selectionLabel || 'That component'} is no longer in the site. ${choose}` };
    // The page only showed it, so another one does as well.
    if (!pageOk) page = { pageId: state.site.homePageId, pageTitle: state.pages[state.site.homePageId]?.title ?? '' };
  } else if (!pageOk) return { error: `${ctx.pageTitle || 'That page'} is no longer in the site. ${choose}` };
  if (ctx.selection) {
    let found = false;
    try {
      // Its part and list item too: Continue never sends a request about a card that has gone.
      found = refExists(state, ctx.selection);
    } catch {
      found = false;
    }
    if (!found) return { error: `${ctx.selectionLabel ?? 'The selected element'} is no longer in the site. ${choose}` };
  }
  // So are the layers selected together with it (#2064): never carried on about only those still there.
  // One moved away from the others is no longer one of them either.
  if (
    ctx.additionalSelections !== undefined &&
    (!ctx.selection ||
      !Array.isArray(ctx.additionalSelections) ||
      ctx.additionalSelections.some((r) => !safeExists(state, r)) ||
      restoredGroup(state, ctx.selection, ctx.additionalSelections) === 'gone')
  )
    return { error: `One of the selected layers is no longer where it was. ${choose}` };
  // The images, documents and fonts the request was about go with it; one removed since cannot.
  const kept = (id: string) =>
    Object.hasOwn(state.assets.assets, id) &&
    (state.assets.assets[id]?.kind === 'image' || state.assets.assets[id]?.kind === 'document' || state.assets.assets[id]?.kind === 'font');
  const gone = (Array.isArray(ctx.assetIds) ? ctx.assetIds : []).filter((id) => typeof id !== 'string' || !kept(id));
  if (gone.length) {
    const ref = user.images?.find((i) => i.assetId === gone[0]);
    if (ref?.kind === 'font') return { error: `The font “${ref.name}” is no longer in Assets. Attach the files you want, then ${next}.` };
    if (ref?.kind === 'document')
      return { error: `The document “${ref.name}” is no longer in Assets. Attach the files you want, then ${next}.` };
    return {
      error: `${ref?.name ? `The image “${ref.name}”` : 'An image attached to that request'} is no longer in Assets. Attach the images you want, then ${next}.`
    };
  }
  return { ctx: { ...structuredClone(ctx), ...page, ...(repairedPost ? { post: repairedPost } : {}) } };
}

const safeExists = (state: ProjectState, ref: ElementRef) => {
  try {
    return refExists(state, ref);
  } catch {
    return false;
  }
};

/** A summary that only repeats its outcome ("Stopped.") says what happened to the site instead. */
export function summaryOf(r: NonNullable<ChatMessage['result']>) {
  // A transcript is read back from disk: a result without its list of changes made none.
  const changed = Array.isArray(r.changes) && r.changes.length > 0;
  if (r.ask && r.status === 'cancelled' && /^stopped\.?$/i.test(r.summary.trim()))
    return 'You stopped this question. It could not change anything.';
  if (r.status === 'cancelled' && /^stopped\.?$/i.test(r.summary.trim()))
    return changed ? 'You stopped this request. Its changes were undone.' : 'You stopped this request before it changed anything.';
  // A failed edit that changed nothing says so, unless its own words already do.
  if (r.status === 'failed' && !r.ask && !changed && !saysUnchanged(r.summary)) {
    const words = r.summary.trim();
    const unchanged = 'Nothing on your site was changed.';
    // Before words that hold a code fence, closed or not, so the code cannot take it in.
    if (/```|~~~/.test(words)) return `${unchanged}\n\n${words}`;
    return `${words} ${unchanged}`;
  }
  return r.summary;
}

/** Whether a summary already says the site was left alone, in any of the wordings the run or the chat uses. */
export function saysUnchanged(summary: string): boolean {
  return /restored|unchanged|not changed|no changes|nothing (?:in|on) (?:the|your) (?:site|project)(?: was| has been) changed|nothing (?:was|has been) changed/i.test(
    summary
  );
}
