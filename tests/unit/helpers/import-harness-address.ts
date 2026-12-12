/**
 * Pages read by their address (#5608), as **Import a page by its address** reads them: the page fetched through
 * fetchImportPage with the stylesheets it links to, read by the import reader, and its pictures downloaded for the
 * review through downloadPictures, each over the app's own safeFetch with its checks (controller/posts-import.ts). The
 * web it reaches is a folder of files saved from the site, answered by a server on this computer, every name resolving
 * as a public one: no read reaches a real address.
 *
 * The folder holds each file under the address it came from, `<host>/<path>`, over HTTPS. A file named `index.html`
 * answers its folder's address too (`<host>/about/index.html` is `https://<host>/about/`). A file's name is its
 * address's last part percent-encoded as `encodeURIComponent` writes it, so a query is kept in it
 * (`lake.jpg%3Fscale-down-to%3D512` is `lake.jpg?scale-down-to=512`). Each is sent with the type its extension names.
 *
 * An address that layout can't hold (a page with no extension, `https://site.framer.app/about`, beside the files under
 * `about/`; an `http://` original; a query with a slash in it; a picture sent with a type its name doesn't say) is
 * named in the folder's `addresses.json` (ADDRESSES), by the whole address, with the file that answers it, or with
 * where it redirects. An address with no saved file answers 404, as a missing file does on the web, so a picture that
 * isn't there is counted missing as the review counts it.
 */
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, relative, resolve, sep } from 'node:path';
import type { ParsedSource } from '../../../src/main/posts-import/source';
import { fetchImportPage } from '../../../src/main/posts-import/web-page-fetch';
import { readWebPage } from '../../../src/main/posts-import/web-page';
import { applyDownloads, createDownloadStore, downloadPictures, type DownloadStore } from '../../../src/main/posts-import/download';
import { createFetchImage } from '../../../src/main/sources/fetch-image';
import { ASKED, serve, testNetwork } from '../safe-fetch-harness';
import { HarnessFailure, harnessStep } from './import-harness';

/** The pages a reader links to, as the import reader takes them. */
type ReaderPages = Parameters<typeof readWebPage>[2];

/** The file in a saved site's folder naming the addresses its layout can't hold. */
export const ADDRESSES = 'addresses.json';

/** The type each saved file is sent with, by its extension: what a web server says of it. */
const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf'
};

const typeOf = (name: string) => TYPES[extname(name.split('?')[0]!).toLowerCase()] ?? 'application/octet-stream';

const NOT_FOUND = Buffer.from('<!doctype html><title>Not found</title><h1>Not found</h1>');

/** An address as it is asked for: its fragment, which never leaves the browser, set aside. */
const asked = (address: string) => {
  const u = new URL(address);
  u.hash = '';
  return u.href;
};

/**
 * The addresses a saved file answers, by its path in the folder (`/` between its parts): its own, and its folder's for
 * an `index.html`. Its type is by its name's extension, its query aside.
 */
export function savedAddresses(path: string): { addresses: string[]; type: string } {
  const parts = path.split('/').map((p) => decodeURIComponent(p));
  if (parts.length < 2 || parts.some((p) => !p || p.includes('/')))
    throw new Error(`${path} is not saved as <host>/<path>: name its address in ${ADDRESSES}.`);
  const at = (segments: string[]) => new URL(`https://${segments.join('/')}`).href;
  const name = parts.at(-1)!;
  return { addresses: name === 'index.html' ? [at(parts), at([...parts.slice(0, -1), ''])] : [at(parts)], type: typeOf(name) };
}

/** What a saved site answers an address with: a file and the type it is sent with, or a redirect to another address. */
export type SavedReply = { file: string; type: string } | { redirect: string; status: number };

/** The redirect statuses a saved site may answer with: those safeFetch follows. */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * What `folder`'s `addresses.json` names, checked: each entry answers with a file in the folder (itself, never a link,
 * which a fuzzer's copy would write through) and the type it is sent with, or redirects to the `Location` as written.
 */
function namedAddresses(root: string): Map<string, SavedReply> {
  const named = new Map<string, SavedReply>();
  const at = join(root, ADDRESSES);
  if (!existsSync(at)) return named;
  const all: unknown = JSON.parse(readFileSync(at, 'utf8'));
  if (!all || typeof all !== 'object' || Array.isArray(all)) throw new Error(`${ADDRESSES} in ${root} isn't an object of addresses.`);
  for (const [address, entry] of Object.entries(all as Record<string, unknown>)) {
    const key = asked(address);
    const bad = (why: string) => new Error(`${ADDRESSES} in ${root} answers ${key} ${why}.`);
    if (named.has(key)) throw bad('twice');
    const e = (entry ?? {}) as Record<string, unknown>;
    if (typeof e.redirect === 'string') {
      const status = e.status ?? 301;
      if (typeof status !== 'number' || !REDIRECTS.has(status))
        throw bad(`with a redirect status safeFetch doesn't follow (${String(status)})`);
      if (/[\r\n]/.test(e.redirect)) throw bad('with a redirect that holds a line break');
      named.set(key, { redirect: e.redirect, status });
      continue;
    }
    if (typeof e.file !== 'string') throw bad('with neither a file nor a redirect');
    if (e.type !== undefined && (typeof e.type !== 'string' || /[\r\n]/.test(e.type))) throw bad('with a type that can’t be sent');
    const file = resolve(root, e.file);
    if (!file.startsWith(root + sep) || !existsSync(file) || !lstatSync(file).isFile() || realpathSync.native(file) !== file)
      throw bad(`with ${e.file}, which isn't a file in the folder, by that name`);
    named.set(key, { file, type: (e.type as string | undefined) ?? typeOf(e.file) });
  }
  return named;
}

