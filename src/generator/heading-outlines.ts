/**
 * The heading outline: the headings a page, a shared header or footer, or a collection layout renders, in the order a
 * screen reader reads them, with the review of that outline.
 */
import { SCREEN_SIZES, type ScreenSize } from '@shared/responsive-scopes';
import { ownVisibility } from '@shared/layers';
import type { ComponentDefinition, ConditionalDefault, GraphNode, NodeTree, OwnerRef, ProjectState, ResponsiveStyles } from '@shared/types';
import { propBindingSchema } from '@shared/bindings';
import { codeTakesBlocks } from '@shared/component-props';
import {
  TEXT_TAGS,
  conditionRef,
  isBinding,
  isBindingRef,
  isComparison,
  isContainerScope,
  isEntryBinding,
  isStateRef
} from '@shared/types';
import { isTextBlock, toRichText, type RichText } from '@shared/richtext';
import { entryFieldLabel, entryValuePresent } from '@shared/entry-fields';
import { pageShell } from '@engine/tree';
import { showsPart, type ShellPart } from '@shared/page-shell';
import { rendersAsShipped, shippedAsIs } from '@engine/shipped-copy';
import { isMenuSection, menuSection } from './menu-section';
import { isScheduleSection, scheduleSection } from './schedule-section';
import { bundledOutline, headingInMarkdownOnly, itemHeadingTag, shownWhenChosen } from './shipped-outlines';
import {
  HEADING,
  codePartsHidden,
  evaluate,
  fieldSchema,
  footerColumnHeadings,
  headingText,
  hiddenInDesignEverywhere,
  placementField,
  richTextStore,
  shippedCode,
  shown,
  storedLayout,
  walkRendered,
  type PlacementField,
  type Scope
} from './checks';

// ---------------------------------------------------------------------------
// Heading outline
// ---------------------------------------------------------------------------

/** Where a heading's level is chosen: its own tag, or a property of the placement that shows it. */
export type HeadingLevelSource = { kind: 'node' } | ({ kind: 'prop' } & PlacementField);

/**
 * Where a subheading written in rich text is stored: the text node's own text, or a placement's field, with the text's
 * blocks as they show and which of them it is.
 */
export type HeadingTextSource = ({ kind: 'node' } | ({ kind: 'prop' } & PlacementField)) & { blocks: RichText; block: number };

/** One heading a page renders, in the order a screen reader's heading list reads them. */
export interface OutlineHeading {
  /** 1 for `<h1>` (the page's title) through 6. */
  level: number;
  /** Its words, as visitors read them. Empty for a heading with no words. */
  text: string;
  /** The page, or the shared header or footer, whose tree shows it. */
  owner: OwnerRef;
  /** The node in that tree: the heading's own node, or the outermost placement it is shown through. */
  nodeId: string;
  /** For a heading inside a component: the definition node showing it. */
  defNodeId?: string;
  /** Set when the placement places that definition directly: the list items it is shown for, outermost first. */
  itemPath?: string[];
  /** Shown by a component placed directly at `nodeId` (not one inside its design or a code component). */
  direct?: boolean;
  /** For a heading in a component inside the placed one: the placements from `nodeId` in, when they can be named. */
  instancePath?: string[];
  /** The declared part of its definition the heading is, if any. */
  partId?: string;
  /** A subheading written inside rich text: its level is part of the text. */
  rich?: boolean;
  /** For such a subheading, where its text can be changed from the page. Absent when it is a design's or a collection's. */
  textSource?: HeadingTextSource;
  /** Rendered more than once from this one place (slot content a component shows for each item, say). */
  repeated?: boolean;
  /** Where its level can be changed, and the levels offered there. Absent when a component's design fixes it. */
  levelSource?: HeadingLevelSource;
  levels?: number[];
  /** The field choosing its level also decides whether something on the page shows: changing it may change more. */
  levelConditions?: boolean;
  /** An item's title in a shipped section, one level below the section's heading: the section's Heading level sets it. */
  levelFromSection?: boolean;
  /** In a collection's layout, a heading that shows a field of each entry (its title, say): the field, by its label. */
  field?: string;
  /**
   * The screen sizes it shows at, in size order, where the page hides it (or a section around it) at the others.
   * Absent when it shows at every size.
   */
  sizes?: ScreenSize[];
  /**
   * Its sizes are as far as the page can tell, not certain: a component inside a section, a list's item, or code may
   * hide it at more sizes. Such a heading is never taken as a size's only remaining title when another is changed.
   */
  sizesUnsure?: boolean;
  /**
   * In a collection's entry layout, what the entry's values must be for it to show: the conditions on it and on the
   * layout's containers around it. Absent when it shows whatever the entry holds.
   */
  entryConditions?: EntryCondition[];
}

/**
 * A test of an entry's value that a heading of an entry layout shows only while it gives `holds`: whether the field
 * has a value, or (with `value`) whether it is that value, as JSON.
 */
export interface EntryCondition {
  field: string;
  value?: string;
  holds: boolean;
}

/** The entry conditions a layout node's own `when` and `unless` set, when they test the entry's values. */
function entryConditionsOf(n: GraphNode): EntryCondition[] {
  const out: EntryCondition[] = [];
  for (const [c, negate] of [
    [n.when, false],
    [n.unless, true]
  ] as const) {
    const ref = conditionRef(c);
    if (!ref || !isEntryBinding(ref) || typeof ref.$entry !== 'string') continue;
    if (!isComparison(c)) out.push({ field: ref.$entry, holds: !negate });
    else if ('eq' in c) out.push({ field: ref.$entry, value: JSON.stringify(c.eq ?? null), holds: !negate });
    else out.push({ field: ref.$entry, value: JSON.stringify(c.ne ?? null), holds: negate });
  }
  return out;
}

/** What one entry may hold for each field a layout's conditions test: no value, a value none of them names, or one they name. */
type EntryCase = Map<string, { present: boolean; value?: string }>;
/** Beyond this many cases, conditions are not read and every heading counts as shown together, as before they were. */
const MAX_ENTRY_CASES = 256;

/**
 * The cases of an entry that the headings' conditions tell apart, as tests of whether a heading shows in each. One
 * case where every heading shows when none has conditions, or there are too many to try.
 */
