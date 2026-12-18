/**
 * What the AI composer's next message is about. On a page: the selected element, that page, or the whole site from
 * it, as the author chose. While a component is edited everywhere: that component's whole design, or one of its own
 * nodes, never the page the canvas happens to show it on. While a post is open in the Posts workspace: that post, never
 * the page under the writer. While a collection's layout is open on the canvas: that layout, never the page behind it.
 * The chips show it and the message is sent with it, from one place.
 */
import type { ChatScreenshot } from '@shared/chat-screenshots';
import {
  CHAT_EDIT_SCOPES,
  type ChatContext,
  type ChatCopiedComponent,
  type ChatDraftTarget,
  type ChatEditScope,
  type ChatMention,
  type ChatMessage,
  type ChatSeoView,
  type ChatTextFile
} from '@shared/api';
import { entryNoun, inSentence, postEntryNoun } from '@shared/collections';
import { refKey, type ElementRef, type ProjectState } from '@shared/types';
import { inDefinition, placementsOn, refExists, refLabel, studioRef, withoutSlot } from '@shared/model';
import type { DefinitionMode } from '@shared/studio';
import { NEW_STUDIO } from '@shared/studio-view';
import { postAt, type PostRef } from './post-view';
import { previewPlace } from './preview-place';
import { collectionPages, indexRowId } from './collection-pages';
import { keepTemplateValid, type TemplateMode } from '@shared/template-view';
import type { SeoDocument, SeoViewSubject } from './seo-view';
import { groupOf, type LayerSet } from './layer-set';
import { getTree } from '@engine/tree';
import { placeOn } from './page-place';
import { isUntouchedStarterSite } from '@catalogue/starter-mark';

export interface ComposerScope {
  /** The page the editor shows; while a component is edited everywhere, the page it is shown on. */
  page: { id: string; title: string } | null;
  /** The component edited everywhere, while it is. */
  component: { id: string; name: string } | null;
  /** The element the next message can be limited to, and its label. */
  selection: ElementRef | null;
  selectionLabel: string | null;
  /** The other layers selected together with `selection` in Layers (#2064), in their list's order: the next message
   *  limited to the selection is about all of them. Absent for one element. */
  additionalSelections?: ElementRef[];
  /** The entry open in Content (written or previewed), while it is: the next message is about it alone. */
  post?: { collectionId: string; entryId: string; title: string; noun?: string } | null;
  /**
   * The Posts writer is in front with no post open: no page shows, so nothing on the page out of sight under it is
   * offered. A change goes to the whole site, from the home page (#1424), and a question reads the site.
   */
  empty?: true;
  /**
   * The SEO view is in front with no page or post chosen in it (#1962): its Overview, or an index or archive. As with
   * the writer showing no post, a change goes to the whole site, and the request says what the view showed.
   */
  seo?: ChatSeoView;
  listing?: ChatContext['listing'];
  /** The collection layout open on the canvas, while it is: the next message is about it alone (#679). */
  template?: { collectionId: string; archive?: true; entryId?: string; name: string } | null;
}

/** How a collection layout is named in the composer and the transcript: “Team layout”, “Team index layout”. */
export const layoutName = (t: { name?: unknown; archive?: unknown }) =>
  `${(typeof t.name === 'string' && t.name.trim()) || 'Collection'} ${t.archive ? 'index layout' : 'layout'}`;

/** How a post is named in the composer and the transcript: its title, or what an untitled one is called. */
export const postTitle = (title: unknown) => (typeof title === 'string' && title.trim()) || 'Untitled';

// A request's selection is read back from disk, so a malformed one is no target either.
const resolves = (state: ProjectState, ref: ElementRef) => {
  try {
    return refExists(state, ref);
  } catch {
    return false;
  }
};

/** A component design of this project's own that a request can be about: a theme's original is changed only through
 *  the copy "Edit everywhere" makes. */
export function editableDesign(state: ProjectState, id: unknown) {
  const def = typeof id === 'string' && Object.hasOwn(state.components, id) ? state.components[id] : undefined;
  return def?.kind === 'managed' && def.owner === 'project' && def.tree ? def : null;
}

/** A code component of this project's own, which the AI edits through its source as a whole (#1410): open in
 *  Component Studio, a request is about it, never the page behind the studio. */
export function codeDesign(state: ProjectState, id: unknown) {
  const def = typeof id === 'string' && Object.hasOwn(state.components, id) ? state.components[id] : undefined;
  return def?.kind === 'code' && def.owner === 'project' ? def : null;
}

/** A component a request can be about: a managed design of the project's own, or a project code component. */
export const targetableDesign = (state: ProjectState, id: unknown) => editableDesign(state, id) ?? codeDesign(state, id);

