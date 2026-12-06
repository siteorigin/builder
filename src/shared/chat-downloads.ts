/**
 * Files the assistant makes for the author to save (#1926): a checklist, a CSV of every page's search title and
 * description, a Markdown copy deck, a collection's records as JSON. Only plain text in four formats, never a page,
 * an image or a script. Each is kept privately with its conversation, under the project's `.siteorigin` folder
 * (sessions/chat/<conversation>/files), never in `static/assets/` or an exported site, and goes when the conversation
 * does. The turn's result names each by its ID, name, format and size; Save… writes a copy wherever the author chooses.
 */
import type { ChatGeneratedFile } from './api';

/** The formats a generated file can be in, by extension. Nothing a browser or system would run or render as a page. */
export const DOWNLOAD_FORMATS = ['md', 'csv', 'json', 'txt'] as const;
export type DownloadFormat = (typeof DOWNLOAD_FORMATS)[number];

/** The most files one turn makes. */
export const MAX_DOWNLOADS = 4;
/** The largest file made, in bytes of UTF-8. */
export const MAX_DOWNLOAD_BYTES = 256 * 1024;
/** The most one turn makes across its files, in bytes of UTF-8. */
export const MAX_DOWNLOAD_TURN_BYTES = 512 * 1024;
/** The longest name given to a file, in characters before its extension, and in bytes of UTF-8 (file systems allow 255 in all). */
const MAX_STEM = 100;
const MAX_STEM_BYTES = 200;

/** What a format is called on the card: "Markdown", "CSV", "JSON", "Text". */
export function downloadFormatLabel(format: DownloadFormat): string {
  return format === 'md' ? 'Markdown' : format === 'csv' ? 'CSV' : format === 'json' ? 'JSON' : 'Text';
}

/** The chooser's filter for a format. */
export function downloadFilter(format: DownloadFormat): { name: string; extensions: string[] } {
  return { name: format === 'txt' ? 'Text file' : `${downloadFormatLabel(format)} file`, extensions: [format] };
}

export const isDownloadFormat = (v: unknown): v is DownloadFormat =>
  typeof v === 'string' && (DOWNLOAD_FORMATS as readonly string[]).includes(v);

/** Names Windows keeps for devices, whatever their extension. */
const RESERVED = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001F\u007F<>:"/\\|?*]/g;

/**
 * The name a file is offered under: the last part of what the model asked for, with no folder, nothing a file system
 * refuses, no extension of its own, and the format's extension. "../reports/launch.html" as Markdown is "launch.md".
 */
export function downloadFileName(raw: unknown, format: DownloadFormat): string {
  let stem = (typeof raw === 'string' ? raw : '').split(/[\\/]/).pop() ?? '';
  // Composed once what a file system refuses is gone, so reading the name back makes the same name.
  stem = stem.replace(UNSAFE, '').normalize('NFC').replace(/\s+/g, ' ').trim();
  // Whatever extension it gave itself goes: the format says what it is. A number after a dot ("Q3.2026") is a name.
  stem = stem.replace(/\.[a-z][a-z0-9]{0,7}$/i, '');
  // Never hidden, and never ending in what Windows drops.
  stem = stem.replace(/^[.\s]+|[.\s]+$/g, '');
  // Windows keeps a device's name whatever follows its first dot ("CON.sales"): escaped before the name is cut to
  // length, so the cut name is the one read back.
  const first = stem.split('.')[0];
  if (RESERVED.test(first.trim())) stem = `${first.trim()}-file${stem.slice(first.length)}`;
  let short = '';
  let bytes = 0;
  for (const ch of stem) {
    const size = utf8Bytes(ch);
    if (short.length + ch.length > MAX_STEM || bytes + size > MAX_STEM_BYTES) break;
    short += ch;
    bytes += size;
  }
  stem = short.replace(/[.\s]+$/g, '');
  if (!stem) stem = 'download';
  return `${stem}.${format}`;
}

// eslint-disable-next-line no-control-regex
const BINARY = /[\u0000-\u0008\u000B\u000E-\u001F]/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** How many bytes a text takes as UTF-8. */
export const utf8Bytes = (text: string): number => new TextEncoder().encode(text).byteLength;

const kib = (n: number) => `${Math.round(n / 1024)} KB`;

/**
 * Whether `content` can be a file in `format`, and its size: text with something in it, no control characters, within
 * the limit, and for JSON, JSON that parses. Kept exactly as given otherwise.
 */
export function checkDownloadContent(content: unknown, format: DownloadFormat): { bytes: number } | { error: string } {
  if (typeof content !== 'string' || !content.trim()) return { error: 'The file has no content. Pass the whole file as content.' };
  if (BINARY.test(content) || LONE_SURROGATE.test(content))
    return { error: 'The content holds characters a text file cannot: control characters or half of an emoji. Write it as plain text.' };
  const bytes = utf8Bytes(content);
  if (bytes > MAX_DOWNLOAD_BYTES)
    return {
      error: `The content is ${kib(bytes)}, more than the ${kib(MAX_DOWNLOAD_BYTES)} a file can be. Make it shorter, or split it into several files.`
    };
  if (format === 'json') {
    try {
      JSON.parse(content);
    } catch (e) {
      return { error: `The content is not valid JSON (${(e as Error).message}). Pass valid JSON, or use format "txt".` };
    }
  }
  return { bytes };
}

/** A generated file's ID: `gf_` and a short random ID, which names its stored copy. */
export const GENERATED_FILE_ID = /^gf_[a-z0-9]{1,32}$/;

/** One generated file as a result names it, or null when it is not one. */
export function readGeneratedFile(raw: unknown): ChatGeneratedFile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const f = raw as Record<string, unknown>;
  if (typeof f.id !== 'string' || !GENERATED_FILE_ID.test(f.id) || !isDownloadFormat(f.format) || typeof f.name !== 'string') return null;
  if (typeof f.bytes !== 'number' || !Number.isSafeInteger(f.bytes) || f.bytes < 1 || f.bytes > MAX_DOWNLOAD_BYTES) return null;
  // The name is offered as it was made; one that is not what the maker gives is not trusted.
  if (downloadFileName(f.name, f.format) !== f.name) return null;
  return { id: f.id, name: f.name, format: f.format, bytes: f.bytes };
}

/** A turn's generated files, readable ones only. */
export function storedGeneratedFiles(raw: unknown): ChatGeneratedFile[] {
  return Array.isArray(raw) ? raw.flatMap((f) => readGeneratedFile(f) ?? []) : [];
}

/** Where a conversation's generated files are kept, under the project's chat folder. */
export const generatedFilesDir = (conversationId: string): string[] => [conversationId, 'files'];

/** A generated file's stored name in its conversation's folder. */
export const generatedFileStoredName = (f: Pick<ChatGeneratedFile, 'id' | 'format'>): string => `${f.id}.${f.format}`;