export function entryCases(headings: readonly OutlineHeading[]): Array<(h: OutlineHeading) => boolean> {
  const fields = new Map<string, Set<string>>();
  for (const h of headings)
    for (const c of h.entryConditions ?? []) {
      const values = fields.get(c.field) ?? fields.set(c.field, new Set()).get(c.field)!;
      if (c.value !== undefined) values.add(c.value);
    }
  let cases: EntryCase[] = [new Map()];
  for (const [field, values] of fields) {
    // A named value is there as the generated site judges it: an empty text or `false` is not, and a number field's
    // zero is there when the entry gives it and not when left at its default.
    const named = [...values].flatMap((value) => {
      const v: unknown = JSON.parse(value);
      return v === 0
        ? [
            { present: true, value },
            { present: false, value }
          ]
        : [{ present: entryValuePresent(v), value }];
    });
    // Every entry has its title. A field compared with `true` (a yes/no field) has no other value to hold.
    const other = values.has('true') ? [] : [{ present: true }];
    const options = [{ present: false }, ...other, ...named].filter((o) => field !== 'title' || o.present);
    if (cases.length * options.length > MAX_ENTRY_CASES) return [() => true];
    cases = cases.flatMap((c) => options.map((o) => new Map(c).set(field, o)));
  }
  return cases.map(
    (c) => (h) =>
      (h.entryConditions ?? []).every((t) => {
        const o = c.get(t.field)!;
        return (t.value === undefined ? o.present : o.value === t.value) === t.holds;
      })
  );
}

/** Whether two headings of an outline can show on one page: no entry can hold what one needs and the other rules out. */
export function showTogether(a: OutlineHeading, b: OutlineHeading): boolean {
  if (!a.entryConditions?.length || !b.entryConditions?.length) return true;
  return entryCases([a, b]).some((shows) => shows(a) && shows(b));
}

const levelOf = (tag: unknown) => (typeof tag === 'string' && HEADING.test(tag) ? Number(tag[1]) : 0);
const TEXT_TAG_SET = new Set<string>(TEXT_TAGS);
export const SIZES = SCREEN_SIZES;

