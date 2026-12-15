/**
 * Scope authority for AI runs. The application decides what a run may change; the model cannot widen it
 * by declaring a different scope. A request sent with a selection attached is limited to that element
 * until the user explicitly approves a wider change. A part selected inside a placement (its heading, one card) is
 * limited to that part: its own content and styles, never the rest of the placement. A request about one page is
 * limited to that page's sections and its own settings. A request sent while a post is open in the Posts workspace is
 * limited to that post.
 */
import type { ChatContext, ChatMention } from '@shared/api';
import type { ComponentDefinition, ElementRef, GraphNode, InstanceNode, OwnerRef, ProjectState, ValuePlace } from '@shared/types';
import { isBinding } from '@shared/types';
import { entryLabel, entryNoun, entryNounLower, keptPublishedAddresses, POSTS_COLLECTION_ID, postEntryNoun } from '@shared/collections';
import type { EditOperation, OperationType } from '@shared/ops';
import {
  allTrees,
  displayName,
  enclosingRepeatProp,
  findParent,
  getTree,
  instancesOf,
  itemLinkPairs,
  settledRoot,
  subtreeIds
} from '@engine/tree';
import { dependentsOf } from '@engine/definitions';
import { anchorFollowers, named, type AnchorFollowers } from '@engine/anchor-links';
import { treeFor } from '@shared/model';
import { normalizeRoute } from '@shared/routes';
import { maskMentions } from '@shared/chat-mentions';
import { repeatedPartList } from '@shared/item-styles';
import { bindingSites } from '@engine/schema';
import { sourceHash, walkOperations } from '@pipeline/apply';
import { normalizeProp } from '@engine/values';
import { codeTextField, parseCodeTextPath } from '@shared/code-text';
import { selectsWholePlacement } from '@shared/part-selection';
import type { CollectionWriteGrant, LayoutOwner } from '@shared/collection-grant';
import type { SourceConnectGrant, SourceRemoveGrant, SourceWriteGrant } from '@shared/sources';
import type { BriefWriteGrant } from '@shared/brief';
import { taskWriteRefusal, type TaskWriteGrant } from '@shared/tasks';
import type { ShopifyWriteGrant } from '@shared/shopify-setup';
import type { AuthorWriteGrant } from '@shared/authors';

/** A part selected inside a placement: the run may change only what that part shows. */
export interface PartAuthority {
  /** The node of the placement's definition the selection is in: the selected node, or the nested placement it is inside. */
  regionNodeId: string;
  /** The selected public part, when the selection is one. */
  partId?: string;
  /** The selected list item, when the part is shown once per item. */
  itemId?: string;
  /** Inside a component placed in this one: its parts cannot be changed from the outer placement on their own. */
  nested?: boolean;
  /** A code component's part: the text its code shows there, read as the request started (see codePartReach). */
  texts?: CodePartTexts;
}

/**
 * The text a code component's part shows, as the main process read it from the component's code (codecheck's
 * codePartTexts): each marked property ("primaryLabel") or list field ("features.title"), and the hash of the code it
 * was read from, so a reading of other code never stands for this one.
 */
export interface CodePartTexts {
  sourceHash: string;
  paths: string[];
  /** Properties whose presence also decides what shows outside the part: a change may not empty or fill them. */
  keep?: string[];
  /** Lists the part is shown once per item of: without one item selected, it reaches none of their fields. */
  perItem?: string[];
  /** The other parts its code shows only inside it (#2739): their styles stay inside the part. */
  parts?: string[];
}

/** Whether SiteOrigin Studio's `has()` says a value is there (runtime util.js): text with more than spaces, a non-empty list, a set link or picture. */
function hasValue(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') {
    if ('href' in value) return !!(value as { href?: unknown }).href;
    if ('src' in value) return !!(value as { src?: unknown }).src;
    return true;
  }
  return !!value;
}

/**
 * - site: anything the request needs.
 * - page: one page's sections (adding, changing, reordering and removing them) and its own settings, never another
 *   page, the shared header and footer (apart from a menu link to this page that the page tool adds), site styles or a
 *   component's design.
 * - selection: one element and what is inside it; with `part`, only what that part of a placement shows. With `others`,
 *   the layers selected together with it in Layers (#2064): each of them and what is inside it, never a part.
 * - component: one component's whole design, edited everywhere: every node of it (all its top-level nodes) and its
 *   own contract (properties, defaults, parts, variants and slots). Every change applies to every placement.
 * - entry: one post of a collection, open in the Posts workspace: its own words and details, filed under categories
 *   its collection already has. A new post, a new category (which can change what a feed on a page chooses) and
 *   anything on a page need the user's approval.
 * - template: one collection layout, open on the canvas (#679): its entry pages' layout or its index layout, every node
 *   of it, never a page, the shared header and footer, a component's design or the collection's entries.
 */
export type Authority =
  | { kind: 'site' }
  | { kind: 'page'; pageId: string; label: string }
  | { kind: 'selection'; owner: OwnerRef; nodeId: string; label: string; part?: PartAuthority; others?: string[] }
  | { kind: 'component'; definitionId: string; label: string }
  | { kind: 'entry'; collectionId: string; entryId: string; label: string }
  | { kind: 'template'; owner: LayoutOwner; label: string };

/** The elements a selection authority is limited to: the selected one, and the layers selected together with it. */
export const selectionRoots = (authority: Extract<Authority, { kind: 'selection' }>): string[] => [
  authority.nodeId,
  ...(authority.others ?? [])
];

/**
 * Why the layers a request says were selected together (ChatContext.additionalSelections, #2064) cannot be its target,
 * or null when they can: whole layers beside the selection, in one list of the same page or component design, as
 * Layers selects them. 'unreadable' for a shape no editor sends; 'gone' when one of them has gone, or moved out of
 * that list, since the request was written.
 */
export function selectionGroupProblem(state: ProjectState, selection: ElementRef | null, others: unknown): 'unreadable' | 'gone' | null {
  if (others === undefined) return null;
  if (!selection || !Array.isArray(others) || !others.length) return 'unreadable';
  const whole = (r: ElementRef) =>
    Array.isArray(r.instancePath) && !r.instancePath.length && r.partId === undefined && r.itemPath === undefined && r.slot === undefined;
  if (!whole(selection) || (selection.owner.kind !== 'page' && selection.owner.kind !== 'component')) return 'unreadable';
  const ids = [selection.nodeId];
  for (const r of others as unknown[]) {
    const ref = r as ElementRef | null;
    if (
      !ref ||
      typeof ref !== 'object' ||
      typeof ref.nodeId !== 'string' ||
      !ref.owner ||
      typeof ref.owner !== 'object' ||
      ref.owner.kind !== selection.owner.kind ||
      ref.owner.id !== selection.owner.id ||
      !whole(ref)
    )
      return 'unreadable';
    if (ids.includes(ref.nodeId)) return 'unreadable';
    ids.push(ref.nodeId);
  }
  let tree;
  try {
    tree = getTree(state, selection.owner);
  } catch {
    return 'gone';
  }
  const here = findParent(tree, selection.nodeId);
  if (!here) return 'gone';
  return ids.every((id) => here.list.includes(id)) ? null : 'gone';
}

/** How a page is named where a run's limit is said: "the About page". */
export const pageLabel = (title: unknown) => `the ${(typeof title === 'string' && title.trim()) || 'current'} page`;

/** How a collection layout is named where a run's limit is said: “the Team layout”, “the Team index layout”. */
export function layoutLabel(state: ProjectState, owner: LayoutOwner): string {
  const c = Object.hasOwn(state.collections ?? {}, owner.id) ? state.collections[owner.id] : undefined;
  // A document edited by hand may hold anything as its name: only text is one.
  const name = typeof c?.settings?.name === 'string' ? c.settings.name.trim() : '';
  return `the ${name || owner.id} ${owner.kind === 'archive' ? 'index layout' : 'layout'}`;
}

/** The layout a request was sent from, while its collection still has it (an index layout only while it is designed). */
export function liveLayout(state: ProjectState, owner: LayoutOwner): boolean {
  const c = Object.hasOwn(state.collections ?? {}, owner.id) ? state.collections[owner.id] : undefined;
  const tree = owner.kind === 'archive' ? c?.settings?.archiveTemplate : c?.settings?.template;
  return !!tree && Array.isArray(tree.rootIds) && !!tree.nodes && typeof tree.nodes === 'object';
}

/** The post a request names, while its collection still has it. */
export function liveEntry(state: ProjectState, collectionId: string, entryId: string) {
  const c = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
  return c && Object.hasOwn(c.entries, entryId) ? c.entries[entryId] : undefined;
}

/**
 * What a request may change as it starts, from what it was sent with. A request that chose its scope says so; one
 * saved before scopes could be chosen means what it meant then: its selection, its component, or the whole site.
 */
export function requestAuthority(
  ctx:
    | Pick<
        ChatContext,
        'pageId' | 'pageTitle' | 'selection' | 'selectionLabel' | 'additionalSelections' | 'component' | 'scope' | 'post' | 'template'
      >
    | undefined,
  state: ProjectState
): Authority {
  // The whole site, chosen by the author: from a page, whatever else it carries, or with a post, a layout or a
  // component's design open (nothing selected in it), which stays what the request is about (#1961).
  if (ctx?.scope === 'site' && !(ctx.component && ctx.selection)) return { kind: 'site' };
  // A collection layout open on the canvas: the request is about it, never the page behind it.
  if (ctx?.template && !ctx.component && !ctx.post) {
    const owner: LayoutOwner = { kind: ctx.template.archive ? 'archive' : 'template', id: ctx.template.collectionId };
    return { kind: 'template', owner, label: layoutLabel(state, owner) };
  }
  // An entry open in Content: the request is about it, whatever page lies under the writer. Named as it is now.
  if (ctx?.post && !ctx.component) {
    const { collectionId, entryId, title } = ctx.post;
    const collection = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
    const noun = collection ? entryNoun(collection) : postEntryNoun(ctx.post, state);
    return { kind: 'entry', collectionId, entryId, label: entryLabel(liveEntry(state, collectionId, entryId)?.title ?? title, noun) };
  }
  if (ctx?.scope === 'page' && !ctx.component) {
    // Named as it is now: the run's messages talk about the page the author sees.
    const live = Object.hasOwn(state.pages, ctx.pageId) ? state.pages[ctx.pageId].title : ctx.pageTitle;
    return { kind: 'page', pageId: ctx.pageId, label: pageLabel(live) };
  }
  const one = authorityFor(ctx?.selection ?? null, ctx?.selectionLabel ?? null, ctx?.component, state);
  // Layers selected together are whole layers beside the selection (selectionGroupProblem), so never a part.
  const others = ctx?.additionalSelections?.map((r) => r.nodeId) ?? [];
  return one.kind === 'selection' && others.length && !one.part ? { ...one, others } : one;
}

