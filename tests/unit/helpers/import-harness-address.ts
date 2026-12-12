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
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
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

/** An entry of `addresses.json`: the file answering the address (by its path in the folder) and its type, or a redirect. */
type NamedAddress = { file: string; type?: string } | { redirect: string; status?: 301 | 302 | 303 | 307 | 308 };

/** What `folder`'s `addresses.json` names, checked: every file in the folder, every redirect a web address. */
function namedAddresses(folder: string): Map<string, SavedReply> {
  const named = new Map<string, SavedReply>();
  const at = join(folder, ADDRESSES);
  if (!existsSync(at)) return named;
  const all = JSON.parse(readFileSync(at, 'utf8')) as Record<string, NamedAddress>;
  for (const [address, entry] of Object.entries(all)) {
    const key = asked(address);
    if (named.has(key)) throw new Error(`${ADDRESSES} in ${folder} names ${key} twice.`);
    if ('redirect' in entry) {
      named.set(key, { redirect: new URL(entry.redirect, key).href, status: entry.status ?? 301 });
      continue;
    }
    const file = resolve(folder, entry.file);
    if (!file.startsWith(resolve(folder) + sep) || !existsSync(file))
      throw new Error(`${ADDRESSES} in ${folder} answers ${key} with ${entry.file}, which isn't a file in the folder.`);
    named.set(key, { file, type: entry.type ?? typeOf(entry.file) });
  }
  return named;
}

/**
 * Every address the site saved in `folder` answers, and with what: those `addresses.json` names, then every other file
 * by the address its place in the folder says, unless that address is named.
 */
export function savedSite(folder: string): Map<string, SavedReply> {
  const site = namedAddresses(folder);
  const named = new Set(site.keys());
  const files = new Set([...site.values()].flatMap((r) => ('file' in r ? [r.file] : [])));
  const placed = new Map<string, string>();
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const path = relative(folder, file).split(sep).join('/');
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

/** The file saved from `address` in `folder`: the page a seed's mutant takes the place of. */
export function savedFile(folder: string, address: string): string {
  const saved = savedSite(folder).get(asked(address));
  if (!saved || !('file' in saved)) throw new Error(`${folder} has no file saved from ${address}.`);
  return saved.file;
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
  const page = asked(address);
  let root: string | undefined;
  const read = async (): Promise<ParsedSource> => {
    let got;
    try {
      got = await fetchImportPage(address, signal, web.fetch);
    } catch (e) {
      // A page the server was never asked for was never fetched: the harness's network failed, not the reader.
      if (!asking.includes(page))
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
    if (strays.length) throw new HarnessFailure(`Requests reached the saved site’s server without their address: ${strays.join(', ')}`);
    return source;
  };
  let outcome: { source: ParsedSource } | { error: unknown };
  try {
    outcome = { source: await read() };
  } catch (error) {
    outcome = { error };
  }
  await server.close();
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
