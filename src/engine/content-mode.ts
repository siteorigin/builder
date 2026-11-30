/**
 * Content mode (#2403): a project-level setting (ProjectManifest.editingMode) that protects a site's design while its
 * content stays editable, for a client handed the project. It lets through the words, pictures and links on the pages
 * and in the shared header and footer, a page's title and search details, a dated article's details, the posts of a
 * collection (written, published, removed, ordered), new pictures in the library and the project's private brief and
 * to-do list; it refuses everything that shapes
 * the site: clearing words and pictures (which takes away what shows them), its styles and theme, what is on a page and how it is arranged, the header and footer's structure,
 * designs, collections' settings and layouts, addresses, redirects and the site's own settings.
 *
 * A guardrail against accidental change, never a lock: Unlock design editing turns it off. One check for every batch
 * the project saves (ProjectSession.apply), so a change refused in the Inspector is refused however it arrives.
 */
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ListItem, ProjectState, PropSchema } from '@shared/types';
import { contentModeOn, CONTENT_MODE_UNLOCK } from '@shared/content-mode';
import { isBinding } from '@shared/types';
import { ENTRY_QUERY_PROPS } from '@shared/entry-feed';
import { carriesBinding } from '@shared/live/copy-editor';
import { toRichText } from '@shared/richtext';
import { formDestinationLookup } from './form-destinations';
import { placedItemIndex } from './install';
import { getTree } from './tree';

export { contentModeOn, CONTENT_MODE_UNLOCK };

/** A page's own details a client may change: its title, menu label, search details and a dated article's details. */
const PAGE_FIELDS: ReadonlySet<string> = new Set([
  'type',
  'pageId',
  'title',
  'navLabel',
  'seoTitle',
  'description',
  'noindex',
  'searchHidden',
  'socialImage',
  'canonical',
  'updatedAt',
  'structuredData',
  'articleDate',
  'byline',
  'excerpt',
  'translationUpToDate'
]);

/** A dated article's own details, which a page that is not one never takes. */
const ARTICLE_FIELDS = ['articleDate', 'byline', 'excerpt'] as const;

/** What an element shows that is content: its words, its picture, where it links and how it is read aloud. */
const NODE_CONTENT_FIELDS: ReadonlySet<string> = new Set(['text', 'label', 'image', 'link', 'ariaLabel']);

/** The kinds of value a placement's property may hold to be content: text, rich text, a picture or a link. */
const CONTENT_PROP_TYPES: ReadonlySet<PropSchema['type']> = new Set(['string', 'richtext', 'image', 'link']);

/** The library's details a client may change: a picture's name and descriptions. */
const ASSET_FIELDS: ReadonlySet<string> = new Set(['type', 'assetId', 'name', 'description', 'altSuggestion']);

const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined => (record && Object.hasOwn(record, key) ? record[key] : undefined);

/**
 * Whether a link value still goes somewhere. Taking a destination away is more than content: a container with none is
 * no longer a card, and a page list leaves out a card that links nowhere.
 */
const keepsLink = (value: unknown): boolean => !!value && typeof value === 'object' && !Array.isArray(value) && typeof (value as { type?: unknown }).type === 'string' && (value as { type: string }).type !== 'none';

const LINK_KEPT = 'A link can go somewhere else, but taking it away changes how the page is arranged.';
const SHOWN_KEPT = 'Words and pictures can be changed, but clearing them takes away what shows them, which changes how the page is arranged.';

/**
 * Whether a value shows something, as the edit gives it: text of more than spaces, rich text or a list with anything in
 * it, a picture that names a library image. Read from the value alone, so a picture added earlier in the same batch
 * counts, and the engine still checks that it is in the library.
 */
function shows(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  // A number is written as its digits; rich text sent as plain lines is made blocks as it is saved.
  if (typeof value === 'number') return true;
  if (Array.isArray(value)) return toRichText(value).length > 0 || value.some(shows);
  // A picture is the library image it names: one with only a description shows none.
  if (value && typeof value === 'object') return 'assetId' in value && typeof value.assetId === 'string' && value.assetId !== '';
  return !!value;
}

/**
 * What a placement shows for the value an edit replaces: its own, or its design's default, for the whole property, a
 * list item's field or an object's field.
 */
function shownValue(node: InstanceNode, schema: PropSchema, op: Extract<EditOperation, { type: 'instance.setProp' }>): unknown {
  const value = Object.hasOwn(node.props, op.prop) ? node.props[op.prop] : (schema as { default?: unknown }).default;
  if (op.field === undefined) return value;
  // An item is named as the engine finds it: its own ID, or the ID its copy has on this placement.
  if (op.itemId !== undefined) return Array.isArray(value) ? (value as ListItem[])[placedItemIndex(value as ListItem[], op.owner, node.id, op.itemId)]?.[op.field] : undefined;
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>)[op.field] : undefined;
}
const DESIGN = 'That changes the site’s design.';
const STRUCTURE = 'That changes how the site is arranged.';

/**
 * Why Content mode refuses this operation in the project as it is, or null when it is content. `formDestination`
 * answers whether a property decides where a contact form sends, which is never content.
 */
