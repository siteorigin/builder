import { publishedState } from '@generator/index';
import { sameValue } from '@shared/same';
import type { AssetRecord, ProjectState, PublishedDoc } from '@shared/types';

/**
 * What a website is built from, as visitors get it, with the export's record of published addresses taken as `record`:
 * the published pages and entries, the shell, components, tokens, theme and the library images they use. Left out is
 * what visitors never get (the private brief, the manifest, a source's settings, which reach the website only as the
 * entries they sync) and what the app keeps for itself: the record an export writes once it is delivered, and the
 * copies made of an image after it was added, which follow its file and content.
 */
function websiteInputs(state: ProjectState, record: PublishedDoc | undefined, library: ReadonlySet<string>) {
  const { manifest: _manifest, brief: _brief, sources: _sources, published: _published, assets, ...rest } = publishedState({ ...state, published: record });
  void [_manifest, _brief, _sources, _published];
  // An image added to the library shows on the website only once something places it, which is an edit of its own; one
  // removed is taken off what showed it. So only the images both projects hold are compared.
  const images: Record<string, Omit<AssetRecord, 'variants' | 'copiesPending'>> = {};
  for (const [id, asset] of Object.entries(assets.assets)) {
    if (!library.has(id)) continue;
    const { variants: _variants, copiesPending: _pending, ...own } = asset;
    void [_variants, _pending];
    images[id] = own;
  }
  return { ...rest, assets: { ...assets, assets: images } };
}

/**
 * Whether the open project (`now`) has website content the export of `snapshot` left out: a change committed after the
 * snapshot was taken, by the author or a collaborator, to anything a visitor of the website gets (#1892). A draft edited
 * meanwhile, the export's own bookkeeping and the copies made of an image are not.
 */
export function laterWebsiteEdits(snapshot: ProjectState, now: ProjectState): boolean {
  if (snapshot === now) return false;
  const library = new Set(Object.keys(snapshot.assets.assets).filter((id) => Object.hasOwn(now.assets.assets, id)));
  return !sameValue(websiteInputs(snapshot, snapshot.published, library), websiteInputs(now, snapshot.published, library));
}