/** The component a saved request was about: named, or (saved before requests named it) owning its selection. */
export function requestComponentId(ctx: ChatContext | undefined): string | null {
  const named = ctx?.component?.id;
  if (typeof named === 'string') return named;
  return ctx?.selection?.owner?.kind === 'component' ? ctx.selection.owner.id : null;
}

/**
 * `post`: the post the Posts workspace shows (lib/posts postShown), which the next message is about while it is there.
 * `seo`: the SEO view's Overview or archive, while the view is in front with no page or post chosen (#1962).
 */
/**
 * The layers selected together with `selection` (#2064), as the editor has them (lib/actions liveGroup): their IDs in
 * their list's order, the selection's among them, and how they are named together ("Gallery and Testimonials",
 * "3 sections").
 */
export interface SelectedGroup {
  ids: string[];
  label: string;
}

/** The selection and the layers selected together with it, when `group` still stands for them: whole layers of the selection's tree, all still there. */
function withGroup(
  state: ProjectState,
  selection: ElementRef,
  group: SelectedGroup | null | undefined
): Pick<ComposerScope, 'selectionLabel' | 'additionalSelections'> | null {
  if (
    !group ||
    group.ids.length < 2 ||
    selection.instancePath.length ||
    selection.partId !== undefined ||
    selection.itemPath !== undefined ||
    !group.ids.includes(selection.nodeId)
  )
    return null;
  const others = group.ids
    .filter((id) => id !== selection.nodeId)
    .map((nodeId): ElementRef => ({ owner: { ...selection.owner }, instancePath: [], nodeId }));
  return others.every((r) => resolves(state, r)) ? { selectionLabel: group.label, additionalSelections: others } : null;
}

/** Every element a request limited to its selection is about: the selection, then the layers selected together with it (#2064). */
export const selectedRefs = (
  ctx: Pick<ChatContext, 'selection' | 'additionalSelections'> | Pick<ComposerScope, 'selection' | 'additionalSelections'>
): ElementRef[] => (ctx.selection ? [ctx.selection, ...(ctx.additionalSelections ?? [])] : []);

function draftKey(owner: string | undefined, choice: ChatEditScope | 'wide', refs: ElementRef[] = []) {
  return JSON.stringify([owner, choice, ...refs.map((ref) => [refKey(ref), ref.partId])]);
}

/** Identify what Edit reaches even if the page is renamed or two different elements have the same label. */
export function draftTarget(scope: ComposerScope, choice: ChatEditScope | 'wide', chip: string): ChatDraftTarget {
  const specific = targetKey(scope);
  const page = !specific && scope.page;
  const selected = choice === 'selection' ? selectedRefs(scope) : [];
  const key = draftKey(specific ?? scope.page?.id, choice, selected);
  let label = chip;
  if (selected[0]?.owner.kind === 'shell') label = `${chip} across pages`;
  else if (page && selected.length) label = `${chip} on “${page.title}”`;
  else if (page && choice === 'site') label = `${chip} from “${page.title}”`;
  else if (scope.component && selected.length) label = `${chip} in ${scope.component.name}`;
  // Returning to a single page or element is safe to offer. Never persist a whole-site grant or
  // replace several layers or a repeated item with just one of their containing elements.
  if (!page || choice === 'site' || choice === 'wide' || selected.length > 1 || selected[0]?.itemPath?.length) return { key, label };
  return { key, label, pageId: page.id, ...(selected.length ? { selection: selected[0] } : {}) };
}

/** A saved reference only gives a way back if this design still shows the same page and element. */
export function canReturnToDraftTarget(state: ProjectState, target: ChatDraftTarget): boolean {
  const { pageId, selection } = target;
  if (!pageId || !Object.hasOwn(state.pages, pageId)) return false;
  return selection
    ? target.key === draftKey(pageId, 'selection', [selection]) && !!placeOn(state, { [pageId]: selection }, pageId)
    : target.key === draftKey(pageId, 'page');
}

