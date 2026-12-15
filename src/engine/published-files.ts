/**
 * The library files a published website keeps whether or not a page shows them, worked out from the project alone: kept
 * apart from the main process, so the script a publication runs to publish its scheduled entries (#5510) finds them
 * as the app does.
 */
import type { Collection, EntryDoc, ProjectState } from '@shared/types';
import { galleryAssetIds } from '@shared/gallery-field';
import { listFieldReferences } from '@shared/list-field';
import { audioAssetId, audioAssetPath } from '@shared/audio';
import { documentAtOwnAddress, liveRedirects, redirectRecords } from '@shared/redirects';
import { publishedState } from './published-state';

/**
 * The library files a published entry's own fields keep on the website, whether or not a page shows them: the photos of
 * its gallery fields (#1320), each original and its responsive copies, the recordings its audio fields play (#2207), and
 * the pictures, recordings and documents its list fields' rows hold (#2935), as each row reads them. Each is spelled as
 * the record has it.
 */
export function entryKeptFiles(state: ProjectState, collection: Collection, entry: EntryDoc): Set<string> {
  const out = new Set<string>();
  const asset = (id: string) => (Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id] : undefined);
  const picture = (id: string) => {
    const a = asset(id);
    if (a?.kind !== 'image') return;
    for (const file of [a.file, ...(Array.isArray(a.variants) ? a.variants : []).map((v) => v?.file)])
      if (typeof file === 'string') out.add(file);
  };
  const recording = (id: string | undefined) => {
    const a = id ? asset(id) : undefined;
    if (audioAssetPath(a)) out.add(a!.file);
  };
  for (const [name, f] of Object.entries(collection.settings?.fields ?? {})) {
    const value = entry?.values && Object.hasOwn(entry.values, name) ? entry.values[name] : undefined;
    if (f?.type === 'gallery') galleryAssetIds(value).forEach(picture);
    else if (f?.type === 'audio') recording(audioAssetId(value));
    else if (f?.type === 'list') {
      const refs = listFieldReferences(f, value);
      refs.pictures.forEach(picture);
      refs.recordings.forEach(recording);
      for (const l of refs.links) {
        const a = l.type === 'document' ? asset(l.target) : undefined;
        if (a?.kind === 'document' && typeof a.file === 'string') out.add(a.file);
      }
    }
  }
  return out;
}

/**
 * The files published entries' own fields hold (entryKeptFiles): the website keeps them even where no page shows them (a
 * layout that leaves the gallery or the player out, a collection outside the feed), as the entry's own, and the
 * library it publishes names every one. So are the documents its old addresses lead to (#6465), which no page need link
 * to: the host's rules alone may name one. Drafts' are not the website's. keptFiles finds them among a staged copy's files.
 */
export function publishedGalleryFiles(state: ProjectState): Set<string> {
  const live = publishedState(state);
  const out = new Set<string>();
  for (const r of liveRedirects(live)) if (r.asset) out.add(r.asset.file);
  // A document given back the file an old address had answers there itself, so that file is the website's too.
  for (const r of redirectRecords(live)) {
    const own = documentAtOwnAddress(live, r);
    if (own) out.add(own.file);
  }
  for (const c of Object.values(live.collections ?? {}))
    if (c) for (const e of Object.values(c.entries ?? {})) for (const file of entryKeptFiles(live, c, e)) out.add(file);
  return out;
}
