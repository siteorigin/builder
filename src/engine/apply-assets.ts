/** Asset operations (`asset.*`). */
import type { AssetRecord, ProjectState, AltReview } from '@shared/types';
import type { Op } from '@shared/ops';
import { defaultAssetName } from '@shared/asset-name';
import { altUnchecked, libraryAlt } from '@shared/asset-alt';
import { cleanGroupName, groupKey, groupNameProblem, GROUP_NAME_LIMIT, GROUPS_PER_IMAGE } from '@shared/asset-groups';
import { isBackgroundImageValue, replaceBackgroundAsset } from '@shared/background-image';
import { carryFontDisplay, projectFontFamilies, renameFontFamily, isValidFontAsset } from '@shared/fonts';
import { installedFonts } from '@catalogue/fonts';
import { isDocumentMime, documentFormat } from '@shared/document-files';
import { isVideoMime, videoFormat } from '@shared/video-files';
import { videoAssetId } from '@shared/video';
import { isAudioMime, audioFormat } from '@shared/audio-files';
import { audioAssetId } from '@shared/audio';
import { mediaUsesPhrase } from '@shared/media-uses';
import { imageUses, chosenUses } from './image-uses';
import { besideNamePlace } from './alt-review';
import { setAuthorAvatar } from './apply-authors';
import { fail } from './tree';
import { clone } from './install';
import { isSvgIconAsset, assetIconValue } from '@shared/asset-icons';
import { editProblem, sameEdit, settleEdit, turnedSize } from '@shared/image-edit';
import { copyMime, isCopyMime } from '@shared/picture-formats';
import type { ApplyContext, OpResult } from './apply-types';
import { MAX_SAMPLE_ALT, shopSampleImages } from '@shared/shop-samples';
import {
  batchAssetUsages,
  mediaUses,
  collectionEntries,
  collectionImageValues,
  entryBodyImages,
  entryFeaturedImages,
  entrySharingImage,
  isAudioFile,
  isDocumentFile,
  isDocumentLink,
  isVideoFile,
  oneLine,
  own,
  removeUsedFontFace,
  walkValues,
  documentRedirects
} from './apply-helpers';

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
          : !isDocumentMime(a.mime) &&
            !documentFormat(a.file) &&
            !isVideoMime(a.mime) &&
            !videoFormat(a.file) &&
            !isAudioMime(a.mime) &&
            !audioFormat(a.file) &&
            a.duration === undefined;
  if (!fits)
    fail(
      `"${a.name}" is not ${a.kind === 'document' ? 'a document the library takes' : a.kind === 'video' ? 'an MP4 or WebM video' : a.kind === 'audio' ? 'an MP3, M4A, Ogg, Opus or WAV recording' : `an ${a.kind}`}.`
    );
  // Only a picture's copies are made after it lands, and never beside copies it already has.
  if (op.asset.copiesPending && (op.asset.kind !== 'image' || op.asset.variants?.length))
    fail(`"${op.asset.name}" has no copies to wait for.`);
  if (op.asset.animated && op.asset.kind !== 'image') fail(`"${op.asset.name}" is not an image.`);
  if (op.asset.fontSource && op.asset.kind !== 'font') fail(`"${op.asset.name}" is not a font.`);
  if ((op.asset.sampleLicense || op.asset.stockSource) && op.asset.kind !== 'image') fail(`"${op.asset.name}" is not a picture.`);
  // Only words a picture has can be AI's and unchecked (#4263).
  if (op.asset.altSuggestionUnchecked && !uncheckable(op.asset.kind, op.asset.altSuggestion))
    fail(`"${op.asset.name}" has no suggested alt text to check.`);
  // Only a picture with no words of its own waits for them (#4269).
  if (op.asset.altPending && (op.asset.kind !== 'image' || !!op.asset.altSuggestion?.trim()))
    fail(`"${op.asset.name}" has no alt text to wait for.`);
  state.assets.assets[op.asset.id] = clone(op.asset);
  return { assetId: op.asset.id };
}

/** Whether suggested alt text of `kind` can be marked as AI's and unchecked: a picture's words, never none. */
const uncheckable = (kind: AssetRecord['kind'], words: string | undefined) => kind === 'image' && !!words?.trim();

