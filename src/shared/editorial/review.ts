/**
 * The owner's Review Inbox (#4345): what contributors sent, as Builder lists it, compares it with the project and
 * decides it. Everything here crosses from the main process to the editor, so it holds only what a review shows:
 * never a key, an envelope, a link's secret or a file's path.
 *
 * A submission is one round of a writer's work on one assignment; the rounds of one writer's assignment make a thread.
 * The owner decides one round at a time: accepts it into the project as a draft, approves it, rejects it, or asks the
 * writer for changes (the last three are sealed back to the writer's link, staging.ts).
 *
 * Where the owner changed a place in the project since the writer started from it, and the writer changed it too, the
 * owner chooses which to keep (PlaceChoice). A choice is bound to the value it was made against (placeToken), so a
 * place changed again after the owner looked is asked about again rather than written over.
 */
import { z } from 'zod';
import { canonicalJson } from './bytes';
import type { DiffRow, DiffSection } from './diff';
import type { BriefTarget, GrantRole, ReviewDecision } from './limits';
import { TEXT_MAX } from './content';
import { ID_SCHEMA } from './wire';

/** What the owner may decide about a round. */
export const OWNER_ACTIONS = ['accept-draft', 'approve', 'reject', 'request-changes'] as const;
export type OwnerAction = (typeof OWNER_ACTIONS)[number];

/** A submission, by the mailbox it came through and its ID. */
export const REVIEW_REF_SCHEMA = z.strictObject({ mailboxId: ID_SCHEMA, submissionId: ID_SCHEMA });
export type ReviewRef = z.infer<typeof REVIEW_REF_SCHEMA>;

/**
 * A short token for a value as a place of the project holds it, the same for the same value however it was read. Not a
 * secret: it only tells a choice made against one value from a later one.
 */
export function placeToken(value: unknown): string {
  const text = value === undefined ? '-' : textOf(value);
  // FNV-1a twice, from two starting points: 64 bits, kept free of any runtime's crypto (the relay type-checks this too).
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 15);
  }
  const part = (n: number) => (n >>> 0).toString(36).padStart(7, '0');
  return `${text.length.toString(36)}.${part(a)}${part(b)}`;
}

/** The value as text for its token: canonical, or as JSON writes it for one canonical JSON refuses (a lone surrogate). */
function textOf(value: unknown): string {
  try {
    return canonicalJson(value);
  } catch {
    return JSON.stringify(value) ?? String(value);
  }
}

/** The owner's choice at a place both changed: keep the project's value (`mine`) or take the writer's. */
export const PLACE_CHOICE_SCHEMA = z.strictObject({
  place: z.string().min(1).max(300),
  take: z.enum(['mine', 'writer']),
  /** placeToken of the project's value the choice was made against. */
  current: z.string().min(1).max(40)
});
export type PlaceChoice = z.infer<typeof PLACE_CHOICE_SCHEMA>;

/** A decision the owner made in the Review Inbox. */
export const REVIEW_DECISION_SCHEMA = z
  .strictObject({
    ref: REVIEW_REF_SCHEMA,
    action: z.enum(OWNER_ACTIONS),
    choices: z.array(PLACE_CHOICE_SCHEMA).max(2000).default([]),
    /** What the writer is told: needed to ask for changes, optional with a rejection. */
    feedback: z.string().max(TEXT_MAX).optional(),
    /** Land a decision an earlier try may have landed and lost (one the inbox said was interrupted). */
    again: z.boolean().optional(),
    /**
     * With an approval: whether the owner was shown it would make the entry or page public (ReviewDetail.publishes).
     * One that would now do otherwise is refused, to be looked at again.
     */
    publishes: z.boolean().optional()
  })
  .refine((d) => new Set(d.choices.map((c) => c.place)).size === d.choices.length, 'A place is chosen twice.')
  .refine((d) => d.action !== 'request-changes' || !!d.feedback?.trim(), 'Say what the writer should change.');
export type ReviewDecisionInput = z.input<typeof REVIEW_DECISION_SCHEMA>;

/**
 * Where a round stands: waiting for the owner, accepted into the project as a draft (still to be approved), approved,
 * rejected, sent back for changes, or passed over by a later round of the same work.
 */
export type RoundState = 'waiting' | 'accepted-draft' | 'approved' | 'rejected' | 'changes-requested' | 'superseded';

/** An Editor's word on a round: the owner reads it, and decides. */
export interface ReviewRecommendation {
  /** The Editor, as the owner named their link. */
  editor: string;
  decision: ReviewDecision;
  feedback: string | null;
  at: number;
}

