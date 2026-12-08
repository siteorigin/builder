/**
 * The site's parameter matchers (#3040), as a new endpoint's address names them (`/api/posts/[id=integer]`): SvelteKit
 * refuses to build a site, the preview included, with a route whose matcher its params module does not export, so an
 * endpoint is made at such an address only once the module appears to define it. The module is found as SvelteKit
 * finds it, read without following a link, and parsed (endpoint-parse.ts paramsModuleMatchers, on a task thread), never
 * run.
 */
import { promises as fs, constants as fsConstants, type Stats } from 'node:fs';
import { join } from 'node:path';
import { newEndpointParams } from '@shared/endpoints';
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

/**
 * The text of the regular file at `abs`, found as one by `kind`: read through a handle that does not follow a link, so
 * a file put back as a link since it was looked at is refused rather than read wherever it points. Throws when it
 * cannot be read, as a read of the module always has.
 */
async function readPlain(abs: string): Promise<string> {
  const handle = await fs.open(abs, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0));
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`${abs} is no longer a file.`);
    return await handle.readFile('utf8');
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
export async function endpointMatcherProblem(dir: string, route: string): Promise<string | null> {
  const matchers = [...new Set(newEndpointParams(route).flatMap((p) => (p.matcher ? [p.matcher] : [])))];
  if (!matchers.length) return null;
  const file = await resolveEntry(dir, 'src/params');
  if (!file)
    return `${route} uses the matcher ${matchers[0]}, and the site has no params module to define it: add src/params.ts with ${EXAMPLE(matchers[0])}, or leave the matcher out.`;
  const defined = await endpointCheck({
    kind: 'matchers',
    language: file.endsWith('.ts') ? 'ts' : 'js',
    text: await readPlain(join(dir, file))
  });
  if (!defined) return null;
  const missing = matchers.find((m) => !defined.has(m));
  if (missing)
    return `${route} uses the matcher ${missing}, which ${file} does not define: add it to the params it exports (${EXAMPLE(missing)}), or leave the matcher out.`;
  const plain = matchers.find((m) => !defined.get(m));
  return plain
    ? `The matcher ${plain} in ${file} is not one SvelteKit can run: define it with defineParams, as a function or a schema (${EXAMPLE(plain)}).`
    : null;
}
