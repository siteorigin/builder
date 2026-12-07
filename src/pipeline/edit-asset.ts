import type { ProjectState, AssetEdit } from '@shared/types';
import type { Op } from '@shared/ops';
import { editSourceOf, editProblem, settleEdit, turnedSize, sameEdit, editedPoint } from '@shared/image-edit';
import { moveImageFocus } from './focus-remap';
import { isCopyMime, copyMime } from '@shared/picture-formats';
import { fail } from '@engine/tree';
import { own } from '@engine/apply-helpers';

/**
 * A library image cropped and turned in Assets (#1932), or (`edit` null) shown again as it was. The picture shown is the
 * one the op names, already written. The picture it was made from is kept as the edit's source: the image's own file
 * at its first edit, and that same source at every edit after, so no edit is ever made of another's result. Going back
 * names that source again. Its uses, name, descriptions and alt text stay as they are: it is the same picture.
 */
export function editAsset(state: ProjectState, op: Op<'asset.edit'>): Record<string, never> {
  const a = own(state.assets.assets, op.assetId) ?? fail(`Asset "${op.assetId}" does not exist.`);
  const name = a.name.trim() || 'This image';
  if (a.kind !== 'image') fail(`"${name}" is not an image.`);
  const source = editSourceOf(a);
  if (!isCopyMime(source.mime) || !(source.width > 0) || !(source.height > 0))
    fail(`${name} can't be cropped or turned: only a JPEG, PNG, WebP or AVIF picture of a known size can.`);
  // The edited picture is written in its source's format, under a name that says so.
  if (op.mime !== source.mime || copyMime(op.file) !== source.mime)
    fail(`The edited picture of ${name} must keep the format of the one it was made from.`);
  let edit: AssetEdit | undefined;
  if (op.edit === null) {
    if (!a.edit) fail(`${name} has not been cropped or turned.`);
    if (
      op.file !== source.file ||
      op.hash !== source.hash ||
      op.bytes !== source.bytes ||
      op.width !== source.width ||
      op.height !== source.height
    )
      fail(`${name} can only go back to the picture it was made from.`);
  } else {
    const problem = editProblem(op.edit, source);
    if (problem) fail(problem);
    const settled = settleEdit(op.edit, source) ?? fail(`That leaves ${name} as it was: show it as it was instead.`);
    const shown = settled.crop ?? turnedSize(source, settled.rotate);
    if (op.width !== shown.width || op.height !== shown.height)
      fail(`The edited picture of ${name} is not the size its crop and turn make.`);
    edit = { ...settled, source: { ...source } };
  }
  // Each focal point set for the picture follows the part of it it was on (#2171).
  const before = a.edit;
  if (!sameEdit(before, edit)) {
    moveImageFocus(state, op.assetId, (p) => {
      const [x, y] = editedPoint(p.x / 100, p.y / 100, before, edit, source);
      return { x: x * 100, y: y * 100 };
    });
  }
  a.file = op.file;
  a.mime = op.mime;
  a.bytes = op.bytes;
  a.hash = op.hash;
  a.width = op.width;
  a.height = op.height;
  // The copies of the picture shown before are not this one's: its own are made once it lands.
  for (const k of ['variants', 'copiesPending', 'edit'] as const) delete a[k];
  if (op.copiesPending) a.copiesPending = true;
  if (edit) a.edit = edit;
  return {};
}
