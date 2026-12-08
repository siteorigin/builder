/**
 * The site's public author directory for the assistant (#4332, shared/authors): read_site_authors lists the people
 * posts can credit, and update_site_authors adds one or changes one's public details. A post's byline credits them by
 * ID through upsert_collection_entry's `authors`. The project takes a run's author change only as this tool composed
 * it (AuthorWriteGrant), and a live session guest's run is offered neither tool's change: the directory is the host's.
 */
import { z } from 'zod';
import type { EditOperation } from '@shared/ops';
import type { AuthorProfile, ProjectState } from '@shared/types';
import {
  AUTHOR_BIO,
  AUTHOR_ID,
  AUTHOR_NAME,
  AUTHOR_ROLE,
  AUTHOR_SAME_AS,
  AUTHOR_SLUG,
  AUTHOR_URL,
  authorReferences,
  projectAuthors,
  type AuthorWriteGrant
} from '@shared/authors';
import { applyFailure, toolError, type ToolOutcome } from './result';
import type { ToolHost } from './tools';

/** The most authors one read lists; the rest are read from nextOffset. */
const PAGE_SIZE = 25;
/** The most of a bio a listing shows: one author read by ID shows it whole. */
const LISTED_BIO = 200;

export const READ_AUTHORS_ARGS = z
  .object({
    authorId: AUTHOR_ID.optional().describe('One author, with their whole bio.'),
    offset: z.number().int().min(0).optional()
  })
  .strict();

export const UPDATE_AUTHORS_ARGS = z
  .object({
    authorId: AUTHOR_ID.optional().describe('The author to change, from read_site_authors; leave it out to add a new one.'),
    name: AUTHOR_NAME.optional().describe('The name every post crediting them shows. Required for a new author.'),
    slug: AUTHOR_SLUG.optional().describe(
      'The last part of their archive page’s address; a new author gets one made from the name. Change it only when asked: the old address is kept working.'
    ),
    role: AUTHOR_ROLE.optional().describe('A short title, such as "Editor". "" removes it.'),
    bio: AUTHOR_BIO.optional().describe('A few words about them, as plain text. "" removes it.'),
    url: AUTHOR_URL.optional().describe('Their own website. "" removes it.'),
    sameAs: AUTHOR_SAME_AS.optional().describe('Their profiles elsewhere, the whole list. [] removes them.'),
    retired: z.boolean().optional().describe('true: no longer writing for the site, kept on the posts that credit them.'),
    expectedRevision: z.number().int().optional()
  })
  .strict();

export const READ_AUTHORS_DESCRIPTION =
  'Read the site’s author directory (siteorigin/authors.json): the people its posts credit, each with authorId, name, slug (their archive page’s address), role, bio, website, profiles elsewhere, whether retired, and how many entries credit them. Credit one on a post with upsert_collection_entry authors: [{ "authorId": … }]. More: offset=nextOffset.';
export const READ_AUTHORS_BRIEF = 'The site’s authors: authorId, name, slug, role, bio and how many posts credit each.';
export const UPDATE_AUTHORS_DESCRIPTION =
  'Add an author to the site’s directory (no authorId; name required), or change one’s public details (authorId and the fields to change): name, slug, role, bio, website, profiles elsewhere, retired. A new name shows on every post crediting them. Returns the authorId. Credit them on posts with upsert_collection_entry authors.';
export const UPDATE_AUTHORS_BRIEF = 'Add an author to the site, or change one’s name, role, bio, website or profiles.';

/** How many entries credit each author, drafts too, by ID. */
function creditCounts(state: ProjectState): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of authorReferences(state)) if (r.kind === 'entry') out.set(r.authorId, (out.get(r.authorId) ?? 0) + 1);
  return out;
}

/** One author as the tools give them: what is set, the bio cut short in a listing. */
function authorRow(a: AuthorProfile, credited: number, whole: boolean) {
  const bio = typeof a.bio === 'string' ? a.bio : '';
  return {
    authorId: a.id,
    name: a.name,
    slug: a.slug,
    ...(a.role ? { role: a.role } : {}),
    ...(bio ? (whole || bio.length <= LISTED_BIO ? { bio } : { bio: `${bio.slice(0, LISTED_BIO)}…`, bioClipped: true }) : {}),
    ...(a.url ? { url: a.url } : {}),
    ...(a.sameAs?.length ? { sameAs: a.sameAs } : {}),
    ...(a.avatar ? { avatar: a.avatar } : {}),
    ...(a.retired ? { retired: true } : {}),
    credited
  };
}

