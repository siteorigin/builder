/**
 * The page outline: the headings a page renders, in the order a screen reader's heading list reads them, with what
 * each one asks its author to review (a second page title, a skipped level) and the edit that settles it.
 */
import {
  sameRef,
  slotChildren,
  type ComponentDefinition,
  type ElementRef,
  type GraphNode,
  type InstanceNode,
  type NodeTree,
  type OwnerRef,
  type ProjectState
} from '@shared/types';
import type { EditOperation } from '@shared/ops';
import {
  HEADING_SIZES as SIZES,
  headingSizes,
  layoutOutline,
  pageHeadings,
  titleWeight,
  entryCases,
  showTogether,
  type HeadingReview,
  type OutlineHeading
} from '@generator/checks';
import { bundledOutline } from '@generator/shipped-outlines';
import { scopeForWidth, type ScreenSize } from '@shared/responsive-scopes';
import { VIEWPORT_PRESETS, type ViewportPreset } from '@shared/styles';
import { isCodePart, partIdFor, treeFor } from '@shared/model';

/** One row of the outline. */
export interface OutlineRow {
  heading: OutlineHeading;
  /** Names this row across revisions: where its heading is shown, and which of the headings shown there it is. */
  key: string;
  /** The page's one Heading 1. */
  title?: boolean;
  /** A Heading 1 shown where an earlier one is: a second title, unless it is meant to be one. */
  extraTitle?: boolean;
  /** For such a heading, the sizes it is another title at, where that is not every size it shows at. */
  extraAt?: ScreenSize[];
  /**
   * For such a heading, the sizes making it Heading 2 could leave without a Heading 1 (with any heading its setting
   * also chooses the level of), counting only headings surely shown there, so its level is not the fix.
   */
  onlyTitleAt?: ScreenSize[];
  /** Set when that is so only once the other flagged Heading 1s are made Heading 2, not as the page stands. */
  onlyOnceChanged?: boolean;
  /**
   * Skips a level: the level before it, and the one that would follow on, with the sizes the skip shows at where that
   * is not every size its heading shows at (the heading before it there is not the one before it in the list).
   */
  skip?: { after: number; suggest: number; at?: ScreenSize[] };
  /** The level that settles what this row is flagged for, when its level can be changed from here. */
  fix?: number;
  /** Its level is chosen once for several headings, or the field choosing it decides more: changing it changes more than this row. */
  sharedLevel?: boolean;
  /** The other headings whose level the same setting chooses, by their words, for the row to say what changes with it. */
  sharedWith?: string[];
  /** The key of the section setting (a LevelGroup) that chooses this heading's level with others. */
  group?: string;
}

/**
 * A section's Heading level that chooses several headings' levels at once (#6256): the section's own heading, when it
 * shows one, and one level below it, the titles of its items (a card's title). Changing it changes every one of them.
 */
export interface LevelGroup {
  /** Names the setting across revisions: its placement and property. */
  key: string;
  owner: OwnerRef;
  /** The section's placement, and its property that holds the level. */
  nodeId: string;
  prop: string;
  /** The section as the author knows it: its placement's name, else its component's. */
  name: string;
  /** The level the setting holds now, 1–6: its own heading's, one above its items' (never above Heading 6). */
  level: number;
  /** The section's own heading's row, when it shows one. */
  own?: string;
  /** Its items' heading rows, in outline order. */
  items: string[];
  /** What one item's heading is called, in lower case ("card title"). */
  noun: string;
}

export interface PageOutline {
  rows: OutlineRow[];
  review: HeadingReview;
  /** Code on the page shows headings that cannot be read here. */
  uninspected: boolean;
  /** For a page with no Heading 1: its first heading, when it can be made one from here. */
  titleFix?: OutlineRow;
  /** The section settings that choose several of the listed headings' levels at once, by key. */
  groups: Record<string, LevelGroup>;
}

/** The level a section's Heading level holds: `h1`–`h6`, any other value counting as Heading 2, as its items read it. */
const settingLevel = (value: unknown) => Number((typeof value === 'string' ? /^h([1-6])$/.exec(value)?.[1] : undefined) ?? 2);

/** The key of the section setting that chooses a heading's level along with its items' titles' levels, if one does. */
function groupKeyOf(h: OutlineHeading): string | null {
  const s = h.levelSource;
  const own = s?.kind === 'prop' && s.prop === 'headingLevel' && s.itemId === undefined && s.field === undefined;
  if (!(h.levelFromSection && !s) && !own) return null;
  return JSON.stringify([h.owner.kind, h.owner.id, h.nodeId, 'headingLevel']);
}