export function composerScope(
  state: ProjectState,
  view: {
    pageId: string | null;
    selection: ElementRef | null;
    group?: SelectedGroup | null;
    definitionMode: DefinitionMode;
    post?: PostRef | null;
    writer?: boolean;
    seo?: ChatSeoView | null;
    previewAt?: string | null;
    template?: TemplateMode | null;
  }
): ComposerScope {
  const p = view.pageId && Object.hasOwn(state.pages, view.pageId) ? state.pages[view.pageId] : null;
  const page = p ? { id: p.id, title: p.title } : null;
  // The writer covers the canvas: a selection or design behind it is never what the message is about.
  const entry = postAt(state, view.post);
  if (entry && view.post) {
    const noun = entryNoun(state.collections[view.post.collectionId]);
    return {
      page,
      component: null,
      selection: null,
      selectionLabel: null,
      post: { collectionId: view.post.collectionId, entryId: view.post.entryId, title: postTitle(entry.title), noun }
    };
  }
  if (view.writer) return { page: null, component: null, selection: null, selectionLabel: null, empty: true };
  // So does the SEO view with no page or post chosen: nothing on the page out of sight under it is the target.
  if (view.seo) return { page: null, component: null, selection: null, selectionLabel: null, empty: true, seo: structuredClone(view.seo) };
  // The listing, like the same archive in SEO, has no page document. A custom design can be targeted on its own.
  if (view.previewAt) {
    const place = previewPlace(state, view.previewAt);
    if (place.kind === 'index') {
      const { collectionId } = place;
      const { name, archiveTemplate } = state.collections[collectionId].settings;
      const base = { page: null, component: null, selection: null, selectionLabel: null };
      return archiveTemplate
        ? { ...base, template: { collectionId, name, archive: true } }
        : { ...base, empty: true, listing: { collectionId, name } };
    }
  }
  // A code component is edited as a whole, through its source: it has no nodes of its own to select (#1410).
  const code = codeDesign(state, view.definitionMode?.definitionId);
  if (code) return { page, component: { id: code.id, name: code.name }, selection: null, selectionLabel: null };
  const def = editableDesign(state, view.definitionMode?.definitionId);
  if (def) {
    // Only the design's own nodes: anything else (a pick the canvas has yet to convert) is not offered. In Component
    // Studio its root node is the component itself, which the studio selects on entry: the request is about all of the
    // component, and only a node inside it narrows it (#1980).
    const root = !!view.definitionMode?.studio && !view.selection?.instancePath.length && view.selection?.nodeId === def.tree?.rootIds[0];
    const selection =
      view.selection && !root && inDefinition(view.selection, def.id) && resolves(state, view.selection) ? view.selection : null;
    // Layers of the design selected together: the next message may be about all of them (#2064).
    const together = selection && selection.owner.kind === 'component' ? withGroup(state, selection, view.group) : null;
    return {
      page,
      component: { id: def.id, name: def.name },
      selection,
      selectionLabel: selection ? refLabel(state, selection) : null,
      ...together
    };
  }
  // A collection's layout open on the canvas covers the page behind it: the layout is what the message is about.
  const layout = keepTemplateValid(state, view.template ?? null);
  if (layout) {
    const c = state.collections[layout.collectionId];
    return {
      page,
      component: null,
      selection: null,
      selectionLabel: null,
      template: {
        collectionId: layout.collectionId,
        ...(layout.archive ? { archive: true as const } : {}),
        ...(layout.entryId ? { entryId: layout.entryId } : {}),
        name: c.settings.name
      }
    };
  }
  // A selection that names something gone (until the editor lets it go) is never offered, nor sent. A slot picked on the
  // canvas is about its placement, which the AI may change as a whole: it is offered and named as that placement.
  const picked = view.selection && withoutSlot(view.selection);
  const selection = picked && resolves(state, picked) ? picked : null;
  // Sections or layers of the page selected together in Layers: the next message may be about all of them (#2064).
  const together = selection && selection.owner.kind === 'page' ? withGroup(state, selection, view.group) : null;
  return { page, component: null, selection, selectionLabel: selection ? refLabel(state, selection) : null, ...together };
}

/**
 * How far the next message goes, from the composer's choice: the selected element only while one is selected. With
 * nothing selected, the choice to keep to a selection keeps to the page, so an edit starts there by default. With the
 * writer showing no post, no page or element is in sight, so an edit reaches the whole site (#1424).
 */
export function editScope(scope: Pick<ComposerScope, 'selection' | 'empty'>, chosen: ChatEditScope): ChatEditScope {
  if (scope.empty) return 'site';
  return chosen === 'selection' && !scope.selection ? 'page' : chosen;
}

/**
 * The composer's choice in a conversation where the author has allowed the AI to change the whole site (#1412): an
 * edit on a page with nothing selected starts from the whole site there, instead of asking again on every request
 * that reaches past the page. So does one with the selection that stood when it was allowed (`setAside`, #2787).
 * Another element selected, or the selection or the page chosen by hand, still narrows it; a post, a layout or a
 * component edited everywhere keeps its own target.
 */
export function grantedScope(
  scope: Pick<ComposerScope, 'page' | 'selection' | 'component' | 'post' | 'template' | 'empty'>,
  chosen: ChatEditScope,
  wholeSite: boolean,
  setAside = false
): ChatEditScope {
  if (!wholeSite || !scope.page || scope.component || scope.post || scope.template || scope.empty) return chosen;
  return chosen === 'selection' && (!scope.selection || setAside) ? 'site' : chosen;
}

const untouchedSites = new WeakMap<ProjectState, boolean>();
/**
 * Whether the site is still exactly as its starter (or a blank one) made it (#3842), worked out once for each state of
 * the project: nothing has been edited yet, so the first request has nothing of the author's to protect.
 */
