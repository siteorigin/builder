/**
 * Content mode (#2403): a project-level setting (ProjectManifest.editingMode) that protects a site's design while its
 * content stays editable, for a client handed the project. It lets through the words, pictures and links on the pages
 * and in the shared header and footer, a page's title and search details, the posts of a
 * collection (written, published, removed, ordered), new pictures in the library (and one used in one place replaced
 * there) and the project's private brief and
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
import { sameValue } from '@shared/same';
import { walkOperations } from './apply';
import { formDestinationLookup } from '@engine/form-destinations';
import { imageUses } from '@engine/image-uses';
import { altFillUses, fillSkip } from '@engine/alt-fill';
import { placedItemIndex } from '@engine/install';
import { getTree } from '@engine/tree';
import { normalizeRichText } from '@engine/values';

export { contentModeOn, CONTENT_MODE_UNLOCK };

/** A page's own details a client may change: its title, menu label and search details. */
const PAGE_FIELDS: ReadonlySet<string> = new Set([
  'type',
  'pageId',
  'title',
  'navLabel',
  'seoTitle',
  'description',
  'socialTitle',
  'socialDescription',
  'noindex',
  'nofollow',
  'searchHidden',
  'socialImage',
  'canonical',
  'updatedAt',
  'structuredData',
  'translationUpToDate'
]);

/** What an element shows that is content: its words, its picture, where it links and how it is read aloud. */
const NODE_CONTENT_FIELDS: ReadonlySet<string> = new Set(['text', 'label', 'image', 'link', 'ariaLabel']);

/** The kinds of value a placement's property may hold to be content: text, rich text, a picture or a link. */
const CONTENT_PROP_TYPES: ReadonlySet<PropSchema['type']> = new Set(['string', 'richtext', 'image', 'link']);

/**
 * The library's details a client may change: a picture's name and descriptions, checking AI's alt text (#4263), and the
 * groups it is sorted into (#4223).
 */
const ASSET_FIELDS: ReadonlySet<string> = new Set([
  'type',
  'assetId',
  'name',
  'description',
  'altSuggestion',
  'altSuggestionUnchecked',
  'groups'
]);

const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined;

/**
 * Whether a link value still goes somewhere. Taking a destination away is more than content: a container with none is
 * no longer a card, and a page list leaves out a card that links nowhere.
 */
const keepsLink = (value: unknown): boolean =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  typeof (value as { type?: unknown }).type === 'string' &&
  (value as { type: string }).type !== 'none';

const LINK_KEPT = 'A link can go somewhere else, but taking it away changes how the page is arranged.';
const SHOWN_KEPT =
  'Words and pictures can be changed, but clearing them takes away what shows them, which changes how the page is arranged.';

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
 * Whether rich text shows something as it is saved: its text form is read for line markers there, so text that is only
 * a marker and a break (">\\") saves as nothing. Text the engine refuses shows what it did before, as nothing changes.
 */
function richTextShows(state: ProjectState, value: unknown, plainAs: Extract<PropSchema, { type: 'richtext' }>['plainAs']): boolean {
  try {
    return normalizeRichText(value, state, 'Text', plainAs).length > 0;
  } catch {
    return true;
  }
}

/**
 * What a placement shows for the value an edit replaces: its own, or its design's default, for the whole property, a
 * list item's field or an object's field.
 */
function shownValue(node: InstanceNode, schema: PropSchema, op: Extract<EditOperation, { type: 'instance.setProp' }>): unknown {
  const value = Object.hasOwn(node.props, op.prop) ? node.props[op.prop] : (schema as { default?: unknown }).default;
  if (op.field === undefined) return value;
  // An item is named as the engine finds it: its own ID, or the ID its copy has on this placement.
  if (op.itemId !== undefined)
    return Array.isArray(value)
      ? (value as ListItem[])[placedItemIndex(value as ListItem[], op.owner, node.id, op.itemId)]?.[op.field]
      : undefined;
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>)[op.field] : undefined;
}
const DESIGN = 'That changes the site’s design.';
const STRUCTURE = 'That changes how the site is arranged.';

/**
 * Why Content mode refuses this operation in the project as it is, or null when it is content. `formDestination`
 * answers whether a property decides where a contact form sends, which is never content.
 */
