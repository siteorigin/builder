/**
 * Contributors' pages (#4337): the briefs the owner sends out for a page, and the edits an approved answer makes.
 *
 * A prose page (`document-page`) is a privacy policy, terms or any page of words: a new one is drafted from nothing and
 * lands as a draft page made as an imported WordPress page is (the `intro` layout, then a text section for each part
 * of its prose), and an existing one is revised in the rich text parts of it the owner chose, with its title and search
 * text. A page-copy worksheet (`page-copy`) is every piece of copy a Copy Editor may change on one designed page, in the
 * order the page shows it, each named by where it lives so the owner's Builder puts a change back where it came from.
 *
 * Both are checked against the page as it is when the answer is applied, place by place (#4345): a revised prose page's
 * title, search text and each part, a worksheet's each field. The writer's change lands where the page is still as the
 * brief showed it, an owner's edit elsewhere on the page never stands in the way, and where both changed a place the
 * owner chooses which to keep (PlaceChoice). A worksheet's edits
 * are a Copy Editor's (shared/live/copy-editor.ts), and whoever saves them holds the project they leave to
 * copyEditorBatchProblem, so no layout, style, link or form destination can change through one.
 */
import {
  briefProjection,
  checkBriefDigest,
  COPY_LOCATOR_SCHEMA,
  copyValueSchema,
  issueBrief,
  type Brief,
  type CopyField,
  type CopyKind,
  type CopyLocator,
  type DocumentPageBrief,
  type DocumentPageDraft,
  type PageCopyBrief,
  type PageCopyDraft
} from '@shared/editorial/briefs';
import { contactInLink, contactKey } from '@shared/contact-links';
import { canonicalJson } from '@shared/editorial/bytes';
import {
  IMAGE_REF_SCHEMA,
  LABEL_MAX,
  MAX_CHOICES,
  PROJECT_KEY_SCHEMA,
  RICH_TEXT_SCHEMA,
  RUN_SCHEMA,
  richTextImages,
  imageRefSources,
  type EditorialRichText,
  type ImageRef,
  type ImageSource
} from '@shared/editorial/content';
import { EDITORIAL_VERSION } from '@shared/editorial/limits';
import { placeToken, type PlaceChoice } from '@shared/editorial/review';
import type { EditOperation } from '@shared/ops';
import { articleOnly, spanRuns, toRichText, type RichText } from '@shared/richtext';
import { cellSpans, groupColumnOf } from '@shared/table-cells';
import { TEXT_LIMITS } from '@shared/text-limits';
import {
  isBinding,
  type GraphNode,
  type ListItem,
  type NodeTree,
  type OwnerRef,
  type PageDoc,
  type ProjectState,
  type PropSchema
} from '@shared/types';
import { catalogueComponent } from '@catalogue/index';
import { copyEditableLookup, type CopyEditableLookup } from './copy-editor';
import {
  EditorialImageError,
  fromEditorialImage,
  fromEditorialRichText,
  fromEditorialRun,
  toEditorialImage,
  toEditorialRichText,
  toEditorialRun,
  type ResolveImage
} from './editorial-values';
import { placedItemIndex } from './install';
import { lockedAt, parentMap } from './locks';
import { shownOnceIn } from './slots';
import { readTable, TABLE_LIMITS } from './table';
import { DEFAULT_TEXT_MAX, MAX_RICH_BLOCKS as PAGE_RICH_BLOCKS, MAX_RICH_CHARS as PAGE_RICH_CHARS } from './values';
import { childLists, itemLinkPairs } from './tree';

const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined;

/** The section an imported page's prose goes in, and the introduction a new page starts with (posts-import/plan.ts). */
const PAGE_TEXT_SECTION = 'content.text';
const PAGE_INTRO_SECTION = 'intro.page';

// ---------------------------------------------------------------------------
// Identities
// ---------------------------------------------------------------------------

/** A short, stable hash of text (53 bits, base 36), for an identity too long or unusual to spell out. */
function shortHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** A place's identity: its parts in a fixed order. */
const locatorKey = (l: CopyLocator): string => {
  switch (l.at) {
    case 'node':
      return `node\u0000${l.nodeId}`;
    case 'prop':
      return `prop\u0000${l.nodeId}\u0000${l.prop}`;
    case 'list-item':
      return `item\u0000${l.nodeId}\u0000${l.prop}\u0000${l.itemId}\u0000${l.field}`;
    case 'table-cell':
      return `cell\u0000${l.nodeId}\u0000${l.prop}\u0000${l.rowId}\u0000${l.columnId}`;
    case 'table-column':
      return `column\u0000${l.nodeId}\u0000${l.prop}\u0000${l.columnId}`;
    case 'page':
      return `page\u0000${l.field}`;
  }
};

/**
 * The ID a brief gives a place on a page: its parts spelled out where they make one (`prop:n_ab12:heading`), a hash
 * of them where they do not, so the same place has the same ID however often the page's brief is issued.
 */
export function placeId(locator: CopyLocator): string {
  const spelled = locatorKey(locator).replaceAll('\u0000', ':');
  return PROJECT_KEY_SCHEMA.safeParse(spelled).success ? spelled : `${locator.at}:h${shortHash(spelled)}`;
}

const label = (text: string | undefined, fallback: string) => {
  const t = (text ?? '').replace(/\s+/g, ' ').trim() || fallback;
  return t.length > LABEL_MAX ? `${t.slice(0, LABEL_MAX - 1)}…` : t;
};

/** A value as written to compare, key order aside; null for one that cannot be. */
const canonical = (v: unknown): string | null => {
  try {
    return canonicalJson(v);
  } catch {
    return null;
  }
};
const same = (a: unknown, b: unknown) => {
  const x = canonical(a);
  return x !== null && x === canonical(b);
};

/** The page's nodes in reading order: each root and everything inside it, depth first, with the root it sits under. */
function readingOrder(page: NodeTree): { node: GraphNode; root: GraphNode }[] {
  const out: { node: GraphNode; root: GraphNode }[] = [];
  const seen = new Set<string>();
  const walk = (id: string, root: GraphNode | null) => {
    const node = own(page.nodes, id);
    if (!node || seen.has(id)) return;
    seen.add(id);
    const top = root ?? node;
    out.push({ node, root: top });
    for (const list of childLists(node)) for (const child of list.ids) walk(child, top);
  };
  for (const id of page.rootIds) walk(id, null);
  return out;
}