export function untouchedSite(state: ProjectState): boolean {
  let known = untouchedSites.get(state);
  if (known === undefined) untouchedSites.set(state, (known = isUntouchedStarterSite(state)));
  return known;
}

/**
 * Whether the next edit starts from the whole site because the site is still as its starter made it (#3842): an edit
 * with nothing selected, no grant already deciding it, and not about a page chosen in the SEO view. Studio One, chosen
 * for the chat, starts on the page instead, with one small edit to it (#6981). Reads the site whole only when the rest
 * holds.
 */
export function startsSiteWide(
  state: ProjectState,
  at: { ask: boolean; studioOne: boolean; granted: boolean; seoView: boolean; chosen: ChatEditScope; selected: boolean }
): boolean {
  return !at.ask && !at.studioOne && !at.granted && !at.seoView && at.chosen === 'selection' && !at.selected && untouchedSite(state);
}

/**
 * The composer's choice on a site still as its starter made it (#3842): an edit on a page with nothing selected starts
 * from the whole site, as if the author had allowed it (#1412), so a first request to make the starter into their own
 * site never stops to ask. Something selected, or This page chosen by hand, still narrows it, and an edited site starts
 * from the page as before.
 */
export function starterScope(
  scope: Pick<ComposerScope, 'page' | 'selection' | 'component' | 'post' | 'template' | 'empty'>,
  chosen: ChatEditScope,
  untouched: boolean
): ChatEditScope {
  return grantedScope(scope, chosen, untouched, false);
}

/**
 * A request carried on (Continue) in a conversation that has allowed the whole site since it was sent: an edit of its
 * page, or of the elements selected on it (#2787), goes on from the whole site, as the composer's next one would
 * (#1412). So does one about a post or a collection layout, which stays what it is about (#1961): the run it carries
 * on may have been allowed to change more. A component edited everywhere, or a question, goes on as it was.
 */
export function withGrant(ctx: ChatContext, wholeSite: boolean): ChatContext {
  if (!wholeSite || ctx.mode === 'ask' || ctx.component || ctx.scope === 'site') return ctx;
  if (ctx.post || ctx.template) return !ctx.selection && ctx.scope === undefined ? { ...ctx, scope: 'site' } : ctx;
  if (ctx.scope === 'page' && !ctx.selection) return { ...ctx, scope: 'site' };
  if (ctx.scope !== 'selection' || !ctx.selection) return ctx;
  // The whole site goes without a selection: what was selected may be gone, changed by the run being carried on.
  const { additionalSelections: _layers, ...rest } = ctx;
  return { ...rest, selection: null, selectionLabel: null, scope: 'site' };
}

/**
 * The open post, collection layout or component design a message is about, by identity (#1961): what the composer's
 * Whole site choice there is kept for (store chatTargetSite). Null on a page or with nothing open. A component's design
 * is one target whatever is selected in it.
 */
export function targetKey(
  t:
    | {
        post?: { collectionId: string; entryId: string } | null;
        template?: { collectionId: string; archive?: true } | null;
        component?: { id: string } | null;
      }
    | null
    | undefined
): string | null {
  if (!t) return null;
  if (t.post) return `post:${t.post.collectionId}/${t.post.entryId}`;
  if (t.template) return `layout:${t.template.archive ? 'archive' : 'template'}:${t.template.collectionId}`;
  if (t.component) return `component:${t.component.id}`;
  return null;
}

/** The context a message is sent with, frozen at send time. `enabled` holds the composer's page switch and its scope choice. */
/** The page on screen, sent when the request names another (its page context left out), for a section it asks to go to (#1406). */
const shown = (scope: ComposerScope, sent: string) => (scope.page && scope.page.id !== sent ? { shownPageId: scope.page.id } : {});

/** The items a message names, as its context carries them: none when it names none. */
const mentionsOf = (mentions: ChatMention[] | undefined) => (mentions?.length ? { mentions: structuredClone(mentions) } : {});
/** The copied component the author attached (#3476), by ID: nothing of the clipboard goes unless it was attached. */
const copiedOf = (copied: ChatCopiedComponent | null | undefined) =>
  copied ? { copiedComponent: { definitionId: copied.definitionId, label: copied.label } } : {};

/** The canvas screenshots the author captured (#4538), what each shows: their pictures stay in the chat folder. */
const shotsOf = (shots: ChatScreenshot[] | undefined) => (shots?.length ? { screenshots: structuredClone(shots) } : {});