/** Whether one size's styles show an element the base hides: unhidden, or given a display by a layout or custom CSS. */
export function showsAt(at: unknown): boolean {
  // A hand-edited document may hold anything here; only an object of styles applies.
  if (!at || typeof at !== 'object' || Array.isArray(at)) return false;
  const st = at as Record<string, unknown>;
  if (st.hidden === false) return true;
  if (st.hidden === true) return false;
  return st.layout !== undefined || (typeof st.customCss === 'string' && /(^|[;{\s])display\s*:/i.test(st.customCss));
}

/** Whether styles hide an element at every size: hidden at the base size, and shown again at none. */
export const hiddenEverywhere = (...layers: Array<ResponsiveStyles | undefined>) => {
  const valid = layers.filter((l): l is ResponsiveStyles => !!l && typeof l === 'object');
  const base = (l: ResponsiveStyles) => (l.base && typeof l.base === 'object' ? l.base.hidden : undefined);
  return valid.some((l) => base(l) === true) && !valid.some((l) => SIZES.some((z) => showsAt(l[z])));
};

/** The tag a text node renders, as the generator decides it: a bound tag's value when it is one of its choice's text tags, else the choice's default. */
export function renderedTag(
  n: GraphNode & { kind: 'text' },
  scope: Scope,
  def: ComponentDefinition | undefined
): { tag: string; levels?: number[] } {
  // An item's title in a shipped section's design: one level below the heading its placement chooses.
  const item = itemHeadingTag(n, scope.props);
  if (item) return { tag: item };
  if (!isBinding(n.tag)) return { tag: TEXT_TAG_SET.has(n.tag) ? n.tag : 'p' };
  const b = n.tag;
  const schema =
    '$prop' in b ? (def ? propBindingSchema(def.properties, b) : undefined) : '$item' in b ? scope.fields?.[b.$item] : undefined;
  const options = schema?.type === 'enum' ? schema.options.map((o) => o.value).filter((o) => TEXT_TAG_SET.has(o)) : [];
  const fallback = schema?.type === 'enum' && options.includes(schema.default) ? schema.default : (options[0] ?? 'p');
  const v = evaluate(b, scope);
  return { tag: typeof v === 'string' && options.includes(v) ? v : fallback, levels: options.map(levelOf).filter(Boolean) };
}

/**
 * The headings a page renders, in order, and whether it places code whose headings cannot be read here. Headings
 * hidden at every size are left out, as screen readers never reach them.
 */
function collectHeadings(
  state: ProjectState,
  pageId: string,
  shell: boolean
): { outline: OutlineHeading[]; uninspected: boolean; uninspectedAt: ScreenSize[]; breaks: number[] } {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  if (!page) return { outline: [], uninspected: false, uninspectedAt: [], breaks: [] };
  const trees: Array<[OwnerRef, NodeTree]> = [[{ kind: 'page', id: page.id }, page]];
  // The shared header and footer the page shows, each in its place around the page's own content.
  if (shell && showsPart(page, 'header')) trees.unshift([{ kind: 'shell', id: 'header' }, pageShell(state, page, 'header')]);
  if (shell && showsPart(page, 'footer')) trees.push([{ kind: 'shell', id: 'footer' }, pageShell(state, page, 'footer')]);
  return headingsIn(state, trees);
}

/** The headings of a collection layout (an entry or index layout), as every page it shows renders them. */
export function layoutHeadings(state: ProjectState, owner: OwnerRef, tree: NodeTree): OutlineHeading[] {
  // A heading bound to the entry (its title, say) has its words only once an entry fills it in, so it is never empty here.
  const bound = (h: OutlineHeading) => {
    const n = Object.hasOwn(tree.nodes, h.nodeId) ? tree.nodes[h.nodeId] : undefined;
    return !h.text && (!!h.field || (n?.kind === 'text' && isBindingRef(n.text)));
  };
  return headingsIn(state, [[owner, tree]]).outline.filter((h) => !bound(h));
}

/** The headings of the shared header or footer, as every page showing it renders them (see headingOutline). */
export function partHeadings(state: ProjectState, part: ShellPart): OutlineHeading[] {
  return headingsIn(state, [[{ kind: 'shell', id: part }, state.site.shell[part]]]).outline;
}

const parentsOf = new WeakMap<ComponentDefinition, Map<string, string>>();
/**
 * The declared part (other than the root) a node of a shipped section's design is, or is the nearest one inside: the
 * part a click on it in the canvas selects, as a team member's name heading inside its `name` part.
 */
const enclosingPart = (def: ComponentDefinition, nodeId: string): string | undefined => partsAround(def, nodeId)[0];

/** A node of a design and the nodes around it, from it out to the design's root. */
function pathOut(def: ComponentDefinition, nodeId: string): string[] {
  let parents = parentsOf.get(def);
  if (!parents) {
    parents = new Map();
    for (const [id, n] of Object.entries(def.tree?.nodes ?? {}))
      for (const c of 'children' in n && Array.isArray(n.children) ? n.children : []) parents.set(c, id);
    parentsOf.set(def, parents);
  }
  const out: string[] = [];
  // A hand-edited design may list a node as its own ancestor: each is visited once.
  for (let at: string | undefined = nodeId; at && !out.includes(at); at = parents.get(at)) out.push(at);
  return out;
}

/** The declared parts (other than the root) a node of a design is or is inside, the nearest first. */
function partsAround(def: ComponentDefinition, nodeId: string): string[] {
  const out: string[] = [];
  for (const at of pathOut(def, nodeId)) {
    const partId = Object.entries(def.parts ?? {}).find(([, part]) => part.nodeId === at)?.[0];
    if (partId && partId !== 'root') out.push(partId);
  }
  return out;
}

/** A style record's custom CSS, when it is text (a hand-edited file may hold anything there). */
const cssOf = (st: object) => {
  const css = (st as Record<string, unknown>).customCss;
  return typeof css === 'string' ? css : '';
};

/**
 * Custom CSS whose effect on whether an element shows the page cannot read: a display that is not one plain keyword a
 * browser applies (a variable, a typo or several values), or a visibility that hides it.
 */
const opaqueCss = (css: unknown) =>
  // A display or visibility in custom CSS: what the stylesheet keeps of it, and what wins, is not read here (the generator
  // drops a record it cannot use, and a browser ignores a value it does not know).
  typeof css === 'string' && /(?:^|[;{\s])(?:display|(?:content-)?visibility)\s*:/i.test(css);

/** Whether styles hide an element at some size, or could: any visibility setting, or custom CSS that hides it. */
export const mayHide = (styles: unknown) =>
  !!styles &&
  typeof styles === 'object' &&
  Object.values(styles).some((st) => {
    if (!st || typeof st !== 'object') return false;
    const { hidden, customCss } = st as Record<string, unknown>;
    return hidden !== undefined || (typeof customCss === 'string' && /display\s*:\s*none/i.test(customCss)) || opaqueCss(customCss);
  });

/**
 * Whether styles may hide an element where the page's screen sizes cannot tell: in a width range of the query container
 * around it or an interactive state, or through custom CSS whose effect cannot be read.
 */
const unreadHide = (...all: unknown[]): boolean => {
  const records = all
    .flatMap((styles) => (styles && typeof styles === 'object' ? Object.entries(styles) : []))
    .filter((e): e is [string, Record<string, unknown>] => !!e[1] && typeof e[1] === 'object');
  // A rule for a width range of the query container around it, or an interactive state.
  const unsized = ([scope, st]: [string, Record<string, unknown>]) =>
    (isContainerScope(scope.split(':')[0]) || scope.includes(':')) && Object.keys(st).length > 0;
  return (
    // Where it hides at some screen size, a visibility setting beside custom CSS that sets a display, or any rule for a
    // container width or a state (an arrangement there writes a display too): which wins where is the stylesheet's to say.
    (records.some(([, st]) => st.hidden !== undefined) && records.some(([, st]) => /display\s*:/i.test(cssOf(st)))) ||
    (all.some(mayHide) && records.some(unsized)) ||
    records.some(([scope, st]) => (unsized([scope, st]) && mayHide({ [scope]: st })) || opaqueCss(st.customCss))
  );
};

/** Whether a node may hide what is inside it in a way its styles at each screen size do not say: a disclosure or dialog shut until opened, or styles read above. */
const hidesUnread = (n: GraphNode): boolean =>
  // A condition on UI state, which a visitor's choice (a disclosure's, say) may turn off after the page opens.
  isStateRef(conditionRef(n.when)) ||
  isStateRef(conditionRef(n.unless)) ||
  // A tag a binding chooses could be a disclosure too.
  (n.kind === 'element' && (typeof n.tag !== 'string' || n.tag === 'details' || !!n.overlay)) ||
  unreadHide(n.styles) ||
  // A placement's part overrides together: two parts may name one element, so one's rule may undo another's hide.
  (n.kind === 'instance' && unreadHide(...Object.values(n.overrides ?? {})));

/**
 * Whether nothing in a design between its root and a node (that node included) hides it at some sizes by itself or
 * through an option: the sizes its placement's parts show at are then the node's own.
 */
function plainPath(def: ComponentDefinition, nodeId: string): boolean {
  const nodes = def.tree?.nodes ?? {};
  const options = Object.values(def.variantAxes ?? {}).flatMap((a) => Object.values(a?.options ?? {}));
  return pathOut(def, nodeId).every(
    (id) =>
      Object.hasOwn(nodes, id) && !mayHide(nodes[id].styles) && !hidesUnread(nodes[id]) && !options.some((o) => mayHide(o?.styles?.[id]))
  );
}

/** Whether anything inside a node could show a heading: heading text, rich text, or a placed component. */
function mayShowHeadings(tree: NodeTree, n: GraphNode, seen = new Set<string>()): boolean {
  if (seen.has(n.id)) return false;
  seen.add(n.id);
  if (n.kind === 'instance' || n.kind === 'slot') return true;
  if (n.kind === 'text') return !!n.rich || !!levelOf(n.tag) || isBinding(n.tag);
  const kids = 'children' in n && Array.isArray(n.children) ? n.children : [];
  return kids.some((id) => Object.hasOwn(tree.nodes, id) && mayShowHeadings(tree, tree.nodes[id], seen));
}

/** Where a heading of the outline is selected and its words edited from: the node it is, and its part and item in a design. */
function located(
  owner: OwnerRef,
  n: GraphNode,
  scope: Scope,
  reportId: string,
  inDef: boolean,
  def: ComponentDefinition | undefined,
  outlined: boolean
) {
  const where: Pick<OutlineHeading, 'owner' | 'nodeId' | 'defNodeId' | 'itemPath' | 'direct' | 'instancePath' | 'partId'> = {
    owner,
    nodeId: reportId
  };
  if (inDef) {
    where.defNodeId = n.id;
    where.direct = !!scope.placement;
    if (scope.placement && scope.path?.length) where.itemPath = scope.path;
    // A heading in a component inside the placed one is selected through the placements between, when no list
    // item is on the way (those are named by the item, not by the path).
    const trail = (scope.trail ?? '').split('/').filter(Boolean);
    // A shipped section's code has none of the design's nodes to select: its placement is selected instead.
    if (!outlined && !scope.placement && trail.length > 1 && !trail.some((t) => t.includes('[')) && !scope.path?.length)
      where.instancePath = trail;
    const partId = def && (outlined ? enclosingPart(def, n.id) : Object.entries(def.parts).find(([, part]) => part.nodeId === n.id)?.[0]);
    if (partId) where.partId = partId;
  }
  return where;
}

/** The headings `trees` render in turn, as collectHeadings reads them, and whether code among them shows headings that cannot be read. */
function headingsIn(
  state: ProjectState,
  trees: Array<[OwnerRef, NodeTree]>
): {
  outline: OutlineHeading[];
  uninspected: boolean;
  uninspectedAt: ScreenSize[];
  breaks: number[];
  breakConditions: Array<EntryCondition[] | undefined>;
} {
  const out: OutlineHeading[] = [];
  let uninspected = false;
  // The sizes that code whose headings cannot be read shows at: a title may be among them there.
  const uninspectedAt = new Set<ScreenSize>();
  // Where an entry's own text shows, in a collection's layout: its headings are the entry's, so before them is not known.
  const breaks: number[] = [];
  // In an entry layout, the entry conditions each break shows under, in step with `breaks`.
  const breakConditions: Array<EntryCondition[] | undefined> = [];
  // `own`: the entry's field the break shows. Shown only while it has a value, it is a break for every entry: one
  // without the text was never judged across it.
  const brk = (own?: string) => {
    breaks.push(out.length);
    const c = entryShows.flat().filter((t) => t.field !== own);
    breakConditions.push(c.length ? c : undefined);
  };
  // The headings shown through each slot: a slot shown again (by a second slot of that name) repeats them.
  const bySlot = new Map<string, OutlineHeading[]>();
  let showing: ScreenSize[][] = [];
  // The page placements around the node being walked (slot content is walked inside the placement showing it), and
  // the page nodes around it that may hide it where their screen-size styles do not say (hidesUnread): either may hide
  // a heading where the page's screen sizes cannot tell.
  let around: Array<{ placement?: string; container: boolean }> = [];
  let walking: NodeTree | undefined;
  // In an entry layout, the entry conditions of the layout's nodes around the node being walked, it included.
  let entryShows: EntryCondition[][] = [];
  const add = (h: OutlineHeading, scope: Scope, sizeParts?: string[], known = false) => {
    const conditions = entryShows.flat();
    if (conditions.length) h.entryConditions = conditions;
    let sizes: readonly ScreenSize[] = showing[showing.length - 1] ?? SIZES;
    // The parts of a section placed on the page that the heading is or is inside, as the placement shows them: its
    // heading, or the container around it, hidden on phones, say. Not for a list's items, which each may show a part
    // again where the placement hides it for all of them.
    const listed = !!(h.itemPath?.length || scope.item || scope.multiple);
    const inst = walking && Object.hasOwn(walking.nodes, h.nodeId) ? walking.nodes[h.nodeId] : undefined;
    if (!listed && inst?.kind === 'instance') {
      let parts = sizeParts ?? (h.direct && h.partId ? [h.partId] : []);
      // A heading of a component placed inside the section's design: the parts around that inner placement.
      const trail = (scope.trail ?? '').split('/').filter(Boolean);
      const outer = Object.hasOwn(state.components, inst.definitionId) ? state.components[inst.definitionId] : undefined;
      if (!sizeParts && !h.direct && outer && trail.length > 1 && trail[0] === h.nodeId && !trail[1].includes('['))
        parts = partsAround(outer, trail[1]);
      let left = sizes;
      for (const part of parts) {
        const off = ownVisibility(state, inst, part).hiddenAt;
        left = left.filter((z) => !off.includes(z));
      }
      // Hidden at every size by its parts: as on a page node, kept, as not certain.
      if (left.length) sizes = left;
      else h.sizesUnsure = true;
    }
    // Shown through a design's slot: the design around the slot may hide it at sizes the page cannot read.
    const inSlot = around.some((a) => a.placement && a.placement !== h.nodeId);
    if (listed || !known || inSlot || around.some((a) => a.container) || scope.slots?.length || scope.shownIn) h.sizesUnsure = true;
    // Sizes are given only where they are certain. A heading whose sizes are not is read as shown at every size, as
    // before sizes were read at all: what hides it may show it more widely than the page can tell, so it is never
    // read as missing where another title shows, and never counted as the title left at a size.
    if (!h.sizesUnsure && sizes.length < SIZES.length) h.sizes = [...sizes];
    // Slot content a design shows inside a list renders once per item; a code component's is taken as shown once.
    if (scope.multiple && !scope.codeSlot) h.repeated = true;
    for (const slot of scope.slots ?? []) {
      const list = bySlot.get(slot);
      if (list) list.push(h);
      else bySlot.set(slot, [h]);
    }
    out.push(h);
  };
  // Placement fields a design's conditions read: a heading level chosen by one of them decides more than the level.
  const fieldKey = (owner: OwnerRef, nodeId: string, f: PlacementField) =>
    JSON.stringify([owner.kind, owner.id, nodeId, f.prop, f.itemId ?? null, f.field ?? null]);
  const conditions = new Set<string>();
  for (const [owner, tree] of trees) {
    // Page nodes hidden at every size, from the outermost one in: nothing inside them renders for anyone.
    const hiding: boolean[] = [];
    let hidden = 0;
    // The sizes the page node being walked shows at, with every page node around it: a section hidden on phones
    // hides its headings there, whatever their own styles say.
    showing = [[...SIZES]];
    around = [];
    entryShows = [];
    walking = tree;
    walkRendered(state, tree, {
      // Every first-party theme's sections that render exactly as a release ships them, through the designs their
      // release's outline makes for their markup, as the Markdown copies read them (#6331). Other code stays unread.
      outline: (def) => bundledOutline(state, def),
      // A collection's layout shows each entry's values in the sections it places: a heading given the entry's title.
      entryValues: owner.kind === 'template' || owner.kind === 'archive',
      // In the design read for a shipped section (not a stored definition): a part hidden at every size, by itself, a
      // part around it or its placement's styles for those parts, and a tab's panel other than the one open at first.
      prune: (n, scope, _reportId, def) => {
        if (!def?.tree || def.tree.nodes[n.id] !== n || state.components[def.id] === def) return false;
        const list = shownWhenChosen(n);
        const items = list ? scope.props?.[list] : undefined;
        if (list && (!Array.isArray(items) || !scope.item || items[0]?.id !== scope.item.id)) return true;
        return hiddenInDesignEverywhere(def, n.id, scope);
      },
      enter: (n) => {
        // An entry's page renders an entry layout's node only while its conditions hold for that entry.
        entryShows.push(owner.kind === 'template' ? entryConditionsOf(n) : []);
        // A collection loop the walk does not list (an index's cards): its headings are each entry's, so before them is not known.
        if (n.kind === 'repeat' && mayShowHeadings(tree, n)) brk();
        const off = ownVisibility(state, n).hiddenAt;
        const outer = showing[showing.length - 1];
        const sizes = outer.filter((z) => !off.includes(z));
        // Left out only where its own styles hide it at every size. Where the sizes read here leave it none otherwise,
        // the stylesheet may still show it: it keeps the sizes around it, as not certain.
        const hides = hiddenEverywhere(n.styles, n.kind === 'instance' ? n.overrides?.root : undefined);
        showing.push(sizes.length ? sizes : outer);
        around.push({
          ...(n.kind === 'instance' ? { placement: n.id } : {}),
          container: hidesUnread(n) || (!sizes.length && !hides)
        });
        hiding.push(hides);
        if (hides) hidden++;
      },
      leave: () => {
        entryShows.pop();
        showing.pop();
        around.pop();
        if (hiding.pop()) hidden--;
      },
      again: (slot) => {
        for (const h of bySlot.get(slot) ?? []) h.repeated = true;
      },
      node: (n, scope, reportId, inDef) => {
        if (!inDef) return;
        for (const ref of [conditionRef(n.when), conditionRef(n.unless)]) {
          const f = placementField(ref, scope);
          if (f) conditions.add(fieldKey(owner, reportId, f));
        }
      },
      // A team member's name with a profile to go to: a link inside the heading the markup gives every name.
      link: (n, scope, reportId, inDef, _ownId, def) => {
        const tag = hidden ? undefined : itemHeadingTag(n, scope.props);
        const level = tag ? levelOf(tag) : 0;
        const label = level ? evaluate(n.label, scope) : undefined;
        if (!level || (typeof label !== 'string' && typeof label !== 'number')) return;
        const where = located(owner, n, scope, reportId, inDef, def, true);
        add(
          { level, text: String(label).replace(/\s+/g, ' ').trim(), ...where, ...(where.direct ? { levelFromSection: true } : {}) },
          scope,
          where.direct && def ? partsAround(def, n.id) : undefined,
          !inDef || (!!where.direct && !!def && plainPath(def, n.id))
        );
      },
      text: (n, scope, reportId, inDef, def) => {
        if (hidden) return;
        // The design read for a shipped section, not the definition itself: its markup is what the page shows.
        const outlined = !!def && state.components[def.id] !== def;
        if (outlined && headingInMarkdownOnly(n)) return;
        const where = located(owner, n, scope, reportId, inDef, def, outlined);
        const parts = where.direct && def ? partsAround(def, n.id) : undefined;
        // The page's own heading, or one of a section placed on it with nothing in its design hiding it at some sizes.
        const known = !inDef || (!!where.direct && !!def && plainPath(def, n.id));
        if (n.rich) {
          const v = evaluate(n.text, scope);
          // A section's code is handed its rich text as paragraphs unless the field asks for blocks: no subheading renders.
          const b = n.text;
          const flat =
            outlined &&
            !!def &&
            !codeTakesBlocks(
              isBinding(b)
                ? '$prop' in b
                  ? propBindingSchema(def.properties, b)
                  : '$item' in b
                    ? scope.fields?.[b.$item]
                    : undefined
                : undefined
            );
          if (flat) return;
          // An entry's own text, shown here or given to the section showing it.
          if (isEntryBinding(v)) brk(v.$entry);
          else if (isEntryBinding(n.text) && !Array.isArray(v) && typeof v !== 'string') brk(n.text.$entry);
          const blocks = Array.isArray(v) || typeof v === 'string' ? toRichText(v) : [];
          const store = richTextStore(state, tree, n, scope, reportId, inDef, blocks);
          blocks.forEach((block, i) => {
            const level = levelOf(block.type);
            if (!level || !isTextBlock(block)) return;
            // Text keeps only Heading 3 and 4 on a page, so those are the levels one can be changed between.
            const source = store && (level === 3 || level === 4) ? { textSource: { ...store, blocks, block: i }, levels: [3, 4] } : {};
            add(
              {
                level,
                text: block.spans
                  .map((s) => s.text)
                  .join('')
                  .replace(/\s+/g, ' ')
                  .trim(),
                ...where,
                rich: true,
                ...source
              },
              scope,
              parts,
              known
            );
          });
          return;
        }
        const shown = renderedTag(n, scope, def);
        const level = levelOf(shown.tag);
        if (!level) return;
        const heading: OutlineHeading = { level, text: headingText(n, scope), ...where };
        // Its section placed here: the section's Heading level, in the Inspector, is what changes it.
        if (where.direct && itemHeadingTag(n, scope.props)) heading.levelFromSection = true;
        // An entry's field, shown here or given to the section showing it.
        const from = isEntryBinding(n.text) ? n.text : evaluate(n.text, scope);
        if (!heading.text && isEntryBinding(from)) heading.field = from.$entry;
        if (!inDef) {
          if (!isBinding(n.tag)) Object.assign(heading, { levelSource: { kind: 'node' }, levels: [1, 2, 3, 4, 5, 6] });
        } else {
          // A design's heading takes its level from a choice its placement makes, read through any designs between:
          // the levels offered are the placement's options that this heading can render.
          const f = placementField(n.tag, scope);
          const schema = f && fieldSchema(state, tree, reportId, f);
          const levels =
            schema?.type === 'enum' ? schema.options.map((o) => levelOf(o.value)).filter((l) => l && shown.levels?.includes(l)) : [];
          if (f && levels.length) Object.assign(heading, { levelSource: { kind: 'prop', ...f }, levels });
        }
        add(heading, scope, parts, known);
      },
      code: (def, props, reportId, _placement, n, scope, inDef) => {
        if (hidden) return;
        // As the app ships them: the plan comparison shows its heading at the level its placement chooses, and the
        // layouts and compact video, map and embed show no heading of their own.
        const asShipped = shippedAsIs(def) ? def.componentId : undefined;
        const compare = asShipped === 'pricing.compare';
        if (
          asShipped === 'layout.section' ||
          asShipped === 'layout.split' ||
          asShipped === 'block.video' ||
          asShipped === 'block.map' ||
          asShipped === 'block.embed' ||
          asShipped === 'block.audio'
        )
          return;
        const which = compare ? asShipped : shippedCode(state, def);
        // Code whose headings are not known here: the page's review cannot say it has no title, nor that a level is
        // skipped across it.
        const unread = () => {
          if (owner.kind === 'shell') return;
          uninspected = true;
          // At the sizes it shows at, or every size where what hides it there cannot all be read.
          // At every size: a hide on its placement reaches only the element the code gives the placement's class.
          for (const z of SIZES) uninspectedAt.add(z);
          brk();
        };
        if (!which && !isMenuSection(def) && !isScheduleSection(def)) unread();
        const heading = (text: unknown, level: number, extra: Partial<OutlineHeading> = {}) => {
          const field = isEntryBinding(text) ? text.$entry : undefined;
          const words = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
          if (!level || (!words && !field)) return;
          // Placed on the page, its heading part as the placement shows it, also where the outline selects the placement.
          const part = extra.partId ?? (!inDef && def.parts && Object.hasOwn(def.parts, 'heading') ? 'heading' : undefined);
          add(
            {
              level,
              text: words,
              owner,
              nodeId: reportId,
              ...(inDef ? { direct: false } : {}),
              ...(field ? { field } : {}),
              ...extra
            },
            scope,
            inDef || !part ? undefined : [part]
          );
        };
        // The Menu's and the Schedule's own heading: the entry's field it is given, or its words.
        const given = (text: string) => (isEntryBinding(props.heading) && !codePartsHidden(def, n, ['heading']) ? props.heading : text);
        // The footer's column headings: each column of links that has some, then the contact details', each shown with
        // its words. Its one-row layout hides them all at every size.
        if (which === 'shell.footer') {
          const layout = n.variants?.layout;
          if ((isBinding(layout) ? evaluate(layout, scope) : layout) === 'minimal') return;
          if (shown(props.links, state)) for (const prop of footerColumnHeadings(props.links)) heading(props[prop], 2);
          if (shown(props.contact, state)) heading(props.contactHeading, 2);
          return;
        }
        // The Menu / price list shows its heading at the level its placement chooses, and each category's one below it.
        if (isMenuSection(def)) {
          if (codePartsHidden(def, n, ['root'])) return;
          const menu = menuSection(def, props, n);
          const at = (partId: string) => (inDef ? {} : { direct: true, partId });
          heading(
            given(menu.heading),
            levelOf(props.headingLevel),
            inDef ? {} : { ...at('heading'), levelSource: { kind: 'prop', prop: 'headingLevel' }, levels: [1, 2, 3, 4, 5, 6] }
          );
          for (const group of menu.groups)
            heading(group.label, menu.categoryLevel, inDef ? {} : { ...at('category'), levelFromSection: true });
          return;
        }
        // The Schedule likewise, with each run's day one level below its own heading (#4206).
        if (isScheduleSection(def)) {
          if (codePartsHidden(def, n, ['root'])) return;
          const schedule = scheduleSection(def, props, n);
          const at = (partId: string) => (inDef ? {} : { direct: true, partId });
          heading(
            given(schedule.heading),
            levelOf(props.headingLevel),
            inDef ? {} : { ...at('heading'), levelSource: { kind: 'prop', prop: 'headingLevel' }, levels: [1, 2, 3, 4, 5, 6] }
          );
          for (const day of schedule.days) heading(day.label, schedule.dayLevel, inDef ? {} : { ...at('day'), levelFromSection: true });
          return;
        }
        if (compare) {
          // Left out with its part, or the whole section, where the placement hides it at every size.
          if (codePartsHidden(def, n, ['root', 'heading'])) return;
          const level = levelOf(props.headingLevel);
          // Placed on the page, its heading is the part its contract declares, selected as a click on the canvas selects it.
          const part = Object.hasOwn(def.parts, 'heading') ? { direct: true, partId: 'heading' } : {};
          return heading(
            props.heading,
            level,
            inDef ? {} : { ...part, levelSource: { kind: 'prop', prop: 'headingLevel' }, levels: [1, 2, 3, 4, 5, 6] }
          );
        }
        // Packed Foundation introductions and content sections expose their heading level as a property.
        const packedHeading = which === 'intro.page' || which === 'content.text' || which === 'content.media';
        if (packedHeading) return heading(props.heading, levelOf(props.headingLevel));
        const fixed =
          which === 'block.signup'
            ? 3
            : which === 'contact.form' ||
                which === 'shop.product-grid' ||
                which === 'data.table' ||
                which === 'media.video' ||
                which === 'media.map' ||
                which === 'media.embed' ||
                which === 'media.audio'
              ? 2
              : 0;
        // The release's forms, table, video, map and embed take their heading's level from their placement, set from the outline
        // where the placement is the page's own.
        // Left out where its placement inside a design hides it at every size, as the Markdown copy leaves it out.
        if (fixed && rendersAsShipped(def)) {
          if (codePartsHidden(def, n, ['root', 'heading'])) return;
          return heading(
            props.heading,
            levelOf(props.headingLevel) || fixed,
            inDef ? {} : { levelSource: { kind: 'prop', prop: 'headingLevel' }, levels: [1, 2, 3, 4, 5, 6] }
          );
        }
        // Another theme's form, table or player renders its heading at whatever level its own code gives it, which is
        // not read here (#6444): no level is guessed for it. Its parts are not read either, so a hidden heading part may
        // leave another heading of its code showing.
        if (fixed) unread();
      }
    });
  }
  for (const h of out)
    if (
      h.levelSource?.kind === 'prop' &&
      (conditions.has(fieldKey(h.owner, h.nodeId, h.levelSource)) || readByDesign(state, h.owner, h.nodeId, h.levelSource))
    )
      h.levelConditions = true;
  return { outline: out, uninspected, uninspectedAt: SIZES.filter((z) => uninspectedAt.has(z)), breaks, breakConditions };
}

/**
 * Whether the design a placement places reads one of its fields in a condition, whether that node shows now or not:
 * the walk only sees the conditions of what renders, and changing the field could reveal what does not.
 */
function readByDesign(state: ProjectState, owner: OwnerRef, nodeId: string, f: PlacementField): boolean {
  const settings =
    (owner.kind === 'template' || owner.kind === 'archive') && Object.hasOwn(state.collections ?? {}, owner.id)
      ? state.collections[owner.id].settings
      : undefined;
  const tree =
    owner.kind === 'page'
      ? state.pages[owner.id]
      : owner.kind === 'shell'
        ? state.site.shell[owner.id as 'header' | 'footer']
        : owner.kind === 'template'
          ? settings?.template
          : owner.kind === 'archive'
            ? settings?.archiveTemplate
            : undefined;
  const inst = tree && Object.hasOwn(tree.nodes, nodeId) ? tree.nodes[nodeId] : undefined;
  const def =
    inst?.kind === 'instance' && Object.hasOwn(state.components, inst.definitionId) ? state.components[inst.definitionId] : undefined;
  // A first-party section's code is read through its release's outline, as the walk reads it.
  const design = def?.kind === 'code' ? (bundledOutline(state, def) ?? def) : def;
  // The property itself, and every property whose default follows it (through a conditional default, at any remove):
  // changing it changes what they show too.
  const props = new Set(f.itemId ? [] : [f.prop]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, schema] of Object.entries(def?.properties ?? {}))
      if (
        !props.has(name) &&
        // A hand-edited file may hold anything here.
        [(schema as { conditionalDefaults?: unknown }).conditionalDefaults].flat().some((d) => {
          const when = (d as Partial<ConditionalDefault> | null)?.when as Record<string, unknown> | undefined;
          return !!when && typeof when === 'object' && typeof when.prop === 'string' && props.has(when.prop);
        })
      ) {
        props.add(name);
        grew = true;
      }
  }
  const reads = (c: unknown) => {
    const ref = conditionRef(c);
    return (
      !!ref &&
      (f.itemId
        ? '$item' in ref && ref.$item === f.field
        : '$prop' in ref &&
          props.has(ref.$prop) &&
          (ref.$prop !== f.prop || f.field === undefined || ref.field === undefined || ref.field === f.field))
    );
  };
  return Object.values(design?.tree?.nodes ?? {}).some((n) => reads(n.when) || reads(n.unless));
}

