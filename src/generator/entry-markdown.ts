/**
 * An article as a Markdown document of its own, for an author to take elsewhere (Content's Copy as Markdown): YAML
 * front matter with its title, address, dates, state, byline, excerpt and groupings, in the keys the Markdown folder
 * import reads (main/posts-import/folder.ts), then its text.
 *
 * It is text first. A link inside the site is written as the site's path ("/blog/hello/"), never as the Builder's own
 * target or the preview's address; a picture is written as its caption or description, since its file is not in the
 * copy, and `mediaOmitted` says so.
 */
import type { ProjectState, RichText } from '@shared/types';
import { entryRoute } from '@shared/collections';
import { entryTermLabels } from '@shared/entry-fields';
import { isImageBlock } from '@shared/richtext';
import { richTextMarkdown, type MarkdownContext } from './markdown';

export interface EntryMarkdown {
  text: string;
  /** The article shows pictures (in its text, or as its featured image) whose files the copy leaves out. */
  mediaOmitted: boolean;
}

/**
 * Text as a YAML double-quoted string: JSON's escapes, which YAML reads alike, and the characters YAML would not keep
 * as written (its other line breaks, controls JSON leaves alone, a byte-order mark) escaped too.
 */
export function yamlString(value: string): string {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** A loopback address (the preview's, a local server's), which means nothing once the text leaves this computer. */
const LOOPBACK = /^https?:\/\/(?:localhost|[^/?#@]*\.localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\])(?::\d+)?(?:[/?#]|$)/i;

/** The Markdown of article `entryId` of collection `collectionId`; null when there is no such entry. */
export function entryMarkdown(state: ProjectState, collectionId: string, entryId: string): EntryMarkdown | null {
  const collection = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  const entry = collection && Object.hasOwn(collection.entries, entryId) ? collection.entries[entryId] : undefined;
  if (!collection || !entry) return null;
  const front: string[] = [`title: ${yamlString(entry.title)}`, `slug: ${yamlString(entry.slug)}`, `date: ${yamlString(entry.publishedAt)}`, `draft: ${entry.draft ? 'true' : 'false'}`];
  if (entry.updatedAt) front.push(`updated: ${yamlString(entry.updatedAt)}`);
  if (entry.author?.trim()) front.push(`author: ${yamlString(entry.author.trim())}`);
  if (entry.excerpt?.trim()) front.push(`excerpt: ${yamlString(entry.excerpt.trim())}`);
  for (const key of ['categories', 'tags']) {
    const labels = entryTermLabels(collection, entry, key);
    if (labels.length) front.push(`${key}:`, ...labels.map((l) => `  - ${yamlString(l)}`));
  }
  const ctx: MarkdownContext = {
    state,
    route: entryRoute(collection, entry) ?? '/',
    // Every page and entry with an address is written as its path: the copy is the author's, not a listing for agents.
    listedPage: () => true,
    listedEntry: () => true,
    href: (path) => path,
    external: (href) => (LOOPBACK.test(href) ? null : href),
    // Its caption, as the page shows it; else what it shows, said to be a picture; a decorative one says nothing.
    image: (b) => {
      const caption = typeof b.caption === 'string' ? b.caption.trim() : '';
      const alt = !b.decorative && typeof b.alt === 'string' ? b.alt.trim() : '';
      return caption || (alt ? `Image: ${alt}` : null);
    }
  };
  const body: RichText = Array.isArray(entry.body) ? entry.body : [];
  const text = richTextMarkdown(ctx, body);
  const mediaOmitted = !!entry.featuredImage || body.some(isImageBlock);
  return { text: `---\n${front.join('\n')}\n---\n${text ? `\n${text}\n` : ''}`, mediaOmitted };
}
