/**
 * The site's parameter matchers (#3040), as a new endpoint's address names them (`/api/posts/[id=integer]`): SvelteKit
 * refuses to build a site, the preview included, with a route whose matcher its params module does not export, so an
 * endpoint is made at such an address only once the module appears to define it. The module is found as SvelteKit
 * finds it, read without following a link (and only up to an endpoint's size), and parsed (endpoint-parse.ts paramsModuleMatchers, on a task thread), never
 * run.
 */
import { promises as fs, type Stats } from 'node:fs';
import { join } from 'node:path';
import { MAX_ENDPOINT_BYTES, newEndpointParams } from '@shared/endpoints';
import { openRegularFile, readAtMost } from '../regular-file';
import { endpointCheck } from './endpoint-checks';

/** The extensions SvelteKit gives a module it resolves (`moduleExtensions`), in its order. */
const MODULE_EXTENSIONS = ['.js', '.ts'];

/** What `rel` below `dir` is, through plain folders with no link on the way. */
async function kind(dir: string, rel: string): Promise<'file' | 'folder' | null> {
  let at = dir;
  const parts = rel.split('/');
  for (const [i, part] of parts.entries()) {
    at = join(at, part);
    let st: Stats;
    try {
      st = await fs.lstat(at);
    } catch {
      return null;
    }
    if (st.isSymbolicLink()) return null;
    if (i === parts.length - 1) return st.isFile() ? 'file' : st.isDirectory() ? 'folder' : null;
    if (!st.isDirectory()) return null;
  }
  return null;
}

/** The largest params module whose matchers are looked for: as large as an endpoint may be (MAX_ENDPOINT_BYTES). */
const MAX_PARAMS_BYTES = MAX_ENDPOINT_BYTES;

/**
 * The text of the params module at `rel` below `dir`, found as a file by `kind`, or null past MAX_PARAMS_BYTES.
 * Read through a handle on the file that was checked (regular-file.ts), with the folders on its way looked at again
 * once it is open, so a file or folder swapped for a link since it was looked at is refused rather than read wherever
 * it leads. Throws when it cannot be read, as a read of the module always has.
 */
async function readParamsModule(dir: string, rel: string): Promise<string | null> {
  const abs = join(dir, rel);
  const { handle, stat } = await openRegularFile(abs);
  try {
    const now = (await kind(dir, rel)) === 'file' ? await fs.lstat(abs) : null;
    if (!now || now.ino !== stat.ino || now.dev !== stat.dev) throw new Error(`${rel} changed while it was being read.`);
    if (stat.size > MAX_PARAMS_BYTES) return null;
    // Read to its end, as far as the limit allows, not to the size it had: a file that grew since is read whole or refused.
    const bytes = await readAtMost(handle, MAX_PARAMS_BYTES, MAX_PARAMS_BYTES);
    return bytes && bytes.toString('utf8');
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** The first of `items` that `test` passes, asked one at a time in their order. */
async function firstOf<T>(items: readonly T[], test: (item: T) => Promise<boolean>): Promise<T | undefined> {
  for (const item of items) if (await test(item)) return item;
  return undefined;
}

/**
 * The params module SvelteKit loads for `entry` (`src/params`), found as its resolve_entry finds it: the file itself, a
 * folder's index, or the file with a module extension beside it, each in the order the folder lists them.
 */
async function resolveEntry(dir: string, entry: string): Promise<string | null> {
  const at = await kind(dir, entry);
  if (at === 'file') return entry;
  if (at === 'folder' && (await firstOf(MODULE_EXTENSIONS, async (x) => (await kind(dir, `${entry}/index${x}`)) === 'file')) !== undefined)
    return resolveEntry(dir, `${entry}/index`);
  const slash = entry.lastIndexOf('/');
  const [parent, base] = [entry.slice(0, slash), entry.slice(slash + 1)];
  if ((await kind(dir, parent)) !== 'folder') return null;
  let names: string[];
  try {
    names = await fs.readdir(join(dir, parent));
  } catch {
    return null;
  }
  const found = await firstOf(
    names,
    async (n) => (n === base || MODULE_EXTENSIONS.some((x) => n === base + x)) && (await kind(dir, `${parent}/${n}`)) === 'file'
  );
  return found ? `${parent}/${found}` : null;
}

/** How a matcher is defined, for a message that asks for one. */
const EXAMPLE = (name: string) =>
  `import { defineParams } from '@sveltejs/kit/params'; export const params = defineParams({ ${/^[A-Za-z_$][\w$]*$/.test(name) ? name : `'${name}'`}: (param) => (/^\\d+$/.test(param) ? Number(param) : undefined) })`;

/**
 * Why a new endpoint at `route` cannot have the matchers it names (`[id=integer]`), or null when it names none or the
 * site's params module (`src/params`) appears to define each. A module whose matchers cannot be told without running it
 * errs towards yes. One the site's Vite config puts elsewhere (`files: { params: … }`) is not looked for: a matcher it
 * defines is refused, and the author adds that endpoint by hand.
 */
export async function endpointMatcherProblem(dir: string, route: string, signal?: AbortSignal): Promise<string | null> {
  const matchers = [...new Set(newEndpointParams(route).flatMap((p) => (p.matcher ? [p.matcher] : [])))];
  if (!matchers.length) return null;
  const file = await resolveEntry(dir, 'src/params');
  if (!file)
    return `${route} uses the matcher ${matchers[0]}, and the site has no params module to define it: add src/params.ts with ${EXAMPLE(matchers[0])}, or leave the matcher out.`;
  const text = await readParamsModule(dir, file);
  // Larger than any params module Builder reads: its matchers are not looked for, and the author adds the endpoint.
  if (text === null)
    return `${file} is larger than Builder reads to look for matchers (${MAX_PARAMS_BYTES / 1024} KB), so ${route} cannot be checked for the matcher ${matchers[0]}: add this endpoint by hand, or leave the matcher out.`;
  const defined = await endpointCheck({ kind: 'matchers', language: file.endsWith('.ts') ? 'ts' : 'js', text }, signal);
  if (!defined) return null;
  const missing = matchers.find((m) => !defined.has(m));
  if (missing)
    return `${route} uses the matcher ${missing}, which ${file} does not define: add it to the params it exports (${EXAMPLE(missing)}), or leave the matcher out.`;
  const plain = matchers.find((m) => !defined.get(m));
  return plain
    ? `The matcher ${plain} in ${file} is not one SvelteKit can run: define it with defineParams, as a function or a schema (${EXAMPLE(plain)}).`
    : null;
}
