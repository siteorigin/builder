import type { ProjectState } from '@shared/types';
import type { Op } from '@shared/ops';
import { copyMime, isCopyMime } from '@shared/picture-formats';
import { fail } from '@engine/tree';
import { own } from '@engine/apply-helpers';

/**
 * A library image converted in place to AVIF or WebP in Assets (#4635). The picture shown is the one the op names,
 * already written: the same picture, the same size, in another format. Its uses, name, descriptions and alt text stay
 * as they are, and so do its focal points. A crop or turn it had is part of the picture now, so it is no longer an
 * edit of the one it was made from: Undo brings that back with the original.
 */
export function convertAsset(state: ProjectState, op: Op<'asset.convert'>): Record<string, never> {
  const a = own(state.assets.assets, op.assetId) ?? fail(`Asset "${op.assetId}" does not exist.`);
  const name = a.name.trim() || 'This image';
  if (a.kind !== 'image' || !isCopyMime(a.mime)) fail(`${name} can't be converted: only a JPEG, PNG, WebP or AVIF picture can.`);
  if (op.mime === a.mime) fail(`${name} is already in that format.`);
  if (copyMime(op.file) !== op.mime) fail(`The converted picture of ${name} must be named for its format.`);
  if (op.width !== a.width || op.height !== a.height) fail(`The converted picture of ${name} must keep its size.`);
  a.file = op.file;
  a.mime = op.mime;
  a.bytes = op.bytes;
  a.hash = op.hash;
  // The copies of the old file are not this one's: its own are made once it lands.
  for (const k of ['variants', 'copiesPending', 'edit'] as const) delete a[k];
  if (op.copiesPending) a.copiesPending = true;
  return {};
}