function operationProblem(
  state: ProjectState,
  op: EditOperation,
  formDestination: (definitionId: string, prop: string) => boolean
): string | null {
  switch (op.type) {
    case 'page.update': {
      const field = Object.keys(op).find((k) => !PAGE_FIELDS.has(k));
      if (field === 'route') return 'A page’s address is part of how the site is arranged.';
      if (field === 'draft') return 'Publishing or unpublishing a page changes how the site is arranged.';
      return field ? STRUCTURE : null;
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
        // So do plain words: an existing linked heading can be retargeted, never given or relieved of a link.
        if (node.kind !== 'link' && !((node.kind === 'element' || (node.kind === 'text' && !node.rich)) && keepsLink(node.link)))
          return STRUCTURE;
        return keepsLink(op.value) ? null : LINK_KEPT;
      }
      if (op.field === 'ariaLabel') return null;
      const was =
        op.field === 'text' && node.kind === 'text'
          ? node.text
          : op.field === 'label' && node.kind === 'link'
            ? node.label
            : op.field === 'image' && node.kind === 'image'
              ? node.image
              : undefined;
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
      // A list item's fields sent together (a row patch, as Find and Replace sends it): each field is checked as it would
      // be sent alone, and one sent back as the item shows it (a link carried along with its words) changes nothing.
      if (
        op.itemId !== undefined &&
        op.field === undefined &&
        schema.type === 'list' &&
        op.value &&
        typeof op.value === 'object' &&
        !Array.isArray(op.value) &&
        !isBinding(op.value)
      ) {
        const fields = Object.entries(op.value);
        for (const [field, value] of fields) {
          const one = { ...op, field, value };
          if (value !== undefined && !isBinding(own(node.props, op.prop)) && sameValue(value, shownValue(node, schema, one))) continue;
          const problem = operationProblem(state, one, formDestination);
          if (problem) return problem;
        }
        if (fields.length) return null;
      }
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
      const showsNow = target.type === 'richtext' ? richTextShows(state, op.value, target.plainAs) : shows(op.value);
      if (target.type === 'link' ? !keepsLink(op.value) : shows(shownValue(node, schema, op)) && !showsNow)
        return target.type === 'link' ? LINK_KEPT : SHOWN_KEPT;
      if (formDestination(def.id, op.prop)) return 'Where a contact form sends its messages is part of the site’s setup.';
      // A list filled from a collection chooses its entries by these.
      if (
        (ENTRY_QUERY_PROPS as readonly string[]).includes(op.prop) &&
        Object.values(def.properties).some((p) => p.type === 'list' && p.feed === 'entries')
      )
        return STRUCTURE;
      return null;
    }
    case 'instance.resetProp': {
      // Going back to the design's default is the same change as setting that default as the placement's own value.
      let node;
      try {
        node = own(getTree(state, op.owner).nodes, op.nodeId);
      } catch {
        return STRUCTURE;
      }
      const def = node?.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
      const schema = def ? own(def.properties, op.prop) : undefined;
      if (!schema) return STRUCTURE;
      return operationProblem(
        state,
        { type: 'instance.setProp', owner: op.owner, nodeId: op.nodeId, prop: op.prop, value: (schema as { default?: unknown }).default },
        formDestination
      );
    }
    case 'entry.create':
      // An old address kept working, or a record of where a post came from, is the site's setup. A Webflow item's IDs
      // (#6271) are the record's own, which only tell its entry on the next export of the same items.
      return op.redirectFrom !== undefined || (op.imported !== undefined && op.imported.kind !== 'webflow') ? STRUCTURE : null;
    case 'entry.update':
      return op.imported !== undefined && op.imported.kind !== 'webflow' ? STRUCTURE : null;
    case 'entry.reorder':
    case 'entry.remove':
    // The project's private brief and to-do list never reach the site.
    case 'brief.update':
    // Nor does the handover note (#2406), which a client may keep up to date for whoever comes next.
    case 'handover.update':
    // Nor do Project health's rules (#4553), which only change what the project's checks report.
    case 'health.setRule':
    // Nor does what a WordPress import found (#5770): its evidence of the move, which only the project keeps.
    case 'wordpressMigration.record':
    case 'wordpressMigration.manage':
    case 'wordpressMigration.resolve':
    case 'task.add':
    case 'task.update':
    case 'task.setDone':
    case 'task.move':
    case 'task.remove':
    case 'task.clearCompleted':
      return null;
    // The site's author profiles (#4325) are its writers' words and pictures, as its posts are; a record of where one
    // was imported from is the site's setup, as an entry's is.
    case 'author.create':
    case 'author.update':
      return op.imported !== undefined ? STRUCTURE : null;
    case 'author.remove':
      return null;
    // Who a collection's new posts are credited to (#4331) is a choice among those authors, made beside a post's byline,
    // retiring an author or removing one; the collection's other settings are its setup.
    case 'collection.update':
      return Object.keys(op).every((k) => k === 'type' || k === 'collectionId' || k === 'defaultAuthorId') &&
        op.defaultAuthorId !== undefined
        ? null
        : STRUCTURE;
    case 'asset.add':
      return op.asset.kind === 'font' || op.asset.font !== undefined || op.asset.fontSource !== undefined
        ? 'Fonts are part of the site’s design.'
        : null;
    case 'asset.update':
      return Object.keys(op).every((k) => ASSET_FIELDS.has(k)) ? null : 'Fonts are part of the site’s design.';
    case 'asset.replace':
      return replaceProblem(state, op, formDestination);
    // A picture's alt text, in the library and in the places that show it with none (#4266), is content; the starting
    // picture of a component every copy shows is its design.
    // Words written automatically (#4269) never reach a component's starting picture.
    case 'asset.fillAlt':
      return !op.pending &&
        !fillSkip(state, op) &&
        altFillUses(state, op.assetId).some((u) => u.how === 'fill' && 'definitionId' in u.place)
        ? DESIGN
        : null;
    default:
      return op.type.startsWith('token.') ||
        op.type.startsWith('theme.') ||
        op.type === 'node.setStyle' ||
        op.type === 'node.resetStyles' ||
        op.type === 'node.setHoverPreset' ||
        op.type === 'node.setScrollMotion'
        ? DESIGN
        : STRUCTURE;
  }
}

