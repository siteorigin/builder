/**
 * The page outline: the headings a page renders, in the order a screen reader's heading list reads them, with what
 * each one asks its author to review (a second page title, a skipped level) and the edit that settles it.
 */
import type { ElementRef, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { layoutOutline, pageHeadings, type HeadingReview, type OutlineHeading } from '@generator/checks';
import { isCodePart, partIdFor, treeFor } from '@shared/model';

/** One row of the outline. */
export interface OutlineRow {
  heading: OutlineHeading;
  /** Names this row across revisions: where its heading is shown, and which of the headings shown there it is. */
  key: string;
  /** The page's one Heading 1. */
  title?: boolean;
  /** A Heading 1 after the page's first: a second title, unless it is meant to be one. */
  extraTitle?: boolean;
  /** Skips a level: the level before it, and the one that would follow on. */
  skip?: { after: number; suggest: number };
  /** The level that settles what this row is flagged for, when its level can be changed from here. */
  fix?: number;
  /** Its level is chosen once for several headings, or the field choosing it decides more: changing it changes more than this row. */
  sharedLevel?: boolean;
  /** The other headings whose level the same setting chooses, by their words, for the row to say what changes with it. */
  sharedWith?: string[];
}

export interface PageOutline {
  rows: OutlineRow[];
  review: HeadingReview;
  /** Code on the page shows headings that cannot be read here. */
  uninspected: boolean;
  /** For a page with no Heading 1: its first heading, when it can be made one from here. */
  titleFix?: OutlineRow;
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
  const fixable = (h: OutlineHeading, level: number) => canSetLevel(h, level) && !h.levelConditions && sharing.get(sourceKey(h)!) === 1;
  rows.forEach((r) => {
    const k = sourceKey(r.heading);
    if (!k || !(r.heading.levelConditions || sharing.get(k)! > 1)) return;
    r.sharedLevel = true;
    const others = [...new Set(rows.filter((o) => o !== r && sourceKey(o.heading) === k).map((o) => headingWords(o.heading)))];
    if (others.length) r.sharedWith = others;
  });
  // The first Heading 1 is taken as the page's title, and each later one as a second title. A title shown more than
  // once is its own second title, which no other level settles while it stays the page's only one.
  // An index's pages have their Heading 1 from the website, above the layout: each one in the layout is another.
  review.titles.forEach((i, k) => {
    if (k === 0 && !outline[i].repeated && !review.titled) rows[i].title = true;
    else rows[i].extraTitle = true;
    if ((k > 0 || review.titled) && fixable(outline[i], 2)) rows[i].fix = 2;
  });
  for (const s of review.skips) {
    rows[s.index].skip = { after: s.after, suggest: s.suggest };
    if (fixable(outline[s.index], s.suggest)) rows[s.index].fix = s.suggest;
  }
  const firstOwn = rows.find((r) => r.heading.owner.kind !== 'shell');
  const titleFix = review.missingTitle && firstOwn && fixable(firstOwn.heading, 1) ? firstOwn : undefined;
  return { rows, review, uninspected, ...(titleFix ? { titleFix } : {}) };
}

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

/** The placement field that sets a heading's level, for the Inspector to open with focus on it, when it can. */
export function levelField(
  state: ProjectState,
  h: OutlineHeading
): { owner: OwnerRef; nodeId: string; prop: string; itemId?: string; field?: string; label: string } | null {
  const src = h.levelSource;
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
