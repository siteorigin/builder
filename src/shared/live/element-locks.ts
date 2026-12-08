import { z } from 'zod';
import { DISPLAY_NAME_MAX, GUEST_ID_RE } from './limits';
import { ELEMENT_REF_SCHEMA, type ElementTarget } from './messages';
import { normalizeDisplayName } from './names';

/**
 * Soft edit locks in a live session (#4647). Selecting an element is a claim on editing it: the first editor in the
 * session to select it (the host, or a collaborator) edits it, and anyone else who selects it meanwhile looks at it
 * read-only, with who is editing it named and a way to take it over. The host keeps the locks (main/live/element-locks.ts)
 * and tells each editor only what its own claim is now: never a table of everyone's.
 *
 * A claim is made for each selection with an ID of its own, so an answer about an earlier selection (A, then B, then A
 * again) is told apart from one about this one, whatever order they arrive in, and never shown.
 *
 * It imports nothing of the app, as messages.ts does not.
 */

/** The ID an editor gives each claim it makes. */
export const LOCK_CLAIM_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const claimId = z.string().regex(LOCK_CLAIM_ID_RE);
/** Who holds an element, by ownership changes counted over the whole session: a newer one has a higher number. */
const version = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/**
 * What an editor asks: to claim the element it selected (null: nothing, which lets go of what it held or waited for),
 * or to take over the element its claim waits for from whoever edits it now, as of the `version` it was shown.
 */
export const LOCK_COMMAND_SCHEMA = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('select'), claimId, ref: ELEMENT_REF_SCHEMA.nullable() }).strict(),
  z.object({ kind: z.literal('take'), claimId, version: version.min(1) }).strict()
]);
export type LockCommand = z.infer<typeof LOCK_COMMAND_SCHEMA>;

const holder = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('host') }).strict(),
  z
    .object({
      kind: z.literal('guest'),
      guestId: z.string().regex(GUEST_ID_RE),
      displayName: z.string().refine((s) => normalizeDisplayName(s, DISPLAY_NAME_MAX) === s)
    })
    .strict()
]);
/** Who edits an element: the host, or a collaborator by its ID and the name it is shown by. */
export type LockHolder = z.infer<typeof holder>;

/**
 * An editor's claim as it stands: the element it is for (null when it claims nothing), whether this editor edits it
 * (`own`), and otherwise who does (`holder`), as of `version`. A claim on an element always has one or the other.
 */
export const LOCK_VIEW_SCHEMA = z
  .object({ claimId, ref: ELEMENT_REF_SCHEMA.nullable(), own: z.boolean(), holder: holder.nullable(), version })
  .strict()
  .refine((v) => (v.ref === null ? !v.own && v.holder === null && v.version === 0 : v.own !== (v.holder !== null)), {
    message: 'A claim on an element is either this editor’s or someone else’s; a claim on nothing is neither.'
  });
export type LockView = z.infer<typeof LOCK_VIEW_SCHEMA>;

/**
 * The host telling an editor its claim changed without its asking: whoever edited what it waits for let go, so it
 * edits it now, or it is still waiting and someone else edits it now. `takenBy` names who took it over from this
 * editor, said once, to the editor that was editing it.
 */
export const LOCK_CHANGED_SCHEMA = z.object({ view: LOCK_VIEW_SCHEMA, takenBy: holder.optional() }).strict();
export type LockChanged = z.infer<typeof LOCK_CHANGED_SCHEMA>;

/** A claim's view as an editor reads it from the host, or null when it is not one. */
export function readLockView(value: unknown): LockView | null {
  const parsed = LOCK_VIEW_SCHEMA.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** A `lock:changed` payload as an editor reads it, or null when it is not one. */
export function readLockChanged(value: unknown): LockChanged | null {
  const parsed = LOCK_CHANGED_SCHEMA.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The element a lock is on, as one string: the node in its owner, or for anything inside a component placed there (one
 * of its parts, an item of one of its lists, a node of its design) the placement, since every change to any of those is
 * written to the placement, and its Inspector reaches each of its parts. A header or footer element is the same one on
 * every page it shows on. IDs may hold any character, so it is JSON, never joined with a separator.
 */
export function lockKey(ref: ElementTarget): string {
  return JSON.stringify([ref.owner.kind, ref.owner.id, ref.instancePath[0] ?? ref.nodeId]);
}

/** The name the editor shows for who edits an element. */
export const holderName = (who: LockHolder): string => (who.kind === 'host' ? 'The host' : who.displayName);