/**
 * The headings a page renders, shared header and footer included when it shows them, read the way the generated
 * markup renders them: a heading whose condition fails, or that is hidden at every size, is left out, and one inside
 * a list is listed once per item. Each says where its level is chosen when an author can change it.
 */
export function headingOutline(state: ProjectState, pageId: string): OutlineHeading[] {
  return collectHeadings(state, pageId, true).outline;
}

/** What a page's headings ask its author to review. Indexes are positions in the outline. */
export interface HeadingReview {
  /** The page's own Heading 1s: its title, or more than one where only one is meant. */
  titles: number[];
  /**
   * The Heading 1s that are another title at some size: shown where an earlier one (or the website's own) is, or
   * shown more than once. A subset of `titles`.
   */
  extra: number[];
  /** More Heading 1s than one at some size: a heading rendered more than once counts each time. */
  extraTitles: boolean;
  /** The sizes that have more than one Heading 1, in size order. */
  overlaps: ScreenSize[];
  /** The page has content but no Heading 1 at some size. */
  missingTitle: boolean;
  /** The sizes no Heading 1 shows at, in size order (every size when the page has none), where code that cannot be read shows nothing either. */
  titleGaps: ScreenSize[];
  /**
   * Headings more than one level below the heading before them, and the level that would follow on from it. `varies`:
   * in an entry layout, entries reach it from headings of different levels, so no one level suits them all.
   */
  skips: Array<{ index: number; after: number; suggest: number; varies?: boolean }>;
  /** The website gives these headings' page its Heading 1 above them (a collection's index): every one listed is another. */
  titled?: boolean;
}

