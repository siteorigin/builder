/**
 * What a project not yet trusted holds (#2406), for the trust prompt to say beside its warning: how many pages, and
 * whether it brings code of its own (code components, API endpoints, source converters, scripts in every page's
 * <head>, npm packages beyond the website's own tools). It is read before the author has trusted anything, so it only
 * lists folders and reads JSON documents and the head markup as text: nothing is run, imported or installed, and no
 * link is followed. A part that cannot be read is null rather than a guess, and never stops the prompt. Nothing here
 * depends on Electron, so it is unit tested directly.
 */
import { promises as fs, type Dirent } from 'node:fs';
import { join } from 'node:path';
import type { ProjectTrustSummary } from '@shared/api';
import { isEndpointFile } from '@shared/endpoints';
import { headCodeWithoutComments } from '@shared/site-code';
import { WEBSITE_TOOL_PACKAGES } from '@shared/starter-packages';

/** The largest JSON document read for the summary: anything larger is unread (null), not loaded into memory. */
const MAX_JSON_BYTES = 2 * 1024 * 1024;
/** How deep below src/routes, and how many folders in all, the endpoint count looks before it gives up (null). */
const MAX_ROUTE_DEPTH = 12;
const MAX_ROUTE_FOLDERS = 2000;
/** How many component folders are read at most before the count gives up (null). */
const MAX_COMPONENTS = 2000;

const PAGE_FILE_RE = /^[A-Za-z0-9_-]+\.json$/;
const COMPONENT_DIR_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CUSTOM_SOURCE_RE = /^[A-Za-z0-9_-]+\.svelte$/;
const SCRIPT_RE = /<script\b/i;

