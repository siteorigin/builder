/**
 * Text files attached to an AI Chat message as source copy (#1925): page copy, a legal document, a blog draft, a
 * pricing table or client notes, in Markdown, plain text, CSV, TSV or JSON. Each is read once, when it is attached, and
 * kept as its name and exact text with the unsent message, then with the request it was sent with. It is never
 * imported into Assets, so nothing of it reaches `static/assets/` or an exported site: the conversation and the
 * workspace state that hold it live in the project's private `.siteorigin` folder.
 */
import type { ChatTextFile } from './api';

/** The kinds of file that can be attached, by extension (lower case). */
export const TEXT_FILE_EXTENSIONS = ['md', 'markdown', 'txt', 'csv', 'tsv', 'json'] as const;
/** The most text files one message carries, beside its images and documents from Assets. */
export const MAX_TEXT_FILES = 4;
/** The largest file attached, in bytes of UTF-8. */
export const MAX_TEXT_FILE_BYTES = 64 * 1024;
/** The most text one message carries across its files, in bytes of UTF-8. */
export const MAX_TEXT_MESSAGE_BYTES = 128 * 1024;
/** The most text the project's unsent messages keep across every conversation, in bytes of UTF-8. */
export const MAX_TEXT_DRAFT_BYTES = 1024 * 1024;
/** The longest name kept for a file. */
const MAX_NAME = 200;

const kib = (n: number) => `${Math.ceil(n / 1024)} KB`;

/** A file's name without its folder. */
export const fileBaseName = (path: string): string => path.split(/[\\/]/).pop() ?? '';

/** Whether a file (by its name or path) is one of the text files a message can attach. */
export function isTextFileName(path: string): boolean {
  const m = /\.([^.]+)$/.exec(fileBaseName(path));
  return !!m && (TEXT_FILE_EXTENSIONS as readonly string[]).includes(m[1].toLowerCase());
}

/** What a text file is, by its extension: "Markdown", "CSV", "JSON". */
export function textFileKind(name: string): string {
  const ext = /\.([^.]+)$/.exec(fileBaseName(name))?.[1].toLowerCase();
  return ext === 'md' || ext === 'markdown' ? 'Markdown' : ext === 'csv' ? 'CSV' : ext === 'tsv' ? 'TSV' : ext === 'json' ? 'JSON' : 'Text';
}

/** A size in bytes as a reader says it: "820 bytes", "12 KB". */
export const sizeLabel = (bytes: number): string => (bytes < 1024 ? `${bytes} bytes` : `${Math.round(bytes / 1024)} KB`);

/** How many bytes a text takes as UTF-8. */
export function textBytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Control characters a text file never holds: everything below a space but tab, line feed, form feed and carriage
 * return. (Each of those takes two characters as JSON, so a part read of a file always fits in one tool result; a
 * vertical tab would take six.)
 */
// eslint-disable-next-line no-control-regex
const BINARY = /[\u0000-\u0008\u000B\u000E-\u001F]/;
/** Half of a surrogate pair standing alone: no UTF-8 text decodes to one. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** A file's name as a message keeps it: without its folder, and a very long one shortened, its extension kept. */
export function textFileName(path: string): string {
  const base = fileBaseName(path);
  if (base.length <= MAX_NAME) return base;
  const ext = /\.[^.]+$/.exec(base)?.[0] ?? '';
  // By whole characters, so an emoji is never cut in half.
  let head = '';
  for (const ch of base) {
    if (head.length + ch.length > MAX_NAME - ext.length - 1) break;
    head += ch;
  }
  return `${head}…${ext}`;
}

/**
 * A file's bytes as the text a message attaches, or why it can't be attached, in words that name it. `bytes` may be
 * cut short at one byte past the limit (a bounded read): the size is then `size`, the file's own.
 */
export function decodeTextFile(name: string, bytes: Uint8Array, size = bytes.byteLength): { text: string } | { error: string } {
  const shown = fileBaseName(name) || 'The file';
  if (!isTextFileName(name)) return { error: `“${shown}” can’t be attached: only Markdown, text, CSV, TSV and JSON files can be.` };
  if (size > MAX_TEXT_FILE_BYTES || bytes.byteLength > MAX_TEXT_FILE_BYTES)
    return {
      error: `“${shown}” is ${kib(Math.max(size, bytes.byteLength))}, more than the ${kib(MAX_TEXT_FILE_BYTES)} a file can be. Attach a shorter copy.`
    };
  if (!bytes.byteLength) return { error: `“${shown}” is empty.` };
  let text: string;
  try {
    // A byte-order mark is not part of the text.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return { error: `“${shown}” isn’t UTF-8 text. Save it as UTF-8 and attach it again.` };
  }
  if (BINARY.test(text)) return { error: `“${shown}” isn’t a text file.` };
  if (!text.trim()) return { error: `“${shown}” is empty.` };
  return { text };
}