/**
 * `component`: the component the author is editing everywhere; a selection inside it narrows the run further.
 * `state` is the project the selection was made in: it tells a part apart from the whole placement.
 */
export function authorityFor(
  selection: ElementRef | null,
  label: string | null,
  component?: { id: string; name: string } | null,
  state?: ProjectState
): Authority {
  if (!selection) return component ? { kind: 'component', definitionId: component.id, label: component.name } : { kind: 'site' };
  const authority: Extract<Authority, { kind: 'selection' }> = {
    kind: 'selection',
    owner: selection.owner,
    nodeId: selection.instancePath[0] ?? selection.nodeId,
    label: label ?? 'the selection'
  };
  if (!selection.instancePath.length) return authority;
  const part: PartAuthority = {
    regionNodeId: selection.instancePath[1] ?? selection.nodeId,
    ...(selection.instancePath.length === 1 && selection.partId ? { partId: selection.partId } : {}),
    ...(selection.itemPath?.length ? { itemId: selection.itemPath[selection.itemPath.length - 1] } : {}),
    ...(selection.instancePath.length > 1 ? { nested: true } : {})
  };
  // Without the project, a part is assumed; with it, a selection that is really the whole placement is one.
  return !state || selectedPart(state, { ...authority, part }) ? { ...authority, part } : authority;
}

/** What a part of a definition shows, read from the definition's bindings. */
export interface PartReach {
  /** Properties shown only inside the part, wherever they are used (conditions included): changing one changes nothing else. */
  props: Set<string>;
  /** For a part inside a repeated item: each list, and the item fields shown only inside the part. */
  itemFields: Map<string, Set<string>>;
  /** The definition's nodes inside the part. */
  nodes: Set<string>;
  /** The part is shown once per item of a list: a placement property shown inside it shows in every item. */
  repeated: boolean;
  /** The declared slots the part renders: content placed in them is inside it. */
  slots: Set<string>;
  /** A code component's other parts shown only inside the part, which it may style (a managed one's are its `nodes`). */
  parts?: Set<string>;
}

const NOTHING: PartReach = { props: new Set(), itemFields: new Map(), nodes: new Set(), repeated: false, slots: new Set() };

/**
 * What a part of a code component shows (#1416), which has no tree to say: the text its code marks inside it, as read
 * from the code the request started with (`texts`), among the properties and list fields the component still declares
 * as text the canvas can type over (`inst`: the placement, whose lists filled from a collection show the entries' text),
 * and the styles of the parts its code shows only inside it (#2739), which a part picked in one item never reaches: its
 * code may show them for every item. Without that reading, or once the code has changed, the part reaches nothing but
 * its own styles. A part picked in one item of a list is shown once per item.
 */
export function codePartReach(
  def: ComponentDefinition,
  part: { partId?: string; itemId?: string },
  texts: CodePartTexts | undefined,
  inst?: GraphNode
): PartReach {
  if (!texts || !part.partId || def.kind !== 'code' || typeof def.source !== 'string' || sourceHash(def.source) !== texts.sourceHash)
    return NOTHING;
  const props = new Set<string>();
  const itemFields = new Map<string, Set<string>>();
  for (const written of texts.paths) {
    const path = parseCodeTextPath(written);
    const field = path ? codeTextField(def.properties, path) : undefined;
    // An object's field is no list item's, and grants nothing here.
    if (!path || !field || 'problem' in field || field.object) continue;
    // A list the placement fills from a collection shows the entries' text, which changes in the collection.
    if (path.field !== undefined && inst?.kind === 'instance' && Object.hasOwn(inst.listSources ?? {}, path.prop)) continue;
    // A part shown once per item, picked with no item to say which: no one item's text is the selection's.
    if (path.field !== undefined && part.itemId === undefined && texts.perItem?.includes(path.prop)) continue;
    if (path.field === undefined) props.add(path.prop);
    else itemFields.set(path.prop, (itemFields.get(path.prop) ?? new Set()).add(path.field));
  }
  const own = Object.hasOwn(def.parts, part.partId) ? def.parts[part.partId] : undefined;
  const parts = new Set(
    part.itemId === undefined && own
      ? (texts.parts ?? []).filter((p) => p !== 'root' && p !== part.partId && Object.hasOwn(def.parts, p))
      : []
  );
  return { props, itemFields, nodes: new Set(), repeated: !!own?.list || part.itemId !== undefined, slots: new Set(), parts };
}

export function partReach(def: ComponentDefinition, regionNodeId: string): PartReach {
  const tree = def.tree;
  const nodes = new Set(tree && Object.hasOwn(tree.nodes, regionNodeId) ? subtreeIds(tree, regionNodeId) : []);
  // Whether every use of a property, or of an item field of a list, is inside the part.
  const only = new Map<string, boolean>();
  const fields = new Map<string, Map<string, boolean>>();
  /** A node's ancestors in the definition, nearest first. */
  const ancestors = (id: string): string[] => {
    const out: string[] = [];
    let at = tree ? findParent(tree, id)?.parentId : null;
    // Never longer than the tree, however deep it nests.
    for (let guard = 0; at && tree && guard <= Object.keys(tree.nodes).length; guard++) {
      out.push(at);
      at = findParent(tree, at)?.parentId;
    }
    return out;
  };
  // A list repeated inside another repeat shows the same items in every outer item: one of its items is not one place.
  const insideAnotherRepeat = (id: string) => [id, ...ancestors(id)].filter((a) => tree?.nodes[a]?.kind === 'repeat').length > 1;
  const around = new Set(nodes.size ? ancestors(regionNodeId) : []);
  /** Where each property is used, by node: a list's items change wherever the list is used, not only where it repeats. */
  const propSites = new Map<string, string[]>();
  for (const site of bindingSites(def)) {
    // UI state is the design's own: no placement's content reaches it.
    if ('$state' in site.binding || '$entry' in site.binding) continue;
    const inside = nodes.has(site.node.id);
    if ('$prop' in site.binding) {
      only.set(site.binding.$prop, (only.get(site.binding.$prop) ?? true) && inside);
      propSites.set(site.binding.$prop, [...(propSites.get(site.binding.$prop) ?? []), site.node.id]);
      continue;
    }
    const list = enclosingRepeatProp(def, site.node.id);
    if (!list) continue;
    const uses = fields.get(list) ?? new Map<string, boolean>();
    uses.set(site.binding.$item, (uses.get(site.binding.$item) ?? true) && inside && !insideAnotherRepeat(site.node.id));
    fields.set(list, uses);
  }
  // A list's category filter reads its field for the row of pills above the list: no part inside the list holds that.
  for (const n of Object.values(tree?.nodes ?? {})) {
    if (n?.kind !== 'repeat' || !n.filter || typeof n.filter.field !== 'string' || !isBinding(n.list) || !('$prop' in n.list)) continue;
    const host = findParent(tree!, n.id)?.parentId;
    const uses = fields.get(n.list.$prop) ?? new Map<string, boolean>();
    uses.set(n.filter.field, (uses.get(n.filter.field) ?? true) && !!host && nodes.has(host));
    fields.set(n.list.$prop, uses);
  }
  const itemFields = new Map<string, Set<string>>();
  for (const [list, uses] of fields) {
    // An item of a list also passed on or shown elsewhere (another component given the same list) changes there too.
    if ((propSites.get(list) ?? []).some((id) => !nodes.has(id) && !(around.has(id) && tree?.nodes[id]?.kind === 'repeat'))) continue;
    const own = new Set([...uses].filter(([, inside]) => inside).map(([f]) => f));
    // A visible text that carries its link along when it changes (an email and its mailto) is inside only with the link.
    for (const { text, link } of itemLinkPairs(def, list)) if (own.has(text) && !own.has(link)) own.delete(text);
    // A page card's link also decides the title, text and picture its empty fields show from the linked page.
    const schema = def.properties[list];
    const teaser = schema?.type === 'list' ? schema.pageTeaser : undefined;
    if (teaser && own.has(teaser.link) && [teaser.title, teaser.description, teaser.image].some((f) => f && uses.has(f) && !own.has(f)))
      own.delete(teaser.link);
    if (own.size) itemFields.set(list, own);
  }
  // A slot placeholder shown twice (in a duplicated container, say) shows its content in both: only one inside is the part's.
  const placeholders = (name: string) =>
    Object.values(tree?.nodes ?? {})
      .filter((n) => n.kind === 'slot' && n.slot === name)
      .map((n) => n.id);
  const slots = new Set<string>();
  for (const id of nodes) {
    const n = tree!.nodes[id];
    if (n?.kind === 'slot' && placeholders(n.slot).every((p) => nodes.has(p))) slots.add(n.slot);
  }
  return {
    props: new Set([...only].filter(([, inside]) => inside).map(([p]) => p)),
    itemFields,
    nodes,
    repeated: nodes.size > 0 && !!enclosingRepeatProp(def, regionNodeId),
    slots
  };
}

/**
 * The placement a part authority is in, its definition and what the part reaches, or null for the whole placement (its
 * definition's root). A part inside a nested component reaches nothing but its own styles, and one of a code component
 * (which has no tree to say what its parts show) only the text its code marks inside it (codePartReach): anything
 * more needs the user's approval.
 */
function selectedPart(
  state: ProjectState,
  authority: Extract<Authority, { kind: 'selection' }>
): { def: ComponentDefinition; inst: InstanceNode; reach: PartReach; part: PartAuthority } | null {
  const part = authority.part;
  if (!part) return null;
  let inst: GraphNode | undefined;
  try {
    inst = getTree(state, authority.owner).nodes[authority.nodeId];
  } catch {
    return null;
  }
  const def = inst?.kind === 'instance' ? state.components[inst.definitionId] : undefined;
  if (!def || inst?.kind !== 'instance') return null;
  // A code component's root part is the placement itself, and so is only the first top-level node of a managed one.
  if (selectsWholePlacement(def, part)) return null;
  if (part.nested) return { def, inst, reach: NOTHING, part };
  if (!def.tree) return { def, inst, reach: codePartReach(def, part, part.texts, inst), part };
  return { def, inst, reach: partReach(def, part.regionNodeId), part };
}

