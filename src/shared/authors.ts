/**
 * The site's public author directory (#4325): the people its posts can credit, each with the name, address slug, role,
 * bio, portrait and profile links visitors may see. It is the website's, as the site settings are: kept in a document of
 * its own (siteorigin/authors.json, absent while it has no profile), carried by every export, saved version and live
 * session, and changed only by the author.* operations, which a live session's guests may never send. A profile is
 * public attribution alone: it holds no credential and grants no one any editing.
 */
import { z } from 'zod';
import type { AuthorProfile, ProjectState } from './types';
import { SCHEMA_VERSION } from './types';
import { TEXT_LIMITS, tooLongMessage } from './text-limits';
import { newId } from './ids';
import { numberedSlug, slugify, validateSegment } from './routes';
import { checkProfileUrl, IDENTITY_LIMITS } from './site-identity';

/** Where the directory is kept, relative to the project folder. */
export const AUTHORS_FILE = 'siteorigin/authors.json';

/** An author's ID: `au_` and lowercase letters and numbers. */
export const AUTHOR_ID_RE = /^au_[a-z0-9]{4,32}$/;

/** A new author's ID. */
export const newAuthorId = (): string => newId('au');

/** The most profile addresses (sameAs) one author lists: as many as the site's own publisher may. */
export const MAX_AUTHOR_PROFILES = IDENTITY_LIMITS.profiles;

/** The operations that change the directory. */
export const AUTHOR_OPERATIONS = ['author.create', 'author.update', 'author.remove'] as const;
export type AuthorOperationType = (typeof AUTHOR_OPERATIONS)[number];
export const isAuthorOp = (op: { type: string }): boolean => (AUTHOR_OPERATIONS as readonly string[]).includes(op.type);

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
/**
 * Whether `site` is a WordPress site's key as an import writes it (wordpressSiteKey): its http(s) origin and installation
 * path, nothing else. A user name or password, a query or a fragment never reaches the public directory.
 */
function isWordpressSiteKey(site: string): boolean {
  try {
    const url = new URL(site);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && `${url.origin}${url.pathname.replace(/\/+$/, '')}` === site;
  } catch {
    return false;
  }
}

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

/** The site's author profiles, by ID: none for a project without a directory. */
export const projectAuthors = (state: Pick<ProjectState, 'authors'>): Readonly<Record<string, AuthorProfile>> =>
  state.authors?.authors ?? {};

/** The author whose slug is `slug`, compared as an address is, other than `exceptId`. */
export function authorWithSlug(
  authors: Readonly<Record<string, AuthorProfile>>,
  slug: string,
  exceptId?: string
): AuthorProfile | undefined {
  const key = slug.toLowerCase();
  return Object.values(authors).find((a) => a.id !== exceptId && a.slug.toLowerCase() === key);
}

/**
 * A slug for a new author called `name` that no other author has: the name as an address (`Jane Doe` is `jane-doe`),
 * numbered when it is taken or is no address part (`jane-doe-2`, `con-2`: Windows keeps `con` for a device), and
 * `author` for a name with no letters an address spells.
 */
export function freeAuthorSlug(authors: Readonly<Record<string, AuthorProfile>>, name: string): string {
  const base = slugify(name) || 'author';
  const free = (slug: string) => !validateSegment(slug) && !authorWithSlug(authors, slug);
  if (free(base)) return base;
  for (let n = 2; ; n++) {
    const next = numberedSlug(base, n);
    if (free(next)) return next;
  }
}

/** The directory with `authors` in it, or none when that is empty: an empty directory is no file. */
export function withAuthors(state: ProjectState, authors: Record<string, AuthorProfile>): void {
  if (Object.keys(authors).length) state.authors = { schemaVersion: state.authors?.schemaVersion ?? SCHEMA_VERSION, authors };
  else delete state.authors;
}

/** Every library image an author's portrait shows, once per author naming it, retired authors included. */
export function authorAvatarIds(state: Pick<ProjectState, 'authors'>): string[] {
  const out: string[] = [];
  for (const a of Object.values(projectAuthors(state))) if (typeof a?.avatar === 'string' && a.avatar) out.push(a.avatar);
  return out;
}