/**
 * Why Content mode refuses replacing a library image everywhere it is used (Assets › Replace), or null when it is the
 * one change the Inspector allows: an image used in one place only, a picture of a page or the shared header and footer
 * a client may change there. A picture used more than once, or one of a design, a style or the site's own settings, is
 * the site's design; each place a client may change is changed there.
 */
function replaceProblem(
  state: ProjectState,
  op: Extract<EditOperation, { type: 'asset.replace' }>,
  formDestination: (definitionId: string, prop: string) => boolean
): string | null {
  if (own(state.assets.assets, op.assetId)?.kind !== 'image') return STRUCTURE;
  // The site's sample shop (#5045) is a site setting: a replacement in the places chosen leaves it as it is, and one
  // everywhere would change it.
  // A saved version putting a picture's own file back changes a page's picture when a page shows it, and only the site's
  // settings when no page does.
  const all = imageUses(state, op.assetId);
  const uses = all.filter((u) => !u.shop);
  if (!op.uses && (op.withAssetId !== op.assetId || !uses.length) && uses.length < all.length)
    return uses.length
      ? 'This picture is also in the site’s sample shop: choose the places to replace it in instead.'
      : 'This picture is shown only in the site’s sample shop, one of the site’s settings.';
  if (uses.length > 1) return 'This picture is used in more than one place: choose another picture in each place instead.';
  const [use] = uses;
  if (!use) return null;
  // A post's picture is changed in its writer, and a page's or the site's sharing image in its settings.
  if (!use.place || !('owner' in use.place) || !use.value || use.background) return DESIGN;
  // The same change made in the Inspector: the image of a picture element, or a placement's picture property, the field
  // of one of its objects or the field of one of its list's items.
  const { owner, nodeId, path } = use.place;
  const value = { ...use.value, assetId: op.withAssetId };
  const str = (x: string | number | undefined): x is string => typeof x === 'string';
  const same: EditOperation | null =
    path.length === 1 && path[0] === 'image'
      ? { type: 'node.setContent', owner, nodeId, field: 'image', value }
      : path[0] !== 'props' || !str(path[1])
        ? null
        : path.length === 2
          ? { type: 'instance.setProp', owner, nodeId, prop: path[1], value }
          : path.length === 3 && str(path[2])
            ? { type: 'instance.setProp', owner, nodeId, prop: path[1], field: path[2], value }
            : path.length === 4 && str(path[2]) && str(path[3])
              ? { type: 'instance.setProp', owner, nodeId, prop: path[1], itemId: path[2], field: path[3], value }
              : null;
  return same ? operationProblem(state, same, formDestination) : DESIGN;
}

/**
 * Why Content mode refuses a batch, naming the first operation refused, or null when the project is not in Content
 * mode or every operation is content. Each operation is checked against the project as the ones before it leave it,
 * as the engine applies them: an image added to a post earlier in the batch is a second use of it.
 */
/**
 * Content mode's answer for single operations on `state` as it is, each checked as the first of a batch: what a list of
 * rows asks before it offers an edit, with the site's form routing read once rather than for every row. The edit's
 * own save is still checked by `contentModeRefusal`.
 */
export function contentModeChecker(state: ProjectState): (op: EditOperation) => string | null {
  if (!contentModeOn(state)) return () => null;
  let formDestination: ReturnType<typeof formDestinationLookup> | undefined;
  return (op) => {
    const problem = operationProblem(state, op, (formDestination ??= formDestinationLookup(state)));
    return problem ? `${problem} ${CONTENT_MODE_UNLOCK}` : null;
  };
}

export function contentModeRefusal(
  state: ProjectState,
  operations: readonly EditOperation[]
): { message: string; operationIndex: number } | null {
  if (!contentModeOn(state)) return null;
  const formDestination = formDestinationLookup(state);
  let operationIndex = -1;
  const problem = walkOperations(state, [...operations], (now, op) => {
    operationIndex++;
    return operationProblem(now, op, formDestination);
  });
  if (problem) return { message: `${problem} ${CONTENT_MODE_UNLOCK}`, operationIndex };
  return null;
}
