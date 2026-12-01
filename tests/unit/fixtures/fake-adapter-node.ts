/**
 * A stand-in for the server SvelteKit's adapter-node (6.0.6, templates/sveltekit-brochure) writes around pages and
 * files already in `out/prerendered` and `out/client`, laid out as the adapter lays it out: `index.js` and `handler.js`
 * at the top re-export the server code's own modules in `server/`, which reach the build's settings through the one
 * module the adapter writes once it is built, `adapter-node.js` (its server, its base and app paths, and the tables of
 * files it serves before the server answers), imported as `../adapter-node.js`.
 *
 * The stand-in handler serves those tables' files, then asks the server, as the adapter's does. The site's own server
 * answers 404 at any address, and records that it started (`globalThis.__siteServerStarted`).
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const filesIn = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/')).sort() : [];

/**
 * `bypass`: a handler that serves the files on disk itself instead of through the settings module's tables, as a server
 * built otherwise would.
 */
export function writeAdapterNodeBuild(out: string, base: string, opts: { bypass?: boolean } = {}): void {
  const mount = base.split('/').filter(Boolean);
  const entries = (files: string[], key: (file: string) => string) => files.map((file) => [key(file), { file, size: 0 }]);
  const assets = { entries: entries(filesIn(join(out, 'client', ...mount)), (f) => `${base}/${f}`), aliases: [] };
  const pages = filesIn(join(out, 'prerendered', ...mount));
  const prerendered = { entries: entries(pages, (f) => (f === 'index.html' ? `${base}/` : f.endsWith('/index.html') ? `${base}/${f.slice(0, -'index.html'.length)}` : `${base}/${f}`)), aliases: [] };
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
	async respond() {
		return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
	}
};
`
  );
  writeFileSync(
    join(out, 'server', 'handler.js'),
    `import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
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
	const response = await server.respond(new Request(new URL(req.url, 'http://127.0.0.1'), { method: req.method }), { getClientAddress: () => '127.0.0.1' });
	res.statusCode = response.status;
	response.headers.forEach((value, name) => res.setHeader(name, value));
	res.end(Buffer.from(await response.arrayBuffer()));
};
`
  );
  // What `node index.js` starts: the same handler, through the same settings module.
  writeFileSync(join(out, 'server', 'adapter-index.js'), `import { handler } from './handler.js';\nexport { handler };\n`);
  writeFileSync(join(out, 'index.js'), `export * from './server/adapter-index.js';\n`);
  writeFileSync(join(out, 'handler.js'), `export * from './server/handler.js';\n`);
}
