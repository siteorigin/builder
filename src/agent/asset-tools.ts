/**
 * The library's files as the assistant sees them: search_assets, import_remote_image and the pictures of a question.
 */
import type { z } from 'zod';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { ChatImageRef } from '@shared/api';
import { assetIconValue, isSvgIconAsset } from '@shared/asset-icons';
import { altUnchecked } from '@shared/asset-alt';
import { groupsOf } from '@shared/asset-groups';
import { assetUsages } from '@pipeline/apply';
import { documentTypeLabel } from '@shared/document-files';
import { videoTypeLabel } from '@shared/video-files';
import { audioTypeLabel } from '@shared/audio-files';
import { MAX_RESULT_CHARS, toolError, type ResultOutcome, type ToolOutcome } from './result';
import type { TOOL_ARGS } from './tool-args';
import type { ToolHost } from './tool-host';

/** A record of the project's library filed under `assetId`, of one of `kinds`: null for an unknown ID or another kind. */
function libraryRecord(state: ProjectState, assetId: unknown, kinds: readonly AssetRecord['kind'][]): AssetRecord | null {
  if (typeof assetId !== 'string' || !Object.hasOwn(state.assets.assets, assetId)) return null;
  const a = state.assets.assets[assetId];
  // A record filed under another ID (a hand-edited library) is not that asset.
  return a && kinds.includes(a.kind) && a.id === assetId ? a : null;
}

/** What a message can attach and search_assets lists: a library image, a downloadable document or an uploaded font file (#2021). */
export const libraryAttachment = (state: ProjectState, assetId: unknown): AssetRecord | null =>
  libraryRecord(state, assetId, ['image', 'document', 'font']);

/** What search_assets lists: whatever a message can attach, and the library's videos (#1899), which play in a video property. */
const librarySearchable = (state: ProjectState, assetId: unknown): AssetRecord | null =>
  libraryRecord(state, assetId, ['image', 'document', 'font', 'video', 'audio']);

/** An image in the project's library, or null for an unknown ID, a font or a document. */
export function libraryImage(state: ProjectState, assetId: unknown): AssetRecord | null {
  return libraryRecord(state, assetId, ['image']);
}

/** What a document is ("PDF", "Excel spreadsheet"), as the AI and the composer name it. */
const documentLabel = (a: AssetRecord) => documentTypeLabel(a.mime, typeof a.originalName === 'string' ? a.originalName : a.file);

/**
 * What the AI is told about a library asset: its kind, identity and text, never its pixels, file or location data. A
 * document says what it is and the name of the file it was added from, which is what a download is saved as.
 */
export function assetSummary(a: AssetRecord) {
  const originalName = typeof a.originalName === 'string' ? { originalName: a.originalName } : {};
  if (a.kind === 'document')
    return {
      kind: 'document' as const,
      assetId: a.id,
      name: a.name,
      ...originalName,
      format: documentLabel(a),
      description: a.description
    };
  // A video plays where a video property chooses it: its format and the file it came from tell videos apart.
  if (a.kind === 'video')
    return {
      kind: 'video' as const,
      assetId: a.id,
      name: a.name,
      ...originalName,
      format: videoTypeLabel(a.mime, a.file),
      description: a.description
    };
  // A recording (#1945) plays in an audio property: what it is and how long it plays, in seconds.
  if (a.kind === 'audio')
    return {
      kind: 'audio' as const,
      assetId: a.id,
      name: a.name,
      ...originalName,
      format: audioTypeLabel(a.mime, a.file),
      ...(typeof a.duration === 'number' ? { seconds: Math.round(a.duration) } : {}),
      description: a.description
    };
  // A font file is one face of a family: the family name is what a font token or style names.
  if (a.kind === 'font')
    return {
      kind: 'font' as const,
      assetId: a.id,
      name: a.name,
      ...originalName,
      family: a.font?.family,
      weight: a.font?.weight,
      style: a.font?.style,
      description: a.description
    };
  // An SVG fit to be an icon (#2112) says the value an icon takes for it, so none is ever made up.
  const icon = isSvgIconAsset(a) ? { iconValue: assetIconValue(a.id) } : {};
  return {
    kind: 'image' as const,
    assetId: a.id,
    name: a.name,
    ...originalName,
    width: a.width,
    height: a.height,
    ...icon,
    description: a.description,
    altSuggestion: a.altSuggestion,
    // Words AI wrote that the author has not checked yet (#4263): the author's to confirm in Assets.
    ...(altUnchecked(a) ? { altSuggestionUnchecked: true as const } : {}),
    // The author's groups it is in (#4223).
    ...(groupsOf(a).length ? { groups: groupsOf(a) } : {})
  };
}

