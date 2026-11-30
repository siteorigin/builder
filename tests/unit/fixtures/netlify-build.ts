/**
 * A full site's build as SvelteKit's adapter-netlify 7.1.0 makes it, as the Netlify adapter is handed it (#2528): its
 * publish folder, its function with the server code and a package it imports, and the Frameworks API's config.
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

/** The module SvelteKit's adapter-netlify 7.1.0 writes for its one function, as it writes it. */
export const ENTRY = `import { init } from '../serverless.js';
import { server } from '../server-sveltekit-render.js';

export default init(server);

export const config = {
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

/** A function's server code shaped like the adapter's: the entry, its runtime, the server, and a package it imports. */
export const SERVER: Record<string, string> = {
  '.netlify/v1/functions/sveltekit-render.mjs': ENTRY,
  '.netlify/v1/serverless.js': "import { answer } from 'fake-kit/node';\nexport const init = (server) => (request) => server.respond(request, answer);\n",
  '.netlify/v1/server-sveltekit-render.js': "export const server = { respond: (request, answer) => new Response(answer(new URL(request.url).pathname, process.env.GREETING ?? 'unset')) };\n",
  'node_modules/fake-kit/package.json': JSON.stringify({ name: 'fake-kit', type: 'module', exports: { './node': './node.js' } }),
  'node_modules/fake-kit/node.js': 'export const answer = (path, greeting) => `${greeting} from ${path}`;\n'
};

export const BOOT: NetlifyBootstrap = { source: Buffer.from('export const getLambdaHandler = (path) => async () => path;\n'), version: '2.24.0' };

export function netlifyArtifact(opts: { assets?: Record<string, string>; server?: Record<string, string>; entries?: string[]; config?: Record<string, string> } = {}): ServerBuildArtifact {
  const assets = opts.assets ?? { 'index.html': '<!doctype html><form name="contact" data-netlify="true"></form>', '_headers': '/*\n  X-Frame-Options: DENY' };
  const server = opts.server ?? SERVER;
  const config = opts.config ?? { 'config.json': JSON.stringify({ headers: [{ for: '/_app/immutable/*', values: { 'cache-control': 'public, immutable, max-age=31536000' } }] }, null, '\t') };
  return {
    provider: 'netlify',
    assets: { dir: 'build', files: Object.entries(assets).map(([p, c]) => fileOf(p, c)) },
    server: { dir: 'function', entries: opts.entries ?? ['.netlify/v1/functions/sveltekit-render.mjs'], files: Object.entries(server).map(([p, c]) => fileOf(p, c)) },
    config: { dir: 'config', files: Object.entries(config).map(([p, c]) => fileOf(p, c)) }
  };
}

