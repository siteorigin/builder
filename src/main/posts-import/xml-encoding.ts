/**
 * The encoding an XML document is written in (#5582), as XML has its reader tell it: by its byte order mark, else by how
 * its first characters are laid out (XML 1.0, Appendix F), else by the encoding its declaration names, else UTF-8.
 * WordPress writes its site's own charset into an export's declaration (`ISO-8859-1` on an old Latin-1 site), and
 * Windows Notepad saves "Unicode" text as UTF-16.
 */

/** The encoding the document's own bytes show, before any declaration is read: its byte order mark, or `<?` in UTF-16. */
export function signedEncoding(bytes: Uint8Array): 'utf-8' | 'utf-16le' | 'utf-16be' | null {
  const [a, b, c, d] = bytes;
  if (a === 0xef && b === 0xbb && c === 0xbf) return 'utf-8';
  if (a === 0xff && b === 0xfe) return 'utf-16le';
  if (a === 0xfe && b === 0xff) return 'utf-16be';
  if (a === 0x3c && b === 0x00 && c === 0x3f && d === 0x00) return 'utf-16le';
  if (a === 0x00 && b === 0x3c && c === 0x00 && d === 0x3f) return 'utf-16be';
  return null;
}

/**
 * The declaration at the very start of a document: `<?xml version="1.0" encoding="…"?>`, its `encoding` read only as one
 * of its attributes, never from inside another's value.
 */
const DECLARED =
  /^<\?xml(?:[\x20\t\r\n]+(?!encoding\b)[A-Za-z_:][\w.:-]*[\x20\t\r\n]*=[\x20\t\r\n]*(?:"[^"<>]*"|'[^'<>]*'))*[\x20\t\r\n]+encoding[\x20\t\r\n]*=[\x20\t\r\n]*(?:"([^"<>]*)"|'([^'<>]*)')/;
/** How far into a document its declaration is looked for: as far as any declaration WordPress, or an editor, writes. */
const DECLARATION_BYTES = 4096;

/** The encoding the declaration of `bytes` names, as it names it, read in the encoding its bytes show (UTF-8 when none). */
function declaredEncoding(bytes: Uint8Array, signed: string | null): string | undefined {
  const head = bytes.subarray(0, DECLARATION_BYTES);
  // Byte-wise, the declaration is ASCII in every encoding it can name; in UTF-16, it is read as UTF-16, its mark left off.
  const text = signed?.startsWith('utf-16')
    ? new TextDecoder(signed).decode(head)
    : Buffer.from(head.buffer, head.byteOffset, head.length)
        .toString('latin1')
        .slice(signed ? 3 : 0);
  const m = DECLARED.exec(text);
  const name = (m?.[1] ?? m?.[2])?.trim();
  return name || undefined;
}

/** A decoder for `label`, or null when no decoder knows it. */
function decoder(label: string, fatal: boolean): InstanceType<typeof TextDecoder> | null {
  try {
    return new TextDecoder(label, { fatal });
  } catch {
    return null;
  }
}

/** A name as the review shows it, never long enough to fill it. */
const shown = (name: string) => `“${[...name].slice(0, 40).join('')}”`;
const isUtf16 = (encoding: string | null | undefined) => !!encoding?.startsWith('utf-16');
/** An encoding as the review names it. */
const named = (encoding: string) => (encoding === 'utf-8' ? 'UTF-8' : isUtf16(encoding) ? 'UTF-16' : encoding);

/**
 * The encoding XML document `bytes` is read in: the one its bytes show, else the one its declaration names, else UTF-8.
 * `note` when what it says can't be followed: a name no decoder knows, or an encoding other than the one its bytes show.
 */
function xmlDecoding(bytes: Uint8Array): { label: string; said: boolean; note?: string } {
  const signed = signedEncoding(bytes);
  const declared = declaredEncoding(bytes, signed);
  const known = declared ? decoder(declared, false)?.encoding : undefined;
  // A document of bytes that are plainly not UTF-16 is no UTF-16 document, whatever its declaration says.
  const shows = signed ?? (isUtf16(known) ? 'utf-8' : null);
  if (declared && !known)
    return {
      label: shows ?? 'utf-8',
      said: !!signed,
      note: `The export says its text is written in ${shown(declared)}, an encoding SiteOrigin Builder can’t read, so it was read as ${named(shows ?? 'utf-8')} and some of its letters may have come out wrong. Check the imported text, or export the site again from WordPress.`
    };
  if (shows && known && known !== shows && !(isUtf16(known) && isUtf16(shows)))
    return {
      label: shows,
      said: true,
      note: `The export says its text is written in ${shown(declared!)}, but it starts as text in ${named(shows)} does, so it was read as ${named(shows)} and some of its letters may have come out wrong. Check the imported text.`
    };
  return { label: shows ?? known ?? 'utf-8', said: !!(shows ?? known) };
}

/**
 * The text of XML document `bytes`, read in the encoding it says it is written in. `note`, for the review, when the
 * text may have come out wrong: what it says can't be followed (xmlDecoding), or its bytes are not what it says they
 * are (each one that isn't read as a replacement character).
 */
export function decodeXml(bytes: Uint8Array): { text: string; note?: string } {
  const { label, said, note } = xmlDecoding(bytes);
  // The byte order mark is the decoder's to take off, as it is no part of the text.
  try {
    return { text: decoder(label, true)!.decode(bytes), ...(note ? { note } : {}) };
  } catch {
    const name = named(label) === label ? shown(label) : named(label);
    return {
      text: decoder(label, false)!.decode(bytes),
      note:
        note ??
        `Some of the export’s text isn’t written in ${name}${said ? ' as it says' : ''}, so some of its letters may have come out wrong. Check the imported text.`
    };
  }
}

/**
 * The start of XML document `bytes` as text, for a look at it: in its encoding as decodeXml reads it, a character cut
 * off at the end of the sample, or any other byte that doesn't fit, read as a replacement character.
 */
export function decodeXmlHead(bytes: Uint8Array): string {
  return decoder(xmlDecoding(bytes).label, false)!.decode(bytes);
}
