import type { ChatChangeView, EditorDestination, SiteStylesSection } from '@shared/api';
import { isSiteDetailsField, SITE_SETTINGS_SECTION_NAMES } from '@shared/site-settings';
import {
  openApiEndpoints as openEndpointsSection,
  openProjectSettings,
  openSiteSettings,
  SITE_SECTION_CONTROLS,
  SITE_TYPE_CONTROL,
  siteSectionShown
} from './site-settings';
import type { SampleIdentityField } from '@shared/find-content';
import type { SeoSubject } from '@shared/seo';
import type { WordpressSeoField } from '@shared/wordpress-migration';
import type { ElementDefaultTag, ElementRef, GraphNode, ProjectState, StyleScope } from '@shared/types';
import {
  getState,
  inspectorFocusRequest,
  saveSettings,
  setState,
  toast,
  type ComparisonList,
  type InspectorFocus,
  type PostTextAt
} from '../store';
import { claimDialogFocus, openSection } from '../components/ui';
import { focusInspector } from './inspector-focus';
import { ITEM_REACH_EVENT, itemReachKey, reachByItem } from './item-reach';
import { isBinding } from '@shared/types';
import { pageShowing, shellCollections } from '@shared/page-shell';
import { archivePages } from '@shared/archives';
import { collectionKind, siteEntries } from '@shared/collections';
import { customFieldName } from '@shared/entry-fields';
import {
  contentChoiceCount,
  openCollectionFromDialog,
  openComponentStudio,
  openLayout,
  openPost,
  openSeoView,
  openSiteStyles,
  selectPage,
  setMode,
  showArchiveLayout
} from './actions';
import { formDestinationField } from './destinations';
import { treeFor } from '@shared/model';
import { showAsset, showLibrary } from './place';
import { showProjectTasks } from './project-tasks';
import { seoDocument, seoSubjectKey } from './seo-view';
import { contentMode } from './content-mode';
import { CONTENT_MODE_UNLOCK } from '@shared/content-mode';

/** The control each Search & sharing field of a page is reached by (see the page Inspector). */
const PAGE_SEO_FIELDS: Record<Extract<EditorDestination, { kind: 'pageSeo' }>['field'], string> = {
  title: '#page-seo-title',
  description: '#page-seo-description',
  socialTitle: '#page-seo-social-title',
  socialDescription: '#page-seo-social-description',
  noindex: '#page-seo-noindex',
  canonical: '#page-seo-canonical',
  socialImage: '[data-seo-field="socialImage"] button',
  structuredData: '#page-structured-type',
  pageTitle: '[data-seo-field="pageTitle"] input',
  route: '[aria-label="Page address"]',
  draft: '#page-draft',
  showHeader: '#page-show-header',
  showFooter: '#page-show-footer',
  // The first version still to check, before the button that clears the review; that button when none is left, and with
  // no changed version listed, the first still waiting to be checked against this page.
  translationReview: '[data-review-state="pending"], #page-translation-up-to-date, [data-waiting-review]'
};

/** The control each search setting of a page or post is reached by in the SEO view, whose fields both have alike. */
const SEO_VIEW_FIELDS: Record<WordpressSeoField, string> = {
  title: '#seo-view-title',
  description: '#seo-view-description',
  socialImage: '[data-seo-field="socialImage"] .insp-image-acts button:not(:disabled)',
  canonical: '#seo-view-canonical',
  socialTitle: '[data-seo-field="socialTitle"] textarea',
  socialDescription: '[data-seo-field="socialDescription"] textarea'
};

/**
 * Open the SEO view on a page or post at one of its settings (#5796), from a dialog: it closes, and the setting takes
 * focus once it shows, or the picture's own field while its buttons are locked. One gone since is said, and the dialog stays.
 */
export function openInSeoView(subject: SeoSubject, field: WordpressSeoField): boolean {
  const from = document.activeElement;
  if (seoDocument(getState().snapshot?.state, subject)) claimDialogFocus();
  if (!openSeoView(subject)) return false;
  const shown = `.seo-view-holder:not([hidden]) [data-seo-doc="${CSS.escape(seoSubjectKey(subject))}"]`;
  focusWhenShown(
    [`${shown} ${SEO_VIEW_FIELDS[field]}`, ...(field === 'socialImage' ? [`${shown} [data-seo-field="socialImage"]`] : [])],
    from
  );
  return true;
}

/** The page Inspector section each page setting is in. */
const PAGE_SECTIONS: Partial<Record<Extract<EditorDestination, { kind: 'pageSeo' }>['field'], string>> = {
  structuredData: 'page-structured-data',
  pageTitle: 'page-basic',
  route: 'page-basic',
  draft: 'page-basic',
  showHeader: 'page-shell',
  showFooter: 'page-shell',
  translationReview: 'page-translation-review'
};

/** The section each list of a page's versions is in, and what marks a version's row there. */
const COMPARISON_ROWS: Record<ComparisonList, { section: string; attribute: string }> = {
  changed: { section: 'page-translation-review', attribute: 'data-translation-review' },
  waiting: { section: 'page-translation-review', attribute: 'data-waiting-review' },
  versions: { section: 'page-language', attribute: 'data-translation' }
};

/** What Site styles is asked to show by SHOW_COLORS_EVENT: a palette, and a colour's row in Colors or an element's in Elements. */
export type ShowColors = { scheme: 'light' | 'dark'; token?: string; element?: ElementDefaultTag };

