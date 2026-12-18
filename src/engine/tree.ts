import type {
  AppearDelay,
  AppearFrom,
  ComponentDefinition,
  EntranceEffect,
  ElementNode,
  GraphNode,
  InstanceNode,
  NodeTree,
  OwnerRef,
  PageDoc,
  ProjectState
} from '@shared/types';
import {
  repeatProp,
  STYLE_SCOPES,
  isAppearDelay,
  isAppearFrom,
  isAppearPreset,
  isBinding,
  revealsWords,
  slotFallback
} from '@shared/types';
import { pageParents } from '@shared/page-tree';
import { collectionLanguage, isHomeVersion, pageLanguage, siteLanguage } from '@shared/languages';
import { hasArchivePages, hasDetailPages, isDraftEntry } from '@shared/collections';
import { shellLanguage, shellLanguages, shellMarkFor, shownShellRoots } from '@shared/shell-languages';
import { CODE_TEXT_ATTR, CODE_TEXT_HOOK } from '@shared/code-text';

export class EngineError extends Error {
  constructor(
    public code: 'INVALID_ARGUMENT' | 'SCOPE_MISMATCH' | 'VALIDATION_FAILED' | 'CONFLICT',
    message: string,
    public details?: unknown
  ) {
    super(message);
  }
}

export function fail(message: string, details?: unknown): never {
  throw new EngineError('INVALID_ARGUMENT', message, details);
}

export function getTree(state: ProjectState, owner: OwnerRef): NodeTree {
  if (owner.kind === 'page') {
    const p = Object.hasOwn(state.pages, owner.id) ? state.pages[owner.id] : undefined;
    if (!p) fail(`Page "${owner.id}" does not exist.`);
    return p;
  }
  if (owner.kind === 'shell') {
    if (owner.id !== 'header' && owner.id !== 'footer') fail('Shell owner must be "header" or "footer".');
    return state.site.shell[owner.id];
  }
  if (owner.kind === 'template') {
    const c = Object.hasOwn(state.collections ?? {}, owner.id) ? state.collections[owner.id] : undefined;
    if (!c) fail(`Collection "${owner.id}" does not exist.`);
    if (!c.settings.template || typeof c.settings.template !== 'object') fail(`The ${c.settings.name} collection has no layout to edit.`);
    return c.settings.template;
  }
  if (owner.kind === 'archive') {
    const c = Object.hasOwn(state.collections ?? {}, owner.id) ? state.collections[owner.id] : undefined;
    if (!c) fail(`Collection "${owner.id}" does not exist.`);
    if (!c.settings.archiveTemplate || typeof c.settings.archiveTemplate !== 'object')
      fail(`The ${c.settings.name} collection has no archive layout to edit. Start one with "collection.update" and "archiveTemplate".`);
    return c.settings.archiveTemplate;
  }
  const def = Object.hasOwn(state.components, owner.id) ? state.components[owner.id] : undefined;
  if (!def) fail(`Component definition "${owner.id}" does not exist.`);
  if (def.kind !== 'managed' || !def.tree) fail(`"${def.name}" is a code component; edit its source instead.`);
  return def.tree;
}

export function getNode(tree: NodeTree, nodeId: string): GraphNode {
  const n = Object.hasOwn(tree.nodes, nodeId) ? tree.nodes[nodeId] : undefined;
  if (!n) fail(`Node "${nodeId}" does not exist in this document.`);
  return n;
}

export function childLists(node: GraphNode): Array<{ slot?: string; ids: string[] }> {
  if (node.kind === 'element' || node.kind === 'repeat') return [{ ids: node.children }];
  // A slot outlet's fallback content (a list damaged by hand is none; validation reports it).
  if (node.kind === 'slot') return slotFallback(node).length ? [{ ids: node.children! }] : [];
  // A slot's list damaged by hand is no list of children (validation reports it).
  if (node.kind === 'instance')
    return Object.entries(node.slots ?? {}).flatMap(([slot, ids]) => (Array.isArray(ids) ? [{ slot, ids }] : []));
  return [];
}

export interface ParentInfo {
  parentId: string | null;
  slot?: string;
  list: string[];
  index: number;
}

/**
 * Told of each walk below that scans a tree, for the performance harness (scripts/perf/README.md): set only while the
 * editor's timing marks are on, so otherwise a walk costs one look at an empty variable.
 */
let countWalk: ((walk: 'findParent' | 'subtreeIds' | 'instancesOf' | 'instancesOfNodes', by?: number) => void) | null = null;
export function countTreeWalks(count: typeof countWalk): void {
  countWalk = count;
}

export function findParent(tree: NodeTree, nodeId: string): ParentInfo | null {
  countWalk?.('findParent');
  const ri = tree.rootIds.indexOf(nodeId);
  if (ri >= 0) return { parentId: null, list: tree.rootIds, index: ri };
  for (const n of Object.values(tree.nodes)) {
    for (const cl of childLists(n)) {
      const i = cl.ids.indexOf(nodeId);
      if (i >= 0) return { parentId: n.id, slot: cl.slot, list: cl.ids, index: i };
    }
  }
  return null;
}

export function subtreeIds(tree: NodeTree, nodeId: string): string[] {
  countWalk?.('subtreeIds');
  const out: string[] = [];
  const walk = (id: string) => {
    const n = tree.nodes[id];
    if (!n || out.includes(id)) return;
    out.push(id);
    for (const cl of childLists(n)) cl.ids.forEach(walk);
  };
  walk(nodeId);
  return out;
}

/**
 * Whether a component definition's tree has the one root it renders through: the generator gives `rootIds[0]` the
 * component's classes, anchor and variant rules, so it is a single element of its own (not a repeat or a slot). A
 * design from an older version may not have it yet.
 */
export function settledRoot(tree: NodeTree): boolean {
  const root = tree.rootIds.length === 1 && Object.hasOwn(tree.nodes, tree.rootIds[0]) ? tree.nodes[tree.rootIds[0]] : undefined;
  return !!root && root.kind !== 'repeat' && root.kind !== 'slot';
}

export function isDescendant(tree: NodeTree, ancestorId: string, nodeId: string): boolean {
  return subtreeIds(tree, ancestorId).includes(nodeId);
}

/**
 * The list property a definition node repeats over: the `$prop` of the nearest repeat enclosing it (not the
 * node itself). A definition can repeat over several lists with the same item fields (a footer's links and its
 * contact links), so the enclosing repeat is the only exact answer.
 */
export function enclosingRepeatProp(def: ComponentDefinition, nodeId: string): string | undefined {
  if (!def.tree) return undefined;
  let id: string | null | undefined = nodeId;
  for (let guard = 0; id && guard < 50; guard++) {
    const n: GraphNode | undefined = def.tree.nodes[id];
    if (n && n.kind === 'repeat' && n.id !== nodeId) return repeatProp(n);
    id = findParent(def.tree, id)?.parentId;
  }
  return undefined;
}

/**
 * The links a list repeats whose visible text and destination are two fields of the same item (a contact method's
 * value and link): `{ text, link }` field names. Read from the definition's own tree, so a project's copy with
 * renamed fields pairs the same way, or from a code component's markup (codeItemLinks). A destination shared by two
 * different texts belongs to neither, so it is left out, unless `every` pair is asked for.
 */
export function itemLinkPairs(def: ComponentDefinition, listProp: string, every = false): Array<{ text: string; link: string }> {
  const schema = Object.hasOwn(def.properties, listProp) ? def.properties[listProp] : undefined;
  if (schema?.type !== 'list') return [];
  const shown: Array<{ text: string; link: string }> = [];
  if (def.tree) {
    for (const n of Object.values(def.tree.nodes)) {
      // A button's label, or a plain text's words that lead somewhere as a whole (a linked heading).
      const words = n.kind === 'link' ? n.label : n.kind === 'text' && !n.rich ? n.text : undefined;
      const to = n.kind === 'link' || n.kind === 'text' ? n.link : undefined;
      if (!isBinding(words) || !isBinding(to) || !('$item' in words) || !('$item' in to)) continue;
      if (enclosingRepeatProp(def, n.id) === listProp) shown.push({ text: words.$item, link: to.$item });
    }
  } else if (def.kind === 'code') shown.push(...codeItemLinks(def.source ?? '', listProp));
  const found = new Map<string, { text: string; link: string }>();
  for (const { text, link } of shown) {
    if (!Object.hasOwn(schema.fields, text) || !Object.hasOwn(schema.fields, link)) continue;
    if (schema.fields[text].type !== 'string' || schema.fields[link].type !== 'link') continue;
    found.set(`${text}\u0000${link}`, { text, link });
  }
  const pairs = [...found.values()];
  return every ? pairs : pairs.filter((p) => pairs.filter((q) => q.link === p.link).length === 1);
}

/**
 * The fields of a list's items whose words a design also shows on a link to somewhere else (an item's label on a
 * WhatsApp button as well as its call button), so no one destination is theirs. itemLinkPairs leaves such links out,
 * as they open no field.
 */
