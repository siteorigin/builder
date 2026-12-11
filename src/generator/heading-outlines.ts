/**
 * The heading outline: the headings a page, a shared header or footer, or a collection layout renders, in the order a
 * screen reader reads them, with the review of that outline.
 */
import { SCREEN_SIZES } from '@shared/responsive-scopes';
import type { ComponentDefinition, GraphNode, NodeTree, OwnerRef, ProjectState, ResponsiveStyles } from '@shared/types';
import { propBindingSchema } from '@shared/bindings';
import { TEXT_TAGS, conditionRef, isBinding, isBindingRef, isEntryBinding } from '@shared/types';
import { isTextBlock, toRichText, type RichText } from '@shared/richtext';
import { entryFieldLabel } from '@shared/entry-fields';
import { pageShell } from '@engine/tree';
import { showsPart, type ShellPart } from '@shared/page-shell';
import { rendersAsShipped, shippedAsIs } from '@engine/shipped-copy';
import { isMenuSection, menuSection } from './menu-section';
import { isScheduleSection, scheduleSection } from './schedule-section';
import { headingInMarkdownOnly, itemHeadingTag, shippedOutline, shownWhenChosen } from './shipped-outlines';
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
function collectHeadings(state: ProjectState, pageId: string, shell: boolean): { outline: OutlineHeading[]; uninspected: boolean } {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  if (!page) return { outline: [], uninspected: false };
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
    return !h.text && n?.kind === 'text' && isBindingRef(n.text);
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
function enclosingPart(def: ComponentDefinition, nodeId: string): string | undefined {
  const nodes = def.tree?.nodes ?? {};
  let parents = parentsOf.get(def);
  if (!parents) {
    parents = new Map();
    for (const [id, n] of Object.entries(nodes))
      for (const c of 'children' in n && Array.isArray(n.children) ? n.children : []) parents.set(c, id);
    parentsOf.set(def, parents);
  }
  for (let at: string | undefined = nodeId; at; at = parents.get(at)) {
    const partId = Object.entries(def.parts).find(([, part]) => part.nodeId === at)?.[0];
    if (partId && partId !== 'root') return partId;
  }
  return undefined;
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
): { outline: OutlineHeading[]; uninspected: boolean; breaks: number[] } {
  const out: OutlineHeading[] = [];
  let uninspected = false;
  // Where an entry's own text shows, in a collection's layout: its headings are the entry's, so before them is not known.
  const breaks: number[] = [];
  // The headings shown through each slot: a slot shown again (by a second slot of that name) repeats them.
  const bySlot = new Map<string, OutlineHeading[]>();
  const add = (h: OutlineHeading, scope: Scope) => {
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
    walkRendered(state, tree, {
      // Foundation's sections, through the designs that stand for their markup (as the Markdown copies read them).
      outline: (def) => shippedOutline(state, def),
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
        // A collection loop the walk does not list (an index's cards): its headings are each entry's, so before them is not known.
        if (n.kind === 'repeat' && mayShowHeadings(tree, n)) breaks.push(out.length);
        const hides = hiddenEverywhere(n.styles, n.kind === 'instance' ? n.overrides?.root : undefined);
        hiding.push(hides);
        if (hides) hidden++;
      },
      leave: () => {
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
          scope
        );
      },
      text: (n, scope, reportId, inDef, def) => {
        if (hidden) return;
        // The design read for a shipped section, not the definition itself: its markup is what the page shows.
        const outlined = !!def && state.components[def.id] !== def;
        if (outlined && headingInMarkdownOnly(n)) return;
        const where = located(owner, n, scope, reportId, inDef, def, outlined);
        if (n.rich) {
          const v = evaluate(n.text, scope);
          if (isEntryBinding(n.text) && !Array.isArray(v) && typeof v !== 'string') breaks.push(out.length);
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
              scope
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
        if (!heading.text && isEntryBinding(n.text)) heading.field = n.text.$entry;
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
        add(heading, scope);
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
        // Other code's headings are not known here: the page's review cannot say it has no title.
        if (!which && !isMenuSection(def) && !isScheduleSection(def)) uninspected ||= owner.kind !== 'shell';
        const heading = (text: unknown, level: number, extra: Partial<OutlineHeading> = {}) => {
          if (!level || typeof text !== 'string' || !text.trim()) return;
          add(
            { level, text: text.replace(/\s+/g, ' ').trim(), owner, nodeId: reportId, ...(inDef ? { direct: false } : {}), ...extra },
            scope
          );
        };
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
            menu.heading,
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
            schedule.heading,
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
        // where the placement is the page's own. Another theme's form keeps the level its code gives it.
        // Left out where its placement inside a design hides it at every size, as the Markdown copy leaves it out.
        if (fixed && codePartsHidden(def, n, ['root', 'heading'])) return;
        if (fixed && rendersAsShipped(def)) {
          return heading(
            props.heading,
            levelOf(props.headingLevel) || fixed,
            inDef ? {} : { levelSource: { kind: 'prop', prop: 'headingLevel' }, levels: [1, 2, 3, 4, 5, 6] }
          );
        }
        heading(props.heading, fixed);
      }
    });
  }
  for (const h of out)
    if (
      h.levelSource?.kind === 'prop' &&
      (conditions.has(fieldKey(h.owner, h.nodeId, h.levelSource)) || readByDesign(state, h.owner, h.nodeId, h.levelSource))
    )
      h.levelConditions = true;
  return { outline: out, uninspected, breaks };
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
  const reads = (c: unknown) => {
    const ref = conditionRef(c);
    return (
      !!ref &&
      (f.itemId
        ? '$item' in ref && ref.$item === f.field
        : '$prop' in ref && ref.$prop === f.prop && (f.field === undefined || ref.field === undefined || ref.field === f.field))
    );
  };
  return Object.values(def?.tree?.nodes ?? {}).some((n) => reads(n.when) || reads(n.unless));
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
  /** More Heading 1s than one: a heading rendered more than once counts each time. */
  extraTitles: boolean;
  /** The page has content but none of its headings is a Heading 1. */
  missingTitle: boolean;
  /** Headings more than one level below the heading before them, and the level that would follow on from it. */
  skips: Array<{ index: number; after: number; suggest: number }>;
  /** The website gives these headings' page its Heading 1 above them (a collection's index): every one listed is another. */
  titled?: boolean;
}

