/**
 * An Airtable table as a source (#5365): what its settings name it by. A base is named by its ID (`app…`), a table by
 * its ID (`tbl…`) or its name, and an author may paste either from the link Airtable's address bar shows
 * (`https://airtable.com/appXXXXXXXXXXXXXX/tblXXXXXXXXXXXXXX/viw…`).
 */

/** A base's ID as Airtable gives it: `app` and fourteen letters and digits. */
const BASE_ID = /^app[A-Za-z0-9]{14}$/;
/** A table's ID as Airtable gives it: `tbl` and fourteen letters and digits. */
const TABLE_ID = /^tbl[A-Za-z0-9]{14}$/;
/** The most characters a table's name is read with: Airtable keeps them far shorter. */
export const MAX_AIRTABLE_TABLE = 255;

/** The parts of an Airtable link (`airtable.com/app…/tbl…`) that name a base and a table, or null when it is none. */
function linkParts(text: string): { baseId: string; table?: string } | null {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/\.+$/, '');
  if (u.protocol !== 'https:' || (host !== 'airtable.com' && !host.endsWith('.airtable.com'))) return null;
  const steps = u.pathname.split('/').filter(Boolean);
  const at = steps.findIndex((s) => BASE_ID.test(s));
  if (at < 0) return null;
  const next = steps[at + 1];
  return { baseId: steps[at], ...(next && TABLE_ID.test(next) ? { table: next } : {}) };
}

/** The base and the table (by its ID, when it names one) an Airtable link names; null when the text is no such link. */
export const airtableLink = (text: string): { baseId: string; table?: string } | null => linkParts(text);

/** The table an Airtable link names, by its ID; null when the text is no such link. */
export const airtableLinkTable = (text: string): string | null => linkParts(text)?.table ?? null;

/** A base's ID, from the ID itself or an Airtable link that names it; null when it is neither. */
export function airtableBaseId(text: string): string | null {
  const t = text.trim();
  if (BASE_ID.test(t)) return t;
  return linkParts(t)?.baseId ?? null;
}

/**
 * A table as its settings name it, from its ID, its name or an Airtable link that names it (its ID then); null when it
 * is none: blank, too long, or holding a character no name is written with.
 */
export function airtableTable(text: string): string | null {
  const t = text.trim();
  const fromLink = linkParts(t);
  if (fromLink) return fromLink.table ?? null;
  return airtableTableProblem(t) ? null : t;
}

/** Characters no table's name is written with, which would hide what a request names when it is shown: controls and marks that turn or hide text. */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/;

/** What is wrong with a table's ID or name as its settings keep it, or null. */
export function airtableTableProblem(v: unknown): string | null {
  if (typeof v !== 'string' || !v || v !== v.trim() || v.length > MAX_AIRTABLE_TABLE || HIDDEN.test(v) || v === '.' || v === '..')
    return `its table is not a table’s ID or name of up to ${MAX_AIRTABLE_TABLE} characters, such as tblXXXXXXXXXXXXXX or Projects.`;
  return null;
}

/** What is wrong with a base's ID as its settings keep it, or null. */
export function airtableBaseProblem(v: unknown): string | null {
  return typeof v === 'string' && BASE_ID.test(v) ? null : 'its base ID is not one Airtable gives, such as appXXXXXXXXXXXXXX.';
}
