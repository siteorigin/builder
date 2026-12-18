import type { CopyOnlyGrant } from '@shared/api';
import type { ContactEntry, ContentMatch, ReplacePlan } from '@shared/find-content';
import type { GuestRole } from '@shared/live/limits';
import { pagesShowing, type ShellPart } from '@shared/page-shell';
import type { SampleContactKind } from '@shared/sample-contact';
import type { ProjectState } from '@shared/types';
import { projectQuery } from '../protocol';

/** A replacement Find and replace reviews (panels/FindReplace.tsx), as the dialog asks the project worker for its plan (#4299). */
export interface ReplaceAsk {
  /** The matches chosen, as the worker found them in the same copy of the project. */
  chosen: ContentMatch[];
  replacement: string;
  /** The destinations the search lists itself (by partKey), so none is listed again as a call link left behind. */
  listed: string[];
  /** The words the search lists itself, by partKey and range, so none is offered again as a label left behind (#6815). */
  listedWords: Array<[string, number, number]>;
  /** The call links left behind the author chose to change too, as `callKey` names them. */
  calls: string[];
  /** The labels left behind (#6815) the author chose to leave as they are, as `callKey` names them: every other one changes too. */
  labelsOff: string[];
  /** The catalogue's sample the search is for: removing it takes the contact details that show only it whole (#6832). Null in any other search. */
  sample: SampleContactKind | null;
  role: GuestRole | null;
  grant: CopyOnlyGrant | null;
}

export interface ReplaceReview {
  /** What Replace makes: the chosen matches, and the call links chosen with them. */
  plan: ReplacePlan;
  /** The call links the chosen words leave dialling the number they replace (#6411), chosen or not. */
  calls: ContentMatch[];
  /** The labels the chosen call links leave showing the number they dialled (#6815), chosen or not. */
  labels: ContentMatch[];
  /** The contact details the removal of a sample takes whole, each with its chosen matches. */
  entries: ContactEntry[];
  /**
   * When the plan is refused for a removal: the chosen links the project refuses to leave empty, each tried alone, and
   * whether the rest would go through without them. Empty and false otherwise.
   */
  refused: string[];
  remainderOk: boolean;
  /** Why the host would refuse a live session guest's batch by its edits (lib/find-guest.ts guestBatchProblem), or null. */
  guestRefusal: string | null;
}

/**
 * A call link or label left behind as the author chose it: one whose number, or the pages that show it, change since has to
 * be chosen again.
 */
export const callKey = (state: ProjectState, m: ContentMatch): string =>
  JSON.stringify([
    m.id,
    m.match,
    m.field.owner.kind === 'shell'
      ? pagesShowing(state, m.field.owner.id as ShellPart, m.field.nodeId)
          .map((p) => p.id)
          .sort()
      : null
  ]);

/** The edits a replacement makes and what is in its way, dry-run away from the editor's thread. */
export const reviewReplace = projectQuery<ReplaceAsk, ReplaceReview>('plan-replace');
