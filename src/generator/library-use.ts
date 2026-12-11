/**
 * Which of the library's files (static/assets/…) a website uses, read from the files the generator made of it: kept
 * apart from the main process, so the script a publication runs to publish its scheduled entries (#5510) judges it as
 * the app does before it publishes them.
 */
import type { ProjectState } from '@shared/types';
import { isSvgIconAsset, namesSvgIcon } from '@shared/asset-icons';
import { publishedGalleryFiles } from '@engine/published-files';
import { browseIndexFile, browsingCollections } from './collection-browse';
import { BROWSE_DATA_PREFIX } from './markup';
import { RUNTIME_DIR } from './primitives';
import { SEARCH_INDEX_FILE } from './search';
import { NameMatcher } from '@shared/name-matcher';
import { documentFormat } from '@shared/document-files';
import { audioFormat } from '@shared/audio-files';
import { videoFormat } from '@shared/video-files';
import { GENERATED_DIR, defFile } from '@shared/component-paths';

/**
 * The library files the website `site` (a published state) uses, of those `generated` (what the generator made of it,
 * by path) shows, as the app judges a file the website uses (namingText and missingWebsiteAssets in main/export.ts).
 * `named`: those a file the website reads loads, by its whole name or as an icon (`asset:<id>`), and the original
 * of a published entry's gallery, recording or list item (publishedGalleryFiles), which the website breaks without;
 * never by what the search index, the icon module's list of every SVG fit to be an icon, or a browsed listing's words
 * and values say. `kept`: what else it keeps, though no page may load it: the copies of those items, and a file whose
 * name a file spells only as the start of a longer one. A library file's name carries its hash, so no other text names
 * it. `extra`: files of no record of the site's to judge the same way (a download a published entry links to by its
 * address alone, which the library leaves out).
 */
export function libraryFilesUsed(
  site: ProjectState,
  generated: ReadonlyMap<string, string>,
  extra: Iterable<string> = []
): { named: Set<string>; kept: Set<string> } {
  const browse = new Set(browsingCollections(site).map((id) => `${RUNTIME_DIR}/${browseIndexFile(id)}`));
  const code = new Set(Object.values(site.components).flatMap((d) => (d.kind === 'code' ? [defFile(d)] : [])));
  const texts: string[] = [];
  for (const [rel, text] of generated) {
    if (rel === `${RUNTIME_DIR}/${SEARCH_INDEX_FILE}`) continue;
    if (browse.has(rel)) texts.push(browseRows(text));
    else if (rel === `${RUNTIME_DIR}/icons.js`) texts.push(text.replace(/export const ASSET_ICONS = [\s\S]*$/, ''));
    // A browsed listing's words and values, in a file the generator writes; code of the author's keeps every line.
    else if (!code.has(rel) && (text.startsWith(GENERATED_NOTE) || rel.startsWith(`${GENERATED_DIR}/`)))
      texts.push(text.replace(BROWSE_DATA_LINE, ''));
    else texts.push(text);
  }
  // Every library file's name the files spell, read once, as the app's NameMatcher reads them.
  const base = (file: string) => file.slice(file.lastIndexOf('/') + 1);
  const others = [...extra];
  const files = [
    ...Object.values(site.assets.assets).flatMap((a) => [a.file, ...(Array.isArray(a.variants) ? a.variants.map((v) => v?.file) : [])]),
    ...others
  ];
  const matcher = new NameMatcher(new Set(files.filter((f): f is string => typeof f === 'string').map(base)));
  for (const t of texts) matcher.scan(t);
  // What a file loads (the website breaks without it) is its name whole; what the app keeps a file for (namesAsset in
  // main/export.ts) is a document's, recording's or video's name whole, and any other's spelled.
  const whole = (file: unknown): file is string =>
    typeof file === 'string' && file.startsWith('static/assets/') && matcher.whole(base(file));
  const spelled = (file: unknown): file is string =>
    typeof file === 'string' &&
    file.startsWith('static/assets/') &&
    (documentFormat(file) || videoFormat(file) || audioFormat(file) ? matcher.whole : matcher.file)(base(file));
  const originals = new Set(Object.values(site.assets.assets).map((a) => a.file));
  const named = new Set<string>();
  const kept = new Set<string>();
  for (const file of publishedGalleryFiles(site)) (originals.has(file) ? named : kept).add(file);
  for (const a of Object.values(site.assets.assets)) {
    if (whole(a.file) || (isSvgIconAsset(a) && texts.some((t) => namesSvgIcon(t, a.id)))) named.add(a.file);
    else if (spelled(a.file)) kept.add(a.file);
    for (const v of Array.isArray(a.variants) ? a.variants : []) {
      if (whole(v?.file)) {
        named.add(v.file);
        // A JPEG or PNG copy's credits come from its original (a WebP or AVIF copy carries its own).
        if (/\.(jpg|png)$/.test(v.file)) named.add(a.file);
      } else if (spelled(v?.file)) kept.add(v.file);
    }
  }
  for (const file of others)
    if (whole(file)) named.add(file);
    else if (spelled(file)) kept.add(file);
  for (const file of named) kept.delete(file);
  return { named, kept };
}

/**
 * What of a collection's browse index loads files, as the app reads it: of each row only what its card or its index's
 * own design shows (its picture's `src`, `srcset` and `sources`, its `loops`), never its words and values or any other
 * text (a sorted text field may hold any file's name); and the whole index when it doesn't read as the generator
 * writes it (edited by hand), so nothing it may load is left out.
 */
function browseRows(text: string): string {
  try {
    const rows: unknown = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1));
    if (!Array.isArray(rows)) return text;
    const out: string[] = [];
    const take = (v: unknown) => typeof v === 'string' && out.push(v);
    for (const row of rows) {
      const loops = (row as { loops?: unknown } | null)?.loops;
      if (loops !== undefined) out.push(JSON.stringify(loops));
      const image = (row as { image?: { src?: unknown; srcset?: unknown; sources?: unknown } } | null)?.image;
      if (!image || typeof image !== 'object') continue;
      take(image.src);
      take(image.srcset);
      if (Array.isArray(image.sources)) for (const src of image.sources) take((src as { srcset?: unknown } | null)?.srcset);
    }
    // Each on its own line, read as a file names it.
    return out.map((v) => ` ${v}`).join('\n');
  } catch {
    return text;
  }
}

/** How a file the generator writes begins (GENERATED_NOTE in main/export.ts). */
const GENERATED_NOTE = '<!-- Generated by SiteOrigin Builder';

/** A browsed listing's declaration of the words and values its controls read (BROWSE_DATA_LINE in main/export.ts). */
const BROWSE_DATA_LINE = new RegExp(`^\\t${BROWSE_DATA_PREFIX}\\d+ = .*;$`, 'gm');