/** Why an operation on the placement itself reaches beyond its selected part, or null when it stays inside. */
function outsidePart(
  state: ProjectState,
  op: EditOperation,
  sel: NonNullable<ReturnType<typeof selectedPart>>,
  label: string
): string | null {
  const { def, reach, part } = sel;
  const beyond = `${op.type} changes more of ${label} than the selected part.`;
  if (part.nested) return `${op.type} changes more than the selected part, which is inside another component placed in ${label}.`;
  // A placement property shown in a repeated part shows in every item, not only the selected one.
  const whole = (prop: string) => reach.props.has(prop) && !(part.itemId !== undefined && reach.repeated);
  switch (op.type) {
    case 'node.setStyle':
    case 'node.resetStyles':
    case 'node.setHoverPreset': {
      const partId = op.partId ?? 'root';
      const own = Object.hasOwn(def.parts, partId) ? def.parts[partId] : undefined;
      if (partId !== part.partId && !(own && reach.nodes.has(own.nodeId)) && !reach.parts?.has(partId))
        return `${op.type} styles a part of ${label} other than the selected one.`;
      // With one item selected, a part shown for every item is styled for that item alone: its shared style is every item's.
      // A code component's part picked in one item stays that item's: if its code no longer repeats it, styling it
      // would reach every item, which needs the user's approval.
      const shownPerItem = !!own && (def.tree ? !!enclosingRepeatProp(def, own.nodeId) : true);
      if (part.itemId !== undefined && shownPerItem) {
        if (!repeatedPartList(def, partId))
          return `${op.type} would style every item of ${label}: this part cannot be styled for one item alone, so ask the user first.`;
        if (op.itemId !== part.itemId)
          return `${op.type} styles ${op.itemId === undefined ? 'every item' : 'another item'} of ${label}, not only the selected one: pass itemId "${part.itemId}", or ask the user before styling more.`;
      }
      return null;
    }
    case 'instance.resetProp': {
      // Back to the default reaches as far as setting it would (#2831).
      if (!whole(op.prop)) return beyond;
      if (!def.tree && part.texts?.keep?.includes(op.prop)) {
        const props = (sel.inst.props ?? {}) as Record<string, unknown>;
        const schema = Object.hasOwn(def.properties, op.prop) ? def.properties[op.prop] : undefined;
        const was = Object.hasOwn(props, op.prop) ? props[op.prop] : schema?.default;
        if (hasValue(was) !== hasValue(schema?.default))
          return `${op.type} would ${hasValue(was) ? 'empty' : 'fill'} "${op.prop}", whose text also decides what else ${label} shows: more than the selected part. Change its words instead, or ask the user first.`;
      }
      return null;
    }
    case 'instance.setProp': {
      // The engine treats an empty item ID as none: the whole list.
      if (!op.itemId) {
        if (!whole(op.prop)) return beyond;
        // A code part's text whose presence also decides what shows outside it may change, but not come or go.
        if (!def.tree && part.texts?.keep?.includes(op.prop) && !op.field) {
          const props = (sel.inst.props ?? {}) as Record<string, unknown>;
          const schema = Object.hasOwn(def.properties, op.prop) ? def.properties[op.prop] : undefined;
          const was = Object.hasOwn(props, op.prop) ? props[op.prop] : schema?.default;
          // Judged as the engine will save it (text given as a number, rich text of only spaces); one it refuses is its to refuse.
          let next: unknown;
          try {
            next = schema ? normalizeProp(schema, op.value, state, op.prop, was) : op.value;
          } catch {
            return null;
          }
          if (hasValue(was) !== hasValue(next))
            return `${op.type} would ${hasValue(was) ? 'empty' : 'fill'} "${op.prop}", whose text also decides what else ${label} shows: more than the selected part. Change its words instead, or ask the user first.`;
        }
        return null;
      }
      if (whole(op.prop)) return null;
      const fields = reach.itemFields.get(op.prop);
      if (!fields) return beyond;
      if (part.itemId !== undefined && op.itemId !== part.itemId)
        return `${op.type} changes an item of ${label} other than the selected one.`;
      const sent = op.field
        ? [op.field]
        : op.value && typeof op.value === 'object' && !Array.isArray(op.value)
          ? Object.keys(op.value)
          : [];
      return sent.every((f) => fields.has(f)) ? null : `${op.type} changes fields of the item that the selected part does not show.`;
    }
    case 'instance.listInsert':
    case 'instance.listRemove':
    case 'instance.listMove':
    case 'instance.editTable':
      return whole(op.prop) ? null : beyond;
    default:
      return beyond;
  }
}

/** Content placed in the slots a selected part renders, in the owner's tree: it is inside the part. */
function slotContent(state: ProjectState, owner: OwnerRef, sel: NonNullable<ReturnType<typeof selectedPart>>): Set<string> {
  const out = new Set<string>();
  // A slot inside a repeated part shows the same content in every item: not one selected item's.
  if (!sel.reach.slots.size || (sel.part.itemId !== undefined && sel.reach.repeated)) return out;
  const tree = getTree(state, owner);
  for (const name of sel.reach.slots)
    for (const child of sel.inst.slots?.[name] ?? []) for (const id of subtreeIds(tree, child)) out.add(id);
  return out;
}

/** Whether a destination is inside a selected part: content in a slot it renders, or that slot of the placement itself. */
function inPartSlot(
  parentId: string | null | undefined,
  slot: string | undefined,
  sel: NonNullable<ReturnType<typeof selectedPart>>,
  placed: Set<string>
): boolean {
  // A slot inside a repeated part shows the same content in every item: not one selected item's.
  if (!parentId || (sel.part.itemId !== undefined && sel.reach.repeated)) return false;
  if (parentId === sel.inst.id) return slot !== undefined && sel.reach.slots.has(slot);
  return placed.has(parentId);
}

/** Content fields the engine writes to a property's default when they are bound in a definition (see nodeSetContent). */
const BOUND_FIELDS = new Set(['text', 'image', 'link', 'label', 'icon', 'iconPosition', 'action', 'ariaLabel', 'tag']);

/** Whether an edit inside a definition writes a property's default, which every placement without its own value shows. */
function writesDefault(state: ProjectState, op: EditOperation): string | null {
  if (op.type !== 'node.setContent' || op.owner.kind !== 'component' || !BOUND_FIELDS.has(op.field)) return null;
  let node: GraphNode | undefined;
  try {
    node = getTree(state, op.owner).nodes[op.nodeId];
  } catch {
    return null;
  }
  const current = node ? (node as unknown as Record<string, unknown>)[op.field] : undefined;
  return isBinding(current) && '$prop' in current
    ? `node.setContent changes the default of the "${current.$prop}" property, which every placement of this component without its own value shows.`
    : null;
}

/** Whether a run may change a component's own contract (its properties, parts, variants, slots and bindings). These
 *  are visual edits to a managed component, never code, so they do not depend on Developer mode. A page's run never
 *  may: a component's contract shows on every page it is placed on. */
export function canEditContracts(authority: Authority): boolean {
  if (authority.kind === 'page' || authority.kind === 'entry' || authority.kind === 'template') return false;
  return authority.kind !== 'selection' || authority.owner.kind === 'component';
}

/**
 * How far each operation reaches, for a run limited to a selection:
 * - node: changes one node, which must be inside the selection.
 * - insert / copy: adds content, whose destination must be inside the selection.
 * - definition: adds to the contract of the component being edited, when the selection is inside it.
 * - wider: changes pages, site styles, shared definitions or assets, so it needs the user's approval.
 * Typed over every operation, so a new operation does not compile until it is classified here.
 */
export type OpReach = 'node' | 'insert' | 'copy' | 'definition' | 'wider';

export const OP_REACH: Record<OperationType, OpReach> = {
  'page.create': 'wider',
  'page.update': 'wider',
  'page.duplicate': 'wider',
  'page.reorder': 'wider',
  'page.remove': 'wider',
  'page.setHeaderMenu': 'wider',
  'page.setHome': 'wider',
  'redirect.add': 'wider',
  'redirect.update': 'wider',
  'redirect.remove': 'wider',
  // A language's own header or footer: what every page in that language shows.
  'shell.localize': 'wider',
  'shell.unlocalize': 'wider',
  'node.insert': 'insert',
  'pattern.insert': 'insert',
  'node.remove': 'node',
  // One node, whose content takes its place in the same list: checkOne keeps the selection itself from it.
  'node.removeKeepContent': 'node',
  'node.move': 'node',
  // Several siblings of one list at once; checkOne and checkComponentAuthority check each one.
  'node.wrap': 'node',
  'node.unwrap': 'node',
  'node.duplicate': 'node',
  'node.copy': 'copy',
  // The editor's own clipboard; the session refuses it from an AI run.
  'node.paste': 'wider',
  'node.rename': 'node',
  // The editor's own; the session refuses it from an AI run.
  'node.setLocked': 'wider',
  'node.setStyle': 'node',
  'node.resetStyles': 'node',
  'node.setStylePresets': 'node',
  'node.setHoverPreset': 'node',
  'node.setScrollMotion': 'node',
  'node.setContent': 'node',
  'node.setBinding': 'node',
  'node.setStateAction': 'node',
  'instance.setProp': 'node',
  'instance.resetProp': 'node',
  // One placement's list, or one loop: the node's own, reading the collection without changing it.
  'instance.setListSource': 'node',
  'instance.setChoiceSource': 'node',
  'node.setRepeatSource': 'node',
  'instance.listInsert': 'node',
  'instance.listRemove': 'node',
  'instance.listMove': 'node',
  'instance.editTable': 'node',
  'instance.setVariant': 'node',
  // The placement changes design where it is; the components themselves stay as they are.
  'instance.swapComponent': 'node',
  'token.set': 'wider',
  'token.setColorScheme': 'wider',
  'token.setMotion': 'wider',
  'token.setFontDisplay': 'wider',
  'token.setElementDefault': 'wider',
  'token.resetAll': 'wider',
  'token.create': 'wider',
  'token.rename': 'wider',
  'token.remove': 'wider',
  'token.replace': 'wider',
  'token.applyPreset': 'wider',
  'token.applyColorScheme': 'wider',
  // A preset restyles every element linked to it, wherever they are.
  'stylePreset.create': 'wider',
  'stylePreset.setStyle': 'wider',
  'stylePreset.rename': 'wider',
  'stylePreset.remove': 'wider',
  'site.update': 'wider',
  'brief.update': 'wider',
  'handover.update': 'wider',
  'health.setRule': 'wider',
  'wordpressMigration.record': 'wider',
  'wordpressMigration.manage': 'wider',
  'wordpressMigration.resolve': 'wider',
  'task.add': 'wider',
  'task.update': 'wider',
  'task.setDone': 'wider',
  'task.move': 'wider',
  'task.remove': 'wider',
  'task.clearCompleted': 'wider',
  'author.create': 'wider',
  'author.update': 'wider',
  'author.remove': 'wider',
  'storefront.customize': 'wider',
  'component.create': 'wider',
  // A rebuild moves every placement to the new contract.
  'component.upsert': 'wider',
  'component.createFromNode': 'wider',
  'component.makeUnique': 'node',
  // Only the placement's own page changes: the component and its other placements stay as they are.
  'component.detachInstance': 'node',
  'component.duplicate': 'wider',
  'component.rename': 'wider',
  'component.setInsertAs': 'wider',
  'component.fork': 'wider',
  'component.convertToCode': 'node',
  'component.createCode': 'wider',
  'component.updateSource': 'wider',
  'component.remove': 'wider',
  'component.import': 'wider',
  'component.setPropSchema': 'definition',
  'component.removePropSchema': 'wider',
  // The order every placement's Content lists the properties in.
  'component.orderProperties': 'wider',
  // A new default changes every placement without a value of its own.
  'component.setPropDefault': 'wider',
  'component.setPart': 'definition',
  'component.removePart': 'wider',
  // A new control, or other bounds, is offered on every placement.
  'component.setPartVariable': 'wider',
  'component.removePartVariable': 'wider',
  'component.setVariant': 'definition',
  'component.removeVariant': 'wider',
  'component.setSlot': 'definition',
  'component.removeSlot': 'wider',
  // Its content can move into every placement.
  'component.containerToSlot': 'wider',
  'component.setState': 'definition',
  'component.removeState': 'wider',
  'theme.apply': 'wider',
  'theme.applyVariation': 'wider',
  'theme.refresh': 'wider',
  'asset.add': 'wider',
  'asset.update': 'wider',
  'asset.remove': 'wider',
  'asset.replace': 'wider',
  'asset.relink': 'wider',
  'asset.edit': 'wider',
  'asset.convert': 'wider',
  'asset.fillAlt': 'wider',
  // Collections are the editor's only, for now: the session refuses them from an AI run.
  'collection.create': 'wider',
  'collection.update': 'wider',
  'collection.remove': 'wider',
  'collection.createTerm': 'wider',
  'collection.renameTerm': 'wider',
  'collection.removeTerm': 'wider',
  'entry.create': 'wider',
  'entry.update': 'wider',
  'entry.reorder': 'wider',
  'entry.remove': 'wider',
  // External sources are the editor's only: the session refuses them from an AI run.
  'source.upsert': 'wider',
  'source.remove': 'wider',
  // So is the Shopify connection (#3218): the session refuses it from an AI run, apart from the one change a Shopify
  // tool's grant allows (#3222), which a whole-site run alone is offered. A bind tool's remap of what one placement
  // shows is judged by a page or a selection as the property write it amounts to (remapAsSetProp, #3604).
  'shopify.connect': 'wider',
  'shopify.disconnect': 'wider',
  'shopify.remapBinding': 'wider'
};

