import { z } from 'zod';
import { LABEL_MAX, PROJECT_KEY_SCHEMA, TEXT_MAX } from './content';
import { GRANT_ROLES, MAX_ASSIGNMENTS_PER_GRANT } from './limits';
import { GENERATION_SCHEMA, ID_SCHEMA } from './wire';

/**
 * The owner's Contributors dialog (#4344): what the editor asks the main process for when it mints, reissues, revokes
 * or trusts a contributor's link, and what it is shown of the links the project has issued. Nothing here is secret: a
 * link's fragment never reaches the editor (the main process puts it on the clipboard), nor does any key.
 */

export type GrantRole = (typeof GRANT_ROLES)[number];

/** How long a new link's grant lasts, in days: the owner's signed deadline, within which a claim lasts 30 days at most. */
export const INVITE_WINDOWS = [1, 7, 30] as const;
export type InviteWindow = (typeof INVITE_WINDOWS)[number];
export const DEFAULT_INVITE_WINDOW: InviteWindow = 7;

/**
 * One thing a link's writer is given to do: write new entries in a collection, revise an entry, draft a new prose page
 * (a privacy policy, terms), revise an existing page's prose, or rewrite a page's copy field by field.
 */
export const INVITE_TARGET_SCHEMA = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('collection'), collectionId: PROJECT_KEY_SCHEMA }),
  z.strictObject({ kind: z.literal('entry'), collectionId: PROJECT_KEY_SCHEMA, entryId: PROJECT_KEY_SCHEMA }),
  z.strictObject({ kind: z.literal('new-page'), title: z.string().trim().min(1).max(LABEL_MAX) }),
  z.strictObject({ kind: z.literal('prose-page'), pageId: PROJECT_KEY_SCHEMA }),
  z.strictObject({ kind: z.literal('page-copy'), pageId: PROJECT_KEY_SCHEMA })
]);
export type InviteTarget = z.infer<typeof INVITE_TARGET_SCHEMA>;

/** What makes two targets the same one: a new page by its title, whatever its case and spaces. */
export const targetKey = (t: InviteTarget): string =>
  t.kind === 'collection'
    ? `c/${t.collectionId}`
    : t.kind === 'entry'
      ? `e/${t.collectionId}/${t.entryId}`
      : t.kind === 'new-page'
        ? `n/${t.title.trim().toLowerCase()}`
        : `${t.kind}/${t.pageId}`;

/**
 * What the owner trusts a grant to do unattended, as the dialog asks it: Auto-accept, and Auto-deploy to the publishing
 * host the dialog showed (its binding ID), which must still be the project's when it is kept.
 */
export const TRUST_INPUT_SCHEMA = z
  .strictObject({
    autoAccept: z.boolean(),
    autoDeploy: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .nullable()
  })
  .refine((t) => t.autoAccept || !t.autoDeploy, 'Auto-deploy needs Auto-accept.');
export type TrustInput = z.infer<typeof TRUST_INPUT_SCHEMA>;

/** A new link, as the owner fills it in. */
export const INVITE_DRAFT_SCHEMA = z
  .strictObject({
    /** Who the link is for, in the owner's words: never shown to anyone else. */
    name: z.string().trim().min(1).max(LABEL_MAX),
    role: z.enum(GRANT_ROLES),
    /** The site author (siteorigin/authors.json) the writer's work may be credited to. */
    authorId: PROJECT_KEY_SCHEMA.nullable(),
    days: z.union(INVITE_WINDOWS.map((d) => z.literal(d)) as unknown as [z.ZodLiteral<1>, z.ZodLiteral<7>, z.ZodLiteral<30>]),
    allowAttachments: z.boolean(),
    targets: z
      .array(INVITE_TARGET_SCHEMA)
      .min(1)
      .max(MAX_ASSIGNMENTS_PER_GRANT)
      .refine((t) => new Set(t.map(targetKey)).size === t.length, 'The same thing is given twice.'),
    /** A note for the writer, shown with every assignment. */
    instructions: z.string().max(TEXT_MAX),
    trust: TRUST_INPUT_SCHEMA,
    /**
     * An Editor who reads the writer's work and recommends what to do with it before the owner decides (#4345): a second
     * link, for them, made with this one and naming them as its reviewer. Not for an Editor's own link.
     */
    reviewer: z
      .strictObject({ name: z.string().trim().min(1).max(LABEL_MAX) })
      .nullable()
      .optional()
  })
  .refine((d) => d.role !== 'contributor' || !d.trust.autoAccept, 'A Contributor’s work is always reviewed.')
  .refine((d) => d.role !== 'editor' || !d.reviewer, 'An Editor’s own work is not reviewed by another Editor.');
