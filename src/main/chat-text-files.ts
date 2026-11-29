/**
 * Text files chosen to attach to an AI Chat message (#1925), read and checked once: only the files the chooser
 * returned, each a regular file read no further than one byte past the limit. Nothing is copied anywhere: the message
 * keeps the text (see shared/chat-text-files).
 */
import { decodeTextFile, fileBaseName, MAX_TEXT_FILE_BYTES, MAX_TEXT_FILES, TEXT_FILE_EXTENSIONS } from '@shared/chat-text-files';
import { openRegularFile, readAtMost } from './regular-file';

export type ChosenTextFiles = { files: Array<{ name: string; text: string }>; refused: string[] };

/** The chooser's filter: the kinds a message can attach. */
export const TEXT_FILE_FILTERS = [{ name: 'Text files', extensions: [...TEXT_FILE_EXTENSIONS] }];

/** Read the files at `paths` as a message attaches them: those that can be, and why each other one can't. */
export async function readChosenTextFiles(paths: readonly string[]): Promise<ChosenTextFiles> {
  const out: ChosenTextFiles = { files: [], refused: [] };
  for (const path of paths) {
    const name = fileBaseName(path);
    if (out.files.length >= MAX_TEXT_FILES) {
      out.refused.push(`“${name}” wasn’t attached: a message carries at most ${MAX_TEXT_FILES} text files.`);
      continue;
    }
    let opened: Awaited<ReturnType<typeof openRegularFile>> | null = null;
    try {
      opened = await openRegularFile(path);
      const { handle, stat } = opened;
      // Too large is said before anything is read. Otherwise as much as the limit allows is read, whatever its stat said,
      // so a file still being written is read whole, or is too large: never cut at the size it had a moment before.
      const bytes = stat.size > MAX_TEXT_FILE_BYTES ? null : await readAtMost(handle, MAX_TEXT_FILE_BYTES, MAX_TEXT_FILE_BYTES);
      const r = decodeTextFile(name, bytes ?? new Uint8Array(), bytes ? bytes.byteLength : Math.max(stat.size, MAX_TEXT_FILE_BYTES + 1));
      if ('error' in r) out.refused.push(r.error);
      else out.files.push({ name, text: r.text });
    } catch (e) {
      out.refused.push(`“${name}” couldn’t be read: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      await opened?.handle.close().catch(() => undefined);
    }
  }
  return out;
}
