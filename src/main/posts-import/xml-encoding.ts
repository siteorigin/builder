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

/** The declaration at the very start of a document of ASCII-compatible bytes: `<?xml version="1.0" encoding="…"?>`. */
const DECLARED = /^<\?xml[\x20\t\r\n][^>]*?[\x20\t\r\n]encoding[\x20\t\r\n]*=[\x20\t\r\n]*(?:"([^"<>]*)"|'([^'<>]*)')/;

/** The encoding the declaration of `bytes` names, as it names it, when the document is in a byte-wise encoding. */
function declaredEncoding(bytes: Uint8Array): string | undefined {
  // The declaration is ASCII in every encoding a declaration read this way can name; it is short, and comes first.
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 512)).toString('latin1');
  const m = DECLARED.exec(head);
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

/**
 * The text of XML document `bytes`, read in the encoding it says it is written in. `note`, for the review, when the
 * text may have come out wrong: its declaration names an encoding no decoder knows (read as UTF-8), or its bytes are not
 * what it says they are (each one that isn't read as a replacement character).
 */
export function decodeXml(bytes: Uint8Array): { text: string; note?: string } {
  const signed = signedEncoding(bytes);
  let label: string = signed ?? 'utf-8';
  let said = signed?.startsWith('utf-16') ? 'UTF-16' : 'UTF-8';
  let says = !!signed;
  let note: string | undefined;
  if (!signed) {
    const declared = declaredEncoding(bytes);
    const known = declared ? decoder(declared, false)?.encoding : undefined;
    if (declared && !known)
      note = `The export says its text is written in ${shown(declared)}, an encoding SiteOrigin Builder can’t read, so it was read as UTF-8 and some of its letters may have come out wrong. Check the imported text, or export the site again from WordPress.`;
    // A declaration of UTF-16 in bytes that are plainly not is no UTF-16 document: its bytes say what they are.
    else if (declared && known && !known.startsWith('utf-16')) {
      label = known;
      said = known === 'utf-8' ? 'UTF-8' : shown(declared);
      says = true;
    }
  }
  // The byte order mark is the decoder's to take off, as it is no part of the text.
  const strict = decoder(label, true)!;
  try {
    return { text: strict.decode(bytes), ...(note ? { note } : {}) };
  } catch {
    return {
      text: decoder(label, false)!.decode(bytes),
      note:
        note ??
        `Some of the export’s text isn’t written in ${said}${says ? ' as it says' : ''}, so some of its letters may have come out wrong. Check the imported text.`
    };
  }
}

/**
 * The start of XML document `bytes` as text, for a look at it: in its encoding as decodeXml reads it, a character cut
 * off at the end of the sample, or any other byte that doesn't fit, read as a replacement character.
 */
export function decodeXmlHead(bytes: Uint8Array): string {
  const signed = signedEncoding(bytes);
  const declared = signed ? undefined : declaredEncoding(bytes);
  const known = declared ? decoder(declared, false) : null;
  const d = signed ? decoder(signed, false)! : known && !known.encoding.startsWith('utf-16') ? known : new TextDecoder('utf-8');
  return d.decode(bytes);
}