/**
 * Review a page's outline the way a screen reader's heading list presents it: one Heading 1 as the page's title,
 * and each heading at most one level below the one before it. Only the page's own headings count: the shared header
 * and footer are the same on every page, so they neither give a page its title nor leave a gap in its outline.
 */
export function reviewHeadings(
  outline: OutlineHeading[],
  hasContent: boolean,
  uninspected = false,
  opts: { titled?: boolean; breaks?: number[] } = {}
): HeadingReview {
  const own = outline.map((h, index) => ({ h, index })).filter(({ h }) => h.owner.kind !== 'shell');
  const titles = own.filter(({ h }) => h.level === 1).map(({ index }) => index);
  const shown = titles.reduce((n, i) => n + (outline[i].repeated ? 2 : 1), opts.titled ? 1 : 0);
  const skips: HeadingReview['skips'] = [];
  // A title the website gives the page comes first; an entry's own text between two headings may hold any level.
  let after = opts.titled ? 1 : 0;
  let at = -1;
  for (const { h, index } of own) {
    const unknown = (opts.breaks ?? []).some((b) => b > at && b <= index);
    if (after && !unknown && h.level > after + 1) skips.push({ index, after, suggest: after + 1 });
    after = h.level;
    at = index;
  }
  // Code whose headings cannot be read may hold the title.
  return {
    titles,
    extraTitles: shown > 1,
    missingTitle: hasContent && !titles.length && !uninspected && !opts.titled,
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
  const { outline, uninspected } = collectHeadings(state, pageId, opts.shell !== false);
  const hasContent = Object.hasOwn(state.pages, pageId) && !!state.pages[pageId].rootIds.length;
  return { outline, review: reviewHeadings(outline, hasContent, uninspected), uninspected };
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
  const { outline, uninspected, breaks } = headingsIn(state, [[owner, tree]]);
  for (const h of outline) {
    const label = h.field ? entryFieldLabel(collection, h.field) : undefined;
    // A hand-edited field label that is not words keeps the field's key.
    if (h.field && typeof label === 'string' && label.trim()) h.field = label;
  }
  return {
    outline,
    review: reviewHeadings(outline, !!tree.rootIds.length, uninspected, { titled: owner.kind === 'archive', breaks }),
    uninspected
  };
}
