/**
 * Packaging a website built as a Node.js server (adapter-node's folder) for the host it is published on: its
 * package.json, README and .env.example, the notes the export shows about it, and the settling of a staged copy's
 * generated page modules and server hook. Split out of export.ts, which re-exports all of it.
 */
import { promises as fs, constants as fsConstants, existsSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep, win32 } from 'node:path';
import { NODE_SERVER_MIN_VERSION, NODE_START_COMMAND } from '@shared/deploy-target';
import type { ProjectState } from '@shared/types';
import { SERVER_HOOK_FILE, generateServerHook } from '@generator/index';
import { STATIC_PAGE_JS } from '@generator/static-pages';
import { PASSWORD_CONFIG_FILE } from './password-gate';
import { readDeclaredEnvNames } from './project/endpoint-env';
import { safeJoin, safeJoinLooking, sha, toJson } from './project/fsutil';
import { isPageModule, ownRouteFiles } from './project/page-module';
import { ownServerHook } from './project/server-hook';
import { listNames, MANIFEST_PATH, readExportText, sourcePathKept } from './export';

/** The Node.js version a website built as a Node.js server needs, as the project's own package.json names it. */
const NODE_ENGINES = { node: `>=${NODE_SERVER_MIN_VERSION}` };

/**
 * What a website built as a Node.js server says about itself, beside its server (writeNodeServerFiles): how to start
 * it, where it listens, and what it reads from its environment. `dependencies`: it lists packages to install first.
 */
export function nodeServerReadme(
  name: string,
  dependencies: false | 'locked' | 'unlocked' = false,
  locked: boolean | 'pages' = false,
  envNames: readonly string[] = []
): string {
  return `# ${name}

This folder is the website built as a Node.js server by [SiteOrigin Builder](https://siteorigin.com/) with SvelteKit's [adapter-node](https://svelte.dev/docs/kit/adapter-node). Its pages are prerendered; the server sends them, the site's files, and the answers of its own API endpoints. It answers each old address the site keeps (of a page that has moved, say) with a permanent redirect (HTTP 301), or a temporary one (302), to where it leads now, keeping the query of a move within the site unless the redirect names its own, so the host needs no redirect rules.

## Starting it

Run it on any host with Node.js 22.17 or newer:

\`\`\`sh
${dependencies === 'locked' ? 'npm ci --omit=dev   # the packages its server code imports, as the build used them\n' : dependencies ? 'npm install --omit=dev   # the packages its server code imports\n' : ''}${NODE_START_COMMAND}
\`\`\`

It listens on port 3000 unless \`PORT\` names another, and on every address unless \`HOST\` names one (\`HOST=127.0.0.1\`).

## Environment

- \`ORIGIN\`: the public address it is reached at, such as \`https://example.com\`. Without it, forms sent to the site's endpoints may be refused as coming from another site.
${
  envNames.length
    ? `- The variables the site's API endpoints read: set the ones it needs on the host. \`${NODE_ENV_EXAMPLE_FILE}\`, beside this file, lists them with empty values: copy it to fill in rather than editing it, since exporting the site again into this folder replaces it. Values kept for local testing in SiteOrigin Builder (the project's \`.env\`) are never exported.
${envNames
  .map(
    (n) => `  - \`${n}\`
`
  )
  .join('')}`
    : "- The site's own variables, such as API keys its endpoints read: set them on the host. Values kept for local testing in SiteOrigin Builder (the project's `.env`) are never exported.\n"
}- \`SHOPIFY_STOREFRONT_PRIVATE_TOKEN\`: on a site connected to a Shopify store, the store's private Storefront API token, which the server alone uses. Without it, the server asks with the store's public token.

See [adapter-node's documentation](https://svelte.dev/docs/kit/adapter-node#Environment-variables) for the rest, such as \`BODY_SIZE_LIMIT\` and running behind a proxy.
${locked === 'pages' ? PAGES_PASSWORD_README : locked ? PASSWORD_README : ''}`;
}

/** The template of a Node.js server's environment, beside its README: the names its endpoints read, never a value. */
export const NODE_ENV_EXAMPLE_FILE = '.env.example';

/**
 * `.env.example` for a Node.js server whose endpoints read `envNames` (src/env-names.json, #3055): each name with an
 * empty value, for whoever runs it to fill in on the host. Only names: the project's .env is never read for it.
 */
export function nodeServerEnvExample(envNames: readonly string[]): string {
  return `# The environment variables this site's API endpoints read. Set each on the host where the server runs.
# The values used for local testing in SiteOrigin Builder are never exported.
${envNames.map((n) => `${n}=\n`).join('')}`;
}

/**
 * The variables a Node.js server's endpoints read, as the staged project declares them (src/env-names.json): names
 * only, never .env. One that cannot be read declares none.
 */