/**
 * The section settings among an outline's rows that choose more than one heading's level: a section's Heading level
 * with at least one item title one level below it. Each grouped row is marked with its group's key.
 */
function levelGroups(state: ProjectState, rows: OutlineRow[]): Record<string, LevelGroup> {
  const found = new Map<string, OutlineRow[]>();
  for (const r of rows) {
    const k = groupKeyOf(r.heading);
    if (k) found.set(k, [...(found.get(k) ?? []), r]);
  }
  const groups: Record<string, LevelGroup> = {};
  for (const [key, members] of found) {
    const items = members.filter((r) => r.heading.levelFromSection && !r.heading.levelSource);
    if (!items.length) continue;
    const { owner, nodeId } = items[0].heading;
    const tree = treeFor(state, owner);
    const node = tree && Object.hasOwn(tree.nodes, nodeId) ? tree.nodes[nodeId] : undefined;
    const def = placedBy(state, node);
    if (node?.kind !== 'instance' || !def || !Object.hasOwn(def.properties, 'headingLevel')) continue;
    const value = Object.hasOwn(node.props, 'headingLevel') ? node.props.headingLevel : def.properties.headingLevel.default;
    const part = items[0].heading.partId;
    const label = part && Object.hasOwn(def.parts ?? {}, part) ? def.parts[part].label : '';
    const own = members.find((r) => !items.includes(r));
    groups[key] = {
      key,
      owner,
      nodeId,
      prop: 'headingLevel',
      name: node.name ?? def.name,
      level: settingLevel(value),
      ...(own ? { own: own.key } : {}),
      items: items.map((r) => r.key),
      // A part that names several headings ("Category headings") still counts one of them as one (#6853).
      noun: label ? (label.charAt(0).toLowerCase() + label.slice(1)).replace(/\b(heading|title)s$/, '$1') : 'heading'
    };
    for (const r of members) r.group = key;
  }
  return groups;
}

/** "3 card titles", "the card title": a group's item headings, counted. */
export function groupItems(g: LevelGroup): string {
  const n = g.items.length;
  return n === 1 ? `its ${g.noun}` : `${n === 2 ? 'both' : `all ${n}`} ${g.noun.endsWith('s') ? g.noun : `${g.noun}s`}`;
}

/**
 * How a group's items' level follows its setting, said for the level chosen: one level below its heading (or, with
 * none, the level chosen), down to Heading 6, where the section's heading and its items share it.
 */
export function groupRule(g: LevelGroup): string {
  const one = g.items.length === 1;
  const items = one ? `its ${g.noun}` : `its ${g.noun.endsWith('s') ? g.noun : `${g.noun}s`}`;
  if (g.level >= 6) return `Heading 6 is the lowest level, so ${items} ${one ? 'is' : 'are'} Heading 6 too.`;
  // One level down is the lowest there is: choosing it here leaves them where they are.
  if (g.level === 5)
    return `${items.charAt(0).toUpperCase() + items.slice(1)} ${one ? 'is' : 'are'} Heading 6, the lowest level, so choosing Heading 6 here leaves ${one ? 'it' : 'them'} there.`;
  return g.own
    ? `${items.charAt(0).toUpperCase() + items.slice(1)} ${one ? 'sits' : 'sit'} one level below its heading.`
    : `With no heading of its own, only ${items} ${one ? 'shows' : 'show'}, one level below the level chosen here.`;
}

/** The level a group's items take for a level of its setting: one below it, never past Heading 6. */
export const itemLevelFor = (level: number) => Math.min(level + 1, 6);

/**
 * The sizes a flagged row's warning holds at: where it is another title, or where the level it skips shows (every
 * size its heading shows at when that is nowhere in particular, as a skip read from the list alone). Empty for a row
 * that is not flagged.
 */
export function flagSizes(r: OutlineRow): readonly ScreenSize[] {
  if (r.extraTitle) return r.extraAt?.length ? r.extraAt : headingSizes(r.heading);
  if (r.skip) return r.skip.at ?? headingSizes(r.heading);
  return [];
}

/**
 * The preview preset that shows a flagged row's warning, for a canvas `viewport` wide (#6079): none while the width
 * shown is already a size it holds at, else the nearest of those sizes' presets, so going to a warning never leaves the
 * canvas on a size where its heading is hidden or the conflict isn't there.
 */
