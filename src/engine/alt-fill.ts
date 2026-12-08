/**
 * Filling a library image's blank uses with its new suggested alt text (#4266): what a bulk run's accepted text reaches
 * besides the library, worked out the same way for the review that lists it and the edit that writes it.
 *
 * A use filled is one with no alt text of its own that isn't decorative, of the kinds Project health warns about
 * (ALT_MISSING): a picture placed on a page, in the shared header or footer or in a collection's layout, a picture in a
 * post's text, and the starting picture of one of the site's own components, which every copy without a picture of its
 * own shows. A use that already shows the library's suggestion when it has no words of its own (an entry's featured
 * image, its picture fields, gallery photos and list cells) is listed as following it, and is not written. A use the
 * edit may not change is listed with why: one in a locked element, or in a post synced from an outside source.
 */
import type { EntryPlace, ProjectState, ValuePlace } from '@shared/types';
import type { Op } from '@shared/ops';
import { libraryAlt } from '@shared/asset-alt';
import { isSyncedCollection } from '@shared/collections';
import { imageUses } from './image-uses';
import { besideNamePlace, placeRoot } from './alt-review';
import { collectionImageValues, entryBodyImages, entryFeaturedImages, oneLine } from './apply-helpers';
import { getTree, fail, instancesOf } from './tree';
import { lockableOwner, lockedAt } from './locks';
import type { OpResult } from './apply-types';

/** How a use takes the new text: written into it, shown by it already, or left as it is because it is locked or synced. */
export type AltFillHow = 'fill' | 'follows' | 'locked' | 'synced';

export type AltFillUse = { place: ValuePlace | EntryPlace; how: AltFillHow };

/** A use with the value the edit writes the text into, for the uses it fills; `line` keeps it on one line, as a post's text does. */
type Found = AltFillUse & { value?: { alt?: unknown }; line?: true };

/** Why a fill left an image as it is: gone from the library (or no longer a picture), described meanwhile, or its file changed. */
export type AltFillSkip = 'removed' | 'described' | 'changed';

const blank = (v: unknown) => typeof v !== 'string' || !v.trim();

/** Whether a value is a picture with no words of its own that the author hasn't marked decorative. */
const undescribed = (v: { alt?: unknown; decorative?: unknown } | undefined) =>
  !!v && v.decorative !== true && typeof v.alt !== 'object' && blank(v.alt);

/**
 * Whether a copy of component `definitionId` is locked where it is placed: on a page, in the header or footer, in a
 * layout, or inside another component that is itself placed locked there, however deep.
 */
function lockedCopy(state: ProjectState, definitionId: string, seen = new Set<string>()): boolean {
  if (seen.has(definitionId)) return false;
  seen.add(definitionId);
  return instancesOf(state, definitionId).some(({ owner, node }) =>
    lockableOwner(owner) ? !!lockedAt(getTree(state, owner), node.id) : owner.kind === 'component' && lockedCopy(state, owner.id, seen)
  );
}

/**
 * The uses of `assetId` that have no alt text of their own and aren't decorative, each with how it takes the image's
 * suggested alt text once it has one, in the order Assets lists an image's uses.
 */
export function altFillUses(state: ProjectState, assetId: string): AltFillUse[] {
  return found(state, assetId).map(({ place, how }) => ({ place, how }));
}

