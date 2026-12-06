/**
 * Text files attached to the AI Chat composer as source copy (#1925), dropped on it or chosen from its attach menu.
 * Each is read once, here (a dropped one, no further than one byte past the limit) or by main (a chosen one), checked
 * to be UTF-8 text no larger than a file can be, and kept whole with the unsent message of the conversation it was
 * attached to, wherever that message moves while it is read. It is never imported into Assets.
 */
import { decodeTextFile, isTextFileName, MAX_TEXT_FILE_BYTES, MAX_TEXT_FILES } from '@shared/chat-text-files';
import { getState, setState, toast } from '../store';
import { forDraft } from './chat-drop';
import { attachTextFiles } from './chatDrafts';

export type ReadTextFiles = { files: Array<{ name: string; text: string }>; refused: string[] };

/** As much of a dropped file (a DOM File) as is read of it. */
export interface DroppedFile {
  name: string;
  size: number;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

/** A drop's text files, attached as source copy, and the rest, imported into Assets as images or documents. */
export function splitDrop<F extends { name: string }>(files: readonly F[]): { texts: F[]; others: F[] } {
  return { texts: files.filter((f) => isTextFileName(f.name)), others: files.filter((f) => !isTextFileName(f.name)) };
}

/**
 * Dropped files read as text: those that can be attached, and why each other one can't be. No more are read than a
 * message carries, and one that can't be read is said by name, the rest still read.
 */
export async function readDroppedTextFiles(files: readonly DroppedFile[]): Promise<ReadTextFiles> {
  const out: ReadTextFiles = { files: [], refused: [] };
  for (const f of files) {
    if (out.files.length >= MAX_TEXT_FILES) {
      out.refused.push(`“${f.name}” wasn’t attached: a message carries at most ${MAX_TEXT_FILES} text files.`);
      continue;
    }
    try {
      // One too large is refused before anything of it is read.
      const bytes =
        f.size > MAX_TEXT_FILE_BYTES ? new Uint8Array() : new Uint8Array(await f.slice(0, MAX_TEXT_FILE_BYTES + 1).arrayBuffer());
      const r = decodeTextFile(f.name, bytes, Math.max(f.size, bytes.byteLength));
      if ('error' in r) out.refused.push(r.error);
      else out.files.push({ name: f.name, text: r.text });
    } catch (e) {
      out.refused.push(`“${f.name}” couldn’t be read: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

/**
 * Attach what `reading` reads (null: nothing was chosen) to the unsent message of `conversationId`, or of the
 * conversation it has moved to since. Nothing is attached when the project was closed or opened again meanwhile, or
 * the message was discarded. Says why any file was not attached. Returns how many were, and where.
 */
export async function attachTextFilesToChat(
  reading: () => Promise<ReadTextFiles | null>,
  conversationId: string
): Promise<{ added: number; to: string | null }> {
  const opening = getState().snapshot?.workspaceKey;
  return forDraft(conversationId, async (target) => {
    const read = await reading().catch((e: unknown): ReadTextFiles => ({
      files: [],
      refused: [`The files couldn’t be read: ${e instanceof Error ? e.message : String(e)}`]
    }));
    if (!read || !opening || getState().snapshot?.workspaceKey !== opening) return { added: 0, to: target() };
    const to = target();
    if (!to) {
      if (read.files.length) toast('The message the files were for has gone, so they were not attached.', 'info');
      return { added: 0, to };
    }
    const done = attachTextFiles(getState().chatTextFiles, to, read.files);
    if (done.files !== getState().chatTextFiles) setState({ chatTextFiles: done.files });
    const said = [...read.refused, ...done.notes].join(' ');
    if (said) toast(said, done.added.length ? 'info' : 'error');
    return { added: done.added.length, to };
  });
}
