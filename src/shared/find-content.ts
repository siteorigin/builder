/**
 * Find and replace across the site's content: the words visitors read and where links go, on every page and in the
 * shared header and footer, each labelled by page, section and field. A replacement is one batch of ordinary edits,
 * reviewed against a dry run first, so it undoes in one step and shows every text and destination it changes.
 */
import { AUTHOR_ID_RE, creditTextProblem, entryByline, isProfileCredit, projectAuthors } from './authors';
import { RSS_HREF } from '@shared/rss-files';
import { storefrontPath } from '@shared/storefront/routes';
import type { EditorDestination } from '@shared/api';
import type {
  EntryAuthorCredit,
  ElementRef,
  GraphNode,
  ImageValue,
  InstanceNode,
  LinkValue,
  ListFieldSchema,
  ListItem,
  NodeTree,
  OwnerRef,
  PageDoc,
  ProjectState,
  RichListType,
  RichSpan,
  RichText
} from '@shared/types';
import { isBinding, MAX_LIST_FIELD_ROWS } from '@shared/types';
import { validateOperation, type EditOperation } from '@shared/ops';
import { articleProblem, cleanBlocks, cleanSpans, isImageBlock, isTextBlock, spanRuns, toRichText } from '@shared/richtext';
import {
  archivePages,
  authorArchiveKey,
  authorArchiveRoutes,
  collectionIndexRoutes,
  termArchiveKey,
  termArchiveRoutes
} from '@shared/archives';
import { describedImage, pictureImage, renderedContent, type ContentSource, type RenderedContent } from '@generator/checks';
import { applyOperations } from '@pipeline/apply';
import { BUSINESS_DETAILS, DETAIL_NAMES, detailTexts, says } from '@engine/business-details';
import { normalizeImage, normalizeLink, normalizeScalar } from '@engine/values';
import { childLists, displayName, itemLinkPairs, itemSharedTexts, propLinkPairs } from '@engine/tree';
import { partIdFor } from '@shared/model';
import { labelKeyFor } from '@shared/component-props';
import { fold, foldedRanges } from '@shared/fold';
import { columnTitle, readTable, rowTitle } from '@shared/table-editor';
import { isShellPart, pageShowing, pagesShowing, shellCollections } from '@shared/page-shell';
import { shellLanguages } from '@shared/shell-languages';
import {
  SAMPLE_CONTACT,
  SAMPLE_CONTACT_VALUES,
  SAMPLE_PATTERNS,
  copiedRecipients,
  dialsSample,
  linkRecipients,
  type SampleContactKind
} from '@shared/sample-contact';
import {
  contactInLink,
  contactKey,
  dialString,
  followText,
  numbersInText,
  sameContact,
  type Contact,
  type NumberSpan
} from '@shared/contact-links';
import { publishedState } from '@engine/published-state';
import {
  collectionHasBody,
  entryRoute,
  findEntry,
  hasArchivePages,
  hasDetailPages,
  isSyncedCollection,
  orderedEntries
} from '@shared/collections';
import { TEXT_LIMITS } from '@shared/text-limits';
import { featuredPicture, storedPicture } from '@shared/entry-fields';
import { galleryRows } from '@shared/gallery-field';
import { listItemImage, listRowTitle } from '@shared/fields';
import { isCellValue, listCellText, listFieldProp, listFieldRows } from '@shared/list-field';
import { brandLabel, brandPlacements, followsSiteName, siteNameText, BRAND_PROP } from '@shared/site-name';
import {
  HOLDING_MESSAGE_MAX,
  HOLDING_TITLE_MAX,
  holdingMessageText,
  holdingTitleText,
  ownHoldingText,
  shownPageMode
} from '@shared/site-visibility';
import { CONTENT_MODE_UNLOCK, contentModeOn } from '@shared/content-mode';
import { ADDRESS_PARTS, patchIdentity, sitePublisher, type AddressPart, type IdentityPatch } from '@shared/site-identity';
import { walkCount } from '@shared/perf-walks';
import { eachStateDay, generationDay, scheduleClock } from '@shared/generation-day';

/** A collection entry, as the owner of its title, excerpt and text: `id` is the entry's. */
export interface EntryOwner {
  kind: 'entry';
  id: string;
  collectionId: string;
}

/** The site's own details (its name, default description and publisher), as the owner of the settings that hold them. */
export interface SiteOwner {
  kind: 'site';
  id: 'site';
}

/** Where a field of the site is kept: a page, the shared header or footer, a layout, a component, an entry, or the site's details. */
export type ContentOwner = OwnerRef | EntryOwner | SiteOwner;

/**
 * A setting that holds words visitors or search engines read outside the page itself, and the edit that changes it:
 * the site's name and default description, the title and message of the page shown in the site's place, or a page's
 * search title and description. A post's are entry fields.
 */
export type ContentSetting =
  | { kind: 'site'; field: 'name' | 'description' | 'holdingTitle' | 'holdingMessage' }
  | { kind: 'page'; pageId: string; field: 'seoTitle' | 'description' | 'socialTitle' | 'socialDescription' }
  /** A detail of the site's publisher (Site details, Published by). */
  | { kind: 'identity'; field: IdentityTextField }
  /** A public detail of one of the site's authors (#4332): what every post crediting them shows. */
  | { kind: 'author'; authorId: string; field: AuthorTextField };

/** The details of an author of the site's directory Find reads: their name, role and bio. */
export type AuthorTextField = 'name' | 'role' | 'bio';
const AUTHOR_TEXT: Array<[AuthorTextField, string]> = [
  ['name', 'Name'],
  ['role', 'Role'],
  ['bio', 'Bio']
];

/**
 * The publisher's details Find reads as text: its name and contact details, a local business's postal address in parts
 * (#6372), hours note and price range, each one line, and its service areas and opening periods, one per line. The rest
 * are addresses, images and positions.
 */
export type IdentityTextField = 'name' | 'address' | AddressPart | 'telephone' | 'email' | 'hoursNote' | 'priceRange' | IdentityListField;

/** The publisher's details kept as lists of lines: a local business's service areas and opening periods. */
type IdentityListField = 'areaServed' | 'openingHours';
const IDENTITY_LISTS: Array<[IdentityListField, string]> = [
  ['areaServed', 'Service area'],
  ['openingHours', 'Opening hours']
];
const BUSINESS_TEXT: Array<['hoursNote' | 'priceRange', string]> = [
  ['hoursNote', 'Hours note'],
  ['priceRange', 'Price range']
];
const isAddressPart = (field: IdentityTextField) => (ADDRESS_PARTS as readonly string[]).includes(field);
const isIdentityList = (field: IdentityTextField): field is IdentityListField => field === 'areaServed' || field === 'openingHours';

/**
 * The fields of an entry Find reads: its title, excerpt and text, its own search title and description, a custom
 * field's value, and its pictures' alternative text (#4140): the featured image's, and a picture's in its text.
 */
export type EntryField =
  | 'title'
  | 'author'
  | 'excerpt'
  | 'body'
  | 'seoTitle'
  | 'seoDescription'
  | 'socialTitle'
  | 'socialDescription'
  | 'value'
  | 'featuredImageAlt'
  | 'pictureAlt';

/** One field of the site that shows content: a text, a button's label, a list item's field, or a destination. */
export interface ContentField {
  /** Names this field in any revision of the project: its document, node and where in that node it is stored. */
  key: string;
  owner: ContentOwner;
  /** The page or shell node: the content's own node, or the placement that shows it. For an entry, the entry's ID. */
  nodeId: string;
  kind: 'text' | 'link';
  value: unknown;
  rich: boolean;
  /** Rich text whose inline links render as links (and so are destinations to search). */
  richLinks: boolean;
  plainAs?: RichListType;
  /** Where to change it. None: fixed in a component's design. */
  source?: ContentSource;
  /** A custom code component's property: found and opened, but changed in the inspector. */
  custom?: boolean;
  /** Shown by a list of posts from a collection entry, and changed there. */
  computed?: boolean;
  defNodeId?: string;
  itemPath?: string[];
  direct: boolean;
  /** The page's title, or Header / Footer. */
  where: string;
  /** For the shared header and footer: how many pages show it (0 when only collection pages do). */
  sharedPages?: number;
  /** For the shared header and footer: the names of the collections whose pages show it too. */
  sharedCollections?: string[];
  /** The section on the page (or the header or footer itself) it belongs to. */
  section: string;
  /** The field, as the inspector names it: "Heading", "Contact links › Email › Destination". */
  label: string;
  /** A collection entry's title, excerpt, text or search setting, changed with an entry edit (or, synced from a source, not here). */
  /**
   * `problem`: why an entry's text is found but never written back from here (see textProblem); `unreadable` when the
   * writer cannot show it either, so it is read-only in the editor.
   */
  entry?: {
    collectionId: string;
    entryId: string;
    field: EntryField;
    /** For `field: 'value'`: the custom field's name. */ valueName?: string;
    /** For a list field (#6407): the row the value is in, by its ID, and the row's cell. `value` is that cell's alone. */
    row?: { id: string; cell: string };
    draft: boolean;
    synced: boolean;
    problem?: string;
    unreadable?: boolean;
  };
  /** A site or page setting, changed with a site or page edit, and where it is changed by hand. */
  setting?: ContentSetting;
  destination?: EditorDestination;
  /** Why none of its words can be replaced: a site setting Content mode protects. */
  held?: string;
  /**
   * The alternative text of an image (#4140), which `value` holds as words: `image` is the image as stored, written
   * back whole with its new words; for a picture in an entry's text, `picture` counts it among the text's pictures
   * (from 1), as the writer shows them. `decorative`: listed by `contentFields`' `alts: 'all'` (#4143), a picture a
   * screen reader passes over, marked so or made so where it shows (the header's logo beside the site's name). Listed
   * by `alts: 'all'` too: `block`, a picture in an entry's text by its place among the text's blocks, changed alone
   * with `bodyPicture`, the words around it as stored; `item`, a gallery's photo or a list row's picture, by the row's
   * id, whose words are changed where the entry's field shows it.
   */
  alt?: { image?: ImageValue; picture?: number; decorative?: true; block?: number; item?: string };
}

/** A searchable run of one field: its text, a block or list item of rich text, a destination. */
interface Part {
  path: string;
  kind: 'text' | 'link';
  text: string;
  /** Characters shown before the stored value (the # of a section link). */
  offset?: number;
  /** Why matches in it cannot be replaced from here. */
  blocked?: string;
  /** Rich text: its block, list item and spans; for a link, the first span of the linked run. */
  block?: number;
  item?: number;
  spans?: RichSpan[];
  span?: number;
  /** For a link in rich text: the span after its linked run. */
  spanEnd?: number;
}

export interface ContentMatch {
  /** Names this match: its field, the part of the field and where in it the match starts. */
  id: string;
  field: ContentField;
  part: string;
  kind: 'text' | 'link';
  start: number;
  end: number;
  /** The words around the match, for the result list. */
  before: string;
  match: string;
  after: string;
  /** Why this match cannot be replaced here. It can still be opened. */
  blocked?: string;
  /** Held because only a live session's host can change it (find-guest.ts), whatever else would hold it. */
  hostOnly?: boolean;
  /** For a match in an entry's text: where its words are in the writer, to select there (see entryTextAt). */
  writer?: EntryTextAt;
  /**
   * A call link's own new number (see callLinksLeft), or the new number a label shows for its changed call link (see
   * callLabelsLeft), put there in place of the words the batch replaces with.
   */
  to?: string;
}

/**
 * Words of an entry's text as the writer draws it: the paragraph or list item (by block and item), where the words
 * are in it (a line break counts as one character), and the words themselves, to find them again if the text moved.
 */
export interface EntryTextAt {
  block: number;
  item?: number;
  start: number;
  end: number;
  words: string;
}

export interface FindOptions {
  matchCase?: boolean;
  /** Only where the words stand on their own: not inside a longer word ("art" never in "party"). */
  wholeWord?: boolean;
  /** Stop after this many matches. */
  limit?: number;
}

const own = <T>(rec: Record<string, T>, key: string): T | undefined => (Object.hasOwn(rec, key) ? rec[key] : undefined);
/** The indexes' addresses, worked out once for each snapshot searched (a snapshot never changes). */
const indexRoutes = new WeakMap<ProjectState, Record<string, string>>();
const indexRoute = (state: ProjectState, id: string): string | undefined => {
  let routes = indexRoutes.get(state);
  if (!routes) indexRoutes.set(state, (routes = collectionIndexRoutes(state)));
  return own(routes, id);
};
const termRoutes = eachStateDay<Record<string, string>>();
/** The address of a link's term archive (#3140), while the website has it. */
const termRoute = (state: ProjectState, id: string, term: NonNullable<LinkValue['term']>): string | undefined =>
  own(
    termRoutes(state, () => termArchiveRoutes(archivePages(state))),
    termArchiveKey(id, term)
  );
const authorRoutes = eachStateDay<Record<string, string>>();
/** The address of a link's author archive (#4338), while the website has it. */
const authorRoute = (state: ProjectState, id: string, authorId: string): string | undefined =>
  own(
    authorRoutes(state, () => authorArchiveRoutes(archivePages(state))),
    authorArchiveKey(id, authorId)
  );
const isLink = (v: unknown): v is LinkValue =>
  !!v && typeof v === 'object' && typeof (v as LinkValue).type === 'string' && typeof (v as LinkValue).target === 'string';