/** What a placement shows for a property: its own value, or its design's default. */
const effective = (node: Extract<GraphNode, { kind: 'instance' }>, prop: string, schema: PropSchema): unknown =>
  Object.hasOwn(node.props, prop) ? node.props[prop] : (schema as { default?: unknown }).default;

/** A text element's name as an author sees it. */
function textLabel(node: Extract<GraphNode, { kind: 'text' }>): string {
  const tag = typeof node.tag === 'string' ? node.tag : 'p';
  return label(node.name, /^h[1-6]$/.test(tag) ? 'Heading' : 'Text');
}

// ---------------------------------------------------------------------------
// Page-copy worksheets
// ---------------------------------------------------------------------------

/** One piece of a page's copy a worksheet offers: where it lives, what it holds and what it holds now. */
export interface CopySlot {
  locator: CopyLocator;
  kind: CopyKind;
  label: string;
  maxLength?: number;
  /** A text property that keeps its line breaks. */
  multiline?: true;
  /** For a list item's words beside a contact link: what that link opens, as contactKey compares it. */
  opens?: string;
  value: unknown;
  /** The top-level section it sits in; null for the page's own search text. */
  section: { id: string; label: string } | null;
}

/** A slot whose value is one of its kind, as a brief carries it; one a brief cannot carry is not offered. */
const fits = (slot: CopySlot) => copyValueSchema(slot).safeParse(slot.value).success;

/**
 * Whether a worksheet's value shows something, as the Copy Editor check reads it (copy-editor.ts `present`): text of
 * more than spaces, rich text with words or a picture in it, a picture that is in the library. A Copy Editor only ever
 * rewords and replaces, never adds or clears, so a worksheet offers only copy that shows, and never takes one to none.
 */
function shows(kind: CopyKind, value: unknown, state: ProjectState): boolean {
  switch (kind) {
    case 'text':
      return typeof value === 'string' && value.trim().length > 0;
    case 'richtext':
      return (
        Array.isArray(value) &&
        toRichText(fromEditorialRichText(value as EditorialRichText, (s) => ('assetId' in s ? s.assetId : 'pending'))).length > 0
      );
    case 'image': {
      const source = (value as ImageRef | null)?.source;
      return !!source && ('attachmentId' in source || own(state.assets.assets, source.assetId)?.kind === 'image');
    }
    case 'cell':
      return true;
  }
}
/** The places whose copy must keep showing: a page's search text and a table's cells may be left empty. */
const mustShow = (l: CopyLocator) => l.at === 'node' || l.at === 'prop' || l.at === 'list-item' || l.at === 'table-column';

/**
 * Every piece of copy a Copy Editor may change on page `pageId`, in the order the page shows it: each text element's
 * words, each property a design grants (text, rich text, a picture), each granted field of each item of a list the
 * placement holds, each column name and cell of a granted table, and the page's search title and description. Only what
 * is the page's own, shown once and written there (never a binding or a list filled from elsewhere), as
 * copyEditorBatchProblem allows a Copy Editor to change it.
 */
