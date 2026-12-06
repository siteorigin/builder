/**
 * Where each host's SvelteKit adapter leaves a full site's build (#2523, #2524), read into the parts the publish runner
 * takes (provider.ts, StagedServerBuild): the files the host serves as they are, its server code with the modules it
 * starts from, and the host's own configuration. Each layout is the locked adapter's (templates/sveltekit-brochure):
 *
 * - Vercel (adapter-vercel): `.vercel/output/`, the Build Output API: `static/` (pages and client files under the
 *   site's base path), `functions/<name>.func/` (each function's bundle, its `.vc-config.json` naming its handler) and
 *   `config.json` (the routes).
 * - Netlify (adapter-netlify): `build/` (pages and client files) and `.netlify/v1/` (the Frameworks API: its functions,
 *   the server they import, and `config.json`).
 * - Cloudflare (adapter-cloudflare): a Worker with static assets, `.svelte-kit/cloudflare/client/` (the assets) and
 *   `.svelte-kit/cloudflare/worker/` (`index.js`, its server, and `wrangler.json`), with `.wrangler/deploy/config.json`
 *   at the project's top pointing Wrangler at that configuration.
 * - A web server (adapter-node, #3337): `build/`, made a Node.js app's own folder (node-server-layout.ts): `client/` and
 *   `prerendered/` (the files visitors are served, each under the site's base path), the server code around them, and
 *   the startup file and package.json written here (webServerBuild).
 *
 * Nothing in a build may be a link (serverArtifact refuses them), so what an adapter writes as one is settled here
 * first: Vercel's alias of a function for each route (vercelAliases). Nothing here depends on Electron.
 */
import { promises as fs } from 'node:fs';
import { join, posix, resolve, sep } from 'node:path';
import { NODE_SERVER_MIN_VERSION } from '@shared/deploy-target';
import type { HostingProviderId } from '@shared/hosting';
import { NODE_APP_RELEASE_FILE, NODE_APP_RELEASE_HEADER, NODE_SERVER_SERVED_DIRS, WEB_SERVER_STARTUP_FILE } from '@shared/web-server-app';
import { isPrivateFileName } from '../project/private-files';
import { nodeServerLayoutProblem } from './node-server-layout';
import { MAX_DEPLOY_FILES } from './publish';
import type { StagedServerBuild } from './provider';

/** Each host as a build's messages name it: Cloudflare's full site is a Worker, never a Pages project. */
export const SERVER_HOST_NAMES: Record<HostingProviderId, string> = {
  vercel: 'Vercel',
  netlify: 'Netlify',
  cloudflare: 'Cloudflare Workers',
  'web-server': 'your web server'
};

/** A full site's build, found where its adapter left it in the staged project. */
export interface LocatedServerBuild {
  build: StagedServerBuild;
  /** The folder its served files are in, at the site's root (the site's base path is a folder inside it): on a web server, the build's own folder, which keeps them apart (`served`). */
  assetsRoot: string;
  /** Where SvelteKit's client files and its prerendered pages are served from, at the site's root: `assetsRoot` for both, but on a web server. */
  served: { client: string; prerendered: string };
  /** Every module of its server code and configuration (absolute paths): searched for editor-only code as its pages are. */
  code: string[];
}

/** Why a host's build cannot be handed over: said to the author as the publish's stop. */
export class ServerBuildError extends Error {}

const POSIX = (rel: string) => rel.split(sep).join('/');

/**
 * Every file below `dir`, relative to it with forward slashes and sorted: a link, or anything that is no plain file or
 * folder, stops it. `skip` leaves out a file (by its relative path) and everything below a folder it names.
 */