/** The total size of some files' text, in bytes of UTF-8. */
export const filesBytes = (files: readonly ChatTextFile[]): number => files.reduce((n, f) => n + textBytes(f.text), 0);

/** One attached file as saved or sent, or null when it is not one: an ID, a name it can be attached by, and its text. */
export function readTextFile(raw: unknown): ChatTextFile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const f = raw as Record<string, unknown>;
  if (typeof f.id !== 'string' || !/^tf_[a-z0-9]{1,32}$/.test(f.id) || typeof f.name !== 'string' || typeof f.text !== 'string')
    return null;
  const name = textFileName(f.name);
  if (
    !isTextFileName(name) ||
    !f.text.trim() ||
    textBytes(f.text) > MAX_TEXT_FILE_BYTES ||
    BINARY.test(f.text) ||
    LONE_SURROGATE.test(f.text)
  )
    return null;
  return { id: f.id, name, text: f.text };
}

/**
 * The text files a request attaches, checked before it joins the conversation: each a file a message can attach, with
 * distinct IDs, no more than a message carries. Anything else is refused whole, with what to do.
 */
export function checkTextFiles(raw: unknown): { files: ChatTextFile[] } | { error: string } {
  if (raw === undefined || raw === null) return { files: [] };
  if (!Array.isArray(raw)) return { error: 'The attached text files could not be read. Remove them and attach them again.' };
  if (raw.length > MAX_TEXT_FILES) return { error: `A message can carry up to ${MAX_TEXT_FILES} text files. Remove some and send again.` };
  const files: ChatTextFile[] = [];
  for (const f of raw) {
    const file = readTextFile(f);
    if (!file) return { error: 'An attached text file could not be read. Remove it from the message and attach it again.' };
    if (files.some((x) => x.id === file.id)) return { error: 'The same text file is attached twice. Remove one and send again.' };
    files.push(file);
  }
  if (filesBytes(files) > MAX_TEXT_MESSAGE_BYTES)
    return {
      error: `The attached text files come to more than the ${kib(MAX_TEXT_MESSAGE_BYTES)} a message can carry. Remove a file or attach a shorter copy.`
    };
  return { files };
}

/** Why a file can't join a message that already holds `held`: it is there already, or there is no room. Null when it fits. */
export function textFileRoom(
  held: readonly ChatTextFile[],
  file: Pick<ChatTextFile, 'name' | 'text'>,
  draftBytes = 0
): 'already' | 'full' | 'message-size' | 'draft-size' | null {
  if (held.some((f) => f.name === file.name && f.text === file.text)) return 'already';
  if (held.length >= MAX_TEXT_FILES) return 'full';
  const size = textBytes(file.text);
  if (filesBytes(held) + size > MAX_TEXT_MESSAGE_BYTES) return 'message-size';
  if (draftBytes + size > MAX_TEXT_DRAFT_BYTES) return 'draft-size';
  return null;
}

/** What to say about a file that did not join a message, for the reason textFileRoom gave. */
export function textFileRoomNote(name: string, why: NonNullable<ReturnType<typeof textFileRoom>>): string {
  const shown = `“${name}”`;
  switch (why) {
    case 'already':
      return `${shown} is already in your message.`;
    case 'full':
      return `${shown} wasn’t attached: a message carries at most ${MAX_TEXT_FILES} text files.`;
    case 'message-size':
      return `${shown} wasn’t attached: it would take your message over the ${kib(MAX_TEXT_MESSAGE_BYTES)} of text a message can carry.`;
    case 'draft-size':
      return `${shown} wasn’t attached: your unsent messages already hold ${kib(MAX_TEXT_DRAFT_BYTES)} of text files. Send or clear one first.`;
  }
}

/**
 * A part of a file's text, by character offset: `limit` characters from `offset` (never splitting a surrogate pair),
 * and where the next part starts, null at the end.
 */
export function textFilePart(text: string, offset: number, limit: number): { text: string; offset: number; nextOffset: number | null } {
  let from = Math.max(0, Math.min(Math.floor(offset), text.length));
  // An offset inside a pair starts at the pair.
  if (from > 0 && from < text.length && isLowSurrogate(text.charCodeAt(from)) && isHighSurrogate(text.charCodeAt(from - 1))) from--;
  let to = Math.min(text.length, from + Math.max(1, Math.floor(limit)));
  if (to < text.length && to > from + 1 && isHighSurrogate(text.charCodeAt(to - 1))) to--;
  return { text: text.slice(from, to), offset: from, nextOffset: to < text.length ? to : null };
}

const isHighSurrogate = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLowSurrogate = (c: number) => c >= 0xdc00 && c <= 0xdfff;