export type InviteDraft = z.infer<typeof INVITE_DRAFT_SCHEMA>;

/** A grant at one generation: what every change to it names, so a change made to a link reissued since is refused. */
export const GRANT_REF_SCHEMA = z.strictObject({ grantId: ID_SCHEMA, generation: GENERATION_SCHEMA });
export type GrantRef = z.infer<typeof GRANT_REF_SCHEMA>;

/**
 * Where a link stands. `pending`: kept here, not yet registered at the relay (Builder registers it as soon as it can).
 * `unclaimed`: waiting for its writer to open it. `claimed`: a browser has it. `expired` and `revoked`: it no longer
 * works.
 */
export type ContributorLinkState = 'pending' | 'unclaimed' | 'claimed' | 'expired' | 'revoked';

/** One thing a link was given, as the dialog lists it. */
export interface ContributorAssignment {
  target: 'entry' | 'document-page' | 'page-copy';
  mode: 'create' | 'assigned';
  /** The assignment's title ("Revise “Opening hours”"). */
  title: string;
}

/** One link the project issued, as the dialog shows it. */
export interface ContributorLink {
  grantId: string;
  generation: number;
  name: string;
  role: GrantRole;
  authorId: string | null;
  allowAttachments: boolean;
  /** When it stops working: its signed deadline, or sooner once claimed (30 days from the claim). */
  expiresAt: number;
  /** The window it was issued for, in days, which a reissue starts again. */
  days: number;
  assignments: ContributorAssignment[];
  state: ContributorLinkState;
  /** Revoked here, and the relay has not confirmed it yet: Builder tells it each time it syncs. */
  revokePending: boolean;
  /** Whether its state came from the relay just now; false when the relay could not be asked. */
  checked: boolean;
  policy: TrustInput;
  /** Whether its link can still be copied: issued while this project has been open, registered, and not claimed yet. */
  copyable: boolean;
}

/** The publishing host an unattended deploy may go to: the project's bound host, as the dialog names it. */
export interface ContributorHost {
  bindingId: string;
  label: string;
}

/**
 * The dialog's view of the open project. `unenrolled`: no contributor links yet (`relay` is where they would be made,
 * or why it cannot be used). `moved`: the project's links are kept for the folder it was in before (`boundDir`), and
 * nothing is received here until the owner says so. `copied`: this folder is a copy; the original at `boundDir` receives
 * them. `bound`: this folder receives them.
 */
export type ContributorsView =
  | { state: 'read-only'; reason: string }
  | { state: 'unenrolled'; relay: { ok: true; url: string } | { ok: false; message: string } }
  | { state: 'moved' | 'copied'; boundDir: string }
  | {
      state: 'bound';
      relay: string;
      /** Whether the relay has the project's mailbox yet: links can be made before, and are registered once it does. */
      provisioned: boolean;
      links: ContributorLink[];
      host: ContributorHost | null;
      /** Why the relay could not be asked how the links stand, when it could not. */
      statusProblem: string | null;
      /** How many more links the mailbox can hold. */
      room: number;
    };

/** What a target of the form offers, as the project has it now. */
export interface ContributorTargets {
  collections: Array<{ id: string; name: string; entries: Array<{ id: string; title: string }> }>;
  /** Pages with prose a writer can be given. */
  prosePages: Array<{ id: string; title: string }>;
  /** Pages with copy a writer can rewrite. */
  copyPages: Array<{ id: string; title: string }>;
  authors: Array<{ id: string; name: string }>;
}

/** What a Contributors request answers: its value, or why it was refused, in the owner's words. */
export type ContributorsResult<T> = { ok: true; value: T } | { ok: false; message: string };
