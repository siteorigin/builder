// What the site's templates and data files share: the day it is built on, and how an address is made from a slug.

/** The day the site is built on: a post dated after it is scheduled, and left out until then. */
export const BUILT = new Date('2026-12-12T00:00:00Z');

/** Whether a post is on the site: neither a draft, nor private, nor scheduled. */
export const isPublished = (data) => !data.draft && data.visibility !== 'private' && new Date(data.date) <= BUILT;

/** An address's part made from a slug, as Eleventy's slugify writes one: `Été en Fête 2026` is `ete-en-fete-2026`. */
export const slug = (text) =>
  String(text)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
