import { createHash } from 'node:crypto';
import type { WebflowClipboard } from '@shared/api';
import { looksLikeWebflow, WEBFLOW_LIMITS, WEBFLOW_TYPE, WEBFLOW_UNREAD } from '@engine/webflow-paste';
import { looksLikeHtml } from '@engine/html-paste';

/**
 * A section copied in Webflow's Designer, read from the system clipboard for the editor's ⌘V (#5387). Designer puts its
 * payload on the clipboard as `application/json`, which a browser keeps beside the clipboard's own kinds in one entry
 * of a web page's types (Chromium's "web custom data"). Electron's clipboard lists that entry only by its platform
 * name, so it is read whole and the `application/json` value taken out of it here. Plain text that is Designer's payload
 * (shared as text) is read too, and so is plain text that is HTML markup (#5512): a snippet copied from a page's source
 * or a code editor. What a browser copies of a page it shows (its `text/html`) is not: that is ordinary copied text.
 *
 * Each payload gets a stamp, the same for the same payload left on the clipboard: a Copy in the editor takes one, so a
 * Paste can tell a Webflow copy made after it from the one already there.
 */

/** As much of Electron's clipboard as is read here: its entries, each with its kinds. */
export interface ClipboardReader {
  read(): Promise<ReadonlyArray<{ readonly types: readonly string[]; getType(type: string): Promise<unknown> }>>;
}

/** Nothing of Webflow's on the clipboard. */
const NONE: WebflowClipboard = { text: null, stamp: null };
/** A clipboard that couldn't be read, or didn't answer in time: nothing to paste from, and nothing known of what it holds. */
const UNREAD: WebflowClipboard = { text: null, stamp: WEBFLOW_UNREAD };

/** The entry a web page's own types go in, by its name on macOS, Windows and Linux, as Electron lists a platform's kind. */
const WEB_CUSTOM_DATA =
  /^electron application\/osclipboard;format="(?:org\.chromium\.web-custom-data|Chromium Web Custom MIME Data Format|chromium\/x-web-custom-data)"$/;

/**
 * The most of an entry read whole: Designer's largest payload a paste takes, as UTF-16 (the web custom data's), with
 * room for the entry's other types. Past it, only its start is read, to say that it is too large.
 */
const MOST_BYTES = WEBFLOW_LIMITS.chars * 2 + 64 * 1024;
/** The most of the clipboard's plain text read whole: the same payload as UTF-8, up to three bytes a character. */
const MOST_TEXT_BYTES = WEBFLOW_LIMITS.chars * 3 + 64 * 1024;
/** How much of an entry too large to read whole is read to tell whether it is Webflow's. */
const HEAD_BYTES = 4096;
/** The characters looksLikeWebflow reads. */
const HEAD_CHARS = 200;
/**
 * How long a read of the clipboard may take before it counts as holding nothing: an app slow to hand over what it put
 * there never holds up a Copy, or a Paste of a copy made here.
 */
const READ_MS = 2000;

/** A value in the web custom data: its length in characters, its first characters, and all of it when it was read whole. */
export type PickledValue = { length: number; head: string; text: string | null };

const utf16 = new TextDecoder('utf-16le');

/**
 * The value of `type` in Chromium's web custom data `bytes` (a base::Pickle: its payload's size, how many types it
 * holds, then each type and its value as a UTF-16 string, its length in characters first, padded to four bytes). Every
 * length is checked against the bytes there are before anything is read. `bytes` may be only the start of the entry:
 * the value is then known by its length and first characters. Null when the entry holds no such type or can't be read.
 */
export function pickledValue(bytes: Uint8Array, type: string): PickledValue | null {
  if (bytes.byteLength < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The payload ends where its header says, or where the bytes do when only the entry's start was read.
  const end = Math.min(bytes.byteLength, 4 + view.getUint32(0, true));
  let at = 4;
  const count = view.getUint32(at, true);
  at += 4;
  // A string's length, and where its characters start and end; null when they run past the bytes there are.
  const string = (): { length: number; start: number; stop: number } | null => {
    if (at + 4 > end) return null;
    const length = view.getInt32(at, true);
    if (length < 0) return null;
    const start = at + 4;
    const stop = start + length * 2;
    at = start + Math.ceil((length * 2) / 4) * 4;
    return { length, start, stop };
  };
  for (let i = 0; i < count; i++) {
    const name = string();
    if (!name || name.stop > end) return null;
    const value = string();
    if (!value) return null;
    if (utf16.decode(bytes.subarray(name.start, name.stop)) === type) {
      const whole = value.stop <= end;
      const headStop = Math.min(value.start + HEAD_CHARS * 2, value.stop, end);
      return {
        length: value.length,
        head: utf16.decode(bytes.subarray(value.start, headStop - ((headStop - value.start) % 2))),
        text: whole ? utf16.decode(bytes.subarray(value.start, value.stop)) : null
      };
    }
    if (value.stop > end) return null;
  }
  return null;
}

/** The same stamp for the same payload. */
const stampOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);