export function pageCopySlots(state: ProjectState, pageId: string, editable: CopyEditableLookup = copyEditableLookup(state)): CopySlot[] {
  const page = own(state.pages, pageId);
  if (!page) return [];
  const out: CopySlot[] = [];
  const sectionOf = (root: GraphNode) => {
    const def = root.kind === 'instance' ? own(state.components, root.definitionId) : undefined;
    return { id: `section:${shortHash(root.id)}`, label: label(root.name ?? def?.name, 'Section') };
  };
  const up = parentMap(page);
  for (const { node, root } of readingOrder(page)) {
    // A locked element (or one inside a locked one) is changed by no one until it is unlocked.
    if (!shownOnceIn(state, page, node.id) || lockedAt(page, node.id, up)) continue;
    const section = sectionOf(root);
    const push = (slot: Omit<CopySlot, 'section'>) => {
      const full = { ...slot, section };
      if (
        COPY_LOCATOR_SCHEMA.safeParse(full.locator).success &&
        fits(full) &&
        (!mustShow(full.locator) || shows(full.kind, full.value, state))
      )
        out.push(full);
    };
    if (node.kind === 'text') {
      if (isBinding(node.text)) continue;
      const rich = !!node.rich;
      push({
        locator: { at: 'node', nodeId: node.id },
        kind: rich ? 'richtext' : 'text',
        label: textLabel(node),
        value: rich ? toEditorialRichText(toRichText(node.text)) : typeof node.text === 'string' ? node.text : ''
      });
      continue;
    }
    if (node.kind !== 'instance') continue;
    const def = own(state.components, node.definitionId);
    if (!def) continue;
    for (const [prop, schema] of Object.entries(def.properties)) {
      const placed = own(node.props, prop);
      if (isBinding(placed)) continue;
      const name = label(schema.label, prop);
      if (schema.type === 'list') {
        if (schema.feed || Object.hasOwn(node.listSources ?? {}, prop)) continue;
        const fields = Object.keys(schema.fields).filter((field) => editable(node.definitionId, prop, field));
        if (!fields.length) continue;
        const rows = (Array.isArray(placed) ? placed : Array.isArray(schema.default) ? schema.default : []) as ListItem[];
        const pairs = itemLinkPairs(def, prop);
        rows.forEach((row, i) => {
          if (!row || typeof row !== 'object' || typeof row.id !== 'string') return;
          for (const field of fields) {
            const fieldSchema = schema.fields[field];
            const kind = copyKind(fieldSchema);
            if (!kind) continue;
            const v = Object.hasOwn(row, field) ? row[field] : (fieldSchema as { default?: unknown }).default;
            if (isBinding(v)) continue;
            // The contact a link beside these words opens, which the words may show but never change (copy-editor.ts).
            const opens = pairs
              .filter((p) => p.text === field)
              .map((p) =>
                contactInLink(Object.hasOwn(row, p.link) ? row[p.link] : (schema.fields[p.link] as { default?: unknown }).default)
              )
              .find((c) => c !== null);
            push({
              locator: { at: 'list-item', nodeId: node.id, prop, itemId: row.id, field },
              kind,
              label: label(`${label(schema.itemLabel, name)} ${i + 1}: ${label(fieldSchema.label, field)}`, field),
              ...textBounds(fieldSchema),
              ...(opens && kind === 'text' ? { opens: contactKey(opens) } : {}),
              value: copyValue(kind, v)
            });
          }
        });
        continue;
      }
      if (!editable(node.definitionId, prop)) continue;
      if (schema.type === 'table') {
        const table = readTable(effective(node, prop, schema), schema.default);
        for (const column of table.columns)
          push({
            locator: { at: 'table-column', nodeId: node.id, prop, columnId: column.id },
            kind: 'text',
            label: label(`${name}: column ${label(column.label, column.id)}`, prop),
            maxLength: TABLE_LIMITS.label,
            value: column.label
          });
        table.rows.forEach((row, r) => {
          // A group heading has one field, its heading's cell: its other cells stay empty.
          const group = groupColumnOf(row, table.columns);
          if (group) {
            push({
              locator: { at: 'table-cell', nodeId: node.id, prop, rowId: row.id, columnId: group },
              kind: 'cell',
              // Never spelled as an ordinary cell's ("row 1, Region"), whatever a column is named: pageBriefHolds tells
              // the two apart by it.
              label: label(`${name}: group heading, row ${r + 1}`, prop),
              value: toEditorialRun(cellSpans(own(row.cells, group)))
            });
            return;
          }
          for (const column of table.columns)
            push({
              locator: { at: 'table-cell', nodeId: node.id, prop, rowId: row.id, columnId: column.id },
              kind: 'cell',
              label: label(`${name}: row ${r + 1}, ${label(column.label, column.id)}`, prop),
              value: toEditorialRun(cellSpans(own(row.cells, column.id)))
            });
        });
        continue;
      }
      const kind = copyKind(schema);
      if (!kind) continue;
      push({
        locator: { at: 'prop', nodeId: node.id, prop },
        kind,
        label: name,
        ...textBounds(schema),
        value: copyValue(kind, effective(node, prop, schema))
      });
    }
  }
  for (const [field, max, now] of [
    ['seoTitle', TEXT_LIMITS.seoTitle, page.seo?.title],
    ['description', TEXT_LIMITS.pageDescription, page.seo?.description]
  ] as const)
    out.push({
      locator: { at: 'page', field },
      kind: 'text',
      label: field === 'seoTitle' ? 'Search title' : 'Search description',
      maxLength: max,
      value: typeof now === 'string' ? now : '',
      section: null
    });
  return out;
}

/**
 * How long a text property's copy may be and whether it keeps line breaks, as the engine stores it (values.ts
 * scalarValue): its own limit or the default one, so the writer holds a field to the length the owner's Builder takes.
 */
function textBounds(schema: PropSchema | undefined): Pick<CopySlot, 'maxLength' | 'multiline'> {
  if (schema?.type !== 'string') return {};
  return { maxLength: schema.maxLength ?? DEFAULT_TEXT_MAX, ...(schema.multiline ? { multiline: true as const } : {}) };
}

/** What a property of this kind holds for a worksheet, or null when it is no copy. */
function copyKind(schema: PropSchema | undefined): CopyKind | null {
  if (schema?.type === 'string' && schema.format === undefined) return 'text';
  if (schema?.type === 'richtext') return 'richtext';
  if (schema?.type === 'image') return 'image';
  return null;
}

/** A stored value as a worksheet carries it. */
function copyValue(kind: CopyKind, v: unknown): unknown {
  switch (kind) {
    case 'text':
      return typeof v === 'string' ? v : '';
    case 'richtext':
      return toEditorialRichText(toRichText(v));
    case 'image':
      return toEditorialImage(v && typeof v === 'object' ? (v as { assetId: string | null }) : null);
    case 'cell':
      return toEditorialRun(cellSpans(v));
  }
}

/** What the owner asks for a worksheet: the page, and the brief's own wording. */
export interface PageCopyBriefRequest {
  assignmentId: string;
  pageId: string;
  title: string;
  instructions?: string;
  /** When it is due, in milliseconds since the epoch. */
  dueAt?: number;
}

/** Why a brief could not be made, in the owner's words. */
export class EditorialBriefError extends Error {}

/** The worksheet of every piece of copy a Copy Editor may change on a page (pageCopySlots), as a brief. */
export async function extractPageCopyBrief(state: ProjectState, request: PageCopyBriefRequest): Promise<PageCopyBrief> {
  const page = own(state.pages, request.pageId);
  if (!page) throw new EditorialBriefError('That page is not in the project.');
  const sections: PageCopyBrief['sections'] = [];
  const byId = new Map<string, PageCopyBrief['sections'][number]>();
  const parts = new Map<string, number>();
  for (const slot of pageCopySlots(state, request.pageId)) {
    const section = slot.section ?? { id: 'search', label: 'Search results' };
    let at = byId.get(section.id);
    // A section holds at most MAX_CHOICES fields: a long table goes on in a section of the same name, numbered on.
    if (!at || at.fields.length >= MAX_CHOICES) {
      const part = (parts.get(section.id) ?? 0) + 1;
      parts.set(section.id, part);
      at = { sectionId: part === 1 ? section.id : `${section.id}:${part}`, label: section.label, fields: [] };
      byId.set(section.id, at);
      sections.push(at);
    }
    at.fields.push({
      fieldId: placeId(slot.locator),
      kind: slot.kind,
      label: slot.label,
      ...(slot.maxLength ? { maxLength: slot.maxLength } : {}),
      ...(slot.multiline ? { multiline: true } : {}),
      ...(slot.opens ? { opens: slot.opens } : {}),
      value: slot.value,
      locator: slot.locator
    } as CopyField);
  }
  const brief = await issueBrief({
    v: EDITORIAL_VERSION,
    assignmentId: request.assignmentId,
    title: request.title,
    instructions: request.instructions ?? '',
    ...(request.dueAt !== undefined ? { dueAt: request.dueAt } : {}),
    target: 'page-copy',
    pageId: request.pageId,
    pageTitle: label(page.title, 'Page'),
    sections
  });
  return brief as PageCopyBrief;
}

