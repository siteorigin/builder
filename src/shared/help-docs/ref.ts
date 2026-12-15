/**
 * Studio Help references (#5772): `importing.wordpress#existing-project` names one section of an article, and
 * `importing.wordpress` names the article's opening. This module is only the shape of a reference, with no parser or
 * search code behind it, so the section reader can check one without loading either.
 */

const SEGMENT = '[a-z0-9]+(?:-[a-z0-9]+)*';
/** An article ID: lowercase words joined by hyphens, in dot-separated parts (`importing.wordpress`). */
export const HELP_ARTICLE_ID = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT})*$`);
/** A section ID: lowercase words joined by hyphens (`existing-project`). */
export const HELP_SECTION_ID = new RegExp(`^${SEGMENT}$`);

/** The longest reference there can be, in characters. */
export const HELP_REF_MAX = 200;

/** `importing.wordpress#existing-project` (without `help:`) as its parts, or null when it isn't one. */
export function parseHelpRef(ref: string): { article: string; section: string | null } | null {
  if (ref.length > HELP_REF_MAX) return null;
  const hash = ref.indexOf('#');
  const article = hash < 0 ? ref : ref.slice(0, hash);
  const section = hash < 0 ? null : ref.slice(hash + 1);
  if (!HELP_ARTICLE_ID.test(article)) return null;
  if (section !== null && !HELP_SECTION_ID.test(section)) return null;
  return { article, section };
}

/** The longest reference an answer cites, in characters: any reference there can be. */
export const HELP_SOURCE_REF_MAX = HELP_REF_MAX;

/**
 * A Help section an answer cites (#5806): the reference of one that was read for it, and nothing else. Its title, its
 * link and the editor action beside it are looked up in the installed Help when it is shown, never kept with it.
 */
export interface HelpSource {
  ref: string;
}

/** The most sections one answer cites. */
export const HELP_SOURCES_MAX = 3;

/** `ref` as a source, or null when it isn't a reference or is longer than an answer may cite. */
export function helpSource(ref: string): HelpSource | null {
  return ref.length <= HELP_SOURCE_REF_MAX && parseHelpRef(ref) ? { ref } : null;
}

/**
 * The sources a stored answer cites (#5815), as they may be shown: whatever was read back from a conversation's file,
 * a fork or a copy, kept only where it is a list of references. Anything else in it (a link, an object of another
 * shape, a reference too long or malformed) is left out, each section once, and no more than an answer may cite.
 */
export function storedHelpSources(raw: unknown): HelpSource[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const kept: HelpSource[] = [];
  for (const item of raw.slice(0, HELP_SOURCES_MAX * 4)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const ref = (item as { ref?: unknown }).ref;
    if (typeof ref !== 'string' || seen.has(ref) || !helpSource(ref)) continue;
    seen.add(ref);
    kept.push({ ref });
    if (kept.length === HELP_SOURCES_MAX) break;
  }
  return kept;
}
