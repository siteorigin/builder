/**
 * Redirects pasted in bulk (Site settings, Redirects, Import redirects, #4551): one per line, as a migration plugin or a
 * spreadsheet hands them over. A line is an old address, where it sends visitors, and optionally 301 or 302, separated by
 * spaces, a tab (a spreadsheet's copied cells) or a comma (CSV, with fields in double quotes when they need them).
 *
 * This reads the lines only: whether the site can keep each one is the engine's to say (redirect.add), which the
 * import checks every line against before anything is saved.
 */

/** A pasted line as read: what it names, or why it names nothing the import can use. */
export type ImportLine = {
  /** The line's number in the paste, from 1. */
  line: number;
  /** The line as pasted, trimmed. */
  text: string;
} & ({ from: string; to: string; temporary: boolean; problem?: undefined } | { problem: string; from?: undefined });

/** Whether a field is a full address (https://old.example.com/about/), whose path is the old address. */
const isFullAddress = (f: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(f);

/** A CSV line's fields, or null when the line is no CSV (a field holds spaces between other text without quotes). */
function csvFields(line: string): string[] | null {
  const fields: string[] = [];
  let i = 0;
  for (;;) {
    while (line[i] === ' ') i++;
    if (line[i] === '"') {
      let value = '';
      i++;
      for (;;) {
        if (i >= line.length) return null;
        if (line[i] === '"') {
          if (line[i + 1] === '"') {
            value += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        value += line[i++];
      }
      while (line[i] === ' ') i++;
      fields.push(value);
    } else {
      const end = line.indexOf(',', i);
      const value = (end < 0 ? line.slice(i) : line.slice(i, end)).trim();
      // Spaces inside a cell are its own ("Old URL", "/Old brochure.pdf"), unless they part two addresses: then the line
      // is two addresses with a comma in one ("/a/ /b/?x=1,2"), read by its spaces.
      if (/\s(\/|[a-z][a-z0-9+.-]*:\/\/)/i.test(value) || value.includes('"')) return null;
      fields.push(value);
      i = end < 0 ? line.length : end;
    }
    if (i >= line.length) return fields;
    if (line[i] !== ',') return null;
    i++;
  }
}

/** A line's fields: by tab, else by comma (CSV), else by spaces. */
function fieldsOf(line: string, raw: string): string[] {
  // A spreadsheet's cells as copied: an empty first cell is still a cell, so the line's own spaces are not trimmed off.
  if (line.includes('\t')) return raw.split('\t').map((f) => f.trim().replace(/^"(.*)"$/, '$1'));
  // Addresses parted by spaces whose every comma sits in a query or section ("/old/ about?tags=one,two") are read by
  // their spaces: a CSV row's commas part its cells.
  const spaced = line.split(/\s+/);
  if (!line.includes('"') && spaced.length >= 2 && spaced.length <= 3 && spaced.every((f) => !f.includes(',') || /[?#][^,]*,/.test(f)))
    return spaced;
  if (line.includes(',') || line.startsWith('"')) {
    const csv = csvFields(line);
    if (csv) return csv;
  }
  return line.split(/\s+/);
}

/** What a status field says: temporary (302) or permanent (301), or null when it is neither. */
function statusOf(field: string): boolean | null {
  const f = field.toLowerCase();
  if (f === '301' || f === 'permanent') return false;
  if (f === '302' || f === 'temporary') return true;
  return null;
}

/** A column heading over the old addresses, and one over where they go (From, To; Source, Destination; Old URL, New URL). */
const FROM_HEADING = /^(from|source|source url|old url|old address|old path|original url|redirect from|request url)$/i;
const TO_HEADING = /^(to|destination|target|new url|new address|new path|target url|destination url|redirect to)$/i;
/** A column heading over the redirects' types (Status, Type, Code). */
const STATUS_HEADING = /^(status|type|code|status code|http status|redirect type)$/i;

/**
 * The pasted text's lines, each read as a redirect or with why it is not one. Blank lines and comments (`#` first) are
 * left out, and so is a first line of column headings (From, To, Status).
 */
export function parseRedirectImport(text: string): ImportLine[] {
  const out: ImportLine[] = [];
  let first = true;
  for (const [i, raw] of text.split(/\r\n|\r|\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    // Trailing empty cells (a spreadsheet's, or "a,b,") say nothing.
    const fields = fieldsOf(line, raw);
    while (fields.length && !fields[fields.length - 1]) fields.pop();
    const at = { line: i + 1, text: line };
    const heading =
      first &&
      fields.length >= 2 &&
      FROM_HEADING.test(fields[0]) &&
      TO_HEADING.test(fields[1]) &&
      (fields.length < 3 || STATUS_HEADING.test(fields[2]));
    first = false;
    if (heading) continue;
    if (fields.length < 2 || fields.slice(0, 2).some((f) => !f)) {
      out.push({ ...at, problem: 'Needs the old address and where it sends visitors, such as /old-services/ /services/.' });
      continue;
    }
    if (fields.length > 3) {
      out.push({ ...at, problem: 'Has more than an old address, where it sends visitors, and 301 or 302.' });
      continue;
    }
    const temporary = fields.length === 3 ? statusOf(fields[2]) : false;
    if (temporary === null) {
      out.push({ ...at, problem: `“${fields[2]}” is not a redirect type: write 301 for a permanent one or 302 for a temporary one.` });
      continue;
    }
    // As the form takes them: an address without its first "/" gets one. A full address stays whole here: which of them
    // are this site's own is the project's to say (oldAddressPath).
    const [from, to] = fields;
    out.push({
      ...at,
      from: from.startsWith('/') || isFullAddress(from) ? from : `/${from}`,
      to: /^[/?#]/.test(to) || /^[a-z][a-z0-9+.-]*:/i.test(to) ? to : `/${to}`,
      temporary
    });
  }
  return out;
}
