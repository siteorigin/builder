/**
 * A WordPress item's meta as plain keys and values (#3690): what a WXR export keeps in an item's `wp:postmeta`
 * elements and a database dump in its `wp_postmeta` rows. The readers of SEO settings, sharing pictures and footnotes
 * take it, and page-builder layouts are read from its values, wherever the item came from.
 */
import type { Footnote } from '@shared/html-reader';

/** An item's meta values by key. A key WordPress keeps twice reads as its first value, as `get_post_meta(…, true)` does. */
export type PostMeta = ReadonlyMap<string, string>;

/** The meta of `pairs` (`meta_key`, `meta_value`), in WordPress's order. */
export function postMeta(pairs: Iterable<readonly [string, string]>): PostMeta {
  const meta = new Map<string, string>();
  for (const [key, value] of pairs) if (!meta.has(key)) meta.set(key, value);
  return meta;
}

/**
 * A block-editor post's footnotes (WordPress 6.3 and later), which it keeps in its `footnotes` meta rather than its
 * HTML: each note's ID and text, in order. Empty when it has none, or they can't be read.
 */
export function footnotesOf(meta: PostMeta): Footnote[] {
  const value = meta.get('footnotes');
  if (value === undefined) return [];
  let list: unknown;
  try {
    list = JSON.parse(value);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.flatMap((f: unknown) => {
    const { id, content } = (f && typeof f === 'object' ? f : {}) as Partial<Record<string, unknown>>;
    return typeof id === 'string' && id && typeof content === 'string' ? [{ id, content }] : [];
  });
}