/** The event asking a placement's Inspector to style the placement itself, not a part chosen in its Style (a code component's). */
export const SHOW_OWN_STYLE_EVENT = 'inspector-show-own-style';

/** The event asking Site styles to show Colors (see ShowColors). */
export const SHOW_COLORS_EVENT = 'site-styles-show-colors';

/** What Content is asked to show by SHOW_AUTHOR_EVENT (#4332): an author of the directory, at one of their details. */
export type ShowAuthor = { authorId: string; field?: 'name' | 'role' | 'bio' };

/** The event asking Content to open its Authors at an author (see ShowAuthor). */
export const SHOW_AUTHOR_EVENT = 'content-show-author';

/** The author asked for while Content was not there to hear it: taken by Content as it opens (takeShownAuthor). */
let pendingAuthor: ShowAuthor | null = null;

/** The author Content was asked to show before it opened, once: null when none was. */
export function takeShownAuthor(): ShowAuthor | null {
  const shown = pendingAuthor;
  pendingAuthor = null;
  return shown;
}

/**
 * Take the author to where a Project health finding, an SEO finding or an export note is fixed, closing the dialog that named it.
 * A contact form is selected where it is (its page, a page showing the shared header or footer, its collection's
 * layout, or its component in Component Studio) with Content open and the setting it needs focused; a site setting
 * opens Site settings at its group, with its section expanded and its field focused, and a colour pair Site styles' Colors, in its palette. A form that has gone since is said, and nothing
 * moves. An element or a field shows its row in Layers, unless `sidebar` keeps the view it was opened from (Pages,
 * Components). `opener`, going back to a Translation review from a version opened to compare, is the row that opened
 * it: focus returns there, or to what the review offers once that row has gone (#6091).
 */
