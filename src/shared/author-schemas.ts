/**
 * Author documents and the author and byline fields of an edit. Reading the byline on a card needs
 * only the directory helpers in authors.ts.
 */
import { z } from 'zod';
import {
  AUTHOR_ID_RE,
  MAX_AUTHOR_PROFILES,
  MAX_ENTRY_AUTHORS,
  isWordpressSiteKey,
  creditTextProblem,
  entryCreditsProblem
} from './authors';
import { TEXT_LIMITS, tooLongMessage } from './text-limits';
import { validateSegment } from './routes';
import { checkProfileUrl, IDENTITY_LIMITS } from './site-identity';

/** Text up to `limit`, refused over it with its length and the limit. */
const limited = (limit: number) =>
  z.string().max(limit, { error: (iss) => tooLongMessage(typeof iss.input === 'string' ? iss.input.length : limit + 1, limit) });

const oneLine = (t: string) => !/[\r\n]/.test(t);

export const AUTHOR_ID = z.string().regex(AUTHOR_ID_RE, 'An author ID is au_ followed by lowercase letters and numbers.');
/** An author's name: one line with something in it. */
export const AUTHOR_NAME = limited(TEXT_LIMITS.authorName)
  .refine((t) => t.trim() !== '', 'An author needs a name.')
  .refine(oneLine, 'An author’s name is one line.');
/** An author's slug: a single part of an address, as validateSegment has it. */
export const AUTHOR_SLUG = z
  .string()
  .max(200)
  .superRefine((s, ctx) => {
    const problem = validateSegment(s);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });
/** An author's role: one line, '' for none. */
export const AUTHOR_ROLE = limited(TEXT_LIMITS.authorRole).refine(oneLine, 'An author’s role is one line.');
/** An author's bio: plain text, '' for none. */
export const AUTHOR_BIO = limited(TEXT_LIMITS.authorBio);
/** A library image's ID, '' for none. */
export const AUTHOR_AVATAR = z.string().max(200);
/** A web address of the author's, as checkProfileUrl takes one; '' for none. */
export const AUTHOR_URL = z.string().max(IDENTITY_LIMITS.url * 4);
/** The author's profiles elsewhere; [] for none. */
export const AUTHOR_SAME_AS = z.array(AUTHOR_URL).max(MAX_AUTHOR_PROFILES, `An author lists at most ${MAX_AUTHOR_PROFILES} profiles.`);

/** The WordPress user an import made the profile from: the site's key (an http(s) address) and the user's ID there. */
export const AUTHOR_IMPORTED = z
  .object({
    kind: z.literal('wordpress'),
    site: z
      .string()
      .min(1)
      .max(400)
      .refine(isWordpressSiteKey, 'The site is its http(s) address and installation path, with no user name, query or fragment.'),
    authorId: z.string().regex(/^\d{1,20}$/, 'A WordPress user ID is a number.')
  })
  .strict();

/** A stored address: one checkProfileUrl takes. */
const STORED_URL = z.string().refine((u) => u !== '' && checkProfileUrl(u).ok, 'is not an http(s) address browsers can open');

const STORED_AUTHOR = z
  .object({
    id: AUTHOR_ID,
    name: AUTHOR_NAME,
    slug: AUTHOR_SLUG,
    role: AUTHOR_ROLE.refine((t) => t.trim() !== '', 'An empty role is left out.').optional(),
    bio: AUTHOR_BIO.refine((t) => t.trim() !== '', 'An empty bio is left out.').optional(),
    // Any library ID: a replacement writes the ID of the image it puts there, whatever its length.
    avatar: z.string().min(1).optional(),
    url: STORED_URL.optional(),
    sameAs: z.array(STORED_URL).min(1).max(MAX_AUTHOR_PROFILES).optional(),
    retired: z.boolean(),
    imported: AUTHOR_IMPORTED.optional()
  })
  .strict();

const STORED_AUTHORS = z.object({ schemaVersion: z.number().int().positive(), authors: z.record(z.string(), STORED_AUTHOR) }).strict();

/**
 * Why a stored author directory cannot be read, or null when it can: every profile well formed and kept under its own
 * ID, and each slug used once, whatever its case. A directory with no profile is no document, so a stored one holds at
 * least one. Which library image a portrait names is the project's to check (Project health), not the file's.
 */
export function authorsDocProblem(doc: unknown): string | null {
  const parsed = STORED_AUTHORS.safeParse(doc);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const at = issue.path.length ? `${issue.path.join('.')}: ` : '';
    return `is not an author directory (${at}${issue.message})`;
  }
  const entries = Object.entries(parsed.data.authors);
  if (!entries.length) return 'has no author in it';
  const slugs = new Map<string, string>();
  for (const [key, a] of entries) {
    if (a.id !== key) return `has the author ${key} stored with the ID ${a.id}`;
    const slug = a.slug.toLowerCase();
    if (slugs.has(slug)) return `has two authors with the slug ${a.slug}`;
    slugs.set(slug, key);
  }
  return null;
}

/** One credit as an operation gives it: an author of the directory by ID, or a name written out. */
export const ENTRY_CREDIT = z.union([
  z.object({ authorId: AUTHOR_ID }).strict(),
  z
    .object({
      credit: z
        .string()
        .max(TEXT_LIMITS.entryCredit * 4)
        .superRefine((t, ctx) => {
          const problem = creditTextProblem(t);
          if (problem) ctx.addIssue({ code: 'custom', message: problem });
        })
    })
    .strict()
]);

/** An entry's whole byline as an operation gives it: one to MAX_ENTRY_AUTHORS credits, none twice. */
export const ENTRY_AUTHORS = z
  .array(ENTRY_CREDIT)
  .min(1, 'A byline names someone: null leaves it out.')
  .max(MAX_ENTRY_AUTHORS, `An entry credits at most ${MAX_ENTRY_AUTHORS} authors.`)
  .superRefine((credits, ctx) => {
    const problem = entryCreditsProblem(credits);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });
