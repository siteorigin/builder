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
 * An address with no saved file answers 404, as a missing file does on the web, so a picture that isn't there is
 * counted missing as the review counts it.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, relative } from 'node:path';
import type { ParsedSource } from '../../../src/main/posts-import/source';
import { fetchImportPage } from '../../../src/main/posts-import/web-page-fetch';
import { readWebPage } from '../../../src/main/posts-import/web-page';
import { applyDownloads, createDownloadStore, downloadPictures } from '../../../src/main/posts-import/download';
import { createFetchImage } from '../../../src/main/sources/fetch-image';
import { ASKED, serve, testNetwork } from '../safe-fetch-harness';
import { HarnessFailure, harnessStep } from './import-harness';

/** The pages a reader links to, as the import reader takes them. */
type ReaderPages = Parameters<typeof readWebPage>[2];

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
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf'
};

const NOT_FOUND = Buffer.from('<!doctype html><title>Not found</title><h1>Not found</h1>');

/**
 * The addresses a saved file answers, by its path in the folder (`/` between its parts): its own, and its folder's for
 * an `index.html`. Its type is by its name's extension, its query aside.
 */
export function savedAddresses(path: string): { addresses: string[]; type: string } {
  const parts = path.split('/').map((p) => decodeURIComponent(p));
  if (parts.length < 2 || parts.some((p) => !p || p.includes('/'))) throw new Error(`${path} is not saved as <host>/<path>.`);
  const at = (segments: string[]) => new URL(`https://${segments.join('/')}`).href;
  const name = parts.at(-1)!;
  const type = TYPES[extname(name.split('?')[0]!).toLowerCase()] ?? 'application/octet-stream';
  return { addresses: name === 'index.html' ? [at(parts), at([...parts.slice(0, -1), ''])] : [at(parts)], type };
}

/** A file saved from the web: where it is, and the type it is sent with. */
export interface SavedFile {
  file: string;
  type: string;
}

/** Every file saved in `folder`, by each address it answers. */
export function savedSite(folder: string): Map<string, SavedFile> {
  const site = new Map<string, SavedFile>();
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const { addresses, type } = savedAddresses(relative(folder, file).split('\\').join('/'));
    for (const address of addresses) {
      const other = site.get(address);
      if (other) throw new Error(`${file} and ${other.file} are both saved from ${address}.`);
      site.set(address, { file, type });
    }
  }
  return site;
}

/** The file saved from `address` in `folder`: the page a seed's mutant takes the place of. */
export function savedFile(folder: string, address: string): string {
  const saved = savedSite(folder).get(new URL(address).href);
  if (!saved) throw new Error(`${folder} has no file saved from ${address}.`);
  return saved.file;
}

/**
 * Read the page at `address` as Import reads one by its address, from the site saved in `folder`: fetched with its
 * stylesheets, read, and its pictures downloaded into a folder of the read's own outside `folder`, which is removed
 * once the read has said what came of each. A step of the harness's own failing (the folder read, the server started
 * or stopped) is a HarnessFailure, never a refusal.
 */
export async function readSavedPage(folder: string, address: string, pages: ReaderPages): Promise<ParsedSource> {
  // Every file read before the server starts, so one that can't be read fails here rather than as a cut connection.
  const replies = harnessStep(
    `Reading the site saved in ${folder}`,
    () => new Map([...savedSite(folder)].map(([at, saved]) => [at, { type: saved.type, body: readFileSync(saved.file) }]))
  );
  const server = await serve((req, res) => {
    const reply = replies.get(String(req.headers[ASKED]));
    res.writeHead(reply ? 200 : 404, { 'content-type': reply?.type ?? TYPES['.html']! });
    res.end(reply?.body ?? NOT_FOUND);
  }).catch((e: unknown) => {
    throw new HarnessFailure(`Starting the saved site’s server: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  });
  const web = testNetwork({ port: server.port });
  const signal = new AbortController().signal;
  let root: string | undefined;
  try {
    const page = await fetchImportPage(address, signal, web.fetch);
    const source = await readWebPage(page.html, page.url, pages, undefined, page.styles);
    // Its pictures, all on the web, downloaded as the review's first read downloads them, then what came of each.
    const urls = [...new Set(source.media.flatMap((m) => (m.download && !m.path ? [m.download] : [])))];
    if (!urls.length) return source;
    root = harnessStep('Making a folder for the pictures', () => mkdtempSync(join(tmpdir(), 'so-import-address-')));
    const store = await createDownloadStore(root);
    await downloadPictures(store, urls, { signal, fetchImage: createFetchImage(web.fetch) });
    applyDownloads(source.media, store);
    return source;
  } finally {
    const made = root;
    if (made) harnessStep('Removing the pictures downloaded', () => rmSync(made, { recursive: true, force: true }));
    await server.close();
  }
}
