/**
 * The canvas screenshots a request attached (#4538), as its run shows them to the model: each read from the project's
 * private chat folder and sent beside the request's words, in order, with what it was taken of in the request's
 * context. Later requests hear only what each showed, never the picture again.
 */
import { promises as fs } from 'node:fs';
import type { ChatContext, ChatImageRef, ChatMessage } from '@shared/api';
import {
  MAX_MESSAGE_SCREENSHOTS,
  readScreenshots,
  SCREENSHOT_MAX_BYTES,
  SCREENSHOTS_DIR,
  screenshotFacts,
  screenshotFileName,
  type ChatScreenshot
} from '@shared/chat-screenshots';
import { pinFacts, readSentPins, type SentCommentPin } from '@shared/comment-pins';
import { privateFolder } from './orchestrator-conversations';
import type { ModelImage } from './types';

/** A file larger than this is not one the editor wrote (it keeps them under SCREENSHOT_MAX_BYTES). */
const MAX_FILE_BYTES = 2 * SCREENSHOT_MAX_BYTES;

/** A message's screenshots, as saved with it: readable ones only. */
export const messageScreenshots = (m: Pick<ChatMessage, 'context'> | null | undefined): ChatScreenshot[] =>
  readScreenshots(m?.context?.screenshots, MAX_MESSAGE_SCREENSHOTS);

/** Whether `bytes` start as a file of `mediaType` does. */
function looksLike(bytes: Buffer, mediaType: ChatScreenshot['mediaType']): boolean {
  return mediaType === 'image/png'
    ? bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a
    : bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/**
 * The pictures of `shots` as the model is shown them, in order, read from the project's private folder (`local` joins
 * a path under its `.siteorigin`). One whose file is gone, too large, or not the picture it says is left out, and the
 * request's context says so.
 */
export async function screenshotImages(
  local: (...parts: string[]) => string,
  shots: readonly ChatScreenshot[]
): Promise<{ images: ModelImage[]; shown: Set<string> }> {
  const images: ModelImage[] = [];
  const shown = new Set<string>();
  // Never through a link: a folder that is not this project's own could hold another project's pictures.
  if (!shots.length || !(await privateFolder(local(), '', [...SCREENSHOTS_DIR]))) return { images, shown };
  for (const s of shots) {
    try {
      const path = local(...SCREENSHOTS_DIR, screenshotFileName(s));
      const stat = await fs.lstat(path);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
      const bytes = await fs.readFile(path);
      if (!looksLike(bytes, s.mediaType)) continue;
      images.push({ mediaType: s.mediaType, data: bytes.toString('base64'), width: s.width, height: s.height });
      shown.add(s.id);
    } catch {
      // Gone since it was attached: the context says it is not shown.
    }
  }
  return { images, shown };
}

/**
 * What the request's context says of its screenshots, in the order attached, each with the number of the image beside
 * the request that shows it (one whose picture could not be read has none, and the rest keep their order).
 */
export function screenshotsContext(shots: readonly ChatScreenshot[], shown: ReadonlySet<string>): string[] {
  let image = 0;
  return shots.map((s, i) => screenshotFacts(s, i + 1, shown.has(s.id) ? ++image : 'missing'));
}

/** An earlier request's screenshots as the conversation is replayed: what each showed, never the picture. */
export function replayedScreenshots(m: Pick<ChatMessage, 'context'>): string[] {
  return messageScreenshots(m).map((s, i) => screenshotFacts(s, i + 1, 'earlier'));
}

/** A message's comment pins (#4547), as saved with it: none when it sent none, or they can't be read. */
export const messagePins = (m: Pick<ChatMessage, 'context'> | null | undefined): SentCommentPin[] => readSentPins(m?.context?.pins) ?? [];

/**
 * Whether a request's pins are what a Send of pins makes: an edit of the page it names (no selection), each pin on that
 * page or in its shared header or footer, its images among those the request attached. Its Continue may go on across the
 * whole site, once that was allowed part way through.
 */
export function pinsBelong(pins: readonly SentCommentPin[], context: ChatContext, images: readonly ChatImageRef[]): boolean {
  if (context.mode === 'ask' || (context.scope !== 'page' && context.scope !== 'site') || context.selection) return false;
  // Of the page on the canvas: never a component's design, a post, a template, the SEO view or a task of the AI's.
  if (context.component || context.post || context.template || context.seo || context.listing || context.task || context.rebuild)
    return false;
  const attached = new Set(images.map((i) => i.assetId));
  return pins.every(
    (p) =>
      (p.target.owner.kind === 'shell' || (p.target.owner.kind === 'page' && p.target.owner.id === context.pageId)) &&
      (p.assetIds ?? []).every((id) => attached.has(id))
  );
}

/**
 * What the request's context says of its pins, in number order, each with the number of the image its crop is shown
 * as: the screenshots are shown in order, those whose picture could not be read left out (screenshotsContext).
 */
export function pinsContext(pins: readonly SentCommentPin[], shots: readonly ChatScreenshot[], shown: ReadonlySet<string>): string[] {
  const image = new Map<string, number>();
  let n = 0;
  for (const s of shots) if (shown.has(s.id)) image.set(s.id, ++n);
  return pins.map((p) => pinFacts(p, p.screenshotId === undefined ? null : (image.get(p.screenshotId) ?? 'missing')));
}

/** An earlier request's pins as the conversation is replayed: where each was, never its crop again. */
export function replayedPins(m: Pick<ChatMessage, 'context'>): string[] {
  return messagePins(m).map((p) => pinFacts(p, p.screenshotId === undefined ? null : 'earlier'));
}