export function warningPreset(r: OutlineRow, viewport: number): ViewportPreset | null {
  const sizes = flagSizes(r);
  if (!sizes.length || sizes.includes(scopeForWidth(viewport))) return null;
  const away = (z: ScreenSize) => Math.abs(VIEWPORT_PRESETS[z] - viewport);
  return sizes.reduce((best, z) => (away(z) < away(best) ? z : best));
}

/** Whether a heading's level can be set to this one from the outline. */
export const canSetLevel = (h: OutlineHeading, level: number) =>
  !!(h.levelSource || h.textSource) && !!h.levels?.includes(level) && h.level !== level;

/** Names where a heading's level is chosen: headings sharing one change together. */
const sourceKey = (h: OutlineHeading) => {
  const s = h.textSource ?? h.levelSource;
  // Each subheading of one text has its level to itself: its block names it apart from the others.
  return s
    ? JSON.stringify([
        h.owner.kind,
        h.owner.id,
        h.nodeId,
        s.kind === 'node' ? null : [s.prop, s.itemId ?? null, s.field ?? null],
        h.textSource?.block ?? null
      ])
    : null;
};

/** What a heading outline is of: a page, or a collection's entry or index layout. */
export type OutlineOwner = { kind: 'page' | 'template' | 'archive'; id: string };

/**
 * The current page's outline, or a collection layout's (given as its owner), each row marked with what it asks for.
 * A layout's outline is its own: the shared header and footer around it are reviewed on their own.
 */