export function openEditorDestination(
  dest: EditorDestination,
  sidebar: DestinationSidebar = 'layers',
  opener?: { version: string; list: ComparisonList }
) {
  const s = getState();
  const snap = s.snapshot;
  if (!snap) return;
  if (dest.kind === 'site') {
    // A site setting is in Site settings, focused there: a Site details field in its group, another in its section.
    const field = dest.field;
    if (isSiteDetailsField(field)) return void openSiteSettings(field);
    const { section, focus: control } = SITE_SECTION_CONTROLS[field];
    // A named old address lands on its redirect's Edit, or with none kept yet, on Add redirect.
    const kept = dest.from !== undefined && (snap.state.site.redirects ?? []).some((r) => r.from === dest.from);
    const focus =
      dest.from === undefined ? control : kept ? `[data-from="${CSS.escape(dest.from)}"] .so-redirect-edit` : '#site-redirects-add';
    return void openSiteSettings(null, { section, control: focus });
  }
  if (dest.kind === 'siteSection') return void openSiteSection(dest.section);
  if (dest.kind === 'author') {
    if (!Object.hasOwn(snap.state.authors?.authors ?? {}, dest.authorId))
      return toast('That author is no longer in the site’s directory.', 'info');
    const detail: ShowAuthor = { authorId: dest.authorId, ...(dest.field ? { field: dest.field } : {}) };
    // Kept for Content to take as it opens, and said to it if it is open already.
    pendingAuthor = detail;
    // Content, as it was left: Authors opens over its collections or a collection's entries alike.
    setState({ modal: null, leftTab: 'posts' });
    requestAnimationFrame(() => {
      if (pendingAuthor !== detail) return;
      window.dispatchEvent(new CustomEvent(SHOW_AUTHOR_EVENT, { detail }));
    });
    return;
  }
  if (dest.kind === 'colors') {
    setState({ modal: null });
    openSiteStyles();
    // Site styles takes the request once the dock has switched to it: it shows the palette, then opens Colors at the colour.
    const detail: ShowColors = {
      scheme: dest.scheme,
      ...(dest.token ? { token: dest.token } : {}),
      ...(dest.element ? { element: dest.element } : {})
    };
    requestAnimationFrame(() => window.dispatchEvent(new CustomEvent(SHOW_COLORS_EVENT, { detail })));
    return;
  }
  if (dest.kind === 'pageSeo') {
    if (!Object.hasOwn(snap.state.pages, dest.pageId)) return toast('That page is no longer on the site.', 'info');
    if (s.mode !== 'edit') setMode('edit');
    // The page itself is selected, so the Inspector shows its settings, with Search & sharing (or Structured data, for
    // what the page is) opened at the field.
    selectPage(dest.pageId, null);
    setState({ modal: null, rightTab: 'inspect', dockOpen: true });
    const section = PAGE_SECTIONS[dest.field] ?? 'page-seo';
    // Every page's settings have the same controls: once another page or an element is chosen, its field is not this one.
    const stillShown = () => {
      const now = getState();
      return now.pageId === dest.pageId && !now.selection;
    };
    const reveal = () => revealWhenShown(section, PAGE_SEO_FIELDS[dest.field], stillShown);
    if (!opener) return reveal();
    const row = COMPARISON_ROWS[opener.list];
    return revealWhenShown(row.section, `[${row.attribute}="${CSS.escape(opener.version)}"]`, stillShown, reveal);
  }
  if (dest.kind === 'entry') {
    const collection = Object.hasOwn(snap.state.collections ?? {}, dest.collectionId)
      ? snap.state.collections[dest.collectionId]
      : undefined;
    if (!collection || !Object.hasOwn(collection.entries, dest.entryId)) return toast('That post is no longer on the site.', 'info');
    return void openEntryField(
      dest.collectionId,
      dest.entryId,
      dest.field,
      dest.picture,
      dest.text && { ...dest.text, start: 0, end: dest.text.words.length },
      dest.value,
      dest.control === 'alt',
      dest.row,
      dest.control === 'replace'
    );
  }
  if (dest.kind === 'collection') {
    if (!Object.hasOwn(snap.state.collections ?? {}, dest.collectionId)) return toast('That collection is no longer in the site.', 'info');
    // Its entries in Content, with focus on its options, which hold its settings (#4213), not back on what opened the
    // dialog: claimed only as the dialog closes on the way, so a jump that can't go leaves the dialog and its focus be.
    const from = document.activeElement;
    const options = `.posts-panel [data-testid="collection-options-${CSS.escape(dest.collectionId)}"]`;
    // The sidebar put away for the Table view (#5308): the bar over its entries holds its settings too.
    return void openCollectionFromDialog(dest.collectionId, claimDialogFocus).then(
      (opened) =>
        opened &&
        focusWhenShown(
          [
            options,
            '.post-writer-holder:not([hidden]) .post-bar-actions .btn',
            '.post-writer-holder:not([hidden]) .entry-table [tabindex="0"]'
          ],
          from
        )
    );
  }
  if (dest.kind === 'element') return void showElement(snap.state, dest, sidebar);
  if (dest.kind === 'prop') return showField(snap.state, snap.workspaceKey, dest, sidebar);
  if (dest.kind === 'style') return showStyle(snap.state, dest, sidebar);
  const field = formDestinationField(snap.state, dest);
  if (!field) return toast('That form is no longer on the site.', 'info');
  const { owner, nodeId } = dest;
  const ref: ElementRef = { owner, instancePath: [], nodeId };
  if (s.mode !== 'edit') setMode('edit');
  if (owner.kind === 'page') selectPage(owner.id, ref);
  else if (owner.kind === 'template') openLayout(owner.id);
  else if (owner.kind === 'archive') {
    if (!showArchiveLayout(owner.id)) return toast('That form is no longer on the site.', 'info');
  } else if (owner.kind === 'component') {
    if (!openComponentStudio(owner.id)) return toast('That form is in a component that can no longer be edited here.', 'info');
  } else {
    // The page on screen when it shows the shared part, else the first that does; else an entry, whose page shows both;
    // else a collection's index.
    const pageId = pageShowing(snap.state, owner.id, s.definitionMode?.returnPageId ?? s.pageId, nodeId);
    const entry = pageId ? undefined : siteEntries(snap.state)[0];
    // Chosen even when it is the page already open, so a collection layout or a component being edited closes.
    if (pageId) selectPage(pageId, ref);
    else if (entry) openLayout(entry.collection.settings.id, entry.entry.id);
    else if (!openCollectionShell(snap.state)) return toast(`No page shows the shared ${owner.id} right now.`, 'info');
  }
  // The Inspector of the form takes the request: it opens Content (and a field's row) and focuses the setting once it shows.
  const at = field.itemId ? { itemId: field.itemId, field: field.field } : {};
  setState({
    modal: null,
    selection: ref,
    rightTab: 'inspect',
    dockOpen: true,
    inspectorFocus: inspectorFocusRequest({ opening: snap.workspaceKey, owner, nodeId, prop: field.prop, ...at, label: field.label })
  });
}

/** What the way to a publisher's contact field still empty says, beside a sample detail the pages show. */
export const GO_TO_SITE_DETAILS = 'Go to Site details';

/** Open Site details at the publisher's input for this detail, where entering it replaces the sample (#1368, #4114). */
export const openPublisherField = (field: SampleIdentityField) => void openSiteSettings('identity', { control: `#site-identity-${field}` });

/** What each section reached by a `siteSection` destination is called, as its heading in Site settings says. */
export const SITE_SECTION_NAMES: Record<Extract<EditorDestination, { kind: 'siteSection' }>['section'], string> = {
  'site-deployment': SITE_SETTINGS_SECTION_NAMES['site-deployment'],
  'site-endpoints': SITE_SETTINGS_SECTION_NAMES['site-endpoints'],
  'site-shopify': SITE_SETTINGS_SECTION_NAMES['site-shopify']
};

/**
 * Open Deployment, API endpoints or the Shopify store in Site settings (#2141, #4224), turning Developer mode on first
 * when the section shows only with it. A guest is told the section is the host's, and a project in Content mode that Site settings is held; neither
 * changes a setting or closes the dialog that asked. A setting that could not be saved is said, and nothing moves.
 */
async function openSiteSection(section: Extract<EditorDestination, { kind: 'siteSection' }>['section']) {
  const s = getState();
  if (s.remote.phase === 'admitted') return toast(`${SITE_SECTION_NAMES[section]} is set on the project’s own computer.`, 'info');
  if (contentMode(s.snapshot)) return toast(`The site’s settings are part of how it is set up. ${CONTENT_MODE_UNLOCK}`, 'info');
  const opening = s.snapshot?.workspaceKey;
  const asked = s.modal;
  if (!siteSectionShown(section, s)) {
    try {
      await saveSettings({ developerMode: true });
    } catch (e) {
      return toast(`Developer mode could not be turned on: ${(e as Error).message}`, 'error');
    }
    // Another project opened, or the dialog that asked was closed or replaced, while the setting saved: nothing moves.
    const now = getState();
    if (now.snapshot?.workspaceKey !== opening || now.modal !== asked) return;
  }
  // Deployment lands on its Site type; API endpoints at their heading.
  openSiteSettings(null, { section, ...(section === 'site-deployment' ? { control: SITE_TYPE_CONTROL } : {}) });
}