export const nodeServerEnvNames = (project: string): Promise<string[]> => readDeclaredEnvNames(project).catch(() => []);

/** What the README of a server with password protected pages says about its password (#5515). */
const PAGES_PASSWORD_README = `
## Password protected pages

Some pages are password protected: their addresses, and the scripts that hold their words, ask for the password first, and a visitor without it gets a page asking for it (HTTP 401). The rest of the site is open to everyone. The right password keeps them signed in on that browser for a week.

The password is the one set in SiteOrigin Builder, under Site settings › Visibility › Site visibility. The server never holds the password itself: \`${PASSWORD_CONFIG_FILE}\`, beside \`index.js\`, holds a salted hash of it and the key that signs visitors' sessions. Keep that file with the server, and out of anywhere the public can read it. Without it, or with one that can't be read, no one gets into the protected pages.

To change the password, or which pages it protects, change them in SiteOrigin Builder and export the site again, then replace this folder with the new export's and restart the server.

Set \`ORIGIN\` to the address the site is reached at, with \`http://\` if it is served without HTTPS: otherwise the server takes it to be HTTPS, and browsers won't keep the session over a plain connection.
`;

/** What the README of a Password protected site's server says about its password (#2618). */
const PASSWORD_README = `
## Password

The site is password protected: every page, file and API endpoint asks for the password first, and a visitor without it gets a page asking for it (HTTP 401). The right password keeps them signed in on that browser for a week.

The password is the one set in SiteOrigin Builder, under Site settings › Visibility › Site visibility. The server never holds the password itself: \`${PASSWORD_CONFIG_FILE}\`, beside \`index.js\`, holds a salted hash of it and the key that signs visitors' sessions. Keep that file with the server, and out of anywhere the public can read it. Without it, or with one that can't be read, no one gets in.

To change the password, set a new one in SiteOrigin Builder and export the site again, then replace this folder (or just \`${PASSWORD_CONFIG_FILE}\`) with the new export's and restart the server. Every export signs sessions with a new key, so visitors give the password again after it.

Set \`ORIGIN\` to the address the site is reached at, with \`http://\` if it is served without HTTPS: otherwise the server takes it to be HTTPS, and browsers won't keep the session over a plain connection.
`;

const packageRecord = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** Paths npm installs from disk, including a folder it links to and an archive it extracts. */
function localPackagePath(spec: unknown): string | null {
  if (typeof spec !== 'string') return null;
  if (spec.startsWith('file:')) return spec.slice('file:'.length);
  return /^(?:\.{1,2}[\\/]|~[\\/]|[\\/]|[a-z]:[\\/])/i.test(spec) || (!spec.includes(':') && /\.(?:tgz|tar\.gz|tar)$/i.test(spec))
    ? spec
    : null;
}

