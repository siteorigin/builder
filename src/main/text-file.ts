/** Reading a spreadsheet's text from a file the author chose, whatever it was saved as. */
import { promises as fs } from 'node:fs';
import { basename } from 'node:path';
import type { ChosenTableFile, ChosenTokenFile } from '@shared/api';
import { MAX_TABLE_FILE_BYTES } from '@shared/table-paste';
import { MAX_FIGMA_FILE_BYTES } from '@shared/figma-import';
import { TOKEN_FILE_MAX_BYTES } from '@shared/token-file';

export type TextFile =
  | { ok: true; text: string; bytes: number }
  | { ok: false; problem: 'unreadable'; why: string }
  | { ok: false; problem: 'large' | 'encoding' };

/** The text of the file at `path`, of at most `max` bytes: UTF-8, or UTF-16 when it says so (a spreadsheet's Unicode text). */
export async function readTextFile(path: string, max: number): Promise<TextFile> {
  let bytes: Buffer;
  try {
    // Read no further than the most that is taken, whatever size the file says it is.
    const handle = await fs.open(path, 'r');
    try {
      const buf = Buffer.alloc(max + 1);
      let read = 0;
      for (let n = -1; n !== 0 && read < buf.length; read += n) n = (await handle.read(buf, read, buf.length - read, read)).bytesRead;
      bytes = buf.subarray(0, read);
    } finally {
      await handle.close();
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return {
      ok: false,
      problem: 'unreadable',
      why: code === 'EISDIR' ? 'it is a folder' : code === 'ENOENT' ? 'it is no longer there' : (e as Error).message
    };
  }
  if (bytes.length > max) return { ok: false, problem: 'large' };
  try {
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    return { ok: true, text: new TextDecoder(encoding, { fatal: true }).decode(bytes), bytes: bytes.length };
  } catch {
    return { ok: false, problem: 'encoding' };
  }
}

/** A file of rows for a table to import: its name and text, or why it can't be read. */
export async function readTableFile(path: string): Promise<ChosenTableFile> {
  const name = basename(path);
  const read = await readTextFile(path, MAX_TABLE_FILE_BYTES);
  if (read.ok) return { ok: true, name, text: read.text };
  if (read.problem === 'unreadable') return { ok: false, message: `${name} can’t be read: ${read.why}.` };
  if (read.problem === 'large')
    return {
      ok: false,
      message: `${name} is larger than ${MAX_TABLE_FILE_BYTES / 1024 / 1024} MB, far more than a table holds. Keep only the rows to import.`
    };
  return { ok: false, message: `${name} isn’t saved as UTF-8 text. In the spreadsheet, save it as “CSV UTF-8”, then choose it again.` };
}

/** A Figma frame's saved JSON, for Insert to place (#5377): its name and text, or why it can't be read. */
export async function readFigmaFile(path: string): Promise<ChosenTableFile> {
  const name = basename(path);
  const read = await readTextFile(path, MAX_FIGMA_FILE_BYTES);
  if (read.ok) return { ok: true, name, text: read.text };
  if (read.problem === 'unreadable') return { ok: false, message: `${name} can’t be read: ${read.why}.` };
  if (read.problem === 'large')
    return { ok: false, message: `${name} is larger than ${MAX_FIGMA_FILE_BYTES / 1024 / 1024} MB. Export a single frame and choose it.` };
  return { ok: false, message: `${name} isn’t saved as UTF-8 text, as Figma saves its JSON.` };
}

/**
 * A design tokens file to import into Site styles (#5371), or a Figma variables export (#5375): its name and text, or
 * why it can't be read. What kind of file it is, and the DTCG reader's own smaller limit, are the renderer's to read
 * (shared/token-file.ts).
 */
export async function readTokenFile(path: string): Promise<ChosenTokenFile> {
  const name = basename(path);
  const read = await readTextFile(path, TOKEN_FILE_MAX_BYTES);
  if (read.ok) return { ok: true, name, text: read.text, bytes: read.bytes };
  if (read.problem === 'unreadable') return { ok: false, message: `${name} can’t be read: ${read.why}.` };
  if (read.problem === 'large')
    return {
      ok: false,
      message: `${name} is larger than ${TOKEN_FILE_MAX_BYTES / 1024 / 1024} MB, more than the token import reads.`
    };
  return { ok: false, message: `${name} isn’t saved as UTF-8 text, so it can’t be read as design tokens.` };
}
