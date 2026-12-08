/**
 * An article as a Markdown document of its own, for an author to take elsewhere (Content's Copy as Markdown): YAML
 * front matter with its title, address, dates, state, byline, excerpt and groupings, in the keys the Markdown folder
 * import reads (main/posts-import/folder.ts), then its text. Importing the copy into the same site credits the same
 * people, the site's authors among them, in the same order.
 *
 * It is text first. A link inside the site is written as the site's path ("/blog/hello/"), never as the Builder's own
 * target or the preview's address; a picture is written as its caption or description, since its file is not in the
 * copy, and `mediaOmitted` says so.
 */
import { AUTHOR_PROFILES_KEY, authorProfileNote, entryCreditNames } from '@shared/authors';
import type { ProjectState, RichText } from '@shared/types';
import { entryRoute, isDraftEntry } from '@shared/collections';
import { isCalendarDate } from '@shared/dates';
import { entryTermLabels } from '@shared/entry-fields';
import { isImageBlock } from '@shared/richtext';
import { richTextMarkdown, type MarkdownContext } from './markdown';

export interface EntryMarkdown {
  text: string;
  /** The article shows pictures (in its text, or as its featured image) whose files the copy leaves out. */
  mediaOmitted: boolean;
}

const unicodeEscape = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;

/**
 * Text as a YAML double-quoted string: JSON's escapes, which YAML reads alike, and the characters YAML would not keep
 * as written (its other line breaks, controls JSON leaves alone, a byte-order mark) escaped too. A backspace, form feed
 * or carriage return is written by its code, as the Markdown folder import reads only that spelling of them.
 */
export function yamlString(value: string): string {
  // Escapes are read in pairs, so a backslash the text holds (`\\r` in JSON) is never taken for one.
  return JSON.stringify(value).replace(/\\([^u])|[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g, (m, e?: string) =>
    e === undefined ? unicodeEscape(m) : e === 'b' || e === 'f' || e === 'r' ? unicodeEscape({ b: '\b', f: '\f', r: '\r' }[e]) : m
  );
}

/**
 * Whether a web address is a loopback one (the preview's, a local server's), which means nothing once the text leaves
 * this computer. Read as the browser reads it, so every spelling of a host (`127.1`, `0x7f.1`, `[::ffff:127.0.0.1]`,
 * `localhost.`, `%6cocalhost`) is the host it names.
 */
export function isLoopback(href: string): boolean {
  let host: string;
  try {
    host = new URL(href).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return false;
  }
  if (host === 'localhost' || host.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(host) || host === '0.0.0.0') return true;
  return /^\[(?:::1?|(?:0+:){7}0*1?|::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0|127\.\d+\.\d+\.\d+))\]$/.test(host);
}

/** The Markdown of article `entryId` of collection `collectionId`; null when there is no such entry. */
export function entryMarkdown(state: ProjectState, collectionId: string, entryId: string): EntryMarkdown | null {
  const collection = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  const entry = collection && Object.hasOwn(collection.entries, entryId) ? collection.entries[entryId] : undefined;
  if (!collection || !entry) return null;
  // A date that is no calendar day is left out, as the import would not read it; a draft is one as the site judges it.
  const front: string[] = [`title: ${yamlString(String(entry.title ?? ''))}`, `slug: ${yamlString(String(entry.slug ?? ''))}`];
  if (isCalendarDate(entry.publishedAt)) front.push(`date: ${yamlString(entry.publishedAt)}`);
  front.push(`draft: ${isDraftEntry(entry) ? 'true' : 'false'}`);
  if (isCalendarDate(entry.updatedAt)) front.push(`updated: ${yamlString(entry.updatedAt)}`);
  // The byline (#4334): one name as `author`, several as `authors` in their order, each as the page names them, so any
  // generator shows the names. Which of them are the site's authors is said apart, for this app's own import alone.
  const credits = entryCreditNames(state, entry);
  if (credits.length === 1) front.push(`author: ${yamlString(credits[0].name)}`);
  else if (credits.length) front.push('authors:', ...credits.map((c) => `  - ${yamlString(c.name)}`));
  const profiles = credits.flatMap((c, i) => (c.authorId ? [`  - ${yamlString(authorProfileNote(i + 1, c.authorId, c.name))}`] : []));
  if (profiles.length) front.push(`${AUTHOR_PROFILES_KEY}:`, ...profiles);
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
    external: (href) => (isLoopback(href) ? null : href),
    // Its caption, as the page shows it; else what it shows, said to be a picture; a decorative one says nothing.
    image: (b) => {
      const caption = typeof b.caption === 'string' ? b.caption.trim() : '';
      const alt = !b.decorative && typeof b.alt === 'string' ? b.alt.trim() : '';
      return caption || (alt ? `Image: ${alt}` : null);
    }
  };
  const body: RichText = Array.isArray(entry.body) ? entry.body.filter((b) => !!b && typeof b === 'object') : [];
  const text = richTextMarkdown(ctx, body);
  const mediaOmitted = !!entry.featuredImage || body.some(isImageBlock);
  return { text: `---\n${front.join('\n')}\n---\n${text ? `\n${text}\n` : ''}`, mediaOmitted };
}
