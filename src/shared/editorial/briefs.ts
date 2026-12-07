import { z } from 'zod';
import { digest64, fixedBytes, randomBytes, toBase64Url, transcript } from './bytes';
import {
  attachmentRefs,
  creditKey,
  CREDIT_OPTION_SCHEMA,
  CREDIT_SCHEMA,
  FIELD_DESCRIPTOR_SCHEMA,
  fieldValueSchema,
  IMAGE_REF_SCHEMA,
  LABEL_MAX,
  LINE_MAX,
  MAX_BRIEF_FIELDS,
  MAX_CHOICES,
  PROJECT_KEY_SCHEMA,
  RICH_TEXT_SCHEMA,
  RUN_SCHEMA,
  TEXT_MAX,
  type FieldDescriptor
} from './content';
import {
  ATTACHMENT_MEDIA_TYPES,
  MAX_ASSIGNMENTS_PER_GRANT,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_REVIEWERS_PER_ASSIGNMENT,
  REVIEW_DECISIONS,
  type BriefTarget
} from './limits';
import {
  DIGEST_SCHEMA,
  GENERATION_SCHEMA,
  GRANT_SCOPE_SCHEMA,
  ID_SCHEMA,
  KEY32_SCHEMA,
  P256_KEY_SCHEMA,
  TIME_SCHEMA,
  VERSION_SCHEMA,
  type AttachmentDescriptor
} from './wire';

/**
 * Briefs and what answers them. A brief is what the owner asks of a writer for one assignment, sealed inside the
 * writer's invitation: a collection entry to write or revise, a prose page (a privacy policy, terms) to draft or
 * revise, or a page's copy to rewrite field by field. A submission is the writer's draft for it, and a decision is a
 * reviewer's answer. None of it is ever readable by the relay.
 *
 * Every brief carries a base digest: SHA-256 over a fresh random salt and what the writer starts from (the entry or
 * page as it was, or the template a new one starts as). Each submission's signed envelope carries it back, so the owner
 * sees whether the content changed since, and the salt keeps a short, guessable base from being found from the digest.
 */

const label = z.string().min(1).max(LABEL_MAX);
const line = z.string().max(LINE_MAX);
const text = z.string().max(TEXT_MAX);
const unique = <T>(values: readonly T[]) => new Set(values).size === values.length;

/** A page's address as a writer suggests it: lowercase segments after a slash. The owner chooses the real one. */
const ROUTE_HINT_SCHEMA = z
  .string()
  .max(LABEL_MAX)
  .regex(/^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*\/?)*$/);
const SEO_SCHEMA = z.strictObject({ title: line, description: line });

const briefBase = {
  v: VERSION_SCHEMA,
  assignmentId: ID_SCHEMA,
  /** What is asked, in a line ("A post on the spring open day"). */
  title: label,
  instructions: text,
  dueAt: TIME_SCHEMA.optional(),
  baseSalt: KEY32_SCHEMA,
  baseDigest: DIGEST_SCHEMA
};

/** An entry as a writer drafts it, and as an assigned entry's snapshot or a new entry's template shows it. */
export const ENTRY_DRAFT_SCHEMA = z.strictObject({
  title: line,
  excerpt: text,
  body: RICH_TEXT_SCHEMA,
  featuredImage: IMAGE_REF_SCHEMA.nullable(),
  /** The byline, in order. */
  credits: z.array(CREDIT_SCHEMA).max(MAX_CHOICES),
  /** Term IDs by taxonomy ID. */
  terms: z.record(PROJECT_KEY_SCHEMA, z.array(PROJECT_KEY_SCHEMA).max(MAX_CHOICES)),
  /** Custom field values by field name, each checked against the brief's descriptor of its field. */
  values: z.record(PROJECT_KEY_SCHEMA, z.unknown()),
  seo: SEO_SCHEMA
});
export type EntryDraft = z.infer<typeof ENTRY_DRAFT_SCHEMA>;