function found(state: ProjectState, assetId: string): Found[] {
  const out: Found[] = [];
  for (const u of imageUses(state, assetId)) {
    if (!u.place || !u.value || u.icon || u.background || !undescribed(u.value)) continue;
    const place = u.place;
    if ('definitionId' in place) {
      // A theme component's starting value can't be changed; the site's own is shown by every copy without one of its own,
      // so it is left as it is while any copy is locked: a locked element never changes what it shows.
      if (state.components[place.definitionId]?.owner !== 'project') continue;
      out.push(lockedCopy(state, place.definitionId) ? { place, how: 'locked' } : { place, how: 'fill', value: u.value });
      continue;
    }
    // A design's own pictures are checked as its placements show them, never on their own (see validate's ALT_MISSING).
    if (place.owner.kind === 'component') continue;
    if (besideNamePlace(state, place)) continue;
    // A list a feed fills is the feed's data, not the author's: nothing warns about its pictures.
    const node = placeRoot(state, place) as { kind?: unknown; definitionId?: unknown } | undefined;
    if (
      node?.kind === 'instance' &&
      typeof node.definitionId === 'string' &&
      place.path[0] === 'props' &&
      typeof place.path[1] === 'string'
    ) {
      const schema = state.components[node.definitionId]?.properties[place.path[1]];
      if (schema?.type === 'list' && schema.feed) continue;
    }
    const locked = lockableOwner(place.owner) && !!lockedAt(getTree(state, place.owner), place.nodeId);
    out.push(locked ? { place, how: 'locked' } : { place, how: 'fill', value: u.value });
  }
  for (const { entry, place } of entryFeaturedImages(state, assetId))
    if (undescribed({ alt: entry.featuredImageAlt, decorative: entry.featuredImageDecorative })) out.push({ place, how: 'follows' });
  for (const { value, place } of collectionImageValues(state, assetId))
    if (place && undescribed(value)) out.push({ place, how: 'follows' });
  for (const { value, place } of entryBodyImages(state, assetId))
    if (undescribed(value))
      out.push(
        isSyncedCollection(state.collections[place.collectionId]?.settings)
          ? { place, how: 'synced' }
          : { place, how: 'fill', value, line: true }
      );
  return out;
}

/**
 * Why `op` would leave its image as it is (gone, described meanwhile, or its file changed), or null when it fills it. An
 * automatic fill (`pending`, #4269) also leaves one no longer waiting for its words: the author edited its suggestion
 * meanwhile, even back to none.
 */
export function fillSkip(state: ProjectState, op: Pick<Op<'asset.fillAlt'>, 'assetId' | 'hash' | 'pending'>): AltFillSkip | null {
  const a = Object.hasOwn(state.assets.assets, op.assetId) ? state.assets.assets[op.assetId] : undefined;
  if (a?.kind !== 'image') return 'removed';
  if (libraryAlt(a) || (op.pending && a.altPending !== true)) return 'described';
  if (op.hash !== undefined && a.hash !== op.hash) return 'changed';
  return null;
}

/**
 * Give a library image the suggested alt text a bulk run wrote and the author accepted (#4266), and write it into
 * each of its uses `altFillUses` fills. An image no longer in the library, one given a suggestion meanwhile, or one
 * whose file is no longer the one described is left as the author has it: the operation changes nothing for it and
 * says why, so one such image never stops the rest of the accepted text.
 */
export function assetFillAlt(state: ProjectState, op: Op<'asset.fillAlt'>): OpResult {
  const text = op.alt.trim();
  if (!text && !op.pending) fail('Alt text to fill with can’t be empty.');
  if (op.pending && op.hash === undefined) fail('Alt text written automatically names the file it describes.');
  const skipped = fillSkip(state, op);
  if (skipped) return { skipped };
  const a = state.assets.assets[op.assetId];
  delete a.altPending;
  // No words (#4269): the picture looks decorative, or the assistant described it, and stops waiting with none.
  if (!text) return { filled: 0 };
  // A component's starting picture is its design: words written automatically leave it to the author (#4269).
  const fills = found(state, op.assetId).filter((u) => u.how === 'fill' && u.value && !(op.pending && 'definitionId' in u.place));
  a.altSuggestion = text;
  // The author read these words in the review and accepted them: they are checked (#4263). Words written automatically
  // (#4269) no one has read yet.
  if (op.pending) a.altSuggestionUnchecked = true;
  else delete a.altSuggestionUnchecked;
  for (const u of fills) u.value!.alt = u.line ? oneLine(text) : text;
  const filled = fills.length;
  return { filled };
}
