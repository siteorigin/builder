import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createReadStream, existsSync, lstatSync, promises as fs, type BigIntStats } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { extname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { DOCUMENT_FORMATS } from '@shared/document-files';
import { VIDEO_FORMATS } from '@shared/video-files';
import { AUDIO_FORMATS } from '@shared/audio-files';
import { statusPage } from '@shared/status-page';

/** The downloadable documents a site can link to, and the videos and recordings it plays, as the exported website's preview serves them. */
const documentTypes = Object.fromEntries(
  [...Object.entries(DOCUMENT_FORMATS), ...Object.entries(VIDEO_FORMATS), ...Object.entries(AUDIO_FORMATS)].map(([ext, f]) => [
    `.${ext}`,
    f.mime
  ])
);

/**
 * The one range of bytes a request asks for (`Range: bytes=0-1023`, `bytes=500-`, `bytes=-500`), as a static host
 * answers it: null to send the whole file (no range, one it does not read, or several at once), or 'unsatisfiable'
 * for a range that starts past the end. A video or an audio player asks for ranges to start and to seek (#1899, #1945).
 */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? '').trim());
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) {
    const suffix = Number(m[2]);
    if (!suffix || !size) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : size - 1;
  if (m[2] && end < start) return null;
  if (start >= size) return 'unsatisfiable';
  return { start, end: Math.min(end, size - 1) };
}

/**
 * Loopback previews of exported websites, one listener per export: a later export starts its own, so a proof still
 * open in a browser keeps serving its own files while the author compares it with the next one (issue 212). They all
 * belong to the project that exported them and stop together when it closes.
 */
/** A hidden file or folder's name, which the preview never serves (`.well-known` is published, so it is not one). */
const hidden = (part: string) => part.startsWith('.') && part !== '.' && part !== '..' && part.toLowerCase() !== '.well-known';

export class StaticPreviews {
  private servers = new Map<string, Server>();
  /** Bumped by stopAll, so a listener still binding when the project closed is stopped instead of kept. */
  private generation = 0;