/** The sidebar view a jump leaves open: Layers, with the element's row shown, or the list it was made from. */
export type DestinationSidebar = 'layers' | 'pages' | 'components';

/** The control a style's row is reached by in each section of Site styles (as its jumpToToken has it). */
const STYLE_FOCUS: Partial<Record<SiteStylesSection, string>> = {
  'tok-buttons': ':is(select, input)',
  'tok-basics': 'select',
  'tok-text': '.ss-text-toggle',
  'tok-layout': ':is(input, select, button:not(.reset-dot))',
  'tok-custom': '.ss-custom-toggle'
};

/**
 * Show where a site-level change from a result card is seen (see lib/result changeTarget), in the project it was
 * offered in: Site styles at its section, a colour in its palette, or another style's row; Site settings at its group,
 * section or field; Assets at a file; or Site settings' Project group at the brief's field or the handover note (#2897).
 */
export function openChangeView(view: ChatChangeView, opening: string) {
  const snap = getState().snapshot;
  if (snap?.workspaceKey !== opening) return;
  if (view.kind === 'brief') return void openProjectSettings(view.field ?? 'description');
  // The to-do list, shown in Notes & tasks (#1928, #2890).
  if (view.kind === 'tasks') return showProjectTasks(false);
  if (view.kind === 'assets') return view.assetId ? showAsset(opening, view.assetId) : showLibrary(opening);
  // Site settings at the group, at the field or section the change named (#2894, #2896).
  if (view.kind === 'siteSettings') {
    const focus = view.section === 'site-deployment' && !view.field ? SITE_TYPE_CONTROL : undefined;
    return void openSiteSettings(view.field ?? null, {
      group: view.group,
      ...(view.section ? { section: view.section } : {}),
      ...(focus ? { control: focus } : {}),
      ...(view.field || view.section ? {} : { control: `#site-settings-${view.group}` })
    });
  }
  // Colors shows one palette at a time: the change's own, at its colour.
  if (view.section === 'tok-color')
    return openEditorDestination({ kind: 'colors', scheme: view.scheme ?? 'light', ...(view.tokenId ? { token: view.tokenId } : {}) });
  openSiteStyles();
  const control = STYLE_FOCUS[view.section];
  const focus = view.tokenId && control ? `[data-token-id="${CSS.escape(view.tokenId)}"] ${control}` : undefined;
  requestAnimationFrame(() => openSection(view.section, focus ? { focus } : {}));
}

/**
 * Redirects in Site settings, as the command menu opens it (#1809): its section expanded, at a redirect being written,
 * else at Add redirect, which a site with none still has. For Chat (#1937).
 */
export function openRedirects(): boolean {
  return openSiteSettings(null, { section: 'site-redirects', control: '.so-redirect-form input, #site-redirects-add' });
}

/** Site settings' API endpoints, at their environment variables, read again (#3062). For Chat. */
export function openApiEndpoints() {
  openEndpointsSection();
}

/**
 * Open a post in the writer, at the picture or the words of its text when one is named; its title or excerpt is
 * focused once it shows. False when the post open now has text that could not be saved, which keeps it open (and the
 * dialog that asked).
 */
export async function openEntryField(
  collectionId: string,
  entryId: string,
  field: Extract<EditorDestination, { kind: 'entry' }>['field'] | 'author' | 'featuredImageAlt',
  picture?: number,
  text?: PostTextAt,
  valueName?: string,
  /** An image's alt text (#4140): a picture field's description, or picture `picture` of the text opened at its own. */
  alt?: boolean,
  /** In a list field (#6407): the row to open, by its ID, and the cell to focus in it. */
  row?: { id: string; cell: string },
  /** A picture: the button that changes it, rather than its alt text. */
  replace?: boolean
): Promise<boolean> {
  const typed = ':is(input:not([type="checkbox"], [type="radio"], [type="hidden"]), textarea, [contenteditable="true"])';
  // A custom field is found by its own marker (see EntryValueFields).
  const writer = valueName
    ? // A decorative picture's words are hidden: its Decorative switch, after them, is where it is described again.
      `[data-entry-value="${CSS.escape(valueName)}"] ${alt ? ':is(textarea.insp-alt, [role="switch"])' : replace ? CHANGE_PICTURE : typed}`
    : field === 'featuredImage' && alt
      ? POST_FIELDS.featuredImageAlt
      : field !== 'body' && Object.hasOwn(POST_FIELDS, field)
        ? POST_FIELDS[field]
        : undefined;
  const ok = await openPost(
    collectionId,
    entryId,
    field === 'body' ? picture : undefined,
    field === 'body' ? text : undefined,
    field === 'body' && !!picture && alt
  );
  // A field whose control isn't showing (a gallery's photo, a list's row, folded) is still shown, its section opened.
  // Only the title and a record's own fields are in the writer's column: the rest of an entry's details are beside it,
  // in the Inspector (#5309), which is shown for them.
  const collection = getState().snapshot?.state.collections[collectionId];
  const inInspector = valueName ? !!collection && collectionKind(collection.settings) !== 'structured' : field !== 'title';
  const still = () => getState().post?.entryId === entryId;
  const held = valueName
    ? `[data-entry-value="${CSS.escape(valueName)}"]`
    : field === 'featuredImage'
      ? '[data-entry-field="featuredImage"]'
      : field === 'socialImage'
        ? '[data-seo-field="socialImage"]'
        : undefined;
  if (ok && valueName && row && still()) {
    // A row's cells show only while it is open: its list opens it (read-only too, where its head can't be pressed).
    setState({ openRow: { seq: Date.now(), entryId, field: valueName, itemId: row.id } });
    const cell = `${held} #list-item-${CSS.escape(row.id)} [data-field="${CSS.escape(row.cell)}"]`;
    // One with no text to type in (a link to the site's feed, say) takes focus at its first control.
    revealInWriter(`${cell} ${replace ? CHANGE_PICTURE : typed}`, `${cell} :is(select, button)`, still, inInspector);
  } else if (ok && writer && still()) revealInWriter(writer, held, still, inInspector);
  return ok;
}

