/**
 * A stand-in for the server SvelteKit's adapter-node (6.0.6, templates/sveltekit-brochure) writes around pages and
 * files already in `out/prerendered` and `out/client`, laid out as the adapter lays it out: `index.js` and `handler.js`
 * at the top re-export the server code's own modules in `server/`, which reach the build's settings through the one
 * module the adapter writes once it is built, `adapter-node.js` (its server, its base and app paths, and the tables of
 * files it serves before the server answers), imported as `../adapter-node.js`.
 *
 * The stand-in handler serves those tables' files, then asks the server with the request's headers and body, as the
 * adapter's does. The site's own server answers `<base>/api/echo` with the method and body it was sent (saying it may
 * be cached, as an endpoint can), and 404 at any other address, and records that it started
 * (`globalThis.__siteServerStarted`) and each request it answered (`globalThis.__siteServerAnswered`).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const filesIn = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/')).sort() : [];

/**
 * `bypass`: a handler that serves the files on disk itself instead of through the settings module's tables, as a server
 * built otherwise would. `listen`: `index.js` starts the server as the adapter's does, rather than only giving its
 * handler: one listen() on SOCKET_PATH, or on HOST (every address) and PORT (3000), saying where as the adapter says it,
 * after awaiting at its top level, so only import() can load it.
 */
export function writeAdapterNodeBuild(out: string, base: string, opts: { bypass?: boolean; listen?: boolean } = {}): void {
  const mount = base.split('/').filter(Boolean);
  // Each file's size and hash, as the adapter measures them.
  const measured = (root: string, file: string) => {
    const bytes = readFileSync(join(root, file));
    return { file, size: bytes.length, etag: createHash('sha256').update(bytes).digest('base64url') };
  };
  const entries = (root: string, files: string[], key: (file: string) => string) => files.map((file) => [key(file), measured(root, file)]);
  const clientRoot = join(out, 'client', ...mount);
  const assets = { entries: entries(clientRoot, filesIn(clientRoot), (f) => `${base}/${f}`), aliases: [] };
  const pagesRoot = join(out, 'prerendered', ...mount);
  const pages = filesIn(pagesRoot);
  const prerendered = { entries: entries(pagesRoot, pages, (f) => (f === 'index.html' ? `${base}/` : f.endsWith('/index.html') ? `${base}/${f.slice(0, -'index.html'.length)}` : `${base}/${f}`)), aliases: [] };
  mkdirSync(join(out, 'server'), { recursive: true });
  writeFileSync(
    join(out, 'adapter-node.js'),
    [
      `import { dirname } from 'node:path';`,
      `import { fileURLToPath } from 'node:url';`,
      `export { server } from './server/server.js';`,
      `export const dir = dirname(fileURLToPath(import.meta.url));`,
      `export const base = ${JSON.stringify(base)};`,
      // SvelteKit's app path carries the base path (shop/_app under /shop).
      `export const app_path = ${JSON.stringify(base ? `${base.slice(1)}/_app` : '_app')};`,
      `export const origin = undefined;`,
      `export const env_prefix = "";`,
      `export const mime_types = {};`,
      `export const assets = JSON.parse(${JSON.stringify(JSON.stringify(assets))});`,
      `export const prerendered_assets = JSON.parse(${JSON.stringify(JSON.stringify(prerendered))});`
    ].join('\n')
  );
  writeFileSync(
    join(out, 'server', 'server.js'),
    `export const server = {
	async init() {
		globalThis.__siteServerStarted = true;
	},
	async respond(request) {
		(globalThis.__siteServerAnswered ??= []).push(request.method + ' ' + new URL(request.url).pathname);
		if (new URL(request.url).pathname === ${JSON.stringify(`${base}/api/echo`)}) return new Response(JSON.stringify({ method: request.method, body: await request.text() }), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=600', 'cdn-cache-control': 'public, max-age=600', 'surrogate-control': 'max-age=600', 'edge-control': 'cache-maxage=600s' } });
		return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
	}
};
`
  );
  writeFileSync(
    join(out, 'server', 'handler.js'),
    `import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { server, dir, base, assets, prerendered_assets } from '../adapter-node.js';

await server.init({ env: process.env });
const files = new Map();
for (const [root, table] of [['client', assets], ['prerendered', prerendered_assets]]) {
	for (const [key, entry] of table.entries) if (!files.has(key)) files.set(key, join(dir, root + base, entry.file));
	for (const [alias, key] of table.aliases) if (!files.has(alias) && files.has(key)) files.set(alias, files.get(key));
}

export const handler = async (req, res) => {
	let { pathname } = new URL(req.url, 'http://x');
	try {
		pathname = decodeURIComponent(pathname);
	} catch {}
	const file = files.get(pathname) ?? (${JSON.stringify(!!opts.bypass)} ? [join(dir, 'prerendered', pathname, pathname.endsWith('/') ? 'index.html' : ''), join(dir, 'client', pathname)].find((f) => existsSync(f) && statSync(f).isFile()) : undefined);
	if (file && (req.method === 'GET' || req.method === 'HEAD')) {
		res.statusCode = 200;
		res.setHeader('content-type', file.endsWith('.html') ? 'text/html' : 'application/octet-stream');
		return res.end(req.method === 'HEAD' ? undefined : readFileSync(file));
	}
	const headers = new Headers();
	for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
	const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Readable.toWeb(req);
	const response = await server.respond(new Request(new URL(req.url, process.env.ORIGIN || 'http://127.0.0.1'), { method: req.method, headers, body, duplex: 'half' }), { getClientAddress: () => '127.0.0.1' });
	res.statusCode = response.status;
	response.headers.forEach((value, name) => res.setHeader(name, value));
	res.end(req.method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()));
};
`
  );
  // What `node index.js` starts: the same handler, through the same settings module.
  const listens = `import { createServer } from 'node:http';
import { format } from 'node:url';
import { handler } from './handler.js';

export const path = process.env.SOCKET_PATH || false;
export const host = process.env.HOST || '0.0.0.0';
export const port = process.env.PORT || (!path && '3000');
await Promise.resolve();
const server = createServer(handler);
server.listen({ path, host, port }, () => {
	const at = server.address();
	console.log('Listening on ' + (path || (at && typeof at === 'object' ? format({ protocol: 'http:', hostname: at.address, port: at.port }) : format({ protocol: 'http:', hostname: host, port: String(port) }))));
});
export { handler, server };
`;
  writeFileSync(join(out, 'server', 'adapter-index.js'), opts.listen ? listens : `import { handler } from './handler.js';\nexport { handler };\n`);
  writeFileSync(join(out, 'index.js'), `export * from './server/adapter-index.js';\n`);
  writeFileSync(join(out, 'handler.js'), `export * from './server/handler.js';\n`);
}
