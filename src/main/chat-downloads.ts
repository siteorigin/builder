/**
 * Saving a copy of a file the assistant made (#1926) where the author chooses. The file is found by its conversation
 * and ID, never by a path the editor names, and read only when it is the regular file its turn recorded. The chooser
 * offers its name in Documents with its format's extension; nothing is written into the project's own folder.
 */
import { promises as fs } from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { ChatGeneratedFile, GeneratedFileSaveResult } from '@shared/api';
import { downloadFilter, MAX_DOWNLOAD_BYTES } from '@shared/chat-downloads';
import { openRegularFile, readAtMost } from './regular-file';

export const GENERATED_FILE_GONE = 'That file is no longer available. Ask the assistant to make it again.';
export const GENERATED_FILE_CLOSED = 'The project was closed before the file was saved.';

export interface SaveGeneratedFileDeps {
  /** The file as its turn names it, and where its stored copy is: null once its conversation no longer has it. */
  find(): Promise<{ file: ChatGeneratedFile; source: string } | null>;
  /** The save chooser: the path chosen, or null when it was closed. */
  choose(options: {
    title: string;
    defaultPath: string;
    filters: Array<{ name: string; extensions: string[] }>;
    buttonLabel: string;
    properties: string[];
  }): Promise<string | null>;
  /** The folder the chooser starts in. */
  documents: string;
  /** The open project's folder, which a copy never goes into. */
  projectDir: string;
  isInside(dir: string, path: string): boolean;
  /** The project the file was asked for is still open. */
  stillOpen(): boolean;
  /**
   * Write the copy: replacing what is at `path` (a name the chooser confirmed), or with `fresh` only where nothing is.
   * Says whether it was written, whether the project closed before it took its place, or that a file is already there.
   */
  write(path: string, data: Buffer, fresh: boolean): Promise<'written' | 'closed' | 'exists'>;
  /** The copy was saved at `path`, outside the project: it may be revealed. */
  saved?(path: string): void;
}

/** The stored copy's bytes when it is still exactly what its turn made, or null. */
async function readStored(source: string, file: ChatGeneratedFile): Promise<Buffer | null> {
  let opened: Awaited<ReturnType<typeof openRegularFile>> | null = null;
  try {
    opened = await openRegularFile(source);
    if (opened.stat.size !== file.bytes) return null;
    const bytes = await readAtMost(opened.handle, file.bytes, MAX_DOWNLOAD_BYTES);
    return bytes && bytes.byteLength === file.bytes ? bytes : null;
  } catch {
    return null;
  } finally {
    await opened?.handle.close().catch(() => undefined);
  }
}

export async function saveGeneratedFile(d: SaveGeneratedFileDeps): Promise<GeneratedFileSaveResult> {
  const found = await d.find();
  if (!found) return { ok: false, message: GENERATED_FILE_GONE };
  const { file } = found;
  const chosen = await d.choose({
    title: `Save ${file.name}`,
    defaultPath: join(d.documents, file.name),
    filters: [downloadFilter(file.format)],
    buttonLabel: 'Save',
    properties: ['showOverwriteConfirmation', 'createDirectory']
  });
  if (!chosen) return { ok: false };
  if (!d.stillOpen()) return { ok: false, message: GENERATED_FILE_CLOSED };
  // A name typed without an extension takes the format's, but never lands on a file the chooser did not ask about.
  const fresh = !extname(chosen);
  const dest = fresh ? `${chosen}.${file.format}` : chosen;
  const taken = { ok: false as const, message: `“${basename(dest)}” is already there. Save again and choose another name.` };
  if (fresh) {
    const there = await fs.lstat(dest).then(
      () => true,
      (e: NodeJS.ErrnoException) => e.code !== 'ENOENT'
    );
    if (there) return taken;
  }
  // A file written into the project would be one of its own, outside its history.
  if (d.isInside(d.projectDir, dest)) return { ok: false, message: 'Choose a location outside the project folder.' };
  // Found again once the chooser has closed: the conversation may have been deleted meanwhile.
  const again = await d.find();
  if (!again || again.file.id !== file.id) return { ok: false, message: GENERATED_FILE_GONE };
  const bytes = await readStored(again.source, again.file);
  if (!bytes) return { ok: false, message: GENERATED_FILE_GONE };
  if (!d.stillOpen()) return { ok: false, message: GENERATED_FILE_CLOSED };
  let wrote: Awaited<ReturnType<SaveGeneratedFileDeps['write']>>;
  try {
    // A name the app completed is created only where nothing is: never over a file that came meanwhile.
    wrote = await d.write(dest, bytes, fresh);
  } catch (e) {
    return { ok: false, message: `“${file.name}” was not saved: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (wrote === 'closed') return { ok: false, message: GENERATED_FILE_CLOSED };
  if (wrote === 'exists') return taken;
  d.saved?.(dest);
  return { ok: true, path: dest, message: `Saved “${basename(dest)}”.` };
}
