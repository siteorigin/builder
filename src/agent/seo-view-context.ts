/**
 * The SEO view as a request sent from it with no page or post chosen describes it to the model (#1962): its Overview,
 * which lists the whole site's search and sharing findings, or a collection's index or one term's archive (a category's,
 * a tag's, or a term of another grouping), whose words come from its collection or term. Read from the project as it is now, never from what the request saved.
 */
import type { ChatSeoView } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { archivePages, archiveWords, defaultArchiveDescription, groupingName, sameTerm, type ArchiveTerm } from '@shared/archives';
import { isArchiveGrouping } from '@shared/collections';

const own = <T>(record: Record<string, T> | undefined, id: string): T | undefined =>
  record && typeof record === 'object' && Object.hasOwn(record, id) ? record[id] : undefined;

/** The collection and, for an archive of a term, the term an archive is of, while the project still has them. */
export function seoArchive(state: ProjectState, collectionId: string, term: ArchiveTerm | undefined) {
  const collection = own(state.collections, collectionId);
  if (!collection?.settings) return null;
  if (!term) return { collection, term: null };
  if (!isArchiveGrouping(term.taxonomy)) return null;
  const found = own(own(collection.settings.taxonomies, term.taxonomy)?.terms, term.id);
  return found ? { collection, term: found } : null;
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * `posts`: the run has upsert_collection_entry. A small site run opens the search settings' tools from the SEO view, and
 * a post's writer only with its entries (#5496): until then the note points to the group that brings it.
 */
export function seoViewGlance(state: ProjectState, view: ChatSeoView, posts = true): Record<string, unknown> {
  if (view.view !== 'archive')
    return {
      open: 'Overview',
      note: `The author has the SEO view open on its Overview, which lists every page, post, collection index and term archive with what keeps it from being found or shared. Requests here are usually about those findings: audit_seo lists the site's; an index's or archive's search title and description are judged by their length, as for a page, and a collection index's description also by whether another page shows the same words. A page with no description of its own, a post with neither one nor an excerpt, and an index with none show the site's; such a document is the one to give a description when another shows the same words, never Home, whose description the site's is. update_page_seo changes a page, ${posts ? 'upsert_collection_entry a post' : 'a post its entry tools (request_tools collection_entries)'}, update_archive_seo an index or archive, and update_site_seo the site (its public URL, publisher and crawler settings, search engine verification codes).`
    };
  const term = view.term;
  const found = seoArchive(state, view.collectionId, term);
  if (!found)
    return { open: 'archive', collectionId: view.collectionId, ...(term ? { taxonomy: term.taxonomy, termId: term.id } : {}), gone: true };
  const settings = found.collection.settings;
  let route: string | undefined;
  try {
    route = archivePages(state).find(
      (p) => p.collectionId === view.collectionId && p.page === 1 && !p.authorId && sameTerm(p.term, term)
    )?.route;
  } catch {
    route = undefined;
  }
  const words = archiveWords(state, { collectionId: view.collectionId, term, page: 1, pages: 1 });
  const ownDescription = term ? text((found.term as { description?: unknown }).description) : text(settings.description);
  const hidden = !!term && (found.term as { noindex?: unknown }).noindex === true;
  const kind =
    term?.taxonomy === 'tags'
      ? 'tag'
      : term?.taxonomy === 'categories'
        ? 'category'
        : `${groupingName(found.collection, term?.taxonomy ?? '')} term`;
  const what = !term ? `the ${settings.name} collection's index` : `the archive of the ${kind} “${words.heading}” in ${settings.name}`;
  return {
    open: 'archive',
    collectionId: view.collectionId,
    ...(term ? { taxonomy: term.taxonomy, termId: term.id } : {}),
    ...(route ? { route } : { published: false }),
    searchTitle: words.title,
    description: ownDescription || null,
    ...(term ? { noindex: hidden } : {}),
    writtenDescription: defaultArchiveDescription(state, view.collectionId, term),
    note: `The author has ${what} open in the SEO view. Requests here are about it unless they say otherwise. Its search title is the ${!term ? 'collection' : kind}'s name and the site's; its description is its own when it has one, else writtenDescription${term ? `. Search engines ${hidden ? 'are asked not to list it' : 'may list it'} (noindex)` : ''}. update_archive_seo changes ${term ? 'its description, whether search engines may list it, and its name' : 'its description and its name'} (its address stays); update_site_seo the site's public URL and sharing image.`
  };
}