const sameLink = (a: LinkValue | undefined, b: LinkValue | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const oneLine = (t: string) => t.replace(/\s+/g, ' ');
/** A line break inside rich text, shown where text is shown on one line, so a change that only adds or removes one shows. */
const breaksShown = (t: string) => t.replace(/[ \t]*\n[ \t]*/g, ' ↵ ');
/** Text as a page shows it: the whitespace HTML collapses, collapsed (a non-breaking space is deliberate and stays). */
const shownText = (t: string) => t.replace(/[ \t\r\n\f]+/g, ' ').replace(/^ | $/g, '');

function sourceKey(c: RenderedContent): unknown[] {
  const s = c.source;
  if (!s) return ['design', c.at ?? null];
  if (s.kind === 'tableColumn') return ['tableColumn', s.prop, s.columnId];
  if (s.kind === 'tableCell') return ['tableCell', s.prop, s.rowId, s.columnId];
  return s.kind === 'node' ? ['node', s.field] : ['prop', s.prop, s.itemId ?? null, s.field ?? null];
}

/** Each node's top-level ancestor in its tree, for the section it belongs to. */
function sectionsOf(tree: NodeTree): (id: string) => string {
  const parent = new Map<string, string>();
  for (const n of Object.values(tree.nodes)) for (const cl of childLists(n)) for (const c of cl.ids) parent.set(c, n.id);
  return (id) => {
    let cur = id;
    for (let guard = 0; parent.has(cur) && guard < 100; guard++) cur = parent.get(cur)!;
    return cur;
  };
}

/** The items a placement's list shows: its own, or the default ones it has not changed. */
function listItems(inst: InstanceNode, prop: string, schemaDefault: unknown): ListItem[] {
  const v = own(inst.props, prop);
  return (Array.isArray(v) ? v : Array.isArray(schemaDefault) ? schemaDefault : []) as ListItem[];
}

/** A list item's title on one line, a long one cut at a word and said to be cut. */
function cutTitle(title: string): string {
  const line = oneLine(title.trim());
  return line.length > 40 ? `${line.slice(0, 40).replace(/\s+\S*$/, '')}…` : line;
}

/** The field's name as the inspector shows it, and the rich text kind its plain lines take. */
function fieldLabel(state: ProjectState, tree: NodeTree, c: RenderedContent): { label: string; plainAs?: RichListType } {
  const node = own(tree.nodes, c.nodeId);
  const s = c.source;
  if (!node) return { label: c.kind === 'link' ? 'Destination' : 'Text' };
  if (!s) {
    const def = node.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
    return { label: `${c.alt ? 'Image' : c.kind === 'link' ? 'Link' : 'Text'} in the ${def?.name ?? 'component'} design` };
  }
  if (s.kind === 'node') {
    const name = displayName(state, node);
    if (node.kind === 'link') return { label: `${name} ${s.field === 'link' ? 'destination' : 'label'}` };
    return { label: name };
  }
  const def = node.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
  const schema = def ? own(def.properties, s.prop) : undefined;
  if (!schema) return { label: s.prop };
  // A table's column name, or a cell by its column and its row's name ("Table › Price › Monday, Clay").
  if (s.kind === 'tableColumn' || s.kind === 'tableCell') {
    if (schema.type !== 'table' || node.kind !== 'instance') return { label: schema.label };
    const table = readTable(own(node.props, s.prop) ?? schema.default, schema.default);
    const ci = table.columns.findIndex((c) => c.id === s.columnId);
    const column = ci >= 0 ? columnTitle(table.columns[ci], ci) : 'Column';
    if (s.kind === 'tableColumn') return { label: `${schema.label} › Column name › ${column}` };
    const ri = table.rows.findIndex((r) => r.id === s.rowId);
    return { label: `${schema.label} › ${column} › ${ri >= 0 ? rowTitle(table, table.rows[ri], ri) : 'Row'}` };
  }
  if (!s.itemId && s.field !== undefined && schema.type === 'object') {
    const field = own(schema.fields, s.field);
    return {
      label: field ? `${schema.label} ${field.label.toLowerCase()}` : schema.label,
      plainAs: field?.type === 'richtext' ? field.plainAs : undefined
    };
  }
  if (!s.itemId || schema.type !== 'list' || node.kind !== 'instance')
    return { label: schema.label, plainAs: schema.type === 'richtext' ? schema.plainAs : undefined };
  const items = listItems(node, s.prop, schema.default);
  const i = items.findIndex((x) => x?.id === s.itemId);
  const titled = i >= 0 ? items[i][schema.titleField ?? 'label'] : undefined;
  const title = (typeof titled === 'string' && cutTitle(titled)) || `${schema.itemLabel} ${i + 1}`;
  const field = s.field ? own(schema.fields, s.field) : undefined;
  return {
    label: `${schema.label} › ${title} › ${field?.label ?? s.field}`,
    plainAs: field?.type === 'richtext' ? field.plainAs : undefined
  };
}

/**
 * Every field of the site that shows content, in reading order: the site's name and description, the shared header,
 * each page (its search title and description after its content), the shared footer, then each collection's entries,
 * by their title, excerpt, text and search settings. The header or footer is left out when no page shows it.
 * `wholeText`, with `alts: 'all'`: a picture in an entry's text is changed with the text, as Find changes it, for a
 * live session's copy editor, who may write the text but not one picture of it alone (that says whether it is
 * decorative, #2786).
 */
export function contentFields(state: ProjectState, opts: { alts?: true | 'all'; wholeText?: boolean } = {}): ContentField[] {
  const parts = contentFieldsInParts(state, opts);
  for (;;) {
    const step = parts.next();
    if (step.done) return step.value;
  }
}

/**
 * contentFields, listed a part at a time: it yields after each page or shared part and before each entry, so a caller
 * listing a large site away from the editor's thread can stop between parts (the command menu's search, #4298).
 */
export function* contentFieldsInParts(
  state: ProjectState,
  { alts = true, wholeText = false }: { alts?: true | 'all'; wholeText?: boolean } = {}
): Generator<void, ContentField[], void> {
  const all = alts === 'all';
  const out = siteFields(state);
  for (const t of fieldTrees(state, true)) {
    yield;
    // One at a time: a tree of many tables can list more fields than one call takes arguments.
    for (const f of treeFields(state, t, true, alts)) out.push(f);
  }
  yield* entryFields(state, all, all && !wholeText, out);
  // The site's author directory (#4332), after the entries that credit them.
  for (const f of authorFields(state)) out.push(f);
  return out;
}

/** A setting's field: plain text, changed by a site or page edit and opened where it is set by hand. */
function settingField(
  key: unknown[],
  owner: SiteOwner | OwnerRef,
  nodeId: string,
  value: unknown,
  where: string,
  section: string,
  label: string,
  setting: ContentSetting,
  destination: EditorDestination
): ContentField {
  return {
    key: JSON.stringify(key),
    owner,
    nodeId,
    kind: 'text',
    value,
    rich: false,
    richLinks: false,
    direct: false,
    where,
    section,
    label,
    setting,
    destination
  };
}

/**
 * The site's name, which the browser tab and search results show, the description pages without their own use, and
 * the publisher's details (Published by) its structured data gives.
 */
function siteFields(state: ProjectState): ContentField[] {
  const owner: SiteOwner = { kind: 'site', id: 'site' };
  const fields: Array<['name' | 'description', string, string]> = [
    ['name', state.site.name, 'Site name'],
    ['description', state.site.description, 'Default search description']
  ];
  const site = fields
    .filter(([, value]) => typeof value === 'string' && value.trim())
    .map(([field, value, label]) =>
      settingField(
        ['site', 'site', field],
        owner,
        'site',
        value,
        'Site details',
        'Site details',
        label,
        { kind: 'site', field },
        { kind: 'site', field }
      )
    );
  return heldSettings(state, [...site, ...holdingFields(state, owner), ...identityFields(state, owner)]);
}

/** The site's settings are held in Content mode, which refuses the whole replacement that changes one. */
const heldSettings = (state: ProjectState, fields: ContentField[]): ContentField[] =>
  contentModeOn(state) ? fields.map((f) => ({ ...f, held: CONTENT_MODE_UNLOCK })) : fields;

/**
 * The author's own title and message of the holding page (Coming soon, Maintenance) or lock page (Password protected),
 * while the site shows it (#6501). A Public site shows neither, and the defaults are not stored words to change.
 */
function holdingFields(state: ProjectState, owner: SiteOwner): ContentField[] {
  const mode = shownPageMode(state.site);
  if (!mode) return [];
  const page = mode === 'password' ? 'Lock page' : 'Holding page';
  const own = ownHoldingText(state.site);
  const fields: Array<['holdingTitle' | 'holdingMessage', string, string]> = [
    ['holdingTitle', own.title, `${page} title`],
    ['holdingMessage', own.message, `${page} message`]
  ];
  return fields
    .filter(([, value]) => value.trim())
    .map(([field, value, label]) =>
      settingField(
        ['site', 'site', field],
        owner,
        'site',
        value,
        'Site details',
        'Site visibility',
        label,
        { kind: 'site', field },
        { kind: 'site', field: 'visibility' }
      )
    );
}

/**
 * The publisher's details as Site details names them, in its order. The address's parts are read for a local business
 * only, which alone publishes them: each is found and replaced on its own, apart from the address line the site shows.
 */
const IDENTITY_TEXT: Array<[Exclude<IdentityTextField, IdentityListField | 'hoursNote' | 'priceRange'>, string]> = [
  ['name', 'Name'],
  ['address', 'Address'],
  ['streetAddress', 'Street address'],
  ['addressLocality', 'City or locality'],
  ['addressRegion', 'Region'],
  ['postalCode', 'Postal code'],
  ['addressCountry', 'Country'],
  ['telephone', 'Telephone'],
  ['email', 'Email']
];

/**
 * The publisher's name and contact details, and a local business's address parts, service areas, opening periods, hours
 * note and price range, as stored: a file edited by hand can hold anything, and only text is read. Each list is one field (each line searched on its
 * own), so a period removed or merged is reviewed as a change of the hours, not of the next period. Lists another
 * kind of publisher keeps are not published, so not found.
 */
function identityFields(state: ProjectState, owner: SiteOwner): ContentField[] {
  const raw: unknown = state.site.identity;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const identity = raw as Partial<Record<string, unknown>>;
  const destination: EditorDestination = { kind: 'site', field: 'identity' };
  const field = (name: IdentityTextField, value: unknown, label: string) =>
    settingField(
      ['site', 'identity', name],
      owner,
      'site',
      value,
      'Site details',
      'Published by',
      label,
      { kind: 'identity', field: name },
      destination
    );
  const out: ContentField[] = [];
  const local = identity.kind === 'LocalBusiness';
  for (const [name, label] of IDENTITY_TEXT) {
    if (!local && isAddressPart(name)) continue;
    const value = identity[name];
    if (typeof value === 'string' && value.trim()) out.push(field(name, value, label));
  }
  // One line written by hand as text, not a list, is published as the list of it.
  for (const [name, label] of IDENTITY_LISTS) {
    const stored = identity[name];
    const lines: unknown[] = !local ? [] : Array.isArray(stored) ? stored : typeof stored === 'string' ? [stored] : [];
    if (lines.some((v) => typeof v === 'string' && v.trim())) out.push(field(name, lines, label));
  }
  // The note said with the hours and the price range, which another kind of publisher does not publish either.
  for (const [name, label] of BUSINESS_TEXT) {
    const value = identity[name];
    if (local && typeof value === 'string' && value.trim()) out.push(field(name, value, label));
  }
  return out;
}

/**
 * The site's authors' public details (#4332), each read once from the directory, by name: the name every post crediting
 * them shows, which a replacement renames (their address stays as it is), and their role and bio. Retired authors too,
 * whose posts still show them.
 */
function authorFields(state: ProjectState): ContentField[] {
  const owner: SiteOwner = { kind: 'site', id: 'site' };
  const authors = Object.values(projectAuthors(state)).sort(
    (a, b) => String(a.name).localeCompare(String(b.name)) || a.id.localeCompare(b.id)
  );
  const out: ContentField[] = [];
  for (const a of authors) {
    const where = (typeof a.name === 'string' && a.name.trim()) || 'Unnamed author';
    for (const [field, label] of AUTHOR_TEXT) {
      const value: unknown = a[field];
      if (typeof value !== 'string' || !value.trim()) continue;
      out.push(
        settingField(
          ['author', a.id, field],
          owner,
          'site',
          value,
          where,
          'Authors',
          label,
          { kind: 'author', authorId: a.id, field },
          { kind: 'author', authorId: a.id, field }
        )
      );
    }
  }
  return out;
}

/**
 * An entry's credits as Find reads them (#4332): each name written out, as written, and each author of the directory as
 * `{ authorId, name }`, their name now, which Find reads in the directory instead (authorFields), never here. Null when it
 * writes out no name, so there is nothing of its own to find, and when a credit is neither, or an author's ID is not
 * one (a hand edit): a write of the whole list would carry it, and the project refuses that.
 */
function entryCredits(state: ProjectState, e: { authors?: unknown }): unknown[] | null {
  if (!Array.isArray(e.authors)) return null;
  const authors = projectAuthors(state);
  const credits: unknown[] = [];
  for (const c of e.authors as unknown[]) {
    if (isProfileCredit(c)) {
      // An ID the directory lacks is kept as it is, as the project keeps one an entry already has; one that is no ID at
      // all is refused, with the whole list.
      if (!AUTHOR_ID_RE.test(c.authorId)) return null;
      const name = Object.hasOwn(authors, c.authorId) ? authors[c.authorId].name : '';
      credits.push({ authorId: c.authorId, name: typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '' });
      continue;
    }
    const credit = c && typeof c === 'object' ? (c as { credit?: unknown }).credit : undefined;
    if (typeof credit !== 'string') return null;
    credits.push(credit);
  }
  return credits.some((c) => typeof c === 'string' && c.trim()) ? credits : null;
}

/** An entry's credits as Find read them (entryCredits), as its byline reads: every name, in order. */
const creditsShown = (credits: unknown[]): string =>
  credits
    .map((c) => (typeof c === 'string' ? c : c && typeof c === 'object' ? String((c as { name?: unknown }).name ?? '') : ''))
    .map((t) => t.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(', ');

/** A page's own search and sharing words, as written: one it leaves empty shows a default, found where that is kept. */
function pageSeoFields(state: ProjectState, id: string): ContentField[] {
  const page = state.pages[id];
  const fields: Array<
    [
      'seoTitle' | 'description' | 'socialTitle' | 'socialDescription',
      string | undefined,
      string,
      'title' | 'description' | 'socialTitle' | 'socialDescription'
    ]
  > = [
    ['seoTitle', page.seo?.title, 'Search title', 'title'],
    ['description', page.seo?.description, 'Search description', 'description'],
    ['socialTitle', page.seo?.socialTitle, 'Sharing title', 'socialTitle'],
    ['socialDescription', page.seo?.socialDescription, 'Sharing description', 'socialDescription']
  ];
  return fields
    .filter(([, value]) => typeof value === 'string' && value.trim())
    .map(([field, value, label, seoField]) =>
      settingField(
        ['page', id, 'seo', field],
        { kind: 'page', id },
        id,
        value!,
        page.title,
        'Search & sharing',
        label,
        { kind: 'page', pageId: id, field },
        { kind: 'pageSeo', pageId: id, field: seoField }
      )
    );
}

/** A tree whose fields contentFields lists: a page, the shared header or footer, or a collection's layout. */
interface FieldTree {
  owner: OwnerRef;
  tree: NodeTree;
  where: string;
  /** For the shared header and footer, how many pages show it. */
  shared?: number;
  /** For the shared header and footer, the collections whose pages show it (every collection page shows both). */
  collections?: string[];
}

/** The fields the pages and the shared header and footer show, in reading order; `seo` adds each page's search settings. */
/** The trees contentFields reads, in reading order: the header, the pages in the site's order, the footer, then layouts. */
function fieldTrees(state: ProjectState, layouts: boolean): FieldTree[] {
  const pages = state.site.pageOrder.filter((id) => own(state.pages, id));
  const headerPages = pagesShowing(state, 'header').length;
  const footerPages = pagesShowing(state, 'footer').length;
  // A collection's entry, index and archive pages show both shared parts, whichever pages hide them (#6351).
  const collections = shellCollections(state, 'footer').map((c) => c.name);
  const trees: FieldTree[] = [];
  if (headerPages || collections.length)
    trees.push({
      owner: { kind: 'shell', id: 'header' },
      tree: state.site.shell.header,
      where: 'Header',
      shared: headerPages,
      collections
    });
  for (const id of pages) trees.push({ owner: { kind: 'page', id }, tree: state.pages[id], where: state.pages[id].title });
  if (footerPages || collections.length)
    trees.push({
      owner: { kind: 'shell', id: 'footer' },
      tree: state.site.shell.footer,
      where: 'Footer',
      shared: footerPages,
      collections
    });
  // Each collection's shared layouts: every entry's page, and the index and category archives the website has for it.
  // The sample-contact audit leaves them out: it reads what published pages show, and these show only with published entries.
  for (const id of layouts ? Object.keys(state.collections ?? {}).sort() : []) {
    const { settings } = state.collections[id];
    const layout = (tree: unknown): tree is NodeTree =>
      !!tree &&
      typeof tree === 'object' &&
      !!(tree as NodeTree).nodes &&
      typeof (tree as NodeTree).nodes === 'object' &&
      Array.isArray((tree as NodeTree).rootIds);
    if (hasDetailPages(settings) && layout(settings.template))
      trees.push({ owner: { kind: 'template', id }, tree: settings.template, where: `${settings.name} layout` });
    if (hasArchivePages(settings) && layout(settings.archiveTemplate))
      trees.push({ owner: { kind: 'archive', id }, tree: settings.archiveTemplate, where: `${settings.name} archive layout` });
  }
  return trees;
}

/**
 * The fields one of contentFields' trees shows, in reading order; `seo` adds a page's search settings, and `alts` its
 * images' alt text (left out of the sample contact audit, which reads what the page says).
 */
function treeFields(
  state: ProjectState,
  { owner, tree, where, shared, collections }: FieldTree,
  seo: boolean,
  alts: boolean | 'all' = true
): ContentField[] {
  const out: ContentField[] = [];
  const sectionOf = sectionsOf(tree);
  // A language's own version of a shared part shows on that language's collection pages alone (shared/shell-languages.ts).
  const byLanguage = collections?.length && isShellPart(owner.id) && shellLanguages(tree).length > 0 ? owner.id : null;
  const collectionsOf = (nodeId: string) =>
    byLanguage ? shellCollections(state, byLanguage, sectionOf(nodeId)).map((c) => c.name) : collections;
  for (const c of renderedContent(state, tree, { alts })) {
    const shownBy = shared !== undefined ? collectionsOf(c.nodeId) : undefined;
    // A version of its own that no page shows and no collection's pages pick is on no page of the website.
    if (shared === 0 && shownBy && !shownBy.length) continue;
    const root = own(tree.nodes, sectionOf(c.nodeId));
    const { label, plainAs } = fieldLabel(state, tree, c);
    const s = c.source;
    // An image's alt text opens at its description, rather than its picker (#4140).
    const altAt: EditorDestination | undefined =
      c.alt && (s?.kind === 'node' || s?.kind === 'prop')
        ? {
            kind: 'prop',
            owner,
            nodeId: c.nodeId,
            prop: s.kind === 'node' ? 'image' : s.prop,
            ...(s.kind === 'prop' && s.itemId ? { itemId: s.itemId } : {}),
            ...(s.kind === 'prop' && s.field !== undefined ? { field: s.field } : {}),
            control: 'alt'
          }
        : undefined;
    out.push({
      key: JSON.stringify([owner.kind, owner.id, c.nodeId, c.alt ? 'alt' : c.kind, ...sourceKey(c)]),
      owner,
      nodeId: c.nodeId,
      kind: c.kind,
      value: c.value,
      rich: !!c.rich,
      richLinks: !!c.richLinks,
      ...(plainAs ? { plainAs } : {}),
      ...(c.source ? { source: c.source } : {}),
      ...(c.custom ? { custom: true } : {}),
      ...(c.computed ? { computed: true } : {}),
      ...(c.defNodeId ? { defNodeId: c.defNodeId } : {}),
      ...(c.itemPath ? { itemPath: c.itemPath } : {}),
      direct: !!c.direct,
      where,
      ...(shared !== undefined ? { sharedPages: shared } : {}),
      ...(shownBy?.length ? { sharedCollections: shownBy } : {}),
      section: root ? displayName(state, root) : where,
      label: c.alt ? `${label} › Alt text` : label,
      ...(c.alt ? { alt: { image: c.alt, ...(c.decorative ? { decorative: true as const } : {}) } } : {}),
      // A layout is no page of its own: it opens in the collection's layout, on the element.
      ...(altAt
        ? { destination: altAt }
        : owner.kind === 'template' || owner.kind === 'archive'
          ? { destination: { kind: 'element' as const, owner, nodeId: c.nodeId } }
          : {})
    });
  }
  if (seo && owner.kind === 'page') out.push(...pageSeoFields(state, owner.id));
  return out;
}

const ENTRY_LABELS: Record<EntryField, string> = {
  title: 'Title',
  author: 'Author',
  excerpt: 'Excerpt',
  body: 'Text',
  seoTitle: 'Search title',
  seoDescription: 'Search description',
  socialTitle: 'Sharing title',
  socialDescription: 'Sharing description',
  value: 'Field',
  featuredImageAlt: 'Featured image › Alt text',
  pictureAlt: 'Picture › Alt text'
};

/**
 * The title, excerpt, text and own search title and description of every collection entry, collection by collection in the order their entries are listed.
 * Drafts are included, as draft pages are; a synced collection's entries are found but changed only at their source.
 * An entry's text is left out where its collection shows none (the writer hides it, and the website leaves it out).
 * `allAlts`: every picture's alt text, a decorative one's and one without words too (#4143). `alone`: a picture in the
 * text is changed by itself (`alt.block`), not with the text. Added to `out`, yielding before each entry.
 */
function* entryFields(state: ProjectState, allAlts: boolean, alone: boolean, out: ContentField[]): Generator<void, void, void> {
  const imageOf = allAlts ? pictureImage : describedImage;
  // By name, as the Content panel lists them.
  const collections = Object.values(state.collections ?? {}).sort(
    (a, b) => a.settings.name.localeCompare(b.settings.name) || a.settings.id.localeCompare(b.settings.id)
  );
  for (const c of collections) {
    const synced = isSyncedCollection(c.settings);
    // Search settings belong to an entry's own page: without detail pages nothing shows them, and the writer hides them.
    const paged = hasDetailPages(c.settings);
    const bodied = collectionHasBody(c.settings);
    for (const e of orderedEntries(c)) {
      yield;
      const where = (typeof e.title === 'string' && e.title.trim()) || 'Untitled entry';
      /** A picture's alt text (#4140), found as the site publishes it and changed with an entry edit. */
      const alt = (
        key: unknown[],
        field: EntryField,
        words: string,
        label: string,
        at: { image?: ImageValue; picture?: number; valueName?: string; block?: number; item?: string } = {},
        held?: { problem: string }
      ) =>
        // The image is kept for its picture; its words are `words` (the library's suggestion, for one without its own).
        out.push({
          key: JSON.stringify(['entry', c.settings.id, e.id, 'alt', ...key]),
          owner: { kind: 'entry', id: e.id, collectionId: c.settings.id },
          nodeId: e.id,
          kind: 'text',
          value: words,
          rich: false,
          richLinks: false,
          direct: false,
          where,
          section: c.settings.name,
          label,
          alt: {
            ...(at.image ? { image: at.image } : {}),
            ...(at.picture ? { picture: at.picture } : {}),
            ...(at.block !== undefined ? { block: at.block } : {}),
            ...(at.item !== undefined ? { item: at.item } : {}),
            ...(at.image?.decorative === true ? { decorative: true as const } : {})
          },
          entry: {
            collectionId: c.settings.id,
            entryId: e.id,
            field,
            ...(at.valueName ? { valueName: at.valueName } : {}),
            draft: e.draft !== false,
            synced,
            ...(held ? { problem: held.problem } : {})
          }
        });
      const fields: Array<[EntryField, unknown]> = [
        ['title', e.title],
        // The names its byline writes out (#4327), each on its own; the directory's authors are found there (#4332).
        ['author', entryCredits(state, e)],
        ['excerpt', e.excerpt],
        ...(bodied ? ([['body', e.body]] as Array<[EntryField, unknown]>) : []),
        ...(paged
          ? ([
              ['seoTitle', e.seo?.title],
              ['seoDescription', e.seo?.description],
              ['socialTitle', e.seo?.socialTitle],
              ['socialDescription', e.seo?.socialDescription]
            ] as Array<[EntryField, unknown]>)
          : [])
      ];
      for (const [field, value] of fields) {
        // The text is rich, as a page's is: its words, formatting and links, read and changed block by block.
        const rich = field === 'body';
        if (
          rich
            ? !(Array.isArray(value) ? value.length : typeof value === 'string' && value.trim())
            : field === 'author'
              ? !Array.isArray(value)
              : typeof value !== 'string' || !value.trim()
        )
          continue;
        const held = rich ? textProblem(state, value) : null;
        out.push({
          key: JSON.stringify(['entry', c.settings.id, e.id, 'text', field]),
          owner: { kind: 'entry', id: e.id, collectionId: c.settings.id },
          nodeId: e.id,
          kind: 'text',
          value,
          rich,
          richLinks: rich,
          direct: false,
          where: (typeof e.title === 'string' && e.title.trim()) || 'Untitled entry',
          section: c.settings.name,
          label: ENTRY_LABELS[field],
          entry: {
            collectionId: c.settings.id,
            entryId: e.id,
            field,
            draft: e.draft !== false,
            synced,
            ...(held ? { problem: held.problem, ...(held.unreadable ? { unreadable: true } : {}) } : {})
          }
        });
      }
      // Its custom fields: the words of a text or rich text field and the destination of a link field, in the order the collection lists them.
      for (const [name, schema] of Object.entries(c.settings.fields ?? {})) {
        // Listing every picture (#4143): a gallery's photos and a list's pictures, row by row, each changed in the
        // entry's field, where the row is.
        if (allAlts && (schema?.type === 'gallery' || schema?.type === 'list')) {
          const value: unknown = own(e.values ?? {}, name) ?? schema.default;
          const name_ = schema.label || name;
          const rows: Array<{ id: string; label: string; raw: unknown }> =
            schema.type === 'gallery'
              ? galleryRows(value).map((r, i) => ({ id: r.id, label: `${name_} › Photo ${i + 1}`, raw: r.image }))
              : // The rows the writer and the site show, numbered as they are.
                listFieldRows(schema, value).flatMap((item, i) =>
                  Object.entries(schema.fields).flatMap(([cell, cs]) =>
                    cs.type === 'image'
                      ? [
                          {
                            id: `${item.id}|${cell}`,
                            label: `${name_} › ${schema.itemLabel || 'Row'} ${i + 1} › ${cs.label || cell}`,
                            raw: own(item, cell) ?? cs.default
                          }
                        ]
                      : []
                  )
                );
          for (const r of rows) {
            const shown = imageOf(storedPicture(state, r.raw));
            if (shown)
              alt(
                ['value', name, r.id],
                'value',
                shown.alt,
                `${r.label} › Alt text`,
                {
                  image: { ...(r.raw && typeof r.raw === 'object' ? (r.raw as ImageValue) : {}), assetId: shown.assetId, alt: shown.alt },
                  valueName: name,
                  item: r.id
                },
                { problem: schema.type === 'gallery' ? GALLERY_PHOTO_HELD : LIST_PICTURE_HELD }
              );
          }
        }
        // A picture field's alt text: its own words, else the library's suggestion for the picture, as published.
        if (schema?.type === 'image') {
          const raw: unknown = own(e.values ?? {}, name) ?? schema.default;
          const shown = imageOf(storedPicture(state, raw));
          if (shown)
            alt(['value', name], 'value', shown.alt, `${schema.label || name} › Alt text`, {
              image: { ...(raw && typeof raw === 'object' ? (raw as ImageValue) : {}), assetId: shown.assetId, alt: shown.alt },
              valueName: name
            });
          continue;
        }
        const stored = own(e.values ?? {}, name);
        /** One value that holds words or goes somewhere: a field's own, or a cell's of one of its rows. */
        const put = (
          schema: { type: string; plainAs?: RichListType } | undefined,
          value: unknown,
          label: string,
          row?: { id: string; cell: string },
          listHeld?: { problem: string } | null
        ) => {
          if (!schema || (schema.type !== 'string' && schema.type !== 'richtext' && schema.type !== 'link')) return;
          const isLinkField = schema.type === 'link';
          const rich = schema.type === 'richtext';
          if (
            isLinkField
              ? !isLink(value)
              : rich
                ? !(Array.isArray(value) ? value.length : typeof value === 'string' && value.trim())
                : typeof value !== 'string' || !value.trim()
          )
            return;
          const held: { problem: string; unreadable?: boolean } | null | undefined = (rich ? textProblem(state, value) : null) ?? listHeld;
          out.push({
            key: JSON.stringify(['entry', c.settings.id, e.id, 'value', name, ...(row ? [row.id, row.cell] : [])]),
            owner: { kind: 'entry', id: e.id, collectionId: c.settings.id },
            nodeId: e.id,
            kind: isLinkField ? 'link' : 'text',
            value,
            rich,
            richLinks: rich,
            ...(rich && schema.plainAs ? { plainAs: schema.plainAs } : {}),
            direct: false,
            where,
            section: c.settings.name,
            label,
            entry: {
              collectionId: c.settings.id,
              entryId: e.id,
              field: 'value',
              valueName: name,
              ...(row ? { row } : {}),
              draft: e.draft !== false,
              synced,
              ...(held ? { problem: held.problem, ...(held.unreadable ? { unreadable: true } : {}) } : {})
            }
          });
        };
        // A list's rows (#6407), each cell on its own, in the order the writer shows them.
        if (schema?.type === 'list') {
          const rows = listFieldRows(schema, stored);
          const listHeld = rows.length ? listProblem(state, schema, stored, rows) : null;
          const list = listFieldProp(schema);
          rows.forEach((item, i) => {
            // Named as the writer heads the row.
            const title = cutTitle(listRowTitle(list, item, i, listItemImage(list, item, state.assets.assets)?.name));
            for (const [cell, cs] of Object.entries(schema.fields ?? {})) {
              // A row's text shows no section heading, picture or damaged block: written back, one a hand edit left there would go.
              const raw = item[cell];
              const shown = cs?.type === 'richtext' ? listCellText(raw) : raw;
              const partly = Array.isArray(raw) && Array.isArray(shown) && shown.length !== raw.length;
              put(
                cs,
                shown,
                `${schema.label || name} › ${title} › ${cs?.label || cell}`,
                { id: item.id, cell },
                listHeld ?? (partly ? LIST_HELD : null)
              );
            }
          });
          continue;
        }
        // A field the entry leaves unset shows its default, which is then what is found (and written back when changed).
        put(schema, stored === undefined ? schema?.default : stored, schema?.label || name);
      }
      // The featured image's alt text: the entry's own words, else the library's suggestion, as published.
      const featured = imageOf(featuredPicture(state, e));
      if (featured) alt(['featured'], 'featuredImageAlt', featured.alt, ENTRY_LABELS.featuredImageAlt, allAlts ? { image: featured } : {});
      // Each picture's in its text, numbered as the writer shows them: changed with the text, so held as its words are.
      // Changed alone (#4143), by its block, the text around it kept as stored, a picture is held only by text the
      // project can't store again (a damaged block), not by text the writer would tidy or can't show.
      if (bodied && Array.isArray(e.body) && e.body.length) {
        const damaged = (e.body as unknown[]).some((b) => !b || typeof b !== 'object');
        const held = !alone ? textProblem(state, e.body) : damaged ? (textProblem(state, e.body) ?? { problem: DAMAGED_TEXT }) : null;
        // Find leaves out text the writer can't show; the list of every picture lists its pictures, held.
        if (held?.unreadable && !allAlts) continue;
        let n = 0;
        (e.body as unknown[]).forEach((b, block) => {
          if (!b || typeof b !== 'object' || !isImageBlock(b as RichText[number])) return;
          n++;
          const shown = imageOf(b);
          if (shown)
            alt(
              ['picture', n],
              'pictureAlt',
              typeof shown.alt === 'string' ? shown.alt : '',
              `Picture ${n} in the text › Alt text`,
              { picture: n, ...(allAlts ? { image: shown } : {}), ...(alone ? { block } : {}) },
              held ?? undefined
            );
        });
      }
    }
  }
}

/**
 * Why an entry's text is found but never written back from here: the writer cannot show it (damaged by a hand edit), or
 * reading it would tidy away part of it (an empty picture, say), so writing it back would change more than the match.
 */
function textProblem(state: ProjectState, body: unknown): { problem: string; unreadable?: boolean } | null {
  const problem = articleProblem(body);
  if (problem) return { problem, unreadable: true };
  const changed = { problem: 'Replacing here would change more of this text than the match. Change it in the writer.' };
  // Read as Find reads it: changing it means a write-back changes more than the match.
  try {
    if (JSON.stringify(toRichText(body)) !== JSON.stringify(body)) return changed;
    // A picture the entry edit refuses (no longer in the library) would fail the whole batch, other matches and all.
    for (const b of body as RichText)
      if (isImageBlock(b)) normalizeImage({ assetId: b.assetId, alt: b.alt ?? '' }, state, 'A picture in this text');
  } catch (e) {
    return { problem: `${plainError(e)} Change it in the writer.` };
  }
  return null;
}

const LIST_HELD = { problem: 'Replacing here would change more of this list than the match. Change it in the writer.' };

/**
 * Why a list field's rows are found but never written back from here (#6407): a change to one cell stores the whole
 * list again, so a list holding something its readers pass over (a row without an ID, a damaged cell) would be refused,
 * or come back with more changed than the match. `rows` are the rows as they read now.
 */
function listProblem(state: ProjectState, schema: ListFieldSchema, stored: unknown, rows: ListItem[]): { problem: string } | null {
  const was = stored as Array<Record<string, unknown>>;
  const most = Math.min(schema.max ?? MAX_LIST_FIELD_ROWS, MAX_LIST_FIELD_ROWS);
  try {
    if (
      rows.length === was.length &&
      rows.length >= (schema.min ?? 0) &&
      rows.length <= most &&
      was.every((row) => Object.keys(row).every((k) => k === 'id' || Object.hasOwn(schema.fields, k))) &&
      // Each cell as the edit stores it: of its own kind, and no different for being stored again.
      rows.every((row, i) =>
        Object.entries(schema.fields).every(([k, cell]) => {
          const held = own(was[i], k);
          if (held !== undefined && !isCellValue(cell, held)) return false;
          // A picture marked neither decorative nor not (a hand edit) is refused with the list, though it reads as a picture.
          if (cell.type === 'image' && !['undefined', 'boolean'].includes(typeof (row[k] as ImageValue).decorative)) return false;
          return JSON.stringify(normalizeScalar(cell, row[k], state, cell.label, held)) === JSON.stringify(row[k]);
        })
      )
    )
      return null;
  } catch {
    // Refused as it is, whichever cell is changed.
  }
  return LIST_HELD;
}

/**
 * Text read as far as it can be, for text that is never written back (see textProblem): each paragraph's or list
 * item's words, whatever else it holds, so its matches are listed with why they are changed elsewhere.
 */
function looseText(v: unknown): RichText {
  if (typeof v === 'string') return [{ type: 'p', spans: [{ text: v }] }];
  if (!Array.isArray(v)) return [];
  // Each span's words (none when they are not text), and its link while it is one, so where it goes is found too.
  const spans = (v: unknown): RichSpan[] =>
    (Array.isArray(v) ? v : []).map((sp) => {
      const x = (sp && typeof sp === 'object' ? sp : {}) as { text?: unknown; link?: unknown };
      return { text: typeof x.text === 'string' ? x.text : '', ...(isLink(x.link) ? { link: x.link } : {}) };
    });
  return v.flatMap((b): RichText => {
    const x = (b && typeof b === 'object' ? b : {}) as { items?: unknown; spans?: unknown; rows?: unknown };
    // A table's cells read as a list's items do, one run each.
    const runs = Array.isArray(x.items) ? x.items : Array.isArray(x.rows) ? x.rows.flatMap((r) => (Array.isArray(r) ? r : [])) : null;
    return runs ? [{ type: 'ul', items: runs.map((it) => spans(it)) }] : [{ type: 'p', spans: spans(x.spans) }];
  });
}

/**
 * Names the page, shared part, entry, site details or author of the directory a field belongs to: one result group's
 * worth. An author's details are the site's (SiteOwner), each author a place of their own (#4332).
 */
export const placeKey = (f: ContentField): string =>
  f.setting?.kind === 'author' ? `author:${f.setting.authorId}` : `${f.owner.kind}:${f.owner.id}`;

/** A title as two places are compared by it: spacing and capitals alone don't tell them apart (nor does a screen reader). */
const titleAs = (t: string) => oneLine(t).trim().toLowerCase();

/** Where a place is: a page's or an entry's address, and for an entry without a page, its collection and slug. */
function placeAddress(state: ProjectState, owner: ContentOwner): string | undefined {
  if (owner.kind === 'page') return own(state.pages, owner.id)?.route;
  if (owner.kind === 'shell') return 'Shared';
  if (owner.kind === 'site') return 'Whole site';
  if (owner.kind !== 'entry') return undefined;
  const c = own(state.collections ?? {}, owner.collectionId);
  const entry = c && own(c.entries, owner.id);
  return entry ? (entryRoute(c, entry) ?? `${entry.slug} in ${c.settings.name}`) : undefined;
}

/**
 * What tells apart the places among `fields` that share a title, by place (see `placeKey`): each one's full address,
 * since a part of it may be the same for two of them. A place whose title is its own gets none. Two collections of
 * one name, without pages, can hold the same slug: their IDs are added.
 */
export function placeQualifiers(state: ProjectState, fields: ContentField[]): Map<string, string> {
  const places = new Map<string, ContentField>();
  for (const f of fields) if (!places.has(placeKey(f))) places.set(placeKey(f), f);
  const titled = new Map<string, ContentField[]>();
  for (const f of places.values()) {
    const title = titleAs(f.where);
    titled.set(title, [...(titled.get(title) ?? []), f]);
  }
  const out = new Map<string, string>();
  for (const alike of titled.values()) {
    if (alike.length < 2) continue;
    const found = alike.map((f) => ({
      f,
      // Two authors of one name are told apart by their archive page's address.
      at: f.setting?.kind === 'author' ? projectAuthors(state)[f.setting.authorId]?.slug : placeAddress(state, f.owner)
    }));
    for (const { f, at } of found) {
      if (!at) continue;
      // Compared as they are read: two collection names may differ only in their spacing.
      const same = f.owner.kind === 'entry' && found.filter((x) => x.at && titleAs(x.at) === titleAs(at)).length > 1;
      out.set(placeKey(f), same && f.owner.kind === 'entry' ? `${at} (${f.owner.collectionId})` : at);
    }
  }
  return out;
}

/** A destination as a visitor would read it, and as search finds it: an address, a number, a URL, a page's route. */
function linkPart(state: ProjectState, link: LinkValue, path: string): Part | null {
  switch (link.type) {
    case 'email':
    case 'tel':
    case 'url':
    // A hosted checkout's address (#5508), found and replaced as a web address is; the project checks what replaces it.
    case 'payment':
      return link.target ? { path, kind: 'link', text: link.target } : null;
    case 'anchor':
      return { path, kind: 'link', text: `#${link.target}`, offset: 1 };
    case 'page': {
      // A link to a page that is gone goes nowhere: the site shows only its words.
      const page = own(state.pages, link.target);
      if (!page) return null;
      return {
        path,
        kind: 'link',
        text: page.route + (link.anchor ? `#${link.anchor}` : ''),
        blocked: 'This goes to a page of the site. Choose another page for it in the inspector.'
      };
    }
    case 'entry': {
      // Found by the entry's address, while it has one; the entry is chosen in the inspector (or a post's writer).
      const found = findEntry(state, link.target);
      const route = found && entryRoute(found.collection, found.entry);
      return route
        ? {
            path,
            kind: 'link',
            text: route + (link.query ?? ''),
            blocked: 'This goes to an entry of the site. Choose another destination for it in the inspector.'
          }
        : null;
    }
    case 'collection': {
      // An author's archive by its address, while the website has it (an entry's linked authors, #4338).
      if (typeof link.authorId === 'string') {
        const route = authorRoute(state, link.target, link.authorId);
        return route
          ? {
              path,
              kind: 'link',
              text: route,
              blocked: 'This goes to the archive of one of the site’s authors. Choose another destination for it in the inspector.'
            }
          : null;
      }
      // A term's archive by its address, while the website has it (#3140).
      if (link.term) {
        const route = termRoute(state, link.target, link.term);
        return route
          ? {
              path,
              kind: 'link',
              text: route,
              blocked:
                'This goes to the archive of one of a collection’s categories, tags or other terms. Choose another destination for it in the inspector.'
            }
          : null;
      }
      // Found by the index's address, while the website has one; the collection is chosen in the inspector.
      const route = indexRoute(state, link.target);
      return route
        ? {
            path,
            kind: 'link',
            text: route,
            blocked: 'This goes to a collection’s index. Choose another destination for it in the inspector.'
          }
        : null;
    }
    case 'document': {
      // Found by the file visitors download; the link itself names the document, which is chosen in the inspector.
      const doc = own(state.assets.assets, link.target);
      const text = doc?.kind === 'document' ? [doc.originalName, doc.name].find((t) => typeof t === 'string' && t.trim()) : undefined;
      if (!text) return null;
      return {
        path,
        kind: 'link',
        text,
        blocked:
          'This downloads a document from Assets. Choose another document for it in the inspector, or give the document a new file in Assets.'
      };
    }
    case 'feed':
      // Found by the feed's address, which is always the same (#3139).
      return {
        path,
        kind: 'link',
        text: RSS_HREF,
        blocked: 'This goes to the site’s RSS feed. Choose another destination for it in the inspector.'
      };
    case 'storefront':
      return {
        path,
        kind: 'link',
        text: storefrontPath(link.target) ?? link.target,
        blocked: 'This goes to the Shopify storefront. Choose another destination for it in the inspector.'
      };
    default:
      return null;
  }
}

/** A destination in words, for the review. */
export function describeLink(state: ProjectState, link: unknown): string {
  if (!isLink(link) || link.type === 'none') return 'No link';
  switch (link.type) {
    case 'email':
      return `Email ${link.target}`;
    case 'tel':
      return `Phone ${link.target}`;
    case 'anchor':
      return `#${link.target} on the same page`;
    case 'page': {
      const page = own(state.pages, link.target);
      return `${page?.title ?? 'Missing page'} (${(page?.route ?? link.target) + (link.anchor ? `#${link.anchor}` : '')})`;
    }
    case 'collection': {
      const c = own(state.collections ?? {}, link.target);
      if (c && link.term) {
        const t = own(c.settings.taxonomies ?? {}, link.term.taxonomy);
        const label = own(t?.terms ?? {}, link.term.id)?.label?.trim() || link.term.id;
        const route = termRoute(state, link.target, link.term);
        return `${label} archive of ${c.settings.name}${route ? ` (${route})` : ''}`;
      }
      const route = indexRoute(state, link.target);
      return c ? `${c.settings.name} index${route ? ` (${route})` : ''}` : 'Missing collection';
    }
    case 'document': {
      const doc = own(state.assets.assets, link.target);
      const name = doc?.kind === 'document' ? [doc.originalName, doc.name].find((t) => typeof t === 'string' && t.trim()) : undefined;
      return doc?.kind === 'document' ? `Download ${name ?? 'a document'}` : 'Missing document';
    }
    case 'feed':
      return `RSS feed (${RSS_HREF})`;
    case 'storefront':
      return `Shopify storefront (${storefrontPath(link.target) ?? link.target})`;
    default:
      return link.target;
  }
}

function richOf(f: ContentField): RichText {
  if (f.entry?.problem) return looseText(f.value);
  try {
    return toRichText(f.value, f.plainAs);
  } catch {
    return [];
  }
}

/** The runs of a field that search reads. */
/** A list of lines (the publisher's opening periods), each searched on its own, so no match runs from one into the next. */
const hoursParts = (lines: unknown[]): Part[] =>
  lines.flatMap((text, i): Part[] => (typeof text === 'string' && text.trim() ? [{ path: `h${i}`, kind: 'text', text }] : []));
/**
 * A plain text or address as the chosen matches would literally leave it; undefined for rich text. For a list of lines
 * (opening periods), the whole list, each line's end marked and one left empty gone, as the edit stores it.
 */
export function literalResult(m: ContentMatch, chosen: ContentMatch[], replacement: string): string | undefined {
  const v = m.field.value as { type?: string; target?: unknown } | string | unknown[];
  const splice = (text: string, part: string) => {
    let out = text;
    for (const x of chosen.filter((c) => c.field.key === m.field.key && c.part === part).sort((a, b) => b.start - a.start))
      out = out.slice(0, x.start) + replacement + out.slice(x.end);
    return out;
  };
  if (m.field.rich) return undefined;
  if (Array.isArray(v) && m.field.entry?.field === 'author')
    return /^h\d+$/.test(m.part) ? creditsShown(v.map((c, i) => (typeof c === 'string' ? splice(c, `h${i}`) : c))) : undefined;
  if (Array.isArray(v))
    return /^h\d+$/.test(m.part)
      ? shownLines(v.flatMap((line, i) => (typeof line === 'string' ? splice(line, `h${i}`).split(/\r?\n/) : [line])))
      : undefined;
  const text =
    m.part === 't' && typeof v === 'string'
      ? v
      : m.part === 'l' && typeof v === 'object' && typeof v?.target === 'string'
        ? v.type === 'anchor'
          ? `#${v.target}`
          : v.target
        : undefined;
  return text === undefined ? undefined : splice(text, m.part);
}

/** A list of lines as the review shows it, each line's end marked. */
const shownLines = (lines: unknown[]) =>
  hoursParts(lines)
    .map((p) => shownText(p.text))
    .join(' / ');

function partsOf(state: ProjectState, f: ContentField): Part[] {
  if (f.kind === 'link') {
    const p = isLink(f.value) ? linkPart(state, f.value, 'l') : null;
    return p ? [p] : [];
  }
  if (!f.rich && Array.isArray(f.value)) return hoursParts(f.value);
  if (!f.rich) return typeof f.value === 'string' ? [{ path: 't', kind: 'text', text: f.value }] : [];
  const parts: Part[] = [];
  richOf(f).forEach((b, block) => {
    // A picture between paragraphs (an article's) holds no words of its own to find.
    const runs: Array<{ spans: RichSpan[]; item: number | undefined }> = isTextBlock(b)
      ? [{ spans: b.spans, item: undefined }]
      : spanRuns(b).map((spans, item) => ({ spans, item }));
    for (const { spans, item } of runs) {
      const path = item === undefined ? `b${block}` : `b${block}.${item}`;
      parts.push({ path, kind: 'text', text: spans.map((s) => s.text).join(''), block, item, spans });
      if (!f.richLinks) continue;
      spans.forEach((sp, span) => {
        if (!sp.link || (span > 0 && sameLink(spans[span - 1].link, sp.link))) return;
        const p = linkPart(state, sp.link, `${path}@${span}`);
        let spanEnd = span + 1;
        while (spanEnd < spans.length && sameLink(spans[spanEnd].link, sp.link)) spanEnd++;
        if (p) parts.push({ ...p, block, item, spans, span, spanEnd });
      });
    }
  });
  return parts;
}

/** The search as a pattern: the words in order, any spacing between them, literal characters only. Applied as is, it
 *  compares the characters as written; contentSearch folds the text first when case does not matter. */
export function contentPattern(query: string, opts: FindOptions = {}): RegExp | null {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const body = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  // A whole word has no letter, digit or underscore running into it, at an edge that is one ("C++" ends in a symbol, so
  // only its start is held).
  const word = /^[\p{L}\p{M}\p{N}_]/u;
  const last = [...words.at(-1)!].at(-1)!;
  const lead = opts.wholeWord && word.test(words[0]) ? '(?<![\\p{L}\\p{M}\\p{N}_])' : '';
  const trail = opts.wholeWord && word.test(last) ? '(?![\\p{L}\\p{M}\\p{N}_])' : '';
  return new RegExp(lead + body + trail, opts.matchCase ? 'gu' : 'giu');
}

/**
 * Where a search is in a run of text, as [start, end) ranges of the text as written, found one at a time so a capped
 * search stops early. With Match case off, case and accents never stop a match ("zurich" finds Zürich); with it on,
 * the characters must be the same. Null when there is nothing to search for (a search of accents alone folds to
 * nothing).
 */
export function contentSearch(query: string, opts: FindOptions = {}): ((text: string) => Generator<[number, number]>) | null {
  const re = contentPattern(opts.matchCase ? query : foldedRanges(query).text, opts);
  if (!re) return null;
  // A match never ends just before a mark that belongs to its last character (か of が typed as か + voicing, 1 of
  // 1️⃣): replacing it would leave the mark on the new words.
  const splits = (t: string, end: number) => /^\p{M}/u.test(t.slice(end, end + 2));
  if (opts.matchCase)
    return function* (text) {
      for (const m of text.matchAll(re)) {
        const end = (m.index ?? 0) + m[0].length;
        if (!splits(text, end)) yield [m.index ?? 0, end];
      }
    };
  return function* (text) {
    const f = foldedRanges(text);
    const g = new RegExp(re.source, re.flags);
    for (let m = g.exec(f.text); m; m = g.exec(f.text)) {
      const a = m.index;
      const b = a + m[0].length;
      // A match that starts or ends inside what one character folds to (a Hangul syllable's letters) is not one: the
      // search goes on from the next character (a whole one, never half an emoji), so it never hides a match after it.
      if (!f.first[a] || !f.last[b - 1] || splits(f.text, b)) {
        g.lastIndex = a + ((f.text.codePointAt(a) ?? 0) > 0xffff ? 2 : 1);
        continue;
      }
      yield [f.from[a], f.to[b - 1]];
    }
  };
}

/** Whether a range of rich text runs across the edge of a link (part of it linked, part not, or two links). */
function crossesLink(spans: RichSpan[], start: number, end: number): boolean {
  let pos = 0;
  let first: LinkValue | null | undefined;
  for (const sp of spans) {
    const a = pos;
    pos += sp.text.length;
    if (pos <= start || a >= end) continue;
    if (first === undefined) first = sp.link ?? null;
    else if (!sameLink(first ?? undefined, sp.link)) return true;
  }
  return false;
}

/** Why a match in a run of a field cannot be replaced here, by what the run holds: a destination chosen by hand, or a link's edge. */
function partBlocked(part: Part, start: number, end: number): string | undefined {
  if (part.blocked) return part.blocked;
  if (part.offset && start < part.offset) return 'Change the # of a section link in the inspector.';
  if (part.kind === 'text' && part.spans && crossesLink(part.spans, start, end))
    return 'Part of this is a link and part is not. Change it in the inspector.';
  return undefined;
}

function blockedReason(f: ContentField, part: Part, start: number, end: number): string | undefined {
  if (f.setting) return f.held;
  if (f.entry?.synced)
    return `The ${f.section} collection is synced from an external source, so its entries are read-only here. Change this in the source, or detach the collection from it.`;
  // An entry's text is changed in the post writer, not the inspector.
  if (f.entry)
    return (
      f.entry.problem ??
      (f.rich || f.kind === 'link' ? partBlocked(part, start, end)?.replace('in the inspector', 'in the writer') : undefined)
    );
  if (f.computed) return 'This is shown from a collection entry. Change a post’s title, date, author or excerpt in Content.';
  if (!f.source) return 'This is part of a component’s design. Open it to change it everywhere, or to make this placement its own.';
  if (f.custom) return 'This belongs to a custom code component, which may use it as a setting. Change it in the inspector.';
  return partBlocked(part, start, end);
}

/** Why a field's words can't be changed here, as a match of all of them would say: none when they can (#4143). */
export function fieldHeld(state: ProjectState, f: ContentField): string | undefined {
  const [part] = partsOf(state, f);
  return part ? blockedReason(f, part, 0, part.text.length) : undefined;
}

/**
 * Every match of `query` in the site's content: visible words and destinations, each with the words around it.
 * What a list of posts shows from an entry (`computed`) is found in that entry alone, where it is changed (#5299).
 * Matches inside one field never overlap. `fields` lets a caller reuse one listing for several searches.
 */
export function findContent(
  state: ProjectState,
  query: string,
  opts: FindOptions = {},
  fields: ContentField[] = contentFields(state)
): ContentMatch[] {
  const steps = findContentSteps(state, query, opts, fields);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * findContent a field at a time: it yields after each field, so a search worked out in parts (the editor's project
 * worker, #4299) stops there for whatever is waiting, and returns the matches.
 */
export function* findContentSteps(
  state: ProjectState,
  query: string,
  opts: FindOptions,
  fields: ContentField[]
): Generator<void, ContentMatch[], void> {
  const search = contentSearch(query, opts);
  if (!search || (opts.limit ?? 1) <= 0) return [];
  const out: ContentMatch[] = [];
  const limit = opts.limit ?? Infinity;
  for (const f of fields) {
    for (const part of f.computed ? [] : partsOf(state, f)) {
      for (const [start, end] of search(part.text)) {
        out.push(matchAt(f, part, start, end));
        if (out.length >= limit) return out;
      }
    }
    yield;
  }
  return out;
}

/** The match of the range `start`–`end` of a part of a field, with the words around it; `held` keeps it from replacing. */
function matchAt(f: ContentField, part: Part, start: number, end: number, held?: string): ContentMatch {
  const from = Math.max(0, start - 40);
  const to = Math.min(part.text.length, end + 60);
  const blocked = blockedReason(f, part, start, end) ?? held;
  const shown = (t: string) => oneLine(part.spans ? breaksShown(t) : t);
  const writer = writerAt(f, part, start, end);
  return {
    id: `${f.key}|${part.path}|${start}`,
    field: f,
    part: part.path,
    kind: part.kind,
    start,
    end,
    before: (from > 0 ? '…' : '') + shown(part.text.slice(from, start)),
    match: shown(part.text.slice(start, end)),
    after: shown(part.text.slice(end, to)) + (to < part.text.length ? '…' : ''),
    ...(blocked ? { blocked } : {}),
    ...(writer ? { writer } : {})
  };
}

/**
 * Where a match in an entry's text is in the writer: its own words, or for a destination the words it is linked from.
 * None for text the writer cannot show (see textProblem).
 */
function writerAt(f: ContentField, part: Part, start: number, end: number): EntryTextAt | undefined {
  // Held text the writer shows is read block for block (see looseText), so the writer draws it where Find counts it.
  if (f.entry?.field !== 'body' || f.entry.unreadable || part.block === undefined) return undefined;
  const at = { block: part.block, ...(part.item !== undefined ? { item: part.item } : {}) };
  if (part.kind === 'text') return { ...at, start, end, words: part.text.slice(start, end) };
  if (!part.spans || part.span === undefined) return undefined;
  const text = part.spans.map((s) => s.text).join('');
  const from = part.spans.slice(0, part.span).reduce((n, s) => n + s.text.length, 0);
  const to = from + part.spans.slice(part.span, part.spanEnd ?? part.span + 1).reduce((n, s) => n + s.text.length, 0);
  return { ...at, start: from, end: to, words: text.slice(from, to) };
}

// ---------------------------------------------------------------------------
// Sample contact details
// ---------------------------------------------------------------------------

// The patterns each sample detail is found by are the shared ones (shared/sample-contact.ts), which other checks use too.

/**
 * Why a sample in words is not replaced from here: it runs into more of an address, number or name, so it may be part
 * of someone else's (o'hello@example.com, +44 (20) 1555 0134, Millbrook-East). It is still reviewed and opened.
 */
function joinedReason(kind: SampleContactKind, text: string, start: number, end: number): string | undefined {
  const before = text.slice(0, start);
  const after = text.slice(end);
  if (kind === 'email' && (/[!#$%&'*/=?^`{|}~@]$/.test(before) || /^["']?@/.test(after)))
    return 'This address runs into other characters, so it may be someone else’s. Check it in the inspector.';
  if (kind === 'address' && (/[\p{L}\p{N}]\s*\p{Pd}+\s*$/u.test(before) || /^\s*\p{Pd}+\s*[\p{L}\p{N}]/u.test(after)))
    return 'This address runs into another name, so it may be a different place. Check it in the inspector.';
  const joined =
    /[\p{L}_]$/u.test(before) || /^[\p{L}_]|^[\s()./\p{Pd}]*\d/u.test(after) || (text[start] !== '+' && /\d[\s()./\p{Pd}]*$/u.test(before));
  return kind === 'phone' && joined
    ? 'This number runs into other digits, so it may be a different number. Check it in the inspector.'
    : undefined;
}

/**
 * A contact detail the export reviews: one of the catalogue's samples (SAMPLE_CONTACT_VALUES), found in words and
 * links, or one the site's kit linked to (ProjectManifest.starterKit.contacts, #6416), found only in the email and
 * phone links that still send to it, since words alike may well be the business's own.
 */
export interface SampleDetail {
  kind: SampleContactKind;
  value: string;
  label: string;
  /** What names the detail among the others: its kind for a catalogue sample, its kind and value for a kit's. */
  key: string;
  /** The kit's own: found only in links, and never in Site settings. */
  starter?: true;
}

/** The kit's own contact details still to look for: each address in lower case, each number by what it dials. */
const starterDetails = (state: ProjectState): SampleDetail[] => {
  const contacts = state.manifest.starterKit?.contacts;
  if (!Array.isArray(contacts)) return [];
  const out: SampleDetail[] = [];
  for (const c of contacts) {
    if ((c?.kind !== 'email' && c?.kind !== 'phone') || typeof c.value !== 'string' || !c.value.trim()) continue;
    const value = c.kind === 'email' ? c.value.trim().toLowerCase() : c.value.trim();
    const key = `${c.kind}:${c.kind === 'email' ? value : dialString(value)}`;
    if (out.some((d) => d.key === key)) continue;
    out.push({
      kind: c.kind,
      value,
      label: c.kind === 'email' ? 'Starter email address' : 'Starter phone number',
      key,
      starter: true
    });
  }
  return out;
};

/** Every detail the review looks for in this project: the catalogue's samples, then the kit's own links. */
export const sampleDetails = (state: ProjectState): SampleDetail[] => [
  ...SAMPLE_CONTACT_VALUES.map((v) => ({ ...v, key: v.kind })),
  ...starterDetails(state)
];

/**
 * Where a sample detail is in a destination: each recipient of an email link that is the sample address (the
 * other recipients, the subject and the rest stay as they are), or a telephone link that dials the sample number, as
 * a whole.
 */
function sampleInLink(detail: SampleDetail, type: 'email' | 'tel', target: string): Array<[number, number, string?]> {
  const { kind } = detail;
  if (kind === 'email' && type === 'email') {
    const address = detail.starter ? detail.value : SAMPLE_CONTACT.email;
    const out: Array<[number, number, string?]> = [];
    const recipients = linkRecipients(target);
    // A link to several recipients (as a pasted mailto: names them) is changed in the inspector, which can keep it.
    const held = target.split('?')[0].includes(',') ? 'This link has other recipients too. Change it in the inspector.' : undefined;
    for (const r of recipients) if (r.address.toLowerCase() === address) out.push([r.start, r.end, held]);
    // Copied in (?cc=…, ?bcc=…), it is still sent to: reviewed, and changed in the inspector.
    const to = target.split('?')[0];
    let query = target.slice(to.length);
    try {
      query = decodeURIComponent(query);
    } catch {
      // Left as written.
    }
    const copied = detail.starter ? copiedRecipients(target).includes(address) : new RegExp(SAMPLE_PATTERNS.email.source, 'iu').test(query);
    if (copied) out.push([to.length, target.length, 'This link copies the sample address in too. Change it in the inspector.']);
    return out;
  }
  if (kind !== 'phone' || type !== 'tel') return [];
  // Read as the site dials it, so a bracketed trunk zero ("+1 (0)555 0134") still dials the sample. The kit's own
  // number is the very one it dials, so another business's number that only looks like it is never named (#6416).
  const dial = dialString(target);
  return (detail.starter ? !!dial && dial === dialString(detail.value) : dialsSample(dial)) ? [[0, target.length]] : [];
}

/** The kind of contact a destination reaches, when it reaches one: only email and phone links send anything. */
function linkKind(f: ContentField, part: Part): 'email' | 'tel' | null {
  const link = part.span !== undefined ? part.spans?.[part.span]?.link : f.kind === 'link' && isLink(f.value) ? f.value : undefined;
  return link?.type === 'email' || link?.type === 'tel' ? link.type : null;
}

export interface SampleContactGroup {
  kind: SampleContactKind;
  /** The detail as the review names it. */
  value: string;
  label: string;
  /**
   * What names it among the others, for the review's choices and Find: its kind for one of the catalogue's samples, its
   * kind and value (`email:hello@harbourplumbing.example`) for one the site's kit linked to.
   */
  key: string;
  /** One the site's kit linked to (#6416): found only in its links, and never in Site settings. */
  starter?: true;
  /** Every text and destination the published website shows it in. */
  matches: ContentMatch[];
  /**
   * The field of Site settings' Published by that holds it too, which the website names as its publisher's (in its
   * structured data): changed there, not by Find and Replace.
   */
  identity?: SampleIdentityField;
  /**
   * The publisher's field for this detail when it has no value of its own: entering the detail there changes the places
   * still showing the sample (#1368) and puts it in the structured data, which replacing the words does not.
   */
  unset?: SampleIdentityField;
}

/** The fields of the site's publisher (Site settings, Published by) a sample detail can be in. */
export type SampleIdentityField = 'email' | 'telephone' | 'address';

const IDENTITY_FIELD: Record<SampleContactKind, SampleIdentityField> = { email: 'email', phone: 'telephone', address: 'address' };

/** An address as written, with its spacing and case set aside: "12 harbor lane,millbrook". */
const plainAddress = (t: string) =>
  t
    .trim()
    .toLowerCase()
    .replace(/\s*,\s*/g, ',')
    .replace(/\s+/g, ' ');

/**
 * Whether the site's publisher still gives the sample detail of this kind: its email or address is the sample's (in
 * any case or spacing), or its telephone dials it. A field holds one value, so a longer one is someone else's.
 */
function identityHolds(state: ProjectState, kind: SampleContactKind): boolean {
  const value: unknown = state.site.identity?.[IDENTITY_FIELD[kind]];
  if (typeof value !== 'string' || !value.trim()) return false;
  if (kind === 'phone') return dialsSample(dialString(value));
  return kind === 'email'
    ? value.trim().toLowerCase() === SAMPLE_CONTACT.email
    : plainAddress(value) === plainAddress(SAMPLE_CONTACT.address);
}

/**
 * The catalogue's sample contact details the published website still shows (see @shared/sample-contact), one group
 * for each that it does: in words visitors read, in the email and phone links they use, and as the publisher's
 * email, telephone or address in Site settings. Then the email and phone links the site's kit wrote itself, one group
 * for each address or number that a link still sends to (#6416). Drafts are left out, as the website leaves them out, and the shared
 * header and footer count when a published page shows them. The matches are ordinary find results, so Find and
 * Replace changes a group in one step and the inspector opens each one. With `scan`, the scan of the state before
 * (SampleScan), only what changed since is read again.
 */
export function sampleContactMatches(state: ProjectState, scan?: SampleScan): SampleContactGroup[] {
  // What the published website shows, worked out as it is built (a condition on a link to a draft reads it as gone).
  // A shared part's reach is every page one edit to it changes, drafts too, as Find says it.
  const live = publishedState(state);
  const reach = { header: pagesShowing(state, 'header').length, footer: pagesShowing(state, 'footer').length };
  // Each tree's matches, worked out again only for a tree the last scan did not see in the same surroundings, on the
  // same day (a list of entries can show only those from today on: collection-query's generationDay).
  const day = generationDay(live);
  // And for the same scheduled entries on the website (#5504): one whose time comes during the day shows from then on.
  const clock = scheduleClock(state);
  const prev = scan?.state?.deref();
  const same = !!scan && !!prev && scan.day === day && scan.clock === clock && sameSurroundings(prev, state);
  const kept = same ? scan.trees : new WeakMap<NodeTree, ContentMatch[][]>();
  const details = sampleDetails(live);
  // The kit's own links in published entries too (#6813): an entry's page dials its number as a page does. The
  // catalogue's sample words in entries are left to Find, as the entries' own copy may be the business's. Read again
  // only when an entry, its collection or anything else around the pages changed (sameSurroundings).
  const entries = same && scan.entries ? scan.entries : entrySampleMatches(live, details);
  if (scan) Object.assign(scan, { state: new WeakRef(state), day, clock, trees: kept, entries });
  const found = fieldTrees(live, false).map((t) => {
    let matches = kept.get(t.tree);
    if (!matches) kept.set(t.tree, (matches = treeSampleMatches(live, t, reach, details)));
    return matches;
  });
  // The holding page's words too: in a holding mode they are all that visitors see.
  found.push(fieldSampleMatches(live, heldSettings(live, holdingFields(live, { kind: 'site', id: 'site' })), details));
  found.push(entries);
  const groups: SampleContactGroup[] = [];
  details.forEach((sample, i) => {
    const matches = found.flatMap((m) => m[i]);
    if (sample.starter) {
      if (matches.length) groups.push({ ...sample, matches });
      return;
    }
    const identity = identityHolds(live, sample.kind);
    const field = IDENTITY_FIELD[sample.kind];
    // As the website reads it: a value it can't use is none.
    const unset = !sitePublisher(live.site, () => true)[field];
    if (matches.length || identity)
      groups.push({ ...sample, matches, ...(identity ? { identity: field } : unset ? { unset: field } : {}) });
  });
  return groups;
}

/**
 * A sample scan carried from one project state to the next (sampleContactMatches): the state it last read, and the
 * matches it found in each tree (pages and shared parts), one list for each sample detail in sampleDetails'
 * order (the kit's contacts are the manifest's, so a change to them reads every tree again). What a tree shows depends on the tree itself and on what its fields read around it: the site, its components,
 * collections and assets, and the other pages' settings (an address, a title, a draft), never another page's content.
 * So in a state whose surroundings are those of the last one (sameSurroundings), worked out for the same day, a tree
 * that is the very object read then shows the very matches it did; a change to anything else, or another day, reads
 * every tree again. It holds only for states that are never changed once made, as the editor's are (a change replaces
 * every document it touches). The state is held weakly, so a project closed is not kept for its scan.
 */
export interface SampleScan {
  state?: WeakRef<ProjectState>;
  day?: string;
  /** Which scheduled entries were on the website (scheduleClock). */
  clock?: string;
  trees: WeakMap<NodeTree, ContentMatch[][]>;
  /** The published entries' matches, in the same order: kept while the collections are the very ones read. */
  entries?: ContentMatch[][];
}

/** A sample scan to carry from one state to the next, empty. */
export const sampleScan = (): SampleScan => ({ trees: new WeakMap() });

/** A page's own settings, everything but its content: what another tree's fields can read of it. */
const pageSettings = (page: PageDoc): string => {
  const { nodes: _nodes, rootIds: _rootIds, ...settings } = page;
  void _nodes;
  void _rootIds;
  return JSON.stringify(settings);
};

/**
 * Whether `next` differs from `prev` only in the content of pages: every part of the project but the pages is the very
 * object it was, the same pages are there, and each page is the same document or one whose settings read the same.
 */
export function sameSurroundings(prev: ProjectState, next: ProjectState): boolean {
  if (prev === next) return true;
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)] as Array<keyof ProjectState>);
  for (const k of keys) if (k !== 'pages' && prev[k] !== next[k]) return false;
  const ids = Object.keys(prev.pages);
  if (ids.length !== Object.keys(next.pages).length) return false;
  return ids.every(
    (id) =>
      Object.hasOwn(next.pages, id) && (prev.pages[id] === next.pages[id] || pageSettings(prev.pages[id]) === pageSettings(next.pages[id]))
  );
}

/** The sample details one tree of the published state shows, one list for each of `details`, in its order. */
function treeSampleMatches(
  live: ProjectState,
  t: FieldTree,
  reach: { header: number; footer: number },
  details: readonly SampleDetail[]
): ContentMatch[][] {
  const fields = treeFields(live, t, false, false).map((f) =>
    f.owner.kind === 'shell' && f.sharedPages !== undefined && (f.owner.id === 'header' || f.owner.id === 'footer')
      ? { ...f, sharedPages: reach[f.owner.id] }
      : f
  );
  // The fields read for the scan, for the performance harness: work that follows what changed.
  walkCount('walk.sampleContactFields', fields.length);
  return fieldSampleMatches(live, fields, details);
}

/**
 * The kit's own contact details the published entries still link to (#6813), one list for each of `details`, in its
 * order: a link field, a list row's link cell or a link in the text, found and held as Find finds and holds them (a
 * synced collection's are changed at their source). The catalogue's samples are not looked for here.
 */
function entrySampleMatches(live: ProjectState, details: readonly SampleDetail[]): ContentMatch[][] {
  const starters = details.filter((d) => d.starter);
  if (!starters.length || !Object.keys(live.collections ?? {}).length) return details.map(() => []);
  let found: ContentMatch[][];
  try {
    const fields: ContentField[] = [];
    for (const _ of entryFields(live, false, false, fields)) void _;
    const linked = fields.filter((f) => f.kind === 'link' || f.richLinks);
    walkCount('walk.sampleContactFields', linked.length);
    found = fieldSampleMatches(live, linked, starters);
  } catch {
    // An entry edited by hand into a shape the fields can't be read from (Project health names it) never takes the
    // pages' and shared parts' findings with it.
    found = starters.map(() => []);
  }
  return details.map((d) => (d.starter ? found[starters.indexOf(d)] : []));
}

function fieldSampleMatches(live: ProjectState, fields: ContentField[], details: readonly SampleDetail[]): ContentMatch[][] {
  const parts = fields.map((f) => partsOf(live, f));
  return details.map((sample) => {
    const matches: ContentMatch[] = [];
    fields.forEach((f, i) => {
      // What a list of entries shows from one (computed) is found in that entry, where it is changed, so the kit's
      // links are counted once (#6813); the catalogue's samples are not looked for in entries, so they are found here.
      if (sample.starter && f.computed) return;
      for (const part of parts[i]) {
        if (part.kind === 'link') {
          const type = linkKind(f, part);
          for (const [start, end, held] of type ? sampleInLink(sample, type, part.text) : [])
            matches.push(matchAt(f, part, start, end, held));
          continue;
        }
        if (sample.starter) continue;
        for (const m of part.text.matchAll(SAMPLE_PATTERNS[sample.kind])) {
          const start = m.index ?? 0;
          const end = start + m[0].length;
          matches.push(matchAt(f, part, start, end, joinedReason(sample.kind, part.text, start, end)));
        }
      }
    });
    return matches;
  });
}

// ---------------------------------------------------------------------------
// Replacing
// ---------------------------------------------------------------------------

export interface ContentChange {
  field: ContentField;
  kind: 'text' | 'link';
  before: string;
  after: string;
  /** Not a chosen match: a change the edit makes along with them, listed so nothing changes unseen. */
  knockOn?: boolean;
}

/** A contact detail a section lists (Contact details' methods, the footer's details) that a sample's removal takes whole. */
export interface ContactEntry {
  owner: OwnerRef;
  nodeId: string;
  prop: string;
  itemId: string;
  /** The IDs of the chosen matches in it. */
  matches: string[];
  /** Its label, the one text besides the sample ("Studio"). */
  label?: string;
  icon?: true;
  link?: true;
  /** It holds something of the business's own too, so it stays, and is never left without the words that were the sample. */
  keeps?: true;
}

/** Whether a field is in a contact detail. */
export const entryHolds = (e: ContactEntry, f: ContentField): boolean => itemKeyOf(f) === itemKey(e);

/** The longest label that only names its detail. */
const ENTRY_LABEL_MAX = 40;
/**
 * Whether a label only names the detail ("Studio", "Email hello@example.com"): short, and with the sample set aside, no
 * digit or "@", as a number, a street address or a mailbox of the business's own has.
 */
const onlyNames = (kind: SampleContactKind, label: string): boolean => {
  // One that runs into more ("o'hello@example.com") is another address or number, as Find holds it.
  const rest = label.replace(SAMPLE_PATTERNS[kind], (m, at: number) => (joinedReason(kind, label, at, at + m.length) ? m : ''));
  return label.length <= ENTRY_LABEL_MAX && !/[\p{N}@]/u.test(rest);
};

/** Whether a text says nothing: no letter or digit in it. */
const saysNothing = (text: string): boolean => !/[\p{L}\p{N}]/u.test(text);

/**
 * The contact details that go whole when the chosen matches of a sample detail are removed (#6832): clearing only the
 * words would leave a card with a label and an icon and nothing to reach. One is a list item the chosen matches leave
 * without its words, in a list whose design starts with that sample in the same field. One holding something else of
 * the business's is listed as one that stays (`keeps`): a text beside a short label, a picture, or a link to anywhere
 * but the sample. Any other match only loses its words.
 */
export function contactEntries(state: ProjectState, chosen: ContentMatch[], kind: SampleContactKind): ContactEntry[] {
  const byField = new Map<string, ContentMatch[]>();
  for (const m of chosen) if (!m.blocked && m.kind === 'text') byField.set(m.field.key, [...(byField.get(m.field.key) ?? []), m]);
  const out = new Map<string, ContactEntry>();
  for (const ms of byField.values()) {
    const { source: s, owner, nodeId, value: text, rich } = ms[0].field;
    if (owner.kind === 'site' || owner.kind === 'entry' || s?.kind !== 'prop' || !s.itemId || !s.field) continue;
    if (rich || typeof text !== 'string' || !saysNothing(spliceText(text, ms, ''))) continue;
    const inst = own(treeOf(state, owner)?.nodes ?? {}, nodeId);
    const schema = inst?.kind === 'instance' ? own(own(state.components, inst.definitionId)?.properties ?? {}, s.prop) : undefined;
    if (inst?.kind !== 'instance' || schema?.type !== 'list' || !Array.isArray(schema.default)) continue;
    const starts = (v: unknown) => typeof v === 'string' && !saysNothing(v) && saysNothing(v.replace(SAMPLE_PATTERNS[kind], ''));
    if (!schema.default.some((i) => starts(i[s.field!]))) continue;
    const item = listItems(inst, s.prop, schema.default).find((i) => i?.id === s.itemId);
    if (!item) continue;
    const entry: ContactEntry = { owner, nodeId, prop: s.prop, itemId: s.itemId, matches: [] };
    let whole = true;
    for (const [name, field] of Object.entries(schema.fields)) {
      if (name === s.field) continue;
      const value = Object.hasOwn(item, name) ? item[name] : (field as { default?: unknown }).default;
      if (field.type === 'icon') {
        if (value) entry.icon = true;
      } else if (field.type === 'link') {
        if (!isLink(value) || value.type === 'none' || !value.target) continue;
        entry.link = true;
        whole &&= sampleAlone(kind, value);
      } else if (field.type === 'string') {
        if (typeof value !== 'string' || !value.trim()) continue;
        whole &&= entry.label === undefined;
        entry.label = oneLine(value).trim();
        whole &&= onlyNames(kind, entry.label);
      } else if (field.type !== 'boolean' && field.type !== 'enum' && field.type !== 'number' && field.type !== 'token')
        whole &&= value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length);
    }
    if (!whole) entry.keeps = true;
    out.set(itemKey(entry), entry);
  }
  for (const m of chosen) if (!m.blocked) out.get(itemKeyOf(m.field) ?? '')?.matches.push(m.id);
  return [...out.values()];
}

/** Whether a link goes to the sample and nowhere else: the owner's own page, map or mailbox is theirs to keep. */
const sampleAlone = (kind: SampleContactKind, { type, target }: LinkValue): boolean =>
  (type === 'tel' && kind === 'phone' && dialsSample(dialString(target))) ||
  (type === 'email' &&
    kind === 'email' &&
    [...linkRecipients(target).map((r) => r.address.toLowerCase()), ...copiedRecipients(target)].every((a) => a === SAMPLE_CONTACT.email));

const itemKey = (e: Pick<ContactEntry, 'owner' | 'nodeId' | 'prop' | 'itemId'>): string =>
  JSON.stringify([e.owner.kind, e.owner.id, e.nodeId, e.prop, e.itemId]);
/** The list item a field is in, as itemKey names it. */
const itemKeyOf = ({ owner, nodeId, source: s }: ContentField): string | undefined =>
  s?.kind === 'prop' && s.itemId && owner.kind !== 'site' && owner.kind !== 'entry'
    ? itemKey({ owner, nodeId, prop: s.prop, itemId: s.itemId })
    : undefined;

export interface ReplacePlan {
  /** The edits, as one batch: one step to undo. Empty when nothing would change. */
  operations: EditOperation[];
  /** Every text and destination the edits change. */
  changes: ContentChange[];
  /** Why the edits cannot be made (the project refused them in a dry run, or one would remove a link). */
  error?: string;
  /** Chosen matches that cannot be replaced here. */
  skipped: number;
  /** What the edits leave out of step that the author should know before replacing: a header no longer naming the site. */
  notice?: string;
  /** The IDs of the chosen matches the edits change: a match that already reads as the replacement, or whose field the project stores as it was, is not one. */
  replaced?: string[];
}

/**
 * Gives one image new alt text (#4143): its words, all of them, replaced by `words` as Replace would replace them, so
 * the edit is the same one undoable batch, and the image and every other field stay as they were. An error says why
 * it can't be made here: a decorative image has no words to change, and an image Find can't change says why.
 */
export function planAltText(state: ProjectState, f: ContentField, words: string): ReplacePlan {
  const fail = (error: string): ReplacePlan => ({ operations: [], changes: [], error, skipped: 0 });
  const next = words.trim();
  if (!f.alt) return fail('That is not an image’s alt text.');
  if (f.alt.decorative) return fail('A decorative image has no alt text. Open it to describe it instead.');
  if (!next) return fail('Write what the picture shows, or open it to mark it decorative.');
  if (next.length > TEXT_LIMITS.imageAlt) return fail(`Alt text can be up to ${TEXT_LIMITS.imageAlt} characters long.`);
  const [part] = partsOf(state, f);
  if (!part) return fail('That image’s alt text can’t be read.');
  const m = matchAt(f, part, 0, part.text.length);
  if (m.blocked) return { ...fail(m.blocked), skipped: 1 };
  // The words it shows, spaces aside, are no change: an image following its default or the library's words still does.
  if (next === part.text.trim()) return { operations: [], changes: [], skipped: 0, replaced: [] };
  const block = f.alt.block;
  if (f.entry?.field !== 'pictureAlt' || block === undefined) return planReplace(state, [m], next);
  // A picture in an entry's text, alone: every other block as stored.
  const v = validateOperation({
    type: 'entry.update',
    collectionId: f.entry.collectionId,
    entryId: f.entry.entryId,
    bodyPicture: { block, alt: next }
  });
  if (!v.ok) return fail(v.message);
  try {
    applyOperations(state, [v.op]);
  } catch (e) {
    // A block the project can't read again fails as it is counted: said as the damage it is.
    return fail(e instanceof TypeError ? DAMAGED_TEXT : plainError(e));
  }
  return { operations: [v.op], changes: [{ field: f, kind: 'text', before: part.text, after: next }], skipped: 0, replaced: [m.id] };
}

/** Replaces the ranges (right to left, so earlier offsets hold) in a string, each with its own new words when it has them. */
function spliceText(text: string, ranges: Array<{ start: number; end: number; to?: string }>, replacement: string): string {
  let out = text;
  for (const r of [...ranges].sort((a, b) => b.start - a.start)) out = out.slice(0, r.start) + (r.to ?? replacement) + out.slice(r.end);
  return out;
}

/** Replaces a range of a run of spans: the new words take the formatting (and link) of the span the range starts in. */
function spliceSpans(spans: RichSpan[], start: number, end: number, replacement: string) {
  let pos = 0;
  let placed = false;
  for (const sp of spans) {
    const a = pos;
    const b = pos + sp.text.length;
    pos = b;
    if (b <= start || a >= end) continue;
    const from = Math.max(a, start) - a;
    const to = Math.min(b, end) - a;
    sp.text = sp.text.slice(0, from) + (placed ? '' : replacement) + sp.text.slice(to);
    placed = true;
  }
}

/** A destination as the project will store it (an anchor without its #, say), or as given when it would refuse it. */
function stored(state: ProjectState, link: LinkValue): LinkValue {
  try {
    return normalizeLink(link, state, 'Link');
  } catch {
    return link;
  }
}

/** Each linked run of spans that has words: the spans it covers. Emptying every span of one removes that link. */
function linkedRuns(spans: RichSpan[]): number[][] {
  const runs: number[][] = [];
  spans.forEach((sp, i) => {
    if (!sp.link) return;
    if (i > 0 && sameLink(spans[i - 1].link, sp.link)) runs[runs.length - 1].push(i);
    else runs.push([i]);
  });
  return runs.filter((r) => r.some((i) => spans[i].text.trim()));
}

const spansText = (spans: RichSpan[]) => shownText(breaksShown(spans.map((s) => s.text).join('')));

/** The field's next value with the chosen matches replaced, and what that changes in words. */
function replaceIn(
  state: ProjectState,
  f: ContentField,
  matches: ContentMatch[],
  replacement: string
): { value: unknown; changes: ContentChange[]; ids: string[]; error?: string } | null {
  const parts = new Map(partsOf(state, f).map((p) => [p.path, p]));
  const byPart = new Map<string, ContentMatch[]>();
  for (const m of matches) {
    const part = parts.get(m.part);
    // A match that already reads as the replacement changes nothing, and must not take another span's formatting.
    if (!part || part.text.slice(m.start, m.end) === (m.to ?? replacement)) continue;
    const inPart = byPart.get(m.part);
    if (inPart) inPart.push(m);
    else byPart.set(m.part, [m]);
  }
  if (f.kind === 'link') {
    const part = parts.get('l');
    const ms = byPart.get('l');
    if (!part || !ms || !isLink(f.value)) return null;
    const text = spliceText(part.text, ms, replacement);
    const next: LinkValue = { ...f.value, target: text.slice(part.offset ?? 0) };
    if (sameLink(next, f.value)) return null;
    return {
      value: next,
      changes: [{ field: f, kind: 'link', before: describeLink(state, f.value), after: describeLink(state, next) }],
      ids: ms.map((m) => m.id)
    };
  }
  // An entry's credits (#4332): each name written out changed on its own, in its place, as one name however it is replaced.
  if (!f.rich && Array.isArray(f.value) && f.entry?.field === 'author') {
    const credits = f.value;
    // A name is kept on one line, its spacing tidied (planReplace): a replacement that tidies to the same name changes none.
    const kept = (t: string) => t.replace(/\s+/g, ' ').trim();
    const ids: string[] = [];
    const next = credits.map((c, i) => {
      const ms = byPart.get(`h${i}`);
      if (!ms || typeof c !== 'string') return c;
      const out = spliceText(c, ms, replacement);
      if (kept(out) === kept(c)) return c;
      ids.push(...ms.map((m) => m.id));
      return out;
    });
    if (!ids.length) return null;
    return {
      value: next,
      changes: [{ field: f, kind: 'text', before: creditsShown(credits), after: creditsShown(next) || 'No one' }],
      ids
    };
  }
  if (!f.rich && Array.isArray(f.value)) {
    const lines = f.value;
    // A replacement on several lines makes as many lines (periods, areas), as Site details takes one to a line.
    const next = lines.flatMap((line, i) => {
      const ms = byPart.get(`h${i}`);
      return ms && typeof line === 'string' ? spliceText(line, ms, replacement).split(/\r?\n/) : [line];
    });
    if (JSON.stringify(next) === JSON.stringify(lines)) return null;
    return {
      value: next,
      changes: [{ field: f, kind: 'text', before: shownLines(lines), after: shownLines(next) }],
      ids: [...byPart.values()].flat().map((m) => m.id)
    };
  }
  if (!f.rich) {
    const ms = byPart.get('t');
    if (typeof f.value !== 'string' || !ms) return null;
    const next = spliceText(f.value, ms, replacement);
    if (next === f.value) return null;
    return {
      value: next,
      changes: [{ field: f, kind: 'text', before: shownText(f.value), after: shownText(next) }],
      ids: ms.map((m) => m.id)
    };
  }
  const blocks = structuredClone(richOf(f));
  const spansAt = (p: Part): RichSpan[] => {
    const b = blocks[p.block!];
    return isTextBlock(b) ? b.spans : (spanRuns(b)[p.item!] ?? []);
  };
  const changes: ContentChange[] = [];
  const ids: string[] = [];
  // Destinations first, each over the spans its run covered before any change: they keep every span's words, so
  // the text ranges below still line up.
  for (const [path, ms] of byPart) {
    const part = parts.get(path);
    if (!part || part.kind !== 'link' || part.span === undefined) continue;
    const spans = spansAt(part);
    const was = part.spans![part.span].link!;
    const next: LinkValue = { ...was, target: spliceText(part.text, ms, replacement).slice(part.offset ?? 0) };
    if (sameLink(next, was)) continue;
    for (let i = part.span; i < (part.spanEnd ?? part.span + 1); i++) spans[i].link = { ...next };
    changes.push({ field: f, kind: 'link', before: describeLink(state, was), after: describeLink(state, stored(state, next)) });
    ids.push(...ms.map((m) => m.id));
  }
  for (const [path, ms] of byPart) {
    const part = parts.get(path);
    if (!part || part.kind !== 'text') continue;
    const spans = spansAt(part);
    const was = structuredClone(spans);
    // The links as they were, before any destination above changed: two links made the same are still two.
    const runs = linkedRuns(part.spans!);
    for (const m of [...ms].sort((a, b) => b.start - a.start)) spliceSpans(spans, m.start, m.end, m.to ?? replacement);
    if (runs.some((r) => !r.some((i) => spans[i].text.trim())))
      return {
        value: f.value,
        changes: [],
        ids: [],
        error: `Replacing “${ms[0].match}” would remove a link from ${f.label} on ${f.where}. Leave that match out, or change it in the ${f.entry ? 'writer' : 'inspector'}.`
      };
    // Compared as the project stores them: formatting and a non-breaking space are changes too.
    if (JSON.stringify(cleanSpans(structuredClone(spans))) !== JSON.stringify(cleanSpans(was))) {
      changes.push({ field: f, kind: 'text', before: spansText(was), after: spansText(spans) });
      ids.push(...ms.map((m) => m.id));
    }
  }
  if (!changes.length) return null;
  return { value: cleanBlocks(blocks), changes, ids };
}

/** The value of one field of a list item, as the placement shows it. */
function itemValue(state: ProjectState, owner: OwnerRef, nodeId: string, prop: string, itemId: string, field: string): unknown {
  const tree = treeOf(state, owner);
  const inst = tree && own(tree.nodes, nodeId);
  if (inst?.kind !== 'instance') return undefined;
  const schema = own(state.components, inst.definitionId)?.properties[prop];
  if (schema?.type !== 'list') return undefined;
  const item = listItems(inst, prop, schema.default).find((x) => x?.id === itemId);
  if (!item) return undefined;
  return Object.hasOwn(item, field) ? item[field] : (own(schema.fields, field) as { default?: unknown } | undefined)?.default;
}

function treeOf(state: ProjectState, owner: OwnerRef): NodeTree | undefined {
  if (owner.kind === 'page') return own(state.pages, owner.id);
  if (owner.kind === 'shell') return owner.id === 'header' || owner.id === 'footer' ? state.site.shell[owner.id] : undefined;
  if (owner.kind === 'template') return own(state.collections ?? {}, owner.id)?.settings.template;
  if (owner.kind === 'archive') return own(state.collections ?? {}, owner.id)?.settings.archiveTemplate;
  return own(state.components, owner.id)?.tree;
}

/** The destinations and words each field shows, to find what an edit changes besides the chosen matches. */
function shownBy(state: ProjectState, fields: ContentField[]): Map<string, { field: ContentField; text: string; links: string[] }> {
  const out = new Map<string, { field: ContentField; text: string; links: string[] }>();
  for (const f of fields) {
    const parts = partsOf(state, f);
    // One destination per linked run of each paragraph or list item, as search reads them.
    const links =
      f.kind === 'link'
        ? [describeLink(state, f.value)]
        : parts.filter((p) => p.kind === 'link' && p.spans && p.span !== undefined).map((p) => describeLink(state, p.spans![p.span!].link));
    out.set(f.key, {
      field: f,
      text:
        f.entry?.field === 'author' && Array.isArray(f.value)
          ? creditsShown(f.value)
          : parts
              .filter((p) => p.kind === 'text')
              .map((p) => shownText(p.text))
              .join(' / '),
      links: links.sort()
    });
  }
  return out;
}

/** The longest title and excerpt an entry edit takes (see entry.update in @shared/ops). */
const ENTRY_TITLE_MAX = 200;
const ENTRY_EXCERPT_MAX = 320;
const ENTRY_AUTHOR_MAX = TEXT_LIMITS.entryCredit;

/** Why a gallery's photo (#4143) or a list row's picture is described where the entry shows the row, not from a list of every image. */
const DAMAGED_TEXT = 'Part of this text is damaged. Change it in the writer.';
const GALLERY_PHOTO_HELD = 'A gallery photo: change its alt text in the entry’s gallery.';
const LIST_PICTURE_HELD = 'In a list row: change its alt text in the entry’s list.';
const clipped = (t: string) => (t.length > 60 ? `${t.slice(0, 60)}…` : t);

/** The error a dry run raised, without the batch position the project adds for its own logs. */
const plainError = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Operation \d+ \([^)]*\): /, '');

/**
 * The edits that replace the chosen matches with `replacement`, as one batch, and what they change. Destinations
 * change only where a destination match was chosen: an address shown as text and its link are two matches, and the
 * link of a list item whose text changes is kept as it is unless its own match was chosen too. A link's label is
 * never touched by a change to its destination. The batch is tried on a copy of the project first: its error is
 * returned instead of being found on Replace, and anything else it would change is listed with the changes.
 * `entries`: the contact details the chosen matches leave without words (contactEntries), removed whole rather than
 * left empty. One that holds something else is refused instead.
 */
export function planReplace(state: ProjectState, chosen: ContentMatch[], replacement: string, entries: ContactEntry[] = []): ReplacePlan {
  const usable = chosen.filter((m) => !m.blocked);
  const skipped = chosen.length - usable.length;
  const groups = new Map<string, ContentMatch[]>();
  // Grown in place: a short word can match thousands of times in one long text.
  for (const m of usable) {
    const group = groups.get(m.field.key);
    if (group) group.push(m);
    else groups.set(m.field.key, [m]);
  }
  const operations: EditOperation[] = [];
  const changes: ContentChange[] = [];
  const planned = new Set<string>();
  /** The chosen matches each planned field's edit changes, by the field's key. */
  const replacedBy = new Map<string, string[]>();
  // One patch per list item, so its fields (and a kept link) are set together.
  const patches = new Map<string, { owner: OwnerRef; nodeId: string; prop: string; itemId: string; value: Record<string, unknown> }>();
  /** The list items removed whole: no field of theirs is patched. */
  const gone = new Set(entries.map(itemKey));
  const mixed = entries.find((e) => e.keeps);
  if (mixed) {
    const f = usable.find((m) => m.kind === 'text' && entryHolds(mixed, m.field))!.field;
    return {
      operations: [],
      changes: [],
      error: `${f.label} on ${f.where} would be left empty beside details of your own. Type new words, or leave that match out and change it in the inspector.`,
      skipped
    };
  }
  const entryEdits = new Map<
    string,
    {
      collectionId: string;
      entryId: string;
      value: Partial<Record<Exclude<EntryField, 'author' | 'body' | 'value' | 'pictureAlt'>, string>> & { body?: RichText };
      /** Its credits as Find read them (entryCredits), with the names written out replaced. */
      credits?: unknown[];
      values?: Record<string, unknown>;
      /** The cells changed in its list fields' rows (#6407), by the field's name. */
      cells?: Map<string, Array<{ id: string; cell: string; value: unknown }>>;
      /** The alt text of pictures in its text, by their number there (from 1). */
      pictures?: Map<number, string>;
    }
  >();
  const siteEdit: { name?: string; description?: string; holdingTitle?: string; holdingMessage?: string } = {};
  const identityEdit: Partial<Record<Exclude<IdentityTextField, IdentityListField>, string>> &
    Partial<Record<IdentityListField, unknown[]>> = {};
  const pageEdits = new Map<string, { seoTitle?: string; description?: string; socialTitle?: string; socialDescription?: string }>();
  /** The directory's authors whose name, role or bio a match changes (#4332), by ID. */
  const authorEdits = new Map<string, Partial<Record<AuthorTextField, string>>>();
  const tooLong = (what: string, max: number) =>
    `Replacing would make ${what} longer than ${max} characters. Use shorter words, or leave that match out.`;
  for (const ms of groups.values()) {
    const f = ms[0].field;
    const s = f.source;
    if (!s && !f.entry && !f.setting) continue;
    const next = replaceIn(state, f, ms, replacement);
    if (!next) continue;
    if (next.error) return { operations: [], changes: [], error: next.error, skipped };
    // An image left without words says nothing to a screen reader: it is described again, or marked decorative, by hand.
    if (f.alt) {
      const words = String(next.value).trim();
      if (!words)
        return {
          operations: [],
          changes: [],
          error: `Replacing would leave ${f.label.replace(/ › Alt text$/, '')} on ${f.where} without alt text. Use other words, or leave that match out.`,
          skipped
        };
      if (words.length > TEXT_LIMITS.imageAlt)
        return {
          operations: [],
          changes: [],
          error: tooLong(`the alt text of ${f.label.replace(/ › Alt text$/, '')} on ${f.where}`, TEXT_LIMITS.imageAlt),
          skipped
        };
    }
    // An image's words are written back with the image they describe.
    const value = storedFieldValue(f, next.value);
    planned.add(f.key);
    replacedBy.set(f.key, next.ids);
    changes.push(...next.changes);
    const owner = f.owner;
    if (f.setting) {
      const st = f.setting;
      if (st.kind === 'site') siteEdit[st.field] = next.value as string;
      else if (st.kind === 'author') authorEdits.set(st.authorId, { ...authorEdits.get(st.authorId), [st.field]: next.value as string });
      else if (st.kind === 'identity') {
        if (isIdentityList(st.field)) identityEdit[st.field] = next.value as unknown[];
        else identityEdit[st.field] = next.value as string;
      } else pageEdits.set(st.pageId, { ...pageEdits.get(st.pageId), [st.field]: next.value as string });
    } else if (owner.kind === 'entry') {
      // One edit per entry, so its title, excerpt and text change together.
      const { collectionId, entryId, field } = f.entry!;
      const k = JSON.stringify([collectionId, entryId]);
      const edit = entryEdits.get(k) ?? { collectionId, entryId, value: {} };
      const { valueName, row } = f.entry!;
      if (field === 'value' && row) {
        const cells = (edit.cells ??= new Map()).get(valueName!) ?? [];
        cells.push({ ...row, value });
        edit.cells.set(valueName!, cells);
      } else if (field === 'value') edit.values = { ...edit.values, [valueName!]: value };
      else if (field === 'body') edit.value.body = next.value as RichText;
      else if (field === 'author') edit.credits = next.value as unknown[];
      else if (field === 'pictureAlt') (edit.pictures ??= new Map()).set(f.alt!.picture!, next.value as string);
      else edit.value[field] = next.value as string;
      entryEdits.set(k, edit);
    } else if (!s || owner.kind === 'site') continue;
    else if (s.kind === 'node') operations.push({ type: 'node.setContent', owner, nodeId: f.nodeId, field: s.field, value });
    // A table's column name and cell, each changed by its own IDs: the rest of the table stays as it is.
    else if (s.kind === 'tableColumn')
      operations.push({
        type: 'instance.editTable',
        owner,
        nodeId: f.nodeId,
        prop: s.prop,
        action: 'renameColumn',
        columnId: s.columnId,
        value: next.value as string
      });
    else if (s.kind === 'tableCell') {
      // A cell is one paragraph: emptied, it holds nothing.
      const [block] = next.value as RichText;
      const spans = block && isTextBlock(block) ? block.spans : [];
      operations.push({
        type: 'instance.editTable',
        owner,
        nodeId: f.nodeId,
        prop: s.prop,
        action: 'setCell',
        rowId: s.rowId,
        columnId: s.columnId,
        value: spans
      });
    }
    // One field of an object property is replaced alone; the object's other fields stay as they are.
    else if (!s.itemId || !s.field)
      operations.push({
        type: 'instance.setProp',
        owner,
        nodeId: f.nodeId,
        prop: s.prop,
        ...(!s.itemId && s.field !== undefined ? { field: s.field } : {}),
        value
      });
    else {
      const k = itemKey({ owner, nodeId: f.nodeId, prop: s.prop, itemId: s.itemId });
      if (gone.has(k)) continue;
      const patch = patches.get(k) ?? { owner, nodeId: f.nodeId, prop: s.prop, itemId: s.itemId, value: {} };
      patch.value[s.field] = value;
      patches.set(k, patch);
    }
  }
  /** A field that reads as it is stored already changes nothing, and is not listed as a change. */
  const unplanned = (key: string) => {
    planned.delete(key);
    for (let i = changes.length - 1; i >= 0; i--) if (changes[i].field.key === key) changes.splice(i, 1);
  };
  // The site first: renaming it carries the new name into the header and footer that show it, and a header given the
  // new name before the rename would be taken for a label of the author's own, which no later rename changes.
  const site: typeof siteEdit = {};
  if (siteEdit.name !== undefined) {
    const name = siteNameText(siteEdit.name);
    if (!name)
      return {
        operations: [],
        changes: [],
        error: 'Replacing would leave the site without a name. Use other words, or leave that match out.',
        skipped
      };
    if (name.length > SITE_NAME_MAX) return { operations: [], changes: [], error: tooLong('the site name', SITE_NAME_MAX), skipped };
    if (name !== state.site.name) site.name = name;
    else unplanned(JSON.stringify(['site', 'site', 'name']));
  }
  if (siteEdit.description !== undefined) {
    if (siteEdit.description.length > TEXT_LIMITS.siteDescription)
      return { operations: [], changes: [], error: tooLong('the site’s default description', TEXT_LIMITS.siteDescription), skipped };
    // Spaces alone are no description: pages without their own then have none, as the review says.
    site.description = siteEdit.description.trim() ? siteEdit.description : '';
  }
  // The holding page's words, as the site stores them: emptied, the mode's default shows again.
  const holding = [
    ['holdingTitle', 'title', holdingTitleText, HOLDING_TITLE_MAX],
    ['holdingMessage', 'message', holdingMessageText, HOLDING_MESSAGE_MAX]
  ] as const;
  for (const [field, part, stored, max] of holding) {
    const typed = siteEdit[field];
    if (typed === undefined) continue;
    const words = stored(typed);
    const page = shownPageMode(state.site) === 'password' ? 'lock page' : 'holding page';
    if (words.length > max) return { operations: [], changes: [], error: tooLong(`the ${page} ${part}`, max), skipped };
    if (words !== state.site.holdingPage?.[part]) site[field] = words;
    else unplanned(JSON.stringify(['site', 'site', field]));
  }
  // The publisher's details, checked as Published by checks them (by the edit itself, below).
  const { openingHours: hours, areaServed: areas, ...texts } = identityEdit;
  const identity: IdentityPatch = { ...texts };
  // The whole list, a line left empty removed as Site details removes it. Anything but text a hand edit left in it
  // stays, so the edit refuses it rather than dropping it unseen.
  const kept = (lines: unknown[]) => lines.filter((line) => typeof line !== 'string' || line.trim()) as string[];
  if (hours !== undefined) identity.openingHours = kept(hours);
  if (areas !== undefined) identity.areaServed = kept(areas);
  // A detail Published by would store as it is (spaced differently, say) changes nothing, and is not listed.
  const asStored = patchIdentity(state.site.identity, identity, () => true);
  if (asStored.ok) {
    for (const key of Object.keys(identity) as IdentityTextField[]) {
      if (JSON.stringify(asStored.value?.[key]) !== JSON.stringify(state.site.identity?.[key])) continue;
      delete identity[key];
      unplanned(JSON.stringify(['site', 'identity', key]));
    }
  }
  // Stored as Published by keeps them: each period checked once, so a period split in two never takes the list past
  // what it holds while the periods it keeps fit.
  if (identity.openingHours && asStored.ok) identity.openingHours = asStored.value?.openingHours ?? [];
  if (identity.areaServed && asStored.ok) identity.areaServed = asStored.value?.areaServed ?? [];
  // The header and footer follow the site's name and description, and the sections showing a detail follow it. A
  // name or description that reads as a detail changing with it (old or new) would be carried on as the other, and
  // stop following its own: refused, to be replaced one at a time.
  const renames = site.name !== undefined || site.description !== undefined;
  if (Object.keys(identity).length && renames && asStored.ok) {
    const was = detailTexts(state.site);
    const now = detailTexts({ ...state.site, identity: asStored.value });
    const texts = [state.site.name, site.name, state.site.description, site.description].filter(
      (t): t is string => typeof t === 'string' && !!t.trim()
    );
    const clash = BUSINESS_DETAILS.find((d) => was[d] !== now[d] && texts.some((t) => [was[d], now[d]].some((v) => !!v && says(d, t, v))));
    if (clash)
      return {
        operations: [],
        changes: [],
        error: `Replacing would change the site’s name or description and its ${DETAIL_NAMES[clash]} together while they read the same, so the header and footer could follow the wrong one. Replace them one at a time.`,
        skipped
      };
  }
  // The publisher's details change before the site's name, so a header a rename gives the new name is never read as
  // an old detail the details' change carries on.
  const siteOps: EditOperation[] = [];
  if (Object.keys(identity).length) siteOps.push({ type: 'site.update', identity });
  if (Object.keys(site).length) siteOps.push({ type: 'site.update', ...site });
  operations.unshift(...siteOps);
  // A change of the publisher's details carries into the sections that show them, their links too (#1368): a link
  // kept alongside a chosen text is kept as that change leaves it, not as it was before.
  let carried = state;
  if (Object.keys(identity).length) {
    try {
      carried = applyOperations(state, siteOps).state;
    } catch {
      // Refused: the dry run below says why.
    }
  }
  for (const p of patches.values()) {
    const inst = treeOf(state, p.owner)?.nodes[p.nodeId];
    const def = inst?.kind === 'instance' ? own(state.components, inst.definitionId) : undefined;
    // An address shown as text carries its link along when edited alone; here the link moves only if chosen.
    for (const pair of def ? itemLinkPairs(def, p.prop) : []) {
      if (Object.hasOwn(p.value, pair.text) && !Object.hasOwn(p.value, pair.link)) {
        const link = itemValue(carried, p.owner, p.nodeId, p.prop, p.itemId, pair.link);
        if (link !== undefined) p.value[pair.link] = structuredClone(link);
      }
    }
    operations.push({ type: 'instance.setProp', owner: p.owner, nodeId: p.nodeId, prop: p.prop, itemId: p.itemId, value: p.value });
  }
  for (const { owner, nodeId, prop, itemId } of entries) operations.push({ type: 'instance.listRemove', owner, nodeId, prop, itemId });
  for (const [pageId, edit] of pageEdits) {
    const name = `“${clipped(state.pages[pageId]?.title ?? 'the page')}”`;
    if ((edit.seoTitle?.length ?? 0) > TEXT_LIMITS.seoTitle)
      return { operations: [], changes: [], error: tooLong(`the search title of ${name}`, TEXT_LIMITS.seoTitle), skipped };
    if ((edit.description?.length ?? 0) > TEXT_LIMITS.pageDescription)
      return { operations: [], changes: [], error: tooLong(`the search description of ${name}`, TEXT_LIMITS.pageDescription), skipped };
    if ((edit.socialTitle?.length ?? 0) > TEXT_LIMITS.seoTitle)
      return { operations: [], changes: [], error: tooLong(`the sharing title of ${name}`, TEXT_LIMITS.seoTitle), skipped };
    if ((edit.socialDescription?.length ?? 0) > TEXT_LIMITS.pageDescription)
      return { operations: [], changes: [], error: tooLong(`the sharing description of ${name}`, TEXT_LIMITS.pageDescription), skipped };
    // Spaces alone are no search text: left empty, the page's default shows, as the review says.
    const blank = (v: string | undefined) => (v !== undefined && !v.trim() ? '' : v);
    operations.push({
      type: 'page.update',
      pageId,
      ...(edit.seoTitle !== undefined ? { seoTitle: blank(edit.seoTitle) } : {}),
      ...(edit.description !== undefined ? { description: blank(edit.description) } : {}),
      ...(edit.socialTitle !== undefined ? { socialTitle: blank(edit.socialTitle) } : {}),
      ...(edit.socialDescription !== undefined ? { socialDescription: blank(edit.socialDescription) } : {})
    });
  }
  // The directory's authors (#4332): a name, role or bio changed where the directory keeps it, so every post crediting
  // them keeps the credit and shows the change. A rename keeps their address.
  for (const [authorId, edit] of authorEdits) {
    const was = own(projectAuthors(state), authorId);
    if (!was) continue;
    const who = `the author “${clipped(String(was.name ?? authorId))}”`;
    const op: { type: 'author.update'; authorId: string } & Partial<Record<AuthorTextField, string>> = { type: 'author.update', authorId };
    if (edit.name !== undefined) {
      const name = edit.name.replace(/\s+/g, ' ').trim();
      if (!name)
        return {
          operations: [],
          changes: [],
          error: `Replacing would leave ${who} without a name. Use other words, or leave that match out.`,
          skipped
        };
      if (name.length > TEXT_LIMITS.authorName)
        return { operations: [], changes: [], error: tooLong(`the name of ${who}`, TEXT_LIMITS.authorName), skipped };
      if (name !== was.name) op.name = name;
      else unplanned(JSON.stringify(['author', authorId, 'name']));
    }
    if (edit.role !== undefined) {
      const role = edit.role.replace(/\s+/g, ' ').trim();
      if (role.length > TEXT_LIMITS.authorRole)
        return { operations: [], changes: [], error: tooLong(`the role of ${who}`, TEXT_LIMITS.authorRole), skipped };
      if (role !== (was.role ?? '')) op.role = role;
      else unplanned(JSON.stringify(['author', authorId, 'role']));
    }
    if (edit.bio !== undefined) {
      const bio = edit.bio.trim();
      if (bio.length > TEXT_LIMITS.authorBio)
        return { operations: [], changes: [], error: tooLong(`the bio of ${who}`, TEXT_LIMITS.authorBio), skipped };
      if (bio !== (was.bio ?? '')) op.bio = bio;
      else unplanned(JSON.stringify(['author', authorId, 'bio']));
    }
    if (Object.keys(op).length > 2) operations.push(op);
  }
  for (const e of entryEdits.values()) {
    const entry = own(state.collections ?? {}, e.collectionId)?.entries[e.entryId];
    const name = `“${clipped(entry?.title ?? 'the entry')}”`;
    // As the entry edit stores them: trimmed, and an excerpt left empty removed.
    const edit: {
      title?: string;
      authors?: EntryAuthorCredit[] | null;
      excerpt?: string | null;
      body?: RichText;
      seoTitle?: string;
      description?: string;
      socialTitle?: string;
      socialDescription?: string;
      featuredImageAlt?: string;
      values?: Record<string, unknown>;
    } = {};
    if (e.value.title !== undefined) {
      const title = e.value.title.trim();
      if (!title)
        return {
          operations: [],
          changes: [],
          error: `Replacing would leave ${name} without a title. Use other words, or leave that match out.`,
          skipped
        };
      if (title.length > ENTRY_TITLE_MAX)
        return {
          operations: [],
          changes: [],
          error: `Replacing would make the title of ${name} longer than ${ENTRY_TITLE_MAX} characters. Use shorter words, or leave that match out.`,
          skipped
        };
      if (title !== entry?.title) edit.title = title;
    }
    // Its credits (#4332): each name written out replaced in its place, on one line; one left empty is no longer
    // credited. The directory's authors it credits stay as they are, in their order: their names change in the directory.
    if (e.credits !== undefined) {
      const credits: EntryAuthorCredit[] = [];
      for (const [i, c] of e.credits.entries()) {
        if (typeof c !== 'string') {
          if (isProfileCredit(c)) credits.push({ authorId: c.authorId });
          else credits.push(c as EntryAuthorCredit);
          continue;
        }
        // A name no match changed stays exactly as written.
        const was = entry?.authors?.[i];
        if (was && 'credit' in was && was.credit === c) {
          credits.push(was);
          continue;
        }
        const credit = c.replace(/\s+/g, ' ').trim();
        if (!credit) continue;
        if (credit.length > ENTRY_AUTHOR_MAX)
          return {
            operations: [],
            changes: [],
            error: `Replacing would make an author of ${name} longer than ${ENTRY_AUTHOR_MAX} characters. Use shorter words, or leave that match out.`,
            skipped
          };
        const problem = creditTextProblem(credit);
        if (problem) return { operations: [], changes: [], error: `${name}: ${problem}`, skipped };
        credits.push({ credit });
      }
      if (JSON.stringify(credits) !== JSON.stringify(entry?.authors ?? [])) edit.authors = credits.length ? credits : null;
    }
    if (e.value.excerpt !== undefined) {
      const excerpt = e.value.excerpt.trim();
      if (excerpt.length > ENTRY_EXCERPT_MAX)
        return {
          operations: [],
          changes: [],
          error: `Replacing would make the excerpt of ${name} longer than ${ENTRY_EXCERPT_MAX} characters. Use shorter words, or leave that match out.`,
          skipped
        };
      if (excerpt !== (entry?.excerpt ?? '')) edit.excerpt = excerpt || null;
    }
    // Its text, as the replacement left it (the edit tidies it as the writer's save does).
    if (e.value.body !== undefined) edit.body = e.value.body;
    // The featured image's own alt text, as the entry stores it (on one line). Words that read as the picture's do now
    // change nothing, and are not stored: one taking the library's suggestion keeps following it.
    if (e.value.featuredImageAlt !== undefined) {
      const words = oneLineAlt(e.value.featuredImageAlt);
      if (entry && words !== oneLineAlt(featuredPicture(state, entry)?.alt)) edit.featuredImageAlt = words;
      else unplanned(JSON.stringify(['entry', e.collectionId, e.entryId, 'alt', 'featured']));
    }
    // Its pictures' alt text, in its text as any other change of the words leaves it: pictures keep their order. Each
    // as the text stores it (on one line): one that reads as before changes nothing.
    if (e.pictures && entry) {
      const blocks = structuredClone(edit.body ?? toRichText(entry.body));
      let n = 0;
      for (const b of blocks) {
        if (!isImageBlock(b) || !e.pictures.has(++n)) continue;
        const words = oneLineAlt(e.pictures.get(n));
        if (words !== oneLineAlt(b.alt)) b.alt = words;
        else unplanned(JSON.stringify(['entry', e.collectionId, e.entryId, 'alt', 'picture', n]));
      }
      if (JSON.stringify(blocks) !== JSON.stringify(edit.body ?? toRichText(entry.body))) edit.body = blocks;
    }
    // Its own search title and description, as written; left empty, the entry's defaults show again.
    // Trimmed, as the entry edit stores them.
    if (e.value.seoTitle !== undefined) {
      const seoTitle = e.value.seoTitle.trim();
      if (seoTitle.length > TEXT_LIMITS.seoTitle)
        return { operations: [], changes: [], error: tooLong(`the search title of ${name}`, TEXT_LIMITS.seoTitle), skipped };
      if (seoTitle !== (entry?.seo?.title ?? '')) edit.seoTitle = seoTitle;
    }
    if (e.value.seoDescription !== undefined) {
      const description = e.value.seoDescription.trim();
      if (description.length > TEXT_LIMITS.pageDescription)
        return { operations: [], changes: [], error: tooLong(`the search description of ${name}`, TEXT_LIMITS.pageDescription), skipped };
      if (description !== (entry?.seo?.description ?? '')) edit.description = description;
    }
    for (const [field, max, what] of [
      ['socialTitle', TEXT_LIMITS.seoTitle, 'sharing title'],
      ['socialDescription', TEXT_LIMITS.pageDescription, 'sharing description']
    ] as const) {
      const value = e.value[field]?.trim();
      if (value === undefined) continue;
      if (value.length > max) return { operations: [], changes: [], error: tooLong(`the ${what} of ${name}`, max), skipped };
      if (value !== (entry?.seo?.[field] ?? '')) edit[field] = value;
    }
    // Its custom fields, as each field's value is stored.
    if (e.values) edit.values = e.values;
    // A list's rows are stored together: every row as it is, in its place, with the changed cells alone replaced.
    for (const [field, cells] of e.cells ?? []) {
      const was: unknown = own(entry?.values ?? {}, field);
      const rows = (Array.isArray(was) ? structuredClone(was) : []) as ListItem[];
      for (const c of cells) {
        const row = rows.find((r) => r?.id === c.id);
        if (!row) return { operations: [], changes: [], error: `A row of ${name} with a match in it is gone. Search again.`, skipped };
        row[c.cell] = c.value;
      }
      edit.values = { ...edit.values, [field]: rows };
    }
    const stores: Record<Exclude<EntryField, 'value'>, keyof typeof edit> = {
      title: 'title',
      author: 'authors',
      excerpt: 'excerpt',
      body: 'body',
      seoTitle: 'seoTitle',
      seoDescription: 'description',
      socialTitle: 'socialTitle',
      socialDescription: 'socialDescription',
      featuredImageAlt: 'featuredImageAlt',
      pictureAlt: 'body'
    };
    for (const field of ['title', 'excerpt', 'body', 'seoTitle', 'seoDescription', 'socialTitle', 'socialDescription'] as const) {
      if (Object.hasOwn(e.value, field) && !Object.hasOwn(edit, stores[field]))
        unplanned(JSON.stringify(['entry', e.collectionId, e.entryId, 'text', field]));
    }
    if (e.credits !== undefined && !Object.hasOwn(edit, 'authors'))
      unplanned(JSON.stringify(['entry', e.collectionId, e.entryId, 'text', 'author']));
    if (Object.keys(edit).length) operations.push({ type: 'entry.update', collectionId: e.collectionId, entryId: e.entryId, ...edit });
  }
  if (!operations.length) return { operations, changes, skipped, replaced: [] };
  // Checked as the project checks an edit it is sent (a title's length, say), which a dry run alone does not.
  const checked: EditOperation[] = [];
  for (const op of operations) {
    const v = validateOperation(op);
    if (!v.ok) return { operations: [], changes, error: v.message, skipped };
    checked.push(v.op);
  }
  let after: ProjectState;
  try {
    after = applyOperations(state, checked).state;
  } catch (e) {
    return { operations: [], changes, error: plainError(e), skipped };
  }
  const was = shownBy(state, contentFields(state));
  const now = shownBy(after, contentFields(after));
  /** The project as the edits leave it, for a review row that names its own value `after`. */
  const landed = after;
  // The chosen changes as the project stores and shows them: a field the edit hides is no longer shown, and one the
  // project reads back as it was (after tidying it) is not a change.
  const reviewed = changes.flatMap((c): ContentChange[] => {
    const b = now.get(c.field.key);
    if (c.field.rich) return [b ? c : { ...c, after: c.kind === 'link' ? 'No link' : 'Not shown' }];
    if (b && JSON.stringify(b.field.value) === JSON.stringify(c.field.value)) return [];
    // A setting left empty is still there: the site shows its default in its place.
    // The site's own description is that default: pages without one of their own then have none.
    const plain =
      c.field.setting?.kind === 'site'
        ? c.field.setting.field === 'name' || c.field.setting.field === 'description'
        : c.field.setting?.kind === 'identity' || c.field.setting?.kind === 'author';
    const cleared = plain
      ? 'Empty'
      : c.field.setting || (c.field.entry && /^(seo|social)/.test(c.field.entry.field))
        ? 'Empty: the default shows'
        : 'Not shown';
    // A byline left with no name written out still reads as the directory's authors it credits, or credits no one.
    const byline = () => {
      const e = c.field.entry!;
      return entryByline(landed, own(landed.collections ?? {}, e.collectionId)?.entries[e.entryId]) || 'No one';
    };
    const after = c.kind === 'link' ? (b?.links[0] ?? 'No link') : b ? b.text : c.field.entry?.field === 'author' ? byline() : cleared;
    // Spaces a page collapses still change what is stored: say so rather than show two equal lines.
    return [{ ...c, after: after === c.before ? `${after} (spacing changed)` : after }];
  });
  // Anything else the edits change: a field that shows or hides with them, or a link the project moves itself.
  for (const key of new Set([...was.keys(), ...now.keys()])) {
    if (planned.has(key)) continue;
    const a = was.get(key);
    const b = now.get(key);
    const field = (b ?? a)!.field;
    if ((a?.text ?? '') !== (b?.text ?? ''))
      reviewed.push({ field, kind: 'text', before: a ? a.text : 'Not shown', after: b ? b.text : 'Not shown', knockOn: true });
    if (JSON.stringify(a?.links ?? []) !== JSON.stringify(b?.links ?? []))
      reviewed.push({
        field,
        kind: 'link',
        before: a?.links.join(', ') || 'No link',
        after: b?.links.join(', ') || 'No link',
        knockOn: true
      });
  }
  const notice = renameNotice(state, after);
  // Counted by the fields the project stores differently: one it reads back as it was changes none of its matches.
  const stays = new Set(changes.filter((c) => !reviewed.some((r) => r.field.key === c.field.key)).map((c) => c.field.key));
  const replaced = [...replacedBy].filter(([key]) => planned.has(key) && !stays.has(key)).flatMap(([, ids]) => ids);
  return { operations, changes: reviewed, skipped, replaced, ...(notice ? { notice } : {}) };
}

// ---------------------------------------------------------------------------
// Call links a replaced number leaves behind
// ---------------------------------------------------------------------------

/** A phone number the chosen matches change in words, and the numbers the same words show afterwards. */
interface ReplacedNumber {
  field: ContentField;
  part: string;
  start: number;
  end: number;
  /** As written, with plain hyphens, so it reads as the number alone does. */
  was: string;
  contact: Contact;
  now: NumberSpan[];
}

const plainDashes = (t: string) => t.replace(/[\u2012\u2013\uff0d]/g, '-');

/** A short number (116117), which contactInText leaves as words: five or six digits, the same one only when dialled the same. */
const shortNumber = (t: string): Contact | null => {
  const digits = dialString(t);
  return /^\d{5,6}$/.test(digits) ? { kind: 'tel', digits } : null;
};
const numberOf = (n: NumberSpan): Contact | null => n.contact ?? shortNumber(n.text);
const dialled = (link: LinkValue): Contact | null => contactInLink(link) ?? shortNumber(link.target);

/** The phone numbers in words that the batch changes. */
function replacedNumbers(state: ProjectState, chosen: ContentMatch[], replacement: string): ReplacedNumber[] {
  const runs = new Map<string, ContentMatch[]>();
  for (const m of chosen) {
    if (m.kind !== 'text') continue;
    const k = partKey(m);
    const run = runs.get(k);
    if (run) run.push(m);
    else runs.set(k, [m]);
  }
  const out: ReplacedNumber[] = [];
  for (const ms of runs.values()) {
    const { field, part } = ms[0];
    const text = partsOf(state, field).find((p) => p.path === part)?.text ?? '';
    const next = spliceText(text, ms, replacement);
    // Read in the whole of the new words, as digits beside the match may now be part of its number; short ones only alone.
    const all = numbersInText(next, 5);
    for (const n of numbersInText(text, 5)) {
      const contact = numberOf(n);
      const over = ms.filter((m) => m.start < n.end && m.end > n.start);
      if (!contact || !over.length) continue;
      const moved = (at: number) => ms.filter((m) => m.end <= at).reduce((d, m) => d + replacement.length - (m.end - m.start), at);
      const start = moved(Math.min(n.start, ...over.map((m) => m.start)));
      const end = moved(Math.max(n.end, ...over.map((m) => m.end)));
      const here = all.filter((x) => x.start < end && x.end > start);
      out.push({ field, part, start: n.start, end: n.end, was: plainDashes(n.text), contact, now: here });
    }
  }
  return out;
}

/** Names the part of a field a match is in. */
export const partKey = (m: Pick<ContentMatch, 'field' | 'part'>) => `${m.field.key}|${m.part}`;

/** What a destination belongs with: the element, or the list item of it, whose words are its label. An entry's field, or a setting, stands alone. */
function labelledWith(f: ContentField): string {
  if (f.entry || f.setting) return f.key;
  const s = f.source?.kind === 'prop' && f.source.field !== undefined ? f.source : undefined;
  return JSON.stringify([f.owner.kind, f.owner.id, f.nodeId, s ? [s.prop, s.itemId ?? null] : null]);
}

/**
 * The words that label a destination: in rich text the linked ones (`run`, in their paragraph or list item), a
 * placement's link the words its design shows on it, or the label named for it (labelKeyFor). `its` is false where
 * neither says, and the words are only those beside it, `beside`.
 */
function labelsOf(
  state: ProjectState,
  f: ContentField,
  part: Part,
  beside: Array<{ field: ContentField; part: Part }>
): { labels: Array<{ key: string; path: string; text: string }>; its: boolean; run?: { start: number; end: number } } {
  if (part.spans && part.span !== undefined) {
    const at = (i: number) => part.spans!.slice(0, i).reduce((n, sp) => n + sp.text.length, 0);
    return {
      labels: [{ key: f.key, path: part.path.split('@')[0], text: part.spans.map((sp) => sp.text).join('') }],
      its: true,
      run: { start: at(part.span), end: at(part.spanEnd ?? part.span + 1) }
    };
  }
  const words = (list: typeof beside) => list.map((w) => ({ key: w.field.key, path: w.part.path, text: w.part.text }));
  const s = f.source;
  if (s?.kind !== 'prop') return { labels: words(beside), its: s?.kind === 'node' };
  const node = f.owner.kind === 'entry' || f.owner.kind === 'site' ? undefined : treeOf(state, f.owner)?.nodes[f.nodeId];
  const def = node?.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
  const name = s.field ?? s.prop;
  const pairs = !def
    ? []
    : s.itemId
      ? itemLinkPairs(def, s.prop, true)
      : propLinkPairs(def, { ...(s.field !== undefined ? { object: s.prop } : {}), every: true });
  const names = new Set(pairs.filter((p) => p.link === name).map((p) => p.text));
  if (!names.size) names.add(labelKeyFor(name));
  const named = beside.filter((w) => w.field.source?.kind === 'prop' && names.has(w.field.source.field ?? w.field.source.prop));
  return { labels: words(named.length ? named : beside), its: named.length > 0 };
}

/**
 * The call links that would still dial a phone number after `plan` (planReplace's, for the same chosen matches) changes
 * it in words (#6411): each the whole of a destination, held like any other match where it can't be changed here, with
 * `to`, the number it would dial instead, when the new words show one. Planned with the chosen matches, it changes too.
 *
 * Links in `found` (by partKey) are left out: the search lists those itself. So is a link whose own label keeps the old
 * number, as the author left that label as it is, and one whose number only may be the one replaced: a number written
 * without its area code ends many others, so it counts only for what its own labels' links dial.
 */
export function callLinksLeft(
  state: ProjectState,
  chosen: ContentMatch[],
  replacement: string,
  plan: ReplacePlan,
  found: ReadonlySet<string> = new Set()
): ContentMatch[] {
  if (plan.error || !plan.operations.length) return [];
  const made = new Set(plan.replaced);
  const replaced = replacedNumbers(
    state,
    chosen.filter((m) => made.has(m.id)),
    replacement
  );
  if (!replaced.length) return [];
  const fields = contentFields(state).filter((f) => !f.computed);
  const words = new Map<string, Array<{ field: ContentField; part: Part }>>();
  const links: Array<{ field: ContentField; part: Part; link: LinkValue; opens: Contact; from: ReplacedNumber[]; own: ReplacedNumber[] }> =
    [];
  for (const field of fields) {
    for (const part of partsOf(state, field)) {
      if (part.kind === 'text') {
        const k = labelledWith(field);
        const list = words.get(k);
        if (list) list.push({ field, part });
        else words.set(k, [{ field, part }]);
        continue;
      }
      const link = part.span !== undefined ? part.spans?.[part.span]?.link : field.value;
      const opens = isLink(link) && link.type === 'tel' ? dialled(link) : null;
      const from = opens ? replaced.filter((r) => sameContact(r.contact, opens)) : [];
      if (opens && from.length) links.push({ field, part, link: link as LinkValue, opens, from, own: [] });
    }
  }
  if (!links.length) return [];
  const after = new Map(contentFields(applyOperations(state, plan.operations).state).map((f) => [f.key, f]));
  const left = links.filter((l) => {
    const { labels, its, run } = labelsOf(state, l.field, l.part, words.get(labelledWith(l.field)) ?? []);
    const inRun = (n: { start: number; end: number }) => !run || (n.start < run.end && n.end > run.start);
    const changed = l.from.filter((r) => inRun(r) && labels.some((w) => w.key === r.field.key && w.path === r.part));
    // Linked words as they are now, less the numbers changed; any other label as the batch leaves it.
    const text = (w: (typeof labels)[number]) => {
      const f = run ? undefined : after.get(w.key);
      return f ? (partsOf(state, f).find((p) => p.path === w.path)?.text ?? '') : w.text;
    };
    const keeps = labels.some((w) =>
      numbersInText(text(w), 5).some((n) => {
        const c = inRun(n) ? numberOf(n) : null;
        return !!c && sameContact(c, l.opens) && !(run && changed.some((r) => r.start === n.start));
      })
    );
    if (its) l.own = changed;
    return !keeps || (!its && changed.length > 0);
  });
  // Whether a replaced number is the one a link dials, and not one that only ends the same way.
  const sure = (l: (typeof links)[number], r: ReplacedNumber) =>
    l.own.includes(r) ||
    contactKey(r.contact) === contactKey(l.opens) ||
    links.some((o) => o.own.includes(r) && contactKey(o.opens) === contactKey(l.opens)) ||
    (/^[+0]|\d{10}/.test(dialString(r.was)) && links.every((o) => !o.from.includes(r) || sameContact(o.opens, l.opens)));
  // Asked of the field as the batch leaves it: rich text may have tidied its spans, so any link of the field counts.
  const dials = (f: ContentField, target: string) =>
    partsOf(state, f).some((p) => {
      const link = p.kind !== 'link' ? undefined : p.span !== undefined ? p.spans?.[p.span]?.link : f.value;
      return isLink(link) && link.type === 'tel' && dialString(link.target) === dialString(target);
    });
  const taken = new Set(chosen.filter((m) => m.kind === 'link').map(partKey));
  return left.flatMap((l): ContentMatch[] => {
    const m = matchAt(l.field, l.part, 0, l.part.text.length);
    const now = after.get(l.field.key);
    if (found.has(partKey(m)) || taken.has(partKey(m)) || !now || !dials(now, l.link.target)) return [];
    const from = l.own.length ? l.own : l.from.filter((r) => sure(l, r));
    if (!from.length) return [];
    const targets = new Set<string | undefined>();
    for (const r of from) {
      // The new words still show the number it dials: written another way, or beside others.
      const numbers = r.now.map(numberOf);
      if (numbers.some((c) => c && sameContact(c, l.opens))) return [];
      const [to] = numbers;
      if (numbers.length !== 1 || !to) {
        targets.add(undefined);
        continue;
      }
      // followText reads no short number: one is dialled as written.
      if (shortNumber(r.was) || shortNumber(r.now[0].text)) {
        targets.add(to.kind === 'tel' ? to.digits : undefined);
        continue;
      }
      const next = followText(r.was, plainDashes(r.now[0].text), l.link);
      // The same number with an extension: the link is right as it is.
      if (!next) return [];
      targets.add(next.target);
    }
    const [to] = targets;
    return [targets.size === 1 && to !== undefined ? { ...m, to } : m];
  });
}

/** Why a label that shows a changed call link's old number is left for the author to change (callLabelsLeft). */
const LABEL_SHARED = 'These words may label other links too. Open it to change the number it shows.';
const LABEL_NUMBERS = 'These words show more than one phone number. Open it to change the right one.';
const LABEL_JOINED = 'The number runs on past the link’s own words. Open it to change the number it shows.';

/**
 * The words that label a call link, by how the site pairs them (#6815): its own linked run of rich text, the text of
 * the same link or button, or the field the design shows on it and on no other destination (`sure`). A label only
 * named like the link (labelKeyFor), or one the design shows beside another destination too, is not sure.
 */
function labelOf(
  state: ProjectState,
  f: ContentField,
  part: Part,
  beside: Array<{ field: ContentField; part: Part }>
): Array<{ field: ContentField; part: Part; run?: { start: number; end: number }; sure: boolean }> {
  if (part.spans && part.span !== undefined) {
    const at = (i: number) => part.spans!.slice(0, i).reduce((n, sp) => n + sp.text.length, 0);
    const text = beside.find((w) => w.field.key === f.key && w.part.path === part.path.split('@')[0]);
    return text ? [{ ...text, run: { start: at(part.span), end: at(part.spanEnd ?? part.span + 1) }, sure: true }] : [];
  }
  const s = f.source;
  if (s?.kind === 'node') return beside.map((w) => ({ ...w, sure: beside.length === 1 }));
  if (s?.kind !== 'prop') return [];
  const node = f.owner.kind === 'entry' || f.owner.kind === 'site' ? undefined : treeOf(state, f.owner)?.nodes[f.nodeId];
  const def = node?.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
  if (!def) return [];
  const name = s.field ?? s.prop;
  const object = s.field !== undefined && !s.itemId ? { object: s.prop } : {};
  const every = s.itemId ? itemLinkPairs(def, s.prop, true) : propLinkPairs(def, { ...object, every: true });
  // Strictly paired: the design shows these words with this destination alone, and this destination with these words.
  const strict = s.itemId ? itemLinkPairs(def, s.prop) : propLinkPairs(def, object);
  const shared = s.itemId ? itemSharedTexts(def, s.prop) : new Set<string>();
  // A list handed whole to a section inside the design (`{ $prop: 'contacts' }`) may show its words there with another
  // destination, which itemSharedTexts can't see.
  const whole = (v: unknown, depth = 0): boolean =>
    depth < 12 &&
    !!v &&
    typeof v === 'object' &&
    (isBinding(v) && '$prop' in v
      ? v.$prop === s.prop && (v as { field?: unknown }).field === undefined
      : Object.values(v).some((x) => whole(x, depth + 1)));
  const handedOn = !!s.itemId && Object.values(def.tree?.nodes ?? {}).some((n) => n.kind === 'instance' && whole(n.props));
  const names = new Set(every.filter((p) => p.link === name).map((p) => p.text));
  const sure = new Set(
    strict
      .filter(
        (p) =>
          p.link === name && names.size === 1 && !handedOn && !shared.has(p.text) && every.filter((q) => q.text === p.text).length === 1
      )
      .map((p) => p.text)
  );
  if (!names.size) names.add(labelKeyFor(name));
  return beside
    .filter((w) => w.field.source?.kind === 'prop' && names.has(w.field.source.field ?? w.field.source.prop))
    .map((w) => ({ ...w, sure: w.field.source?.kind === 'prop' && sure.has(w.field.source.field ?? w.field.source.prop) }));
}

/**
 * The labels that would still show the number a call link dialled once `plan` (planReplace's, for the same chosen
 * matches) changes where it goes (#6815): the old number in each chosen destination's own words, with `to`, the number
 * it dials instead, so "Call (555) 010-0142" can read "Call +442079460142" in the same batch. A label held like any
 * other match where it can't be changed here, whose pairing is not sure (labelOf), or that shows more numbers than
 * that one, has a reason (`blocked`) and no `to`: the author changes it in the inspector.
 *
 * Words the search lists itself (`listed`, each by partKey and range), or ones a chosen match changes, are the author's
 * choice and left out where they cover the old number, as are labels that show no number, another one, or the very
 * digits the new destination dials. What the project would refuse of them (a design's length limit) the worker finds
 * when it plans the batch (plan-replace.worker-query.ts).
 */
export function callLabelsLeft(
  state: ProjectState,
  chosen: ContentMatch[],
  replacement: string,
  plan: ReplacePlan,
  listed: ReadonlyArray<readonly [string, number, number]> = []
): ContentMatch[] {
  if (plan.error || !plan.operations.length) return [];
  const made = new Set(plan.replaced);
  const dests = new Map<string, ContentMatch[]>();
  for (const m of chosen) {
    if (m.kind !== 'link' || m.blocked || !made.has(m.id) || m.field.entry || m.field.setting) continue;
    const k = partKey(m);
    const list = dests.get(k);
    if (list) list.push(m);
    else dests.set(k, [m]);
  }
  if (!dests.size) return [];
  const taken = [...listed, ...chosen.filter((m) => m.kind === 'text').map((m) => [partKey(m), m.start, m.end] as const)];
  /** The numbers words show, in rich text those of its linked run alone, so a digit beside the link is never read with them. */
  const shown = (text: string, run?: { start: number; end: number }) =>
    run
      ? numbersInText(text.slice(run.start, run.end), 5).map((n) => ({ ...n, start: n.start + run.start, end: n.end + run.start }))
      : numbersInText(text, 5);
  const owners = new Set([...dests.values()].map((ms) => labelledWith(ms[0].field)));
  const words = new Map<string, Array<{ field: ContentField; part: Part }>>();
  for (const field of contentFields(state)) {
    if (field.computed || field.kind === 'link') continue;
    const k = labelledWith(field);
    if (!owners.has(k)) continue;
    for (const part of partsOf(state, field)) {
      if (part.kind !== 'text') continue;
      const list = words.get(k);
      if (list) list.push({ field, part });
      else words.set(k, [{ field, part }]);
    }
  }
  const out = new Map<string, ContentMatch>();
  const clash = new Set<string>();
  for (const ms of dests.values()) {
    const { field } = ms[0];
    const part = partsOf(state, field).find((p) => p.path === ms[0].part);
    const link = part?.span !== undefined ? part.spans?.[part.span]?.link : field.value;
    if (!part || !isLink(link) || link.type !== 'tel') continue;
    const was = dialled(link);
    // The destination as the batch writes it (replaceIn), and the number that dials.
    const next = stored(state, { ...link, target: spliceText(part.text, ms, replacement).slice(part.offset ?? 0) });
    const now = next.type === 'tel' ? dialled(next) : null;
    // Written another way, the same digits dial the same number; a number written for home that only ends the same way
    // does not, so its label is still asked about.
    if (!was || !now || contactKey(was) === contactKey(now)) continue;
    for (const label of labelOf(state, field, part, words.get(labelledWith(field)) ?? [])) {
      const { run } = label;
      const numbers = shown(label.part.text, run);
      // The old number as the words show it, unless they show the very digits the new destination dials. A number written
      // for home may read as both ("(207) 946-0142" for +12079460142 and +442079460142): it is still the old one's.
      const old = numbers.filter((n) => {
        const c = numberOf(n);
        return !!c && sameContact(c, was) && contactKey(c) !== contactKey(now);
      });
      if (!old.length) continue;
      const key = partKey({ field: label.field, part: label.part.path });
      if (taken.some(([k, a, b]) => k === key && a < old[0].end && b > old[0].start)) continue;
      const m = matchAt(label.field, label.part, old[0].start, old[0].end);
      // In rich text, digits just outside the link (a "+1 " before it) may be read as part of the number.
      const joined =
        !!run &&
        numbersInText(label.part.text, 5).some((n) => n.start < m.end && n.end > m.start && (n.start < run.start || n.end > run.end));
      const why = !label.sure ? LABEL_SHARED : numbers.length > 1 ? LABEL_NUMBERS : joined ? LABEL_JOINED : undefined;
      // The new words must read as the number the link will dial, as the project's check reads them: in rich text, its run.
      const grown = run && { start: run.start, end: run.end + next.target.length - (m.end - m.start) };
      const reads = shown(spliceText(label.part.text, [{ start: m.start, end: m.end, to: next.target }], ''), grown).map(numberOf);
      const held = m.blocked ?? why ?? (reads.length !== 1 || !reads[0] || !sameContact(reads[0], now) ? LABEL_NUMBERS : undefined);
      const row: ContentMatch = held ? { ...m, blocked: held } : { ...m, to: next.target };
      // Two destinations changed to different numbers can't both be shown by one label.
      const had = out.get(m.id);
      if (had && had.to !== row.to) clash.add(m.id);
      else out.set(m.id, row);
    }
  }
  return [...out.values()].map((m) => {
    if (!clash.has(m.id)) return m;
    const { to: _to, ...held } = m;
    void _to;
    return { ...held, blocked: held.blocked ?? LABEL_SHARED };
  });
}

/** The most a site name holds (see site.update in @shared/ops). */
const SITE_NAME_MAX = 80;

/**
 * Said when the edits change the name a shared header or footer shows for the site, and leave the site's own name as
 * it is: the browser tab, search results and link previews would go on naming the site the old way.
 */
function renameNotice(state: ProjectState, after: ProjectState): string | undefined {
  const now = brandPlacements(after);
  for (const p of brandPlacements(state)) {
    if (!followsSiteName(state, p.node, BRAND_PROP)) continue;
    const q = now.find((x) => x.part === p.part && x.node.id === p.node.id);
    const label = q ? brandLabel(q) : '';
    // Compared as the rename compares it: a label spaced differently no longer follows the name.
    if (!q || !label || label === after.site.name) continue;
    return after.site.name === state.site.name
      ? `The shared ${p.part} will show “${clipped(label)}” while the site is still named “${clipped(state.site.name)}” in the browser tab and search results. Choose the Site name match to rename the site too.`
      : `The shared ${p.part} will show “${clipped(label)}” while the site is named “${clipped(after.site.name)}” in the browser tab and search results.`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Opening a match
// ---------------------------------------------------------------------------

export interface ContentTarget {
  /**
   * The page to show: the field's own, or for the header and footer one that shows them. Null for a shared part only
   * a collection's pages show (#6351): it opens in that collection's layout, `layout`, instead.
   */
  pageId: string | null;
  /** The collection whose layout shows a shared part no page shows, to open it on: its index's, for one with no entries. */
  layout?: { collectionId: string; archive?: true };
  selection: ElementRef;
  /** The inspector's Content section for that selection, opened so the field is there to focus. */
  section: 'prim-content' | 'part-content' | 'content';
  /** The field to focus there, by its anchor (`data-field`): a node's text, label or link, or a property. */
  focus?: string;
  /** A field of the selected placement's list to open in the inspector (the selection alone does not show it). */
  reveal?: { prop: string; itemId?: string; field?: string };
  /** A table's cell to open (its row, then its field) or, without a row, a column's name to focus. */
  table?: { prop: string; rowId?: string; columnId: string };
}

/**
 * Where a field opens in the inspector: its own element, the part of a section that shows it (for one list item),
 * or the section with that field opened. Null when the field is no longer in the project.
 */
export function contentTarget(state: ProjectState, field: ContentField, currentPageId: string | null): ContentTarget | null {
  // An entry's fields open in the post writer instead (see entryTarget), and a setting where it is set (its destination).
  if (field.owner.kind === 'entry' || field.owner.kind === 'site' || field.setting) return null;
  const pageId =
    field.owner.kind === 'page'
      ? own(state.pages, field.owner.id)
        ? field.owner.id
        : undefined
      : pageShowing(state, field.owner.id, currentPageId, field.nodeId);
  // A shared part only a collection's pages show opens on its layout: one with entries first, as the layout shows one.
  const collections = pageId || field.owner.kind !== 'shell' ? [] : shellCollections(state, field.owner.id, field.nodeId);
  const onLayout = collections.find((c) => c.entries > 0) ?? collections[0];
  const tree = treeOf(state, field.owner);
  const node: GraphNode | undefined = tree && own(tree.nodes, field.nodeId);
  if ((!pageId && !onLayout) || !node) return null;
  const at = pageId
    ? { pageId }
    : { pageId: null, layout: { collectionId: onLayout!.id, ...(onLayout!.entries ? {} : { archive: true as const }) } };
  const s = field.source;
  const selection: ElementRef = { owner: field.owner, instancePath: [], nodeId: field.nodeId };
  if (s?.kind === 'node' || node.kind !== 'instance')
    return { ...at, selection, section: 'prim-content', ...(s?.kind === 'node' ? { focus: s.field } : {}) };
  // A part of a section placed here shows its own content in the inspector (for the one list item it was found in).
  const def = own(state.components, node.definitionId);
  if (field.direct && field.defNodeId && def?.tree && own(def.tree.nodes, field.defNodeId)) {
    const part: ElementRef = { owner: field.owner, instancePath: [node.id], nodeId: field.defNodeId };
    const partId = partIdFor(def, field.defNodeId);
    if (partId) part.partId = partId;
    if (field.itemPath?.length) part.itemPath = field.itemPath;
    // The part shows a list item's field by the field's name, a property by its own.
    const focus = s?.kind === 'prop' ? (s.itemId ? s.field : s.prop) : undefined;
    return { ...at, selection: part, section: 'part-content', ...(focus ? { focus } : {}) };
  }
  if (!s) return { ...at, selection, section: 'content' };
  // A table's cells and column names are in its table field: the cell's row opens at the cell, a column's name is focused.
  if (s.kind === 'tableColumn' || s.kind === 'tableCell')
    return {
      ...at,
      selection,
      section: 'content',
      focus: s.prop,
      table: { prop: s.prop, columnId: s.columnId, ...(s.kind === 'tableCell' ? { rowId: s.rowId } : {}) }
    };
  if (!s.itemId) return { ...at, selection, section: 'content', focus: s.prop };
  return { ...at, selection, section: 'content', reveal: { prop: s.prop, itemId: s.itemId, ...(s.field ? { field: s.field } : {}) } };
}

/** Where a match in an entry's text opens in the writer: its words, selected (see writerAt). None for any other match. */
export const entryTextAt = (m: ContentMatch): EntryTextAt | undefined => m.writer;

/**
 * Where an entry's title, excerpt or text opens: the entry in the writer, at that field. A picture's alt text in its
 * text opens that picture's description (`picture`). Null when the entry has gone.
 */
export function entryTarget(
  state: ProjectState,
  field: ContentField
): {
  collectionId: string;
  entryId: string;
  field: Exclude<EntryField, 'value' | 'pictureAlt'>;
  valueName?: string;
  /** In a list field: the row and the cell to open. */ row?: { id: string; cell: string };
  picture?: number;
} | null {
  const e = field.entry;
  if (!e) return null;
  const c = own(state.collections ?? {}, e.collectionId);
  // A custom field is found by its name (`valueName`) once its entry is open.
  return c && own(c.entries, e.entryId)
    ? {
        collectionId: e.collectionId,
        entryId: e.entryId,
        field: e.field === 'value' || e.field === 'pictureAlt' ? 'body' : e.field,
        ...(e.valueName ? { valueName: e.valueName } : {}),
        ...(e.row ? { row: e.row } : {}),
        ...(e.field === 'pictureAlt' && field.alt?.picture ? { picture: field.alt.picture } : {})
      }
    : null;
}

/** The value an edit stores for a field holding `value`: an image's alt text is written back with its image. */
/** Alt text as an entry stores it, on one line: an entry's edit and its text's pictures both tidy it so. */
const oneLineAlt = (v: unknown): string =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();

export const storedFieldValue = (f: ContentField, value: unknown = f.value): unknown =>
  f.alt?.image ? { ...f.alt.image, alt: value } : value;

// ---------------------------------------------------------------------------
// Sections already on the site
// ---------------------------------------------------------------------------

export interface PlacedSection {
  /** Its name and where it is, in words: "Hero on About", "Footer in the footer". */
  label: string;
  /** Its name alone. */
  name: string;
  /** The page's title, or Header or Footer. */
  where: string;
  /** Words a search for it can use: its own name and its component's. */
  terms: string;
  pageId: string | null;
  ref: ElementRef;
}

/**
 * The sections already on the site, by page: each page's top-level sections and the components placed anywhere in
 * it, then the shared header and footer. A search for a component's name finds where it is placed.
 */
export function placedSections(state: ProjectState): PlacedSection[] {
  const out: PlacedSection[] = [];
  // `at` says where in words, after the section's name: "on About", "in the header".
  const add = (owner: OwnerRef, tree: NodeTree, pageId: string | null, where: string, at: string) => {
    const seen = new Set<string>();
    const visit = (id: string, top: boolean) => {
      const n = own(tree.nodes, id);
      if (!n || seen.has(id)) return;
      seen.add(id);
      if (top || n.kind === 'instance') {
        const def = n.kind === 'instance' ? own(state.components, n.definitionId) : undefined;
        const name = displayName(state, n);
        out.push({
          label: `${name} ${at}`,
          name,
          where,
          terms: [name, def?.name ?? '', where].join(' '),
          pageId,
          ref: { owner, instancePath: [], nodeId: id }
        });
      }
      for (const cl of childLists(n)) for (const c of cl.ids) visit(c, false);
    };
    for (const id of tree.rootIds) visit(id, true);
  };
  for (const id of state.site.pageOrder)
    if (own(state.pages, id)) add({ kind: 'page', id }, state.pages[id], id, state.pages[id].title, `on ${state.pages[id].title}`);
  if (pagesShowing(state, 'header').length) add({ kind: 'shell', id: 'header' }, state.site.shell.header, null, 'Header', 'in the header');
  if (pagesShowing(state, 'footer').length) add({ kind: 'shell', id: 'footer' }, state.site.shell.footer, null, 'Footer', 'in the footer');
  return out;
}

/** Whether every word of a search appears in a section's terms. */
export function sectionMatches(s: PlacedSection, query: string): boolean {
  const words = fold(query.trim()).split(/\s+/).filter(Boolean);
  const terms = fold(s.terms);
  return words.length > 0 && words.every((w) => terms.includes(w));
}