export const ENTRY_BRIEF_SCHEMA = z
  .strictObject({
    ...briefBase,
    target: z.literal('entry'),
    collection: z.strictObject({ id: PROJECT_KEY_SCHEMA, name: label }),
    /** The custom fields offered, in the order the writer sees them. */
    fields: z
      .array(FIELD_DESCRIPTOR_SCHEMA)
      .max(MAX_BRIEF_FIELDS)
      .refine((f) => unique(f.map((x) => x.name)), 'A field is offered twice.'),
    /** The terms the writer may file the entry under, by taxonomy. */
    taxonomies: z
      .array(
        z.strictObject({
          id: PROJECT_KEY_SCHEMA,
          label,
          terms: z
            .array(z.strictObject({ id: PROJECT_KEY_SCHEMA, label }))
            .max(MAX_CHOICES)
            .refine((t) => unique(t.map((x) => x.id)), 'A term is offered twice.')
        })
      )
      .max(MAX_BRIEF_FIELDS)
      .refine((t) => unique(t.map((x) => x.id)), 'A taxonomy is offered twice.'),
    /** The credits the byline may name, in the order they are offered. */
    credits: z
      .array(CREDIT_OPTION_SCHEMA)
      .max(MAX_CHOICES)
      .refine((c) => unique(c.map(creditKey)), 'A credit is offered twice.'),
    mode: z.enum(['create', 'assigned']),
    /** The entry being revised; null for a new one. */
    entryId: PROJECT_KEY_SCHEMA.nullable(),
    snapshot: ENTRY_DRAFT_SCHEMA
  })
  .refine((b) => (b.mode === 'create') === (b.entryId === null), 'Only an assigned entry names its entry.');
export type EntryBrief = z.infer<typeof ENTRY_BRIEF_SCHEMA>;

/** A prose page's rich text region, by the ID the owner gave it. */
const REGION_SCHEMA = z.strictObject({ regionId: PROJECT_KEY_SCHEMA, label, blocks: RICH_TEXT_SCHEMA });
const MAX_REGIONS = 50;

export const DOCUMENT_PAGE_DRAFT_SCHEMA = z
  .strictObject({
    title: line,
    routeHint: ROUTE_HINT_SCHEMA,
    seo: SEO_SCHEMA,
    /** The regions the writer changed, each once. */
    regions: z.array(z.strictObject({ regionId: PROJECT_KEY_SCHEMA, blocks: RICH_TEXT_SCHEMA })).max(MAX_REGIONS)
  })
  .refine((d) => unique(d.regions.map((r) => r.regionId)), 'A region is written twice.');
export type DocumentPageDraft = z.infer<typeof DOCUMENT_PAGE_DRAFT_SCHEMA>;

export const DOCUMENT_PAGE_BRIEF_SCHEMA = z
  .strictObject({
    ...briefBase,
    target: z.literal('document-page'),
    mode: z.enum(['create', 'assigned']),
    /** The page being revised; null for a new one. */
    pageId: PROJECT_KEY_SCHEMA.nullable(),
    snapshot: z
      .strictObject({
        title: line,
        routeHint: ROUTE_HINT_SCHEMA,
        seo: SEO_SCHEMA,
        regions: z.array(REGION_SCHEMA).min(1).max(MAX_REGIONS)
      })
      .refine((s) => unique(s.regions.map((r) => r.regionId)), 'A region is named twice.')
  })
  .refine((b) => (b.mode === 'create') === (b.pageId === null), 'Only an assigned page names its page.');
export type DocumentPageBrief = z.infer<typeof DOCUMENT_PAGE_BRIEF_SCHEMA>;

/**
 * Where a page-copy field lives, so the owner's Builder puts a change back where it came from however the page has
 * moved on: a text element, a component's property, a field of one item of a component's list, one cell or column
 * name of a table (by the table's own row and column IDs), or the page's search title or description. Never an index
 * that a reordering would point elsewhere.
 */
export const COPY_LOCATOR_SCHEMA = z.discriminatedUnion('at', [
  z.strictObject({ at: z.literal('node'), nodeId: PROJECT_KEY_SCHEMA }),
  z.strictObject({ at: z.literal('prop'), nodeId: PROJECT_KEY_SCHEMA, prop: PROJECT_KEY_SCHEMA }),
  z.strictObject({
    at: z.literal('list-item'),
    nodeId: PROJECT_KEY_SCHEMA,
    prop: PROJECT_KEY_SCHEMA,
    itemId: PROJECT_KEY_SCHEMA,
    field: PROJECT_KEY_SCHEMA
  }),
  z.strictObject({ at: z.literal('table-cell'), nodeId: PROJECT_KEY_SCHEMA, rowId: PROJECT_KEY_SCHEMA, columnId: PROJECT_KEY_SCHEMA }),
  z.strictObject({ at: z.literal('table-column'), nodeId: PROJECT_KEY_SCHEMA, columnId: PROJECT_KEY_SCHEMA }),
  z.strictObject({ at: z.literal('page'), field: z.enum(['seoTitle', 'description']) })
]);
export type CopyLocator = z.infer<typeof COPY_LOCATOR_SCHEMA>;