export function chatContextFor(
  state: ProjectState,
  scope: ComposerScope,
  opts: {
    enabled: { page: boolean; scope: ChatEditScope };
    viewport: number;
    assetIds?: string[];
    textFiles?: ChatTextFile[];
    screenshots?: ChatScreenshot[];
    mentions?: ChatMention[];
    copiedComponent?: ChatCopiedComponent | null;
    ask?: boolean;
    wide?: boolean;
  }
): ChatContext {
  const home = state.site.homePageId;
  const page = opts.enabled.page ? scope.page : null;
  // Whole site, chosen with a post, a layout or a component's design open (#1961): it still names what is open, which
  // "this" means, and nothing selected in it. A question changes nothing, so it never says so.
  const wide = !!opts.wide && !opts.ask && !!targetKey(scope);
  // A post names itself: no selection or component, and no scope unless the whole site was chosen, so nothing on the
  // page under the writer is its target.
  if (scope.post) {
    const noun =
      typeof scope.post.noun === 'string' && scope.post.noun.trim()
        ? scope.post.noun.trim()
        : Object.hasOwn(state.collections ?? {}, scope.post.collectionId)
          ? entryNoun(state.collections[scope.post.collectionId])
          : undefined;
    return {
      pageId: page ? page.id : home,
      pageTitle: page ? page.title : (state.pages[home]?.title ?? ''),
      selection: null,
      selectionLabel: null,
      post: { ...scope.post, ...(noun ? { noun } : {}) },
      ...(wide ? { scope: 'site' as const } : {}),
      ...shown(scope, page ? page.id : home),
      viewport: opts.viewport,
      ...(opts.assetIds?.length ? { assetIds: [...opts.assetIds] } : {}),
      ...(opts.textFiles?.length ? { textFiles: opts.textFiles.map((f) => ({ ...f })) } : {}),
      ...shotsOf(opts.screenshots),
      ...mentionsOf(opts.mentions),
      ...copiedOf(opts.copiedComponent),
      ...(opts.ask ? { mode: 'ask' as const } : {})
    };
  }
  // A layout names itself too, so the page behind it is never its target.
  if (scope.template)
    return {
      pageId: page ? page.id : home,
      pageTitle: page ? page.title : (state.pages[home]?.title ?? ''),
      selection: null,
      selectionLabel: null,
      template: { ...scope.template },
      ...(wide ? { scope: 'site' as const } : {}),
      ...shown(scope, page ? page.id : home),
      viewport: opts.viewport,
      ...(opts.assetIds?.length ? { assetIds: [...opts.assetIds] } : {}),
      ...(opts.textFiles?.length ? { textFiles: opts.textFiles.map((f) => ({ ...f })) } : {}),
      ...shotsOf(opts.screenshots),
      ...mentionsOf(opts.mentions),
      ...copiedOf(opts.copiedComponent),
      ...(opts.ask ? { mode: 'ask' as const } : {})
    };
  const chosen = editScope(scope, opts.enabled.scope);
  const selection = !wide && chosen === 'selection' ? scope.selection : null;
  return {
    pageId: page ? page.id : home,
    pageTitle: page ? page.title : (state.pages[home]?.title ?? ''),
    selection: selection ? structuredClone(selection) : null,
    selectionLabel: selection ? scope.selectionLabel : null,
    // The layers selected together with it go with it (#2064); a page or site request sends none.
    ...(selection && scope.additionalSelections?.length ? { additionalSelections: structuredClone(scope.additionalSelections) } : {}),
    ...(scope.component ? { component: { ...scope.component } } : {}),
    // An edit on a page says how far it may reach. A question changes nothing, and a component edited everywhere says
    // it by what it carries.
    ...(wide ? { scope: 'site' as const } : !opts.ask && !scope.component ? { scope: chosen } : {}),
    // What the SEO view showed, when it had no page or post chosen (#1962).
    ...(scope.seo ? { seo: structuredClone(scope.seo) } : {}),
    ...(scope.listing ? { listing: { ...scope.listing } } : {}),
    ...shown(scope, page ? page.id : home),
    viewport: opts.viewport,
    // The images go by asset ID only; the app checks they are still in Assets before anything is sent.
    ...(opts.assetIds?.length ? { assetIds: [...opts.assetIds] } : {}),
    // Text files go whole (#1925): nothing else holds them.
    ...(opts.textFiles?.length ? { textFiles: opts.textFiles.map((f) => ({ ...f })) } : {}),
    ...shotsOf(opts.screenshots),
    // What the message names with `@` (#1999), by ID: about, never what it may change.
    ...mentionsOf(opts.mentions),
    ...copiedOf(opts.copiedComponent),
    ...(opts.ask ? { mode: 'ask' as const } : {})
  };
}

/** How a sent message names what it was about: its page, or the component it edited everywhere, then the element. */
/**
 * What a request was aimed at, beyond the words its caption uses: its mode, reach, page, element, component and post.
 * Two requests about different elements can share a caption ("Home → Heading"); this tells them apart.
 */
