/** Asset operations (`asset.*`). */
import type { ProjectState, AssetEdit, AltReview } from '@shared/types';
import type { Op } from '@shared/ops';
import { editSourceOf, editProblem, settleEdit, turnedSize, sameEdit, editedPoint } from '@shared/image-edit';
import { moveImageFocus } from './focus-remap';
import { isCopyMime, copyMime } from '@shared/picture-formats';
import { defaultAssetName } from '@shared/asset-name';
import { projectFontFamilies, renameFontFamily, isValidFontAsset } from '@shared/fonts';
import { isDocumentMime, documentFormat } from '@shared/document-files';
import { isVideoMime, videoFormat } from '@shared/video-files';
import { videoAssetId } from '@shared/video';
import { isAudioMime, audioFormat } from '@shared/audio-files';
import { audioAssetId } from '@shared/audio';
import { imageUses, chosenUses } from './image-uses';
import { fail } from './tree';
import { clone } from './install';
import { isSvgIconAsset, assetIconValue } from '@shared/asset-icons';
import type { ApplyContext, OpResult } from './apply-types';
import { batchAssetUsages, collectionEntries, collectionImageValues, entryBodyImages, entryFeaturedImages, entrySharingImage, isAudioFile, isDocumentFile, isDocumentLink, isVideoFile, oneLine, own, removeUsedFontFace, walkValues } from './apply-helpers';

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
  if (!isCopyMime(source.mime) || !(source.width > 0) || !(source.height > 0)) fail(`${name} can't be cropped or turned: only a JPEG, PNG, WebP or AVIF picture of a known size can.`);
  // The edited picture is written in its source's format, under a name that says so.
  if (op.mime !== source.mime || copyMime(op.file) !== source.mime) fail(`The edited picture of ${name} must keep the format of the one it was made from.`);
  let edit: AssetEdit | undefined;
  if (op.edit === null) {
    if (!a.edit) fail(`${name} has not been cropped or turned.`);
    if (op.file !== source.file || op.hash !== source.hash || op.bytes !== source.bytes || op.width !== source.width || op.height !== source.height) fail(`${name} can only go back to the picture it was made from.`);
  } else {
    const problem = editProblem(op.edit, source);
    if (problem) fail(problem);
    const settled = settleEdit(op.edit, source) ?? fail(`That leaves ${name} as it was: show it as it was instead.`);
    const shown = settled.crop ?? turnedSize(source, settled.rotate);
    if (op.width !== shown.width || op.height !== shown.height) fail(`The edited picture of ${name} is not the size its crop and turn make.`);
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

export function assetAdd(state: ProjectState, op: Op<'asset.add'>): OpResult {
  if (state.assets.assets[op.asset.id]) fail(`Asset "${op.asset.id}" already exists.`);
  // A document, a video or a recording is a file of its own formats, its name and MIME type agreeing; nothing else may be one.
  const a = op.asset;
  const fits =
    a.kind === 'document'
      ? isDocumentFile(a.file, a.mime) && a.duration === undefined
      : a.kind === 'video'
        ? isVideoFile(a.file, a.mime) && !a.width && !a.height && !a.variants?.length && a.duration === undefined
        : a.kind === 'audio'
          ? isAudioFile(a.file, a.mime) && a.width === undefined && a.height === undefined && !a.variants?.length && !a.font
          : !isDocumentMime(a.mime) && !documentFormat(a.file) && !isVideoMime(a.mime) && !videoFormat(a.file) && !isAudioMime(a.mime) && !audioFormat(a.file) && a.duration === undefined;
  if (!fits) fail(`"${a.name}" is not ${a.kind === 'document' ? 'a document the library takes' : a.kind === 'video' ? 'an MP4 or WebM video' : a.kind === 'audio' ? 'an MP3, M4A, Ogg, Opus or WAV recording' : `an ${a.kind}`}.`);
  // Only a picture's copies are made after it lands, and never beside copies it already has.
  if (op.asset.copiesPending && (op.asset.kind !== 'image' || op.asset.variants?.length)) fail(`"${op.asset.name}" has no copies to wait for.`);
  if (op.asset.fontSource && op.asset.kind !== 'font') fail(`"${op.asset.name}" is not a font.`);
  state.assets.assets[op.asset.id] = clone(op.asset);
  return { assetId: op.asset.id };
}

export function assetUpdate(state: ProjectState, op: Op<'asset.update'>): OpResult {
  const a = own(state.assets.assets, op.assetId) ?? fail(`Asset "${op.assetId}" does not exist.`);
  if (op.name !== undefined) a.name = op.name;
  if (op.description !== undefined) a.description = op.description;
  if (op.altSuggestion !== undefined) a.altSuggestion = op.altSuggestion;
  if (op.fontSource !== undefined) {
    if (a.kind !== 'font') fail(`"${a.name}" is not a font.`);
    a.fontSource = clone(op.fontSource);
  }
  if (op.font !== undefined) {
    if (a.kind !== 'font') fail(`"${a.name}" is not a font.`);
    const from = a.font?.family;
    // The kind of face is the file's own: an update that does not say keeps it (#1490).
    const category = op.font.category ?? a.font?.category;
    a.font = { family: op.font.family, weight: op.font.weight, style: op.font.style, ...(category ? { category } : {}) };
    // Once no file provides the old family name, styles that named it follow the rename.
    if (from && from !== op.font.family && !projectFontFamilies(state).some((f) => f.family.toLowerCase() === from.toLowerCase())) renameFontFamily(state, from, op.font.family);
  }
  return {};
}

export function assetRemove(state: ProjectState, op: Op<'asset.remove'>, ctx: ApplyContext): OpResult {
  const removing = own(state.assets.assets, op.assetId);
  if (!removing) fail(`Asset "${op.assetId}" does not exist.`);
  if (removing!.kind === 'font' && isValidFontAsset(removing!)) {
    removeUsedFontFace(state, op.assetId, removing!, op.fontUses);
    delete state.assets.assets[op.assetId];
    if (ctx.assetUses) ctx.assetUses.counts = undefined;
    return {};
  }
  const uses = batchAssetUsages(state, ctx)[op.assetId] ?? 0;
  const times = `${uses} time${uses === 1 ? '' : 's'}`;
  if (uses && removing!.kind === 'document') fail(`This document is linked ${times}. Point those links somewhere else first, or give the document a new file instead.`);
  if (uses && removing!.kind === 'video') fail(`This video is used ${times}. Choose another video for those places first, or give the video a new file instead.`);
  if (uses && removing!.kind === 'audio') fail(`This recording is used ${times}. Choose another recording for those players first, or give the recording a new file instead.`);
  if (uses) fail(`This ${removing!.kind === 'font' ? 'font' : 'image'} is used ${times}. Replace or remove those uses first.`);
  delete state.assets.assets[op.assetId];
  // Fonts are counted by family, from the records themselves: count again once one has gone.
  if (removing!.kind === 'font' && ctx.assetUses) ctx.assetUses.counts = undefined;
  return {};
}

export function assetReplace(state: ProjectState, op: Op<'asset.replace'>): OpResult {
  if (!own(state.assets.assets, op.assetId) || !own(state.assets.assets, op.withAssetId)) fail('Both assets must exist.');
  const kind = state.assets.assets[op.assetId].kind;
  if (kind === 'document') {
    if (state.assets.assets[op.withAssetId].kind !== 'document') fail('Only a document can replace a document.');
    if (op.uses) fail('A document is replaced in every place it is linked from.');
    // Every link to the document goes to the other one instead.
    walkValues(state, (v) => {
      if (isDocumentLink(v) && v.target === op.assetId) v.target = op.withAssetId;
    });
    return {};
  }
  if (kind === 'video') {
    if (state.assets.assets[op.withAssetId].kind !== 'video') fail('Only a video can replace a video.');
    if (op.uses) fail('A video is replaced in every place it plays.');
    // Every place that plays the video plays the other one instead, and every link that downloads it (#3876) downloads that.
    walkValues(state, (v) => {
      if (videoAssetId(v) === op.assetId) (v as { assetId: string }).assetId = op.withAssetId;
      else if (isDocumentLink(v) && v.target === op.assetId) v.target = op.withAssetId;
    });
    return {};
  }
  if (kind === 'audio') {
    if (state.assets.assets[op.withAssetId].kind !== 'audio') fail('Only a recording can replace a recording.');
    if (op.uses) fail('A recording is replaced in every player that plays it.');
    // Every player of the recording plays the other one instead (only an audio value, { assetId } alone, names one), and
    // every link that downloads it (#3876) downloads that.
    walkValues(state, (v) => {
      if (audioAssetId(v) === op.assetId) (v as { assetId: string }).assetId = op.withAssetId;
      else if (isDocumentLink(v) && v.target === op.assetId) v.target = op.withAssetId;
    });
    return {};
  }
  if (kind !== 'image' || state.assets.assets[op.withAssetId].kind !== 'image') fail('Only an image can replace an image.');
  // Every use, or only the ones chosen: all of those must still show the image, or nothing is replaced.
  let uses = imageUses(state, op.assetId);
  if (op.uses) {
    const chosen = chosenUses(uses, op.uses);
    if ('error' in chosen) fail(`${chosen.error} Nothing was replaced: choose the places again.`);
    uses = chosen.uses;
  }
  // An icon is drawn from an SVG (#2112): a picture that is none can't take its place there, so nothing is replaced.
  const icons = uses.filter((u) => u.icon).length;
  if (icons && !isSvgIconAsset(state.assets.assets[op.withAssetId]))
    fail(`"${state.assets.assets[op.assetId].name}" is used as an icon ${icons === 1 ? 'once' : `${icons} times`}, and "${state.assets.assets[op.withAssetId].name}" is not an SVG, so it can't be an icon. Replace it with an SVG, or choose only the places that show it as a picture.`);
  if (op.assetId === op.withAssetId) return { altReview: [] };
  // A use that still has the old image's suggested description takes the new one's; a decorative use stays as it
  // is; a description of the use's own is kept, for the author to check against the new picture. A copy of the
  // same picture (`keepAlt`) leaves every description as it is.
  const was = state.assets.assets[op.assetId].altSuggestion?.trim() ?? '';
  const now = state.assets.assets[op.withAssetId].altSuggestion?.trim() ?? '';
  const altReview: AltReview[] = [];
  for (const u of uses) {
    const t = u.target;
    // An icon names its SVG and describes nothing of it: only the name changes.
    if (u.icon) {
      (u.icon.in as Record<string | number, unknown>)[u.icon.key] = assetIconValue(op.withAssetId);
      continue;
    }
    // A picture behind an element's content describes nothing: only the image changes, never a description, and
    // its size, focus and scrim stay as they are.
    if (u.background && u.value) {
      // A value of its own at that rule: another rule holding the same object (a copy made by detaching) keeps its picture.
      const next = { ...(u.value as unknown as Record<string, unknown>), assetId: op.withAssetId };
      if (u.holder) u.holder.backgroundImage = next;
      else u.value.assetId = op.withAssetId;
      continue;
    }
    if (!u.value) {
      if (t?.kind === 'pageSharing') state.pages[t.pageId].seo.socialImage = op.withAssetId;
      else if (t?.kind === 'site') {
        if (t.field === 'logo') state.site.identity = { ...state.site.identity, logo: op.withAssetId };
        else state.site[t.field] = op.withAssetId;
      }
      continue;
    }
    const v = u.value;
    v.assetId = op.withAssetId;
    if (op.keepAlt || v.decorative) continue;
    const alt = typeof v.alt === 'string' ? v.alt.trim() : '';
    if (alt === was) v.alt = now;
    // A use left with no description at all is listed too, however it came to have none.
    if (!(alt === was ? now : alt)) altReview.push({ ...u.place, reason: 'missing', alt: typeof v.alt === 'string' ? v.alt : '' });
    else if (alt !== was && alt !== now) altReview.push({ ...u.place, reason: 'custom', alt: v.alt });
  }
  // Collections' uses have no place a replacement can name yet, so they change only with every other use: each
  // entry's featured image and the pictures in its text, their picture fields' defaults, each entry's value and
  // each photo of its galleries.
  // A description that was the old image's suggestion follows the new one, as above. A picture in a post's text is
  // listed for the author to check as a page's is (#1862), and so are an entry's featured image and the pictures of
  // its picture fields, galleries and lists (#3115); a field's default, in no one entry, is not.
  if (!op.uses) {
    // An entry's description of its featured image is always its own words, never a copy of a suggestion, so it
    // is kept for the author to check, as a picture field's own is; without one, the new image's suggestion shows,
    // and with no suggestion either it has none (#3115).
    for (const { entry: e, place } of entryFeaturedImages(state, op.assetId)) {
      e.featuredImage = op.withAssetId;
      if (op.keepAlt || e.featuredImageDecorative === true) continue;
      // Kept on one line, as the entry stores it: compared that way.
      const left = typeof e.featuredImageAlt === 'string' ? e.featuredImageAlt : '';
      if (!left.trim()) {
        if (!now) altReview.push({ ...place, reason: 'missing', alt: left });
      } else if (oneLine(left) !== oneLine(now)) altReview.push({ ...place, reason: 'custom', alt: left });
    }
    for (const e of collectionEntries(state)) if (entrySharingImage(e) === op.assetId) e.seo!.socialImage = op.withAssetId;
    // A picture field's value left with no words of its own shows the new image's suggestion, as the featured image
    // does: listed as having none only when there is none to show (#3115).
    for (const { value: v, place } of collectionImageValues(state, op.assetId)) {
      v.assetId = op.withAssetId;
      if (op.keepAlt || v.decorative) continue;
      const alt = typeof v.alt === 'string' ? v.alt.trim() : '';
      if (alt === was) v.alt = now;
      if (!place) continue;
      const left = typeof v.alt === 'string' ? v.alt : '';
      if (!left.trim()) {
        if (!now) altReview.push({ ...place, reason: 'missing', alt: left });
      } else if (alt !== was && alt !== now) altReview.push({ ...place, reason: 'custom', alt: left });
    }
    // A picture in an article keeps its description on one line, as it stores it: compared and written that way.
    const line = oneLine;
    for (const { value: v, place } of entryBodyImages(state, op.assetId)) {
      v.assetId = op.withAssetId;
      if (op.keepAlt || v.decorative) continue;
      const alt = line(typeof v.alt === 'string' ? v.alt : '');
      if (alt === line(was)) v.alt = line(now);
      const left = typeof v.alt === 'string' ? v.alt : '';
      if (!line(left)) altReview.push({ ...place, reason: 'missing', alt: left });
      else if (alt !== line(was) && alt !== line(now)) altReview.push({ ...place, reason: 'custom', alt: left });
    }
  }
  return { altReview };
}

export function assetRelink(state: ProjectState, op: Op<'asset.relink'>): OpResult {
  const a = own(state.assets.assets, op.assetId) ?? fail(`Asset "${op.assetId}" does not exist.`);
  if (a.kind === 'document') {
    // A document's new file is any document the library takes; it has no picture details.
    if (!isDocumentFile(op.file, op.mime) || op.width !== undefined || op.height !== undefined || op.variants?.length || op.duration !== undefined) fail(`The new file for "${a.name}" is not a document the library takes.`);
  } else if (a.kind === 'video') {
    // A video's new file is any video the library takes, MP4 or WebM; it has no picture details.
    if (!isVideoFile(op.file, op.mime) || op.width !== undefined || op.height !== undefined || op.variants?.length || op.duration !== undefined) fail(`The new file for "${a.name}" is not an MP4 or WebM video.`);
  } else if (a.kind === 'audio') {
    // A recording's new file is any recording the library takes; it has no picture details.
    if (!isAudioFile(op.file, op.mime) || op.width !== undefined || op.height !== undefined || op.variants?.length) fail(`The new file for "${a.name}" is not an MP3, M4A, Ogg, Opus or WAV recording.`);
  } else if (op.duration !== undefined) fail(`"${a.name}" is not a recording.`);
  else if (a.kind !== 'image' || !op.mime.startsWith('image/') || documentFormat(op.file) || videoFormat(op.file) || audioFormat(op.file)) fail(`"${a.name}" is not an image.`);
  // An SVG shown as an icon (#2112) keeps being one: its new file must be an SVG too.
  if (a.kind === 'image' && !isSvgIconAsset({ kind: 'image', mime: op.mime, file: op.file })) {
    const icons = imageUses(state, op.assetId).filter((u) => u.icon).length;
    if (icons) fail(`"${a.name}" is used as an icon ${icons === 1 ? 'once' : `${icons} times`}, and only an SVG can be an icon. Choose an SVG file for it, or replace those icons first.`);
  }
  // A name still the one the old file gave follows the new file (#2261); one the author chose stays.
  const namedForFile = a.name === defaultAssetName(a);
  a.file = op.file;
  a.mime = op.mime;
  a.bytes = op.bytes;
  a.hash = op.hash;
  // Details the new file does not have are dropped, never left over from the old one: copies still being made of the
  // old file are no longer this image's, and a crop and turn (#1932) was made of another picture.
  for (const k of ['width', 'height', 'variants', 'copiesPending', 'originalName', 'edit', 'duration'] as const) delete a[k];
  if (op.width !== undefined) a.width = op.width;
  if (op.height !== undefined) a.height = op.height;
  if (op.variants?.length) a.variants = clone(op.variants);
  if (op.originalName) a.originalName = op.originalName;
  if (op.duration !== undefined) a.duration = op.duration;
  if (namedForFile) a.name = defaultAssetName(a);
  if (a.kind !== 'image') return {};
  // Another picture now shows wherever the image is used, so its suggested alt text, written for the old one, goes.
  // Every description a use carries over is listed for the author to check against the new picture (one with none
  // too), as a replacement lists them; a decorative use and a background describe nothing. The uses in collection
  // entries are listed too, but a picture field's default, in no one entry.
  delete a.altSuggestion;
  const altReview: AltReview[] = [];
  for (const u of imageUses(state, op.assetId)) {
    const v = u.value;
    if (!u.place || !v || u.background || v.decorative) continue;
    const alt = typeof v.alt === 'string' ? v.alt : '';
    altReview.push({ ...u.place, reason: alt.trim() ? 'custom' : 'missing', alt });
  }
  // An entry's featured image and its picture fields' values (#3115): words of their own are carried over, and one
  // with none has none to show now, the suggestion having gone.
  for (const { entry: e, place } of entryFeaturedImages(state, op.assetId)) {
    if (e.featuredImageDecorative === true) continue;
    const alt = typeof e.featuredImageAlt === 'string' ? e.featuredImageAlt : '';
    altReview.push({ ...place, reason: alt.trim() ? 'custom' : 'missing', alt });
  }
  for (const { value: v, place } of collectionImageValues(state, op.assetId)) {
    if (!place || v.decorative) continue;
    const alt = typeof v.alt === 'string' ? v.alt : '';
    altReview.push({ ...place, reason: alt.trim() ? 'custom' : 'missing', alt });
  }
  for (const { value: v, place } of entryBodyImages(state, op.assetId)) {
    if (v.decorative) continue;
    const alt = typeof v.alt === 'string' ? v.alt : '';
    altReview.push({ ...place, reason: alt.trim() ? 'custom' : 'missing', alt });
  }
  return { altReview };
}
