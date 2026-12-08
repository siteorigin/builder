/**
 * A Google Sheet or a CSV or TSV file on the web as a source (#4556), read in the sync worker. It signs in with nothing,
 * so unlike the API kinds (transport.ts) it may follow a redirect to another server: Google sends its export from
 * googleusercontent.com. Each address on the way, redirects included, is checked as public by what its name resolves to
 * and connected to only where it was checked (safe-fetch), so a link never has the app read this computer or the local
 * network. A sheet that isn't shared answers with Google's sign-in, which is said as what to do about it.
 */
import type { SafeFetchFailure } from '../safe-fetch';
import { csvLink, isGoogleSheetUrl, readSourceTable, TableError, type TableDelimiter } from '@shared/csv-source';
import { AdapterError, type SourceAdapter } from './registry';
import { MAX_RECORDS } from './protocol';

/** The most a sheet's file may be, as sent and once unpacked. */
export const MAX_SHEET_BYTES = 16 * 1024 * 1024;
/** The longest a sheet takes to arrive, its redirects included. */
export const SHEET_TIMEOUT_MS = 60_000;

/** What a hop to Google's sign-in is refused with: the sheet isn't shared with whoever has its link. */
const SIGN_IN = 'sign-in';

/** Whether an address is Google's sign-in, where an unshared sheet's export sends whoever asks. */
const isSignIn = (u: URL) => {
  const host = u.hostname.toLowerCase();
  return host === 'accounts.google.com' || host.endsWith('.accounts.google.com');
};

/** Whether a host is one Google serves a sheet's export from: its own, or where its export redirects. */
const isGoogleHost = (host: string) => {
  const h = host.toLowerCase();
  return h === 'docs.google.com' || h.endsWith('.googleusercontent.com');
};
/** Whether a host is one Google Sheets writes its own exports at (not any file Google serves). */
const isSheetsHost = (host: string) => {
  const h = host.toLowerCase();
  return h === 'docs.google.com' || /^doc-[\w-]+-sheets\.googleusercontent\.com$/.test(h);
};

/**
 * The separator a file is written with, when its address or type says so: a tab for a TSV export, a `.tsv` file or a
 * tab-separated type; a comma for a Google Sheet's CSV export, which Google always writes so (a header with
 * semicolons in its cells is still read by its commas). Undefined: told from its first row.
 */
function fileSeparator(link: string, google: boolean, contentType: string): TableDelimiter | undefined {
  if (/^\s*text\/tab-separated-values\b/i.test(contentType)) return '\t';
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return undefined;
  }
  if (u.searchParams.get('format') === 'tsv' || u.searchParams.get('output') === 'tsv' || /\.tsv$/i.test(u.pathname)) return '\t';
  return google &&
    (u.searchParams.get('format') === 'csv' || u.searchParams.get('output') === 'csv' || /out:csv/.test(u.searchParams.get('tqx') ?? ''))
    ? ','
    : undefined;
}

const NOT_TEXT = 'its file isn’t UTF-8 text and doesn’t say which encoding it is in: save it as CSV UTF-8';

/**
 * A file's text, read strictly, so a cell (an ID above all) is never read as other characters than it was written
 * with: in UTF-16 when its byte order mark says so, else in the encoding its type names, else in UTF-8.
 */
function decode(bytes: Buffer, contentType: string): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true }).decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(bytes.subarray(2));
  const charset = /;\s*charset\s*=\s*"?([\w.:-]+)"?/i.exec(contentType)?.[1];
  let decoder: InstanceType<typeof TextDecoder>;
  try {
    decoder = new TextDecoder(charset ?? 'utf-8', { fatal: true });
  } catch {
    throw new AdapterError(
      'invalid',
      `its file is in an encoding that can’t be read (${(charset ?? '').slice(0, 40)}): save it as CSV UTF-8`
    );
  }
  try {
    return decoder.decode(bytes);
  } catch {
    throw new AdapterError('invalid', charset ? `its file isn’t ${charset.slice(0, 40)} text, as its server says it is` : NOT_TEXT);
  }
}

/** Whether a reply's type says it is a web page, which a CSV or TSV file never is. */
const pageType = (contentType: string) => /^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType);
/**
 * Whether a reply's type says it is a CSV or TSV file, whatever its first bytes look like (`<Name>,id`). Plain text
 * is not enough: a server's error page is often sent as that.
 */
/** Whether a reply's type is plain text: a file whose header starts like a tag (`<Name>,id`) is read, a page is not. */
const plainType = (contentType: string) => /^\s*text\/plain\b/i.test(contentType);
const delimitedType = (contentType: string) => /^\s*(?:text\/(?:csv|tab-separated-values)|application\/csv)\b/i.test(contentType);