export function requestTarget(m: Pick<ChatMessage, 'context'> | undefined): string {
  const c = m?.context;
  if (!c) return '';
  const sel = c.selection;
  return JSON.stringify([
    c.mode ?? 'edit',
    c.scope ?? null,
    c.pageId ?? null,
    sel ? [sel.owner, sel.instancePath ?? [], sel.nodeId] : null,
    // Two groups can share their selection and their label ("3 sections"): told apart by the layers in them.
    ...(Array.isArray(c.additionalSelections) && c.additionalSelections.length
      ? [c.additionalSelections.map((r) => (typeof r?.nodeId === 'string' ? r.nodeId : '')).sort()]
      : []),
    typeof c.component?.id === 'string' ? c.component.id : null,
    c.post && typeof c.post === 'object' ? [c.post.collectionId, c.post.entryId] : null,
    ...(c.template && typeof c.template === 'object' ? [[c.template.collectionId, !!c.template.archive]] : []),
    ...(c.listing ? [['listing', c.listing.collectionId]] : []),
    // Two archives can share a heading (a category and a tag both called "News"): told apart by what they are.
    ...(c.seo && typeof c.seo === 'object'
      ? [c.seo.view === 'archive' ? ['seo', c.seo.collectionId, c.seo.term?.taxonomy ?? null, c.seo.term?.id ?? null] : ['seo']]
      : [])
  ]);
}

/**
 * What the SEO view shows, as a request from it carries it (#1962), given the document chosen there as `seoDocument`
 * finds it: null for a page or a post, which the request is about instead; the archive for a collection's index or a
 * category's or tag's archive; the Overview with nothing chosen (or the one chosen gone).
 */
export function seoChatView(doc: Pick<SeoDocument, 'subject' | 'title'> | undefined): ChatSeoView | null {
  if (!doc) return { view: 'overview' };
  const s = doc.subject;
  if (s.kind !== 'archive') return null;
  return {
    view: 'archive',
    collectionId: s.collectionId,
    ...(s.term ? { term: { taxonomy: s.term.taxonomy, id: s.term.id } } : {}),
    title: doc.title
  };
}

/**
 * How a request sent from the SEO view with no page or post chosen names what the view showed (#1962): its Overview,
 * or the archive by its heading then. Null for any other request, or one read back damaged.
 */
export function seoViewName(seo: unknown): string | null {
  if (!seo || typeof seo !== 'object') return null;
  const v = seo as Record<string, unknown>;
  if (v.view === 'overview') return 'SEO overview';
  return v.view === 'archive' && typeof v.title === 'string' ? v.title.trim() || 'Untitled archive' : null;
}

export function targetOf(ctx?: ChatContext | null, state?: ProjectState): string {
  if (!ctx) return '';
  // A transcript is read back from disk: a malformed post is left out.
  if (ctx.post && typeof ctx.post === 'object' && typeof ctx.post.title === 'string')
    return `${postEntryNoun(ctx.post, state)} “${postTitle(ctx.post.title)}”`;
  if (ctx.template && typeof ctx.template === 'object' && typeof ctx.template.collectionId === 'string') return layoutName(ctx.template);
  if (typeof ctx.listing?.name === 'string') return `${ctx.listing.name} index`;
  const seo = seoViewName(ctx.seo);
  if (seo) return seo;
  // A transcript is read back from disk: a malformed component is left out.
  const where = typeof ctx.component?.name === 'string' ? `${ctx.component.name} everywhere` : ctx.pageTitle;
  return ctx.selectionLabel ? `${where} → ${ctx.selectionLabel}` : where;
}

/**
 * Where "Edit and try again" puts the editor for a request: on its page, editing its component everywhere (or not),
 * with its selection, each checked against the project as it is now. A target that has gone is dropped rather than
 * restored, and `missing` names it, so the author chooses a new one instead of sending the request somewhere else.
 */
export function retryView(
  state: ProjectState,
  ctx: ChatContext | undefined,
  now: { pageId: string | null; definitionMode: DefinitionMode }
): {
  pageId?: string;
  definitionMode: DefinitionMode;
  selection: ElementRef | null;
  layerSet?: LayerSet | null;
  scope: ChatEditScope;
  missing: string | null;
  post?: PostRef | null;
  template?: TemplateMode | null;
  seo?: { subject: SeoViewSubject | null };
  listing?: string;
  targetSite?: string;
} {
  const view = retryTarget(state, ctx, now);
  // Whole site chosen with its post, layout or component design open (#1961) comes back with it, while it is there.
  const key =
    ctx?.scope === 'site' && ctx.mode !== 'ask' && !ctx.selection
      ? targetKey({ post: ctx.post, template: ctx.template, component: ctx.component })
      : null;
  const back = key && !view.missing && (view.post || view.template || view.definitionMode) ? key : null;
  // The page's own choice starts narrow: the reach was the target's, never the page's.
  return key ? { ...view, scope: 'selection', ...(back ? { targetSite: back } : {}) } : view;
}