// ---------------------------------------------------------------------------
// Prose pages
// ---------------------------------------------------------------------------

/** A part of a page's prose an owner can hand a writer: a rich text element, or a component's granted rich text. */
export type ProseLocator = Extract<CopyLocator, { at: 'node' | 'prop' }>;

/** One part of a page's prose a brief can offer. */
export interface ProseRegion {
  regionId: string;
  label: string;
  locator: ProseLocator;
  blocks: RichText;
}

/**
 * Every part of page `pageId`'s prose a brief can offer its writer, in reading order: each rich text element of the
 * page's own, and each rich text property a design grants a Copy Editor on a component placed there (a text section's
 * body, as an imported page holds its prose), written there and shown once.
 */
export function documentPageRegions(state: ProjectState, pageId: string): ProseRegion[] {
  const page = own(state.pages, pageId);
  if (!page) return [];
  const editable = copyEditableLookup(state);
  const out: ProseRegion[] = [];
  const up = parentMap(page);
  for (const { node } of readingOrder(page)) {
    if (!shownOnceIn(state, page, node.id) || lockedAt(page, node.id, up)) continue;
    if (node.kind === 'text') {
      if (!node.rich || isBinding(node.text)) continue;
      const locator: ProseLocator = { at: 'node', nodeId: node.id };
      out.push({ regionId: placeId(locator), label: textLabel(node), locator, blocks: toRichText(node.text) });
      continue;
    }
    if (node.kind !== 'instance') continue;
    const def = own(state.components, node.definitionId);
    if (!def) continue;
    for (const [prop, schema] of Object.entries(def.properties)) {
      if (schema.type !== 'richtext' || isBinding(own(node.props, prop)) || !editable(node.definitionId, prop)) continue;
      const locator: ProseLocator = { at: 'prop', nodeId: node.id, prop };
      // A text section is known by its heading, where it has one.
      const heading = own(node.props, 'heading');
      const named = typeof heading === 'string' && heading.trim() ? heading : (node.name ?? def.name);
      out.push({
        regionId: placeId(locator),
        label: label(named, label(schema.label, prop)),
        locator,
        blocks: toRichText(effective(node, prop, schema))
      });
    }
  }
  return out;
}

/** A page's address as a brief hints at it: its own, where it is one a writer's hint can be, and the site's root otherwise. */
const routeHintOf = (page: PageDoc) =>
  /^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*\/?)?$/.test(page.route) && page.route.length <= LABEL_MAX
    ? page.route
    : '/';

/** What the owner asks of a prose page: a new one (no `pageId`), or the parts of an existing one it chose. */
export interface DocumentPageBriefRequest {
  assignmentId: string;
  title: string;
  instructions?: string;
  /** When it is due, in milliseconds since the epoch. */
  dueAt?: number;
  /** The page to revise; absent for a new one. */
  pageId?: string;
  /** The parts of its prose to revise, by their region IDs (documentPageRegions): every part when absent. */
  regions?: string[];
  /** What a new page starts as: a title, an address, search text, and its parts (one, “Text”, when none is named). */
  template?: {
    title?: string;
    routeHint?: string;
    seo?: { title: string; description: string };
    regions?: { regionId: string; label: string; blocks?: EditorialRichText }[];
  };
}

/** The brief for a new prose page, or for the chosen parts of an existing page's prose. */
export async function extractDocumentPageBrief(state: ProjectState, request: DocumentPageBriefRequest): Promise<DocumentPageBrief> {
  const base = {
    v: EDITORIAL_VERSION as typeof EDITORIAL_VERSION,
    assignmentId: request.assignmentId,
    title: request.title,
    instructions: request.instructions ?? '',
    ...(request.dueAt !== undefined ? { dueAt: request.dueAt } : {}),
    target: 'document-page' as const
  };
  if (request.pageId === undefined) {
    const t = request.template ?? {};
    const brief = await issueBrief({
      ...base,
      mode: 'create',
      pageId: null,
      snapshot: {
        title: t.title ?? '',
        routeHint: t.routeHint ?? '/',
        seo: t.seo ?? { title: '', description: '' },
        regions: (t.regions?.length ? t.regions : [{ regionId: 'body', label: 'Text' }]).map((r) => ({
          regionId: r.regionId,
          label: r.label,
          blocks: r.blocks ?? []
        }))
      }
    });
    return brief as DocumentPageBrief;
  }
  const page = own(state.pages, request.pageId);
  if (!page) throw new EditorialBriefError('That page is not in the project.');
  const offered = documentPageRegions(state, request.pageId);
  const chosen = request.regions ? request.regions.map((id) => offered.find((r) => r.regionId === id)) : offered;
  if (chosen.some((r) => !r)) throw new EditorialBriefError('A part of the page is not rich text a writer can be given.');
  if (!chosen.length) throw new EditorialBriefError('The page has no rich text a writer can be given.');
  const brief = await issueBrief({
    ...base,
    mode: 'assigned',
    pageId: request.pageId,
    snapshot: assignedSnapshot(page, chosen as ProseRegion[])
  });
  return brief as DocumentPageBrief;
}

const assignedSnapshot = (page: PageDoc, regions: readonly ProseRegion[]): DocumentPageBrief['snapshot'] => ({
  title: page.title,
  routeHint: routeHintOf(page),
  seo: { title: page.seo?.title ?? '', description: page.seo?.description ?? '' },
  regions: regions.map((r) => ({ regionId: r.regionId, label: r.label, blocks: toEditorialRichText(r.blocks) }))
});

/**
 * Whether the page an issued brief was made from is still exactly as the brief showed it: the brief made again from
 * the project now takes the same projection (briefProjection), so its base digest under the brief's salt is the
 * brief's own. Every field or part the brief offered counts, not only those a writer changed. A brief for a new page
 * has no page to hold to: true. What an unattended approval (#4341) is held to.
 */