/**
 * Whether a contract edit stays within a selection inside that component. Only additions qualify: changing
 * or removing an existing property, part, variant or slot affects content outside the selected element.
 */
function definitionOpAllowed(
  state: ProjectState,
  op: EditOperation,
  authority: Extract<Authority, { kind: 'selection' }>,
  allowed: Set<string>
): boolean {
  if (authority.owner.kind !== 'component') return false;
  const def = state.components[authority.owner.id];
  if (!def) return false;
  switch (op.type) {
    case 'component.setPropSchema':
      return op.definitionId === def.id && !Object.hasOwn(def.properties, op.prop);
    case 'component.setPart':
      return op.definitionId === def.id && !Object.hasOwn(def.parts, op.partId) && allowed.has(op.nodeId);
    case 'component.setVariant':
      // A first variant adds a new choice to every placement's Inspector, so it is not a local addition.
      return op.definitionId === def.id && !op.makeDefault && addsOptionToExistingAxis(def, op.variant, op.axis, op.axisLabel, op.prop);
    case 'component.setSlot':
      return op.definitionId === def.id && !Object.hasOwn(def.slots ?? {}, op.slot);
    default:
      return false;
  }
}

/** A new option on an axis that already exists changes no placement; a new axis gives every placement a new choice. */
function addsOptionToExistingAxis(def: ComponentDefinition, option: string, axis?: string, axisLabel?: string, prop?: string): boolean {
  const axes = Object.keys(def.variantAxes ?? {});
  const id = axis ?? (axes.length === 1 ? axes[0] : undefined);
  const target = id !== undefined && Object.hasOwn(def.variantAxes ?? {}, id) ? def.variantAxes![id] : undefined;
  // Renaming the axis shows in every placement's Inspector; moving a code axis to another prop changes what every
  // placement passes.
  if (axisLabel !== undefined && axisLabel.trim() !== target?.label) return false;
  if (prop !== undefined && prop !== target?.prop) return false;
  return !!target && !Object.hasOwn(target.options, option);
}

/**
 * Contract edits a run on a component's whole design may make to that component. Changing or removing an existing
 * property, default, part, variant or slot is what editing a component everywhere is for; the engine still
 * validates each one.
 */
const CONTRACT_EDITS = new Set<OperationType>([
  'component.setPropSchema',
  'component.removePropSchema',
  'component.setPropDefault',
  'component.setPart',
  'component.removePart',
  'component.setVariant',
  'component.removeVariant',
  'component.setSlot',
  'component.removeSlot',
  'component.containerToSlot',
  'component.setState',
  'component.removeState',
  // The order its properties are listed in, and its placement role (#1980).
  'component.orderProperties',
  'component.setInsertAs'
]);

/** What changes a code component's own design: its source, and the layout controls its stylesheet reads. */
const CODE_DESIGN_EDITS = new Set<OperationType>(['component.updateSource', 'component.setPartVariable', 'component.removePartVariable']);

/** Which operations can have a valid target in a selection or an open design. A fork naming just
 * the selected placements and a whole design's contract are narrower than OP_REACH's default.
 * checkOne and checkComponentAuthority still check the actual placements, nodes and fields. */
export function fitsEditTarget(type: OperationType, target: 'selection' | 'part' | 'design' | 'design-node'): boolean {
  if (type === 'component.fork' || type === 'component.makeUnique' || type === 'component.convertToCode') return target === 'selection';
  if (CONTRACT_EDITS.has(type))
    return target === 'design' || (target === 'design-node' && OP_REACH[type] === 'definition' && type !== 'component.setState');
  return OP_REACH[type] !== 'wider';
}

/** Returns null when every operation stays within one component's own design, otherwise a reason. */
function checkComponentAuthority(
  state: ProjectState,
  ops: EditOperation[],
  authority: Extract<Authority, { kind: 'component' }>
): string | null {
  const def = state.components[authority.definitionId];
  // A code component's design is its source and the layout controls that source reads (#6333): a patch to it, or one of
  // them, is a change to that component alone, and nothing else is (#1410: Chat edits one open in Component Studio).
  if (def?.kind === 'code') {
    const other = ops.find((op) => !(CODE_DESIGN_EDITS.has(op.type) && (op as { definitionId?: string }).definitionId === def.id));
    return other ? `${other.type} changes something outside ${authority.label}: only its source and its layout controls can change.` : null;
  }
  if (!def?.tree) return `${authority.label} is no longer in the site.`;
  const nodes = def.tree.nodes;
  // The first top-level node is the component's own root: placements' classes and variants style it, so it stays
  // first. The engine keeps anything else from joining it at the top level (a design from an older version may still
  // have other top-level nodes after it).
  const root = def.tree.rootIds[0];
  const beforeRoot = (parentId: string | null | undefined, index: number | undefined) => !parentId && !!root && index === 0;
  // A design from an older version without its one root is put right by a container that goes first and holds the
  // others, the old first root included (see the engine's `settledRoot`).
  const unsettled = !settledRoot(def.tree);
  const insideRoot = new Set(root ? subtreeIds(def.tree, root) : []);
  const repair = (op: EditOperation) =>
    unsettled &&
    ((op.type === 'node.insert' && !op.parentId && !!op.primitive && ['container', 'stack', 'row', 'grid'].includes(op.primitive)) ||
      (op.type === 'node.move' && op.nodeId === root && !!op.parentId && !insideRoot.has(op.parentId)));
  const rootFirst = `The first top-level node of ${authority.label} is its root, which every placement and variant styles: keep it first, and put new content inside it.`;
  const mine = (o: OwnerRef) => o.kind === 'component' && o.id === def.id;
  /** A node of the design, or its top level (null). */
  const inside = (id: string | null | undefined) => !id || Object.hasOwn(nodes, id);
  const outside = (op: EditOperation) => `${op.type} changes something outside ${authority.label}.`;
  for (const op of ops) {
    if (CONTRACT_EDITS.has(op.type)) {
      if ((op as { definitionId?: string }).definitionId !== def.id) return outside(op);
      // Removing a slot removes its placeholder too, which may be the root.
      const first = root ? nodes[root] : undefined;
      if (op.type === 'component.removeSlot' && first?.kind === 'slot' && first.slot === op.slot)
        return `component.removeSlot: ${rootFirst}`;
      continue;
    }
    // Both add a new component to the site, for one placement inside the design.
    if (op.type === 'component.makeUnique' || op.type === 'component.convertToCode')
      return `${op.type} adds a new component to the site, which changes more than ${authority.label}.`;
    // Siblings wrapped or ungrouped where they are: each one in the design, and never its root.
    if (op.type === 'node.wrap' || op.type === 'node.unwrap') {
      if (!mine(op.owner) || !op.nodeIds.every((id) => Object.hasOwn(nodes, id))) return outside(op);
      if (root && op.nodeIds.includes(root)) return `${op.type}: ${rootFirst}`;
      continue;
    }
    switch (OP_REACH[op.type] ?? 'wider') {
      case 'node': {
        const o = op as unknown as { owner: OwnerRef; nodeId: string; parentId?: string | null; index?: number };
        if (!mine(o.owner) || !Object.hasOwn(nodes, o.nodeId)) return outside(op);
        if (op.type === 'node.move' && !inside(o.parentId)) return `node.move would move content outside ${authority.label}.`;
        if (
          op.type === 'node.move' &&
          !repair(op) &&
          (o.nodeId === root ? !(!o.parentId && o.index === 0) : beforeRoot(o.parentId, o.index))
        )
          return `node.move: ${rootFirst}`;
        if ((op.type === 'node.remove' || op.type === 'node.removeKeepContent') && o.nodeId === root) return `${op.type}: ${rootFirst}`;
        break;
      }
      case 'insert': {
        const o = op as Extract<EditOperation, { type: 'node.insert' }>;
        if (!mine(o.owner) || !inside(o.parentId)) return `node.insert adds content outside ${authority.label}.`;
        if (!repair(op) && beforeRoot(o.parentId, o.index)) return `node.insert: ${rootFirst}`;
        break;
      }
      case 'copy': {
        // The source is only read, so it may be anywhere; the copy must land in the design.
        const o = op as Extract<EditOperation, { type: 'node.copy' }>;
        if (!mine(o.toOwner) || !inside(o.parentId)) return `node.copy adds content outside ${authority.label}.`;
        if (beforeRoot(o.parentId, o.index)) return `node.copy: ${rootFirst}`;
        break;
      }
      default:
        return `${op.type} changes more than ${authority.label}.`;
    }
  }
  return null;
}