function retryTarget(
  state: ProjectState,
  ctx: ChatContext | undefined,
  now: { pageId: string | null; definitionMode: DefinitionMode }
): {
  pageId?: string;
  definitionMode: DefinitionMode;
  selection: ElementRef | null;
  layerSet?: LayerSet | null;
  scope: ChatEditScope;
  missing: string | null;
  post?: PostRef | null;
  template?: TemplateMode | null;
  seo?: { subject: SeoViewSubject | null };
  listing?: string;
} {
  const pageOk = !!ctx?.pageId && Object.hasOwn(state.pages, ctx.pageId);
  // The scope it was sent with. One sent before the scope could be chosen kept to its selection, or reached the whole
  // site; one read back damaged keeps to its selection, or its page.
  const saved = ctx?.scope as unknown;
  const scope: ChatEditScope = CHAT_EDIT_SCOPES.includes(saved as ChatEditScope)
    ? (saved as ChatEditScope)
    : ctx?.selection
      ? 'selection'
      : saved === undefined
        ? 'site'
        : 'page';
  // Leaving a component edited everywhere goes back to the page it was entered from.
  const leave = now.definitionMode ? { pageId: now.definitionMode.returnPageId } : {};
  // A request about a post goes back to that post, in the writer, while its collection still has it.
  // One read back damaged is still a post's request: the author chooses a post, never the page under the writer.
  if (ctx?.post !== undefined) {
    const p = ctx.post as unknown as Record<string, unknown> | null;
    const post =
      p && typeof p === 'object' && typeof p.collectionId === 'string' && typeof p.entryId === 'string'
        ? { collectionId: p.collectionId, entryId: p.entryId }
        : null;
    const there = !!post && !!postAt(state, post);
    const noun = inSentence(postEntryNoun(p, state));
    return {
      ...leave,
      definitionMode: null,
      selection: null,
      scope,
      missing: there ? null : post ? `The ${noun} “${postTitle(p!.title)}”` : `The ${noun}`,
      post: there ? post : null
    };
  }
  // A request about a collection's layout goes back to that layout, shown on the entry it was, while the collection has
  // it. One read back damaged is still a layout's request: the author opens a layout or page, never the one behind it.
  if (ctx?.template !== undefined) {
    const t = ctx.template as unknown as Record<string, unknown> | null;
    const asked: TemplateMode | null =
      t && typeof t === 'object' && typeof t.collectionId === 'string'
        ? {
            collectionId: t.collectionId,
            entryId: typeof t.entryId === 'string' ? t.entryId : null,
            ...(t.archive === true ? { archive: true as const } : {})
          }
        : null;
    const there = keepTemplateValid(state, asked);
    // Sent with no scope of its own: one put back without its layout keeps to the page, never the whole site.
    return {
      ...(pageOk ? { pageId: ctx.pageId } : leave),
      definitionMode: null,
      selection: null,
      scope: 'page',
      missing: there ? null : t ? `The ${layoutName(t)}` : 'The layout',
      template: there
    };
  }
  if (typeof ctx?.listing?.collectionId === 'string') {
    const id = ctx.listing.collectionId;
    const there = collectionPages(state).has(indexRowId(id));
    return {
      definitionMode: null,
      selection: null,
      scope: 'selection',
      missing: there ? null : `The ${ctx.listing.name} index`,
      ...(there ? { listing: id } : {})
    };
  }
  // A request from the SEO view's Overview or an archive goes back to the view, on that archive while its collection
  // and term are there (#1962); otherwise on the Overview, saying the archive has gone. Never to the page behind it.
  if (ctx?.seo !== undefined && seoViewName(ctx.seo)) {
    const v = ctx.seo;
    if (v.view !== 'archive') return { definitionMode: null, selection: null, scope: 'site', missing: null, seo: { subject: null } };
    const c = Object.hasOwn(state.collections ?? {}, v.collectionId) ? state.collections[v.collectionId] : undefined;
    const terms = v.term && c ? c.settings.taxonomies?.[v.term.taxonomy]?.terms : undefined;
    const there = !!c && (!v.term || (!!terms && Object.hasOwn(terms, v.term.id)));
    const subject: SeoViewSubject = {
      kind: 'archive',
      collectionId: v.collectionId,
      ...(v.term ? { term: { taxonomy: v.term.taxonomy, id: v.term.id } } : {})
    };
    return {
      definitionMode: null,
      selection: null,
      scope: 'site',
      missing: there ? null : `The ${seoViewName(v)} archive`,
      seo: { subject: there ? subject : null }
    };
  }
  const componentId = requestComponentId(ctx);
  if (ctx && componentId) {
    // A code component goes back to Component Studio, where it is edited as a whole (#1410).
    const code = codeDesign(state, componentId);
    if (code) {
      const studio = (now.definitionMode?.definitionId === code.id ? now.definitionMode.studio : undefined) ?? NEW_STUDIO;
      const pageId = pageOk ? ctx.pageId : (now.pageId ?? state.site.homePageId);
      return {
        pageId,
        definitionMode: { definitionId: code.id, returnPageId: now.definitionMode?.returnPageId ?? now.pageId ?? pageId, studio },
        selection: null,
        scope,
        missing: null
      };
    }
    const def = editableDesign(state, componentId);
    if (!def)
      return {
        ...leave,
        definitionMode: null,
        selection: null,
        scope,
        missing: ctx.component?.name ?? ctx.selectionLabel ?? 'The component'
      };
    const selOk = !!ctx.selection && inDefinition(ctx.selection, def.id) && resolves(state, ctx.selection);
    // The canvas shows the design through a placement: on the request's page, else the one open now, else the first
    // page that has one. A design placed nowhere opens in Component Studio, which shows it on its own; so does one
    // the author is looking at there already, as they were looking at it.
    const shows = (id: string | null | undefined): id is string =>
      !!id && Object.hasOwn(state.pages, id) && placementsOn(state, def.id, id).length > 0;
    const fallback = pageOk ? ctx.pageId : (now.pageId ?? state.site.homePageId);
    const placed = [ctx.pageId, now.pageId, ...state.site.pageOrder].find(shows);
    const pageId = placed ?? fallback;
    const studio =
      (now.definitionMode?.definitionId === def.id ? now.definitionMode.studio : undefined) ?? (placed ? undefined : NEW_STUDIO);
    const group = selOk ? restoredGroup(state, ctx.selection!, ctx.additionalSelections) : null;
    return {
      pageId,
      definitionMode: {
        definitionId: def.id,
        returnPageId: now.definitionMode?.returnPageId ?? now.pageId ?? pageId,
        ...(now.definitionMode?.definitionId === def.id && now.definitionMode.returnSelection
          ? { returnSelection: now.definitionMode.returnSelection }
          : {}),
        ...(studio ? { studio } : {})
      },
      // The studio shows the design's own items only: one of a placement's is the design's node, in every item.
      selection: selOk ? (studio ? studioRef(state, def.id, ctx.selection!) : ctx.selection) : null,
      ...(group && group !== 'gone' ? { layerSet: group } : {}),
      scope,
      missing: ctx.selection && !selOk ? (ctx.selectionLabel ?? 'The selected element') : group === 'gone' ? GROUP_GONE : null
    };
  }
  const selOk = pageOk && !!ctx?.selection && resolves(state, ctx.selection);
  const gone = (ctx?.selection && !selOk) || (ctx?.pageId && !pageOk);
  const group = selOk ? restoredGroup(state, ctx!.selection!, ctx!.additionalSelections) : null;
  return {
    ...(pageOk ? { pageId: ctx!.pageId } : leave),
    definitionMode: null,
    selection: selOk ? ctx!.selection : null,
    ...(group && group !== 'gone' ? { layerSet: group } : {}),
    scope,
    missing: gone ? (ctx?.selectionLabel ?? ctx?.pageTitle ?? 'What this was about') : group === 'gone' ? GROUP_GONE : null
  };
}