export async function pageBriefHolds(state: ProjectState, brief: PageCopyBrief | DocumentPageBrief): Promise<boolean> {
  const common = { assignmentId: brief.assignmentId, title: brief.title, instructions: brief.instructions };
  let again: Brief;
  try {
    if (brief.target === 'page-copy') again = await extractPageCopyBrief(state, { ...common, pageId: brief.pageId });
    else if (brief.mode === 'create') return true;
    else
      again = await extractDocumentPageBrief(state, {
        ...common,
        pageId: brief.pageId!,
        regions: brief.snapshot.regions.map((r) => r.regionId)
      });
  } catch {
    return false;
  }
  // A table cell's label says what it is (a column's cell, or a group heading, #5043): a cell made a heading since the
  // brief keeps its place, kind and words, so only its label tells that the writer's words would now head a group.
  const cellLabels = (b: Brief) =>
    b.target === 'page-copy'
      ? b.sections.flatMap((s) => s.fields.flatMap((f) => (f.locator.at === 'table-cell' ? [[f.fieldId, f.label]] : [])))
      : [];
  return (
    canonicalJson(briefProjection(again)) === canonicalJson(briefProjection(brief)) &&
    canonicalJson(cellLabels(again)) === canonicalJson(cellLabels(brief))
  );
}

// ---------------------------------------------------------------------------
// Applying an approved proposal
// ---------------------------------------------------------------------------

/** A proposal for a page, as staged: the brief it answers and its draft. */
export type PageProposal = { brief: DocumentPageBrief; draft: DocumentPageDraft } | { brief: PageCopyBrief; draft: PageCopyDraft };

/** Every picture a page proposal places, read by what each part of it holds. */
export function pageProposalImages(proposal: PageProposal): ImageSource[] {
  if (proposal.brief.target === 'document-page')
    return (proposal.draft as DocumentPageDraft).regions.flatMap((r) => richTextImages(r.blocks));
  const fields = new Map(proposal.brief.sections.flatMap((s) => s.fields.map((f) => [f.fieldId, f] as const)));
  return (proposal.draft as PageCopyDraft).changes.flatMap((c) => {
    const field = fields.get(c.fieldId);
    if (field?.kind === 'image') return imageRefSources(c.value);
    return field?.kind === 'richtext' ? richTextImages(c.value) : [];
  });
}

/** The pictures a writer attached that an applied proposal places, by attachment ID: what is promoted into the library. */
export const pageProposalAttachments = (proposal: PageProposal): string[] => [
  ...new Set(pageProposalImages(proposal).flatMap((s) => ('attachmentId' in s ? [s.attachmentId] : [])))
];

/** One part of a proposal the page has moved on from since its brief: by field or region ID, and why. */
export interface PageConflict {
  id: string;
  reason: string;
}

/**
 * What applying a proposal comes to. `operations` is the whole edit, in order: `trusted` first (a new page, a revised
 * page's title), then `copy`, a Copy Editor's edits of a worksheet that whoever saves them holds to
 * copyEditorBatchProblem against the project as `trusted` leaves it. `conflicts` (with no operations) when the page
 * moved on since the brief; `problem` when the proposal cannot be applied as it is.
 */
export type PageProposalResult =
  | {
      ok: true;
      pageId: string;
      trusted: EditOperation[];
      copy: EditOperation[] | null;
      operations: EditOperation[];
      /** The attachments the operations place, by ID: the only ones to promote into the library. */
      attachments: string[];
    }
  | { ok: false; problem: string; conflicts?: PageConflict[] };

/**
 * One place of a page proposal beside the page as it is now (#4345): a prose page's title, address, search title or
 * description, or one of its parts (`region:<id>`), or one field of a worksheet (its field ID). Values are as a brief
 * carries them.
 */
export interface PagePlace {
  place: string;
  label: string;
  /** As the brief showed it. */
  base: unknown;
  /** As the page holds it now; undefined when it is gone. */
  current: unknown;
  /** As the writer proposes it: the brief's value where the writer left it. */
  proposed: unknown;
  /** placeToken of what the page holds there now: what an owner's choice there is bound to. */
  token: string;
  /** Whether the writer changed it. */
  writer: boolean;
  /** Whether the owner changed it since the brief (a place gone counts). */
  owner: boolean;
  /** Why it is no longer on the page as the brief had it. */
  gone?: string;
}

function pagePlace(place: string, label: string, base: unknown, current: unknown, proposed: unknown, gone?: string): PagePlace {
  return {
    place,
    label,
    base,
    current,
    proposed,
    token: placeToken(gone ? { gone } : current),
    writer: !same(proposed, base),
    owner: !!gone || !same(current, base),
    ...(gone ? { gone } : {})
  };
}

/**
 * How a place lands: `write` the writer's value, `skip` it (the writer left it, the page holds it already, or the owner
 * chose to keep their own), or `conflict`: both changed it, or it is gone, and the owner has not chosen. A choice made
 * against another value than the page holds now is asked again, even where the page is back as the brief showed it:
 * keeping their own value must never turn into taking the writer's.
 */
function settle(p: PagePlace, chosen: ReadonlyMap<string, PlaceChoice>): 'write' | 'skip' | 'conflict' {
  if (!p.writer) return 'skip';
  const c = chosen.get(p.place);
  const stale = !!c && c.current !== p.token;
  if (p.gone) return c && !stale && c.take === 'mine' ? 'skip' : 'conflict';
  if (same(p.current, p.proposed)) return 'skip';
  if (stale) return 'conflict';
  if (!p.owner) return 'write';
  return c?.take === 'mine' ? 'skip' : c?.take === 'writer' ? 'write' : 'conflict';
}

/** The attachments among pictures, each once. */
const attachmentsOf = (sources: readonly ImageSource[]): string[] => [
  ...new Set(sources.flatMap((s) => ('attachmentId' in s ? [s.attachmentId] : [])))
];