/** Settings of a page that are its own. A new route moves the pages inside it and keeps the old address working
 *  site-wide, and a translation joins or leaves another page's group, so neither is the page's alone. */
const PAGE_SETTINGS = new Set([
  'title',
  'navLabel',
  'seoTitle',
  'description',
  'socialTitle',
  'socialDescription',
  'noindex',
  'nofollow',
  'searchHidden',
  'draft',
  'language',
  'showHeader',
  'showFooter',
  'preferStaticHtml',
  'socialImage',
  'canonical',
  'updatedAt',
  'structuredData'
]);

/** What a page's run may also do, granted by the tool call that sends the batch: never by the model. */
export interface AuthorityGrants {
  /** The menu links to the page that the page tool compiled, because the call asked for them (addToHeaderNav,
   *  addToFooterNav). Only these exact insertions reach the shared header and footer. */
  navigation?: EditOperation[];
  /** The one post (and the categories it is filed under) the post tool's call writes: the project refuses every other
   *  collection change from a run (see shared/collection-grant). */
  collectionWrite?: CollectionWriteGrant;
  /** The one installed theme component the theme update tool's call updates (see agent/theme-update.ts). */
  themeRefresh?: string;
  /** The one source mapping or converter the source tool's call tested (see agent/source-tools.ts): the project
   *  refuses every other source change from a run. */
  sourceWrite?: SourceWriteGrant;
  /** The one source's settings connect_external_source tested (#1964), once the author allowed where they are read. */
  sourceConnect?: SourceConnectGrant;
  /** The one source remove_external_source removes (#1964), as it read it. */
  sourceRemove?: SourceRemoveGrant;
  /** The one brief field update_project_brief composed (see agent/brief-tools.ts): the project refuses every other
   *  brief change from a run. */
  briefWrite?: BriefWriteGrant;
  /** The to-do list changes update_project_tasks composed (see agent/task-tools.ts): the project refuses every other
   *  task change from a run. */
  taskWrite?: TaskWriteGrant;
  /** The one change a Shopify tool composed (#3222, agent/shopify-tools.ts), once the store was tested or read. */
  shopifyWrite?: ShopifyWriteGrant;
  /** The changes to the site's author directory an author tool or replace_site_text composed (#4332): the project
   *  refuses every other author change from a run (shared/authors authorWriteRefusal). */
  authorWrite?: AuthorWriteGrant;
}

/**
 * Whether a theme update the update tool asked for stays within what a page or a selection may change. An update
 * changes how every placement of the component shows, so it is theirs only when every placement is: on the page, or
 * inside the selected element (a selected shared header, say). Anything else (a raw or bulk update, or a component
 * placed elsewhere too) needs the user to approve a wider change.
 */
function themeRefreshWithin(
  state: ProjectState,
  op: Extract<EditOperation, { type: 'theme.refresh' }>,
  grants: AuthorityGrants,
  label: string,
  inside: (owner: OwnerRef, nodeId: string) => boolean
): string | null {
  // A newer release of the site's theme restyles every page (#5353): only a whole-site run takes it.
  if (op.release)
    return `Updating the site to a newer release of its theme changes every page, which is more than ${label}: ask the user to approve a wider change first.`;
  const id = op.definitionIds?.length === 1 ? op.definitionIds[0] : undefined;
  if (!id || id !== grants.themeRefresh) return `theme.refresh changes more than ${label}.`;
  const name = Object.hasOwn(state.components, id) ? state.components[id].name : id;
  const placed = instancesOf(state, id);
  if (!placed.length || !placed.every((p) => inside(p.owner, p.node.id)))
    return `Updating "${name}" changes every placement of it, and some are outside ${label}: ask the user to approve a wider change first.`;
  return null;
}

const sameOp = (a: EditOperation, b: EditOperation) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * One operation of a run limited to a collection layout: it changes a node of that layout, or adds one to it. A
 * component placed there is installed as on a page; nothing else reaches beyond the layout.
 */
function checkLayoutOne(state: ProjectState, op: EditOperation, authority: Extract<Authority, { kind: 'template' }>): string | null {
  const { label, owner } = authority;
  if (!liveLayout(state, owner)) return `${label[0].toUpperCase()}${label.slice(1)} is no longer in the site.`;
  const mine = (o: OwnerRef | undefined) => o?.kind === owner.kind && o.id === owner.id;
  // A new component made from a placement, or its code, is one every page could place.
  if (op.type === 'component.makeUnique' || op.type === 'component.convertToCode')
    return `${op.type} adds a new component to the site, which changes more than ${label}.`;
  switch (OP_REACH[op.type] ?? 'wider') {
    case 'node':
      return mine((op as { owner?: OwnerRef }).owner) ? null : `${op.type} changes something outside ${label}.`;
    case 'insert':
      return mine((op as Extract<EditOperation, { type: 'node.insert' }>).owner) ? null : `node.insert adds content outside ${label}.`;
    default:
      return `${op.type} changes more than ${label}.`;
  }
}

/**
 * A Shopify bind tool's change of what a placement shows (#3604), as the property write it amounts to: a placement's own
 * property, or one field of an item of its list, on a page or in the shell. A page or a selection judges it as that
 * write, so a run limited to either may choose again what one of its own placements shows. Null for any other place
 * (a component's starting value, a collection layout, a deeper path): that reaches every placement, so it stays wider.
 */
function remapAsSetProp(
  state: ProjectState,
  op: Extract<EditOperation, { type: 'shopify.remapBinding' }>,
  grants: AuthorityGrants
): EditOperation | null {
  // Only a bind tool's own change, whose grant the session checks again: never a remap the model wrote itself.
  if (grants.shopifyWrite?.kind !== 'bind') return null;
  const p = op.place as ValuePlace | undefined;
  if (
    !p ||
    typeof p !== 'object' ||
    !Array.isArray(p.path) ||
    'definitionId' in p ||
    !p.owner ||
    (p.owner.kind !== 'page' && p.owner.kind !== 'shell') ||
    p.path[0] !== 'props' ||
    typeof p.path[1] !== 'string'
  )
    return null;
  const prop = p.path[1];
  if (p.path.length === 2) return { type: 'instance.setProp', owner: p.owner, nodeId: p.nodeId, prop, value: op.to } as EditOperation;
  if (p.path.length !== 4 || typeof p.path[2] !== 'number' || typeof p.path[3] !== 'string') return null;
  let node: GraphNode | undefined;
  try {
    const nodes = getTree(state, p.owner).nodes;
    node = Object.hasOwn(nodes, p.nodeId) ? nodes[p.nodeId] : undefined;
  } catch {
    return null;
  }
  const list = node?.kind === 'instance' && Object.hasOwn(node.props, prop) ? node.props[prop] : undefined;
  const item = Array.isArray(list) ? (list[p.path[2]] as { id?: unknown } | null | undefined) : undefined;
  return typeof item?.id === 'string' && item.id
    ? ({
        type: 'instance.setProp',
        owner: p.owner,
        nodeId: p.nodeId,
        prop,
        itemId: item.id,
        field: p.path[3],
        value: op.to
      } as EditOperation)
    : null;
}

function checkPageOne(
  state: ProjectState,
  op: EditOperation,
  authority: Extract<Authority, { kind: 'page' }>,
  grants: AuthorityGrants
): string | null {
  const { label } = authority;
  if (!Object.hasOwn(state.pages, authority.pageId)) return `${label[0].toUpperCase()}${label.slice(1)} is no longer in the site.`;
  const mine = (o: OwnerRef | undefined) => o?.kind === 'page' && o.id === authority.pageId;
  const outside = `${op.type} changes something outside ${label}.`;
  switch (op.type) {
    case 'page.update': {
      if (op.pageId !== authority.pageId) return `page.update changes another page, not ${label}.`;
      const wider = Object.keys(op).filter((k) => k !== 'type' && k !== 'pageId' && !PAGE_SETTINGS.has(k));
      if (wider.length) return `page.update ${wider.join(' and ')} changes more than ${label}: it reaches other pages.`;
      // A draft published takes over an old address the site keeps working at its route, which is the site's (#1363).
      const page = state.pages[authority.pageId];
      const kept: unknown[] = [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), ...keptPublishedAddresses(state)];
      const at = (r: unknown) =>
        typeof (r as { from?: unknown })?.from === 'string' && (r as { from: string }).from.toLowerCase() === page.route.toLowerCase();
      if (op.draft === false && page.draft === true && kept.some(at))
        return `page.update draft publishes ${label} at ${page.route}, an old address the site keeps sending visitors on from, which changes more than ${label}.`;
      return null;
    }
    // Each adds a new component to the site, which every page can then place.
    case 'component.makeUnique':
    case 'component.convertToCode':
    case 'component.fork':
      return `${op.type} adds a new component to the site, which changes more than ${label}.`;
    case 'instance.listInsert':
      // A menu link to this page, added because the page tool was asked to add it.
      if (op.owner.kind === 'shell' && (grants.navigation ?? []).some((g) => sameOp(g, op))) return null;
      break;
    case 'theme.refresh':
      return themeRefreshWithin(state, op, grants, label, (o) => mine(o));
    case 'shopify.remapBinding': {
      const write = remapAsSetProp(state, op, grants);
      return write ? checkPageOne(state, write, authority, grants) : `${op.type} changes more than ${label}.`;
    }
    default:
      // Every other operation is judged by its reach, below.
      break;
  }
  switch (OP_REACH[op.type] ?? 'wider') {
    case 'node':
      return mine((op as { owner?: OwnerRef }).owner) ? null : outside;
    case 'insert':
      return mine((op as Extract<EditOperation, { type: 'node.insert' }>).owner) ? null : `node.insert adds content outside ${label}.`;
    case 'copy':
      // The source is only read, so it may be anywhere; the copy must land on the page.
      return mine((op as Extract<EditOperation, { type: 'node.copy' }>).toOwner) ? null : `node.copy adds content outside ${label}.`;
    case 'definition':
      // A component's contract shows wherever it is placed, on every page.
      return `${op.type} changes a component's design, which shows on every page it is placed on: more than ${label}.`;
    default:
      return `${op.type} changes more than ${label}.`;
  }
}

/**
 * Returns null when every operation stays within the authority, otherwise a reason. Within a selection or a page, each
 * operation is checked against the project as the operations before it leave it, so a batch cannot bind a field and
 * then write the default it bound, and a section a batch adds can be changed later in it.
 */