/** Why a sheet's file did not arrive, as a reader's error. */
function fetchError(f: SafeFetchFailure, link: boolean): AdapterError {
  // Google's own answer, at its address or where its export was redirected.
  const google = link || isGoogleHost(f.host);
  switch (f.code) {
    case 'refused':
      return f.message === SIGN_IN ? new AdapterError('sheet-private') : new AdapterError('failed', 'its address cannot be read');
    case 'blocked-address':
      return new AdapterError('failed', 'its address leads to this computer or a private network, which a sync never reads');
    case 'blocked-port':
      return new AdapterError('failed', 'its address names a port a sync never reads from');
    case 'invalid-url':
    case 'credentials':
      return new AdapterError('failed', 'its address cannot be read');
    case 'unverifiable':
      return new AdapterError('network', 'its server could not be checked as public from this network');
    case 'not-found':
      return new AdapterError('network', 'its server could not be found');
    case 'too-many-redirects':
      return new AdapterError('failed', 'its address redirects too often');
    case 'http-status': {
      const status = f.status ?? 0;
      if (status === 401 || status === 403)
        return google
          ? new AdapterError('sheet-private')
          : new AdapterError('failed', `the server answered ${status}, so the file isn’t public`);
      if (status === 404)
        return new AdapterError(
          'failed',
          google
            ? 'Google has no sheet at that link: check it, and that the sheet or its tab wasn’t deleted'
            : 'the server has nothing at that address'
        );
      if (status === 429 || status >= 500) return new AdapterError('network', `the server answered ${status}; try again later`);
      return new AdapterError('failed', `the server answered ${status}`);
    }
    case 'too-large':
    case 'compression-ratio':
      return new AdapterError('too-large', 'its file is larger than a sync reads');
    case 'unsupported-content':
    case 'unsupported-encoding':
    case 'invalid-compression':
      return new AdapterError('failed', 'the address sent a file that isn’t a CSV or TSV file');
    case 'tls':
      return new AdapterError('network', 'its server’s security certificate could not be verified');
    case 'timeout':
      return new AdapterError('network', 'it took too long to arrive');
    case 'cancelled':
      return new AdapterError('failed', 'the sync was stopped');
    default:
      return new AdapterError('network');
  }
}

export const csv: SourceAdapter = {
  // It asks nothing through the transport: a converter of its rows may convert them, never ask the server more.
  origin: (config) => {
    try {
      return new URL(config.url ?? '').origin;
    } catch {
      throw new AdapterError('invalid', 'its address cannot be read');
    }
  },
  ownFetch: true,
  blankCells: true,
  async items({ config, signal, safeFetch, table }) {
    // Read as it is saved; a link saved any other way (written by hand) is read as the dialog would save it.
    const link = csvLink(config.url ?? '');
    if (!link.ok)
      throw new AdapterError(
        'failed',
        link.problem.replace(/\.$/, '').replace(/^./, (c) => c.toLowerCase())
      );
    const google = link.google || isGoogleSheetUrl(link.url);
    if (!safeFetch) throw new AdapterError('adapter-unavailable');
    const got = await safeFetch(link.url, {
      maxBytes: MAX_SHEET_BYTES,
      timeoutMs: SHEET_TIMEOUT_MS,
      signal,
      httpsOnly: true,
      maxUrlLength: 8192,
      ports: 'web',
      accept: 'text/csv,text/tab-separated-values,text/plain;q=0.9,*/*;q=0.5',
      checkHop: (u) => (isSignIn(u) ? SIGN_IN : null),
      expect: ['empty', 'text', 'html', 'xml']
    });
    if (!got.ok) throw fetchError(got, google);
    // Part of a file is never the whole of one: rows it leaves out would read as removed.
    if (got.status !== 200) throw new AdapterError('failed', `the server answered ${got.status}, not with the whole file`);
    // A web page in place of the file: by its type, or by its first bytes when its type doesn't say it is delimited text.
    const typed = got.contentType;
    // Google sends a sheet as CSV or TSV, never plain text: its plain text in tags is an error (`AccessDenied`).
    const fromGoogle = google || isGoogleHost(new URL(got.url).hostname);
    if (
      pageType(typed) ||
      (got.sniffed === 'html' && !delimitedType(typed)) ||
      (got.sniffed === 'xml' && !delimitedType(typed) && (fromGoogle || !plainType(typed)))
    )
      throw fromGoogle
        ? new AdapterError('sheet-private')
        : new AdapterError('failed', 'the address sent a web page, not a CSV or TSV file: link to the file itself');
    let read;
    try {
      read = readSourceTable(decode(got.bytes ?? Buffer.alloc(0), typed), {
        // Said by the link, else by where it led (a short link to a Google export or a `.tsv` file).
        separator: fileSeparator(link.url, google, typed) ?? fileSeparator(got.url, isSheetsHost(new URL(got.url).hostname), ''),
        maxRows: MAX_RECORDS
      });
    } catch (e) {
      if (e instanceof TableError) throw new AdapterError(e.tooLarge ? 'too-large' : 'invalid', e.message);
      throw e;
    }
    table?.(read.table);
    return read.records;
  }
};