/** Each place of a prose page revision beside the page now; null when the page is gone. */
function documentPagePlaces(state: ProjectState, brief: DocumentPageBrief, draft: DocumentPageDraft): PagePlace[] | null {
  const page = brief.pageId ? own(state.pages, brief.pageId) : undefined;
  if (!page) return null;
  const snap = brief.snapshot;
  const here = new Map(documentPageRegions(state, page.id).map((r) => [r.regionId, r]));
  const written = new Map(draft.regions.map((r) => [r.regionId, r.blocks]));
  const seo = { title: page.seo?.title ?? '', description: page.seo?.description ?? '' };
  return [
    // A title left empty keeps the page's.
    pagePlace('title', 'Title', snap.title, page.title, draft.title.trim() || snap.title),
    // The writer only suggests an address for a new page: an assigned page's stays its own.
    pagePlace('route', 'Address', snap.routeHint, routeHintOf(page), snap.routeHint),
    pagePlace('seo.title', 'Search title', snap.seo.title, seo.title, draft.seo.title),
    pagePlace('seo.description', 'Search description', snap.seo.description, seo.description, draft.seo.description),
    ...snap.regions.map((r) => {
      const now = here.get(r.regionId);
      return pagePlace(
        `region:${r.regionId}`,
        r.label,
        r.blocks,
        now ? toEditorialRichText(now.blocks) : undefined,
        written.get(r.regionId) ?? r.blocks,
        now ? undefined : 'no longer on the page'
      );
    })
  ];
}

/** Each field of a worksheet beside the page now, in the brief's order; null when the page is gone. */
function pageCopyPlaces(state: ProjectState, brief: PageCopyBrief, draft: PageCopyDraft): PagePlace[] | null {
  if (!own(state.pages, brief.pageId)) return null;
  const owner: OwnerRef = { kind: 'page', id: brief.pageId };
  const slots = new Map(pageCopySlots(state, brief.pageId).map((s) => [locatorKey(s.locator), s]));
  const changes = new Map(draft.changes.map((c) => [c.fieldId, c.value]));
  return brief.sections.flatMap((s) =>
    s.fields.map((field) => {
      const slot = slots.get(locatorKey(placedLocator(state, owner, field.locator)));
      const gone = !slot || slot.kind !== field.kind ? 'no longer on the page as copy to change' : undefined;
      const proposed = changes.has(field.fieldId) ? changes.get(field.fieldId) : field.value;
      return pagePlace(field.fieldId, field.label, field.value, gone ? undefined : slot!.value, proposed, gone);
    })
  );
}

/**
 * Each place of a page proposal beside the page as it is now (#4345), in the brief's order: what the Review Inbox
 * compares, and what an owner's choice (PlaceChoice) is bound to. Empty for a new page, which has none; null when the
 * page it revises is gone.
 */
export function pageProposalPlaces(state: ProjectState, proposal: PageProposal): PagePlace[] | null {
  if (proposal.brief.target === 'page-copy') return pageCopyPlaces(state, proposal.brief, proposal.draft as PageCopyDraft);
  return proposal.brief.mode === 'create' ? [] : documentPagePlaces(state, proposal.brief, proposal.draft as DocumentPageDraft);
}

/** What the owner decides when it accepts a new page: the page's ID, and perhaps its title and address. */
export interface NewPageChoice {
  pageId: string;
  title?: string;
  route?: string;
  /** Make it public at once (an owner's Approve & publish, #4345), rather than as a draft. */
  publish?: boolean;
}

/**
 * The edits that apply `proposal` to the project `state`, its attached pictures the library records `promoted` names
 * (by attachment ID), or why they cannot be made: a new prose page as a draft (`create`, which names its ID), a
 * revised one only while its parts are as the brief gave them, and a worksheet's changes only where each field is still
 * what the brief gave the writer, to page `pageId` and nothing else.
 */
export async function compilePageProposal(
  state: ProjectState,
  proposal: PageProposal,
  promoted: ReadonlyMap<string, string>,
  create?: NewPageChoice,
  choices?: readonly PlaceChoice[]
): Promise<PageProposalResult> {
  const resolve: ResolveImage = (source) => {
    if ('attachmentId' in source) return promoted.get(source.attachmentId) ?? null;
    return own(state.assets.assets, source.assetId)?.kind === 'image' ? source.assetId : null;
  };
  try {
    if (!(await checkBriefDigest(proposal.brief)))
      return { ok: false, problem: 'The brief the proposal answers is not one this project issued as it is.' };
    if (proposal.brief.target === 'document-page')
      return await compileDocumentPage(state, proposal.brief, proposal.draft as DocumentPageDraft, resolve, create, choices);
    return compilePageCopy(state, proposal.brief, proposal.draft as PageCopyDraft, resolve, choices);
  } catch (e) {
    if (e instanceof EditorialImageError) return { ok: false, problem: e.message };
    throw e;
  }
}

/** Why rich text cannot be a page's prose (a picture, a table, code…), or null. */
function proseProblem(blocks: RichText, where: string, sectionHeadings: boolean): string | null {
  for (const b of blocks) {
    if (sectionHeadings && b.type === 'h2') continue;
    const what = articleOnly(b);
    if (what) return `“${where}” holds ${what}, which a page’s text cannot.`;
  }
  return null;
}

/** A page's prose split into a text section each, at each section heading (h2), as an imported page's is. */
function proseSections(blocks: RichText): { heading: string | null; body: RichText }[] {
  type Section = { heading: string | null; body: RichText; chars: number };
  const out: Section[] = [];
  let current: Section | null = null;
  for (const b of blocks) {
    if (b.type === 'h2') {
      if (current) out.push(current);
      current = {
        heading: b.spans
          .map((s) => s.text)
          .join('')
          .replace(/\s+/g, ' ')
          .trim(),
        body: [],
        chars: 0
      };
      continue;
    }
    current ??= { heading: null, body: [], chars: 0 };
    // A text section holds as much as the engine lets one: what is more goes on in the next, under no heading.
    const chars = spanRuns(b)
      .flat()
      .reduce((n, x) => n + x.text.length, 0);
    if (current.body.length && (current.body.length >= PAGE_RICH_BLOCKS || current.chars + chars > PAGE_RICH_CHARS)) {
      out.push(current);
      current = { heading: null, body: [], chars: 0 };
    }
    current.body.push(b);
    current.chars += chars;
  }
  if (current) out.push(current);
  return out.filter((s) => s.heading || s.body.length);
}

