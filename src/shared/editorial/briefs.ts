import { z } from 'zod';
import { digest64, fixedBytes, randomBytes, toBase64Url, transcript } from './bytes';
import {
  creditKey,
  CREDIT_OPTION_SCHEMA,
  CREDIT_SCHEMA,
  FIELD_DESCRIPTOR_SCHEMA,
  fieldEmpty,
  fieldImages,
  fieldValueSchema,
  IMAGE_REF_SCHEMA,
  imageRefSources,
  LABEL_MAX,
  LINE_MAX,
  MAX_BRIEF_FIELDS,
  MAX_CHOICES,
  PROJECT_KEY_SCHEMA,
  RICH_TEXT_SCHEMA,
  richTextImages,
  RUN_SCHEMA,
  TEXT_MAX,
  type FieldDescriptor,
  type ImageSource
} from './content';
import {
  ATTACHMENT_MEDIA_TYPES,
  MAX_ASSIGNMENTS_PER_GRANT,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_TOTAL_BYTES,
  MAX_ATTACHMENTS,
  MAX_GRANTS,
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

/**
 * A page's address as a writer suggests it: lowercase segments, each after a slash, and perhaps a closing slash. The
 * owner chooses the real one. Every segment starts after its own slash, so the pattern matches in one pass.
 */
const ROUTE_SEGMENT = '[a-z0-9]+(?:-[a-z0-9]+)*';
const ROUTE_HINT_SCHEMA = z
  .string()
  .max(LABEL_MAX)
  .regex(new RegExp(`^/(?:${ROUTE_SEGMENT}(?:/${ROUTE_SEGMENT})*/?)?$`));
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
 * name of a table (by its property, a placement may hold two, and the table's own row and column IDs), or the page's
 * search title or description. Never an index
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
  z.strictObject({
    at: z.literal('table-cell'),
    nodeId: PROJECT_KEY_SCHEMA,
    prop: PROJECT_KEY_SCHEMA,
    rowId: PROJECT_KEY_SCHEMA,
    columnId: PROJECT_KEY_SCHEMA
  }),
  z.strictObject({ at: z.literal('table-column'), nodeId: PROJECT_KEY_SCHEMA, prop: PROJECT_KEY_SCHEMA, columnId: PROJECT_KEY_SCHEMA }),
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

/**
 * One field of a page-copy worksheet: its stable ID, what it holds, its label, its current value and where it lives. A
 * text field may say it takes line breaks (the page keeps them; elsewhere they become spaces).
 */
export const COPY_FIELD_SCHEMA = z
  .strictObject({
    fieldId: PROJECT_KEY_SCHEMA,
    kind: z.enum(COPY_KINDS),
    label,
    maxLength: z.number().int().min(1).max(TEXT_MAX).optional(),
    multiline: z.literal(true).optional(),
    /**
     * A list item's words that show where a link beside them goes (an email address or a phone number): what that link
     * opens, as shared/contact-links.ts contactKey compares it. Reworded to show an address or number, the words show
     * this one, since a page's copy never changes where its links go.
     */
    opens: z.string().min(1).max(TEXT_MAX).optional(),
    value: z.unknown(),
    locator: COPY_LOCATOR_SCHEMA
  })
  .refine((f) => KINDS_AT[f.locator.at].includes(f.kind), 'The field’s kind is not one its place holds.')
  .refine((f) => !f.multiline || f.kind === 'text', 'Only a text field takes line breaks.')
  .refine((f) => !f.opens || (f.kind === 'text' && f.locator.at === 'list-item'), 'Only a list item’s words show where a link goes.')
  .refine((f) => copyValueSchema(f).safeParse(f.value).success, 'The field’s current value is not of its kind.');
export type CopyField = z.infer<typeof COPY_FIELD_SCHEMA>;

/** A place's one identity: its members in name order, written so no text (a lone surrogate included) can throw. */
const locatorKey = (l: CopyLocator) => JSON.stringify(Object.entries(l).sort(([a], [b]) => (a < b ? -1 : 1)));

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
  .refine((b) => unique(b.sections.flatMap((s) => s.fields.map((f) => f.fieldId))), 'A field is named twice.')
  .refine((b) => unique(b.sections.flatMap((s) => s.fields.map((f) => locatorKey(f.locator)))), 'Two fields are the same place.');
export type PageCopyBrief = z.infer<typeof PAGE_COPY_BRIEF_SCHEMA>;

export const PAGE_COPY_DRAFT_SCHEMA = z
  .strictObject({ changes: z.array(z.strictObject({ fieldId: PROJECT_KEY_SCHEMA, value: z.unknown() })).max(5000) })
  .refine((d) => unique(d.changes.map((c) => c.fieldId)), 'A field is changed twice.');
export type PageCopyDraft = z.infer<typeof PAGE_COPY_DRAFT_SCHEMA>;

const BRIEF_UNION = z.discriminatedUnion('target', [ENTRY_BRIEF_SCHEMA, DOCUMENT_PAGE_BRIEF_SCHEMA, PAGE_COPY_BRIEF_SCHEMA]);
export type Brief = z.infer<typeof BRIEF_UNION>;
/**
 * A brief of any target, whose starting content is itself a draft the brief accepts (but for required fields a
 * template may leave empty), with only library pictures in it: what every party parses a brief with.
 */
export const BRIEF_SCHEMA = BRIEF_UNION.superRefine((brief, ctx) => {
  const problem = startProblem(brief);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

/** What a brief's base digest is taken over: the content the writer starts from, never the brief's offers or wording. */
export function briefProjection(brief: Brief): unknown {
  switch (brief.target) {
    case 'entry':
      return { mode: brief.mode, entryId: brief.entryId, snapshot: brief.snapshot };
    case 'document-page': {
      // A region's label is the brief's wording, not the page's content.
      const { regions, ...page } = brief.snapshot;
      return {
        mode: brief.mode,
        pageId: brief.pageId,
        snapshot: { ...page, regions: regions.map((r) => ({ regionId: r.regionId, blocks: r.blocks })) }
      };
    }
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
  // Parsed first, so the digest is taken over exactly what the brief carries.
  const brief = BRIEF_SCHEMA.parse({ ...input, baseSalt, baseDigest: 'A'.repeat(43) });
  return { ...brief, baseDigest: await computeBaseDigest(baseSalt, brief.target, briefProjection(brief)) };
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
  /** The pictures attached, in the envelope's order: checked whole here, before anything is sealed. */
  attachments: z
    .array(ATTACHMENT_META_SCHEMA)
    .max(MAX_ATTACHMENTS)
    .refine((a) => unique(a.map((x) => x.attachmentId)), 'An attachment is named twice.')
    .refine((a) => a.reduce((n, x) => n + x.bytes, 0) <= MAX_ATTACHMENT_TOTAL_BYTES, 'The attachments are too large together.')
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
 * assignments it reviews and the names of the writers whose work it reviews.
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
  /**
   * For an Editor, the names the owner knows the writers it reviews by, by their grants' IDs and generations: who a
   * submission is from, in the owner's words, since a writer's own name is sealed in that writer's invitation alone. A
   * reissued link may be someone else's, so a name holds for one generation; a writer it does not name is shown
   * without one.
   */
  writers: z
    .array(z.strictObject({ grantId: ID_SCHEMA, generation: GENERATION_SCHEMA, name: label }))
    .max(MAX_GRANTS)
    .refine((w) => unique(w.map((x) => `${x.grantId}/${x.generation}`)), 'A writer is named twice.')
    .optional(),
  issuedAt: TIME_SCHEMA
});
export type InvitationPayload = z.infer<typeof INVITATION_PAYLOAD_SCHEMA>;

const firstIssue = (result: { success: boolean; error?: { issues: { message: string }[] } }, where: string): string | null =>
  result.success ? null : `${where}: ${result.error?.issues[0]?.message ?? 'invalid'}`;

/**
 * Why an entry draft does not keep to its brief, or null when it does: only offered fields, each value within what its
 * field takes, every required field filled in (unless `filled` is false: a brief's starting content may leave one
 * empty), and only offered credits (each once, in the writer's order) and terms.
 */
function entryProblem(brief: EntryBrief, draft: EntryDraft, filled = true): string | null {
  const fields = new Map<string, FieldDescriptor>(brief.fields.map((f) => [f.name, f]));
  for (const [name, value] of Object.entries(draft.values)) {
    const field = fields.get(name);
    if (!field) return `The brief offers no field “${name.slice(0, 60)}”.`;
    const problem = firstIssue(fieldValueSchema(field, filled).safeParse(value), `Field “${name}”`);
    if (problem) return problem;
  }
  if (filled)
    for (const f of brief.fields)
      if (f.required && fieldEmpty(f, Object.hasOwn(draft.values, f.name) ? draft.values[f.name] : undefined))
        return `Field “${f.name}” is required.`;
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
  const fields = copyFields(brief);
  for (const change of draft.changes) {
    const field = fields.get(change.fieldId);
    if (!field) return `The brief offers no field “${change.fieldId.slice(0, 60)}”.`;
    const problem = firstIssue(copyValueSchema(field).safeParse(change.value), `Field “${change.fieldId}”`);
    if (problem) return problem;
  }
  return null;
}

const copyFields = (brief: PageCopyBrief) => new Map(brief.sections.flatMap((s) => s.fields.map((f) => [f.fieldId, f] as const)));

/** Every picture an entry draft places, field by field as the brief describes them. */
function entryImages(brief: EntryBrief, draft: EntryDraft): ImageSource[] {
  const fields = new Map<string, FieldDescriptor>(brief.fields.map((f) => [f.name, f]));
  return [
    ...imageRefSources(draft.featuredImage),
    ...richTextImages(draft.body),
    ...Object.entries(draft.values).flatMap(([name, value]) => {
      const field = fields.get(name);
      return field ? fieldImages(field, value) : [];
    })
  ];
}

function copyImages(field: CopyField, value: unknown): ImageSource[] {
  if (field.kind === 'image') return imageRefSources(value);
  return field.kind === 'richtext' ? richTextImages(value) : [];
}

/** Every picture the content a brief starts from places: the library pictures the brief shows its writer. */
function startImages(brief: Brief): ImageSource[] {
  switch (brief.target) {
    case 'entry':
      return entryImages(brief, brief.snapshot);
    case 'document-page':
      return brief.snapshot.regions.flatMap((r) => richTextImages(r.blocks));
    case 'page-copy':
      return brief.sections.flatMap((s) => s.fields.flatMap((f) => copyImages(f, f.value)));
  }
}

/** Every picture a draft that keeps to its brief places. */
function draftImages(brief: Brief, body: SubmissionBody): ImageSource[] {
  switch (body.target) {
    case 'entry':
      return entryImages(brief as EntryBrief, body.draft);
    case 'document-page':
      return body.draft.regions.flatMap((r) => richTextImages(r.blocks));
    case 'page-copy': {
      const fields = copyFields(brief as PageCopyBrief);
      return body.draft.changes.flatMap((c) => {
        const field = fields.get(c.fieldId);
        return field ? copyImages(field, c.value) : [];
      });
    }
  }
}

/** Why a brief's starting content is not a draft it accepts (required fields aside), or holds an attached picture. */
function startProblem(brief: Brief): string | null {
  if (brief.target === 'entry') {
    const problem = entryProblem(brief, brief.snapshot, false);
    if (problem) return `The entry as it starts: ${problem}`;
  }
  return startImages(brief).some((s) => 'attachmentId' in s) ? 'The content a brief starts from holds only library pictures.' : null;
}

/**
 * Why a submission's body does not answer the brief it names, or null when it does: the same target, assignment and
 * base, its attachments exactly the envelope's (by ID, order and size), every value within what the brief offered,
 * and every picture it places, read by each field's kind, one it attached or a library picture the brief showed. A
 * strict schema alone cannot tell a term, a credit, a field or a cell taken from another brief.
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
  const problem =
    body.target === 'entry'
      ? entryProblem(brief as EntryBrief, body.draft)
      : body.target === 'document-page'
        ? documentPageProblem(brief as DocumentPageBrief, body.draft)
        : pageCopyProblem(brief as PageCopyBrief, body.draft);
  if (problem) return problem;
  const attached = new Set(body.attachments.map((a) => a.attachmentId));
  const shown = new Set(startImages(brief).flatMap((s) => ('assetId' in s ? [s.assetId] : [])));
  for (const source of draftImages(brief, body)) {
    if ('attachmentId' in source) {
      if (!attached.has(source.attachmentId)) return 'A picture names an attachment the submission does not carry.';
    } else if (!shown.has(source.assetId)) return 'A picture is not one the brief shows.';
  }
  return null;
}