export function checkAuthority(
  state: ProjectState,
  ops: EditOperation[],
  authority: Authority,
  grants: AuthorityGrants = {}
): string | null {
  const step = authorityCheck(state, ops, authority, grants);
  return typeof step === 'function' ? walkOperations(state, ops, step) : step;
}

/**
 * `checkAuthority` without its walk: the reason (or null) when no walk is needed to know it, otherwise what to ask of
 * each operation in a walk of the batch (walkChecks).
 */
export function authorityCheck(
  state: ProjectState,
  ops: EditOperation[],
  authority: Authority,
  grants: AuthorityGrants = {}
): string | null | ((draft: ProjectState, op: EditOperation) => string | null) {
  if (authority.kind === 'site') return null;
  // The author's own private notes and to-do list are no part of the website, so no scope limits them (#2272).
  if (privateGrantCovers(ops, grants)) return null;
  const within = scopedAuthorityCheck(state, ops, authority, grants);
  if (typeof within === 'string' || !ops.some(isAnchorEdit)) return within;
  // A changed anchor moves the links to it with it (#6023), wherever they are held, so each is judged on the draft too.
  return (draft, op) =>
    (typeof within === 'function' ? within(draft, op) : null) ?? (isAnchorEdit(op) ? anchorReach(draft, op, authority) : null);
}

const isAnchorEdit = (op: EditOperation): op is Extract<EditOperation, { type: 'node.setContent' }> =>
  op.type === 'node.setContent' && op.field === 'anchor';

/**
 * Why changing an anchor reaches past what an authority may change: the links and redirects that go to its element by
 * the ID it had follow it, from any page, the header or footer, or the site's redirects. A selection holds only what is
 * inside the layers it selected; any other authority, the tree the anchor is in. Null when every one is held there, or
 * when the engine refuses the change anyway.
 */