/** The entries of the plain folder `rel` below `dir`, reached through no link: [] when it is not there, null when it is something else or cannot be read. */
async function plainEntries(dir: string, rel: string): Promise<Dirent[] | null> {
  let at = dir;
  for (const part of rel.split('/')) {
    at = join(at, part);
    let st;
    try {
      st = await fs.lstat(at);
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
  }
  try {
    return await fs.readdir(at, { withFileTypes: true });
  } catch {
    return null;
  }
}

/** Whether every folder on the way to `rel` below `dir` is a plain folder, reached through no link. */
async function plainFolders(dir: string, rel: string): Promise<boolean | undefined> {
  let at = dir;
  for (const part of rel.split('/').slice(0, -1)) {
    at = join(at, part);
    try {
      const st = await fs.lstat(at);
      if (st.isSymbolicLink() || !st.isDirectory()) return false;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      return false;
    }
  }
  return true;
}

/**
 * The JSON document at `rel`, read only when it is a plain file of a sensible size reached through plain folders:
 * undefined when it is not there, null when it cannot be read (or is reached through a link, or is not a file).
 */
async function plainJson(dir: string, rel: string): Promise<unknown> {
  const folders = await plainFolders(dir, rel);
  if (folders === undefined) return undefined;
  if (!folders) return null;
  const abs = join(dir, rel);
  try {
    const st = await fs.lstat(abs);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_JSON_BYTES) return null;
    return JSON.parse(await fs.readFile(abs, 'utf8')) as unknown;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Page documents: each JSON file in siteorigin/pages, drafts and translations included. */
async function countPages(dir: string): Promise<number | null> {
  const entries = await plainEntries(dir, 'siteorigin/pages');
  return entries && entries.filter((e) => e.isFile() && PAGE_FILE_RE.test(e.name)).length;
}

/**
 * The project's own code components: definitions of code the project itself owns, and Svelte files in its custom
 * components folder, each counted once. A theme's own code components come with the theme and are not counted.
 */
async function countCodeComponents(dir: string): Promise<number | null> {
  const names = new Set<string>();
  const custom = await plainEntries(dir, 'src/lib/siteorigin/custom');
  if (custom === null) return null;
  for (const e of custom) if (e.isFile() && CUSTOM_SOURCE_RE.test(e.name)) names.add(e.name.replace(/\.svelte$/, ''));
  const folders = await plainEntries(dir, 'siteorigin/components');
  if (folders === null) return null;
  const listed = folders.filter((e) => e.isDirectory() && COMPONENT_DIR_RE.test(e.name));
  if (listed.length > MAX_COMPONENTS) return null;
  for (const e of listed) {
    const def = await plainJson(dir, `siteorigin/components/${e.name}/component.json`);
    if (def === null) return null;
    if (!isRecord(def) || def.kind !== 'code' || def.owner === 'theme') continue;
    const path =
      typeof def.sourcePath === 'string' ? /^src\/lib\/siteorigin\/custom\/([A-Za-z0-9_-]+)\.svelte$/.exec(def.sourcePath) : null;
    names.add(path ? path[1] : `definition:${e.name}`);
  }
  return names.size;
}

/** The API endpoints: every +server.js or +server.ts file under src/routes, walked without following a link. */
async function countEndpoints(dir: string): Promise<number | null> {
  let count = 0;
  let folders = 0;
  const walk = async (rel: string, depth: number): Promise<boolean> => {
    if (depth > MAX_ROUTE_DEPTH || ++folders > MAX_ROUTE_FOLDERS) return false;
    const entries = await plainEntries(dir, rel);
    if (entries === null) return false;
    for (const e of entries) {
      const path = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (!(await walk(path, depth + 1))) return false;
      } else if (e.isFile() && isEndpointFile(path)) count++;
    }
    return true;
  };
  return (await walk('src/routes', 0)) ? count : null;
}

/** External sources with a converter of their own: code that turns what a source sends into entries. */
async function countConverters(dir: string): Promise<number | null> {
  const sources = await plainEntries(dir, 'siteorigin/sources');
  if (sources === null) return null;
  let count = 0;
  for (const s of sources) {
    if (!s.isDirectory()) continue;
    const files = await plainEntries(dir, `siteorigin/sources/${s.name}`);
    if (files === null) return null;
    const converter = files.find((f) => f.name === 'converter.mjs');
    // A link there is read once the project is trusted: what it leads to is not looked at now, so the count is unknown.
    if (converter?.isSymbolicLink()) return null;
    if (converter?.isFile()) count++;
  }
  return count;
}

/** The site's own <head> markup: none, markup without scripts (meta tags, stylesheets), or scripts. */
async function headCode(dir: string): Promise<ProjectTrustSummary['headCode']> {
  const site = await plainJson(dir, 'siteorigin/site.json');
  if (site === undefined) return 'none';
  if (!isRecord(site)) return null;
  const code = site.headCode;
  if (code === undefined || code === null) return 'none';
  if (typeof code !== 'string') return null;
  const text = headCodeWithoutComments(code);
  if (!text.trim()) return 'none';
  return SCRIPT_RE.test(text) ? 'scripts' : 'markup';
}

/** npm packages package.json asks for beyond the website's own tools (SvelteKit, Svelte, Vite, and a host's adapter). */
async function countPackages(dir: string): Promise<number | null> {
  const pkg = await plainJson(dir, 'package.json');
  if (pkg === undefined) return 0;
  if (!isRecord(pkg)) return null;
  const names = new Set<string>();
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const deps = pkg[section];
    if (deps === undefined) continue;
    if (!isRecord(deps)) return null;
    for (const name of Object.keys(deps)) if (!WEBSITE_TOOL_PACKAGES.has(name)) names.add(name);
  }
  return names.size;
}

/** What the project in `dir` holds, for the trust prompt. Never throws: what cannot be read is null. */
export async function trustSummary(dir: string): Promise<ProjectTrustSummary> {
  const safe = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);
  const [pages, codeComponents, endpoints, converters, head, packages] = await Promise.all([
    safe(countPages(dir)),
    safe(countCodeComponents(dir)),
    safe(countEndpoints(dir)),
    safe(countConverters(dir)),
    safe(headCode(dir)),
    safe(countPackages(dir))
  ]);
  return { pages, codeComponents, endpoints, converters, headCode: head, packages };
}