export function pageOutline(state: ProjectState, of: string | OutlineOwner): PageOutline {
  const { outline, review, uninspected } =
    typeof of === 'string' ? pageHeadings(state, of) : of.kind === 'page' ? pageHeadings(state, of.id) : layoutOutline(state, of);
  // Headings a list shows through one placement share a place: their order among them tells them apart.
  const seen = new Map<string, number>();
  const rows: OutlineRow[] = outline.map((heading) => {
    const place = headingKey(heading);
    const n = seen.get(place) ?? 0;
    seen.set(place, n + 1);
    return { heading, key: `${place}#${n}` };
  });
  // A level chosen once for several headings (a design's choice its headings share, or one heading repeated) is
  // changed for all of them, which the row's fix does not say: those are changed in the Inspector instead.
  const sharing = new Map<string, number>();
  for (const h of outline) {
    const k = sourceKey(h);
    if (k) sharing.set(k, (sharing.get(k) ?? 0) + (h.repeated ? 2 : 1));
  }
  // A section's Heading level that also sets its items' titles one level below (#6256): its own heading's level is
  // shared with them, though their level has no source of its own, so it is changed for all of them in the Inspector.
  const groups = levelGroups(state, rows);
  const grouped = new Set(rows.filter((r) => r.group).map((r) => r.heading));
  const fixable = (h: OutlineHeading, level: number) =>
    canSetLevel(h, level) && !h.levelConditions && sharing.get(sourceKey(h)!) === 1 && !grouped.has(h);
  rows.forEach((r) => {
    const k = sourceKey(r.heading);
    const g = r.group;
    if (g) {
      r.sharedLevel = true;
      const others = [...new Set(rows.filter((o) => o !== r && o.group === g).map((o) => headingWords(o.heading)))];
      if (others.length) r.sharedWith = others;
      return;
    }
    if (!k || !(r.heading.levelConditions || sharing.get(k)! > 1)) return;
    r.sharedLevel = true;
    const others = [...new Set(rows.filter((o) => o !== r && sourceKey(o.heading) === k).map((o) => headingWords(o.heading)))];
    if (others.length) r.sharedWith = others;
  });
  // At each size, the first Heading 1 shown there is the page's title, and each later one there a second title. A
  // title shown more than once is its own second title, which no other level settles while it stays the page's only
  // one. An index's pages have their Heading 1 from the website, above the layout: each one in the layout is another.
  const extra = new Set(review.extra);
  // The titles each size surely shows: a heading whose sizes are only as far as the page can tell (inside a component
  // within a section, say) might be hidden there, so it never stands in for one taken away.
  const sure = (j: number) => (outline[j].sizesUnsure ? 0 : titleWeight(outline[j]));
  // An entry layout's titles are weighed for each entry its conditions tell apart, as the review reads them (#6919):
  // a title some entries go without never stands in for one taken away from them.
  const cases = entryCases(review.titles.map((i) => outline[i]));
  const perCase = () => cases.map(() => new Map<ScreenSize, number>(SIZES.map((z) => [z, review.titled ? 1 : 0])));
  const titlesAt = perCase();
  cases.forEach((shows, c) => {
    for (const i of review.titles)
      if (shows(outline[i])) for (const z of headingSizes(outline[i])) titlesAt[c].set(z, titlesAt[c].get(z)! + sure(i));
  });
  const shown = titlesAt.map((m) => new Map(m));
  for (const i of review.titles) {
    const h = outline[i];
    const sizes = headingSizes(h);
    if (!extra.has(i)) rows[i].title = true;
    else {
      rows[i].extraTitle = true;
      // The sizes an earlier title (or the website's own) shows at where one entry shows this one too.
      const before = (z: ScreenSize) =>
        review.titled || review.titles.some((j) => j < i && headingSizes(outline[j]).includes(z) && showTogether(outline[j], h));
      const at = h.repeated ? [...sizes] : sizes.filter(before);
      if (at.length < sizes.length) rows[i].extraAt = at;
    }
  }
  // Making a flagged title Heading 2 takes it from every size it shows at, with every heading whose level the same
  // setting chooses: never where that leaves a size without a Heading 1 for any entry. Each is weighed with the ones
  // weighed before it changed too, those offered here first, so changing every one not kept (here, in the Inspector,
  // or by the AI in one go) leaves every size a title.
  const takes = (i: number) => {
    const k = sourceKey(outline[i]);
    return cases.map((shows) => {
      const out = new Map<ScreenSize, number>();
      for (const j of review.titles)
        if ((j === i || (k && sourceKey(outline[j]) === k)) && shows(outline[j]))
          for (const z of headingSizes(outline[j])) out.set(z, (out.get(z) ?? 0) + sure(j));
      return out;
    });
  };
  const changed = new Set<string>();
  const flaggedTitles = review.titles.filter((i) => extra.has(i));
  const offered = flaggedTitles.filter((i) => fixable(outline[i], 2));
  for (const i of [...offered, ...flaggedTitles.filter((i) => !offered.includes(i))]) {
    const h = outline[i];
    const k = sourceKey(h);
    // Changed already with another heading that shares its setting.
    if (k && changed.has(k)) continue;
    const gone = takes(i);
    const left = (from: Array<Map<ScreenSize, number>>, z: ScreenSize) =>
      gone.every((g, c) => !g.has(z) || from[c].get(z)! - g.get(z)! >= 1);
    const only = SIZES.filter((z) => gone.some((g) => g.has(z)) && !left(titlesAt, z));
    if (!only.length) {
      gone.forEach((g, c) => {
        for (const [z, n] of g) titlesAt[c].set(z, titlesAt[c].get(z)! - n);
      });
      if (k) changed.add(k);
      if (fixable(h, 2)) rows[i].fix = 2;
    } else if (!h.repeated) {
      rows[i].onlyTitleAt = only;
      // Left without one as the page stands, or only once the other flagged Heading 1s are changed.
      if (only.every((z) => left(shown, z))) rows[i].onlyOnceChanged = true;
    }
  }
  const skipCases = entryCases(outline.filter((h) => h.owner.kind !== 'shell'));
  for (const s of review.skips) {
    rows[s.index].skip = { after: s.after, suggest: s.suggest };
    // Where the skip shows: each size the heading shows at whose own heading before it there is more than one level up.
    const h = outline[s.index];
    const sizes = headingSizes(h);
    // In an entry layout, at each size some entry showing it steps there from a heading more than one level up.
    const at = sizes.filter((z) =>
      skipCases.some((shows) => {
        if (!shows(h)) return false;
        for (let j = s.index - 1; j >= 0; j--) {
          const o = outline[j];
          if (o.owner.kind !== 'shell' && headingSizes(o).includes(z) && shows(o)) return h.level > o.level + 1;
        }
        return false;
      })
    );
    if (at.length && at.length < sizes.length) rows[s.index].skip!.at = at;
    // Entries reaching it from headings of different levels have no one level to change it to.
    if (!s.varies && fixable(outline[s.index], s.suggest)) rows[s.index].fix = s.suggest;
  }
  // A page with no Heading 1 at all: its first heading, made one. Where only some sizes lack one, which heading should
  // title the page there is the author's to check, so nothing is offered: a heading this outline reads as shown only
  // there may show elsewhere too (as the stylesheet or the site's own CSS decides), and become a second title.
  const firstOwn = rows.find((r) => r.heading.owner.kind !== 'shell');
  const titleFix =
    review.missingTitle && !review.titles.length && review.titleGaps.length === SIZES.length && firstOwn && fixable(firstOwn.heading, 1)
      ? firstOwn
      : undefined;
  return { rows, review, uninspected, ...(titleFix ? { titleFix } : {}), groups };
}