export function itemSharedTexts(def: ComponentDefinition, listProp: string): Set<string> {
  const out = new Set<string>();
  if (def.tree) {
    // Each node's nearest enclosing repeat, from one map of parents (enclosingRepeatProp, without a walk per node).
    const nodes = def.tree.nodes;
    const parent = new Map<string, string>();
    for (const n of Object.values(nodes)) for (const cl of childLists(n)) for (const c of cl.ids ?? []) parent.set(c, n.id);
    const repeatOf = new Map<string, string | undefined>();
    const enclosing = (id: string): string | undefined => {
      if (repeatOf.has(id)) return repeatOf.get(id);
      // Marked before the walk up, so a damaged tree that loops ends.
      repeatOf.set(id, undefined);
      const up = parent.get(id);
      const p = up === undefined ? undefined : nodes[up];
      const found = !p ? undefined : p.kind === 'repeat' ? repeatProp(p) : enclosing(p.id);
      repeatOf.set(id, found);
      return found;
    };
    const inList = Object.values(nodes).filter((n) => enclosing(n.id) === listProp);
    const shown = new Map<string, number>();
    for (const n of inList) {
      const words = n.kind === 'link' ? n.label : n.kind === 'text' && !n.rich ? n.text : undefined;
      if (!isBinding(words) || !('$item' in words)) continue;
      const to = n.kind === 'link' ? n.link : n.kind === 'text' ? n.link : undefined;
      // Only a link to the item's own field pairs its words; any other read of them shows them somewhere else.
      if (to && isBinding(to) && '$item' in to) shown.set(words.$item, (shown.get(words.$item) ?? 0) + 1);
    }
    // An item's words read anywhere else in the repeat (handed on to a section inside it) are shown elsewhere too.
    const item = (b: unknown) => (isBinding(b) && '$item' in b && typeof b.$item === 'string' ? b.$item : undefined);
    for (const [name, count] of bindingUses(Object.fromEntries(inList.map((n) => [n.id, n])), item))
      if (shown.has(name) && count > shown.get(name)!) out.add(name);
  } else if (def.kind === 'code') {
    const links = codeItemLinks(def.source ?? '', listProp);
    for (const l of links) if (l.blocked) out.add(l.text);
    // A marker on a tag that is no SoLink (a plain <a>) shows the item's words with that tag's own destination.
    for (const [name, count] of markedProps(def.source ?? '', listProp))
      if (count > links.filter((l) => l.text === name).length) out.add(name);
  }
  return out;
}

/**
 * The links a design draws whose visible text and destination are two of its own properties (a call button's
 * `actionLabel` and `actionLink`), or, given `object`, two fields of that object property (`action.label` and
 * `action.link`): `{ text, link }` names, read as itemLinkPairs reads a list's. A destination shared by two texts, or a
 * text shown with two destinations, belongs to no one pair, so both are left out unless `every` pair is asked for.
 */
export function propLinkPairs(
  def: ComponentDefinition,
  { object, every = false }: { object?: string; every?: boolean } = {}
): Array<{ text: string; link: string }> {
  const shown: Array<{ text: string; link: string; blocked?: true }> = [];
  const own = (b: unknown): string | undefined => {
    if (!isBinding(b) || !('$prop' in b) || typeof b.$prop !== 'string') return undefined;
    if (object === undefined) return b.field === undefined ? b.$prop : undefined;
    return b.$prop === object && typeof b.field === 'string' && !b.field.includes('.') ? b.field : undefined;
  };
  if (def.tree) {
    for (const n of Object.values(def.tree.nodes)) {
      const words = n.kind === 'link' ? own(n.label) : n.kind === 'text' && !n.rich ? own(n.text) : undefined;
      const to = n.kind === 'link' || n.kind === 'text' ? own(n.link) : undefined;
      if (words && to) shown.push({ text: words, link: to });
      // The same words on a link to somewhere of its own share them with another destination.
      else if (words && (n.kind === 'link' || (n.kind === 'text' && n.link)))
        shown.push({ text: words, link: `${OTHER}${n.id}`, blocked: true });
    }
    // Words the design reads anywhere else (handed on to a section inside it, a condition) may show beside another
    // destination, so they belong to no one pair.
    for (const [name, count] of bindingUses(def.tree.nodes, own))
      for (let k = shown.filter((p) => p.text === name).length; k < count; k++)
        shown.push({ text: name, link: `${OTHER}use:${k}`, blocked: true });
    // The whole object handed on (`{ $prop: 'action' }`) shows every field of it somewhere else.
    if (object !== undefined) {
      const whole = (b: unknown) => (isBinding(b) && '$prop' in b && b.$prop === object && b.field === undefined ? object : undefined);
      if (bindingUses(def.tree.nodes, whole).size)
        for (const p of [...shown]) shown.push({ text: p.text, link: `${OTHER}whole`, blocked: true });
    }
  } else if (def.kind === 'code' && object === undefined && def.owner === 'theme') {
    // Only a theme's own designs, whose markup SiteOrigin ships and tests: what a project's hand-written Svelte shows
    // can't be told from its source, so its labels are left as they were.
    const links = codeItemLinks(def.source ?? '', PROPS);
    shown.push(...links);
    // The editor's marker names every text a code component shows; one on a tag read above as no link (a plain <a>, a
    // <span>) still shows the words, with whatever destination that tag has.
    const source = def.source ?? '';
    for (const [name, count] of markedProps(source))
      for (let k = links.filter((l) => l.text === name).length; k < count; k++)
        shown.push({ text: name, link: `${OTHER}marked:${k}`, blocked: true });
    // An unmarked output of the same words (`<a href="tel:…">{actionLabel}</a>`) shows them somewhere else too.
    for (const name of new Set(links.map((l) => l.text)))
      if (bareOutputs(source, name) > links.filter((l) => l.text === name).length)
        shown.push({ text: name, link: `${OTHER}output`, blocked: true });
  }
  const holder = object === undefined ? undefined : Object.hasOwn(def.properties, object) ? def.properties[object] : undefined;
  if (object !== undefined && holder?.type !== 'object') return [];
  const fields = holder?.type === 'object' ? holder.fields : def.properties;
  const found = new Map<string, { text: string; link: string; blocked?: true }>();
  for (const { text, link, blocked } of shown) {
    const t = Object.hasOwn(fields, text) ? fields[text] : undefined;
    const l = Object.hasOwn(fields, link) ? fields[link] : undefined;
    // A link inside a block, or to an address of its own, counts whatever its destination is named.
    if (t?.type !== 'string' || (l?.type !== 'link' && !blocked)) continue;
    // The same pair outside a block as well as inside one is the outside one's.
    const key = `${text}\u0000${link}`;
    const was = found.get(key);
    found.set(key, blocked && (!was || was.blocked) ? { text, link, blocked } : { text, link });
  }
  const all = [...found.values()];
  // A pair inside a block is never one itself, but its words or destination being shown there makes the others shared.
  const pairs = all.filter((p) => !p.blocked).map(({ text, link }) => ({ text, link }));
  return every ? pairs : pairs.filter((p) => all.filter((q) => q.link === p.link || q.text === p.text).length === 1);
}

