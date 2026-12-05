/**
 * The preview check of a changed code component's motion (#3512): what is asked of it and what it found. The app
 * loads a page that shows the component twice, once for a visitor who welcomes motion and once for one who asks for
 * reduced motion, and reads whether the component's content shows in each once its motion has settled. The motion's
 * timing is never measured.
 */

/** A placement to look in: the tree it belongs to, as the preview marks it (`page:<id>`, `shell:header`), and its node. */
export interface MotionTarget {
  ctx: string;
  node: string;
}

/** Where to load the component: a page and its placements there, or its own isolated preview with its starting content. */
export type MotionAt = { pageId: string; targets: MotionTarget[] } | { definitionId: string };

export type MotionCheckResult =
  /** Everything of the placements' content that shows in one pass shows in the other, and something does. */
  | { status: 'shown'; count: number }
  /**
   * Content that stays hidden once the motion settles (`moving`: with motion allowed), or for a visitor who asks for
   * reduced motion (`reduced`), each named by its text.
   */
  | { status: 'hidden'; moving: string[]; reduced: string[] }
  /** The page could not be loaded or measured, or the placements were not found on it. */
  | { status: 'unchecked'; why: string };