export function runReadAuthors(args: z.infer<typeof READ_AUTHORS_ARGS>, host: ToolHost): ToolOutcome {
  const state = host.state();
  const authors = projectAuthors(state);
  const counts = creditCounts(state);
  if (args.authorId !== undefined) {
    if (!Object.hasOwn(authors, args.authorId))
      return toolError('INVALID_ARGUMENT', `There is no author ${args.authorId} in the site’s directory. List them without authorId.`);
    return {
      ok: true,
      content: { revision: host.revision(), author: authorRow(authors[args.authorId], counts.get(args.authorId) ?? 0, true) }
    };
  }
  const all = Object.values(authors).sort((a, b) => String(a.name).localeCompare(String(b.name)) || a.id.localeCompare(b.id));
  const offset = Math.min(args.offset ?? 0, all.length);
  const page = all.slice(offset, offset + PAGE_SIZE);
  return {
    ok: true,
    content: {
      revision: host.revision(),
      total: all.length,
      offset,
      nextOffset: offset + page.length < all.length ? offset + page.length : null,
      authors: page.map((a) => authorRow(a, counts.get(a.id) ?? 0, false)),
      ...(!all.length ? { note: 'The site has no authors yet. Add one with update_site_authors.' } : {})
    }
  };
}

export async function runUpdateAuthors(args: z.infer<typeof UPDATE_AUTHORS_ARGS>, host: ToolHost, callId: string): Promise<ToolOutcome> {
  // The directory is the host's: a live session guest's request never changes it.
  if (host.delegated?.())
    return toolError('SCOPE_MISMATCH', 'Only the host can change the site’s authors. Nothing was changed.', { recoverable: false });
  const revision = host.revision();
  if (args.expectedRevision !== undefined && args.expectedRevision !== revision)
    return toolError(
      'STALE_REVISION',
      `The site changed since revision ${args.expectedRevision} (now ${revision}). Read the authors again.`,
      {
        revision
      }
    );
  const { authorId, expectedRevision: _revision, ...fields } = args;
  const authors = projectAuthors(host.state());
  let op: EditOperation;
  if (authorId === undefined) {
    if (fields.name === undefined) return toolError('INVALID_ARGUMENT', 'name: a new author needs one. Nothing was changed.');
    // The project names them, and says which ID in its results: the same call sent again then matches its receipt.
    op = { type: 'author.create', ...fields, name: fields.name };
  } else {
    if (!Object.hasOwn(authors, authorId))
      return toolError('INVALID_ARGUMENT', `There is no author ${authorId} in the site’s directory. Read them with read_site_authors.`);
    if (Object.values(fields).every((v) => v === undefined))
      return toolError('INVALID_ARGUMENT', 'Send at least one field to change. Nothing was changed.');
    op = { type: 'author.update', authorId, ...fields };
  }
  const grant: AuthorWriteGrant = { operations: [op] };
  const label = authorId === undefined ? `Add author “${fields.name}”` : `Update author “${authors[authorId].name}”`;
  const res = await host.apply([op], args.expectedRevision ?? revision, label, callId, { authorWrite: grant });
  if (!res.ok) return applyFailure(res, 'Nothing was changed.');
  const made = (res.results?.at(-1) ?? {}) as { authorId?: unknown };
  const id = authorId ?? (typeof made.authorId === 'string' ? made.authorId : '');
  const now = projectAuthors(host.state());
  return {
    ok: true,
    mutated: true,
    ops: [op],
    results: res.results,
    content: {
      revision: res.revision,
      ...(op.type === 'author.create' ? { created: true } : { updated: true }),
      ...(Object.hasOwn(now, id) ? { author: authorRow(now[id], creditCounts(host.state()).get(id) ?? 0, true) } : { authorId: id })
    }
  };
}