/**
 * The group a selection belongs to: a heading of it selected, or its section's placement itself, or a part of that
 * placement (a card's title, its icon). Null for anything else.
 */
export function selectionGroup(outline: PageOutline, selection: ElementRef | null): LevelGroup | null {
  if (!selection) return null;
  const placement = selection.instancePath[0] ?? selection.nodeId;
  return (
    Object.values(outline.groups).find(
      (g) => g.owner.kind === selection.owner.kind && g.owner.id === selection.owner.id && g.nodeId === placement
    ) ?? null
  );
}

/**
 * What a group's setting should be set to, when a heading it sets is flagged (a skipped level, or a second main
 * heading): the flagged row, the level to choose, and the level the items then take. One recommendation, read both in
 * the outline and at the setting, so the two never disagree. Null while none of its headings is flagged.
 */
export function groupAdvice(outline: PageOutline, g: LevelGroup): { row: OutlineRow; level: number; items: number } | null {
  const keys = [...(g.own ? [g.own] : []), ...g.items];
  // A second title that is the only one at another screen size keeps its level (the outline says how to hide the
  // overlap instead), so it is never advised a lower one here.
  const row = outline.rows.find((r) => keys.includes(r.key) && (r.skip || (r.extraTitle && !r.onlyTitleAt)));
  if (!row) return null;
  const wanted = row.skip?.suggest ?? 2;
  // The section's own heading takes the setting's level; its items' titles, one below it.
  const level = row.key === g.own ? wanted : Math.max(wanted - 1, 1);
  return { row, level, items: itemLevelFor(level) };
}

/** The group a selection is the section of: the section's placement itself selected, not a heading or part inside it. */
export const atSetting = (g: LevelGroup, selection: ElementRef | null): boolean =>
  !!selection &&
  !selection.instancePath.length &&
  !selection.partId &&
  selection.nodeId === g.nodeId &&
  selection.owner.kind === g.owner.kind &&
  selection.owner.id === g.owner.id;

/** What selecting a heading selects: its own element, or the part of the section placed on the page that shows it. */
export function headingTarget(state: ProjectState, h: OutlineHeading): ElementRef {
  const page: ElementRef = { owner: h.owner, instancePath: [], nodeId: h.nodeId };
  // A heading in a component inside the placed one: through the placements between, as the canvas selects it.
  if (h.instancePath?.length && h.defNodeId)
    return { owner: h.owner, instancePath: h.instancePath, nodeId: h.defNodeId, ...(h.partId ? { partId: h.partId } : {}) };
  if (!h.direct) return page;
  const tree = treeFor(state, h.owner);
  const node = tree && Object.hasOwn(tree.nodes, h.nodeId) ? tree.nodes[h.nodeId] : undefined;
  const def =
    node?.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  // A code component (each of Foundation's sections) has no tree: its heading is the part its contract declares, as a
  // click on the canvas selects it, for the one card it is shown in. One its contract does not declare, or an item the
  // canvas cannot pick (a collection's entry), selects the placement.
  if (def?.kind === 'code' && h.partId && Object.hasOwn(def.parts, h.partId)) {
    const part: ElementRef = { owner: h.owner, instancePath: [h.nodeId], nodeId: def.parts[h.partId].nodeId, partId: h.partId };
    if (h.itemPath?.length) part.itemPath = h.itemPath;
    return isCodePart(state, part) ? part : page;
  }
  if (!h.defNodeId || !def?.tree || !Object.hasOwn(def.tree.nodes, h.defNodeId)) return page;
  const part: ElementRef = { owner: h.owner, instancePath: [h.nodeId], nodeId: h.defNodeId };
  const partId = partIdFor(def, h.defNodeId);
  if (partId) part.partId = partId;
  if (h.itemPath?.length) part.itemPath = h.itemPath;
  return part;
}

/**
 * The row standing for a selection that is no heading itself, and how it relates to it: the first heading inside the
 * selection, the last one before it, or, inside a component whose layout is not known here, one near it.
 */
export interface OutlinePlace {
  key: string;
  where: 'inside' | 'before' | 'near';
}