async function plainFiles(dir: string, shown: string, skip: (rel: string, folder: boolean) => boolean = () => false): Promise<string[]> {
  const st = await fs.lstat(dir).catch(() => null);
  if (!st?.isDirectory())
    throw new ServerBuildError(`The website’s server build has no ${shown} folder, so it was not published. Publish again.`);
  const out: string[] = [];
  const walk = async (rel: string) => {
    for (const e of await fs.readdir(rel ? join(dir, rel) : dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (skip(r, e.isDirectory())) continue;
      if (e.isDirectory()) await walk(r);
      else if (e.isFile()) out.push(r);
      else throw new ServerBuildError(`The website’s server build has ${shown}/${r}, which is not a plain file, so it was not published.`);
      if (out.length > MAX_DEPLOY_FILES)
        throw new ServerBuildError(`The built website has more than ${MAX_DEPLOY_FILES} files, more than can be published directly.`);
    }
  };
  await walk('');
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function readJson(file: string, shown: string): Promise<Record<string, unknown>> {
  try {
    const v = JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // Said below.
  }
  throw new ServerBuildError(`The website’s server build has no readable ${shown}, so it was not published. Publish again.`);
}

/** Whether `rel` (forward slashes) stays below its folder: no `..`, nothing absolute. */
const inside = (rel: string) => rel !== '' && !rel.startsWith('/') && !rel.split('/').includes('..') && !rel.includes('\\');

/**
 * adapter-vercel gives every server-rendered route a link to the function that runs it (`functions/<route>.func`, and
 * `functions/<route>/__data.json.func` inside), for Vercel's logs, and points the route at it in config.json. A
 * deployment is plain files. When every link leads to one function (every route with the same settings, as a
 * generated site's are), each route is pointed at that function and the links are removed: whatever Vercel matched,
 * by a route or by a link's own path, the same code answers. When they lead to several (routes with Vercel settings of
 * their own), a link's own path can be the only thing that tells them apart, so each link becomes a copy of its
 * function instead. Incremental static regeneration (a route's `isr` config) names its function by the link's path,
 * so a build that uses it is refused. A link anywhere else, or one leading out of the functions or to no function,
 * stops the build.
 */
export async function vercelAliases(output: string): Promise<void> {
  const functions = join(output, 'functions');
  const links = new Map<string, string>();
  const isr: string[] = [];
  const walk = async (rel: string) => {
    for (const e of await fs.readdir(rel ? join(functions, rel) : functions, { withFileTypes: true }).catch(() => [])) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) {
        if (!r.endsWith('.func'))
          throw new ServerBuildError(
            `The website’s server build has functions/${r}, a link where Vercel needs a plain file, so it was not published.`
          );
        const to = POSIX(
          posix.relative(
            functions.split(sep).join('/'),
            resolve(join(functions, rel), await fs.readlink(join(functions, r)))
              .split(sep)
              .join('/')
          )
        );
        const target = await fs.lstat(join(functions, ...to.split('/'))).catch(() => null);
        if (!inside(to) || !to.endsWith('.func') || !target?.isDirectory())
          throw new ServerBuildError(
            `The website’s server build has functions/${r}, which does not lead to one of its functions, so it was not published.`
          );
        links.set(r.slice(0, -'.func'.length), to.slice(0, -'.func'.length));
      } else if (e.isDirectory() && !e.name.endsWith('.func')) await walk(r);
      else if (e.isFile() && r.endsWith('.prerender-config.json')) isr.push(r);
    }
  };
  await walk('');
  if (isr.length)
    throw new ServerBuildError(
      'The website uses incremental static regeneration (a route’s isr setting), which publishing to Vercel from the app does not support yet. Remove the setting, then publish again.'
    );
  if (!links.size) return;
  if (new Set(links.values()).size > 1) {
    for (const [link, to] of links) {
      const at = join(functions, ...`${link}.func`.split('/'));
      await fs.unlink(at);
      await fs.cp(join(functions, ...`${to}.func`.split('/')), at, { recursive: true, verbatimSymlinks: true });
    }
    return;
  }
  const configFile = join(output, 'config.json');
  const config = await readJson(configFile, 'config.json');
  if (!Array.isArray(config.routes))
    throw new ServerBuildError('The website’s server build has no readable config.json, so it was not published. Publish again.');
  // Only the routes to functions, which come after Vercel's own files are looked for (`handle: filesystem`): a rule
  // before it that rewrites a page's address to its other spelling is no route to a function, whatever it names.
  const routes = config.routes as unknown[];
  const filesystem = routes.findIndex((r) => !!r && typeof r === 'object' && (r as { handle?: unknown }).handle === 'filesystem');
  config.routes = routes.map((route, i) => {
    if (i <= filesystem || !route || typeof route !== 'object' || typeof (route as { dest?: unknown }).dest !== 'string') return route;
    const dest = (route as { dest: string }).dest;
    const q = dest.indexOf('?');
    const path = q < 0 ? dest : dest.slice(0, q);
    // The site's root route is linked as `index.func`, and routed to as `/`.
    const name = path.replace(/^\//, '');
    const real = links.get(name || 'index');
    return real === undefined ? route : { ...route, dest: `/${real}${q < 0 ? '' : dest.slice(q)}` };
  });
  // Written beside it and moved into its place: a file linked to one elsewhere (a hard link) is replaced, never written through.
  const written = `${configFile}.siteorigin-${process.pid}`;
  await fs.writeFile(written, `${JSON.stringify(config, null, '\t')}\n`);
  await fs.rename(written, configFile);
  for (const link of links.keys()) await fs.unlink(join(functions, ...`${link}.func`.split('/')));
  // The folders the links were made in (a route's own, for its data link), when nothing else is left in them.
  const dirs = [...links.keys()]
    .flatMap((l) => l.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/')))
    .filter((d) => !d.endsWith('.func'));
  for (const d of [...new Set(dirs)].sort((a, b) => b.length - a.length))
    await fs.rmdir(join(functions, ...d.split('/'))).catch(() => undefined);
}

/**
 * The handler of a function adapter-vercel built on Windows, as the function holds it: adapter-vercel 7 writes it with
 * backslashes and measures it from the drive's root written twice (`C:\C:\…`), so it climbs out of the function
 * (`..\..\..\Users\me\site\.svelte-kit\vercel-tmp\fn\index.js`). A function folder keeps its files as they
 * were below the project, so the longest end of that path that is one of `files` (the function's own, with forward
 * slashes) is its handler. Null for a handler with no backslash, or one no file of the function ends.
 */
export function windowsHandler(handler: string, files: readonly string[]): string | null {
  if (!handler.includes('\\')) return null;
  const parts = handler.split(/[\\/]+/).filter((p) => p !== '' && p !== '.' && p !== '..');
  for (let i = 0; i < parts.length; i++) {
    const end = parts.slice(i).join('/');
    if (files.includes(end)) return end;
  }
  return null;
}

async function vercelBuild(project: string): Promise<LocatedServerBuild> {
  const root = join(project, '.vercel', 'output');
  // Settling Vercel's links writes in its output: only ever in plain folders of the staged project, never through a
  // link to somewhere else.
  for (const [at, shown, file] of [
    [join(project, '.vercel'), '.vercel', false],
    [root, '.vercel/output', false],
    [join(root, 'functions'), '.vercel/output/functions', false],
    [join(root, 'config.json'), '.vercel/output/config.json', true]
  ] as const) {
    const st = await fs.lstat(at).catch(() => null);
    if (st && (file ? !st.isFile() : !st.isDirectory()))
      throw new ServerBuildError(
        `The website’s server build has ${shown}, which is not a plain ${file ? 'file' : 'folder'}, so it was not published.`
      );
  }
  const config = await readJson(join(root, 'config.json'), '.vercel/output/config.json');
  if (config.version !== 3)
    throw new ServerBuildError(
      'The website’s server build is not one Vercel’s Build Output API reads (version 3), so it was not published. Publish again.'
    );
  await vercelAliases(root);
  const assets = await plainFiles(join(root, 'static'), '.vercel/output/static');
  const functions = await plainFiles(join(root, 'functions'), '.vercel/output/functions');
  // Each function's settings are Vercel's configuration; the rest of its bundle is its code.
  const settings = functions.filter((f) => posix.basename(f) === '.vc-config.json');
  const server = functions.filter((f) => !settings.includes(f));
  const entries: string[] = [];
  for (const s of settings) {
    const file = join(root, 'functions', ...s.split('/'));
    const vc = await readJson(file, `.vercel/output/functions/${s}`);
    let { handler } = vc;
    const fn = posix.dirname(s);
    // Built on Windows: the handler as the function holds it, written back as Vercel reads it.
    const recovered =
      typeof handler === 'string'
        ? windowsHandler(
            handler,
            server.filter((f) => f.startsWith(`${fn}/`)).map((f) => f.slice(fn.length + 1))
          )
        : null;
    if (recovered) {
      handler = recovered;
      // Beside it and moved into its place, as the routes are: never written through a hard link.
      const written = `${file}.siteorigin-${process.pid}`;
      await fs.writeFile(written, JSON.stringify({ ...vc, handler }, null, '\t'));
      await fs.rename(written, file);
    }
    const entry = typeof handler === 'string' && inside(handler) ? posix.join(fn, handler) : '';
    if (!server.includes(entry))
      throw new ServerBuildError(
        `The website’s server build has a function (${posix.dirname(s)}) without the module it starts from, so it was not published. Publish again.`
      );
    entries.push(entry);
  }
  if (!entries.length) throw new ServerBuildError('The website’s server build has no function, so it was not published. Publish again.');
  return {
    build: {
      provider: 'vercel',
      root,
      assets: { dir: 'static', files: assets },
      server: { dir: 'functions', entries, files: server },
      config: { dir: '', files: ['config.json', ...settings.map((s) => `functions/${s}`)] }
    },
    assetsRoot: join(root, 'static'),
    served: { client: join(root, 'static'), prerendered: join(root, 'static') },
    code: [...server, ...settings].map((f) => join(root, 'functions', ...f.split('/')))
  };
}

async function netlifyBuild(project: string): Promise<LocatedServerBuild> {
  const v1 = join(project, '.netlify', 'v1');
  const assets = await plainFiles(join(project, 'build'), 'build');
  const files = await plainFiles(v1, '.netlify/v1');
  if (!files.includes('config.json'))
    throw new ServerBuildError('The website’s server build has no .netlify/v1/config.json, so it was not published. Publish again.');
  const server = files.filter((f) => f !== 'config.json');
  // Netlify starts a function from each module in functions/ (and edge-functions/), which import the rest.
  const entries = server.filter((f) => /^(edge-)?functions\/[^/]+\.m?js$/.test(f));
  if (!entries.length) throw new ServerBuildError('The website’s server build has no function, so it was not published. Publish again.');
  return {
    build: {
      provider: 'netlify',
      root: project,
      assets: { dir: 'build', files: assets },
      server: { dir: '.netlify/v1', entries, files: server },
      config: { dir: '.netlify/v1', files: ['config.json'] }
    },
    assetsRoot: join(project, 'build'),
    served: { client: join(project, 'build'), prerendered: join(project, 'build') },
    code: files.map((f) => join(v1, ...f.split('/')))
  };
}

/** Wrangler's local values for a Worker's variables (`.dev.vars`), as private as `.env`: never part of what is published. */
const DEV_VARS = /^\.dev\.vars(\..*)?$/i;

async function cloudflareBuild(project: string): Promise<LocatedServerBuild> {
  const out = join(project, '.svelte-kit', 'cloudflare');
  const worker = join(out, 'worker');
  const assets = await plainFiles(join(out, 'client'), '.svelte-kit/cloudflare/client');
  const files = await plainFiles(worker, '.svelte-kit/cloudflare/worker', (rel) => DEV_VARS.test(posix.basename(rel)));
  if (!files.includes('index.js'))
    throw new ServerBuildError(
      'The website’s server build has no Worker (.svelte-kit/cloudflare/worker/index.js), so it was not published. Publish again.'
    );
  if (!files.includes('wrangler.json'))
    throw new ServerBuildError(
      'The website’s server build has no .svelte-kit/cloudflare/worker/wrangler.json, so it was not published. Publish again.'
    );
  const settings = await readJson(join(worker, 'wrangler.json'), '.svelte-kit/cloudflare/worker/wrangler.json');
  const assetsDir =
    settings.assets && typeof settings.assets === 'object' ? (settings.assets as { directory?: unknown }).directory : undefined;
  // The Worker and its assets are where the configuration says, which is where they are listed from here.
  if (settings.main !== 'index.js' || typeof assetsDir !== 'string' || resolve(worker, assetsDir) !== join(out, 'client'))
    throw new ServerBuildError(
      'The website’s Worker configuration does not name the Worker and its assets the build made, so it was not published. Publish again.'
    );
  // Wrangler finds that configuration through the deploy file the build leaves at the project's top.
  const pointer = await readJson(join(project, '.wrangler', 'deploy', 'config.json'), '.wrangler/deploy/config.json');
  if (
    typeof pointer.configPath !== 'string' ||
    resolve(project, '.wrangler', 'deploy', pointer.configPath) !== join(worker, 'wrangler.json')
  )
    throw new ServerBuildError(
      'The website’s .wrangler/deploy/config.json does not lead to the Worker the build made, so it was not published. Publish again.'
    );
  const server = files.filter((f) => f !== 'wrangler.json');
  return {
    build: {
      provider: 'cloudflare',
      root: project,
      assets: { dir: '.svelte-kit/cloudflare/client', files: assets },
      server: { dir: '.svelte-kit/cloudflare/worker', entries: ['index.js'], files: server },
      config: { dir: '', files: ['.svelte-kit/cloudflare/worker/wrangler.json', '.wrangler/deploy/config.json'] }
    },
    assetsRoot: join(out, 'client'),
    served: { client: join(out, 'client'), prerendered: join(out, 'client') },
    code: files.map((f) => join(worker, ...f.split('/')))
  };
}

/** How long a stale server (#3382) waits for the requests it has open before it exits all the same. */
const LEAVE_MS = 10_000;

/**
 * The startup file of a Node.js server's build for a web server (WEB_SERVER_STARTUP_FILE). cPanel's Node.js apps are
 * started by Phusion Passenger, or on LiteSpeed hosts by its lsnode.js, which both load the file with require() and
 * take over the server's first listen() for a socket of their own, whatever port it asks for. So it starts the server
 * as `node index.js` does, by importing it: require() can't load adapter-node's index, which awaits at its top. It
 * exports nothing, since LiteSpeed calls an exported listen() on port 3000 in place of its socket. Started by hand
 * (`node app.cjs`), the server listens on PORT, or 3000, as adapter-node's does.
 *
 * It also answers whether the server runs the release a publish named (#3340, web-server-release.ts): the release file
 * the publish wrote beside the restart file (NODE_APP_RELEASE_FILE) is read once, before the server loads, and a
 * request proving it holds that file's key gets the server's signed word in a header of its answer, which is otherwise
 * the site's own. A request without that proof is left alone, so nothing new is served and nothing names Builder.
 * Without the file, nothing is answered. The steps match releaseAnswer's (web-server-release.ts).
 *
 * A server that finds itself stale leaves (#3382): LiteSpeed's lsnode keeps sending requests to the process it has,
 * whatever restarts the app is asked for, until that process exits. So when a release check proves it holds the key and
 * asks about the release the folder's release file names now, read again then, and that isn't the release the server
 * started with, the server answers it, then stops taking connections, finishes the requests it has open (closing each
 * connection once its answer is sent, never part-way through), and exits, held LEAVE_MS at most by a request that
 * doesn't end, which is cut then. The host starts a fresh process, which reads the new release, at the next request.
 * Nothing else sets it off: not a request without the key's proof, nor a check about a release the folder doesn't
 * name (a publish since, one still writing the file, or one rolled back before the check's answer is done with).
 */
export const WEB_SERVER_STARTUP = `// Starts this website's Node.js server (index.js) for a host that loads its startup file with require(), as Phusion
// Passenger and LiteSpeed do for cPanel's Node.js apps, giving it a socket of their own. Started by hand
// (node ${WEB_SERVER_STARTUP_FILE}), it listens on PORT, or 3000.
const { createHmac, timingSafeEqual } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { Server: NetServer } = require('node:net');
const { join } = require('node:path');

// The release the folder names, as the last publish that put the server here wrote it; null without one.
const named = () => {
	try {
		const { key, release } = JSON.parse(readFileSync(join(__dirname, ${JSON.stringify(NODE_APP_RELEASE_FILE)}), 'utf8'));
		if (typeof key === 'string' && /^[0-9a-f]{64}$/.test(key) && typeof release === 'string' && /^[0-9a-f]{32}$/.test(release)) return { key, release };
	} catch {}
	return null;
};
// The release this server runs, read once before the server loads: it answers whoever holds the file's key, and no
// one else, whether a release they ask about is that one.
const own = named();
const mac = (...parts) => createHmac('sha256', Buffer.from(own.key, 'hex')).update(parts.join('\\0')).digest('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
// The signed answer to a request that proves it holds the key, whether this server runs the release it asks about,
// and a way to tell whether it asks about another one.
const answer = (asked) => {
	const [nonce = '', compare = '', proof = ''] = asked.split('.');
	if (!/^[0-9a-f]{32}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(proof) || !same(proof, mac('ask', nonce))) return null;
	const asks = (release) => same(compare, mac('compare', nonce, release));
	const runs = asks(own.release);
	return { signed: mac('answer', nonce, runs ? 'same' : 'different'), runs, asks };
};

// Once a check for the release the folder names finds this server runs another, it leaves: the host keeps sending
// requests to a process it has, however the app is asked to restart, and starts a fresh one at the next request once
// this one has exited.
const LEAVE_MS = ${LEAVE_MS};
let leaving = false;
// Each connection the server has, with the answer under way on it (null between requests), so that leaving closes
// each one once its answer is sent, never part-way through.
const connections = new Map();
const track = (socket) => {
	if (connections.has(socket)) return;
	connections.set(socket, null);
	socket.once('close', () => connections.delete(socket));
};
// Closed once what is written to it has gone.
const end = (socket) => {
	try {
		socket.destroySoon();
	} catch {}
};
const leave = (server) => {
	if (leaving) return;
	leaving = true;
	process.stderr.write('A newer version of this app was published: this process finishes the requests it has open, then exits, so the next request starts the new one.\\n');
	const exit = () => process.exit(0);
	// A request that doesn't end holds the server LEAVE_MS at most.
	setTimeout(() => {
		try {
			server.closeAllConnections();
		} catch {}
		exit();
	}, LEAVE_MS);
	try {
		// net's close, not http's: that one also ends each connection it finds idle, including one whose answer is
		// written but not yet sent.
		NetServer.prototype.close.call(server, exit);
	} catch {
		return exit();
	}
	for (const [socket, res] of connections) {
		// Between requests, closed now; one taken over by an upgrade (no longer read as HTTP) is left to the app.
		if (!res) {
			if (socket.parser) end(socket);
		}
		// Answered with Connection: close; one already begun is closed once sent.
		else if (!res.headersSent) res.shouldKeepAlive = false;
	}
};

import('./index.js').then(
	({ server }) => {
		try {
			if (!own || !server || typeof server.prependListener !== 'function') return;
			server.prependListener('connection', track);
			server.prependListener('request', (req, res) => {
				const socket = req.socket;
				track(socket);
				connections.set(socket, res);
				res.once('finish', () => {
					// A later answer already under way on the connection closes it in its turn.
					if (connections.get(socket) !== res) return;
					connections.set(socket, null);
					if (leaving) end(socket);
				});
				// Leaving: a request on a connection already open is answered, and its connection closed.
				if (leaving) res.shouldKeepAlive = false;
				const asked = req.method === 'OPTIONS' ? req.headers[${JSON.stringify(NODE_APP_RELEASE_HEADER)}] : undefined;
				if (typeof asked !== 'string') return;
				try {
					const said = answer(asked);
					if (!said) return;
					res.setHeader(${JSON.stringify(NODE_APP_RELEASE_HEADER)}, said.signed);
					if (said.runs) return;
					// Asked by the key this server holds about the release the folder names now: anything else (a release
					// the folder doesn't name, its file part-way written, another key) leaves it serving.
					const now = named();
					if (!now || now.key !== own.key || !said.asks(now.release)) return;
					res.shouldKeepAlive = false;
					// Once the check's own answer is done with, sent or given up on, or LEAVE_MS on if it never is, while the
					// folder still names that release.
					const go = () => {
						const then = named();
						if (then && then.key === own.key && then.release === now.release) leave(server);
					};
					const late = setTimeout(go, LEAVE_MS);
					late.unref();
					res.once('close', () => {
						clearTimeout(late);
						go();
					});
				} catch {}
			});
		} catch {}
	},
	(error) => {
		process.stderr.write(String(error instanceof Error ? (error.stack ?? error.message) : error) + '\\n', () => process.exit(1));
	}
);
`;

/**
 * The package.json of a Node.js server's build for a web server: its modules are ES modules, whatever loads them; what
 * starts it; and the Node.js it needs. Its server code holds the packages it imports (runtime/bundle-packages.ts), so
 * it names none to install.
 */
export const WEB_SERVER_MANIFEST = `${JSON.stringify({ private: true, type: 'module', scripts: { start: `node ${WEB_SERVER_STARTUP_FILE}` }, engines: { node: `>=${NODE_SERVER_MIN_VERSION}` } }, null, '\t')}\n`;

/**
 * adapter-node's build (`build/`) as a Node.js app's own folder on a web server (#3337, node-server-layout.ts): the
 * files visitors are served stay in client/ and prerendered/, where the server reads them, beside its code, with the
 * startup file Passenger loads and the package.json that says how its modules load, both written here. adapter-node
 * empties its folder before it builds, so either name already there is the project's own build setup at work (a
 * package.json whose imports its server code reads, say), which a build of ours would break: it stops the publish,
 * unless it is what this wrote on an earlier look at the same build.
 */
async function webServerBuild(project: string): Promise<LocatedServerBuild> {
  const root = join(project, 'build');
  const written: Array<[string, string]> = [
    [WEB_SERVER_STARTUP_FILE, WEB_SERVER_STARTUP],
    ['package.json', WEB_SERVER_MANIFEST]
  ];
  const listed = await plainFiles(root, 'build');
  // A credential or key the project's own build setup left there would go to the host with the server's code.
  const secret = listed.find((f) => f.split('/').some(isPrivateFileName));
  if (secret !== undefined)
    throw new ServerBuildError(
      `The website’s server build has build/${secret}, a private file (a credential or key) that never leaves this computer, so it was not published. Remove what puts it there, then publish again.`
    );
  const top = await fs.readdir(root, { withFileTypes: true });
  const fresh: Array<[string, string]> = [];
  for (const [name, text] of written) {
    // As a disk that ignores case would find it: a file or a folder, empty or not.
    const there = top.find((e) => e.name.toLowerCase() === name);
    if (there === undefined) fresh.push([name, text]);
    else if (there.name !== name || !there.isFile() || (await fs.readFile(join(root, name), 'utf8')) !== text)
      throw new ServerBuildError(
        `The website’s server build already has build/${there.name}, which a build for a web server writes itself, so it was not published. Remove what puts it there, then publish again.`
      );
  }
  const built = listed.filter((f) => !written.some(([name]) => name === f));
  if (!built.includes('index.js'))
    throw new ServerBuildError(
      'The website’s server build has no build/index.js, the server adapter-node starts, so it was not published. Publish again.'
    );
  const served = (f: string) => NODE_SERVER_SERVED_DIRS.includes(f.split('/')[0]);
  const build: StagedServerBuild = {
    provider: 'web-server',
    root,
    assets: { dir: '', files: built.filter(served) },
    server: { dir: '', entries: [WEB_SERVER_STARTUP_FILE], files: [...built.filter((f) => !served(f)), WEB_SERVER_STARTUP_FILE] },
    config: { dir: '', files: ['package.json'] }
  };
  const problem = nodeServerLayoutProblem(build);
  if (problem) throw new ServerBuildError(`The website’s server build can’t run on a web server, so it was not published: ${problem}.`);
  for (const [name, text] of fresh) await fs.writeFile(join(root, name), text, { flag: 'wx' });
  return {
    build,
    assetsRoot: root,
    served: { client: join(root, 'client'), prerendered: join(root, 'prerendered') },
    code: [...build.server.files, ...build.config.files].map((f) => join(root, ...f.split('/')))
  };
}

/** The full site `provider`'s adapter built in the staged project at `project`, in its parts; throws ServerBuildError. */
export function locateServerBuild(project: string, provider: HostingProviderId): Promise<LocatedServerBuild> {
  if (provider === 'web-server') return webServerBuild(project);
  return provider === 'vercel' ? vercelBuild(project) : provider === 'netlify' ? netlifyBuild(project) : cloudflareBuild(project);
}

/**
 * The first file SvelteKit built for visitors that the host's build does not serve, relative to the site's root, or
 * null: every client file (scripts, styles, the site's static/ files; not Vite's own manifest) in `served.client`, and
 * every prerendered page, the files it depends on and its data, in `served.prerendered` (the build's served folders,
 * LocatedServerBuild.served, at the site's base path), as each adapter copies them. A Cloudflare Worker's build swaps
 * the stand-in modules it compiled WebAssembly through for the files themselves, so those are not looked for.
 */
export async function unservedBuiltFile(
  project: string,
  served: { client: string; prerendered: string },
  provider: HostingProviderId
): Promise<string | null> {
  const output = join(project, '.svelte-kit', 'output');
  const client = await plainFiles(
    join(output, 'client'),
    '.svelte-kit/output/client',
    (rel, folder) => folder && posix.basename(rel) === '.vite'
  );
  const prerendered = async (part: string) => {
    const dir = join(output, 'prerendered', part);
    return (await fs.lstat(dir).catch(() => null))?.isDirectory() ? plainFiles(dir, `.svelte-kit/output/prerendered/${part}`) : [];
  };
  const standIn = (f: string) => provider === 'cloudflare' && f.endsWith('.wasm.js') && client.includes(f.slice(0, -3));
  const pages = [...(await prerendered('pages')), ...(await prerendered('dependencies')), ...(await prerendered('data'))];
  const wanted = [
    ...client.filter((f) => !standIn(f)).map((rel) => [served.client, rel]),
    ...pages.map((rel) => [served.prerendered, rel])
  ];
  for (const [root, rel] of wanted) {
    const st = await fs.lstat(join(root, ...rel.split('/'))).catch(() => null);
    if (!st?.isFile()) return rel;
  }
  return null;
}