/** `name.field` alone: an item's field, as a link's destination or its only content. */
const ITEM_FIELD = /^\s*([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*$/;
/** A link's whole content: `{expression}`, or `{@render snippet(expression)}`, which shows that one value its own way. */
const ITEM_CONTENT = /^\s*\{(?:@render\s+([A-Za-z_$][\w$]*)\s*\(([^{}()]*)\)\s*|([^{}@][^{}]*))\}\s*$/;

/**
 * Whether a snippet of the source shows what it is given: its one parameter is read in an expression of its body, a
 * comment aside. One that ignores it (always "Email us") shows other words than the field it is handed, so it pairs
 * nothing.
 */
function snippetShowsParameter(source: string, name: string): boolean {
  const head = new RegExp(`\\{#snippet\\s+${name.replace(/\$/g, '\\$')}\\s*\\(\\s*([A-Za-z_$][\\w$]*)\\s*\\)\\s*\\}`).exec(source);
  if (!head) return false;
  const start = head.index + head[0].length;
  const end = source.indexOf('{/snippet}', start);
  if (end < 0) return false;
  const body = source.slice(start, end).replace(/<!--[\s\S]*?-->/g, '');
  const read = new RegExp(`(?<![\\p{L}\\p{N}_$.])${head[1].replace(/\$/g, '\\$')}(?![\\p{L}\\p{N}_$])`, 'u');
  return [...body.matchAll(/\{([^{}]*)\}/g)].some((m) => read.test(m[1]));
}
/** The text hook's call for an item's field (src/shared/code-text.ts): its list, field and the item it names. */
const ITEM_TEXT_HOOK = new RegExp(
  `^\\s*${CODE_TEXT_HOOK}\\s*\\?\\.\\s*\\(\\s*(['"])([A-Za-z][\\w]*)\\.([A-Za-z][\\w]*)\\1\\s*,\\s*([A-Za-z_$][\\w$]*)\\s*\\.`
);
/** The SoLinks of a code source, read once per source. */
/** A property's own name, alone. */
const PROP_NAME = /^\s*([A-Za-z_$][\w$]*)\s*$/;
/** The text hook's call for a property of the design's own: its name, and no item. */
const PROP_TEXT_HOOK = new RegExp(`^\\s*${CODE_TEXT_HOOK}\\s*\\?\\.\\s*\\(\\s*(['"])([A-Za-z][\\w]*)\\1\\s*\\)\\s*$`);
/** The start of a destination that is no property (a link's own address), which pairs nothing but shares the words. */
const OTHER = '\u0000other:';
/** Where codeItemLinks keeps the links whose text and destination are the design's own properties, not a list's. */
const PROPS = '\u0000props';
const codeLinkCache = new Map<string, CodeItemLink[]>();
/** `blocked`: a link inside an each or snippet block, which pairs nothing but shares what it shows (propLinkPairs). */
type CodeItemLink = { list: string; text: string; link: string; blocked?: true };

/**
 * The links a code component draws for each item of a list, read from the marker that already tells the canvas which
 * field a link shows (src/shared/code-text.ts):
 * `<SoLink data-so-text={so_text?.('items.value', item.id)} link={item.link}>{item.value}</SoLink>` reads as
 * `{ text: 'value', link: 'link' }` of `items`, and so does `{@render shown(item.value)}` as its content. The marker
 * names the list, so no reading of the blocks around it is needed; a link whose marker, destination and content are not all the same item's, or whose tag spreads attributes
 * that could replace the link, pairs nothing.
 */
function codeItemLinks(source: string, listProp: string): Array<{ text: string; link: string; blocked?: true }> {
  let links = codeLinkCache.get(source);
  if (!links) {
    links = readCodeItemLinks(source);
    if (codeLinkCache.size >= 64) codeLinkCache.delete(codeLinkCache.keys().next().value!);
    codeLinkCache.set(source, links);
  }
  return links.filter((l) => l.list === listProp).map(({ text, link, blocked }) => ({ text, link, ...(blocked ? { blocked } : {}) }));
}

/**
 * Every marked `<SoLink …>{item.field}</SoLink>` of a source, in one forward pass that steps over comments, scripts and
 * styles, which draw no links.
 */
function readCodeItemLinks(source: string): CodeItemLink[] {
  const out: CodeItemLink[] = [];
  const tidies = tidyHandlers(source);
  const next = /<SoLink|<!--|<(script|style)\b/g;
  for (let m = next.exec(source); m; m = next.exec(source)) {
    const at = m.index;
    if (m[0] === '<!--' || m[1]) {
      const close = m[1] ? source.indexOf(`</${m[1]}>`, at) : source.indexOf('-->', at + 4);
      if (close < 0) break;
      next.lastIndex = close + 1;
      continue;
    }
    const tag = readTag(source, at + '<SoLink'.length);
    next.lastIndex = Math.max(tag.end, at + 1);
    if (!tag.attrs) continue;
    const close = source.indexOf('</SoLink>', tag.end);
    // No link closes after this one, so none of the rest has content to read.
    if (close < 0) break;
    // Content is one short expression, or one snippet given it to lay out (an address with places it may break): a
    // longer run is not read.
    const content = close - tag.end > 400 ? null : ITEM_CONTENT.exec(source.slice(tag.end, close));
    const shown =
      content && (content[1] === undefined || snippetShowsParameter(source, content[1])) ? ITEM_FIELD.exec(content[2] ?? content[3]) : null;
    const marker = tag.attrs.get(CODE_TEXT_ATTR);
    const hook = marker && ITEM_TEXT_HOOK.exec(marker);
    const to = tag.attrs.get('link');
    const link = to && ITEM_FIELD.exec(to);
    // An href or a click handler of its own decides where the link goes instead.
    // `<SoLink data-so-text={so_text?.('actionLabel')} link={actionLink}>{actionLabel}</SoLink>`: two of the design's own
    // properties, outside every block and unless the markup makes a value of the same name (`{@const}`).
    // Or, on a link with no marker of its own, a marked element inside it beside an icon (#6410):
    // `<SoLink link={phoneLink}><SoIcon name="phone" /><bdi data-so-text={so_text?.('phoneLabel')}>{phoneLabel}</bdi></SoLink>`.
    const wrapped = marker === undefined && close - tag.end <= 400 ? wrappedWord(source.slice(tag.end, close)) : null;
    const word = wrapped ? wrapped.word : content && content[1] === undefined ? PROP_NAME.exec(content[3]) : null;
    const prop = wrapped ? wrapped.prop : marker && PROP_TEXT_HOOK.exec(marker);
    const dest = to && PROP_NAME.exec(to);
    // An href or a click handler of its own decides where the link goes instead, unless the handler only tidies up
    // (`onclick={chose}`, which closes the menu).
    const elsewhere = [...tag.attrs].some(
      ([k, v]) => k === 'href' || k === 'children' || k === '...' || (/^on(:|[a-z])/i.test(k) && !tidies(v))
    );
    // The design's own words on a link to somewhere else share them with another destination.
    // So are its marked words on a link laid out in a way not read here (`<span>{actionLabel}</span>`).
    if (prop && !(word && prop[2] === word[1] && dest && !elsewhere)) {
      out.push({ list: PROPS, text: prop[2], link: `${OTHER}${at}`, blocked: true });
      continue;
    }
    if (word && prop && dest && prop[2] === word[1]) {
      // Inside an each or snippet block the names may be the block's own (`{#each rows as actionLink}`), so only a link
      // outside every block pairs; a value the markup makes (`{@const}`) is its own anywhere.
      // A name is the placement's only when the script takes it from `$props()` under its own name; Svelte refuses
      // another declaration of it at the top of the script, so nothing else there can stand in for it.
      const props = ownProps(source);
      // `{@const name = …}` or `{@const { name } = …}` makes a value of the markup's own.
      // So does a snippet of the same name (`{#snippet actionLink()}`), which stands in for the property where it is seen.
      const made = (name: string) =>
        !props.has(name) ||
        new RegExp(`\\{@const\\s+[^=}]*?(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(source) ||
        snippetSeen(source, name, at);
      // One inside a block still shares its words or destination with the links outside it, so it is kept to count.
      if (inBlock(source, at)) out.push({ list: PROPS, text: word[1], link: dest[1], blocked: true });
      else if (!made(word[1]) && !made(dest[1])) out.push({ list: PROPS, text: word[1], link: dest[1] });
      // The design's own words beside a destination the markup makes (`link={fixedLink}`) are shown somewhere else too.
      else if (!made(word[1])) out.push({ list: PROPS, text: word[1], link: `${OTHER}${at}`, blocked: true });
      continue;
    }
    if (!hook) continue;
    // The item's marked words on a link whose destination isn't the item's field are shown with another destination,
    // however the link's content lays them out (`<span>{item.value}</span>`).
    if (!(link && link[1] === hook[4] && !elsewhere && !tag.attrs.has('{}'))) {
      out.push({ list: hook[2], text: hook[3], link: `${OTHER}${at}`, blocked: true });
      continue;
    }
    // Content laid out in a way not read here (`<span>{item.value}</span>`) still shows the marked words.
    if (!shown) {
      out.push({ list: hook[2], text: hook[3], link: `${OTHER}${at}`, blocked: true });
      continue;
    }
    const [, item, text] = shown;
    // An item made in the markup (`{@const item = …}`) is not the stored one, whatever its ID.
    if (new RegExp(`\\{@const\\s+${item.replace(/\$/g, '\\$')}\\b`).test(source)) continue;
    if (hook[4] !== item || hook[3] !== text) continue;
    if (link && link[1] === item && !elsewhere) out.push({ list: hook[2], text, link: link[2] });
    // The item's words on a link to somewhere else (`link={whatsapp}`, an href) are shown with another destination.
    else out.push({ list: hook[2], text, link: `${OTHER}${at}`, blocked: true });
  }
  return out;
}

/**
 * The words a link with no marker of its own shows through one marked element inside it, beside icons:
 * `<SoIcon name="phone" /><bdi class="…" data-so-text={so_text?.('phoneLabel')}>{phoneLabel}</bdi>` reads as `phoneLabel`.
 * Only the theme's own icons, with plain words for attributes, may stand beside it (any other component could show
 * another number), and the element is a span of text that carries nothing but the marker and a class, so nothing else
 * can change what it shows.
 */
function wrappedWord(content: string): { word: RegExpExecArray; prop: RegExpExecArray } | null {
  const rest = content.replace(/<SoIcon(?:\s+[\w:-]+(?:="[^"{}<>]*"|='[^'{}<>]*')?)*\s*\/>/g, ' ');
  const open = /^\s*<(span|bdi|strong|em|b)(?=[\s>])/.exec(rest);
  if (!open) return null;
  const tag = readTag(rest, open[0].length);
  if (!tag.attrs || [...tag.attrs.keys()].some((k) => k !== CODE_TEXT_ATTR && k !== 'class')) return null;
  const inner = new RegExp(`^\\s*\\{\\s*([A-Za-z_$][\\w$]*)\\s*\\}\\s*</${open[1]}>\\s*$`).exec(rest.slice(tag.end));
  const marker = tag.attrs.get(CODE_TEXT_ATTR);
  const prop = marker === undefined ? null : PROP_TEXT_HOOK.exec(marker);
  const word = inner && PROP_NAME.exec(inner[1]);
  return word && prop && prop[2] === word[1] ? { word, prop } : null;
}

/** Names a click handler's body may read that could send the visitor somewhere other than the link's destination. */
const ELSEWHERE_WORDS =
  /(?<![\w$])(?:location|href|window|document|history|globalThis|self|top|parent|opener|event|arguments|eval|goto|import|new)(?![\w$])|\)\s*\(/;
/** Words that read like a call but call nothing (`if (open)`). */
const NOT_CALLS = new Set(['if', 'while', 'for', 'switch', 'return', 'catch', 'typeof', 'void', 'await', 'in', 'do', 'else']);

/**
 * Whether a link's click handler only tidies up and leaves the visit to the link (`onclick={chose}`, a function that
 * closes the menu). It is a name of a function the script declares once with no parameters, so it never sees the event
 * to cancel the visit, never assigned again, whose body, like that of every function it calls, holds no strings, reads
 * nothing that could send the visitor elsewhere, and calls only the script's own functions. Answers are kept per source.
 */
function tidyHandlers(source: string): (handler: string) => boolean {
  let script: string | undefined;
  // Where each function that takes nothing starts its body (-1 for others and names declared twice), and every name assigned
  // again: read once, so a source with many handlers is still scanned once.
  const starts = new Map<string, number>();
  const assigned = new Set<string>();
  const known = new Map<string, boolean>();
  const check = (name: string, level = 0): boolean => {
    // Each function is read once; one that calls itself, however far round, is refused.
    if (known.has(name) || level > 100) return known.get(name) ?? false;
    known.set(name, false);
    if (script === undefined) {
      script = [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
        .map((m) => m[1])
        .join('\n')
        .replace(/\/\*[\s\S]*?\*\/|(?<![:'"`\\])\/\/[^\n]*/g, ' ');
      for (const m of script.matchAll(/(?<![\w$.])function(?:\s+|\s*\*\s*)([\w$]+)(\s*\(\s*\)\s*\{)?/g))
        starts.set(m[1], starts.has(m[1]) || !m[2] ? -1 : m.index + m[0].length);
      for (const m of script.matchAll(/(?<![\w$.])([\w$]+)\s*(?:[-+*/|&?]{0,2})=(?![=>])/g)) assigned.add(m[1]);
    }
    const start = starts.get(name) ?? -1;
    if (start < 0 || assigned.has(name)) return false;
    let depth = 1;
    let i = start;
    for (; i < script.length && depth > 0; i++) {
      const c = script[i];
      // A string, a regular expression or a computed name can hide where the body ends or what it calls.
      if ('"\'`/\\['.includes(c)) return false;
      if (c === '{') depth++;
      else if (c === '}') depth--;
    }
    if (depth > 0) return false;
    const body = script.slice(start, i - 1);
    if (ELSEWHERE_WORDS.test(body)) return false;
    for (const m of body.matchAll(/(?<![\w$.?])([\w$.?]+)\s*\(/g)) {
      if (!NOT_CALLS.has(m[1]) && !check(m[1], level + 1)) return false;
    }
    known.set(name, true);
    return true;
  };
  return (handler) => {
    const name = PROP_NAME.exec(handler)?.[1];
    if (!name) return false;
    let ok = known.get(name);
    if (ok === undefined) known.set(name, (ok = check(name)));
    return ok;
  };
}

/** How many times a source's markup outputs a name on its own (`{actionLabel}`), scripts, styles and comments aside. */
function bareOutputs(source: string, name: string): number {
  const markup = source.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  return [...markup.matchAll(new RegExp(`\\{\\s*${name.replace(/\$/g, '\\$')}\\s*\\}`, 'g'))].length;
}

/** How many times nodes read each name a binding reader (`read`) finds in them, through every value they hold. */
function bindingUses(nodes: Record<string, GraphNode>, read: (b: unknown) => string | undefined): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (v: unknown, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 12) return;
    const name = read(v);
    if (name !== undefined) {
      out.set(name, (out.get(name) ?? 0) + 1);
      return;
    }
    for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x, depth + 1);
  };
  for (const n of Object.values(nodes)) walk(n, 0);
  return out;
}