/** The latest field reveal asked for (revealEntryField): an earlier one still waiting gives way to it. */
let fieldReveals = 0;

/**
 * Bring one field of the entry open in Content's writer into view and focus its control once it shows (#6933): its
 * title, excerpt or featured image (its Change, or Choose image), or a custom field's own control, the closed group
 * holding it opened first. Nothing once another entry is open, or anything else is chosen in Content meanwhile (Back,
 * another entry, the same one again from its list).
 */
export function revealEntryField(collectionId: string, entryId: string, field: string) {
  const seq = ++fieldReveals;
  const choice = contentChoiceCount();
  const still = () =>
    seq === fieldReveals &&
    contentChoiceCount() === choice &&
    getState().post?.collectionId === collectionId &&
    getState().post?.entryId === entryId;
  // A picture's own Change (or Choose image), never a note's button beside it (Fix in Assets).
  const picture = (held: string) => [
    `${held} .insp-image-acts button:not([disabled])`,
    `${held} button[aria-haspopup="dialog"]:not([disabled])`
  ];
  const name = customFieldName(field);
  if (name !== undefined) {
    const collection = getState().snapshot?.state.collections[collectionId];
    const held = `[data-entry-value="${CSS.escape(name)}"]`;
    const typed = `${held} :is(input:not([type="hidden"], [type="checkbox"], [type="radio"]), textarea, [contenteditable="true"])`;
    // Its own control before any other in it (a description's About); a picture's Change before its alt text.
    const controls =
      collection?.settings.fields?.[name]?.type === 'image'
        ? picture(held)
        : [typed, `${held} select`, ...picture(held), `${held} :is([role="switch"], input[type="checkbox"], input[type="radio"])`];
    return revealInWriter(controls, held, still, !!collection && collectionKind(collection.settings) !== 'structured');
  }
  if (field === 'featuredImage')
    return revealInWriter(picture('[data-entry-field="featuredImage"]'), '[data-entry-field="featuredImage"]', still, true);
  if (Object.hasOwn(POST_FIELDS, field)) revealInWriter(POST_FIELDS[field], undefined, still, field !== 'title');
}

/**
 * Open a collection's page for the shared header and footer, when no page or published entry shows them: the first
 * collection index the website shows, in its own layout when it has one, else that collection's layout (with no index
 * shown, the first collection's). False when the project has no collection.
 */
function openCollectionShell(state: ProjectState): boolean {
  const index = archivePages(state)[0]?.collectionId;
  if (index && showArchiveLayout(index)) return true;
  const collectionId = index ?? Object.keys(state.collections ?? {}).sort()[0];
  if (!collectionId) return false;
  openLayout(collectionId);
  return true;
}

/**
 * Select an element where it is: its page, a page showing the shared header or footer, or its collection's layout
 * (on the entry named, else the first). One no longer there is said, and nothing moves.
 */
