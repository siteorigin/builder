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

/**
 * The library files the website `site` (a published state) uses, of those `generated` (what the generator made of it,
 * by path) shows, as the app judges a file the website uses (namingText in main/export.ts). `named`: those a page or
 * other generated file loads, by its address or as an icon (`asset:<id>`), which the website breaks without; never by
 * what the search index, the icon module's list of every SVG fit to be an icon, or a browsed listing's words and values
 * name. `kept`: those it keeps though no page may load them, a published entry's gallery, recording or list files
 * (publishedGalleryFiles) and what a collection's browse index names. A library file's name carries its hash, so no
 * other text names it.
 */
export function libraryFilesUsed(site: ProjectState, generated: ReadonlyMap<string, string>): { named: Set<string>; kept: Set<string> } {
  const browse = new Set(browsingCollections(site).map((id) => `${RUNTIME_DIR}/${browseIndexFile(id)}`));
  const texts: string[] = [];
  const browsed: string[] = [];
  for (const [rel, text] of generated) {
    if (rel === `${RUNTIME_DIR}/${SEARCH_INDEX_FILE}`) continue;
    if (browse.has(rel)) browsed.push(text);
    else if (rel === `${RUNTIME_DIR}/icons.js`) texts.push(text.replace(/export const ASSET_ICONS = [\s\S]*$/, ''));
    else texts.push(text.replace(BROWSE_DATA_LINE, ''));
  }
  const addresses = (from: string[]) => new Set(from.flatMap((t) => [...t.matchAll(ADDRESS)].map((m) => m[1])));
  const loads = addresses(texts);
  const lists = addresses(browsed);
  const named = new Set<string>();
  const kept = new Set(publishedGalleryFiles(site));
  for (const a of Object.values(site.assets.assets)) {
    if (isSvgIconAsset(a) && texts.some((t) => namesSvgIcon(t, a.id))) named.add(a.file);
    for (const file of [a.file, ...(Array.isArray(a.variants) ? a.variants.map((v) => v?.file) : [])]) {
      if (typeof file !== 'string' || !file.startsWith('static/assets/')) continue;
      const name = file.slice('static/assets/'.length);
      if (loads.has(name)) named.add(file);
      else if (lists.has(name)) kept.add(file);
    }
  }
  for (const file of named) kept.delete(file);
  return { named, kept };
}

/**
 * A library file's address as a file names it, `assets/<name>` after a slash or a quote: the name, to its end. Read
 * ahead of the slash or quote, so an address inside another (a site whose address ends in /assets) is read too.
 */
const ADDRESS = /[/"'`](?=assets\/([^\s"'`<>()?#,\\]+))/g;

/** A browsed listing's declaration of the words and values its controls read (BROWSE_DATA_LINE in main/export.ts). */
const BROWSE_DATA_LINE = new RegExp(`^\\t${BROWSE_DATA_PREFIX}\\d+ = .*;$`, 'gm');