export function assetUpdate(state: ProjectState, op: Op<'asset.update'>): OpResult {
  const a = own(state.assets.assets, op.assetId) ?? fail(`Asset "${op.assetId}" does not exist.`);
  // AI's unchecked words are marked as they are written, never on words already there (#4263).
  if (op.altSuggestionUnchecked === true && !uncheckable(a.kind, op.altSuggestion))
    fail(`Unchecked suggested alt text for "${a.name}" needs its words.`);
  if (op.name !== undefined) a.name = op.name;
  if (op.description !== undefined) a.description = op.description;
  if (op.altSuggestion !== undefined) {
    // Different words are the author's unless the update says AI wrote them; the same words resent check nothing.
    if (op.altSuggestion.trim() !== libraryAlt(a)) delete a.altSuggestionUnchecked;
    a.altSuggestion = op.altSuggestion;
    // Words written, changed or removed while a description was waiting are kept as they are (#4269).
    delete a.altPending;
  }
  // true marks AI's words; false is the author's check of the words as they are; a mark on no words means nothing.
  if (op.altSuggestionUnchecked === true) a.altSuggestionUnchecked = true;
  else if (Object.hasOwn(a, 'altSuggestionUnchecked') && (op.altSuggestionUnchecked === false || !altUnchecked(a)))
    delete a.altSuggestionUnchecked;
  if (op.fontSource !== undefined) {
    if (a.kind !== 'font') fail(`"${a.name}" is not a font.`);
    a.fontSource = clone(op.fontSource);
  }
  if (op.groups !== undefined) setGroups(a, op.groups);
  if (op.font !== undefined) {
    if (a.kind !== 'font') fail(`"${a.name}" is not a font.`);
    const from = a.font?.family;
    // The kind of face is the file's own: an update that does not say keeps it (#1490).
    const category = op.font.category ?? a.font?.category;
    a.font = { family: op.font.family, weight: op.font.weight, style: op.font.style, ...(category ? { category } : {}) };
    // Once no file provides the old family name, styles that named it follow the rename.
    if (from && from !== op.font.family && !projectFontFamilies(state).some((f) => f.family.toLowerCase() === from.toLowerCase())) {
      renameFontFamily(state, from, op.font.family);
      carryFontDisplay(
        state,
        from,
        op.font.family,
        installedFonts(state).map((f) => f.family)
      );
    }
  }
  return {};
}