/** How a layer selected together with a request's selection that has gone since is named, as "… is no longer in the site". */
const GROUP_GONE = 'One of the selected layers';

/**
 * The layers a request was sent about together with its selection (#2064), selected together again: null when it was
 * about one element, 'gone' when one of them has gone or is no longer beside the selection (its selection alone is put
 * back then, and the author chooses the rest again).
 */
export function restoredGroup(state: ProjectState, selection: ElementRef, others: unknown): LayerSet | null | 'gone' {
  if (!Array.isArray(others) || !others.length) return null;
  const ids = [
    selection.nodeId,
    ...others.map((r) => (r && typeof r === 'object' && typeof (r as ElementRef).nodeId === 'string' ? (r as ElementRef).nodeId : ''))
  ];
  // Whole layers of the selection's own tree, as Layers selects them: never a part, an item or a slot.
  const whole = (r: ElementRef) =>
    Array.isArray(r?.instancePath) && !r.instancePath.length && r.partId === undefined && r.itemPath === undefined && r.slot === undefined;
  let group = null;
  try {
    const sameOwner = others.every(
      (r) =>
        (r as ElementRef)?.owner?.kind === selection.owner.kind &&
        (r as ElementRef).owner.id === selection.owner.id &&
        whole(r as ElementRef)
    );
    group = sameOwner && whole(selection) ? groupOf(getTree(state, selection.owner), selection.owner, ids) : null;
  } catch {
    group = null;
  }
  if (!group || group.ids.length !== ids.length) return 'gone';
  return { owner: { ...selection.owner }, ids: group.ids, anchor: selection.nodeId };
}
