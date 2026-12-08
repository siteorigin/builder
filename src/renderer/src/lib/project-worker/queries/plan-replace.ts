import type { CopyOnlyGrant } from '@shared/api';
import type { ContentMatch, ReplacePlan } from '@shared/find-content';
import type { GuestRole } from '@shared/live/limits';
import { projectQuery } from '../protocol';

/** A replacement Find and replace reviews (panels/FindReplace.tsx), as the dialog asks the project worker for its plan (#4299). */
export interface ReplaceAsk {
  /** The matches chosen, as the worker found them in the same copy of the project. */
  chosen: ContentMatch[];
  replacement: string;
  role: GuestRole | null;
  grant: CopyOnlyGrant | null;
}

export interface ReplaceReview {
  plan: ReplacePlan;
  /**
   * When the plan is refused for a removal: the chosen links the project refuses to leave empty, each tried alone, and
   * whether the rest would go through without them. Empty and false otherwise.
   */
  refused: string[];
  remainderOk: boolean;
  /** Why the host would refuse a live session guest's batch by its edits (lib/find-guest.ts guestBatchProblem), or null. */
  guestRefusal: string | null;
}

/** The edits a replacement makes and what is in its way, dry-run away from the editor's thread. */
export const reviewReplace = projectQuery<ReplaceAsk, ReplaceReview>('plan-replace');