/** What a page-copy field holds: a line or paragraph of plain text, rich text, a picture, or a table cell's run. */
export const COPY_KINDS = ['text', 'richtext', 'image', 'cell'] as const;
export type CopyKind = (typeof COPY_KINDS)[number];
/** Which kinds each place holds. */
const KINDS_AT: Record<CopyLocator['at'], readonly CopyKind[]> = {
  node: ['text', 'richtext'],
  prop: ['text', 'richtext', 'image'],
  'list-item': ['text', 'richtext', 'image'],
  'table-cell': ['cell'],
  'table-column': ['text'],
  page: ['text']
};

/** The schema a page-copy field's value must meet. */
export function copyValueSchema(field: { kind: CopyKind; maxLength?: number }): z.ZodType {
  switch (field.kind) {
    case 'text':
      return z.string().max(field.maxLength ?? TEXT_MAX);
    case 'richtext':
      return RICH_TEXT_SCHEMA;
    case 'image':
      return IMAGE_REF_SCHEMA;
    case 'cell':
      return RUN_SCHEMA;
  }
}

/** One field of a page-copy worksheet: its stable ID, what it holds, its label, its current value and where it lives. */
export const COPY_FIELD_SCHEMA = z
  .strictObject({
    fieldId: PROJECT_KEY_SCHEMA,
    kind: z.enum(COPY_KINDS),
    label,
    maxLength: z.number().int().min(1).max(TEXT_MAX).optional(),
    value: z.unknown(),
    locator: COPY_LOCATOR_SCHEMA
  })
  .refine((f) => KINDS_AT[f.locator.at].includes(f.kind), 'The field’s kind is not one its place holds.')
  .refine((f) => copyValueSchema(f).safeParse(f.value).success, 'The field’s current value is not of its kind.');
export type CopyField = z.infer<typeof COPY_FIELD_SCHEMA>;

export const PAGE_COPY_BRIEF_SCHEMA = z
  .strictObject({
    ...briefBase,
    target: z.literal('page-copy'),
    pageId: PROJECT_KEY_SCHEMA,
    pageTitle: label,
    /** The page's sections in the order the page shows them, each with its fields in order. */
    sections: z
      .array(z.strictObject({ sectionId: PROJECT_KEY_SCHEMA, label, fields: z.array(COPY_FIELD_SCHEMA).min(1).max(MAX_CHOICES) }))
      .min(1)
      .max(MAX_CHOICES)
  })
  .refine((b) => unique(b.sections.map((s) => s.sectionId)), 'A section is named twice.')
  .refine((b) => unique(b.sections.flatMap((s) => s.fields.map((f) => f.fieldId))), 'A field is named twice.');
export type PageCopyBrief = z.infer<typeof PAGE_COPY_BRIEF_SCHEMA>;

export const PAGE_COPY_DRAFT_SCHEMA = z
  .strictObject({ changes: z.array(z.strictObject({ fieldId: PROJECT_KEY_SCHEMA, value: z.unknown() })).max(5000) })
  .refine((d) => unique(d.changes.map((c) => c.fieldId)), 'A field is changed twice.');
export type PageCopyDraft = z.infer<typeof PAGE_COPY_DRAFT_SCHEMA>;

export const BRIEF_SCHEMA = z.discriminatedUnion('target', [ENTRY_BRIEF_SCHEMA, DOCUMENT_PAGE_BRIEF_SCHEMA, PAGE_COPY_BRIEF_SCHEMA]);
export type Brief = z.infer<typeof BRIEF_SCHEMA>;

/** What a brief's base digest is taken over: the content the writer starts from, never the brief's offers or wording. */
export function briefProjection(brief: Brief): unknown {
  switch (brief.target) {
    case 'entry':
      return { mode: brief.mode, entryId: brief.entryId, snapshot: brief.snapshot };
    case 'document-page':
      return { mode: brief.mode, pageId: brief.pageId, snapshot: brief.snapshot };
    case 'page-copy':
      return {
        pageId: brief.pageId,
        sections: brief.sections.map((s) => ({
          sectionId: s.sectionId,
          fields: s.fields.map((f) => ({ fieldId: f.fieldId, kind: f.kind, value: f.value, locator: f.locator }))
        }))
      };
  }
}

/** A base digest: SHA-256 of the salt, the target and its projection, base64url. */
export function computeBaseDigest(salt: string, target: BriefTarget, projection: unknown): Promise<string> {
  if (!fixedBytes(salt, 32)) throw new Error('A base salt is 32 bytes.');
  return digest64(transcript('base', { salt, target, projection }));
}

