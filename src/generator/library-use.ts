/**
 * Which of the library's files (static/assets/…) a website uses, read from the files the generator made of it: kept
 * apart from the main process, so the script a publication runs to publish its scheduled entries (#5510) judges it as
 * the app does before it publishes them.
 */
import type { ProjectState } from '@shared/types';
import { isSvgIconAsset, namesSvgIcon } from '@shared/asset-icons';
import { publishedGalleryFiles } from '@engine/published-files';
import { RUNTIME_DIR } from './primitives';
import { SEARCH_INDEX_FILE } from './search';

/**
 * The library files the website `site` (a published state) uses, of those `generated` (what the generator made of it,
 * by path) shows, as the app judges a file the website uses (namingText in main/export.ts): those a generated file
 * names by address, but for the search index, which names what its entries say, and the icon module's list of every
 * SVG fit to be an icon; a library SVG a generated file shows as an icon (`asset:<id>`); and those a published entry's
 * gallery, recording or list field holds (publishedGalleryFiles), whether or not a page shows them. A library file's
 * name carries its hash, so no other text names it.
 */
export function libraryFilesUsed(site: ProjectState, generated: ReadonlyMap<string, string>): Set<string> {
  const out = new Set(publishedGalleryFiles(site));
  const texts = [...generated]
    .filter(([rel]) => rel !== `${RUNTIME_DIR}/${SEARCH_INDEX_FILE}`)
    .map(([rel, text]) => (rel === `${RUNTIME_DIR}/icons.js` ? text.replace(/export const ASSET_ICONS = [\s\S]*$/, '') : text));
  // Every address the files name, read once.
  const named = new Set<string>();
  for (const t of texts) for (const m of t.matchAll(ADDRESS)) named.add(m[1]);
  for (const a of Object.values(site.assets.assets)) {
    if (isSvgIconAsset(a) && texts.some((t) => namesSvgIcon(t, a.id))) out.add(a.file);
    for (const file of [a.file, ...(Array.isArray(a.variants) ? a.variants.map((v) => v?.file) : [])])
      if (typeof file === 'string' && file.startsWith('static/assets/') && named.has(file.slice('static/assets/'.length))) out.add(file);
  }
  return out;
}

/** A library file's address as a file names it, `assets/<name>` after a slash or a quote: the name, to its end. */
const ADDRESS = /[/"'`]assets\/([^\s"'`<>()?#,\\]+)/g;