function showElement(
  state: ProjectState,
  dest: Extract<EditorDestination, { kind: 'element' }>,
  sidebar: DestinationSidebar,
  focus?: InspectorFocus,
  style?: { part?: { id: string; nodeId: string; itemId?: string } }
): boolean {
  const s = getState();
  const { owner, nodeId } = dest;
  const tree = treeFor(state, owner);
  if (!tree || !Object.hasOwn(tree.nodes, nodeId)) return (void toast('That element is no longer on the site.', 'info'), false);
  // A part of a placement is selected as the Inspector's part picker selects it: inside the placement, at its node.
  const ref: ElementRef = style?.part
    ? {
        owner,
        instancePath: [nodeId],
        nodeId: style.part.nodeId,
        partId: style.part.id,
        ...(style.part.itemId !== undefined ? { itemPath: [style.part.itemId] } : {})
      }
    : { owner, instancePath: [], nodeId };
  if (s.mode !== 'edit') setMode('edit');
  if (owner.kind === 'page') selectPage(owner.id, ref);
  else if (owner.kind === 'template') openLayout(owner.id, dest.entryId);
  else if (owner.kind === 'archive') {
    if (!showArchiveLayout(owner.id)) return (void toast('That element is no longer on the site.', 'info'), false);
  } else if (owner.kind === 'component') {
    if (!openComponentStudio(owner.id))
      return (void toast('That element is in a component that can no longer be edited here.', 'info'), false);
  } else {
    // A page showing the shared part, else a post's page, else a collection's index.
    const pageId = pageShowing(state, owner.id, s.definitionMode?.returnPageId ?? s.pageId, nodeId);
    // One in a collection that shows this node: a language's own version shows on that language's collections alone.
    const shown = new Set(pageId ? [] : shellCollections(state, owner.id, nodeId).map((c) => c.id));
    const entry = siteEntries(state).find((e) => shown.has(e.collection.settings.id));
    if (pageId) selectPage(pageId, ref);
    else if (entry) openLayout(entry.collection.settings.id, entry.entry.id);
    else if (!openCollectionShell(state)) return (void toast(`No page shows the shared ${owner.id} right now.`, 'info'), false);
  }
  // From a dialog, the Inspector takes focus from here (a field, a Style row, or its first control): the dialog
  // closing leaves it be.
  const fromDialog = claimDialogFocus();
  // A named element destination shows its selected row in Layers, including when opened from Insert or a dialog.
  setState({
    modal: null,
    selection: ref,
    showSelection: getState().showSelection + 1,
    leftTab: sidebar,
    rightTab: 'inspect',
    dockOpen: true,
    ...(focus ? { inspectorFocus: focus } : {})
  });
  // With no field or Style row to land on, focus goes to the selection's Inspector, never back to what opened the dialog.
  const chosen = () => sameSelection(getState().selection, ref);
  if (fromDialog && !focus && !style) focusInspector(1000, chosen);
  // And should the field or row never show, focus is not left on nothing: the Inspector's first control takes it.
  else if (fromDialog)
    setTimeout(() => (!document.activeElement || document.activeElement === document.body) && focusInspector(0, chosen), LOST_FOCUS_MS);
  return true;
}

/** How long a field or Style row has to take focus after a dialog's jump to it, before the Inspector takes it instead. */
const LOST_FOCUS_MS = 1500;

const sameSelection = (a: ElementRef | null, b: ElementRef) =>
  !!a &&
  a.owner.kind === b.owner.kind &&
  a.owner.id === b.owner.id &&
  a.nodeId === b.nodeId &&
  a.instancePath.join('/') === b.instancePath.join('/') &&
  (a.partId ?? undefined) === (b.partId ?? undefined);

/** A basic element's own content fields, by the label its Inspector gives each. */
const NODE_FIELDS: Record<string, Partial<Record<GraphNode['kind'], string>>> = {
  image: { image: 'Image' },
  link: { link: 'Link', text: 'Link' },
  text: { text: 'Text' }
};

/**
 * Select an element where it is with its Style open at the part, the size and the colour a contrast finding names
 * (see styleDestination): its Text color or Background row focused, or the section's first control.
 */
function showStyle(state: ProjectState, dest: Extract<EditorDestination, { kind: 'style' }>, sidebar: DestinationSidebar) {
  const tree = treeFor(state, dest.owner);
  const node = tree && Object.hasOwn(tree.nodes, dest.nodeId) ? tree.nodes[dest.nodeId] : undefined;
  if (!node) return toast('That element is no longer on the site.', 'info');
  const def =
    node.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  // In a component's design only a managed component's parts are styled one by one (definitionView): a code
  // component placed there is styled as a whole.
  const inDesign = dest.owner.kind === 'component';
  const declared =
    def && dest.partId && dest.partId !== 'root' && Object.hasOwn(def.parts ?? {}, dest.partId) && (!inDesign || def.kind === 'managed')
      ? def.parts[dest.partId]
      : undefined;
  // One item is styled on its own only where a page places the component, never in a design.
  const itemId = declared && !inDesign ? dest.itemId : undefined;
  const part = declared ? { id: dest.partId!, nodeId: declared.nodeId, ...(itemId !== undefined ? { itemId } : {}) } : undefined;
  // One item's styles open on that item alone ("This item"), as if it had been chosen there, even when its part is
  // shown for every item already (see showItemStyle).
  if (itemId !== undefined) requestItemReach(itemReachKey(dest.owner, dest.nodeId, itemId));
  const workspace = getState().snapshot?.workspaceKey;
  if (!showElement(state, { kind: 'element', owner: dest.owner, nodeId: dest.nodeId }, sidebar, undefined, { part })) return;
  // The state and size the value was set for (at rest, and the size named or All sizes), so its row shows (and edits)
  // that value. With neither a property nor a size named, the size being edited stays as it was. A property the
  // section shows only on asking has its group opened, and its control focused, by the Style that offers it.
  setState({
    styleState: dest.state ?? null,
    styleStatePart: null,
    ...(dest.prop || dest.scope ? { styleScope: dest.scope ?? 'base' } : {}),
    ...(dest.prop ? { styleFocus: { prop: dest.prop, at: Date.now() } } : {})
  });
  if (node.kind === 'instance' && !part)
    window.dispatchEvent(new CustomEvent(SHOW_OWN_STYLE_EVENT, { detail: { owner: dest.owner, nodeId: dest.nodeId } }));
  // An element of a component's design, a placement in it included, is styled in the design's own Style.
  const section = part ? 'part-style' : inDesign ? 'def-style' : node.kind !== 'instance' ? 'prim-style' : 'style';
  // The property's row, or the first row of the section.
  const control = `.style-row${dest.prop ? `[data-prop="${dest.prop.replace(/["\\]/g, '\\$&')}"]` : ''} :is(select, input, textarea, button:not(.reset-dot))`;
  const ref: ElementRef = part
    ? {
        owner: dest.owner,
        instancePath: [dest.nodeId],
        nodeId: part.nodeId,
        partId: part.id,
        ...(itemId !== undefined ? { itemPath: [itemId] } : {})
      }
    : { owner: dest.owner, instancePath: [], nodeId: dest.nodeId };
  // Still the same element, item and project: another item of the same part is not this one.
  const still = () => {
    const now = getState();
    return (
      now.snapshot?.workspaceKey === workspace &&
      sameSelection(now.selection, ref) &&
      JSON.stringify(now.selection?.itemPath ?? []) === JSON.stringify(ref.itemPath ?? [])
    );
  };
  revealWhenShown(section, control, still, () => focusInspector(0, still));
}

