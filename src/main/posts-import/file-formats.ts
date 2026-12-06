/**
 * The files a WordPress post links to that an import brings into Assets beside its pictures (#3876): documents (a PDF
 * menu, a Word form, a spreadsheet), recordings and videos, each a kind the library takes, by its name's extension. The
 * library checks each file's bytes when it is added; a download is first held to the type its server says it is.
 */
import { DOCUMENT_FORMATS } from '@shared/document-files';
import { AUDIO_FORMATS } from '@shared/audio-files';
import { VIDEO_FORMATS } from '@shared/video-files';

export interface LinkedFormat {
  ext: string;
  mime: string;
  /** "PDF", "MP3 audio": what it is, for people. */
  label: string;
  kind: 'document' | 'audio' | 'video';
}

const FORMATS: Readonly<Record<string, LinkedFormat>> = Object.fromEntries([
  ...Object.entries(DOCUMENT_FORMATS).map(([ext, f]) => [ext, { ext, mime: f.mime, label: f.label, kind: 'document' as const }]),
  ...Object.entries(AUDIO_FORMATS).map(([ext, f]) => [ext, { ext, mime: f.mime, label: f.label, kind: 'audio' as const }]),
  ...Object.entries(VIDEO_FORMATS).map(([ext, f]) => [ext, { ext, mime: f.mime, label: f.label, kind: 'video' as const }])
]);

/** Other names servers give these types: what a download may say and still be the file its address names. */
const ALSO: Readonly<Record<string, readonly string[]>> = {
  mp3: ['audio/mp3'],
  m4a: ['audio/x-m4a', 'audio/m4a'],
  wav: ['audio/x-wav', 'audio/wave', 'audio/vnd.wave'],
  ogg: ['application/ogg'],
  opus: ['audio/opus', 'application/ogg'],
  csv: ['application/csv', 'text/x-csv'],
  zip: ['application/x-zip-compressed']
};

/** The extension of the file a path names, lowercase without its dot, or '' when its last segment has none. */
export function pathExtension(path: string): string {
  const last = path.split(/[?#]/)[0].split('/').pop() ?? '';
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(last);
  return m ? m[1].toLowerCase() : '';
}

/** The format of a file an import brings when a post links to it, from the extension its address names; else null. */
export function linkedFileFormat(address: string): LinkedFormat | null {
  return formatOfExtension(pathExtension(address));
}

/** The format an extension (`pdf`, `.PDF`) names, or null. A file on disk is named by `extname`, not as an address. */
export function formatOfExtension(ext: string): LinkedFormat | null {
  const e = ext.replace(/^\./, '').toLowerCase();
  return e && Object.hasOwn(FORMATS, e) ? FORMATS[e] : null;
}

/**
 * Whether a server's type (`Content-Type`, parameters and case aside) fits `format`: its own, another name servers
 * give it, or the generic type of a server that names none. A web page is never the file.
 */
export function mimeFits(format: LinkedFormat, mime: string): boolean {
  const m = mime.split(';')[0].trim().toLowerCase();
  return m === format.mime || (ALSO[format.ext] ?? []).includes(m) || m === 'application/octet-stream';
}

/** Whether bytes a server sent are a web page (a login screen, an error page) rather than the file asked for. */
export function looksLikeWebPage(bytes: Uint8Array): boolean {
  // As UTF-8, so a byte-order mark is one character to drop; comments before the page's own tags are skipped too.
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 1024))
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .replace(/^(?:\s|<!--[\s\S]*?-->)*/, '')
    .slice(0, 64)
    .toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html') || head.startsWith('<head') || head.startsWith('<body');
}
