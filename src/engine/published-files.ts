/**
 * The library files a published website keeps whether or not a page shows them, worked out from the project alone: kept
 * apart from the main process, so the script a publication runs to publish its scheduled entries (#5510) finds them
 * as the app does.
 */
import type { ProjectState } from '@shared/types';
import { galleryAssetIds } from '@shared/gallery-field';
import { listFieldReferences } from '@shared/list-field';
import { audioAssetId, audioAssetPath } from '@shared/audio';
import { publishedState } from './published-state';

/**
 * The files of the photos published entries' gallery fields hold (#1320), each original and its responsive copies,
 * of the recordings their audio fields play (#2207), and of the pictures, recordings and documents their list
 * fields' rows hold (#2935): the website keeps them even where no page shows them (a
 * layout that leaves the gallery or the player out, a collection outside the feed), as the entry's own, and the
 * library it publishes names every one. Drafts' are not the website's. Each is spelled as the record has it:
 * keptFiles finds them among a staged copy's files.
 */
export function publishedGalleryFiles(state: ProjectState): Set<string> {
  const live = publishedState(state);
  const out = new Set<string>();
  for (const c of Object.values(live.collections ?? {})) {
    const galleries = Object.entries(c?.settings?.fields ?? {}).filter(([, f]) => f?.type === 'gallery');
    const recordings = Object.entries(c?.settings?.fields ?? {}).filter(([, f]) => f?.type === 'audio');
    // A list's rows (#2935): the pictures, recordings and documents of each, as each row reads them.
    const lists = Object.entries(c?.settings?.fields ?? {}).flatMap(([name, f]) => (f?.type === 'list' ? [[name, f] as const] : []));
    const asset = (id: string) => (Object.hasOwn(live.assets.assets, id) ? live.assets.assets[id] : undefined);
    for (const e of Object.values(c.entries ?? {}))
      for (const [name, f] of lists) {
        const refs = listFieldReferences(f, e?.values && Object.hasOwn(e.values, name) ? e.values[name] : undefined);
        for (const id of refs.pictures) {
          const a = asset(id);
          if (a?.kind === 'image')
            for (const file of [a.file, ...(a.variants ?? []).map((v) => v.file)]) if (typeof file === 'string') out.add(file);
        }
        for (const id of refs.recordings) {
          const a = asset(id);
          if (audioAssetPath(a)) out.add(a!.file);
        }
        for (const l of refs.links) {
          const a = l.type === 'document' ? asset(l.target) : undefined;
          if (a?.kind === 'document' && typeof a.file === 'string') out.add(a.file);
        }
      }
    for (const e of Object.values(c.entries ?? {}))
      for (const [name] of recordings) {
        const id = audioAssetId(e?.values && Object.hasOwn(e.values, name) ? e.values[name] : undefined);
        const a = id && Object.hasOwn(live.assets.assets, id) ? live.assets.assets[id] : undefined;
        if (audioAssetPath(a)) out.add(a!.file);
      }
    if (!galleries.length) continue;
    for (const e of Object.values(c.entries ?? {}))
      for (const [name] of galleries)
        for (const id of galleryAssetIds(e?.values && Object.hasOwn(e.values, name) ? e.values[name] : undefined)) {
          const a = Object.hasOwn(live.assets.assets, id) ? live.assets.assets[id] : undefined;
          if (a?.kind !== 'image') continue;
          for (const f of [a.file, ...(a.variants ?? []).map((v) => v.file)]) if (typeof f === 'string') out.add(f);
        }
  }
  return out;
}