function operationProblem(state: ProjectState, op: EditOperation, formDestination: (definitionId: string, prop: string) => boolean): string | null {
  switch (op.type) {
    case 'page.update': {
      const field = Object.keys(op).find((k) => !PAGE_FIELDS.has(k));
      if (field === 'route') return 'A page’s address is part of how the site is arranged.';
      if (field === 'draft') return 'Publishing or unpublishing a page changes how the site is arranged.';
      if (field) return STRUCTURE;
      // A dated article's details are its content; a date makes an ordinary page an article, which News lists show.
      const article = ARTICLE_FIELDS.some((k) => op[k] !== undefined);
      return article && !own(state.pages, op.pageId)?.article ? 'Making a page a dated article adds it to the site’s News lists.' : null;
    }
    case 'node.setContent': {
      if (op.owner.kind !== 'page' && op.owner.kind !== 'shell') return DESIGN;
      if (!NODE_CONTENT_FIELDS.has(op.field)) return DESIGN;
      if (carriesBinding(op.value)) return STRUCTURE;
      let node;
      try {
        node = own(getTree(state, op.owner).nodes, op.nodeId);
      } catch {
        return STRUCTURE;
      }
      if (!node) return STRUCTURE;
      if (op.field === 'link') {
        // A container that links nowhere is not a card: giving it a destination makes it one.
        if (node.kind !== 'link' && !(node.kind === 'element' && keepsLink(node.link))) return STRUCTURE;
        return keepsLink(op.value) ? null : LINK_KEPT;
      }
      if (op.field === 'ariaLabel') return null;
      const was = op.field === 'text' && node.kind === 'text' ? node.text : op.field === 'label' && node.kind === 'link' ? node.label : op.field === 'image' && node.kind === 'image' ? node.image : undefined;
      return shows(was) && !shows(op.value) ? SHOWN_KEPT : null;
    }
    case 'instance.setProp': {
      if (op.owner.kind !== 'page' && op.owner.kind !== 'shell') return DESIGN;
      let node;
      try {
        node = own(getTree(state, op.owner).nodes, op.nodeId);
      } catch {
        return STRUCTURE;
      }
      const def = node?.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
      const schema = def ? own(def.properties, op.prop) : undefined;
      if (!node || node.kind !== 'instance' || !def || !schema) return STRUCTURE;
      // One field of a list's item or of an object, or the whole value of a plain property: never a whole list or object.
      const target: PropSchema | undefined =
        op.itemId !== undefined
          ? schema.type === 'list' && op.field !== undefined
            ? own(schema.fields, op.field)
            : undefined
          : op.field !== undefined
            ? schema.type === 'object'
              ? own(schema.fields, op.field)
              : undefined
            : schema;
      if (!target || !CONTENT_PROP_TYPES.has(target.type)) return `“${(schema.label || op.prop).slice(0, 60)}” is part of the design.`;
      if (isBinding(own(node.props, op.prop)) || carriesBinding(op.value)) return 'That content comes from elsewhere.';
      if (target.type === 'link' ? !keepsLink(op.value) : shows(shownValue(node, schema, op)) && !shows(op.value)) return target.type === 'link' ? LINK_KEPT : SHOWN_KEPT;
      if (formDestination(def.id, op.prop)) return 'Where a contact form sends its messages is part of the site’s setup.';
      // A list filled from a collection chooses its entries by these.
      if ((ENTRY_QUERY_PROPS as readonly string[]).includes(op.prop) && Object.values(def.properties).some((p) => p.type === 'list' && p.feed === 'entries')) return STRUCTURE;
      return null;
    }
    case 'entry.create':
      // An old address kept working, or a record of where a post came from, is the site's setup.
      return op.redirectFrom !== undefined || op.imported !== undefined ? STRUCTURE : null;
    case 'entry.update':
    case 'entry.reorder':
    case 'entry.remove':
    // The project's private brief and to-do list never reach the site.
    case 'brief.update':
    // Nor does the handover note (#2406), which a client may keep up to date for whoever comes next.
    case 'handover.update':
    case 'task.add':
    case 'task.update':
    case 'task.setDone':
    case 'task.move':
    case 'task.remove':
    case 'task.clearCompleted':
      return null;
    case 'asset.add':
      return op.asset.kind === 'font' || op.asset.font !== undefined || op.asset.fontSource !== undefined ? 'Fonts are part of the site’s design.' : null;
    case 'asset.update':
      return Object.keys(op).every((k) => ASSET_FIELDS.has(k)) ? null : 'Fonts are part of the site’s design.';
    default:
      return op.type.startsWith('token.') || op.type.startsWith('theme.') || op.type === 'node.setStyle' || op.type === 'node.resetStyles' ? DESIGN : STRUCTURE;
  }
}

/**
 * Why Content mode refuses a batch, naming the first operation refused, or null when the project is not in Content
 * mode or every operation is content. Pure: checked against the project the batch starts from, since nothing it lets
 * through adds an element or a design another operation of the batch could then reach.
 */
export function contentModeRefusal(state: ProjectState, operations: readonly EditOperation[]): { message: string; operationIndex: number } | null {
  if (!contentModeOn(state)) return null;
  const formDestination = formDestinationLookup(state);
  for (const [operationIndex, op] of operations.entries()) {
    const problem = operationProblem(state, op, formDestination);
    if (problem) return { message: `${problem} ${CONTENT_MODE_UNLOCK}`, operationIndex };
  }
  return null;
}