function anchorReach(
  state: ProjectState,
  op: Extract<EditOperation, { type: 'node.setContent' }>,
  authority: Exclude<Authority, { kind: 'site' }>
): string | null {
  const tree = treeFor(state, op.owner);
  const node = tree?.nodes[op.nodeId];
  if (!tree || !node) return null;
  let followers: AnchorFollowers | null;
  try {
    followers = anchorFollowers(state, op.owner, node.anchor ?? '', String(op.value ?? '').replace(/^#/, ''));
  } catch {
    return null;
  }
  if (!followers) return null;
  // A selected part of a placement holds none of them: the links around it are the placement's.
  const selected =
    authority.kind !== 'selection'
      ? null
      : authority.part
        ? new Set<string>()
        : new Set(selectionRoots(authority).flatMap((id) => (tree.nodes[id] ? subtreeIds(tree, id) : [])));
  const outside = followers.links.filter(
    (u) => u.owner.kind !== op.owner.kind || u.owner.id !== op.owner.id || (selected !== null && !(u.nodeId && selected.has(u.nodeId)))
  );
  if (!outside.length && !followers.redirects.length) return null;
  const n = outside.length + followers.redirects.length;
  return `node.setContent anchor also changes ${named(outside, followers.redirects)}, which go${n === 1 ? 'es' : ''} to it by its anchor: more than ${authority.label}. Leave the anchor as it is.`;
}

function scopedAuthorityCheck(
  state: ProjectState,
  ops: EditOperation[],
  authority: Exclude<Authority, { kind: 'site' }>,
  grants: AuthorityGrants
): string | null | ((draft: ProjectState, op: EditOperation) => string | null) {
  if (authority.kind === 'component') return checkComponentAuthority(state, ops, authority);
  if (authority.kind === 'entry') return checkEntryAuthority(state, ops, authority);
  if (authority.kind === 'template') return (draft, op) => checkLayoutOne(draft, op, authority);
  if (authority.kind === 'page') return (draft, op) => checkPageOne(draft, op, authority, grants);
  return (draft, op) => checkOne(draft, op, authority, grants);
}

/**
 * Whether the batch is exactly the private change a brief or task tool's own call composed and granted: the project
 * brief and the to-do list are the author's working notes, never published, so the run's scope (a page, a selection) has
 * no say over them. The grant comes from the tool, never the model, and the project checks the batch against it again.
 */
function privateGrantCovers(ops: readonly EditOperation[], grants: AuthorityGrants): boolean {
  const brief = grants.briefWrite;
  if (brief && ops.length === 1 && ops[0].type === 'brief.update') {
    const op = ops[0];
    const other = brief.field === 'notes' ? 'description' : 'notes';
    if (op[other] === undefined && op[brief.field] === brief.text) return true;
  }
  return !!grants.taskWrite && taskWriteRefusal(ops, grants.taskWrite) === null;
}

function checkOne(
  state: ProjectState,
  op: EditOperation,
  authority: Extract<Authority, { kind: 'selection' }>,
  grants: AuthorityGrants = {}
): string | null {
  let allowed: Set<string>;
  try {
    const tree = getTree(state, authority.owner);
    // Layers selected together reach each one and what is inside it. One the batch has removed reaches nothing more.
    allowed = new Set(selectionRoots(authority).flatMap((id) => subtreeIds(tree, id)));
  } catch {
    return 'The selected element no longer exists.';
  }
  // Gone since it was selected (or never there): nothing is limited to it, not even an addition to its contract.
  if (!allowed.size) return 'The selected element no longer exists.';
  const sameOwner = (o: OwnerRef) => o.kind === authority.owner.kind && o.id === authority.owner.id;
  // What a selected placement shows from the store, chosen again, is the property write it amounts to (#3604).
  if (op.type === 'shopify.remapBinding') {
    const write = remapAsSetProp(state, op, grants);
    return write ? checkOne(state, write, authority, grants) : `${op.type} changes more than ${authority.label}.`;
  }
  const part = selectedPart(state, authority);
  // A selected part reaches only what that part shows, never the component's design.
  if (op.type === 'theme.refresh')
    return authority.part
      ? `theme.refresh changes the design of the component the selected part is in, which is more than the part.`
      : themeRefreshWithin(state, op, grants, authority.label, (o, id) => sameOwner(o) && allowed.has(id));
  // Inside a component's design, a placement made unique or turned into code adds a new component to the site.
  if (authority.owner.kind === 'component' && (op.type === 'component.makeUnique' || op.type === 'component.convertToCode'))
    return `${op.type} adds a new component to the site, which changes more than ${authority.label}.`;
  if (op.type === 'component.updateSource') return sourceWithin(state, op.definitionId, authority, allowed, sameOwner);
  if (op.type === 'component.fork') return forkWithin(op, authority, allowed, sameOwner);
  // A change inside the design of a component placed only inside the selection (#2833): the copy component.makeUnique
  // makes for the selected placement, say. It is checked as an edit of that design alone.
  const target = designTarget(op);
  if (target?.kind === 'component' && !sameOwner(target) && componentWithin(state, target.id, authority, allowed, sameOwner)) {
    return checkComponentAuthority(state, [op], { kind: 'component', definitionId: target.id, label: state.components[target.id].name });
  }
  // The design of a component placed inside the selection and elsewhere too: the way to change it here alone.
  const placedHere = (p: { owner: OwnerRef; node: { id: string } }) => sameOwner(p.owner) && allowed.has(p.node.id);
  const placed =
    target?.kind === 'component' &&
    !sameOwner(target) &&
    !part &&
    authority.owner.kind !== 'component' &&
    Object.hasOwn(state.components, target.id) &&
    state.components[target.id].tree
      ? instancesOf(state, target.id)
      : [];
  if (target?.kind === 'component' && placed.some(placedHere) && !placed.every(placedHere)) {
    return `${op.type} changes the design of "${state.components[target.id].name}", which is placed outside ${authority.label} too. Give the selected placement a component of its own first (component.makeUnique), then edit that copy.`;
  }
  // Siblings wrapped or ungrouped where they are: every one inside the selection, never the selected element itself (a
  // new container around it, or what it held put beside it, would be outside it), and inside the selected part.
  if (op.type === 'node.wrap' || op.type === 'node.unwrap') {
    if (!sameOwner(op.owner) || !op.nodeIds.every((id) => allowed.has(id)))
      return `${op.type} targets something outside ${authority.label}.`;
    if (selectionRoots(authority).some((id) => op.nodeIds.includes(id)))
      return `${op.type} would change what holds ${authority.label}, which is outside it.`;
    if (part) {
      const placed = slotContent(state, authority.owner, part);
      if (!op.nodeIds.every((id) => placed.has(id))) return `${op.type} changes content of ${authority.label} outside the selected part.`;
    }
    return null;
  }
  // Anything not classified (an operation from a newer document) is treated as the widest reach.
  switch (OP_REACH[op.type] ?? 'wider') {
    case 'node': {
      const o = op as unknown as { owner: OwnerRef; nodeId: string; parentId?: string | null };
      if (!sameOwner(o.owner) || !allowed.has(o.nodeId)) return `${op.type} targets something outside ${authority.label}.`;
      if (op.type === 'node.move' && (!o.parentId || !allowed.has(o.parentId)))
        return `node.move would move content outside ${authority.label}.`;
      // Each of the layers selected together is the selected element itself, for what follows.
      const root = selectionRoots(authority).includes(o.nodeId);
      if (op.type === 'node.move' && root) return `node.move would move ${authority.label} itself.`;
      if (op.type === 'node.duplicate' && root) return `node.duplicate would add a new section outside ${authority.label}.`;
      // What the selected element holds would take its place, beside it: outside it.
      if (op.type === 'node.removeKeepContent' && root) return `node.removeKeepContent would put what ${authority.label} holds outside it.`;
      if (part) {
        if (o.nodeId === authority.nodeId) return outsidePart(state, op, part, authority.label);
        // Content placed in a slot the part renders is inside it, and may move only within such content.
        const placed = slotContent(state, authority.owner, part);
        if (!placed.has(o.nodeId)) return `${op.type} changes content of ${authority.label} outside the selected part.`;
        if (op.type === 'node.move' && !inPartSlot(o.parentId, (op as { slot?: string }).slot, part, placed))
          return `node.move would move content outside the selected part of ${authority.label}.`;
      }
      return writesDefault(state, op);
    }
    case 'insert': {
      const o = op as Extract<EditOperation, { type: 'node.insert' }>;
      if (!sameOwner(o.owner) || !o.parentId || !allowed.has(o.parentId)) return `node.insert adds content outside ${authority.label}.`;
      if (part && !inPartSlot(o.parentId, o.slot, part, slotContent(state, authority.owner, part)))
        return `node.insert adds content outside the selected part of ${authority.label}.`;
      return null;
    }
    case 'copy': {
      // The source is only read, so it may be anywhere; the copy must land inside the selection.
      const o = op as Extract<EditOperation, { type: 'node.copy' }>;
      if (!sameOwner(o.toOwner) || !o.parentId || !allowed.has(o.parentId)) return `node.copy adds content outside ${authority.label}.`;
      if (part && !inPartSlot(o.parentId, (o as { slot?: string }).slot, part, slotContent(state, authority.owner, part)))
        return `node.copy adds content outside the selected part of ${authority.label}.`;
      return null;
    }
    case 'definition':
      // The selected part's component contract is shown in every placement: more than the part.
      if (part) return `${op.type} changes the contract of the component the selected part is in, which is more than the part.`;
      return definitionOpAllowed(state, op, authority, allowed) ? null : `${op.type} changes more than ${authority.label}.`;
    default:
      return `${op.type} changes more than ${authority.label}.`;
  }
}

/**
 * Whether a source change stays inside a selection (spec 13.4). A component's code shows wherever it is placed, so it is
 * the selection's only when every placement is inside the selected element and no other code renders it: the copy
 * component.convertToCode makes of the selected placement, say. A selected part never reaches its component's code,
 * and neither does a selection inside a component's design, where the code would show wherever that design is placed.
 */
function sourceWithin(
  state: ProjectState,
  definitionId: string,
  authority: Extract<Authority, { kind: 'selection' }>,
  allowed: Set<string>,
  sameOwner: (o: OwnerRef) => boolean
): string | null {
  if (authority.part)
    return `component.updateSource changes the code of the component the selected part is in, which is more than the part.`;
  if (authority.owner.kind === 'component')
    return `component.updateSource changes code that shows wherever this design is placed: more than ${authority.label}.`;
  const def = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : undefined;
  if (!def || def.kind !== 'code' || def.owner !== 'project') return `component.updateSource changes more than ${authority.label}.`;
  if (shownOnlyWithin(state, def.id, allowed, sameOwner)) return null;
  return `Changing the source of "${def.name}" changes every placement of it, and it is used outside ${authority.label}. Give the selected placement a component of its own first (component.convertToCode for a managed component, component.makeUnique for code, or component.fork with placements for several inside it), then patch that copy.`;
}

/**
 * Whether a component shows only inside a selection: it is placed there and nowhere else, no code needs it, and no code
 * that loads components by pattern or at run time (and so could render this one without naming its file) shows
 * anywhere outside the selection.
 */
function shownOnlyWithin(state: ProjectState, definitionId: string, allowed: Set<string>, sameOwner: (o: OwnerRef) => boolean): boolean {
  const inside = (id: string) => {
    const placed = instancesOf(state, id);
    return placed.length > 0 && placed.every((p) => sameOwner(p.owner) && allowed.has(p.node.id)) && !dependentsOf(state, id).length;
  };
  const loaders = Object.values(state.components).filter(
    (d) => d.id !== definitionId && d.kind === 'code' && DYNAMIC_IMPORT.test(d.source ?? '')
  );
  const unknown = loaders.some((d) => (instancesOf(state, d.id).length || dependentsOf(state, d.id).length) && !inside(d.id));
  return inside(definitionId) && !unknown;
}

/**
 * Whether a managed component's design is a selection's own to edit (#2833): a project component shown only inside the
 * selected element, as the copy component.makeUnique makes for the selected placement is. A selected part reaches only
 * what that part shows, and a selection inside a component's design reaches no other design.
 */
function componentWithin(
  state: ProjectState,
  definitionId: string,
  authority: Extract<Authority, { kind: 'selection' }>,
  allowed: Set<string>,
  sameOwner: (o: OwnerRef) => boolean
): boolean {
  if (authority.part || authority.owner.kind === 'component') return false;
  const def = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : undefined;
  if (!def?.tree || def.kind === 'code' || def.owner !== 'project') return false;
  return shownOnlyWithin(state, def.id, allowed, sameOwner);
}

/** The tree an operation that changes or adds nodes writes to: where a copy lands, or the tree the node is in. */
function designTarget(op: EditOperation): OwnerRef | null {
  if (op.type === 'node.wrap' || op.type === 'node.unwrap') return op.owner;
  const reach = OP_REACH[op.type];
  if (reach === 'copy') return (op as Extract<EditOperation, { type: 'node.copy' }>).toOwner;
  if (reach === 'node' || reach === 'insert') return (op as { owner?: OwnerRef }).owner ?? null;
  return null;
}

/**
 * Whether a copy of a component stays inside a selection: as component.makeUnique makes one for the selected
 * placement, a fork may move placements inside the selected element to a copy they share, and never one outside
 * it. A selected part reaches neither, and a selection inside a component's design adds no component to the site.
 */
function forkWithin(
  op: Extract<EditOperation, { type: 'component.fork' }>,
  authority: Extract<Authority, { kind: 'selection' }>,
  allowed: Set<string>,
  sameOwner: (o: OwnerRef) => boolean
): string | null {
  if (authority.owner.kind === 'component')
    return `component.fork adds a new component to the site, which changes more than ${authority.label}.`;
  if (authority.part) return 'component.fork gives the component the selected part is in a copy, which is more than the part.';
  if (!op.placements?.length)
    return `component.fork without placements moves every placement of the component to the copy, which changes more than ${authority.label}: list the placements inside it.`;
  if (!op.placements.every((u) => sameOwner(u.owner) && allowed.has(u.nodeId)))
    return `component.fork moves placements outside ${authority.label} to the copy.`;
  return null;
}

/** An import whose target is chosen by a pattern or at run time (developer code may use them; the assistant's may not). */
const DYNAMIC_IMPORT = /import\.meta\.glob|\bimport\s*\(/;

/** What a mutating call asks to change (spec 13.3): the whole site, or one page, component design or element by its ID. */
export interface RequestedScope {
  kind: 'site' | 'page' | 'component' | 'selection';
  targetIds?: string[];
}

/** How an authority is named where a call asks for more than it, or is limited to it. */
export function authorityLabel(authority: Authority): string {
  if (authority.kind === 'site') return 'the whole site';
  if (authority.kind === 'component') return `the ${authority.label} component`;
  return authority.label;
}

/**
 * The authority a call's requested scope names, which must lie within the run's: a scope that reaches further is
 * refused, never narrowed, and the model cannot widen a run by asking. The call is then checked against both, so a
 * narrower scope limits it and never grants what the run's own authority refuses (a page run naming an element of the
 * page still may not convert it to code). A selected part is named by its placement's ID and stays that part.
 */
export function requestedAuthority(
  state: ProjectState,
  requested: RequestedScope,
  run: Authority
): { authority: Authority } | { code: 'INVALID_ARGUMENT' | 'SCOPE_MISMATCH'; message: string; reread?: true } {
  const wider = (what: string) => ({
    code: 'SCOPE_MISMATCH' as const,
    message: `This call asks to change ${what}, which is more than ${authorityLabel(run)}.`
  });
  if (requested.kind === 'site') return run.kind === 'site' ? { authority: run } : wider('the whole site');
  const ids = requested.targetIds ?? [];
  // Layers selected together (#2064): a call may name several of them, or all, and is limited to those it names.
  if (requested.kind === 'selection' && run.kind === 'selection' && run.others?.length && ids.length > 1) {
    const roots = selectionRoots(run);
    if (!ids.every((id) => typeof id === 'string' && roots.includes(id)) || new Set(ids).size !== ids.length)
      return {
        code: 'INVALID_ARGUMENT',
        message: `scope.targetIds: a selection scope names one node ID, or several of the layers selected together (${roots.join(', ')}).`
      };
    const [first, ...rest] = ids;
    return { authority: { kind: 'selection', owner: run.owner, nodeId: first, label: run.label, others: rest } };
  }
  if (ids.length !== 1 || typeof ids[0] !== 'string' || !ids[0].trim())
    return {
      code: 'INVALID_ARGUMENT',
      message: `scope.targetIds: a ${requested.kind} scope names exactly one ${requested.kind === 'page' ? 'page ID' : requested.kind === 'component' ? 'definitionId' : 'node ID'}.`
    };
  const id = ids[0];
  if (requested.kind === 'page') {
    const route = normalizeRoute(id.trim());
    const pageId = Object.hasOwn(state.pages, id) ? id : Object.values(state.pages).find((p) => p?.route === route)?.id;
    if (!pageId) return { code: 'SCOPE_MISMATCH', reread: true, message: `scope names the page "${id}", which is not in the site.` };
    const label = pageLabel(state.pages[pageId].title);
    if (run.kind === 'site') return { authority: { kind: 'page', pageId, label } };
    return run.kind === 'page' && run.pageId === pageId ? { authority: run } : wider(label);
  }
  if (requested.kind === 'component') {
    if (!Object.hasOwn(state.components, id))
      return { code: 'SCOPE_MISMATCH', reread: true, message: `scope names the component "${id}", which is not in the site.` };
    const label = state.components[id].name;
    if (run.kind === 'site') return { authority: { kind: 'component', definitionId: id, label } };
    return run.kind === 'component' && run.definitionId === id ? { authority: run } : wider(`the ${label} component`);
  }
  // An element: found in the tree the run is limited to, or anywhere in the site for a run that may change it all.
  // The selected element itself; one of several selected together is that one alone, never the rest with it.
  if (run.kind === 'selection' && run.nodeId === id && !run.others?.length) return { authority: run };
  const owners: OwnerRef[] =
    run.kind === 'site'
      ? allTrees(state).flatMap((t) => (Object.hasOwn(t.tree.nodes, id) ? [t.owner] : []))
      : run.kind === 'selection'
        ? [run.owner]
        : run.kind === 'page'
          ? [{ kind: 'page', id: run.pageId }]
          : run.kind === 'component'
            ? [{ kind: 'component', id: run.definitionId }]
            : run.kind === 'template'
              ? [run.owner]
              : [];
  const found = owners.filter((o) => {
    try {
      return Object.hasOwn(getTree(state, o).nodes, id);
    } catch {
      return false;
    }
  });
  if (found.length > 1)
    return {
      code: 'SCOPE_MISMATCH',
      reread: true,
      message: `scope names the element "${id}", which is in more than one place in the site. Name the page or component instead.`
    };
  if (!found.length) {
    // Not where the run may change things: elsewhere in the site, or a wrong ID.
    const anywhere = run.kind !== 'site' && allTrees(state).some((t) => Object.hasOwn(t.tree.nodes, id));
    return anywhere
      ? wider(`the element "${id}"`)
      : { code: 'SCOPE_MISMATCH', reread: true, message: `scope names the element "${id}", which is not in the site.` };
  }
  const owner = found[0];
  const node = getTree(state, owner).nodes[id];
  const label = `the ${displayName(state, node)} element`;
  // Inside a selection: an element in it. A part is named by its placement, or by content placed in a slot it renders.
  if (run.kind === 'selection') {
    const part = run.part ? selectedPart(state, run) : null;
    const tree = getTree(state, run.owner);
    const inside = run.part
      ? !!part && slotContent(state, run.owner, part).has(id)
      : selectionRoots(run).some((root) => subtreeIds(tree, root).includes(id));
    if (!inside) return wider(label);
  }
  return { authority: { kind: 'selection', owner, nodeId: id, label } };
}

/**
 * Returns null when every operation changes only the one post: its own words and details, filed under categories it
 * may already be filed under. A new category is refused: the engine may move a feed on a page onto another term so it
 * goes on listing what it did, which reaches beyond the post.
 */
function checkEntryAuthority(state: ProjectState, ops: EditOperation[], authority: Extract<Authority, { kind: 'entry' }>): string | null {
  const label = authority.label;
  if (!liveEntry(state, authority.collectionId, authority.entryId))
    return `${label[0].toUpperCase()}${label.slice(1)} is no longer in the site.`;
  const pinnedNoun = entryNounLower(state.collections[authority.collectionId]);
  for (const op of ops) {
    if (op.type === 'collection.createTerm')
      return `Adding the ${op.taxonomyId === 'categories' ? 'category' : op.taxonomyId === 'tags' ? 'tag' : 'term'} “${op.label}” changes the ${op.taxonomyId === 'categories' ? 'categories' : 'terms'} every entry of the collection can be filed under: more than ${label}.`;
    if (op.type === 'entry.create') {
      const target = Object.hasOwn(state.collections ?? {}, op.collectionId) ? state.collections[op.collectionId] : undefined;
      const targetNoun = target ? entryNounLower(target) : op.collectionId === POSTS_COLLECTION_ID ? 'post' : 'entry';
      return `Creating a new ${targetNoun} changes more than ${label}.`;
    }
    if (op.type !== 'entry.update' || op.collectionId !== authority.collectionId || op.entryId !== authority.entryId)
      return `${op.type} changes something outside ${label}.`;
    // A new address keeps the old one working site-wide: the entry tool sends one only once the request is widened.
    if (op.slug !== undefined) return `A new address for ${label} changes the site's addresses: more than the ${pinnedNoun}.`;
    // Linking a translation writes to the other version too.
    if (op.linkTranslationTo !== undefined)
      return `Linking ${label} to its translation changes the other version too: more than the ${pinnedNoun}.`;
  }
  return null;
}

// Says what yes allows, as the note above the choices does: the whole site.
export const WIDEN_YES = 'Yes, allow changes across the whole site';
export const WIDEN_NO = 'No, only change the selection';

/**
 * A page the scope question offers alone (#2611): by ID, with the choice that allows it and how a run's limit names it.
 * `current`: the page the selection the run is limited to is on (#2904), rather than another page the request names.
 */
export interface SinglePageChoice {
  pageId: string;
  label: string;
  choice: string;
  current?: boolean;
}

const escapeRegExp = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** An external link, whose path names no page of this site. */
const EXTERNAL_URL = /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s<>()]+/giu;
/** An address as written in a request: from a slash that does not continue a word, an address or a link. */
const ADDRESS = /(?<![\p{L}\p{N}\p{M}_/.=?&#-])\/[\p{L}\p{N}\p{M}_%/-]*/gu;
/** Words between a creating verb and “page” that place something on a page rather than make one. */
const ON_A_PAGE = /\b(?:to|on|onto|in|into|inside|within|at|from|for)\b/iu;
/**
 * A request that reaches beyond any one existing page (#2905): it makes a page (“Create an Appeal page”, “a new page”,
 * “its own page”), changes the navigation, the shared header or footer or the whole site, or names several pages.
 */
function beyondOnePage(text: string): boolean {
  // Each action on its own: “Add a map to Contact and create an Appeal page” still makes a page. “The” page is one
  // that is there already.
  for (const clause of text.split(/[.;!?\n,]|\b(?:and|then|also)\b/iu)) {
    for (const m of clause.matchAll(/\b(?:create|add|make|build|set\s+up|start|publish|draft)\b(?!\s+the\b)(.{0,80}?)\bpages?\b/giu)) {
      if (!ON_A_PAGE.test(m[1])) return true;
    }
  }
  return [
    /\bnew\s+pages?\b/iu,
    /\b(?:its|their)\s+own\s+pages?\b/iu,
    /\b(?:navigation|nav|navbar|site[\s-]?wide|every\s+page|all\s+(?:the\s+)?pages|whole\s+site|entire\s+site|across\s+the\s+site)\b/iu,
    /\b(?:main|site|top|navigation|header|footer)\s+menu\b/iu,
    /\bshared\s+(?:header|footer)\b/iu,
    /\b(?:in|to|into|from|on)\s+the\s+(?:site['’]?s?\s+)?(?:header|footer)\b/iu,
    /\bthe\s+(?:site['’]?s?\s+|shared\s+|main\s+)?(?:footer|menu)\b/iu,
    /\b(?:both|these|those|several|other|multiple)\s+pages\b/iu,
    /(?:\band\b|&)\s*[^.;!?\n]{1,40}?\s+pages\b/iu
  ].some((re) => re.test(text));
}

/**
 * Whether a request names the page with this title (#3094): as whole words, written with a capital (“the Services
 * list”, “ABOUT”) or followed by “page” (“the services page”). The title in lowercase words alone is the ordinary word
 * (“our two services”, “a note about pricing”), not the page, unless `anyCase` or its script has no capitals.
 */
function namesTitle(text: string, title: string, anyCase: boolean): boolean {
  const re = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])${escapeRegExp(title).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}\\p{M}])`, 'giu');
  const caseless = title.toLowerCase() === title.toUpperCase();
  for (const m of text.matchAll(re)) {
    // “page” on the same line, as a word of its own: not “page-speed”, nor a “Page …” starting the next instruction.
    if (
      anyCase ||
      caseless ||
      /[\p{Lu}\p{Lt}]/u.test(m[0]) ||
      /^[^\S\r\n]+pages?(?![\p{L}\p{N}\p{M}_-])/iu.test(text.slice(m.index + m[0].length))
    )
      return true;
  }
  return false;
}

/**
 * The one page the scope question offers alone, beside the whole site. A run limited to a selection on a page may be
 * allowed that whole page (#2904), while it is still in the site. A run limited to a page may be allowed the one other
 * page its request names (#2611): by an `@` mention, by its title as whole words, or by its whole address. Null
 * otherwise: a request naming several pages (the open one among them), two pages that share a title, or a page no
 * longer in the site, gets no such choice. Nor does one that reaches beyond any one existing page (#2905): an address
 * no page has, a page to make, the navigation, the shared header or footer, or several pages, since that page alone
 * could not do what it asks; nor a selection's request that names a page other than its own.
 */
export function singlePageChoice(
  state: ProjectState,
  authority: Authority,
  request: string,
  mentions?: ChatMention[] | null
): SinglePageChoice | null {
  // The page a selection is on, while it is in the site.
  const own =
    authority.kind === 'selection' && authority.owner.kind === 'page' && Object.hasOwn(state.pages, authority.owner.id)
      ? authority.owner.id
      : null;
  if (authority.kind !== 'page' && !own) return null;
  const ids = new Set<string>();
  for (const m of mentions ?? []) {
    // A mention of a page that has gone names nothing the run could be limited to; it still names a page, so it counts.
    // A section is on its page, so naming it names that page too.
    if ((m?.kind === 'page' || m?.kind === 'section') && typeof m.pageId === 'string') ids.add(m.pageId);
  }
  // A mention is written into the message as @[Name](kind:ids): its words name only what the mention does, and code
  // added from the code editor (#4545) is the author's material, never a page it names. A link to another website names
  // none of this site's pages.
  let text = maskMentions(request)
    .replace(/@(?:page|section|component|collection|entry|asset|token|file|code)\b/g, ' ')
    .replace(/@\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(EXTERNAL_URL, ' ');
  // Each whole address names its page; one no page has is a page to make. A file (/about.pdf) is not an address.
  const byRoute = new Map<string, string>();
  for (const id of state.site.pageOrder) {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    if (page && typeof page.route === 'string') byRoute.set(normalizeRoute(page.route), id);
  }
  for (const m of text.matchAll(ADDRESS)) {
    const after = text.slice(m.index + m[0].length);
    if (/^\.[\p{L}\p{N}]/u.test(after)) continue;
    const route = normalizeRoute(m[0]);
    if (route === '/') continue;
    const id = byRoute.get(route);
    if (!id) return null;
    ids.add(id);
  }
  // A title inside an address (/team/about/) is that address, not the page. A slash alone (“Rates / Fees”) is no address.
  text = text.replace(ADDRESS, (a) => (a.length > 1 ? ' ' : a));
  if (beyondOnePage(text)) return null;
  for (const id of state.site.pageOrder) {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    if (!page) continue;
    const title = typeof page.title === 'string' ? page.title.trim() : '';
    // A title beside a slash is still named: “Home/navigation” names Home, “About/Home” both.
    // A page run's own page is named in any case: that keeps a request naming it beside another page (“update home and
    // the contact page”) from being offered the other page alone, which would no longer allow its own page.
    if (title.length > 2 && namesTitle(text, title, authority.kind === 'page' && id === authority.pageId)) ids.add(id);
  }
  if (own) {
    // Only its own page, named or not: a request naming another needs more than this page.
    if ([...ids].some((id) => id !== own)) return null;
    const page = state.pages[own];
    const title = (typeof page.title === 'string' && page.title.trim()) || page.route;
    return { pageId: own, label: pageLabel(title), choice: `Just ${title}`, current: true };
  }
  if (ids.size !== 1 || authority.kind !== 'page') return null;
  const [pageId] = ids;
  if (pageId === authority.pageId || !Object.hasOwn(state.pages, pageId)) return null;
  const title = (typeof state.pages[pageId].title === 'string' && state.pages[pageId].title.trim()) || state.pages[pageId].route;
  return { pageId, label: pageLabel(title), choice: `Just ${title}` };
}

/** The two answers to a request for more than the authority allows: the first allows it. */
export function widenChoices(authority: Authority): [string, string] {
  if (authority.kind === 'component') return [`Yes, allow changes beyond ${authority.label}`, `No, only change ${authority.label}`];
  // Allowing more lets the run change anything on the site, so the answer says that.
  if (authority.kind === 'page' || authority.kind === 'entry' || authority.kind === 'template')
    return ['Yes, allow changes across the whole site', `No, only change ${authority.label}`];
  return [WIDEN_YES, WIDEN_NO];
}
