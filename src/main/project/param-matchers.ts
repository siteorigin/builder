/**
 * The site's parameter matchers (#3040), as a new endpoint's address names them (`/api/posts/[id=integer]`): SvelteKit
 * refuses to build a site, the preview included, with a route whose matcher its params module does not export, so an
 * endpoint is made at such an address only once the module appears to define it. The module is parsed, never run.
 */
import { promises as fs, type Stats } from 'node:fs';
import { join } from 'node:path';
import { newEndpointParams } from '@shared/endpoints';
import { acorn, acornTsParser } from '../lazy-packages';

/** The extensions SvelteKit gives a module it resolves (`moduleExtensions`), in its order. */
const MODULE_EXTENSIONS = ['.js', '.ts'];

type Node = { type: string; [key: string]: unknown };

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

/** An expression with what TypeScript wraps around it taken off: `{ … } satisfies ParamMatchers`, `{ … } as const`. */
function unwrapped(n: Node | null | undefined): Node | null {
  while (
    n &&
    (n.type === 'TSSatisfiesExpression' ||
      n.type === 'TSAsExpression' ||
      n.type === 'TSNonNullExpression' ||
      n.type === 'ParenthesizedExpression')
  )
    n = n.expression as Node;
  return n ?? null;
}

const isFunction = (n: Node | null) => n?.type === 'ArrowFunctionExpression' || n?.type === 'FunctionExpression';

/**
 * The matchers a params module's text exports as `params`, each with whether SvelteKit can run it: every key of the
 * object `defineParams({ … })` (from `@sveltejs/kit/params`) makes, and of an object literal exported as it is, where a
 * plain function is no matcher SvelteKit can call (it calls a Standard Schema's validate) and anything else may be one.
 * An empty map when the module exports no `params`. Null when that cannot be told without running it (the text does
 * not parse, `params` is built some other way or comes from another module, the object spreads another in).
 */
export function paramsModuleMatchers(text: string, language: 'js' | 'ts'): Map<string, boolean> | null {
  let body: Node[];
  try {
    body = (
      (language === 'ts' ? acornTsParser() : acorn().Parser).parse(text, { ecmaVersion: 'latest', sourceType: 'module' }) as unknown as {
        body: Node[];
      }
    ).body;
  } catch {
    return null;
  }
  const declared = new Map<string, Node | null>();
  const defineParams = new Set<string>();
  for (const n of body) {
    if (n.type === 'ImportDeclaration' && (n.source as Node).value === '@sveltejs/kit/params' && n.importKind !== 'type')
      for (const s of n.specifiers as Node[])
        if (
          s.type === 'ImportSpecifier' &&
          s.importKind !== 'type' &&
          ((s.imported as Node).name ?? (s.imported as Node).value) === 'defineParams'
        )
          defineParams.add((s.local as Node).name as string);
    const decl = n.type === 'ExportNamedDeclaration' ? (n.declaration as Node | null) : n;
    if (decl?.type !== 'VariableDeclaration') continue;
    for (const d of decl.declarations as Node[]) {
      const id = d.id as Node;
      if (id.type === 'Identifier') declared.set(id.name as string, unwrapped(d.init as Node | null));
    }
  }
  let value: Node | null | undefined;
  for (const n of body) {
    if (n.type === 'ExportAllDeclaration' && n.exportKind !== 'type') return null;
    if (n.type !== 'ExportNamedDeclaration' || n.exportKind === 'type') continue;
    const decl = n.declaration as Node | null;
    if (
      decl?.type === 'VariableDeclaration' &&
      (decl.declarations as Node[]).some((d) => (d.id as Node).type === 'Identifier' && (d.id as Node).name === 'params')
    )
      value = declared.get('params');
    for (const s of (n.specifiers as Node[] | undefined) ?? []) {
      const exported = s.exported as Node;
      if ((exported.name ?? exported.value) !== 'params' || s.exportKind === 'type') continue;
      // Exported from another module, or a binding imported from one: what it holds is not in this text.
      const local = String((s.local as Node).name ?? (s.local as Node).value);
      if (n.source || !declared.has(local)) return null;
      value = declared.get(local);
    }
  }
  if (value === undefined) return new Map();
  let object = value;
  let defined = false;
  if (
    value?.type === 'CallExpression' &&
    (value.callee as Node).type === 'Identifier' &&
    defineParams.has((value.callee as Node).name as string) &&
    (value.arguments as Node[]).length === 1
  ) {
    object = unwrapped((value.arguments as Node[])[0]);
    defined = true;
  }
  if (object?.type !== 'ObjectExpression') return null;
  const keys = new Map<string, boolean>();
  for (const p of object.properties as Node[]) {
    if (p.type !== 'Property' || p.computed) return null;
    const key = p.key as Node;
    const name = String(key.type === 'Identifier' ? key.name : key.value);
    // `__proto__: …` sets the object's prototype: no key of its own.
    if (name === '__proto__' && !p.shorthand && !p.method) continue;
    // defineParams takes a function or a schema: a number, text or list is neither. Outside it, a getter's value is what
    // it returns, which may be a schema, but a plain function or method is no matcher on its own.
    const v = unwrapped(p.value as Node);
    keys.set(
      name,
      defined
        ? !['Literal', 'TemplateLiteral', 'ArrayExpression'].includes(v?.type ?? '')
        : p.kind !== 'init' || !(p.method || isFunction(v))
    );
  }
  return keys;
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
  const defined = paramsModuleMatchers(await fs.readFile(join(dir, file), 'utf8'), file.endsWith('.ts') ? 'ts' : 'js');
  if (!defined) return null;
  const missing = matchers.find((m) => !defined.has(m));
  if (missing)
    return `${route} uses the matcher ${missing}, which ${file} does not define: add it to the params it exports (${EXAMPLE(missing)}), or leave the matcher out.`;
  const plain = matchers.find((m) => !defined.get(m));
  return plain
    ? `The matcher ${plain} in ${file} is not one SvelteKit can run: define it with defineParams, as a function or a schema (${EXAMPLE(plain)}).`
    : null;
}