/** The sizes a heading of the outline shows at. */
export const headingSizes = (h: OutlineHeading): readonly ScreenSize[] => h.sizes ?? SIZES;

/** How many titles each heading counts as: a heading rendered more than once counts twice, as any second title does. */
export const titleWeight = (h: OutlineHeading) => (h.repeated ? 2 : 1);

/**
 * Review a page's outline the way a screen reader's heading list presents it, at each screen size: one Heading 1 as
 * the page's title, and each heading at most one level below the one before it. A page that shows one hero on phones
 * and another elsewhere has one title at every size. Only the page's own headings count: the shared header and footer
 * are the same on every page, so they neither give a page its title nor leave a gap in its outline.
 */
export function reviewHeadings(
  outline: OutlineHeading[],
  hasContent: boolean,
  uninspected = false,
  opts: {
    titled?: boolean;
    breaks?: number[];
    /** In an entry layout, the entry conditions each of `breaks` shows under. */
    breakConditions?: Array<EntryCondition[] | undefined>;
    uninspectedAt?: readonly ScreenSize[];
  } = {}
): HeadingReview {
  const own = outline.map((h, index) => ({ h, index })).filter(({ h }) => h.owner.kind !== 'shell');
  const titles = own.filter(({ h }) => h.level === 1).map(({ index }) => index);
  // Each entry an entry layout's conditions tell apart is read on its own: headings no one entry shows together are
  // never counted as one page's (#6919). An outline with no such conditions is one case.
  const extra = new Set<number>();
  const overlapping = new Set<ScreenSize>();
  const skipAt = new Map<number, HeadingReview['skips'][number]>();
  // A break's conditions are read as a heading's: an entry's text only some entries show hides no step for the others.
  const breakAt = (opts.breaks ?? []).map((at, k) => ({ at, as: { entryConditions: opts.breakConditions?.[k] } as OutlineHeading }));
  // Titles are read for the entries their own conditions tell apart, which a lower heading's or a break's never change.
  for (const shows of entryCases(titles.map((i) => outline[i]))) {
    // The titles each size shows so far, the website's own first.
    const count = new Map<ScreenSize, number>(SIZES.map((z) => [z, opts.titled ? 1 : 0]));
    for (const i of titles) {
      const h = outline[i];
      if (!shows(h)) continue;
      const sizes = headingSizes(h);
      if (h.repeated || sizes.some((z) => count.get(z)! > 0)) extra.add(i);
      for (const z of sizes) count.set(z, count.get(z)! + titleWeight(h));
    }
    for (const z of SIZES) if (count.get(z)! > 1) overlapping.add(z);
  }
  const afters = new Map<number, Set<number>>();
  for (const shows of entryCases([...own.map(({ h }) => h), ...breakAt.map((b) => b.as)])) {
    // A title the website gives the page comes first; an entry's own text between two headings may hold any level.
    let after = opts.titled ? 1 : 0;
    let at = -1;
    for (const { h, index } of own) {
      if (!shows(h)) continue;
      const unknown = breakAt.some((b) => b.at > at && b.at <= index && shows(b.as));
      if (after && !unknown) (afters.get(index) ?? afters.set(index, new Set()).get(index)!).add(after);
      const was = skipAt.get(index);
      // Where entries step from different headings, the one furthest up names the skip.
      if (after && !unknown && h.level > after + 1 && (!was || after < was.after)) skipAt.set(index, { index, after, suggest: after + 1 });
      after = h.level;
      at = index;
    }
  }
  for (const [index, skip] of skipAt) if (afters.get(index)!.size > 1) skip.varies = true;
  const overlaps = SIZES.filter((z) => overlapping.has(z));
  // Whether a size has a title at all, whichever entry shows it.
  const titleGaps = SIZES.filter((z) => !opts.titled && !titles.some((i) => headingSizes(outline[i]).includes(z)));
  const skips = [...skipAt.values()].sort((a, b) => a.index - b.index);
  // Code whose headings cannot be read may hold the title, at the sizes it shows at (every size, when not said).
  const unread = opts.uninspectedAt ?? (uninspected ? SIZES : []);
  const missing = hasContent && !opts.titled ? titleGaps.filter((z) => !unread.includes(z)) : [];
  return {
    titles,
    extra: titles.filter((i) => extra.has(i)),
    extraTitles: overlaps.length > 0,
    overlaps,
    missingTitle: missing.length > 0,
    titleGaps: missing,
    skips,
    ...(opts.titled ? { titled: true } : {})
  };
}