/** Whether a brief's base digest is the one its salt and content make. */
export async function checkBriefDigest(brief: Brief): Promise<boolean> {
  return (await computeBaseDigest(brief.baseSalt, brief.target, briefProjection(brief))) === brief.baseDigest;
}

type Unsalted<T> = T extends unknown ? Omit<T, 'baseSalt' | 'baseDigest'> : never;
/** A brief as the owner issues it: a fresh salt, and the base digest of what it gives the writer to start from. */
export async function issueBrief(input: Unsalted<Brief>): Promise<Brief> {
  const baseSalt = toBase64Url(randomBytes(32));
  const draft = { ...input, baseSalt, baseDigest: 'A'.repeat(43) } as Brief;
  const brief = BRIEF_SCHEMA.parse({ ...draft, baseDigest: await computeBaseDigest(baseSalt, draft.target, briefProjection(draft)) });
  return brief;
}

/** What the body says of one attached picture: never in the clear, so the relay learns no file name or kind. */
export const ATTACHMENT_META_SCHEMA = z.strictObject({
  attachmentId: ID_SCHEMA,
  mediaType: z.enum(ATTACHMENT_MEDIA_TYPES),
  name: z
    .string()
    .min(1)
    .max(255)
    .refine((n) => !/[\u0000-\u001f\u007f/\\]/.test(n), 'Not a plain file name.'),
  bytes: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES)
});
export type AttachmentMeta = z.infer<typeof ATTACHMENT_META_SCHEMA>;

const bodyBase = {
  v: VERSION_SCHEMA,
  assignmentId: ID_SCHEMA,
  baseDigest: DIGEST_SCHEMA,
  /** A note to whoever reviews it. */
  note: text.optional(),
  /** The pictures attached, in the envelope's order. */
  attachments: z.array(ATTACHMENT_META_SCHEMA).max(MAX_ATTACHMENTS)
};

/** A submission's sealed body: the draft answering one brief. */
export const SUBMISSION_BODY_SCHEMA = z.discriminatedUnion('target', [
  z.strictObject({ ...bodyBase, target: z.literal('entry'), draft: ENTRY_DRAFT_SCHEMA }),
  z.strictObject({ ...bodyBase, target: z.literal('document-page'), draft: DOCUMENT_PAGE_DRAFT_SCHEMA }),
  z.strictObject({ ...bodyBase, target: z.literal('page-copy'), draft: PAGE_COPY_DRAFT_SCHEMA })
]);
export type SubmissionBody = z.infer<typeof SUBMISSION_BODY_SCHEMA>;

/** A review decision's sealed body. */
export const DECISION_BODY_SCHEMA = z.strictObject({ v: VERSION_SCHEMA, decision: z.enum(REVIEW_DECISIONS), feedback: text.optional() });
export type DecisionBody = z.infer<typeof DECISION_BODY_SCHEMA>;

/**
 * Everything a grant's link opens, sealed so the relay never reads it: the grant with its private details (the name
 * the owner knows the writer by, and the site author its work may be credited to), the grant's own X25519 private key
 * (submissions it reviews and decisions about its work are sealed to it), the owner's public keys, each assignment's
 * brief with the Editor reviewers the owner named for it and their public keys, and, for an Editor, the briefs of the
 * assignments it reviews.
 */
export const INVITATION_PAYLOAD_SCHEMA = z.strictObject({
  v: VERSION_SCHEMA,
  mailboxId: ID_SCHEMA,
  grant: z.strictObject({ scope: GRANT_SCOPE_SCHEMA, name: label.optional(), authorId: PROJECT_KEY_SCHEMA.optional() }),
  grantKey: KEY32_SCHEMA,
  owner: z.strictObject({ encryptionKey: KEY32_SCHEMA, signingKey: P256_KEY_SCHEMA }),
  assignments: z
    .array(
      z.strictObject({
        brief: BRIEF_SCHEMA,
        reviewers: z
          .array(z.strictObject({ grantId: ID_SCHEMA, generation: GENERATION_SCHEMA, encryptionKey: KEY32_SCHEMA }))
          .max(MAX_REVIEWERS_PER_ASSIGNMENT)
      })
    )
    .max(MAX_ASSIGNMENTS_PER_GRANT),
  reviewing: z.array(BRIEF_SCHEMA).max(MAX_ASSIGNMENTS_PER_GRANT * 4),
  issuedAt: TIME_SCHEMA
});
export type InvitationPayload = z.infer<typeof INVITATION_PAYLOAD_SCHEMA>;