/**
 * How many times a source's markup marks each of the design's own texts (`so_text?.('actionLabel')`), or, given a list,
 * each field of its items (`so_text?.('items.value', item.id)`).
 */
function markedProps(source: string, list?: string): Map<string, number> {
  const out = new Map<string, number>();
  const markup = source.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const name = list === undefined ? '([A-Za-z][\\w]*)' : `${list.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.([A-Za-z][\\w]*)`;
  const close = list === undefined ? '\\s*\\)' : '\\s*,';
  for (const m of markup.matchAll(new RegExp(`${CODE_TEXT_HOOK}\\s*\\?\\.\\s*\\(\\s*(['"])${name}\\1${close}`, 'g')))
    out.set(m[2], (out.get(m[2]) ?? 0) + 1);
  return out;
}

/** The names a component's script takes from `$props()` under their own names (`let { label, link = null } = $props()`). */
const ownPropsCache = new Map<string, Set<string>>();
function ownProps(source: string): Set<string> {
  const known = ownPropsCache.get(source);
  if (known) return known;
  const out = new Set<string>();
  // Comments say nothing about what the script takes; strings are kept, as the scan below steps over them.
  const src = source.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|(?<![:'"`\\])\/\/[^\n]*/g, (c) => ' '.repeat(c.length));
  const call = /\$props\s*\(\s*\)/.exec(src);
  // Back from the call to the nearest `let {` or `const {` before it, the destructuring, a type after it aside.
  const head = call ? [...src.slice(0, call.index).matchAll(/\b(?:let|const)\s*\{/g)].pop() : undefined;
  const open = head ? head.index + head[0].length - 1 : -1;
  if (call && open >= 0) {
    // Each entry at the top level, up to the brace that closes the destructuring: `name`, `name = default`,
    // `name: alias`, `...rest`.
    let d = 0;
    let start = open + 1;
    const entry = (t: string) => {
      const m = /^\s*([A-Za-z_$][\w$]*)\s*(=|$)/.exec(t);
      if (m) out.add(m[1]);
    };
    for (let i = open + 1; i < call.index; i++) {
      const c = src[i];
      if (c === '"' || c === "'" || c === '`') {
        // To the quote that closes the string, past escaped ones ('Call O\'Brien').
        let q = i + 1;
        while (q < src.length && src[q] !== c) q += src[q] === '\\' ? 2 : 1;
        if (q >= src.length) break;
        i = q;
      } else if ('([{'.includes(c)) d++;
      else if (')]}'.includes(c) && --d < 0) {
        entry(src.slice(start, i));
        // A name the script assigns again (`link = { … }`) shows the script's value, not the placement's; a helper's
        // own declaration of the same name (`const link = …`) is not an assignment to it.
        const rest = [
          ...(src.slice(0, open) + ' '.repeat(i + 1 - open) + src.slice(i + 1)).matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)
        ]
          .map((m) => m[1])
          .join('\n');
        for (const name of [...out])
          if (new RegExp(`(?<![\\w$.]|\\b(?:let|const|var)\\s+)${name.replace(/\$/g, '\\$')}\\s*(?:[-+*/|&?]{0,2})=(?![=>])`).test(rest))
            out.delete(name);
        break;
      } else if (c === ',' && d === 0) {
        entry(src.slice(start, i));
        start = i + 1;
      }
    }
  }
  if (ownPropsCache.size >= 64) ownPropsCache.delete(ownPropsCache.keys().next().value!);
  ownPropsCache.set(source, out);
  return out;
}

/**
 * Whether the markup at `at` sees a snippet of this name: one declared, before or after it, in a block (or a branch of
 * one) that is open there, or outside every block. One in another branch stands in for nothing here.
 */
function snippetSeen(source: string, name: string, at: number): boolean {
  const markup = source.replace(/<(script|style)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
  const open: number[] = [];
  const declared: number[][] = [];
  let here: number[] | undefined;
  for (const m of markup.matchAll(/\{([#:/])([a-z]+)(?:\s+([\w$]+)(?=\s*[(<]))?/g)) {
    if (m.index > at) here ??= [...open];
    if (m[2] === 'snippet' && m[1] === '#' && m[3] === name) declared.push([...open]);
    if (m[1] !== '#') open.pop();
    if (m[1] !== '/') open.push(m.index);
  }
  return declared.some((d) => d.every((block, i) => (here ?? open)[i] === block));
}

/**
 * Whether an `{#each}`, `{#snippet}` or `{#await}` block is still open at `at` in a source. A snippet that takes no
 * parameters (`{#snippet noticeLine()}`) names nothing of its own, so it is no block here (#6410). A block tag in a
 * script, a style or a comment opens or closes nothing; the script goes first, so a string in it that reads like a
 * comment's start can't hide the markup after it.
 */
function inBlock(source: string, at: number): boolean {
  const blank = (c: string) => ' '.repeat(c.length);
  const before = source
    .slice(0, at)
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank);
  const open = { each: 0, await: 0 };
  // Whether each open snippet, innermost last, takes parameters.
  const snippets: boolean[] = [];
  for (const m of before.matchAll(/\{([#/])(each|snippet|await)\b(\s+[A-Za-z_$][\w$]*\s*\(\s*\)\s*\})?/g)) {
    if (m[2] === 'snippet') {
      if (m[1] === '#') snippets.push(!m[3]);
      else snippets.pop();
      continue;
    }
    const kind = m[2] as 'each' | 'await';
    open[kind] = Math.max(0, open[kind] + (m[1] === '#' ? 1 : -1));
  }
  return open.each > 0 || open.await > 0 || snippets.some(Boolean);
}

/**
 * The attributes of a tag from just after its name, with the expressions in braces as written (strings in them
 * skipped, braces counted), and where it ends. No attributes when it spreads any, or cannot be read to its `>`.
 */
function readTag(src: string, from: number): { attrs: Map<string, string> | null; end: number } {
  const attrs = new Map<string, string>();
  let i = from;
  const expression = (): string | null => {
    const start = i;
    let depth = 0;
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === '"' || c === "'" || c === '`') {
        const q = src.indexOf(c, i + 1);
        // Unclosed to the end: nothing after it is read again.
        if (q < 0) return ((i = src.length), null);
        i = q;
      } else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) return src.slice(start + 1, i++);
    }
    return null;
  };
  if (!/\s|>|\//.test(src[i] ?? '')) return { attrs: null, end: i };
  while (i < src.length) {
    while (/\s/.test(src[i] ?? '')) i++;
    if (src[i] === '>') return { attrs, end: i + 1 };
    if (src.startsWith('/>', i)) return { attrs: null, end: i + 2 };
    // The `{link}` shorthand is `link={link}`; a spread could set anything, so a tag with one reads as nothing.
    if (src[i] === '{') {
      if (/^\{\s*\.\.\./.test(src.slice(i, i + 20))) return { attrs: null, end: i + 1 };
      const v = expression();
      const short = v === null ? null : /^\s*([A-Za-z_$][\w$]*)\s*$/.exec(v);
      if (!short || attrs.has(short[1])) return { attrs: null, end: i };
      attrs.set(short[1], short[1]);
      // Noted, so a list's links read as they did before the shorthand was read (itemLinkPairs).
      attrs.set('{}', '');
      continue;
    }
    const name = /^[^\s=/>"'{}<]+/.exec(src.slice(i, i + 200));
    if (!name) return { attrs: null, end: i };
    i += name[0].length;
    let value = '';
    while (/\s/.test(src[i] ?? '')) i++;
    if (src[i] === '=') {
      i++;
      while (/\s/.test(src[i] ?? '')) i++;
      if (src[i] === '{') {
        const v = expression();
        if (v === null) return { attrs: null, end: i };
        value = v;
      } else if (src[i] === '"' || src[i] === "'") {
        const q = src.indexOf(src[i], i + 1);
        if (q < 0) return { attrs: null, end: src.length };
        // Text around expressions, whose quotes can sit inside them, is not read: the tag pairs nothing.
        if (src.slice(i, q).includes('{')) return { attrs: null, end: q + 1 };
        value = '';
        i = q + 1;
      } else return { attrs: null, end: i };
    }
    // An attribute named twice is not one value.
    if (attrs.has(name[0])) return { attrs: null, end: i };
    attrs.set(name[0], value);
  }
  return { attrs: null, end: i };
}

/**
 * Whether a code component places the override classes it is given (so style changes, hiding included, show).
 * A theme's declares the controls its root takes; a project's own shows it in its script by taking `class`
 * from its props, or by using the `so_o` part classes.
 */
export function codeTakesOverrides(def: ComponentDefinition): boolean {
  return codePlacesClass(def) || (def.owner !== 'theme' && /\bso_o\b/.test(def.source ?? ''));
}

/** Whether a code component places the `class` it is given: inside a component's design, the only way styles reach it. */
export function codePlacesClass(def: ComponentDefinition): boolean {
  if (def.kind !== 'code') return true;
  if (def.owner === 'theme') return !!def.parts.root?.styleControls;
  const src = def.source ?? '';
  const script = [...src.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
  return /\bclass\s*:/.test(script) || /\bprops\.class\b/.test(src);
}

/**
 * The CSS properties a code component's own styles mark `!important`, sorted. Placement styles are important too,
 * which beats any selector the component writes, but not its own important values: the Inspector says so.
 */
export function codeImportantProps(def: ComponentDefinition): string[] {
  if (def.kind !== 'code') return [];
  // Its style blocks and its markup's inline styles (not its scripts), without comments.
  const src = (def.source ?? '').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const blocks = [...src.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
  const markup = src.replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '');
  const inline = [...markup.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => m[1] ?? m[2]);
  const css = [...blocks, ...inline].join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const out = new Set<string>();
  for (const m of css.matchAll(/([a-z-]+)\s*:[^;{}]*!\s*important/gi)) out.add(m[1].toLowerCase());
  return [...out].sort();
}

/**
 * The shared header instance whose `links` list (label + link items) is the site's menu, if there is one: the menu of
 * the header pages in `language` show, else of the one pages in the site's language show.
 */
export function headerMenu(
  state: ProjectState,
  language?: string
): { node: InstanceNode; schema: Extract<ComponentDefinition['properties'][string], { type: 'list' }> } | null {
  return shellMenu(state, 'header', language);
}

/**
 * The shared header's placement with a `logo` picture: the logo visitors see at the top of every page, which Site
 * details' Publisher logo (search metadata) is not (#3777). Found in the header as pages in `language` show it, else as
 * pages in the site's language do. The shared header's own design (or a copy of it made unique) comes first, so a
 * sponsor's or partner's logo placed before it in the header is never taken for the site's.
 */
export function headerLogo(state: ProjectState, language?: string): InstanceNode | null {
  const shell = state.site.shell.header;
  const site = siteLanguage(state.site);
  const placed: InstanceNode[] = [];
  for (const root of shownShellRoots(shell, language ?? site, site)) {
    for (const id of subtreeIds(shell, root)) {
      const n = shell.nodes[id];
      if (
        n?.kind === 'instance' &&
        Object.hasOwn(state.components, n.definitionId) &&
        state.components[n.definitionId].properties.logo?.type === 'image'
      )
        placed.push(n);
    }
  }
  const isHeader = (n: InstanceNode) => {
    const def = state.components[n.definitionId];
    return def.componentId === 'shell.header' || def.provenance?.componentId === 'shell.header';
  };
  return placed.find(isHeader) ?? placed[0] ?? null;
}

/** Whether a design is the shared header itself, or a copy of it made unique. */
const isHeaderDesign = (def: ComponentDefinition) => def.componentId === 'shell.header' || def.provenance?.componentId === 'shell.header';

/**
 * The logo the shared header shows in `language` (its language's own header, else the one every other language
 * shows), as the header holds it: its own value or its design's default. Only the shared header's own logo counts, and
 * only a picture the library has as an image; null for a header with none, one whose logo is bound to data, or no
 * header at all. The shared footer shows it in place of a logo of its own (#4082).
 */
export function headerLogoValue(state: ProjectState, language?: string): Record<string, unknown> | null {
  const node = headerLogo(state, language);
  if (!node) return null;
  const def = state.components[node.definitionId];
  if (!isHeaderDesign(def)) return null;
  const value = (Object.hasOwn(node.props, 'logo') ? node.props.logo : undefined) ?? def.properties.logo.default;
  if (!value || typeof value !== 'object' || Array.isArray(value) || isBinding(value)) return null;
  const assetId = (value as { assetId?: unknown }).assetId;
  const assets = state.assets.assets;
  return typeof assetId === 'string' && Object.hasOwn(assets, assetId) && assets[assetId].kind === 'image'
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Whether a design is the shared footer that shows the header's logo while it has none of its own (#4082): the
 * footer itself or a copy of it made unique, while it keeps a Logo picture and its Show logo switch.
 */
export function footerTakesHeaderLogo(def: ComponentDefinition | undefined): def is ComponentDefinition {
  if (!def || (def.componentId !== 'shell.footer' && def.provenance?.componentId !== 'shell.footer')) return false;
  return def.properties.logo?.type === 'image' && def.properties.showLogo?.type === 'boolean';
}

/** Whether a footer's logo value is one of its own: a picture, or a value bound to data. Empty, it shows the header's. */
export function ownFooterLogo(value: unknown): boolean {
  if (isBinding(value)) return true;
  const assetId = value && typeof value === 'object' ? (value as { assetId?: unknown }).assetId : undefined;
  return typeof assetId === 'string' && assetId !== '';
}

/** Whether a placement of the shared footer shows the header's logo: Show logo on, with no logo of its own. */
export function footerShowsHeaderLogo(def: ComponentDefinition | undefined, props: Record<string, unknown>): boolean {
  if (!footerTakesHeaderLogo(def)) return false;
  const given = (key: string) => (Object.hasOwn(props, key) ? props[key] : undefined) ?? def.properties[key].default;
  return given('showLogo') === true && !ownFooterLogo(given('logo'));
}

/**
 * Whether a placement of the shared footer shows the header's logo (footerShowsHeaderLogo), at any depth: in the
 * versions `language` shows (its own, else the one every other language shows), or in any version when none is named.
 */
export function footerFollowsHeaderLogo(state: ProjectState, language?: string): boolean {
  const tree = state.site.shell.footer;
  const site = siteLanguage(state.site);
  const ids =
    language === undefined ? Object.keys(tree.nodes) : shownShellRoots(tree, language, site).flatMap((root) => subtreeIds(tree, root));
  return ids.some((id) => {
    const node = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    if (node?.kind !== 'instance') return false;
    const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
    return footerShowsHeaderLogo(def, node.props);
  });
}

/** How full a menu list is: its links and the most it holds, and its top-level links and the most of those (#1931). */
export interface MenuRoom {
  count: number;
  max?: number;
  topLevel: number;
  maxTopLevel?: number;
  /** Whether another top-level link fits: one more of each count. */
  top: boolean;
  /** Whether another link fits in a submenu: one more link in all. False for a menu without submenus. */
  sub: boolean;
}

/** The links a menu shows at its top level: every one but those shown under another (all of them in a flat menu). */
export function topLevelCount(
  schema: Extract<ComponentDefinition['properties'][string], { type: 'list' }>,
  items: ReadonlyArray<unknown>
): number {
  return menuGroups(schema) ? shownUnder(items).filter((under) => !under).length : items.length;
}

/** The room in a menu list holding `items`, counted as the website shows them. */
export function menuRoom(
  schema: Extract<ComponentDefinition['properties'][string], { type: 'list' }>,
  items: ReadonlyArray<unknown>
): MenuRoom {
  const { max, maxTopLevel } = schema;
  const count = items.length;
  const topLevel = topLevelCount(schema, items);
  const more = max === undefined || count < max;
  return {
    count,
    max,
    topLevel,
    maxTopLevel,
    top: more && (maxTopLevel === undefined || topLevel < maxTopLevel),
    sub: more && menuGroups(schema)
  };
}

/**
 * The links of the shared header's or footer's menu that a new link can join: its own list, or its design's while it
 * has none, with the room it has for another, at the top level and in a submenu (#1931). Null when that part has no
 * menu, or its list is filled from somewhere else (a binding, or a list connected to a collection), as the engine then
 * adds no link to it.
 */
export function shellMenuRoom(
  state: ProjectState,
  part: 'header' | 'footer',
  language?: string
): ({ links: Array<Record<string, unknown>> } & MenuRoom) | null {
  const menu = shellMenu(state, part, language);
  if (!menu || isBinding(menu.node.props.links) || (menu.node.listSources && Object.hasOwn(menu.node.listSources, 'links'))) return null;
  const links = menu.node.props.links ?? menu.schema.default ?? [];
  if (!Array.isArray(links)) return null;
  return { links: links as Array<Record<string, unknown>>, ...menuRoom(menu.schema, links) };
}

/** The header menu's room for a new page's link (see shellMenuRoom). */
export const headerMenuRoom = (state: ProjectState, language?: string) => shellMenuRoom(state, 'header', language);
/** The footer links' room for a new link (#1882; see shellMenuRoom). */
export const footerMenuRoom = (state: ProjectState, language?: string) => shellMenuRoom(state, 'footer', language);

export type ShellMenu = { node: InstanceNode; schema: Extract<ComponentDefinition['properties'][string], { type: 'list' }> };

/** The first of the top-level nodes `ids` whose `links` list (label + link items) is a menu. */
function menuAmong(state: ProjectState, shell: NodeTree, ids: readonly string[]): ShellMenu | null {
  for (const id of ids) {
    const n = Object.hasOwn(shell.nodes, id) ? shell.nodes[id] : undefined;
    if (n?.kind !== 'instance') continue;
    const schema = state.components[n.definitionId]?.properties.links;
    // A computed list fills itself from a collection's entries: a menu link stored in it would never show.
    if (schema?.type === 'list' && !schema.feed && schema.fields.label?.type === 'string' && schema.fields.link?.type === 'link')
      return { node: n, schema };
  }
  return null;
}

/**
 * The shared header's or footer's instance whose `links` list (label + link items) is that part's menu, if there is
 * one: in the part as pages in `language` show it (src/shared/shell-languages.ts), else as pages in the site's language do.
 */
export function shellMenu(state: ProjectState, part: 'header' | 'footer', language?: string): ShellMenu | null {
  const shell = state.site.shell[part];
  return menuAmong(state, shell, shownShellRoots(shell, language ?? siteLanguage(state.site), siteLanguage(state.site)));
}

/**
 * Every menu of the shared header or footer: the menu of its unmarked top-level nodes, then of each language's own
 * (src/shared/shell-languages.ts), with the language it is shown in.
 */
export function shellMenus(state: ProjectState, part: 'header' | 'footer'): Array<ShellMenu & { language?: string }> {
  const shell = state.site.shell[part];
  const out: Array<ShellMenu & { language?: string }> = [];
  for (const mark of ['', ...shellLanguages(shell)]) {
    const menu = menuAmong(
      state,
      shell,
      shell.rootIds.filter((id) => (shellLanguage(Object.hasOwn(shell.nodes, id) ? shell.nodes[id] : undefined) ?? '') === mark)
    );
    if (menu) out.push(mark ? { ...menu, language: mark } : menu);
  }
  return out;
}

/**
 * Whether `prop` of node `nodeId` in `owner` is a header menu's list: the shared header's, or a language's own header's
 * (shellMenus). The Inspector moves its links with their submenus (#4084).
 */
export function isHeaderMenuList(state: ProjectState, owner: OwnerRef, nodeId: string, prop: string): boolean {
  return (
    owner.kind === 'shell' && owner.id === 'header' && prop === 'links' && shellMenus(state, 'header').some((m) => m.node.id === nodeId)
  );
}

/**
 * A part of the shared header or footer as a page in `language` shows it (src/shared/shell-languages.ts): the
 * top-level nodes it shows and every node under them. The tree itself while none of its top-level nodes is marked.
 */
export function shellFor(tree: NodeTree, language: string, site: string): NodeTree {
  const marks = shellLanguages(tree);
  return marks.length ? shellMarked(tree, shellMarkFor(marks, language, site)) : tree;
}

/** A shared part's top-level nodes marked `mark` ('' for the unmarked ones), with every node under them. */
function shellMarked(tree: NodeTree, mark: string): NodeTree {
  const rootIds = tree.rootIds.filter((id) => (shellLanguage(Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined) ?? '') === mark);
  const nodes: Record<string, GraphNode> = {};
  for (const root of rootIds) for (const id of subtreeIds(tree, root)) nodes[id] = tree.nodes[id];
  return { rootIds, nodes };
}

/** A shared part as `page` shows it: in the page's language (see shellFor). */
export function pageShell(state: ProjectState, page: PageDoc, part: 'header' | 'footer'): NodeTree {
  return shellFor(state.site.shell[part], pageLanguage(state.site, page), siteLanguage(state.site));
}

/**
 * Each version of a shared part that `pages` show (src/shared/shell-languages.ts): the part as they show it, and which
 * of them show it, the version pages in the site's language show first, with its language mark ('' for none). Pages
 * without a language of their own, an entry's, an archive's and the not-found page show that first one.
 */
export function shellVersions(
  state: ProjectState,
  part: 'header' | 'footer',
  pages: readonly PageDoc[]
): Array<{ mark: string; tree: NodeTree; pages: PageDoc[] }> {
  const tree = state.site.shell[part];
  const marks = shellLanguages(tree);
  if (!marks.length) return [{ mark: '', tree, pages: [...pages] }];
  const siteMark = shellMarkFor(marks, siteLanguage(state.site), siteLanguage(state.site));
  const byMark = new Map<string, PageDoc[]>([[siteMark, []]]);
  for (const page of pages) {
    const mark = shellMarkFor(marks, pageLanguage(state.site, page), siteLanguage(state.site));
    byMark.set(mark, [...(byMark.get(mark) ?? []), page]);
  }
  // A collection's pages show the version its language picks, even where no page does.
  for (const language of collectionShellLanguages(state)) {
    const mark = shellMarkFor(marks, language, siteLanguage(state.site));
    if (!byMark.has(mark)) byMark.set(mark, []);
  }
  return [...byMark].map(([mark, shown]) => ({ mark, tree: shellMarked(tree, mark), pages: shown }));
}

/**
 * The languages of the collections the website has a page of: an index (which it has even before an entry is
 * published), or a published entry's page.
 */
function collectionShellLanguages(state: ProjectState): string[] {
  const out: string[] = [];
  for (const c of Object.values(state.collections ?? {})) {
    const s = c?.settings;
    if (!s || typeof s.route !== 'string') continue;
    const index = hasArchivePages(s);
    const entry = hasDetailPages(s) && Object.values(c.entries ?? {}).some((e) => !!e && typeof e === 'object' && !isDraftEntry(e));
    if (index || entry) out.push(collectionLanguage(state, s));
  }
  return out;
}

/**
 * The marks of the versions of a shared part the website shows (shared/shell-languages.ts), '' for the unmarked one:
 * the ones the pages of `pages` that show the part pick; the site language's while `elsewhere` (an entry's or an
 * archive's page shows it) or any of them shows it, as the not-found page does; and, while any shows it, each
 * translated Home's language's, as the not-found page shows it at a missing address in that Home's section.
 */
export function websiteShellMarks(
  state: ProjectState,
  part: 'header' | 'footer',
  pages: readonly PageDoc[],
  elsewhere = false
): Set<string> {
  const marks = shellLanguages(state.site.shell[part]);
  const site = siteLanguage(state.site);
  const showing = pages.filter((p) => (part === 'header' ? p.showHeader !== false : p.showFooter !== false));
  const languages = showing.map((p) => pageLanguage(state.site, p));
  if (elsewhere || showing.length) languages.push(site);
  // An entry's or an archive's page shows the version its collection's language picks.
  if (elsewhere) languages.push(...collectionShellLanguages(state));
  // A translated Home's alone: the default Home has no section of its own, whatever its language.
  if (showing.length)
    for (const p of pages) if (p.id !== state.site.homePageId && isHomeVersion(state, p.id)) languages.push(pageLanguage(state.site, p));
  return new Set(languages.map((l) => shellMarkFor(marks, l, site)));
}

/**
 * The shared header and footer without the versions of their own that no page of `pages` shows (shared/shell-languages.ts),
 * as the website has them: null when every version shows somewhere. The version the site's own language shows always
 * stays, as an entry's, an archive's and the not-found page show it.
 */
export function liveShell(state: ProjectState, pages: readonly PageDoc[]): ProjectState['site']['shell'] | null {
  const out = { ...state.site.shell };
  let changed = false;
  for (const part of ['header', 'footer'] as const) {
    const tree = state.site.shell[part];
    const marks = shellLanguages(tree);
    if (!marks.length) continue;
    // Only what pages that show this part show, the not-found page's too (websiteShellMarks). A footer that shows the
    // header's logo shows the header's version for its page's language too, on a page that hides the header (#4082).
    const shown = websiteShellMarks(state, part, pages, true);
    if (part === 'header' && footerFollowsHeaderLogo(state)) {
      const footed = pages
        .filter((p) => p.showFooter !== false && footerFollowsHeaderLogo(state, pageLanguage(state.site, p)))
        .map((p) => ({ ...p, showHeader: true }));
      if (footed.length) for (const mark of websiteShellMarks(state, 'header', footed)) shown.add(mark);
    }
    const unseen = tree.rootIds.filter((id) => {
      const mark = shellLanguage(Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined);
      return !!mark && !shown.has(mark);
    });
    if (!unseen.length) continue;
    changed = true;
    const gone = new Set(unseen.flatMap((id) => subtreeIds(tree, id)));
    out[part] = {
      rootIds: tree.rootIds.filter((id) => !gone.has(id)),
      nodes: Object.fromEntries(Object.entries(tree.nodes).filter(([id]) => !gone.has(id)))
    };
  }
  return changed ? out : null;
}

/** The top-level node of a shared part that `nodeId` is in (itself, for one), or null for a node in none. */
export function shellRootOf(tree: NodeTree, nodeId: string): string | null {
  for (const root of tree.rootIds) if (subtreeIds(tree, root).includes(nodeId)) return root;
  return null;
}

/**
 * Whether a menu list can group links: its items have a `sub` switch, on for a link shown under the nearest link
 * above it that is not itself under another (the Foundation header's submenus). A list without one is flat.
 */
export function menuGroups(schema: Extract<ComponentDefinition['properties'][string], { type: 'list' }> | undefined): boolean {
  return schema?.type === 'list' && schema.fields.sub?.type === 'boolean' && schema.fields.link?.type === 'link';
}

/** Whether a menu item is marked to show under the link above it. */
export const isSubItem = (item: unknown): boolean => (item as { sub?: unknown } | null)?.sub === true;

/** Whether each item of a menu shows under another, as the header renders it: a marked first item has none above it. */
export const shownUnder = (items: ReadonlyArray<unknown>): boolean[] => items.map((it, i) => i > 0 && isSubItem(it));

/**
 * Where a new link to `pageId` goes in the header menu `items`: when the page is inside another (by its address)
 * and the menu groups links, under the first top-level link to that whole page, after the links already there;
 * otherwise at the end, at the top level.
 */
export function headerMenuSlot(
  state: ProjectState,
  items: ReadonlyArray<Record<string, unknown>>,
  pageId: string,
  menu: ShellMenu | null = headerMenu(state)
): { index: number; sub: boolean; under?: string } {
  return headerMenuSlotUnder(state, items, pageParents(Object.values(state.pages)).get(pageId) ?? null, menu);
}

/**
 * Where a new link goes in the header menu `items` for a page inside `parentId` (null: at the top level): at the end
 * of the submenu of the nearest page it is inside that has a top-level link. A menu shows one level of links under each
 * top-level link, so a page deeper than that joins the submenu its section is in (`deep`), beside its parent's link,
 * rather than the top level (#1931).
 */
export function headerMenuSlotUnder(
  state: ProjectState,
  items: ReadonlyArray<Record<string, unknown>>,
  parentId: string | null,
  menu: ShellMenu | null = headerMenu(state)
): { index: number; sub: boolean; under?: string; deep?: boolean } {
  const end = { index: items.length, sub: false };
  // `menu` is the menu the items are in: a language's own header's may group links where another's does not.
  if (!menu || !menuGroups(menu.schema) || !parentId) return end;
  const under = shownUnder(items);
  const parents = pageParents(Object.values(state.pages));
  const seen = new Set<string>();
  for (let id: string | null | undefined = parentId; id && !seen.has(id); id = parents.get(id)) {
    seen.add(id);
    const at = items.findIndex((it, i) => {
      const link = it?.link as { type?: unknown; target?: unknown; anchor?: unknown } | undefined;
      return !under[i] && link?.type === 'page' && link.target === id && !link.anchor;
    });
    if (at < 0) continue;
    let index = at + 1;
    while (index < items.length && under[index]) index++;
    const label = items[at]?.label;
    const deep = id !== parentId ? { deep: true } : {};
    return typeof label === 'string' && label.trim() ? { index, sub: true, under: label.trim(), ...deep } : { index, sub: true, ...deep };
  }
  return end;
}

export function allTrees(state: ProjectState): Array<{ owner: OwnerRef; tree: NodeTree; label: string }> {
  const out: Array<{ owner: OwnerRef; tree: NodeTree; label: string }> = [
    { owner: { kind: 'shell', id: 'header' }, tree: state.site.shell.header, label: 'Header' },
    { owner: { kind: 'shell', id: 'footer' }, tree: state.site.shell.footer, label: 'Footer' }
  ];
  for (const id of state.site.pageOrder)
    if (state.pages[id]) out.push({ owner: { kind: 'page', id }, tree: state.pages[id], label: state.pages[id].title });
  for (const { owner, tree, label } of templateTrees(state)) out.push({ owner, tree, label });
  for (const def of Object.values(state.components))
    if (def.tree) out.push({ owner: { kind: 'component', id: def.id }, tree: def.tree, label: def.name });
  return out;
}

/** Each collection's layout template, by collection ID, named for the collection ("Posts layout"). */
export function templateTrees(state: ProjectState): Array<{ owner: OwnerRef; tree: NodeTree; label: string }> {
  const out: Array<{ owner: OwnerRef; tree: NodeTree; label: string }> = [];
  for (const id of Object.keys(state.collections ?? {}).sort()) {
    const t = state.collections[id]?.settings?.template;
    if (t && typeof t === 'object' && t.nodes && typeof t.nodes === 'object' && Array.isArray(t.rootIds))
      out.push({ owner: { kind: 'template', id }, tree: t, label: `${state.collections[id].settings.name} layout` });
    // Its archive pages' layout, when it has one of its own.
    const a = state.collections[id]?.settings?.archiveTemplate;
    if (a && typeof a === 'object' && a.nodes && typeof a.nodes === 'object' && Array.isArray(a.rootIds))
      out.push({ owner: { kind: 'archive', id }, tree: a, label: `${state.collections[id].settings.name} archive layout` });
  }
  return out;
}

export function instancesOf(state: ProjectState, definitionId: string): Array<{ owner: OwnerRef; node: InstanceNode; label: string }> {
  const out: Array<{ owner: OwnerRef; node: InstanceNode; label: string }> = [];
  let visited = 0;
  for (const t of allTrees(state)) {
    const nodes = Object.values(t.tree.nodes);
    visited += nodes.length;
    for (const n of nodes)
      if (n.kind === 'instance' && n.definitionId === definitionId) out.push({ owner: t.owner, node: n, label: t.label });
  }
  if (countWalk) {
    countWalk('instancesOf');
    countWalk('instancesOfNodes', visited);
  }
  return out;
}

/** A placement of a component: the tree it is in, and its node there. */
export interface PlacementRef {
  owner: OwnerRef;
  nodeId: string;
}

/** Whether a value reads from somewhere else (an enclosing design's property, a list item, a collection entry), at any depth. */
function readsElsewhere(v: unknown): boolean {
  if (isBinding(v)) return true;
  if (Array.isArray(v)) return v.some(readsElsewhere);
  return !!v && typeof v === 'object' && Object.values(v).some(readsElsewhere);
}

/** A placement's own content: its property values, the lists it connects to a collection, and the page it is on. */
export interface PlacementContent {
  props: Record<string, unknown>;
  listSources?: InstanceNode['listSources'];
  /** The form questions it connects to a collection. */
  choiceSources?: InstanceNode['choiceSources'];
  /** The page it is on, whose trail a breadcrumb in it shows. */
  pageId?: string;
}

/**
 * The content a placement of `definitionId` holds of its own, as it is saved: each property the definition still
 * declares, except one bound to something (an enclosing design's property, a collection entry's field), which is known
 * only where that design or entry is shown; with the lists it connects to a collection and the page it is on. Null
 * when the node (or the tree it was in) is gone, or is no longer a placement of it.
 */
export function placementContent(state: ProjectState, definitionId: string, ref: PlacementRef): PlacementContent | null {
  let tree: NodeTree;
  try {
    tree = getTree(state, ref.owner);
  } catch {
    return null;
  }
  const node = tree?.nodes && Object.hasOwn(tree.nodes, ref.nodeId) ? tree.nodes[ref.nodeId] : undefined;
  const def = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : undefined;
  if (!node || node.kind !== 'instance' || node.definitionId !== definitionId || !def) return null;
  const out: Record<string, unknown> = {};
  const props = node.props && typeof node.props === 'object' ? node.props : {};
  for (const [name, value] of Object.entries(props))
    if (Object.hasOwn(def.properties, name) && value !== undefined && !readsElsewhere(value)) out[name] = value;
  const sources =
    node.listSources && typeof node.listSources === 'object' && !Array.isArray(node.listSources) ? node.listSources : undefined;
  const choices =
    node.choiceSources && typeof node.choiceSources === 'object' && !Array.isArray(node.choiceSources) ? node.choiceSources : undefined;
  return {
    props: out,
    ...(sources && Object.keys(sources).length ? { listSources: sources } : {}),
    ...(choices && Object.keys(choices).length ? { choiceSources: choices } : {}),
    ...(ref.owner.kind === 'page' ? { pageId: ref.owner.id } : {})
  };
}

/** How many times each definition is placed, counted the way `instancesOf` counts, in one pass over the project. */
export function placementCounts(state: ProjectState): Record<string, number> {
  // No prototype, so a definition ID such as "constructor" counts from zero like any other.
  const out: Record<string, number> = Object.create(null);
  for (const t of allTrees(state))
    for (const n of Object.values(t.tree.nodes)) if (n.kind === 'instance') out[n.definitionId] = (out[n.definitionId] ?? 0) + 1;
  return out;
}

/** Where a definition is placed: one entry per page, shared header or footer, or component design, in site order. */
export function placesOf(state: ProjectState, definitionId: string): Array<{ owner: OwnerRef; label: string; nodeIds: string[] }> {
  const out: Array<{ owner: OwnerRef; label: string; nodeIds: string[] }> = [];
  for (const u of instancesOf(state, definitionId)) {
    const last = out.at(-1);
    if (last && last.owner.kind === u.owner.kind && last.owner.id === u.owner.id) last.nodeIds.push(u.node.id);
    else out.push({ owner: u.owner, label: u.label, nodeIds: [u.node.id] });
  }
  return out;
}

export function displayName(state: ProjectState, node: GraphNode, def?: ComponentDefinition): string {
  if (node.name) return node.name;
  switch (node.kind) {
    case 'instance':
      return state.components[node.definitionId]?.name ?? 'Missing component';
    case 'text':
      // A tag a property chooses is a heading of whichever level the placement picks.
      if (isBinding(node.tag)) return 'Heading';
      return node.tag.startsWith('h') ? `Heading ${node.tag.slice(1)}` : node.rich ? 'Rich text' : 'Text';
    case 'image':
      return 'Image';
    case 'link':
      return 'Button';
    case 'icon':
      return 'Icon';
    case 'divider':
      return 'Divider';
    case 'repeat':
      return 'Repeated items';
    case 'slot':
      return `Slot: ${def?.slots?.[node.slot]?.label ?? node.slot}`;
    case 'element':
      return elementKind(node);
  }
}

/** The kind of container an element is, by its layout at all sizes, as Layers and Insert name it. */
export function elementKind(node: ElementNode): string {
  const layout = node.styles?.base?.layout;
  if (layout === 'grid') return 'Grid';
  if (layout === 'row') return 'Row';
  if (layout === 'stack') return 'Stack';
  return node.tag === 'section' ? 'Section' : 'Container';
}

const LAYOUTS = new Set(['block', 'stack', 'row', 'grid']);

/**
 * A container laid out as one (a layout chosen at some size, as every Container, Stack, Row and Grid inserted has)
 * with nothing in it yet. The editor frames it while editing, so it can be seen and picked, and Insert then puts
 * what comes next inside it. An empty element with no layout of its own (a spacer, a decorative block) is drawn as
 * it is designed.
 */
export function isEmptyLayout(node: GraphNode | undefined): node is ElementNode {
  if (node?.kind !== 'element' || !Array.isArray(node.children) || node.children.length) return false;
  return STYLE_SCOPES.some((scope) => {
    const layout: unknown = node.styles?.[scope]?.layout;
    return typeof layout === 'string' && LAYOUTS.has(layout);
  });
}

/**
 * IDs the generated site already uses: the main landmark and the header's navigation, and the ids no element may
 * have that give the theme's print and reduced-motion rules (and the editor's hiding) an id's weight.
 */
export const RESERVED_ANCHORS = new Set(['main', 'so-site-nav', 'so-print', 'so-motion', 'so-editor']);

/**
 * Anchors that would share a document with one placed in `owner`: a page renders with the shared header and
 * footer, and those render with every page. A definition is checked on its own.
 */
export function anchorsInUse(state: ProjectState, owner: OwnerRef, exceptNodeId?: string): Set<string> {
  const trees: NodeTree[] =
    owner.kind === 'component'
      ? [getTree(state, owner)]
      : [
          state.site.shell.header,
          state.site.shell.footer,
          ...(owner.kind === 'page' || owner.kind === 'template'
            ? [getTree(state, owner)]
            : [...Object.values(state.pages), ...templateTrees(state).map((t) => t.tree)])
        ];
  const out = new Set(RESERVED_ANCHORS);
  // In the shared header or footer, an anchor of a language's own version never meets one no page shows beside it.
  const apart = owner.kind === 'shell' && exceptNodeId ? shellNodesApart(state, owner.id as 'header' | 'footer', exceptNodeId) : null;
  for (const t of trees)
    for (const n of Object.values(t.nodes))
      if (n.anchor && !(t === getTree(state, owner) && n.id === exceptNodeId) && !apart?.has(n.id)) out.add(n.anchor);
  return out;
}

/**
 * The nodes of the shared header and footer that no page shows beside `nodeId` of `part` (shared/shell-languages.ts):
 * those of each version of its own one language has, where no language shows both.
 */
function shellNodesApart(state: ProjectState, part: 'header' | 'footer', nodeId: string): Set<string> {
  const out = new Set<string>();
  const parts = { header: state.site.shell.header, footer: state.site.shell.footer };
  if (!shellLanguages(parts.header).length && !shellLanguages(parts.footer).length) return out;
  const languages = [...new Set([siteLanguage(state.site), ...Object.values(state.pages).map((p) => pageLanguage(state.site, p))])];
  /** The languages whose pages show the top-level node `root` of `tree`. */
  const shownIn = (tree: NodeTree, root: string) => {
    const marks = shellLanguages(tree);
    const mark = shellLanguage(Object.hasOwn(tree.nodes, root) ? tree.nodes[root] : undefined) ?? '';
    return new Set(languages.filter((l) => shellMarkFor(marks, l, siteLanguage(state.site)) === mark));
  };
  const at = shellRootOf(parts[part], nodeId);
  if (at === null) return out;
  const mine = shownIn(parts[part], at);
  for (const tree of [parts.header, parts.footer])
    for (const root of tree.rootIds)
      if (![...shownIn(tree, root)].some((l) => mine.has(l))) for (const id of subtreeIds(tree, root)) out.add(id);
  return out;
}

/**
 * Code that places the id its placement gives it (`so_id`) as an element's id, as every theme section does, alone or
 * with a fallback (`so_id ?? 'top'`, `so_id || 'top'`).
 */
export const SO_ID_ATTR = /(?<![\w-])id\s*=\s*\{\s*so_id\s*(?:\}|\?\?|\|\|)/;

/**
 * Whether a placement's anchor reaches the page: a managed definition places it on its root (through a root that
 * places another definition, which must take it in turn), and code places it where its markup puts `id={so_id}`.
 */
export function anchorCapable(state: ProjectState, def: ComponentDefinition | undefined, depth = 0): boolean {
  if (!def || depth > 10) return false;
  if (def.kind === 'code') return SO_ID_ATTR.test(def.source ?? '');
  if (def.kind !== 'managed' || !def.tree) return false;
  const root = def.tree.nodes[def.tree.rootIds[0]];
  return root?.kind !== 'instance' || anchorCapable(state, state.components[root.definitionId], depth + 1);
}

/**
 * Code that places the entrance its placement gives it (`so_appear`) as an element's `data-appear`, as every theme
 * section does on its root.
 */
export const SO_APPEAR_ATTR = /(?<![\w-])data-appear\s*=\s*\{\s*so_appear\s*\}/;

/**
 * Code that gives `so_appear` a value of its own (a default, or one it hands on) other than `undefined`: its own
 * entrance, which `none` (passed to code as nothing) could not turn off, so its placements take none.
 */
const SO_APPEAR_OWN = /\bso_appear\s*=(?!=)(?!\s*\{?\s*undefined\s*[,}])/;

/** Whether code takes its placement's entrance: it places `data-appear={so_appear}` and gives `so_appear` nothing of its own. */
export function codeTakesEntrance(source: string | undefined): boolean {
  return SO_APPEAR_ATTR.test(source ?? '') && !SO_APPEAR_OWN.test(source ?? '');
}

/** Code that places its place in a staggered list (`so_stagger`) as an element's `data-appear-stagger`, as theme sections do. */
export const SO_STAGGER_ATTR = /(?<![\w-])data-appear-stagger\s*=\s*\{\s*so_stagger\s*\}/;

/**
 * Whether a placement's entrance reaches the page: a managed definition places it on its root (through a root that
 * places another definition, which must take it in turn; never on an image, which settles in or not by its own
 * choice), and code places it where its markup puts
 * `data-appear={so_appear}`, while it gives `so_appear` no value of its own.
 */
export function entranceCapable(state: ProjectState, def: ComponentDefinition | undefined, depth = 0): boolean {
  if (!def || depth > 10) return false;
  if (def.kind === 'code') return codeTakesEntrance(def.source);
  if (def.kind !== 'managed' || !def.tree) return false;
  const root = def.tree.nodes[def.tree.rootIds[0]];
  // An image at the root has an entrance of its own (`settle`), which its placements follow.
  if (root?.kind === 'image') return false;
  return root?.kind !== 'instance' || entranceCapable(state, state.components[root.definitionId], depth + 1);
}

/**
 * What a design chooses for its root's entrance (`appear`), which a placement shows unless it chooses its own: the root
 * container's choice, a root heading's word reveal, or, for a root that places another design, that placement's
 * choice or else its design's. `none` is a choice too: the design asks for no entrance, so the site's motion style
 * passes it by (engine/entrance.ts). Undefined: the design chooses nothing (a value the editor does not know is none,
 * as the site ignores it).
 */
export function designEntrance(state: ProjectState, def: ComponentDefinition | undefined, depth = 0): EntranceEffect | 'none' | undefined {
  if (!def || def.kind !== 'managed' || !def.tree || depth > 10) return undefined;
  const root = def.tree.nodes[def.tree.rootIds[0]];
  if (root?.kind === 'text') return revealsWords(root) ? root.appear : undefined;
  if (root?.kind !== 'element' && root?.kind !== 'instance') return undefined;
  if (root.appear === 'none' || isAppearPreset(root.appear)) return root.appear;
  return root.kind === 'instance' ? designEntrance(state, state.components[root.definitionId], depth + 1) : undefined;
}

/** Code that places its placement's lift direction (`so_appear_from`) beside its entrance, as `data-appear-from`. */
export const SO_APPEAR_FROM_ATTR = /(?<![\w-])data-appear-from\s*=\s*\{\s*so_appear_from\s*\}/;
/** Code that places its placement's wait (`so_appear_delay`) beside its entrance, as `data-appear-delay`. */
export const SO_APPEAR_DELAY_ATTR = /(?<![\w-])data-appear-delay\s*=\s*\{\s*so_appear_delay\s*\}/;

/**
 * Which of an entrance's options (`appearFrom`, the way a lift travels; `appearDelay`, its wait) a placement of `def`
 * can set: both wherever its entrance reaches the page through a design, and on code only those its markup places
 * beside `data-appear={so_appear}` (`data-appear-from={so_appear_from}`, `data-appear-delay={so_appear_delay}`).
 */
export function entranceModifiers(state: ProjectState, def: ComponentDefinition | undefined, depth = 0): { from: boolean; delay: boolean } {
  if (!def || depth > 10 || !entranceCapable(state, def)) return { from: false, delay: false };
  if (def.kind === 'code')
    return { from: placedBeside(def.source, SO_APPEAR_FROM_ATTR), delay: placedBeside(def.source, SO_APPEAR_DELAY_ATTR) };
  const root = def.tree?.nodes[def.tree.rootIds[0]];
  // A root heading takes its placement's entrance as any root does, a lift and its direction included.
  return root?.kind === 'instance' ? entranceModifiers(state, state.components[root.definitionId], depth + 1) : { from: true, delay: true };
}

/**
 * Whether code places `attr` on the same element as its placement's entrance (`data-appear={so_appear}`): the
 * observer reads an entrance's options only from the element it animates.
 */
function placedBeside(source: string | undefined, attr: RegExp): boolean {
  // An opening tag, its attribute expressions (`{a > b}`) included; markup commented out places nothing.
  const markup = (source ?? '').replace(/<!--[\s\S]*?-->/g, '');
  return [...markup.matchAll(/<[A-Za-z](?:[^<>{}]|\{(?:[^{}]|\{[^{}]*\})*\})*>/g)].some(
    ([tag]) => SO_APPEAR_ATTR.test(tag) && attr.test(tag)
  );
}

/** Whether code places its placement's lift direction (`so_appear_from`) beside its entrance. */
export const codeTakesFrom = (source: string | undefined): boolean => placedBeside(source, SO_APPEAR_FROM_ATTR);
/** Whether code places its placement's wait (`so_appear_delay`) beside its entrance. */
export const codeTakesDelay = (source: string | undefined): boolean => placedBeside(source, SO_APPEAR_DELAY_ATTR);

/**
 * What a design chooses for its root's lift direction and wait, which a placement shows unless it chooses its own:
 * its root's own, else, for a root that places another design, that placement's or its design's, each on its own.
 */
export function designModifiers(
  state: ProjectState,
  def: ComponentDefinition | undefined,
  depth = 0
): { from?: AppearFrom; delay?: AppearDelay } {
  if (!def || def.kind !== 'managed' || !def.tree || depth > 10) return {};
  const root = def.tree.nodes[def.tree.rootIds[0]];
  if (root?.kind === 'text') return isAppearDelay(root.appearDelay) ? { delay: root.appearDelay } : {};
  if (root?.kind !== 'element' && root?.kind !== 'instance') return {};
  const below = root.kind === 'instance' ? designModifiers(state, state.components[root.definitionId], depth + 1) : {};
  const from = isAppearFrom(root.appearFrom) ? root.appearFrom : below.from;
  const delay = isAppearDelay(root.appearDelay) ? root.appearDelay : below.delay;
  return { ...(from ? { from } : {}), ...(delay !== undefined ? { delay } : {}) };
}

/** The entrance a design gives its root (see designEntrance), or none: what its placements show unless they choose their own. */
export function designAppear(state: ProjectState, def: ComponentDefinition | undefined): EntranceEffect | undefined {
  const chosen = designEntrance(state, def);
  return chosen === 'none' ? undefined : chosen;
}
