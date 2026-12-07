/**
 * The canvas screenshots a request attached (#4538), as its run shows them to the model: each read from the project's
 * private chat folder and sent beside the request's words, in order, with what it was taken of in the request's
 * context. Later requests hear only what each showed, never the picture again.
 */
import { promises as fs } from 'node:fs';
import type { ChatMessage } from '@shared/api';
import {
  readScreenshots,
  SCREENSHOT_MAX_BYTES,
  SCREENSHOTS_DIR,
  screenshotFacts,
  screenshotFileName,
  type ChatScreenshot
} from '@shared/chat-screenshots';
import { privateFolder } from './orchestrator-conversations';
import type { ModelImage } from './types';

/** A file larger than this is not one the editor wrote (it keeps them under SCREENSHOT_MAX_BYTES). */
const MAX_FILE_BYTES = 2 * SCREENSHOT_MAX_BYTES;

/** A message's screenshots, as saved with it: readable ones only. */
export const messageScreenshots = (m: Pick<ChatMessage, 'context'> | null | undefined): ChatScreenshot[] =>
  readScreenshots(m?.context?.screenshots);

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