/** Every asset ID a value names anywhere: the library pictures and recordings a brief shows or offers. */
function assetIds(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) for (const v of value) assetIds(v, into);
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      if (k === 'assetId' && typeof v === 'string') into.add(v);
      else assetIds(v, into);
    }
  return into;
}

const firstIssue = (result: { success: boolean; error?: { issues: { message: string }[] } }, where: string): string | null =>
  result.success ? null : `${where}: ${result.error?.issues[0]?.message ?? 'invalid'}`;

function entryProblem(brief: EntryBrief, draft: EntryDraft): string | null {
  const fields = new Map<string, FieldDescriptor>(brief.fields.map((f) => [f.name, f]));
  for (const [name, value] of Object.entries(draft.values)) {
    const field = fields.get(name);
    if (!field) return `The brief offers no field “${name.slice(0, 60)}”.`;
    const problem = firstIssue(fieldValueSchema(field).safeParse(value), `Field “${name}”`);
    if (problem) return problem;
  }
  for (const f of brief.fields) if (f.required && !Object.hasOwn(draft.values, f.name)) return `Field “${f.name}” is required.`;
  const offered = new Set(brief.credits.map(creditKey));
  const credits = draft.credits.map(creditKey);
  if (!unique(credits)) return 'A credit is named twice.';
  if (credits.some((c) => !offered.has(c))) return 'The byline names a credit the brief does not offer.';
  const taxonomies = new Map(brief.taxonomies.map((t) => [t.id, new Set(t.terms.map((x) => x.id))]));
  for (const [taxonomy, terms] of Object.entries(draft.terms)) {
    const allowed = taxonomies.get(taxonomy);
    if (!allowed) return `The brief offers no taxonomy “${taxonomy.slice(0, 60)}”.`;
    if (!unique(terms)) return 'A term is named twice.';
    if (terms.some((t) => !allowed.has(t))) return `A term of “${taxonomy}” is not one the brief offers.`;
  }
  return null;
}

function documentPageProblem(brief: DocumentPageBrief, draft: DocumentPageDraft): string | null {
  const regions = new Set(brief.snapshot.regions.map((r) => r.regionId));
  return draft.regions.every((r) => regions.has(r.regionId)) ? null : 'A region is not one the brief offers.';
}

function pageCopyProblem(brief: PageCopyBrief, draft: PageCopyDraft): string | null {
  const fields = new Map(brief.sections.flatMap((s) => s.fields.map((f) => [f.fieldId, f] as const)));
  for (const change of draft.changes) {
    const field = fields.get(change.fieldId);
    if (!field) return `The brief offers no field “${change.fieldId.slice(0, 60)}”.`;
    const problem = firstIssue(copyValueSchema(field).safeParse(change.value), `Field “${change.fieldId}”`);
    if (problem) return problem;
  }
  return null;
}

/**
 * Why a submission's body does not answer the brief it names, or null when it does: the same target, assignment and
 * base, its attachments exactly the envelope's (by ID, order and size), every picture it places one it attached or one
 * the brief showed, and every value within what the brief offered. A strict schema alone cannot tell a term, a credit,
 * a field or a cell taken from another brief.
 */
export function submissionProblem(brief: Brief, body: SubmissionBody, manifest: readonly AttachmentDescriptor[]): string | null {
  if (body.target !== brief.target) return 'The submission answers another kind of brief.';
  if (body.assignmentId !== brief.assignmentId) return 'The submission answers another assignment.';
  if (body.baseDigest !== brief.baseDigest) return 'The submission starts from another base.';
  if (
    body.attachments.length !== manifest.length ||
    body.attachments.some((a, i) => a.attachmentId !== manifest[i].attachmentId || a.bytes !== manifest[i].plainBytes)
  )
    return 'The attachments are not the ones the envelope carries.';
  const attached = new Set(body.attachments.map((a) => a.attachmentId));
  for (const id of attachmentRefs(body.draft)) if (!attached.has(id)) return 'A picture names an attachment the submission does not carry.';
  const shown = assetIds(brief);
  for (const id of assetIds(body.draft)) if (!shown.has(id)) return 'A picture or recording is not one the brief offers.';
  switch (body.target) {
    case 'entry':
      return entryProblem(brief as EntryBrief, body.draft);
    case 'document-page':
      return documentPageProblem(brief as DocumentPageBrief, body.draft);
    case 'page-copy':
      return pageCopyProblem(brief as PageCopyBrief, body.draft);
  }
}