/**
 * Style one card alone from now on, as a jump to its own styles asks: remembered for the Inspector that opens on it,
 * and said to the one showing it already, which keeps the reach it was opened with otherwise.
 */
export function requestItemReach(key: string) {
  reachByItem.set(key, 'item');
  window.dispatchEvent(new CustomEvent(ITEM_REACH_EVENT, { detail: { key } }));
}

/**
 * Select a placement as a whole, from one of its parts, and land on its Layout choice in Design (#6363).
 */
export function showPlacementLayout(ref: ElementRef) {
  const workspace = getState().snapshot?.workspaceKey;
  setState({ selection: ref, styleState: null, styleStatePart: null });
  const still = () => {
    const now = getState();
    return now.snapshot?.workspaceKey === workspace && sameSelection(now.selection, ref);
  };
  revealWhenShown(
    'design',
    // A code component's plain menu, or a design's own, which previews its options.
    '[data-section="design"] :is(select[data-axis="layout"], [data-testid="variant-layout"] button[role="combobox"])',
    still,
    () => focusInspector(0, still)
  );
}

/**
 * Select one item's part of a placement on its own (the picture of one Gallery row), with that part's Style set to
 * this item alone and at rest (at `scope`, when given), and land on one of its Style rows once its Inspector shows
 * it: a row's picture going to its own Image focus (#4094). Only the Inspector moves; nothing happens once the
 * selection or project has changed.
 */
export function showItemStyle(ref: ElementRef & { partId: string; itemPath: [string] }, prop: string, scope?: StyleScope) {
  const workspace = getState().snapshot?.workspaceKey;
  const placement = ref.instancePath[ref.instancePath.length - 1];
  // The part's Inspector opens on this item alone ("This image"), as if it had been chosen there.
  requestItemReach(itemReachKey(ref.owner, placement, ref.itemPath[0]));
  setState({ selection: ref, styleState: null, styleStatePart: null });
  // After the selection: a new one starts Desktop alone back at All sizes (see the store).
  if (scope) setState({ styleScope: scope });
  const still = () => {
    const now = getState();
    return (
      now.snapshot?.workspaceKey === workspace &&
      sameSelection(now.selection, ref) &&
      JSON.stringify(now.selection?.itemPath ?? []) === JSON.stringify(ref.itemPath)
    );
  };
  revealWhenShown(
    'part-style',
    `[data-section="part-style"] .style-row[data-prop="${prop}"] .style-control :is(select, input, textarea, button:not(:disabled))`,
    still,
    () => focusInspector(0, still)
  );
}

/**
 * Select a placement where it is (as showElement does) with Content open at one of its fields: a list item's row is
 * opened first. One whose property has gone since is said, and nothing moves.
 */
function showField(state: ProjectState, opening: string, dest: Extract<EditorDestination, { kind: 'prop' }>, sidebar: DestinationSidebar) {
  const tree = treeFor(state, dest.owner);
  const node = tree && Object.hasOwn(tree.nodes, dest.nodeId) ? tree.nodes[dest.nodeId] : undefined;
  const def =
    node?.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  const schema = def && Object.hasOwn(def.properties, dest.prop) ? def.properties[dest.prop] : undefined;
  // A basic element's own image, link or text (only one it edits there: not one an entry's field fills).
  const own = node && node.kind !== 'instance' && Object.hasOwn(NODE_FIELDS, dest.prop) ? NODE_FIELDS[dest.prop][node.kind] : undefined;
  const bound = own !== undefined && isBinding((node as unknown as Record<string, unknown>)[dest.prop]);
  if (!schema && (own === undefined || bound)) return toast('That field is no longer on the site.', 'info');
  const field =
    schema && dest.field !== undefined && (schema.type === 'list' || schema.type === 'object') && Object.hasOwn(schema.fields, dest.field)
      ? schema.fields[dest.field]
      : undefined;
  const { owner, nodeId, prop, itemId } = dest;
  const label = schema ? (field ? `${schema.label} → ${field.label}` : schema.label) : own!;
  const focus = inspectorFocusRequest({
    opening,
    owner,
    nodeId,
    prop,
    ...(itemId ? { itemId } : {}),
    ...(dest.field !== undefined ? { field: dest.field } : {}),
    ...(dest.control ? { control: dest.control } : {}),
    label: dest.control === 'alt' ? `${label} alt text` : label
  });
  showElement(state, { kind: 'element', owner, nodeId }, sidebar, focus);
}

