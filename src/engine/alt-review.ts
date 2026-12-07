import type { AltReview, EntryPlace, ProjectState, ValuePlace } from '@shared/types';
import { allTrees } from './tree';
import { libraryAlt } from '@shared/asset-alt';
import { headerLogoBesideName } from '@shared/header-logo';

/** The value a path leads to: through objects by key, and through lists by item ID, or by position (see ValuePlace). */
export function valueAt(root: unknown, path: ReadonlyArray<string | number>): unknown {
  let v = root;
  for (const step of path) {
    if (Array.isArray(v))
      v = typeof step === 'number' ? v[step] : v.find((x) => !!x && typeof x === 'object' && (x as { id?: unknown }).id === step);
    else if (v && typeof v === 'object' && typeof step === 'string' && Object.hasOwn(v, step)) v = (v as Record<string, unknown>)[step];
    else return undefined;
  }
  return v;
}

/** The element, component property or collection entry a place starts from, as the project holds it now. */
export function placeRoot(state: ProjectState, place: ValuePlace | EntryPlace): unknown {
  if ('collectionId' in place) {
    const c = Object.hasOwn(state.collections ?? {}, place.collectionId) ? state.collections[place.collectionId] : undefined;
    return c?.entries && Object.hasOwn(c.entries, place.entryId) ? c.entries[place.entryId] : undefined;
  }
  if ('definitionId' in place)
    return Object.hasOwn(state.components, place.definitionId) ? state.components[place.definitionId].properties : undefined;
  const t = allTrees(state).find((x) => x.owner.kind === place.owner.kind && x.owner.id === place.owner.id);
  return t && Object.hasOwn(t.tree.nodes, place.nodeId) ? t.tree.nodes[place.nodeId] : undefined;
}

/**
 * Whether a place is a header's logo shown beside the site name (#4081): Foundation's header shows it decorative
 * there, so, as a decorative picture, it has no description to check.
 */
export function besideNamePlace(state: ProjectState, place: ValuePlace | EntryPlace): boolean {
  if (!('nodeId' in place) || place.path.length !== 2 || place.path[0] !== 'props' || place.path[1] !== 'logo') return false;
  const node = placeRoot(state, place) as { kind?: unknown; definitionId?: unknown; props?: unknown } | undefined;
  if (node?.kind !== 'instance' || typeof node.definitionId !== 'string' || !node.props || typeof node.props !== 'object') return false;
  const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  return headerLogoBesideName(state, def, node.props as Record<string, unknown>);
}

/**
 * The picture value at a place: an entry's featured image, whose description and decorative mark the entry holds
 * beside it, as one (#3115).
 */
function pictureAt(state: ProjectState, place: ValuePlace | EntryPlace): unknown {
  const root = placeRoot(state, place);
  if (!('collectionId' in place) || place.path.length !== 1 || place.path[0] !== 'featuredImage') return valueAt(root, place.path);
  const e = root as { featuredImage?: unknown; featuredImageAlt?: unknown; featuredImageDecorative?: unknown } | undefined;
  return e && typeof e === 'object'
    ? { assetId: e.featuredImage, alt: e.featuredImageAlt, decorative: e.featuredImageDecorative === true }
    : undefined;
}

/**
 * The uses a replacement with `withId` left to check that still need it: each still shows that image, is not
 * decorative, and still has the alt text the replacement left it. One removed, given another image or edited since
 * drops out. A use in an entry other than a picture in its text shows the library's suggestion when it has no words of
 * its own, so one listed for having none drops out once the image suggests some (#3115).
 */
export function altStillToCheck(state: ProjectState, withId: string, review: readonly AltReview[]): AltReview[] {
  const suggests = !!libraryAlt(Object.hasOwn(state.assets.assets, withId) ? state.assets.assets[withId] : undefined);
  return review.filter((r) => {
    const v = pictureAt(state, r) as { assetId?: unknown; alt?: unknown; decorative?: unknown } | undefined;
    if (!v || typeof v !== 'object' || v.assetId !== withId || v.decorative || (typeof v.alt === 'string' ? v.alt : '') !== r.alt)
      return false;
    if (besideNamePlace(state, r)) return false;
    return !(r.reason === 'missing' && suggests && 'collectionId' in r && r.path[0] !== 'body');
  });
}