/** The definition a node places, when it places one. */
function placedBy(state: ProjectState, node: GraphNode | undefined): ComponentDefinition | undefined {
  return node?.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
}

/** The slots a design shows, in the order of its outlets. This design only: not those of components placed in it. */
function outlets(design: NodeTree): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string) => {
    const n = Object.hasOwn(design.nodes, id) ? design.nodes[id] : undefined;
    if (!n || seen.has(id)) return;
    seen.add(id);
    if (n.kind === 'slot') names.push(n.slot);
    if ('children' in n && Array.isArray(n.children)) n.children.forEach(walk);
    if (n.kind === 'instance') Object.keys(n.slots ?? {}).forEach((slot) => slotChildren(n, slot).forEach(walk));
  };
  design.rootIds.forEach(walk);
  return names;
}

/** A placement's slots in the order its design shows them (code: as it declares them), whichever was filled first. */
function slotNames(state: ProjectState, node: InstanceNode): string[] {
  const def = placedBy(state, node);
  const shown = def?.kind === 'managed' && def.tree ? outlets(def.tree) : [];
  return [...new Set([...shown, ...Object.keys(def?.slots ?? {}), ...Object.keys(node.slots ?? {})])];
}

/** Each node of a tree in the order it is shown, with where its subtree ends. */
function spans(state: ProjectState, tree: NodeTree): Map<string, { at: number; end: number }> {
  const out = new Map<string, { at: number; end: number }>();
  let next = 0;
  const walk = (id: string) => {
    const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    if (!n || out.has(id)) return;
    const span = { at: next++, end: 0 };
    out.set(id, span);
    if ('children' in n && Array.isArray(n.children)) n.children.forEach(walk);
    if (n.kind === 'instance') for (const slot of slotNames(state, n)) slotChildren(n, slot).forEach(walk);
    span.end = next;
  };
  tree.rootIds.forEach(walk);
  return out;
}

/** The items listed before `itemId` in whichever of a placement's lists holds it. */
function itemsBefore(state: ProjectState, node: GraphNode | undefined, itemId: string): Set<string> {
  const def = placedBy(state, node);
  if (!def || node?.kind !== 'instance') return new Set();
  for (const [name, schema] of Object.entries(def.properties)) {
    const list = Object.hasOwn(node.props, name) ? node.props[name] : schema.type === 'list' ? schema.default : undefined;
    if (!Array.isArray(list)) continue;
    const ids = list.map((item) => String((item as { id?: unknown } | null)?.id));
    if (ids.includes(itemId)) return new Set(ids.slice(0, ids.indexOf(itemId)));
  }
  return new Set();
}

/** Whether a selection is this heading itself, not something that only holds it and is what clicking its row selects. */
export function isSelectedHeading(state: ProjectState, h: OutlineHeading, selection: ElementRef | null): boolean {
  const target = headingTarget(state, h);
  if (h.rich || !sameRef(selection, target)) return false;
  return target.instancePath.length > 0 || (!h.defNodeId && treeFor(state, h.owner)?.nodes[h.nodeId]?.kind === 'text');
}

/** Where an owner's content comes on the page: the shared header, then the page's or layout's own, then the footer. */
const ownerRank = (owner: OwnerRef) => (owner.kind !== 'shell' ? 1 : owner.id === 'header' ? 0 : 2);

const startsWith = (path: string[] | undefined, start: string[]) => start.every((id, i) => path?.[i] === id);

/**
 * Where a selection sits in an outline of `of` (the page or layout listed): null with nothing to say, such as a
 * selection elsewhere, or one with no heading inside it or before it.
 */