/** How a conversation names an image or a document: an empty name still reads as something. */
export const imageRef = (a: AssetRecord): ChatImageRef => {
  const name = typeof a.name === 'string' && a.name.trim();
  if (a.kind === 'font')
    return { assetId: a.id, name: name || 'Untitled font', kind: 'font', ...(a.font?.family ? { format: a.font.family } : {}) };
  return a.kind === 'document'
    ? { assetId: a.id, name: name || 'Untitled document', kind: 'document', format: documentLabel(a) }
    : { assetId: a.id, name: name || 'Untitled image' };
};

/** What the AI hears when the user picks an offered image, live and when the conversation is replayed. */
export const imageAnswer = (img: ChatImageRef) => `I chose the image "${img.name}" (assetId: ${img.assetId}).`;

/**
 * What the AI hears, live, when the user answers with an image of their own (#1968): what an offered one says, and what
 * it needs to use it, since it may have been added just now, after the request read the library.
 */
export const ownImageAnswer = (a: AssetRecord) => {
  const size = a.width && a.height ? ` It is ${a.width}×${a.height} pixels.` : '';
  const alt =
    typeof a.altSuggestion === 'string' && a.altSuggestion.trim()
      ? ` Suggested alt text${altUnchecked(a) ? ', written by AI and not checked yet' : ''}: "${a.altSuggestion.trim()}".`
      : '';
  return `${imageAnswer(imageRef(a))} It is my own, not one you offered.${size}${alt}`;
};

/** A library image or document as it is listed for the AI among choices or attachments. */
export const imageLabel = (img: ChatImageRef) =>
  img.kind === 'document'
    ? `document "${img.name}" (${img.format || 'Document'}, assetId: ${img.assetId})`
    : img.kind === 'font'
      ? `font file "${img.name}" (${img.format ? `family "${img.format}", ` : ''}assetId: ${img.assetId})`
      : `image "${img.name}" (assetId: ${img.assetId})`;

type AssetSummary = ReturnType<typeof assetSummary> & { uses: number };

/**
 * Assets found by search_assets, cut when they must be to fit one result, so every one listed keeps what tells it
 * apart (its kind, ID, name, file name, and an image's size or a document's format): descriptions and alt suggestions
 * are shortened first, then left out, and only then are assets left off the end (`omitted` says how many).
 */
function fitAssets(list: AssetSummary[]): { assets: AssetSummary[]; omitted: number } {
  const room = MAX_RESULT_CHARS - 1000;
  const fits = (l: unknown[]) => JSON.stringify(l).length <= room;
  if (fits(list)) return { assets: list, omitted: 0 };
  const cut = (t: string | undefined) => (t && t.length > 80 ? `${t.slice(0, 80)}…` : t);
  const short = list.map((x): AssetSummary =>
    x.kind === 'document' || x.kind === 'font' || x.kind === 'video' || x.kind === 'audio'
      ? { ...x, description: cut(x.description) }
      : { ...x, description: cut(x.description), altSuggestion: cut(x.altSuggestion) }
  );
  if (fits(short)) return { assets: short, omitted: 0 };
  const bare = list.map((x): AssetSummary => ({
    ...x,
    description: undefined,
    ...(x.kind === 'image' ? { altSuggestion: undefined } : {})
  }));
  let n = bare.length;
  while (n > 0 && !fits(bare.slice(0, n))) n--;
  return { assets: bare.slice(0, n), omitted: bare.length - n };
}

/** What search_assets says beside images whose descriptions it had to shorten or leave out. */
const SHORTENED_ASSETS =
  ' Descriptions and alt suggestions were shortened or left out to fit every asset: search with narrower words, or a lower limit, to see them whole.';