/** As a Blob, what a clipboard entry gives for a kind; null for anything else. */
const asBlob = (v: unknown): Blob | null => (v instanceof Blob ? v : null);

/** Whether `text` is Designer's payload as Webflow paste reads it: its type and its payload at the top, not within. */
function isDesigners(text: string): boolean {
  try {
    const data: unknown = JSON.parse(text);
    const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
    return obj(data) && data.type === WEBFLOW_TYPE && obj(data.payload);
  } catch {
    return false;
  }
}

/** Designer's payload, or that it is too large to paste, from its value (or the start of it) in an entry. */
function payload(value: PickledValue): WebflowClipboard | null {
  if (!looksLikeWebflow(value.head)) return null;
  if (value.text === null || value.length > WEBFLOW_LIMITS.chars)
    return { text: null, tooLarge: true, stamp: stampOf(`${value.length}\n${value.head}`) };
  // Other JSON that only mentions Designer's type never stands in for a copy made here.
  if (!isDesigners(value.text)) return null;
  return { text: value.text, stamp: stampOf(value.text) };
}

/** Designer's JSON in the web custom data entry `type` of `item`. */
async function fromCustomData(item: { getType(type: string): Promise<unknown> }, type: string): Promise<WebflowClipboard | null> {
  const blob = asBlob(await item.getType(type));
  if (!blob) return null;
  const part = blob.size > MOST_BYTES ? blob.slice(0, HEAD_BYTES) : blob;
  const value = pickledValue(new Uint8Array(await part.arrayBuffer()), 'application/json');
  return value && payload(value);
}

/** Designer's payload, or (`html`) an HTML snippet, shared as the clipboard's plain text. */
async function fromText(item: { getType(type: string): Promise<unknown> }, html: boolean): Promise<WebflowClipboard | null> {
  const blob = asBlob(await item.getType('text/plain'));
  if (!blob) return null;
  if (blob.size > MOST_TEXT_BYTES) {
    const head = await blob.slice(0, HEAD_BYTES).text();
    return (
      payload({ length: Infinity, head: head.slice(0, HEAD_CHARS), text: null }) ??
      (html && looksLikeHtml(head, true) ? { text: null, tooLarge: true, kind: 'html', stamp: stampOf(`${blob.size}\n${head}`) } : null)
    );
  }
  const text = await blob.text();
  const webflow = payload({ length: text.length, head: text.slice(0, HEAD_CHARS), text });
  if (webflow || !html || !looksLikeHtml(text)) return webflow;
  return text.length > WEBFLOW_LIMITS.chars
    ? { text: null, tooLarge: true, kind: 'html', stamp: stampOf(`${text.length}\n${text.slice(0, HEAD_CHARS)}`) }
    : { text, kind: 'html', stamp: stampOf(text) };
}

async function readBoard(board: ClipboardReader): Promise<WebflowClipboard> {
  try {
    const items = await board.read();
    for (const item of items) {
      const custom = item.types.find((t) => WEB_CUSTOM_DATA.test(t));
      const found =
        (custom ? await fromCustomData(item, custom) : null) ?? (item.types.includes('text/plain') ? await fromText(item, false) : null);
      if (found) return found;
    }
    // An HTML snippet only when no entry holds Designer's copy.
    for (const item of items) {
      const found = item.types.includes('text/plain') ? await fromText(item, true) : null;
      if (found) return found;
    }
  } catch {
    // A clipboard that can't be read holds nothing to paste from here.
    return UNREAD;
  }
  return NONE;
}

/**
 * What of Webflow's the clipboard holds now: Designer's payload, or that it is too large to paste, with its stamp; or
 * nothing. Its JSON first, then its plain text. Nothing, stamped as unread, when the clipboard can't be read or hasn't
 * answered in `ms`.
 */
export async function readWebflowClipboard(board: ClipboardReader, ms = READ_MS): Promise<WebflowClipboard> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<WebflowClipboard>((done) => (timer = setTimeout(() => done(UNREAD), ms)));
  try {
    return await Promise.race([readBoard(board), late]);
  } finally {
    clearTimeout(timer);
  }
}