export function selectionPlace(state: ProjectState, of: OwnerRef, rows: OutlineRow[], selection: ElementRef): OutlinePlace | null {
  const { owner } = selection;
  if (owner.kind !== 'shell' && (owner.kind !== of.kind || owner.id !== of.id)) return null;
  const tree = treeFor(state, owner);
  if (!tree) return null;
  const order = spans(state, tree);
  const placement = selection.instancePath[0];
  const node = placement ?? selection.nodeId;
  const span = order.get(node);
  if (!span) return null;
  const same = (r: OutlineRow) => r.heading.owner.kind === owner.kind && r.heading.owner.id === owner.id;
  const at = (r: OutlineRow) => order.get(r.heading.nodeId)?.at ?? -1;
  /** The last heading before what is written from `start` on. */
  const before = (start: number, later?: (r: OutlineRow) => boolean): OutlinePlace | null => {
    const rank = ownerRank(owner);
    const r = rows.findLast((r) => ownerRank(r.heading.owner) < rank || (same(r) && at(r) < start && !later?.(r)));
    return r ? { key: r.key, where: 'before' } : null;
  };
  const place = (r: OutlineRow | undefined, where: OutlinePlace['where']) => (r ? { key: r.key, where } : null);

  if (placement === undefined) {
    if (selection.slot !== undefined) {
      const holder = tree.nodes[node];
      if (holder?.kind !== 'instance') return null;
      const inside = (slot: string) => slotChildren(holder, slot).flatMap((id) => order.get(id) ?? []);
      const mine = inside(selection.slot);
      const hit = rows.find((r) => same(r) && mine.some((s) => at(r) >= s.at && at(r) < s.end));
      // Else what comes before the slot: the placement's own headings and the content of the slots above it.
      const names = slotNames(state, holder);
      const above = names.slice(0, names.indexOf(selection.slot)).flatMap(inside);
      // A design's own heading below the slot's outlet is not before it.
      const def = placedBy(state, holder);
      const design = def?.kind === 'managed' ? def.tree : undefined;
      const shown = design ? spans(state, design) : undefined;
      const outlet = [...(shown ?? [])].find(([id]) => {
        const n = design!.nodes[id];
        return n.kind === 'slot' && n.slot === selection.slot;
      })?.[1].at;
      const below = (r: OutlineRow) =>
        outlet !== undefined && r.heading.nodeId === node && (shown!.get(r.heading.defNodeId ?? '')?.at ?? -1) > outlet;
      return place(hit, 'inside') ?? before(Math.max(span.at + 1, ...above.map((s) => s.end)), below);
    }
    return (
      place(
        rows.find((r) => same(r) && at(r) >= span.at && at(r) < span.end),
        'inside'
      ) ?? before(span.at)
    );
  }

  // Inside a placed component: only its own headings can be told apart by where they are in it.
  const mine = rows.filter((r) => same(r) && r.heading.nodeId === placement);
  if (!mine.length) return before(span.at);
  let narrowed = mine;
  if (selection.instancePath.length > 1) {
    narrowed = narrowed.filter((r) => startsWith(r.heading.instancePath, selection.instancePath));
    if (!narrowed.length) {
      // A component placed in the design that shows no heading: the last one above where it is placed.
      const placed = placedBy(state, tree.nodes[placement])?.tree;
      const outer = placed ? spans(state, placed) : undefined;
      const start = outer?.get(selection.instancePath[1])?.at;
      if (start === undefined) return place(mine[0], 'near');
      const earlier = mine.findLast(({ heading: h }) => {
        const p = outer!.get((h.instancePath ? h.instancePath[1] : h.direct ? h.defNodeId : undefined) ?? '')?.at;
        return p !== undefined && p < start;
      });
      return place(earlier, 'before') ?? before(span.at);
    }
  }
  if (selection.itemPath?.length) narrowed = narrowed.filter((r) => startsWith(r.heading.itemPath, selection.itemPath!));
  // The design the selection is in, down the placements entered: a design's own tree, or the one a first-party
  // section's headings are read through (its release's outline, as the heading outline reads it), whose parts have its names.
  let def: ComponentDefinition | undefined;
  let read: ComponentDefinition | undefined;
  let nodes = tree.nodes;
  for (const id of selection.instancePath) {
    def = placedBy(state, nodes[id]);
    read = def?.kind === 'code' ? bundledOutline(state, def) : def;
    nodes = read?.tree?.nodes ?? {};
  }
  const partNode =
    def?.kind !== 'code'
      ? selection.nodeId
      : selection.partId && read && Object.hasOwn(read.parts, selection.partId)
        ? read.parts[selection.partId].nodeId
        : undefined;
  const design = read?.tree && partNode !== undefined ? spans(state, read.tree) : undefined;
  const part = design?.get(partNode ?? '');
  const depth = selection.instancePath.length;
  // A heading of a component placed in the design is where that placement is.
  const inDesign = ({ heading: h }: OutlineRow) => {
    if (!h.direct && !h.instancePath) return -1;
    const trail = h.instancePath ?? [h.nodeId];
    return design?.get((trail.length > depth ? trail[depth] : h.defNodeId) ?? '')?.at ?? -1;
  };
  // The list the selected item is in: a design can show one list twice, each with headings of its own.
  const itemId = selection.itemPath?.[0];
  const list =
    itemId === undefined
      ? undefined
      : [...(design ?? [])].find(([id, s]) => read!.tree!.nodes[id].kind === 'repeat' && part && s.at <= part.at && part.at < s.end)?.[1];
  const inList = (r: OutlineRow) => !list || (inDesign(r) >= list.at && inDesign(r) < list.end);
  narrowed = narrowed.filter(inList);
  if (!narrowed.length) {
    // An item with no heading: the last one in an item above it.
    const above = itemId === undefined ? new Set<string>() : itemsBefore(state, tree.nodes[placement], itemId);
    const earlier = mine.findLast((r) => above.has(r.heading.itemPath?.[0] ?? '') && inList(r));
    return place(earlier, 'before') ?? place(mine[0], 'near');
  }
  if (part && narrowed.some((r) => inDesign(r) >= 0)) {
    const hit = narrowed.find((r) => inDesign(r) >= part.at && inDesign(r) < part.end);
    if (hit) return place(hit, 'inside');
    const earlier = narrowed.findLast((r) => inDesign(r) >= 0 && inDesign(r) < part.at);
    return place(earlier ?? rows[rows.indexOf(narrowed[0]) - 1], 'before');
  }
  return place(narrowed[0], 'near');
}