/** search_assets: the library’s files matching the words, with how to use each kind found. */
export function searchAssets(a: z.infer<(typeof TOOL_ARGS)['search_assets']>, state: ProjectState): ToolOutcome | ResultOutcome {
  const q = (a.query ?? '').toLowerCase();
  // Fonts are listed with their family: a font file is never placed as content, a token or style names its family
  // (read_project projectFonts). Words match a document by its format too ("pdf", "spreadsheet"), a font by its
  // family, and anything by the name of the file it was added from.
  const usage = assetUsages(state);
  const matched = Object.values(state.assets.assets)
    .filter((x) => !!x && librarySearchable(state, x.id) === x)
    .map((x): AssetSummary => ({ ...assetSummary(x), uses: usage[x.id] ?? 0 }))
    .filter((x) => !a.unusedOnly || x.uses === 0)
    .filter(
      (x) =>
        !q ||
        [
          x.name,
          x.originalName,
          x.description,
          x.kind === 'document' || x.kind === 'video' || x.kind === 'audio' ? x.format : x.kind === 'font' ? x.family : x.altSuggestion,
          x.kind === 'image' && x.iconValue ? 'svg icon' : '',
          x.kind === 'image' && x.groups ? x.groups.join(' ') : ''
        ]
          .map((t) => (typeof t === 'string' ? t : ''))
          .join(' ')
          .toLowerCase()
          .includes(q)
    );
  // Font files go after the images and documents, so a library of many faces never crowds them out of a search.
  matched.sort((x, y) => Number(x.kind === 'font') - Number(y.kind === 'font'));
  const list = matched.slice(0, a.limit ?? 20);
  const beyond = matched.length - list.length;
  const { assets, omitted } = fitAssets(list);
  const documents = list.some((x) => x.kind === 'document')
    ? ' A document is a file visitors download: link a button, a menu item or another link field to it with { type: "document", target: assetId } (written as text: "document:<assetId>"; "document:<assetId>?open", or open: true, opens it in the browser instead of downloading it). Text links cannot go to a document.'
    : '';
  const videos = list.some((x) => x.kind === 'video')
    ? ' A video is an MP4 or WebM file the site plays: set a video property (the url of a Video section or a Compact video) to its assetId. It is never an image or an attachment.'
    : '';
  const recordings = list.some((x) => x.kind === 'audio')
    ? ' A recording (kind audio) plays in an audio property, such as an Audio player section’s: set it to { "assetId": assetId, "url": "" }. Nothing else can show it.'
    : '';
  const icons = list.some((x) => x.kind === 'image' && x.iconValue)
    ? ' An SVG with an iconValue can be an icon too: set an icon property, an icon field or a button\'s icon to that iconValue exactly ("asset:<assetId>"). It is drawn in the color of the text around it.'
    : '';
  const fonts = list.some((x) => x.kind === 'font')
    ? ' A font is a file of a family (weight and style): use it by its family name in a font token or style (update_site_brand, or token.set on font.body / font.display), never by assetId.'
    : '';
  const left = omitted ? ` ${omitted} more matched but did not fit: search with narrower words, or a lower limit.` : '';
  const past = beyond ? ` ${beyond} more matched beyond the limit: raise it (up to 50) or search with narrower words.` : '';
  return {
    ok: true,
    content: {
      assets,
      note: `Image contents are not available; rely on names and descriptions. A description is a private note: never use it as alt text.${documents}${videos}${recordings}${icons}${fonts}${assets !== list && !omitted ? SHORTENED_ASSETS : ''}${left}${past}`
    }
  };
}

/** import_remote_image: an image from the web, added to the library. */
export async function importRemoteImage(
  a: z.infer<(typeof TOOL_ARGS)['import_remote_image']>,
  host: ToolHost,
  callId: string
): Promise<ToolOutcome | ResultOutcome> {
  if (!host.importImage)
    return toolError('SCOPE_MISMATCH', 'Images cannot be imported from this request. The author can add them in Assets.', {
      recoverable: false
    });
  const fileName = a.filename?.trim();
  const alt = a.alt?.trim();
  const r = await host.importImage({ url: a.url.trim(), ...(fileName ? { fileName } : {}), ...(alt ? { alt } : {}) }, callId);
  if (!r.ok) return { ok: false, content: { revision: r.revision, error: r.error } };
  const { kind: _kind, description: _private, ...said } = assetSummary(r.asset) as Extract<AssetSummary, { kind: 'image' }>;
  return {
    ok: true,
    ...(r.existing ? {} : { mutated: true, ops: r.ops }),
    content: {
      ok: true,
      revision: r.revision,
      ...said,
      width: r.asset.width ?? null,
      height: r.asset.height ?? null,
      file: r.asset.file,
      mime: r.asset.mime,
      ...(r.existing ? { existing: true } : {})
    }
  };
}