/**
 * The review of one page's headings, with the outline it was made from and whether code on the page shows headings
 * that cannot be read. `shell: false` leaves out the shared header and footer, which the review never counts.
 */
export function pageHeadings(
  state: ProjectState,
  pageId: string,
  opts: { shell?: boolean } = {}
): { outline: OutlineHeading[]; review: HeadingReview; uninspected: boolean } {
  const { outline, uninspected, uninspectedAt, breaks } = collectHeadings(state, pageId, opts.shell !== false);
  const hasContent = Object.hasOwn(state.pages, pageId) && !!state.pages[pageId].rootIds.length;
  return { outline, review: reviewHeadings(outline, hasContent, uninspected, { uninspectedAt, breaks }), uninspected };
}

/**
 * The review of a collection's layout (an entry layout or its index layout), read as the layout is stored: a heading
 * showing a field of each entry (its title) is listed by that field, and the entry's own text is a gap whose headings
 * the entry decides. An index's pages have the website's Heading 1 (the collection's name) above the layout's own.
 */
export function layoutOutline(
  state: ProjectState,
  owner: OwnerRef
): { outline: OutlineHeading[]; review: HeadingReview; uninspected: boolean } {
  const collection = Object.hasOwn(state.collections ?? {}, owner.id) ? state.collections[owner.id] : undefined;
  const tree =
    owner.kind === 'template'
      ? storedLayout(state, owner.id)
      : owner.kind === 'archive'
        ? collection?.settings?.archiveTemplate
        : undefined;
  if (!collection || !tree || typeof tree !== 'object' || !Array.isArray(tree.rootIds) || !tree.nodes || typeof tree.nodes !== 'object')
    return { outline: [], review: reviewHeadings([], false), uninspected: false };
  const { outline, uninspected, uninspectedAt, breaks, breakConditions } = headingsIn(state, [[owner, tree]]);
  for (const h of outline) {
    const label = h.field ? entryFieldLabel(collection, h.field) : undefined;
    // A hand-edited field label that is not words keeps the field's key.
    if (h.field && typeof label === 'string' && label.trim()) h.field = label;
  }
  return {
    outline,
    review: reviewHeadings(outline, !!tree.rootIds.length, uninspected, {
      titled: owner.kind === 'archive',
      breaks,
      breakConditions,
      uninspectedAt
    }),
    uninspected
  };
}
