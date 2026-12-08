/**
 * A Google Sheet or a CSV file on the web as an external source (#4556): the address a link the author pastes is read
 * at, and what the dialog says about a sheet's columns before it is connected. A Google Sheet is read as the CSV file
 * Google exports it as, so every way Google writes a link to one (the editor's, a share link, a published page) is
 * turned into the address of that export, keeping the tab (`gid`) the link names.
 */

/** Google's address for its spreadsheets. */
const GOOGLE_HOST = 'docs.google.com';
/** A spreadsheet's ID, or a published one's (`2PACX-…`), as Google writes them in its links. */
const SHEET_ID = /^[A-Za-z0-9_-]{10,200}$/;
/** A tab's number, as a link names it. */
const GID = /^\d{1,12}$/;

export type CsvLink = { ok: true; url: string; google: boolean } | { ok: false; problem: string };

/** The tab a Google link names: in its query (`?gid=`) or after its `#` (`#gid=`, as the editor writes it). */
function linkGid(u: URL): string | null {
  const q = u.searchParams.get('gid');
  if (q !== null && GID.test(q)) return q;
  const hash = new URLSearchParams(u.hash.replace(/^#/, '')).get('gid');
  return hash !== null && GID.test(hash) ? hash : null;
}

/**
 * The address a link to a Google Sheet or a CSV or TSV file is read at, or why it can't be. Any Google Sheets link (the
 * editor's `…/edit#gid=…`, `/view`, `/htmlview`, a share link, an account's `/u/1/…`, the export itself) becomes its
 * CSV export, `…/export?format=csv&gid=…`; a published sheet's (`/d/e/2PACX-…/pubhtml`) becomes its published CSV,
 * `…/pub?output=csv`. A tab-separated export or a chart query (`gviz/tq?tqx=out:csv`) stays as it is. Any other
 * `https://` address is read as given, without the `#` part, which a server never reads.
 */
export function csvLink(input: string): CsvLink {
  const text = input.trim();
  if (!text) return { ok: false, problem: 'Paste the link to a Google Sheet or a CSV file.' };
  if (text.length > 2048) return { ok: false, problem: 'The link is too long.' };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, problem: 'The link can’t be read. Paste the whole address, starting with https://.' };
  }
  if (u.protocol === 'http:')
    return { ok: false, problem: 'The link must start with https://, so what it sends can’t be changed on the way.' };
  if (u.protocol !== 'https:') return { ok: false, problem: 'The link isn’t a web address. Paste one starting with https://.' };
  if (u.username || u.password) return { ok: false, problem: 'The link holds a user name or password. Remove it, then paste it again.' };
  if (u.hostname.toLowerCase() !== GOOGLE_HOST || !/^\/spreadsheets\//.test(u.pathname)) {
    u.hash = '';
    return { ok: true, url: u.href, google: false };
  }
  // An account's own view of a sheet (`/spreadsheets/u/1/d/…`) is the same sheet.
  const steps = u.pathname
    .replace(/^\/spreadsheets\/u\/\d+\//, '/spreadsheets/')
    .split('/')
    .filter(Boolean);
  const gid = linkGid(u);
  const notASheet = {
    ok: false as const,
    problem: 'The link isn’t to a Google Sheet. Open the sheet, choose Share, and copy its link.'
  };
  if (steps[1] !== 'd') return notASheet;
  if (steps[2] === 'e') {
    // A sheet published to the web: its own address, read as CSV, one tab when the link names one.
    const id = steps[3];
    if (!id || !SHEET_ID.test(id)) return notASheet;
    const out = new URL(`https://${GOOGLE_HOST}/spreadsheets/d/e/${id}/pub`);
    if (gid !== null) {
      out.searchParams.set('gid', gid);
      out.searchParams.set('single', 'true');
    }
    out.searchParams.set('output', u.searchParams.get('output') === 'tsv' ? 'tsv' : 'csv');
    return { ok: true, url: out.href, google: true };
  }
  const id = steps[2];
  if (!id || !SHEET_ID.test(id)) return notASheet;
  // A chart query already asks for CSV (or not, which its own settings say): it is read as written.
  if (steps[3] === 'gviz') {
    u.hash = '';
    return { ok: true, url: u.href, google: true };
  }
  const out = new URL(`https://${GOOGLE_HOST}/spreadsheets/d/${id}/export`);
  out.searchParams.set('format', steps[3] === 'export' && u.searchParams.get('format') === 'tsv' ? 'tsv' : 'csv');
  if (gid !== null) out.searchParams.set('gid', gid);
  return { ok: true, url: out.href, google: true };
}

/** Whether an address is one of Google's for its spreadsheets, as csvLink writes them. */
export const isGoogleSheetUrl = (url: string): boolean => {
  try {
    const u = new URL(url);
    return u.hostname.toLowerCase() === GOOGLE_HOST && u.pathname.startsWith('/spreadsheets/');
  } catch {
    return false;
  }
};