/** Frames to wait for the Inspector of a new selection (or the post writer) to show a control, before giving up quietly. */
const REVEAL_FRAMES = 60;

/** A picture field's button that chooses another (see ImageEditor). */
const CHANGE_PICTURE = '.insp-image-acts button:not([disabled])';

/** An entry's fields the post writer edits, by the control that edits each (see PostWriter). */
export const POST_FIELDS: Record<string, string> = {
  title: '.post-title-input',
  author: '[data-entry-field="author"] input',
  excerpt: '[data-entry-field="excerpt"] textarea',
  featuredImage: `[data-entry-field="featuredImage"] ${CHANGE_PICTURE}`,
  // A decorative featured image has no words to write: its Decorative switch, where it is described again (#4143).
  featuredImageAlt:
    ':is([data-entry-field="featuredImageAlt"] :is(input, textarea), [data-entry-field="featuredImage"][data-decorative] [role="switch"])',
  // One line that wraps (#5234): a textarea.
  seoTitle: '[data-entry-field="seoTitle"] textarea',
  seoDescription: '[data-entry-field="seoDescription"] textarea',
  canonical: '[data-entry-field="canonical"] input',
  socialTitle: '[data-entry-field="socialTitle"] textarea',
  socialDescription: '[data-entry-field="socialDescription"] textarea',
  socialImage: `[data-seo-field="socialImage"] ${CHANGE_PICTURE}`,
  structuredType: '[data-entry-field="structuredType"] select'
};

/** Focus a field of the open post once the writer shows it, its details opened first when it is one of them. */
/**
 * Focus a control once it shows, within REVEAL_FRAMES frames; nothing when it never does, or once the author has put
 * focus somewhere other than where it was (`from`, gone with its dialog).
 */
/** The first of `selectors` on screen once it is, in their order: one put away (a hidden sidebar) is passed over. */
function focusWhenShown(selectors: string | string[], from: Element | null) {
  let frames = 0;
  const step = () => {
    const now = document.activeElement;
    if (now && now !== document.body && now !== from) return;
    const el = (Array.isArray(selectors) ? selectors : [selectors])
      .map((s) => document.querySelector<HTMLElement>(s))
      .find((e) => !!e && e.getClientRects().length > 0);
    if (!el) return void (++frames < REVEAL_FRAMES && requestAnimationFrame(step));
    // A field whose controls are all locked is no control itself.
    if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.tabIndex = -1;
    el.focus();
  };
  requestAnimationFrame(step);
}

function revealInWriter(control: string | string[], field?: string, still: () => boolean = () => true, inInspector = false) {
  let frames = 0;
  // Asked for even when the dock is open: focus writing puts it out of sight, and asking for a panel ends that mode.
  if (inInspector) setState({ rightTab: 'inspect', dockOpen: true });
  const find = (selector: string) =>
    document.querySelector<HTMLElement>(`${inInspector ? '.post-inspector' : '.post-writer-holder'}:not([hidden]) ${selector}`);
  const step = () => {
    // Another post opened meanwhile: its fields are not this one's.
    if (!still()) return;
    // Its control, the first of them in their order that shows, else, on the last frame, the field holding it.
    const el =
      (Array.isArray(control) ? control : [control]).map(find).find((e) => !!e) ??
      (field && frames === REVEAL_FRAMES - 1 ? find(field) : null);
    if (!el) return void (++frames < REVEAL_FRAMES && requestAnimationFrame(step));
    // The writer's settings are closed Sections (kept mounted): the one holding the field opens, then it is shown.
    const body = el.closest<HTMLElement>('.section-body[hidden]');
    if (body?.id) document.querySelector<HTMLButtonElement>(`.section-head[aria-controls="${CSS.escape(body.id)}"]`)?.click();
    requestAnimationFrame(() => {
      if (!still() || !el.isConnected) return;
      el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      el.focus({ preventScroll: true });
      // One that takes no focus (the field itself, or a control locked to read) is still where the keyboard goes on from.
      if (el.contains(document.activeElement)) return;
      const holder =
        el.closest<HTMLElement>('[data-field], [data-entry-value], [data-entry-field], [data-seo-field]') ?? el.parentElement ?? el;
      // A list row's is a wrapper with no box of its own (display: contents), which can't take focus.
      const box = holder.getClientRects().length ? holder : ((holder.firstElementChild as HTMLElement | null) ?? holder);
      box.tabIndex = -1;
      box.focus({ preventScroll: true });
    });
  };
  requestAnimationFrame(step);
}

/**
 * Open a section of the Inspector once the new selection's Inspector shows it, then scroll to and focus one control
 * in it. Nothing happens when it never shows (the selection changed again, say).
 */
function revealWhenShown(section: string, control: string, still: () => boolean = () => true, gone?: () => void) {
  let frames = 0;
  const step = () => {
    if (!still()) return;
    if (document.querySelector(`#dock-panel-inspect ${control}`)) return openSection(section, { focus: control });
    // Opened while waiting: a section closed before shows its controls only once it is open.
    openSection(section, { scroll: false });
    if (++frames < REVEAL_FRAMES) requestAnimationFrame(step);
    else gone?.();
  };
  requestAnimationFrame(step);
}