/**
 * Every address the site saved in `folder` answers, and with what: those `addresses.json` names, then every other file
 * by the address its place in the folder says, unless that address is named.
 */
export function savedSite(folder: string): Map<string, SavedReply> {
  // By its real path, as each file in it is listed, so a named file is known among them however `folder` was written.
  const root = realpathSync.native(folder);
  const site = namedAddresses(root);
  const named = new Set(site.keys());
  const files = new Set([...site.values()].flatMap((r) => ('file' in r ? [r.file] : [])));
  const placed = new Map<string, string>();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    // A link is never a saved file: a fuzzer's copy would write through it.
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const path = relative(root, file).split(sep).join('/');
    // The names file, and a file only a named address answers (`about.html` for `/about`), are no address of their own.
    if (path === ADDRESSES || files.has(file)) continue;
    const { addresses, type } = savedAddresses(path);
    for (const address of addresses) {
      if (named.has(address)) continue;
      const other = placed.get(address);
      if (other) throw new Error(`${file} and ${other} are both saved from ${address}.`);
      placed.set(address, file);
      site.set(address, { file, type });
    }
  }
  return site;
}

/** The file saved from `address` in `folder`, its redirects followed: the page a seed's mutant takes the place of. */
export function savedFile(folder: string, address: string): string {
  const site = savedSite(folder);
  let at = asked(address);
  for (let hops = 0; hops <= 20; hops++) {
    const saved = site.get(at);
    if (saved && 'file' in saved) return saved.file;
    if (!saved) break;
    at = asked(new URL(saved.redirect, at).href);
  }
  throw new Error(`${folder} has no file saved from ${address}.`);
}

/**
 * Read the page at `address` as Import reads one by its address, from the site saved in `folder`: fetched with its
 * stylesheets, read, and its pictures downloaded into a folder of the read's own outside `folder`, which is removed
 * once the read has said what came of each. Each address the read asked for is added to `asking`, in order.
 *
 * A step of the harness's own failing is a HarnessFailure, never a refusal: the folder read, the server started, a
 * request that reached it without the address it was asked by, the page's fetch never reaching it, or the folder for
 * the pictures made or removed.
 */
export async function readSavedPage(folder: string, address: string, pages: ReaderPages, asking: string[] = []): Promise<ParsedSource> {
  // Read before the server starts: an address that can't be read is the harness's to say, with nothing to stop.
  const page = harnessStep(`Reading the address ${address}`, () => asked(address));
  const trace: string[] = [];
  // Every file read before the server starts, so one that can't be read fails here rather than as a cut connection.
  const replies = harnessStep(
    `Reading the site saved in ${folder}`,
    () =>
      new Map(
        [...savedSite(folder)].map(([at, reply]) => [at, 'file' in reply ? { type: reply.type, body: readFileSync(reply.file) } : reply])
      )
  );
  const strays: string[] = [];
  const server = await serve((req, res) => {
    const at = req.headers[ASKED];
    if (typeof at !== 'string') {
      strays.push(req.url ?? '');
      return void res.writeHead(500).end();
    }
    trace.push(at);
    asking.push(at);
    const reply = replies.get(at);
    if (!reply) return void res.writeHead(404, { 'content-type': TYPES['.html']! }).end(NOT_FOUND);
    if ('redirect' in reply) return void res.writeHead(reply.status, { location: reply.redirect }).end();
    res.writeHead(200, { 'content-type': reply.type }).end(reply.body);
  }).catch((e: unknown) => {
    throw new HarnessFailure(`Starting the saved site’s server: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  });
  const web = testNetwork({ port: server.port });
  const signal = new AbortController().signal;
  let root: string | undefined;
  const read = async (): Promise<ParsedSource> => {
    let got;
    try {
      got = await fetchImportPage(address, signal, web.fetch);
    } catch (e) {
      // A page the server was never asked for was never fetched: the harness's network failed, not the reader.
      if (!trace.includes(page))
        throw new HarnessFailure(`${address} never reached the saved site’s server: ${e instanceof Error ? e.message : String(e)}`, {
          cause: e
        });
      throw e;
    }
    const source = await readWebPage(got.html, got.url, pages, undefined, got.styles);
    // Its pictures, all on the web, downloaded as the review's first read downloads them, then what came of each.
    const urls = [...new Set(source.media.flatMap((m) => (m.download && !m.path ? [m.download] : [])))];
    if (urls.length) {
      root = harnessStep('Making a folder for the pictures', () => mkdtempSync(join(tmpdir(), 'so-import-address-')));
      const made = root;
      const store: DownloadStore = await createDownloadStore(made).catch((e: unknown) => {
        throw new HarnessFailure(`Making the pictures’ store in ${made}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
      });
      await downloadPictures(store, urls, { signal, fetchImage: createFetchImage(web.fetch) });
      applyDownloads(source.media, store);
    }
    return source;
  };
  let outcome: { source: ParsedSource } | { error: unknown };
  try {
    outcome = { source: await read() };
  } catch (error) {
    outcome = { error };
  }
  await server.close();
  // A request that reached the server without its address was misrouted, whatever the read made of its reply.
  if (strays.length)
    outcome = { error: new HarnessFailure(`Requests reached the saved site’s server without their address: ${strays.join(', ')}`) };
  if (root)
    try {
      rmSync(root, { recursive: true, force: true });
    } catch (e) {
      // A failure to clean up is the harness's, but never hides the read's own.
      if ('source' in outcome)
        outcome = {
          error: new HarnessFailure(`Removing the pictures downloaded: ${e instanceof Error ? e.message : String(e)}`, { cause: e })
        };
    }
  if ('error' in outcome) throw outcome.error;
  return outcome.source;
}