/** The props of the text section a page's prose goes in, as the site's design has it, or null when it has none. */
function pageTextProps(state: ProjectState): Record<string, string> | null {
  let def;
  try {
    def = catalogueComponent(state.site.themeId, PAGE_TEXT_SECTION);
  } catch {
    return null;
  }
  const props = def ? (own(state.components, def.id) ?? def).properties : undefined;
  if (props?.body?.type !== 'richtext') return null;
  return Object.fromEntries(['eyebrow', 'heading'].filter((k) => props[k]?.type === 'string').map((k) => [k, '']));
}

async function compileDocumentPage(
  state: ProjectState,
  brief: DocumentPageBrief,
  draft: DocumentPageDraft,
  resolve: ResolveImage,
  create?: NewPageChoice,
  choices?: readonly PlaceChoice[]
): Promise<PageProposalResult> {
  const offered = new Map(brief.snapshot.regions.map((r) => [r.regionId, r]));
  const written = new Map(draft.regions.map((r) => [r.regionId, r.blocks]));
  if ([...written.keys()].some((id) => !offered.has(id)))
    return { ok: false, problem: 'A part of the proposal is not one the brief offers.' };
  const seo = (key: 'seoTitle' | 'description', now: string, was: string) => (now !== was ? { [key]: now } : {});

  if (brief.mode === 'create') {
    if (!create) return { ok: false, problem: 'A new page needs its ID.' };
    if (own(state.pages, create.pageId)) return { ok: false, problem: 'The page was made already.' };
    const props = pageTextProps(state);
    if (!props) return { ok: false, problem: 'The site’s design has no text section to hold a page’s prose.' };
    const title = (create.title ?? draft.title).trim() || brief.snapshot.title.trim() || brief.title;
    const route = create.route ?? (draft.routeHint !== '/' ? draft.routeHint : undefined);
    const owner: OwnerRef = { kind: 'page', id: create.pageId };
    const sections: EditOperation[] = [];
    const placed: ImageSource[] = [];
    for (const region of brief.snapshot.regions) {
      placed.push(...richTextImages(written.get(region.regionId) ?? region.blocks));
      const blocks = fromEditorialRichText(written.get(region.regionId) ?? region.blocks, resolve);
      const problem = proseProblem(blocks, region.label, true);
      if (problem) return { ok: false, problem };
      for (const s of proseSections(blocks))
        sections.push({
          type: 'node.insert',
          owner,
          componentId: PAGE_TEXT_SECTION,
          props: { ...props, ...(s.heading !== null && Object.hasOwn(props, 'heading') ? { heading: s.heading } : {}), body: s.body }
        } as EditOperation);
    }
    const trusted: EditOperation[] = [
      {
        type: 'page.create',
        pageId: create.pageId,
        title,
        ...(route ? { route } : {}),
        layoutId: 'intro',
        draft: !create.publish
      } as EditOperation
    ];
    const search = { ...seo('seoTitle', draft.seo.title, ''), ...seo('description', draft.seo.description, '') };
    if (Object.keys(search).length) trusted.push({ type: 'page.update', pageId: create.pageId, ...search } as EditOperation);
    trusted.push(...sections);
    return { ok: true, pageId: create.pageId, trusted, copy: null, operations: trusted, attachments: attachmentsOf(placed) };
  }

  // A revision, place by place (#4345): the writer's change lands where the owner left the page as the brief showed it,
  // the owner's own change stands where the writer left a place alone, and where both changed it the owner chooses.
  const pageId = brief.pageId!;
  const page = own(state.pages, pageId);
  const places = documentPagePlaces(state, brief, draft);
  if (!page || !places)
    return { ok: false, problem: 'The page is no longer in the project.', conflicts: [{ id: pageId, reason: 'deleted' }] };
  const chosen = new Map((choices ?? []).map((c) => [c.place, c]));
  const settled = new Map(places.map((p) => [p.place, settle(p, chosen)]));
  const conflicts = places
    .filter((p) => settled.get(p.place) === 'conflict')
    .map((p): PageConflict => ({ id: p.place, reason: p.gone ?? 'changed since the brief' }));
  if (conflicts.length)
    return {
      ok: false,
      problem: places.some((p) => p.gone && settled.get(p.place) === 'conflict')
        ? 'Part of the page the brief gave the writer is no longer there.'
        : 'The page changed since the brief was issued.',
      conflicts
    };
  const writes = (place: string) => settled.get(place) === 'write';
  const owner: OwnerRef = { kind: 'page', id: pageId };
  const trusted: EditOperation[] = [];
  const title = draft.title.trim();
  const titled = writes('title') && title !== page.title;
  const search = {
    ...(writes('seo.title') ? { seoTitle: draft.seo.title } : {}),
    ...(writes('seo.description') ? { description: draft.seo.description } : {})
  };
  if (titled || Object.keys(search).length)
    trusted.push({ type: 'page.update', pageId, ...(titled ? { title } : {}), ...search } as EditOperation);
  // The page's introduction shows its title: it follows the title while it still says what the title said.
  const intro = titled ? introHeading(state, page) : null;
  if (intro) trusted.push({ type: 'instance.setProp', owner, nodeId: intro, prop: 'heading', value: title } as EditOperation);
  const here = new Map(documentPageRegions(state, pageId).map((r) => [r.regionId, r]));
  const rewritten = draft.regions.filter((r) => writes(`region:${r.regionId}`));
  for (const r of rewritten) {
    const region = here.get(r.regionId)!;
    const blocks = fromEditorialRichText(r.blocks, resolve);
    const problem = proseProblem(blocks, brief.snapshot.regions.find((x) => x.regionId === r.regionId)!.label, false);
    if (problem) return { ok: false, problem };
    if (same(toEditorialRichText(blocks), toEditorialRichText(region.blocks))) continue;
    trusted.push(
      region.locator.at === 'node'
        ? ({ type: 'node.setContent', owner, nodeId: region.locator.nodeId, field: 'text', value: blocks } as EditOperation)
        : ({ type: 'instance.setProp', owner, nodeId: region.locator.nodeId, prop: region.locator.prop, value: blocks } as EditOperation)
    );
  }
  return {
    ok: true,
    pageId,
    trusted,
    copy: null,
    operations: trusted,
    attachments: attachmentsOf(rewritten.flatMap((r) => richTextImages(r.blocks)))
  };
}