/** An image's groups (#4223), each a name of its own, kept as cleaned; none leaves no list behind. */
function setGroups(a: AssetRecord, groups: string[]) {
  if (a.kind !== 'image' && groups.length) fail(`"${a.name}" is not an image: only images are put in groups.`);
  if (groups.length > GROUPS_PER_IMAGE) fail(`"${a.name}" can be in at most ${GROUPS_PER_IMAGE} groups.`);
  const kept: string[] = [];
  for (const g of groups) {
    const problem = groupNameProblem(g);
    if (problem) fail(`${problem.replace(/\.$/, '')} ("${oneLine(g).slice(0, GROUP_NAME_LIMIT + 10)}").`);
    if (kept.some((k) => groupKey(k) === groupKey(g))) fail(`"${a.name}" is in the group "${cleanGroupName(g)}" only once.`);
    kept.push(cleanGroupName(g));
  }
  if (kept.length) a.groups = kept;
  else delete a.groups;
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
  if (uses && removing!.kind === 'document') {
    const redirects = documentRedirects(state, op.assetId).length;
    fail(
      redirects
        ? `This document is linked ${times}, counting ${redirects === 1 ? 'a redirect' : `${redirects} redirects`} in Site settings. Point those somewhere else first, or give the document a new file instead.`
        : `This document is linked ${times}. Point those links somewhere else first, or give the document a new file instead.`
    );
  }
  // A recording or a video that is downloaded too says so, as well as where it plays (#5986).
  if (uses && (removing!.kind === 'video' || removing!.kind === 'audio')) {
    const media = mediaUses(state, op.assetId);
    const noun = removing!.kind === 'video' ? 'video' : 'recording';
    if (media.links)
      fail(
        `This ${noun} is used in ${mediaUsesPhrase(media)}. Choose another ${noun} there first, or give the ${noun} a new file instead.`
      );
  }
  if (uses && removing!.kind === 'video')
    fail(`This video is used ${times}. Choose another video for those places first, or give the video a new file instead.`);
  if (uses && removing!.kind === 'audio')
    fail(`This recording is used ${times}. Choose another recording for those players first, or give the recording a new file instead.`);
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
    // So does every redirect to it (#6465).
    if (Array.isArray(state.site.redirects))
      state.site.redirects = state.site.redirects.map((r) => (r?.assetId === op.assetId ? { ...r, assetId: op.withAssetId } : r));
    return {};
  }
  if (kind === 'video') {
    if (state.assets.assets[op.withAssetId].kind !== 'video') fail('Only a video can replace a video.');
    if (op.uses) fail('A video is replaced in every place that plays or downloads it.');
    // Every place that plays the video plays the other one instead, and every link that downloads it (#3876) downloads that.
    walkValues(state, (v) => {
      if (videoAssetId(v) === op.assetId) (v as { assetId: string }).assetId = op.withAssetId;
      else if (isDocumentLink(v) && v.target === op.assetId) v.target = op.withAssetId;
    });
    return {};
  }
  if (kind === 'audio') {
    if (state.assets.assets[op.withAssetId].kind !== 'audio') fail('Only a recording can replace a recording.');
    if (op.uses) fail('A recording is replaced in every place that plays or downloads it.');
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
    fail(
      `"${state.assets.assets[op.assetId].name}" is used as an icon ${icons === 1 ? 'once' : `${icons} times`}, and "${state.assets.assets[op.withAssetId].name}" is not an SVG, so it can't be an icon. Replace it with an SVG, or choose only the places that show it as a picture.`
    );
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
    // each layer's size, focus, repeat and the layers around it stay as they are.
    if (u.background && u.value) {
      // A value of its own at that rule, from the rule as it is now: another rule holding the same object (a copy
      // made by detaching) keeps its picture.
      const now = u.holder?.backgroundImage ?? u.value;
      if (u.holder && isBackgroundImageValue(now)) u.holder.backgroundImage = replaceBackgroundAsset(now, op.assetId, op.withAssetId);
      continue;
    }
    if (!u.value) {
      if (t?.kind === 'pageSharing') state.pages[t.pageId].seo.socialImage = op.withAssetId;
      else if (t?.kind === 'authorAvatar') setAuthorAvatar(state, t.authorId, op.withAssetId);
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
    // A header's logo beside the site name describes nothing (#4081): its description follows, and is not listed.
    if (besideNamePlace(state, u.place)) continue;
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
    // The site's sample shop (#5045) shows the new picture wherever it showed the old one.
    // Its description follows the new image's suggestion where it was the old one's, as a page's does.
    for (const img of shopSampleImages(state.site.shopSamples) as Array<{ assetId: string; alt?: string }>) {
      if (img.assetId !== op.assetId) continue;
      img.assetId = op.withAssetId;
      if (!op.keepAlt && typeof img.alt === 'string' && img.alt.trim() === was) {
        // One too long for the catalogue to keep leaves the picture to take its product's or collection's name.
        if (now && now.length <= MAX_SAMPLE_ALT) img.alt = now;
        else delete img.alt;
      }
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
    if (
      !isDocumentFile(op.file, op.mime) ||
      op.width !== undefined ||
      op.height !== undefined ||
      op.variants?.length ||
      op.duration !== undefined
    )
      fail(`The new file for "${a.name}" is not a document the library takes.`);
  } else if (a.kind === 'video') {
    // A video's new file is any video the library takes, MP4 or WebM; it has no picture details.
    if (
      !isVideoFile(op.file, op.mime) ||
      op.width !== undefined ||
      op.height !== undefined ||
      op.variants?.length ||
      op.duration !== undefined
    )
      fail(`The new file for "${a.name}" is not an MP4 or WebM video.`);
  } else if (a.kind === 'audio') {
    // A recording's new file is any recording the library takes; it has no picture details.
    if (!isAudioFile(op.file, op.mime) || op.width !== undefined || op.height !== undefined || op.variants?.length)
      fail(`The new file for "${a.name}" is not an MP3, M4A, Ogg, Opus or WAV recording.`);
  } else if (op.duration !== undefined) fail(`"${a.name}" is not a recording.`);
  else if (a.kind !== 'image' || !op.mime.startsWith('image/') || documentFormat(op.file) || videoFormat(op.file) || audioFormat(op.file))
    fail(`"${a.name}" is not an image.`);
  if ((op.edit || op.copiesPending || op.animated) && a.kind !== 'image') fail(`"${a.name}" is not an image.`);
  // A crop and turn carried over to the new file (#4640) is held to what asset.edit takes: the new file is its source,
  // and the file details are the picture it makes, in that source's format.
  if (op.edit) {
    const source = op.edit.source;
    const name = a.name.trim() || 'This image';
    if (!isCopyMime(source.mime) || copyMime(source.file) !== source.mime)
      fail(`${name} can't be cropped or turned: only a JPEG, PNG, WebP or AVIF picture can.`);
    if (op.mime !== source.mime || copyMime(op.file) !== source.mime)
      fail(`The edited picture of ${name} must keep the format of the one it was made from.`);
    const problem = editProblem(op.edit, source);
    if (problem) fail(problem);
    const settled = settleEdit(op.edit, source);
    if (!settled || !sameEdit(settled, op.edit)) fail(`The crop and turn carried over to ${name} must be one Crop and rotate makes.`);
    const shown = settled.crop ?? turnedSize(source, settled.rotate);
    if (op.width !== shown.width || op.height !== shown.height)
      fail(`The edited picture of ${name} is not the size its crop and turn make.`);
    if (op.variants?.length) fail(`The copies of the edited picture of ${name} are made once it lands.`);
    if (!Number.isSafeInteger(op.bytes) || op.bytes < 0 || !/^[a-f0-9]{64}$/.test(op.hash))
      fail(`The edited picture of ${name} is not a file the library stored.`);
  }
  // An SVG shown as an icon (#2112) keeps being one: its new file must be an SVG too.
  if (a.kind === 'image' && !isSvgIconAsset({ kind: 'image', mime: op.mime, file: op.file })) {
    const icons = imageUses(state, op.assetId).filter((u) => u.icon).length;
    if (icons)
      fail(
        `"${a.name}" is used as an icon ${icons === 1 ? 'once' : `${icons} times`}, and only an SVG can be an icon. Choose an SVG file for it, or replace those icons first.`
      );
  }
  // A name still the one the old file gave follows the new file (#2261); one the author chose stays.
  const namedForFile = a.name === defaultAssetName(a);
  a.file = op.file;
  a.mime = op.mime;
  a.bytes = op.bytes;
  a.hash = op.hash;
  // Details the new file does not have are dropped, never left over from the old one: copies still being made of the
  // old file are no longer this image's, a crop and turn (#1932) was made of another picture, and a theme's sample
  // licence (#5061) and a stock photo's credit (#5205) were the old picture's, not the new file's.
  for (const k of [
    'width',
    'height',
    'variants',
    'copiesPending',
    'originalName',
    'edit',
    'duration',
    'animated',
    'sampleLicense',
    'stockSource'
  ] as const)
    delete a[k];
  if (op.width !== undefined) a.width = op.width;
  if (op.height !== undefined) a.height = op.height;
  if (op.variants?.length) a.variants = clone(op.variants);
  if (op.originalName) a.originalName = op.originalName;
  if (op.duration !== undefined) a.duration = op.duration;
  if (op.copiesPending) a.copiesPending = true;
  if (op.animated) a.animated = true;
  if (op.edit) {
    const { rotate, crop, source } = op.edit;
    a.edit = { rotate, ...(crop ? { crop: { ...crop } } : {}), source: { ...source } };
  }
  if (namedForFile) a.name = defaultAssetName(a);
  if (a.kind !== 'image') return {};
  // Another picture now shows wherever the image is used, so its suggested alt text, written for the old one, goes.
  // Every description a use carries over is listed for the author to check against the new picture (one with none
  // too), as a replacement lists them; a decorative use and a background describe nothing. The uses in collection
  // entries are listed too, but a picture field's default, in no one entry.
  delete a.altSuggestion;
  delete a.altSuggestionUnchecked;
  const altReview: AltReview[] = [];
  for (const u of imageUses(state, op.assetId)) {
    const v = u.value;
    if (!u.place || !v || u.background || v.decorative || besideNamePlace(state, u.place)) continue;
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