  /**
   * Serve an exported folder over loopback HTTP so it can be previewed as a real static site, under the
   * site's base path when it is published in a sub-folder.
   */
  async serve(root: string, base = '', only?: ReadonlySet<string>): Promise<string> {
    // Compared without case: a disk that folds it can name a delivered file with the spelling of a folder already there.
    const delivered = only && new Set([...only].map((p) => p.toLowerCase()));
    const generation = this.generation;
    // The folder this export was written to. Whatever is at the path later (the folder moved away and another export,
    // or anything else, put there) is not this proof, and is never served under its address.
    const exported = await fs.stat(root, { bigint: true });
    const types: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript',
      '.css': 'text/css',
      '.json': 'application/json',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.woff2': 'font/woff2',
      '.woff': 'font/woff',
      '.ico': 'image/x-icon',
      '.txt': 'text/plain',
      '.xml': 'application/xml',
      '.gif': 'image/gif',
      '.avif': 'image/avif',
      ...documentTypes,
      '.md': 'text/markdown; charset=utf-8',
      '.webmanifest': 'application/manifest+json'
    };
    const answer = async (req: IncomingMessage, res: ServerResponse) => {
      if (!(await sameFolder(root, exported))) {
        res.writeHead(410, PAGE_HEADERS);
        return res.end(MOVED);
      }
      // A static host serves its files and nothing else. A form sent here (a Netlify form posts to its own page) is
      // refused, as such a host refuses it, rather than answered with the page: a 200 is what the form takes for its
      // message delivered, and nothing here delivers it (#1875).
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        req.resume();
        res.writeHead(405, { ...PAGE_HEADERS, allow: 'GET, HEAD' });
        return res.end(NOT_SENT);
      }
      try {
        const url = new URL(req.url ?? '/', 'http://x');
        const pathname = decodeURIComponent(url.pathname);
        if (base && (pathname === '/' || pathname === base)) {
          res.writeHead(301, { location: `${base}/${url.search}` });
          return res.end();
        }
        if (base && !pathname.startsWith(`${base}/`)) throw new Error('outside base');
        // A website folder updated in place (#2300) can hold the author's own files too (a Git repository, a .env): no
        // hidden file or folder is served, but for .well-known, which websites publish.
        if (pathname.split('/').some(hidden)) throw new Error('denied');
        let p = base ? pathname.slice(base.length) : pathname;
        const realRoot = await fs.realpath(root);
        const contained = async (path: string) => {
          const real = await fs.realpath(normalize(join(root, path)));
          const rel = relative(realRoot, real);
          if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('denied');
          // Nor through a link that leads into one.
          if (rel.split(sep).some(hidden)) throw new Error('denied');
          return real;
        };
        let real = await contained(p);
        if ((await fs.stat(real)).isDirectory()) {
          // Pages are folders with an index.html: "/about" redirects to "/about/" as static hosts do.
          if (!p.endsWith('/')) {
            res.writeHead(301, { location: `${url.pathname}/${url.search}` });
            return res.end();
          }
          p += 'index.html';
          real = await contained(p);
        }
        // Nor what Cloudflare Pages runs or routes by and never serves (a password-protected site's check, #2619), by the
        // file the address comes to, however it is spelled.
        if (/^(?:_worker\.js|_worker\.bundle|_routes\.json)(?:\/|$)/i.test(relative(realRoot, real).split(sep).join('/')))
          throw new Error('denied');
        const type = types[extname(real).toLowerCase()] ?? 'application/octet-stream';
        const stat = await fs.stat(real);
        if (!stat.isFile()) throw new Error('not a file');
        // `only`: the files the export delivered, by forward-slash path; anything else in the folder is not the website.
        if (delivered && !delivered.has(relative(realRoot, real).split(sep).join('/').toLowerCase())) throw new Error('not delivered');
        const size = stat.size;
        // Ranges are a GET's alone; one that asks for them only if the file is unchanged (If-Range) gets all of it, as
        // there is no validator here to say it is.
        const range = req.method === 'GET' && req.headers['if-range'] === undefined ? byteRange(req.headers.range, size) : null;
        if (range === 'unsatisfiable') {
          res.writeHead(416, { 'content-range': `bytes */${size}`, 'accept-ranges': 'bytes' });
          return res.end();
        }
        if (range) {
          // Part of a file, as a video or an audio player asks for it to start playing or to seek.
          res.writeHead(206, {
            'content-type': type,
            'content-length': range.end - range.start + 1,
            'content-range': `bytes ${range.start}-${range.end}/${size}`,
            'accept-ranges': 'bytes'
          });
          return await pipeline(createReadStream(real, { start: range.start, end: range.end }), res).catch(() => res.destroy());
        }
        // A HEAD is answered from the file's size, without reading it.
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes' });
          return res.end();
        }
        const data = await fs.readFile(real);
        // Its length said, as a static host says it: what a page check measures of each file is what was sent (#1488).
        res.writeHead(200, { 'content-type': type, 'content-length': data.length, 'accept-ranges': 'bytes' });
        res.end(data);
      } catch {
        const nfPath = join(root, '404.html');
        const nf = existsSync(nfPath) && !lstatSync(nfPath).isSymbolicLink() ? await fs.readFile(nfPath).catch(() => null) : null;
        if (nf) {
          res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
          return res.end(nf);
        }
        res.writeHead(404, PAGE_HEADERS);
        res.end(notFound(req.url ?? '/', base, existsSync(join(root, 'index.html'))));
      }
    };
    // A request that fails past what answer() handles ends there, rather than leaving the page waiting.
    const server = createServer((req, res) => void answer(req, res).catch(() => res.destroy()));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    if (generation !== this.generation) {
      stop(server);
      throw new Error('The project was closed before the preview started.');
    }
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${base}/`;
    this.servers.set(url, server);
    return url;
  }

  /** Stop one preview, e.g. one whose folder a newer export now occupies. */
  stop(url: string) {
    const server = this.servers.get(url);
    if (!server) return;
    this.servers.delete(url);
    stop(server);
  }

  /** Stop every preview, including any still starting. */
  stopAll() {
    this.generation++;
    for (const server of this.servers.values()) stop(server);
    this.servers.clear();
  }

  get size(): number {
    return this.servers.size;
  }
}

/**
 * The preview's own pages (src/shared/status-page.ts), for when it has nothing of the site's to show. Each says it is
 * the export preview speaking, so the fallback 404 is never taken for the site's own design.
 */
const PAGE_HEADERS = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };
const BRAND = { label: 'Export preview' };

const MOVED = statusPage({
  title: 'Preview stopped',
  heading: 'This preview has stopped',
  text: 'This exported website is no longer in the folder it was saved to.',
  next: 'Open a current preview from Export files in the Publish dialog in SiteOrigin Builder.',
  icon: 'unlink',
  tone: 'amber',
  brand: BRAND
});

/** The answer to a form sent to the preview, for anyone who opens it (the form itself shows its own failure). */
const NOT_SENT = statusPage({
  title: 'Form not sent',
  heading: 'Forms cannot be sent from this preview',
  text: 'The export preview only shows the website’s files, so nothing sent from a form here is delivered anywhere, and Netlify Forms only receive messages on a site published on Netlify.',
  next: 'Publish the website, then send the form from the published site to confirm its messages arrive.',
  icon: 'alert',
  tone: 'amber',
  brand: BRAND
});

/** A page the export does not have, when it has no 404.html of its own: with the way back to its home page. */
function notFound(requested: string, base: string, hasHome: boolean): string {
  let path = requested.split(/[?#]/)[0];
  try {
    path = decodeURIComponent(new URL(requested, 'http://x').pathname);
  } catch {
    // An address that does not parse, or is not valid UTF-8, is shown as it was asked for.
  }
  const home = `${base}/`;
  const atHome = path === home || path === base;
  return statusPage({
    title: 'Page not found',
    heading: 'Page not found',
    // What is missing, and that the export has no 404 page of its own; the line under it, when there is one, is what to do.
    text: !hasHome
      ? 'This exported website has no home page.'
      : [
          atHome ? 'The preview couldn’t open this website’s home page' : 'This exported website has no page at ',
          ...(atHome ? [] : [{ code: path }]),
          '. It has no 404 page of its own, so its preview shows this one.'
        ],
    // At home, or without a home page, there is nowhere in the export to send the author, only back to the app.
    next: !hasHome || atHome ? 'Export the website again from SiteOrigin Builder, then open its preview.' : undefined,
    action: hasHome && !atHome ? { label: 'Go to the home page', href: home } : undefined,
    icon: 'unlink',
    brand: BRAND
  });
}

/**
 * Is the folder at `root` still the one that was exported there? By file ID alone: the device number changes when a
 * drive or share is mounted again, and the same folder must keep its preview. A volume without file IDs reports 0 for
 * every folder, which leaves only the check that a folder is still there.
 */
const sameFolder = (root: string, exported: BigIntStats) =>
  fs.stat(root, { bigint: true }).then(
    (now) => now.isDirectory() && now.ino === exported.ino,
    () => false
  );

/** Close the listener and the connections a browser keeps open, so the port is released now. */
function stop(server: Server) {
  server.close();
  server.closeAllConnections();
}
