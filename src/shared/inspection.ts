/**
 * What a layout inspection reports (see the preview bridge's `inspect` and main/layout-inspection): computed styles and
 * geometry only, never a pixel. The bridge names each element by where it rendered (`desc`); the main process turns
 * that into `ref`, the reference the assistant's operations take (owner, nodeId, partId, itemId).
 */
import type { OwnerRef } from './types';

/** Where an element rendered, as the editor's markup records it (`data-so-ctx`, `data-so-node`, `data-so-items`). */
export interface InspectionDesc {
  ctx: string;
  node: string;
  items: string;
  /** A declared part of a code component, and the item of a repeated part when present. */
  part?: string;
  partItem?: string;
  /** The finding is about something inside this element that the editor does not know by itself (a code component's markup). */
  inside?: boolean;
}

/**
 * The element to change for a finding, as operations address it: a node of the owner's own tree and, on a component
 * placement, the part and the one list item. `match` says when it is broader than the element measured: the
 * declared part around it, the placement as a whole, or (`container`) the node holding markup the editor does not
 * address on its own, such as a link in rich text.
 */
export interface InspectionRef {
  owner: OwnerRef;
  nodeId: string;
  partId?: string;
  itemId?: string;
  match?: 'nearest-part' | 'placement' | 'container';
  /**
   * For an element of a component placed inside a project component's design: the same element in that design,
   * which changes every placement of the design (the placement's own part, above, changes only this one).
   */
  definition?: InspectionRef;
}

/** The defect classes the readability checks report, one finding per element (see `InspectionChecks`). */
export type ReadabilityKind = 'low-contrast' | 'overlap' | 'clipped-text' | 'small-tap-target' | 'contrast-unverified';

/** How many candidates one check measured, how many failed, and how many could not be measured without pixels. */
export interface CheckCount {
  checked: number;
  failed: number;
  unverified: number;
  /** Set when the check does not apply to this measurement (tap targets above phone width). */
  skipped?: string;
  /** Set when the page had more candidates than one inspection measures. */
  incomplete?: boolean;
}

/** The readability checks' totals, never capped: a clean page reports every count with nothing failed. */
export interface InspectionChecks {
  contrast: CheckCount;
  overlaps: CheckCount;
  clippedText: CheckCount;
  tapTargets: CheckCount;
}

export interface InspectionIssue {
  kind: string;
  message?: string;
  /** Text the element shows, cut short, so the finding can be recognised. */
  text?: string;
  /** Raw, from the bridge; replaced by `ref` before the report leaves the editor. */
  desc?: InspectionDesc;
  ref?: InspectionRef;
  /** How many elements (repeated items) the finding stands for, when more than one. */
  count?: number;
  /** For an overlap: the box it overlaps. */
  with?: { desc?: InspectionDesc; ref?: InspectionRef; text?: string };
  [measurement: string]: unknown;
}

/** Lengths on a box's four sides in CSS pixels; a side without one is left out. */
export type InspectionSides = Partial<Record<'top' | 'right' | 'bottom' | 'left', number>>;

/**
 * A box's own spacing and sizes as the browser computed them (a size only where the styles set one), and what its
 * container does to it: the directions it stretches it in, and the one flex growth may widen or heighten it in.
 */
export interface InspectionSizing {
  margin?: InspectionSides;
  padding?: InspectionSides;
  border?: InspectionSides;
  width?: string;
  height?: string;
  minWidth?: string;
  minHeight?: string;
  maxWidth?: string;
  maxHeight?: string;
  aspectRatio?: string;
  /** The gaps a flex or grid container keeps between what it holds. */
  gap?: { row?: string; column?: string };
  position?: string;
  stretches?: Array<'width' | 'height'>;
  grows?: 'width' | 'height';
}

/** An element a layout names: in a few words (`main#main`), and by the editor's address where it has one. */
export interface InspectionPlace {
  element: string;
  desc?: InspectionDesc;
  ref?: InspectionRef;
}

/**
 * Why some of a space is there. `by` is `this` (the element asked for), `neighbor` (the box the space is to) or
 * another element in a few words, an ancestor as `within` names it. `cause` is the property that makes it
 * (`margin-top`, `padding-bottom`, `row-gap`, `min-height`…), or `page-fills-window` (a short page stretched to the
 * window), `flex-grow`, `stretch`, `taller-sibling`, `alignment`, `grid-tracks` (a grid's gaps and unfilled rows or columns together), `overflow`, or `other` when it cannot be told.
 */
export interface InspectionSpaceReason {
  px: number;
  cause: string;
  by: string;
  /** A collapsed margin: the space the margins it hides would still hold without it. */
  over?: number;
  desc?: InspectionDesc;
  ref?: InspectionRef;
}

/** The nearest box on one side, the space to it (negative when they overlap), the padding on its near side and the reasons. */
export interface InspectionNeighbour extends InspectionPlace {
  space: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  from?: InspectionSpaceReason[];
}

/** What sizes an element asked for and what makes the space around it (the bridge's spaceAround, #6938). */
export interface InspectionLayout extends InspectionSizing {
  above?: InspectionNeighbour;
  below?: InspectionNeighbour;
  left?: InspectionNeighbour;
  right?: InspectionNeighbour;
  /** The ancestors that add space around it, the nearest first, up to the page's body. */
  within?: Array<InspectionPlace & InspectionSizing>;
  /** A box on some side was not looked for: a container held too many, or time ran out. */
  incomplete?: boolean;
}

/** The notes on a page's rhythm: advice on composition, never a defect (see `InspectionRhythmNote`). */
export type RhythmKind = 'repeated-layout' | 'crowded-actions' | 'heading-scale';

/**
 * A note on how a page's sections follow one another, which the layout inspection lists apart from its findings
 * (`report.rhythm`, on a page of two or more sections): three or more sections in a row with one layout on one
 * background, or each with a filled button (from the first, `ref`, to the last, `with.ref`, numbered as the page lists
 * its sections); an inner heading (`ref`) as large as the page's h1 (`with.ref`). At most one of each kind.
 */
export interface InspectionRhythmNote {
  kind: RhythmKind;
  message: string;
  /** Where a run of sections starts and ends, numbered from 1 as the page lists them. */
  sections?: { first: number; last: number };
  text?: string;
  desc?: InspectionDesc;
  ref?: InspectionRef;
  with?: { desc?: InspectionDesc; ref?: InspectionRef; text?: string };
  [measurement: string]: unknown;
}

/** Each kind of finding the checks report: the elements failing, and those it could not measure. */
export const CHECK_KINDS: Record<keyof InspectionChecks, { failed: ReadabilityKind; unverified?: ReadabilityKind }> = {
  contrast: { failed: 'low-contrast', unverified: 'contrast-unverified' },
  overlaps: { failed: 'overlap' },
  clippedText: { failed: 'clipped-text' },
  tapTargets: { failed: 'small-tap-target' }
};
