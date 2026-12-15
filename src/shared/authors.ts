/**
 * The site's public author directory (#4325): the people its posts can credit, each with the name, address slug, role,
 * bio, portrait and profile links visitors may see. It is the website's, as the site settings are: kept in a document of
 * its own (siteorigin/authors.json, absent while it has no profile), carried by every export, saved version and live
 * session, and changed only by the author.* operations, which a live session's guests may never send. A profile is
 * public attribution alone: it holds no credential and grants no one any editing.
 */
import { z } from 'zod';
import type { AuthorProfile, CollectionDoc, EntryAuthorCredit, EntryDoc, ListFieldSchema, ProjectState } from './types';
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
export function isWordpressSiteKey(site: string): boolean {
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
 * `author` for a name with no letters an address spells. One in `redirected` is taken too: an old address still sends
 * its visitors to someone else (redirectedAuthorSlugs, in lowercase).
 */
export function freeAuthorSlug(authors: Readonly<Record<string, AuthorProfile>>, name: string, redirected: ReadonlySet<string>): string {
  const base = slugify(name) || 'author';
  const free = (slug: string) => !validateSegment(slug) && !authorWithSlug(authors, slug) && !redirected.has(slug.toLowerCase());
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

// ---------------------------------------------------------------------------
// Entries' credits (#4327)
// ---------------------------------------------------------------------------

/** The most credits one entry's byline gives. */
export const MAX_ENTRY_AUTHORS = 16;

/** Line breaks of any kind: a credit, as a byline shows it, is one line. */
const LINE_BREAK = /[\r\n\u2028\u2029]/;

/**
 * A credit written out as a byline compares with another (two the same are one credit twice): its letters as
 * compatibility forms (a full-width "Ａ" is an "A"), in lowercase, each run of spaces one. Accents stay: "José" is
 * not "Jose". The same in every language the site is in.
 */
export const creditKey = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** Why `text` is no credit to write out, or null when it is one: something to show, on one line, short enough once trimmed. */
export function creditTextProblem(text: string): string | null {
  const t = text.trim();
  if (!t) return 'A credit needs a name.';
  if (LINE_BREAK.test(t)) return 'A credit is one line.';
  if (t.length > TEXT_LIMITS.entryCredit) return tooLongMessage(t.length, TEXT_LIMITS.entryCredit);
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

/**
 * Why `credits` is no entry's byline, or null when it is one: one to MAX_ENTRY_AUTHORS credits, each an author's ID
 * or a name written out (checked once trimmed), no author twice and no name written out twice (as creditKey compares
 * them). Whether each author is in the directory is the project's to say (danglingAuthorReferences), once a batch
 * that may add or remove one is done.
 */
export function entryCreditsProblem(credits: unknown): string | null {
  if (!Array.isArray(credits)) return 'The credits are a list.';
  if (!credits.length) return 'A byline names someone: leave the credits out for none.';
  if (credits.length > MAX_ENTRY_AUTHORS) return `An entry credits at most ${MAX_ENTRY_AUTHORS} authors.`;
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const c of credits as unknown[]) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return 'A credit is an author’s ID or a name written out.';
    const keys = Object.keys(c);
    const o = c as Record<string, unknown>;
    if (keys.length === 1 && keys[0] === 'authorId') {
      if (typeof o.authorId !== 'string' || !AUTHOR_ID_RE.test(o.authorId))
        return 'An author ID is au_ followed by lowercase letters and numbers.';
      if (ids.has(o.authorId)) return `The byline credits ${o.authorId} twice.`;
      ids.add(o.authorId);
    } else if (keys.length === 1 && keys[0] === 'credit') {
      if (typeof o.credit !== 'string') return 'A credit written out is text.';
      const problem = creditTextProblem(o.credit);
      if (problem) return problem;
      const key = creditKey(o.credit);
      if (names.has(key)) return `The byline credits “${o.credit.trim()}” twice.`;
      names.add(key);
    } else return 'A credit is an author’s ID or a name written out.';
  }
  return null;
}

/** An entry's whole byline as an operation gives it: one to MAX_ENTRY_AUTHORS credits, none twice. */
export const ENTRY_AUTHORS = z
  .array(ENTRY_CREDIT)
  .min(1, 'A byline names someone: null leaves it out.')
  .max(MAX_ENTRY_AUTHORS, `An entry credits at most ${MAX_ENTRY_AUTHORS} authors.`)
  .superRefine((credits, ctx) => {
    const problem = entryCreditsProblem(credits);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });

/** `credits` as an entry stores them: each name written out trimmed, in their order. */
export const storedCredits = (credits: readonly EntryAuthorCredit[]): EntryAuthorCredit[] =>
  credits.map((c) => ('authorId' in c ? { authorId: c.authorId } : { credit: c.credit.trim() }));

/** Whether a credit is an author of the directory's, by ID. */
export const isProfileCredit = (c: unknown): c is { authorId: string } =>
  !!c && typeof c === 'object' && typeof (c as { authorId?: unknown }).authorId === 'string';

/** The directory's authors an entry credits, by ID, in its order. */
export function entryAuthorIds(entry: Pick<EntryDoc, 'authors'> | undefined): string[] {
  const credits = entry?.authors;
  return Array.isArray(credits) ? credits.filter(isProfileCredit).map((c) => c.authorId) : [];
}

/** How one credit reads: the author's name as the directory has it now, or the name written out; '' for neither. */
function creditName(state: Pick<ProjectState, 'authors'>, c: unknown): string {
  if (isProfileCredit(c)) {
    // Read only for an author's credit, so a byline written out depends on nothing else of the project.
    const authors = projectAuthors(state);
    const a = Object.hasOwn(authors, c.authorId) ? authors[c.authorId] : undefined;
    return typeof a?.name === 'string' ? a.name : '';
  }
  const credit = c && typeof c === 'object' ? (c as { credit?: unknown }).credit : undefined;
  return typeof credit === 'string' ? credit : '';
}

/**
 * An entry's byline as one line of plain text (#4327): each credit in order, an author by the name the directory
 * gives them now and a credit written out as written, joined with commas ("Ana Ruiz, Sam Lee, the Harbour Trust"),
 * the same in every language and wherever it is shown: the `{ $entry: 'author' }` binding, a card's byline, the feeds,
 * search metadata, the editor's lists. '' for an entry that credits no one, so a binding's `when` hides the byline.
 * An author missing from the directory (a hand edit) is left out; Project health names it.
 */
export function entryByline(state: Pick<ProjectState, 'authors'>, entry: Pick<EntryDoc, 'authors'> | undefined): string {
  const credits = entry?.authors;
  if (!Array.isArray(credits)) return '';
  const names: string[] = [];
  for (const c of credits as unknown[]) {
    const name = creditName(state, c).replace(/\s+/g, ' ').trim();
    if (name) names.push(name);
  }
  return names.join(', ');
}

/**
 * The one credit written out an entry's byline is, as a single line of text edits it: '' for an entry that credits no
 * one, or null when it credits an author of the directory or more than one name, which a single line cannot say
 * without losing who each is.
 */
export function soleWrittenCredit(entry: Pick<EntryDoc, 'authors'> | undefined): string | null {
  const credits = entry?.authors;
  if (!Array.isArray(credits) || !credits.length) return '';
  if (credits.length !== 1) return null;
  const only = credits[0] as unknown;
  const credit = only && typeof only === 'object' ? (only as { credit?: unknown }).credit : undefined;
  return typeof credit === 'string' ? credit : null;
}

/**
 * The byline a single line of text writes (an import's author, a spreadsheet's Author cell, the writer's field): one
 * credit written out as it reads (commas and all: "Smith, Jane" is one name), its line breaks spaces, or null for no
 * one. It is cut to the longest a credit may be, at a whole character.
 */
export function writtenCredits(text: string | null | undefined): EntryAuthorCredit[] | null {
  const written = writtenCredit((text ?? '').replace(/\s+/g, ' '));
  return written ? [{ credit: written.credit }] : null;
}

/**
 * One name an import writes out as a credit (#4334): trimmed, each line break a space, and cut to the longest a credit
 * may be at a whole character (`cut` says so), its other spacing as written; null for a name with nothing in it.
 */
export function writtenCredit(name: string): { credit: string; cut: boolean } | null {
  const t = name.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
  if (!t) return null;
  // Cut to the limit, which counts UTF-16 units as the field does, never through a character those units pair up for.
  let cut = t.slice(0, TEXT_LIMITS.entryCredit);
  if (cut.length < t.length && /[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return { credit: cut.trim(), cut: cut.length < t.length };
}

/** The binding that reads an entry's credits as rows (#4338): one for each credit, in the byline's order. */
export const AUTHORS_FIELD = 'authors';

/**
 * What each row of an entry's `authors` reads as (#4338), as a list field's cells: the credit's name, and for an author of
 * the directory their role, bio, portrait and own website (empty for a name written out). A section's list shows the
 * rows as it would a list field's (shared/entry-list-binding.ts): a multi-author bio block.
 */
export const AUTHORS_LIST_FIELD: ListFieldSchema = {
  type: 'list',
  label: 'Authors',
  itemLabel: 'Author',
  titleField: 'name',
  fields: {
    name: { type: 'string', label: 'Name', default: '', required: true },
    role: { type: 'string', label: 'Role', default: '' },
    bio: { type: 'string', label: 'Bio', default: '' },
    avatar: { type: 'image', label: 'Portrait', default: { assetId: null, alt: '' } },
    url: { type: 'link', label: 'Website', default: { type: 'none', target: '' } }
  },
  default: []
};

/** How each of an entry's credits reads, in order, with the author's ID for one of the directory's: those that read as nothing left out. */
export function entryCreditNames(
  state: Pick<ProjectState, 'authors'>,
  entry: Pick<EntryDoc, 'authors'> | undefined
): Array<{ name: string; authorId?: string }> {
  const credits = entry?.authors;
  if (!Array.isArray(credits)) return [];
  return (credits as unknown[]).flatMap((c) => {
    // An author by the one line the byline gives them; a name written out exactly as written, spacing and all.
    const name = isProfileCredit(c) ? creditName(state, c).replace(/\s+/g, ' ').trim() : creditName(state, c).trim();
    return name ? [isProfileCredit(c) ? { name, authorId: c.authorId } : { name }] : [];
  });
}

/**
 * The front matter key a Markdown copy of an entry says which of its credits are the site's authors under (#4334). Its
 * names stay plain in `author` or `authors`, as every generator reads them; this list is this app's own, and an import
 * credits one of the directory's authors only when it names them here.
 */
export const AUTHOR_PROFILES_KEY = 'siteorigin_author_profiles';

/**
 * One line of AUTHOR_PROFILES_KEY: the credit's place in the byline (from 1), the author's ID, and the name the byline
 * gave them then. "2 au_ana12345 Ana Ruiz".
 */
export const authorProfileNote = (position: number, authorId: string, name: string): string => `${position} ${authorId} ${name}`;

/** A line of AUTHOR_PROFILES_KEY read back, or null for one that is not one. */
export function readAuthorProfileNote(line: string): { position: number; authorId: string; name: string } | null {
  const m = /^\s*(\d{1,3})\s+(au_[a-z0-9]{4,32})\s+(\S.*?)\s*$/.exec(line);
  return m ? { position: Number(m[1]), authorId: m[2], name: m[3] } : null;
}

/** Where a project names an author of its directory: an entry's byline, or a collection's default for new entries. */
export type AuthorReference =
  | { authorId: string; kind: 'entry'; collectionId: string; entryId: string; title: string }
  | { authorId: string; kind: 'default'; collectionId: string; name: string };

/** Every place the project names an author of its directory by ID, drafts and all, whether or not the author is there. */
export function authorReferences(state: Pick<ProjectState, 'collections'>): AuthorReference[] {
  const out: AuthorReference[] = [];
  for (const [collectionId, c] of Object.entries(state.collections ?? {})) {
    if (!c || typeof c !== 'object') continue;
    const settings: Partial<CollectionDoc> = c.settings && typeof c.settings === 'object' ? c.settings : {};
    if (typeof settings.defaultAuthorId === 'string')
      out.push({ authorId: settings.defaultAuthorId, kind: 'default', collectionId, name: String(settings.name ?? collectionId) });
    for (const [entryId, e] of Object.entries(c.entries && typeof c.entries === 'object' ? c.entries : {}))
      for (const authorId of entryAuthorIds(e))
        out.push({ authorId, kind: 'entry', collectionId, entryId, title: typeof e?.title === 'string' ? e.title : entryId });
  }
  return out;
}

/** The places the project names an author its directory does not have. */
export const danglingAuthorReferences = (state: Pick<ProjectState, 'collections' | 'authors'>): AuthorReference[] => {
  const authors = projectAuthors(state);
  return authorReferences(state).filter((r) => !Object.hasOwn(authors, r.authorId));
};

/** A reference's key, the same for the same place naming the same author. */
const authorReferenceKey = (r: AuthorReference): string =>
  r.kind === 'entry' ? `entry:${r.collectionId}:${r.entryId}:${r.authorId}` : `default:${r.collectionId}:${r.authorId}`;

/** The authors the entries in `state` credit, by ID: those of the published site, given the published state. */
export function creditedAuthorIds(state: Pick<ProjectState, 'collections'>): Set<string> {
  const out = new Set<string>();
  for (const c of Object.values(state.collections ?? {}))
    for (const e of Object.values(c?.entries && typeof c.entries === 'object' ? c.entries : {}))
      for (const id of entryAuthorIds(e)) out.add(id);
  return out;
}

/** Up to three names, then how many more: "“A”, “B” and “C”", "“A”, “B”, “C” and 2 more". */
function listed(names: readonly string[]): string {
  if (names.length > 3) return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');
}

/**
 * Why a change leaves the project naming authors its directory lacks (`refs`, as danglingAuthorReferences finds them),
 * for the author: each author by the name `before` gave them (one the change removes) or their ID (one never there),
 * with the posts that credit them and the collections that default to them.
 */
export function danglingAuthorsMessage(before: Pick<ProjectState, 'authors'>, refs: readonly AuthorReference[]): string {
  const byAuthor = new Map<string, AuthorReference[]>();
  for (const r of refs) byAuthor.set(r.authorId, [...(byAuthor.get(r.authorId) ?? []), r]);
  const was = projectAuthors(before);
  let removed = false;
  const sentences = [...byAuthor].map(([id, places]) => {
    const posts = places.flatMap((r) => (r.kind === 'entry' ? [`“${r.title}”`] : []));
    const defaults = places.flatMap((r) => (r.kind === 'default' ? [r.name] : []));
    const named = [posts.length ? `credited by ${listed(posts)}` : '', defaults.length ? `the default author of ${listed(defaults)}` : '']
      .filter(Boolean)
      .join(' and ');
    const name = Object.hasOwn(was, id) ? was[id]?.name : undefined;
    if (typeof name !== 'string') return `The site’s author directory has no author ${id}, who would be ${named}.`;
    removed = true;
    return `${name} is still ${named}.`;
  });
  return `${sentences.join(' ')} ${removed ? 'Credit those to someone else in the same change, then remove the author.' : 'Add the author first, or credit someone who is there.'}`;
}

/**
 * Why `after` names authors its directory lacks that `before` did not (#4327), for the author, or null: a post's
 * credit or a collection's default naming an author the change removes or never had. What `before` already named of
 * authors it lacks (a hand edit) is left to validation to report, so an edit elsewhere still goes through. Every way a
 * change reaches the project checks it: a batch of operations, an Undo or Redo, undoing an AI run on its own.
 */
export function newAuthorReferencesProblem(
  before: Pick<ProjectState, 'authors' | 'collections'>,
  after: Pick<ProjectState, 'authors' | 'collections'>
): string | null {
  if (after.authors === before.authors && after.collections === before.collections) return null;
  const dangling = danglingAuthorReferences(after);
  if (!dangling.length) return null;
  const had = new Set(danglingAuthorReferences(before).map(authorReferenceKey));
  const added = dangling.filter((r) => !had.has(authorReferenceKey(r)));
  return added.length ? danglingAuthorsMessage(before, added) : null;
}

/** Why a live session guest may not give an entry an author of the directory, take one away or reorder them (#4327). */
export const HOST_AUTHOR_CREDITS = 'Only the host can credit an author of the site’s directory, take one away or change their order.';

/**
 * The changes to the directory an assistant's tool composed (#4332): update_site_authors's one author, or the renames
 * and edits replace_site_text planned. Only the tool gives it, never the model, and the project takes a run's author
 * operations only when they are exactly these (authorWriteRefusal). A live session guest's run is given none.
 */
export interface AuthorWriteGrant {
  operations: ReadonlyArray<{ type: string }>;
}

/** Why a run's batch changes the directory other than as its grant says, or null when it does not change it or does just that. */
export function authorWriteRefusal(ops: readonly { type: string }[], grant: AuthorWriteGrant | undefined): string | null {
  const asked = ops.filter(isAuthorOp);
  if (!asked.length) return null;
  const refused = 'The site’s author profiles are changed only with update_site_authors, or by replace_site_text.';
  if (!grant) return refused;
  const granted = grant.operations.filter(isAuthorOp);
  // Removing an author takes their credits from posts, which is the author's to decide in the editor.
  if (asked.some((o) => o.type === 'author.remove' || (o as { imported?: unknown }).imported !== undefined)) return refused;
  if (asked.length !== granted.length || asked.some((o, i) => canonical(o) !== canonical(granted[i]))) return refused;
  return null;
}

/** An operation as JSON with its keys in one order, so a copy validation rebuilt reads the same as the one composed. */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, (value as Record<string, unknown>)[k]])
        )
      : value
  );
