/**
 * A full site's build as SvelteKit's adapter-netlify 7.1.0 makes it, as the Netlify adapter is handed it (#2528): its
 * publish folder, its function with the server code, and the Frameworks API's config. The server code is as the
 * starter's vite.config.js leaves it for a publish from the app (#2992): each function's module the adapter wrote, its
 * import of the server code bundled with every package that code imports. As the adapter alone leaves it (ADAPTER_SERVER),
 * its server code imports SvelteKit by name, from no node_modules.
 */
import { createHash } from 'node:crypto';
import type { NetlifyBootstrap } from '../../../src/main/hosting/netlify-build';
import type { DeployFile, ServerBuildArtifact } from '../../../src/main/hosting/provider';

const sha1 = (b: Buffer | string) => createHash('sha1').update(b).digest('hex');
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

export const fileOf = (path: string, content: string | Buffer, reads?: string[]): DeployFile => {
  const bytes = Buffer.from(content);
  return { path, size: bytes.length, sha1: sha1(bytes), sha256: sha256(bytes), read: async () => (reads?.push(path), bytes) };
};

/** Where the adapter writes its one function's module, in the server code (`.netlify/v1/`). */
export const FUNCTION = 'functions/sveltekit-render.mjs';

/** The function's routing, as SvelteKit's adapter-netlify 7.1.0 writes it. */
const CONFIG = `export const config = {
\t"name": "SvelteKit server",
\t"generator": "@sveltejs/adapter-netlify@7.1.0",
\t"path": [
\t\t"/*"
\t],
\t"excludedPath": [
\t\t"/.netlify/*"
\t],
\t"preferStatic": true
};
`;

/** The module SvelteKit's adapter-netlify 7.1.0 writes for its one function, as it writes it. */
export const ADAPTER_ENTRY = `import { init } from '../serverless.js';
import { server } from '../server-sveltekit-render.js';

export default init(server);

${CONFIG}`;

/** The function's module once the starter's vite.config.js has bundled what it imports: the same routing. */
export const ENTRY = `export { default } from '../bundle/sveltekit-render.mjs';
${CONFIG}`;

/** The server code as the adapter alone leaves it: its runtime and server import SvelteKit's packages by name. */
export const ADAPTER_SERVER: Record<string, string> = {
  [FUNCTION]: ADAPTER_ENTRY,
  'serverless.js': "import { createReadableStream } from '@sveltejs/kit/node';\nimport process from 'node:process';\nexport const init = (server) => (request) => server.respond(request, { read: createReadableStream, env: process.env });\n",
  'server-sveltekit-render.js': "import { Server } from './server/index.js';\nexport const server = new Server();\n",
  'server/index.js': "import { json } from '@sveltejs/kit';\nexport class Server { respond() { return json({}); } }\n"
};

/** A function's server code as the starter bundles it: the function's module, its bundle, and a chunk the bundle shares. */
export const SERVER: Record<string, string> = {
  [FUNCTION]: ENTRY,
  'bundle/sveltekit-render.mjs': "import process from 'node:process';\nimport { answer } from './chunks/answer-a1b2.js';\nexport default (request) => new Response(answer(new URL(request.url).pathname, process.env.GREETING ?? 'unset'));\n",
  'bundle/chunks/answer-a1b2.js': "import { format } from 'node:util';\nexport const answer = (path, greeting) => format('%s from %s', greeting, path);\n"
};

export const BOOT: NetlifyBootstrap = { source: Buffer.from('export const getLambdaHandler = (path) => async () => path;\n'), version: '2.24.0' };

export function netlifyArtifact(opts: { assets?: Record<string, string>; server?: Record<string, string>; entries?: string[]; config?: Record<string, string> } = {}): ServerBuildArtifact {
  const assets = opts.assets ?? { 'index.html': '<!doctype html><form name="contact" data-netlify="true"></form>', '_headers': '/*\n  X-Frame-Options: DENY' };
  const server = opts.server ?? SERVER;
  const config = opts.config ?? { 'config.json': JSON.stringify({ headers: [{ for: '/_app/immutable/*', values: { 'cache-control': 'public, immutable, max-age=31536000' } }] }, null, '\t') };
  return {
    provider: 'netlify',
    assets: { dir: 'build', files: Object.entries(assets).map(([p, c]) => fileOf(p, c)) },
    server: { dir: 'function', entries: opts.entries ?? [FUNCTION], files: Object.entries(server).map(([p, c]) => fileOf(p, c)) },
    config: { dir: 'config', files: Object.entries(config).map(([p, c]) => fileOf(p, c)) }
  };
}