/** Carry the tarballs the exported npm install reads, at the same paths the manifest and lockfile name. */
async function copyNodeTarballs(
  out: string,
  project: string,
  dependencies: Record<string, unknown>,
  lock: string | null
): Promise<string | null> {
  const sources = new Map<string, string>();
  const add = (name: string, spec: unknown) => {
    const path = localPackagePath(spec);
    if (path !== null) sources.set(path, name);
  };
  for (const [name, spec] of Object.entries(dependencies)) add(name, spec);
  const locked = lock === null ? null : packageRecord(packageRecord(JSON.parse(lock))?.packages);
  for (const [key, value] of Object.entries(locked ?? {})) {
    const pkg = packageRecord(value);
    if (!key || !pkg || pkg.dev === true || pkg.inBundle === true) continue;
    const name = typeof pkg.name === 'string' ? pkg.name : key.split('node_modules/').at(-1)!;
    add(name, pkg.link === true && typeof pkg.resolved === 'string' ? `file:${pkg.resolved}` : pkg.resolved);
  }
  const copies = new Map<string, { from: string; name: string }>();
  const missing = (name: string) =>
    `The Node.js server needs the local package “${name}”. Put its npm tarball inside the project, install the package from that tarball, then export again.`;
  for (const [source, name] of sources) {
    try {
      const path = decodeURIComponent(source).replaceAll('\\', '/');
      if (isAbsolute(path) || win32.isAbsolute(path) || path.startsWith('~/') || !/\.(?:tgz|tar\.gz|tar)$/i.test(path))
        return missing(name);
      const { abs: from, st } = safeJoinLooking(project, path.replace(/^\.\//, ''));
      if (!st?.isFile() || !sourcePathKept(project, from)) return missing(name);
      copies.set(relative(project, from), { from, name });
    } catch {
      return missing(name);
    }
  }
  for (const [path, { from, name }] of copies) {
    try {
      const to = safeJoin(out, path);
      await fs.mkdir(dirname(to), { recursive: true });
      await fs.copyFile(from, safeJoin(out, path), fsConstants.COPYFILE_FICLONE | fsConstants.COPYFILE_EXCL);
    } catch {
      return `The Node.js server could not include the tarball for “${name}” at “${path.split(sep).join('/')}”. Move the tarball to its own folder inside the project, install it again, then export again.`;
    }
  }
  return null;
}

/**
 * Make a website built as a Node.js server in `out` (adapter-node's folder) ready to start where it is published: a
 * package.json that runs it as the ES modules it is (`npm start`), with the Node.js it needs, and a README that says
 * how. A project whose server code imports packages at run time (its own `dependencies`, which adapter-node leaves out
 * of its bundle) gives them with its lockfile, the manifest listing what the lockfile does, so `npm ci --omit=dev`
 * installs exactly the versions the build used. `project` is the staged project it was built from; `envNames`, the
 * variables its endpoints declare (nodeServerEnvNames), named in the README and a .env.example (#3055).
 */
export async function writeNodeServerFiles(
  out: string,
  live: ProjectState,
  project: string,
  locked: boolean | 'pages' = false,
  envNames: readonly string[] = []
): Promise<string | null> {
  let own: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse((await readExportText(join(project, 'package.json'))) ?? '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) own = parsed as Record<string, unknown>;
  } catch {
    // A package.json that cannot be read built nothing: the build would have failed first.
  }
  const runtime = packageRecord(own.dependencies);
  const deps = runtime && Object.keys(runtime).length ? runtime : null;
  const lock = deps ? await readExportText(join(project, 'package-lock.json')) : null;
  const optional = packageRecord(own.optionalDependencies);
  if (deps) {
    const problem = await copyNodeTarballs(out, project, { ...deps, ...optional }, lock);
    if (problem) return problem;
  }
  const manifest = {
    name: typeof own.name === 'string' ? own.name : 'siteorigin-site',
    version: typeof own.version === 'string' ? own.version : '0.0.1',
    private: true,
    type: 'module',
    scripts: { start: NODE_START_COMMAND },
    engines: packageRecord(own.engines) ?? NODE_ENGINES,
    // With a lockfile, what it lists, so npm ci installs from it: the build's tools too, which --omit=dev leaves out.
    // Without one, only what the server imports: npm install would fetch the build's tools all the same.
    ...(deps
      ? {
          dependencies: deps,
          ...(lock !== null && packageRecord(own.devDependencies) ? { devDependencies: own.devDependencies } : {}),
          ...(optional ? { optionalDependencies: optional } : {}),
          ...(packageRecord(own.overrides) ? { overrides: own.overrides } : {})
        }
      : {})
  };
  await fs.writeFile(join(out, 'package.json'), JSON.stringify(manifest, null, '\t') + '\n');
  if (lock !== null) await fs.writeFile(join(out, 'package-lock.json'), lock);
  await fs.writeFile(
    join(out, 'README.md'),
    nodeServerReadme(live.site.name, deps ? (lock !== null ? 'locked' : 'unlocked') : false, locked, envNames)
  );
  // A template only when there is something to fill in: a site whose endpoints read nothing goes without one.
  // Written new, never through whatever the build may have left at that name.
  if (envNames.length) {
    const example = join(out, NODE_ENV_EXAMPLE_FILE);
    await fs.rm(example, { force: true, recursive: true });
    await fs.writeFile(example, nodeServerEnvExample(envNames), { flag: 'wx' });
  }
  return null;
}

/**
 * The stop when a Node.js server's build holds files the export would have to clean (photo metadata in an image the
 * build brought in from a package or generated code, or inlined into a page or script): the server records each file's
 * size and hash as it is built, so none can be rewritten after. A host's build (`host`, #2524) is not rewritten either:
 * its server code is built against its files as they are.
 */
export function nodeUncleanedMessage(files: string[], host?: string): string {
  // A Node.js server's files are named below its own folders (client/, prerendered/); a host's, from its served folder.
  const shown = files.slice(0, 3).map((f) => (host ? f : f.split('/').slice(1).join('/') || f));
  const named = files.length > shown.length ? `${shown.join(', ')} and ${files.length - shown.length} more` : listNames(shown);
  return `${host ? `The website’s build for ${host}` : 'The Node.js server’s build'} has ${files.length === 1 ? 'a file' : 'files'} with location or device details (such as where a photo was taken or a video recorded) that the export cannot remove from it: ${named}. ${files.length === 1 ? 'It comes' : 'They come'} from a package or code rather than the Assets library. Remove the details from the file, or add it to Assets, then export again.`;
}

/** The most variables the export's note names: the rest are in .env.example and the README. */
const NOTE_ENV_NAMES = 8;

/**
 * How a website built as a Node.js server is started where it is published, for the export's success screen; `locked`:
 * it is Password protected (#2618), and says where its password is kept.
 */
export function nodeServerHostNote(locked: boolean | 'pages' = false, envNames: readonly string[] = []): string {
  // The variables its endpoints declare (#3055) are named, as its README and .env.example name them.
  const env = envNames.length
    ? `Set ORIGIN to the address it is published at, and on the host set the environment variable${envNames.length === 1 ? '' : 's'} its API endpoints read: ${envNames.length > NOTE_ENV_NAMES ? `${envNames.slice(0, NOTE_ENV_NAMES).join(', ')} and ${envNames.length - NOTE_ENV_NAMES} more` : listNames([...envNames])} (${envNames.length > NOTE_ENV_NAMES ? 'all ' : ''}listed in ${NODE_ENV_EXAMPLE_FILE} beside it). Your .env stays on this computer.`
    : 'Set ORIGIN to the address it is published at, and set the environment variables its API endpoints read on the host: your .env stays on this computer.';
  const start = `This is a Node.js server: start it with ${NODE_START_COMMAND} in its folder, on a host with Node.js 22.17 or newer. ${env}`;
  if (locked === 'pages')
    return `${start} Its password protected pages ask for the password set under Site visibility, kept only as a salted hash in ${PASSWORD_CONFIG_FILE} beside the server: keep that file with it. To change the password, or which pages it protects, change them and export again.`;
  return locked
    ? `${start} It asks every visitor for the password set under Site visibility, kept only as a salted hash in ${PASSWORD_CONFIG_FILE} beside the server: keep that file with it. To change the password, set a new one and export again.`
    : start;
}

/**
 * A page served as plain HTML says so in a route module SiteOrigin Builder writes beside its file
 * (generator/static-pages.ts). The project's own route files can be a step ahead of it, added since SiteOrigin Builder
 * last wrote the module: a staged copy settles it as the next regeneration would, leaving the module out where the page
 * has route files of its own (see ownRouteFiles), so the copy never holds two modules for one page or serves a page
 * without the scripts its own files may need. generated-manifest.json then lists what the copy has.
 */
export async function settlePageModules(dir: string): Promise<void> {
  const manifest = JSON.parse((await readExportText(join(dir, MANIFEST_PATH))) ?? '{}') as { files?: Record<string, string> };
  const files = manifest.files ?? {};
  const generated = sha(STATIC_PAGE_JS);
  const claimed = (path: string) => Object.hasOwn(files, path);
  // Only a module under the copy's own routes, still the bytes SiteOrigin Builder wrote, is ever taken out.
  const inside = (path: string) => {
    try {
      return safeJoin(dir, path);
    } catch {
      return null;
    }
  };
  const theirs = Object.keys(files).filter(
    (path) => files[path] === generated && isPageModule(path) && inside(path) && ownRouteFiles(dir, path, claimed)
  );
  let changed = false;
  for (const path of theirs) {
    const abs = inside(path)!;
    if ((await readExportText(abs)) !== STATIC_PAGE_JS) continue;
    await fs.rm(abs, { force: true });
    delete files[path];
    changed = true;
  }
  if (!changed) return;
  await fs.writeFile(join(dir, MANIFEST_PATH), toJson(manifest));
}

/**
 * SvelteKit runs one server hook. The project's files can be a step behind a hook of its own (src/hooks.server.ts, or
 * a file or folder named src/hooks.server) added or removed since SiteOrigin Builder last wrote them: a staged copy
 * settles it as the next regeneration would, leaving the generated src/hooks.server.js out beside the project's own,
 * and writing it when there is no hook at all. generated-manifest.json then lists what the copy has. The site's own
 * server hook, which either runs, is a library file the copy always has.
 */
export async function settleServerHook(dir: string): Promise<void> {
  const manifest = JSON.parse((await readExportText(join(dir, MANIFEST_PATH))) ?? '{}') as { files?: Record<string, string> };
  const files = (manifest.files ??= {});
  const own = ownServerHook(dir, Object.hasOwn(files, SERVER_HOOK_FILE));
  if (own && Object.hasOwn(files, SERVER_HOOK_FILE)) {
    await fs.rm(join(dir, SERVER_HOOK_FILE), { force: true });
    delete files[SERVER_HOOK_FILE];
  } else if (!own && !existsSync(join(dir, SERVER_HOOK_FILE))) {
    const hook = generateServerHook();
    await fs.writeFile(join(dir, SERVER_HOOK_FILE), hook);
    files[SERVER_HOOK_FILE] = sha(hook);
  } else return;
  await fs.writeFile(join(dir, MANIFEST_PATH), toJson(manifest));
}