/** One round of a writer's work, as the inbox lists it. */
export interface ReviewRound {
  ref: ReviewRef;
  /** 1 for the writer's first submission of this work, then 2, and so on. */
  round: number;
  /** When the writer's device sealed it. */
  sentAt: number;
  state: RoundState;
  /** The writer's note to whoever reviews it. */
  note: string | null;
  /** How many photos came with it. */
  photos: number;
  recommendations: ReviewRecommendation[];
  /** What an approval without the owner (Auto-accept) came to, when one was tried and left it for the owner. */
  unattended: { result: 'accepted' | 'review' | 'interrupted'; reasons: string[] } | null;
  /** Whether the owner's word on it has reached the relay for the writer: null when there is none to send. */
  replySent: boolean | null;
}

/** A writer's work on one assignment: its rounds, newest first. */
export interface ReviewThread {
  key: string;
  /** What was asked ("A post on the spring open day"). */
  title: string;
  target: BriefTarget;
  /** A new entry or page, or a change to one the project has. */
  mode: 'create' | 'assigned';
  /** Where it goes: the collection's name, or the page's title. */
  where: string;
  /** The collection, for an entry: what Content's badge counts it under. */
  collectionId: string | null;
  writer: { name: string; role: GrantRole };
  rounds: ReviewRound[];
  /** Whether the owner has something to decide in it. */
  waiting: boolean;
}

/** The Review Inbox's list. */
export interface ReviewInbox {
  /** Threads the owner has something to decide in: all, the entries' (by collection), and the pages'. */
  waiting: { all: number; entries: number; pages: number; byCollection: Record<string, number> };
  threads: ReviewThread[];
}

/** An attached photo of a round, as the inbox shows it. Its picture comes from editorialReviewMedia. */
export interface ReviewPhoto {
  attachmentId: string;
  name: string;
  mediaType: string;
  width: number;
  height: number;
}

/**
 * A place the owner changed in the project since the writer started from it. `conflict`: the writer changed it too,
 * to something else, and the owner chooses. `kept`: only the owner changed it, and it stays as the project has it.
 * `gone`: it is no longer in the project as the writer had it, and the writer's change there cannot land.
 */
export interface ReviewPlace {
  place: string;
  label: string;
  state: 'conflict' | 'kept' | 'gone';
  /** placeToken of the project's value now: what a choice here is bound to. */
  current: string;
  /** The owner's change since the brief, and the writer's: each compared with where both started. */
  yours: DiffRow[];
  theirs: DiffRow[];
  /** The project's value here as it is, unchanged: how the place stays when the owner keeps their own. */
  asIs: DiffRow[];
  /** Why the project's value here cannot be shown, when it cannot. */
  unavailable?: string;
}

/** One round compared with the project, for the owner to decide. */
export interface ReviewDetail {
  ref: ReviewRef;
  thread: Omit<ReviewThread, 'rounds' | 'waiting'>;
  round: ReviewRound;
  /**
   * `current`: the sections compare the project as it is now with what approving would leave (Current and Proposed).
   * `start`: a new entry or page, compared with what the writer started from.
   */
  compare: 'current' | 'start';
  /** Every field the brief offered, changed or not; a row with a `place` that is a conflict is decided in `places`. */
  sections: DiffSection[];
  places: ReviewPlace[];
  photos: ReviewPhoto[];
  /** What the owner may decide now. */
  actions: OwnerAction[];
  /** Whether approving makes the entry or page public (a new one, or a draft), or changes one that is public already. */
  publishes: boolean;
  /** Why it cannot be accepted or approved as it stands, when it cannot (it may still be rejected or sent back). */
  blocked: string | null;
  /** Whether the writer's link can still be told of a decision (not revoked, ended, or no longer kept). */
  tells: boolean;
  /** An earlier try to accept or approve it stopped part way, and may be in the project already. */
  interrupted: boolean;
  /** What approving does, in a sentence. */
  effect: string;
}

/** What a decision came to. */
export type ReviewDecisionResult =
  | { status: 'done'; message: string }
  /** The project changed at a place the owner chose about, or another place both changed: look again. */
  | { status: 'conflict'; message: string }
  /** An earlier try stopped part way and may have landed: decide again with `again` to land it anyway. */
  | { status: 'interrupted'; message: string }
  | { status: 'refused'; message: string };

/** A photo's picture, for the inbox's preview. */
export interface ReviewMedia {
  mediaType: string;
  bytes: Uint8Array;
}

export type { DiffRow, DiffSection };