/** The placement field that sets a heading's level, for the Inspector to open with focus on it, when it can. */
export function levelField(
  state: ProjectState,
  h: OutlineHeading
): { owner: OwnerRef; nodeId: string; prop: string; itemId?: string; field?: string; label: string } | null {
  const src = h.levelSource;
  // An item's title one level below its section's heading (#6256): the section's Heading level sets it, so that field,
  // on the section's placement, is where its level is changed.
  if (!src && h.levelFromSection && h.direct) {
    const tree = treeFor(state, h.owner);
    const def = placedBy(state, tree && Object.hasOwn(tree.nodes, h.nodeId) ? tree.nodes[h.nodeId] : undefined);
    return def && Object.hasOwn(def.properties, 'headingLevel')
      ? { owner: h.owner, nodeId: h.nodeId, prop: 'headingLevel', label: 'Heading level' }
      : null;
  }
  const target = headingTarget(state, h);
  // Set on the placement the heading is selected as, on the code placement whose declared part it is (#2304), or on
  // the placement whose own design shows it: the field is the placement's, which the Inspector opens it on.
  const placed =
    target.instancePath.length === 0
      ? target.nodeId === h.nodeId
      : target.instancePath.length === 1 && target.instancePath[0] === h.nodeId && (!!h.direct || isCodePart(state, target));
  if (src?.kind !== 'prop' || !placed) return null;
  return {
    owner: h.owner,
    nodeId: h.nodeId,
    prop: src.prop,
    ...(src.itemId !== undefined ? { itemId: src.itemId, field: src.field } : {}),
    label: 'Heading level'
  };
}

/**
 * The edit that gives a heading another level: its own tag or its placement's choice, which keep its look, or for a
 * subheading in rich text, its block in that text.
 */
export function headingLevelOps(h: OutlineHeading, level: number): EditOperation[] | null {
  if (!canSetLevel(h, level)) return null;
  const t = h.textSource;
  const s = t ?? h.levelSource!;
  const tag = `h${level}`;
  const value = t ? t.blocks.map((b, i) => (i === t.block ? ({ ...b, type: tag } as typeof b) : b)) : tag;
  if (s.kind === 'node') return [{ type: 'node.setContent', owner: h.owner, nodeId: h.nodeId, field: t ? 'text' : 'tag', value }];
  return [
    {
      type: 'instance.setProp',
      owner: h.owner,
      nodeId: h.nodeId,
      prop: s.prop,
      ...(s.itemId ? { itemId: s.itemId, field: s.field } : s.field !== undefined ? { field: s.field } : {}),
      value
    }
  ];
}

/** Names one heading across revisions: where it is shown, not its level or words. */
export const headingKey = (h: OutlineHeading) =>
  JSON.stringify([
    h.owner.kind,
    h.owner.id,
    h.nodeId,
    h.instancePath ?? null,
    h.defNodeId ?? null,
    h.itemPath ?? null,
    h.rich ? h.text : null
  ]);

/** A heading's words for a row or a label; an empty heading says so. */
export const headingWords = (h: OutlineHeading) => h.text || (h.field ? `Entry’s ${h.field.toLowerCase()}` : 'Empty heading');