/** The page's own introduction, when its heading still says the page's title: the one place a page shows its title. */
function introHeading(state: ProjectState, page: PageDoc): string | null {
  for (const id of page.rootIds) {
    const node = own(page.nodes, id);
    if (node?.kind !== 'instance') continue;
    const def = own(state.components, node.definitionId);
    if (def?.componentId === PAGE_INTRO_SECTION && own(node.props, 'heading') === page.title && !lockedAt(page, node.id)) return node.id;
  }
  return null;
}

function compilePageCopy(
  state: ProjectState,
  brief: PageCopyBrief,
  draft: PageCopyDraft,
  resolve: ResolveImage,
  choices?: readonly PlaceChoice[]
): PageProposalResult {
  const pageId = brief.pageId;
  const places = pageCopyPlaces(state, brief, draft);
  if (!places) return { ok: false, problem: 'The page is no longer in the project.', conflicts: [{ id: pageId, reason: 'deleted' }] };
  const fields = new Map(brief.sections.flatMap((s) => s.fields.map((f) => [f.fieldId, f] as const)));
  const byField = new Map(places.map((p) => [p.place, p]));
  const chosen = new Map((choices ?? []).map((c) => [c.place, c]));
  const owner: OwnerRef = { kind: 'page', id: pageId };
  const conflicts: PageConflict[] = [];
  const copy: EditOperation[] = [];
  const search: Record<string, string> = {};
  const placed: ImageSource[] = [];
  for (const change of draft.changes) {
    const field = fields.get(change.fieldId);
    if (!field) return { ok: false, problem: 'A change is to a field the brief does not offer.' };
    if (!copyValueSchema(field).safeParse(change.value).success)
      return { ok: false, problem: `“${field.label}” holds a value of another kind.` };
    // A value handed back as it was given is no change, whatever the page holds there now; one the page holds already
    // is landed; where the owner changed the field too, the owner chooses.
    const place = byField.get(field.fieldId)!;
    const how = settle(place, chosen);
    if (how === 'conflict') {
      conflicts.push({ id: field.fieldId, reason: place.gone ?? 'changed since the brief' });
      continue;
    }
    if (how === 'skip') continue;
    if (mustShow(field.locator) && !shows(field.kind, change.value, state))
      return { ok: false, problem: `“${field.label}” is left empty: a copy editor rewords and replaces, but does not clear.` };
    const op = copyOperation(state, owner, field, change.value, resolve);
    if (op === 'search') search[(field.locator as Extract<CopyLocator, { at: 'page' }>).field] = change.value as string;
    else copy.push(op);
    if (field.kind === 'image') placed.push(...imageRefSources(change.value));
    if (field.kind === 'richtext') placed.push(...richTextImages(change.value));
  }
  if (conflicts.length) return { ok: false, problem: 'Parts of the page changed since the brief was issued.', conflicts };
  if (Object.keys(search).length) copy.push({ type: 'page.update', pageId, ...search } as EditOperation);
  return { ok: true, pageId, trusted: [], copy, operations: copy, attachments: attachmentsOf(placed) };
}

/** A list item's place as the placement holds the item now: by its own ID, or the default item's it was copied from. */
function placedLocator(state: ProjectState, owner: OwnerRef, l: CopyLocator): CopyLocator {
  if (l.at !== 'list-item') return l;
  const node = own(own(state.pages, owner.id)?.nodes, l.nodeId);
  const rows = node?.kind === 'instance' && Array.isArray(node.props[l.prop]) ? (node.props[l.prop] as ListItem[]) : [];
  const at = placedItemIndex(rows, owner, l.nodeId, l.itemId);
  return at >= 0 && typeof rows[at]?.id === 'string' ? { ...l, itemId: rows[at].id } : l;
}

/** The Copy Editor's edit that writes `value` where `field` lives; `search` for the page's own search text, which goes in one. */
function copyOperation(
  state: ProjectState,
  owner: OwnerRef,
  field: CopyField,
  value: unknown,
  resolve: ResolveImage
): EditOperation | 'search' {
  const l = field.locator;
  const stored = () => {
    switch (field.kind) {
      case 'text':
        return value as string;
      case 'richtext':
        return fromEditorialRichText(RICH_TEXT_SCHEMA.parse(value), resolve);
      case 'image':
        return fromEditorialImage(IMAGE_REF_SCHEMA.parse(value) as ImageRef, resolve);
      case 'cell':
        return fromEditorialRun(RUN_SCHEMA.parse(value));
    }
  };
  switch (l.at) {
    case 'page':
      return 'search';
    case 'node':
      return { type: 'node.setContent', owner, nodeId: l.nodeId, field: 'text', value: stored() } as EditOperation;
    case 'prop':
      return { type: 'instance.setProp', owner, nodeId: l.nodeId, prop: l.prop, value: stored() } as EditOperation;
    case 'list-item': {
      const itemId = (placedLocator(state, owner, l) as typeof l).itemId;
      return { type: 'instance.setProp', owner, nodeId: l.nodeId, prop: l.prop, itemId, field: l.field, value: stored() } as EditOperation;
    }
    case 'table-cell':
      return {
        type: 'instance.editTable',
        owner,
        nodeId: l.nodeId,
        prop: l.prop,
        action: 'setCell',
        rowId: l.rowId,
        columnId: l.columnId,
        value: stored()
      } as EditOperation;
    case 'table-column':
      return {
        type: 'instance.editTable',
        owner,
        nodeId: l.nodeId,
        prop: l.prop,
        action: 'renameColumn',
        columnId: l.columnId,
        value: stored()
      } as EditOperation;
  }
}
