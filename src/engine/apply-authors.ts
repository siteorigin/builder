/**
 * The site's public author directory (#4325, shared/authors). Each operation names its author by ID; the directory is
 * no document at all once it holds no profile, as for a project that never had one. A profile's portrait is a library
 * image, checked against the library as the batch has it so far.
 */
import type { AuthorProfile, ProjectState } from '@shared/types';
import type { Op } from '@shared/ops';
import { redirectedAuthorSlugs } from '@shared/archives';
import { authorWithSlug, freeAuthorSlug, newAuthorId, projectAuthors, withAuthors } from '@shared/authors';
import { checkProfileUrl } from '@shared/site-identity';
import type { OpResult } from './apply-types';
import { keepAuthorArchiveAddresses } from './collections';
import { settleAuthorLinks } from './page-links';
import { own } from './apply-helpers';
import { fail } from './tree';

type AuthorFields = Omit<Op<'author.update'>, 'type' | 'authorId'>;

export function authorOp(state: ProjectState, op: Op<'author.create' | 'author.update' | 'author.remove'>): OpResult {
  const authors = { ...projectAuthors(state) };
  switch (op.type) {
    case 'author.create': {
      const id = op.authorId ?? newAuthorId();
      if (Object.hasOwn(authors, id)) fail(`The author directory already has an author ${id}.`);
      const name = op.name.trim();
      const author: AuthorProfile = {
        id,
        name,
        slug: op.slug ?? freeAuthorSlug(authors, name, redirectedAuthorSlugs(state)),
        retired: false
      };
      const { type: _type, authorId: _authorId, ...fields } = op;
      authors[id] = withFields(state, authors, author, { ...fields, slug: author.slug });
      withAuthors(state, authors);
      return { authorId: id };
    }
    case 'author.update': {
      const { type: _type, authorId, ...fields } = op;
      if (Object.values(fields).every((v) => v === undefined)) fail('author.update needs a field to change.');
      const was = found(authors, authorId);
      authors[authorId] = withFields(state, authors, was, fields);
      withAuthors(state, authors);
      // A new slug moves the author's archive pages (#4333): the addresses an export delivered keep working.
      if (fields.slug !== undefined) keepAuthorArchiveAddresses(state, authorId, was.slug, authors[authorId].slug);
      return {};
    }
    case 'author.remove':
      found(authors, op.authorId);
      delete authors[op.authorId];
      withAuthors(state, authors);
      // A link to the author's archive goes to its collection's index instead, as one to a removed term's does.
      settleAuthorLinks(state, op.authorId);
      return {};
  }
}

/** The author `authorId`, or the operation fails naming it. */
function found(authors: Record<string, AuthorProfile>, authorId: string): AuthorProfile {
  return own(authors, authorId) ?? fail(`There is no author ${authorId} in the site's author directory.`);
}

/**
 * A copy of `author` with the fields given changed, each checked: the name and slug are kept, a slug only while no
 * other author has it (whatever its case); a role, bio, portrait, website or profile list given as null or empty is
 * taken away, and the rest stored as they read once trimmed (an address as checkProfileUrl writes it).
 */
function withFields(state: ProjectState, authors: Record<string, AuthorProfile>, author: AuthorProfile, f: AuthorFields): AuthorProfile {
  const next: AuthorProfile = { ...author };
  const text = (key: 'role' | 'bio', v: string | null | undefined) => {
    if (v === undefined) return;
    const t = v?.trim() ?? '';
    if (t) next[key] = t;
    else delete next[key];
  };
  if (f.name !== undefined) next.name = f.name.trim();
  if (f.slug !== undefined) {
    const taken = authorWithSlug(authors, f.slug, author.id);
    if (taken) fail(`The slug "${f.slug}" is already ${taken.name}’s. Choose another.`);
    next.slug = f.slug;
  }
  text('role', f.role);
  text('bio', f.bio);
  if (f.avatar !== undefined) {
    if (!f.avatar) delete next.avatar;
    else {
      const asset = own(state.assets.assets, f.avatar) ?? fail(`The image ${f.avatar} is not in the library.`);
      if (asset.kind !== 'image') fail(`“${asset.name}” is a ${asset.kind}, not a picture. Choose an image for the author’s portrait.`);
      next.avatar = f.avatar;
    }
  }
  if (f.url !== undefined) {
    const url = checkProfileUrl(f.url ?? '', 'The author’s website');
    if (!url.ok) fail(url.message);
    if (url.value) next.url = url.value;
    else delete next.url;
  }
  if (f.sameAs !== undefined) {
    const list: string[] = [];
    for (const v of f.sameAs ?? []) {
      const url = checkProfileUrl(v, 'A profile address');
      if (!url.ok) fail(url.message);
      if (url.value && !list.includes(url.value)) list.push(url.value);
    }
    if (list.length) next.sameAs = list;
    else delete next.sameAs;
  }
  if (f.retired !== undefined) next.retired = f.retired;
  if (f.imported === null) delete next.imported;
  else if (f.imported !== undefined) next.imported = { kind: f.imported.kind, site: f.imported.site, authorId: f.imported.authorId };
  return next;
}

/** Shows `assetId` as `authorId`'s portrait in its place (an image replaced there, #4325). */
export function setAuthorAvatar(state: ProjectState, authorId: string, assetId: string): void {
  // An empty ID (a library edited by hand) is no portrait the directory can store, or read back.
  if (!assetId) fail('An author’s portrait needs an image with an ID. Give the image in the library an ID, then replace it again.');
  const authors = { ...projectAuthors(state) };
  authors[authorId] = { ...found(authors, authorId), avatar: assetId };
  withAuthors(state, authors);
}
