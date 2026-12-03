/**
 * A Node.js server's build that holds the packages its server code imports (#3338), for a web server where nothing can
 * be installed. adapter-node bundles every package but the project's own `dependencies`, which it leaves for
 * `npm ci --omit=dev` on the host: for this build they are bundled too.
 *
 * A package that bundling would break stops the build, named with the reason: one with a native addon, one that finds
 * files by where its own code is, and one that puts together the paths of its own modules as it runs. Each module is
 * judged as it was written into the server code, so what the build left out of a package is never held against it. A
 * load left in the server code is held against it only when what it names is installed here: one that isn't fails here
 * just as it does there, which is how a package does without an optional one. A name the package is given to load (a
 * view engine's, a configuration file's) is whoever gives it's to know.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { UNBUNDLED_PACKAGE } from './build-diagnostics';

/** Why a package can't be bundled, the first of them said when it has several. */
const REASONS = {
  native: 'is, or needs, a native addon: compiled code that can’t be bundled',
  external: 'is loaded in a way that leaves it out of the server code (an external in the project’s vite.config.js, or a require made with createRequire)',
  files: 'finds files by where its own code is as it runs, which it can’t once it is bundled',
  lookup: 'chooses which of its own modules to load as it runs, so they can’t be bundled with it'
} as const;
type Reason = keyof typeof REASONS;
const ORDER = Object.keys(REASONS) as Reason[];

/** The packages that find and load another package's native addon: what imports one has an addon. */
const NATIVE_LOADERS = new Set(['bindings', 'node-gyp-build', 'node-gyp-build-optional-packages', '@mapbox/node-pre-gyp', 'node-pre-gyp', 'prebuild-install']);

/** What every server SvelteKit builds already holds, and is built to run from a bundle. */
const FRAMEWORK = new Set(['svelte', '@sveltejs/kit', '@sveltejs/adapter-node', '@sveltejs/adapter-server']);

/** How many packages the stop names. */
const NAMED = 3;

type AstNode = { type: string; [key: string]: unknown };
const isNode = (v: unknown): v is AstNode => !!v && typeof v === 'object' && typeof (v as AstNode).type === 'string';
const named = (node: unknown, ...names: string[]) => isNode(node) && node.type === 'Identifier' && names.includes(String(node.name));

/** A string written out whole: a literal, or a template with nothing put into it. */
function plainString(node: unknown): string | null {
  if (!isNode(node)) return null;
  if (node.type === 'Literal') return typeof node.value === 'string' ? node.value : null;
  if (node.type !== 'TemplateLiteral' || (node.expressions as unknown[]).length) return null;
  return (node.quasis as Array<{ value: { cooked?: string } }>)[0]?.value.cooked ?? null;
}

/** How a string put together as it runs begins: its first part written out, or ''. */
function beginning(node: unknown): string {
  let at = node;
  while (isNode(at) && at.type === 'BinaryExpression' && at.operator === '+') at = at.left;
  if (isNode(at) && at.type === 'TemplateLiteral') return (at.quasis as Array<{ value: { cooked?: string } }>)[0]?.value.cooked ?? '';
  return plainString(at) ?? '';
}

/** The property read from `import.meta`, when that is what `node` reads. */
const metaProperty = (node: AstNode): string | null =>
  node.type === 'MemberExpression' && isNode(node.object) && node.object.type === 'MetaProperty' && !node.computed ? String((node.property as AstNode).name) : null;

/** Whether `node` is a call of `name`, bare, as a property of a module's namespace, or as `(0, ns.name)(…)`. */
function callsNamed(node: unknown, name: RegExp): boolean {
  if (!isNode(node) || node.type !== 'CallExpression') return false;
  let callee = node.callee as AstNode;
  if (callee.type === 'SequenceExpression') callee = (callee.expressions as AstNode[]).at(-1)!;
  const id = callee.type === 'MemberExpression' && !callee.computed ? (callee.property as AstNode) : callee;
  return id.type === 'Identifier' && name.test(String(id.name));
}
const CREATE_REQUIRE = /^createRequire(?:\$\d+)?$/;
/** A path made into an address or back, which says no more of where the code is than what it is given. */
const PATH_FORM = /^(?:fileURLToPath|pathToFileURL)(?:\$\d+)?$/;
/** The folder of one: no different where the value goes nowhere. */
const DIRNAME = /^dirname(?:\$\d+)?$/;
/** The variables a build tool writes at the top of every ES module it makes, whether the module reads them or not. */
const SHIM = /^_*(?:file|dir)name(?:\$\d+)?$/;
const COMPARISONS = new Set(['===', '!==', '==', '!=']);
const BRANCH_TEST: Record<string, string> = { ConditionalExpression: 'test', IfStatement: 'test', LogicalExpression: 'left' };

/** What a module of a package does that bundling breaks, and what it loads by a plain name as it runs. */
export interface ModuleVerdict {
  reasons: Set<Reason>;
  loads: string[];
}

/**
 * Judge a module by its rendered code (`program`); `exported`: the names other modules may read from it. The syntax tree
 * is laid out flat first, each node with its parent, as a bundled module can nest deeper than a call stack goes.
 */
export function judgeModule(program: unknown, exported: ReadonlySet<string> = new Set()): ModuleVerdict {
  const reasons = new Set<Reason>();
  const loads: string[] = [];
  if (!isNode(program)) return { reasons, loads };
  const nodes: AstNode[] = [program];
  const parents: number[] = [-1];
  const keys: string[] = [''];
  for (let i = 0; i < nodes.length; i++) {
    for (const [key, value] of Object.entries(nodes[i])) {
      for (const c of Array.isArray(value) ? value : [value]) {
        if (!isNode(c)) continue;
        nodes.push(c);
        parents.push(i);
        keys.push(key);
      }
    }
  }
  /** Whether the identifier at `i` is only a property's name. */
  const isKey = (i: number) => {
    const p = nodes[parents[i]];
    return !!p && !p.computed && ((p.type === 'MemberExpression' && keys[i] === 'property') || (p.type === 'Property' && keys[i] === 'key' && !p.shorthand));
  };
  // The module's own names, wherever in it they are declared, with what each is first given; a Node.js name among them
  // is the module's own. And each `require` the module makes for itself.
  const own = new Set<string>();
  const given = new Map<string, AstNode>();
  const made = new Set<string>();
  const reads = new Map<string, number[]>();
  const declare = (pattern: unknown) => {
    const stack = [pattern];
    while (stack.length) {
      const n = stack.pop();
      if (!isNode(n)) continue;
      if (n.type === 'Identifier') own.add(String(n.name));
      else if (n.type === 'AssignmentPattern') stack.push(n.left);
      else if (n.type === 'RestElement') stack.push(n.argument);
      else if (n.type === 'Property') stack.push(n.value);
      else if (n.type === 'ArrayPattern') stack.push(...(n.elements as unknown[]));
      else if (n.type === 'ObjectPattern') stack.push(...(n.properties as unknown[]));
    }
  };
  nodes.forEach((node, i) => {
    if (node.type === 'VariableDeclarator') {
      declare(node.id);
      if (named(node.id, String((node.id as AstNode).name)) && isNode(node.init)) {
        const name = String((node.id as AstNode).name);
        if (!given.has(name)) given.set(name, node.init);
        if (callsNamed(node.init, CREATE_REQUIRE)) made.add(name);
      }
    } else if (/^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node.type)) (node.params as unknown[]).forEach(declare);
    else if (node.type === 'Identifier' && !isKey(i) && !(nodes[parents[i]]?.type === 'VariableDeclarator' && keys[i] === 'id')) {
      const name = String(node.name);
      const list = reads.get(name);
      if (list) list.push(i);
      else reads.set(name, [i]);
    }
  });
  /**
   * Whether a value that says where the code is (the node at `i`) is only asked after: compared, or worked out and then
   * used by nothing, as the bundler leaves a variable nothing reads. `typeof` asks no more.
   */
  const harmless = (i: number, seen = new Set<string>()): boolean => {
    let p = parents[i];
    const meta = metaProperty(nodes[i]) !== null;
    while (p >= 0 && callsNamed(nodes[p], PATH_FORM)) p = parents[p];
    const use = nodes[p];
    if (!use) return false;
    if (use.type === 'UnaryExpression' && use.operator === 'typeof') return true;
    if (use.type === 'BinaryExpression' && COMPARISONS.has(String(use.operator))) return true;
    if (meta && callsNamed(use, CREATE_REQUIRE)) return true;
    let q = p;
    while (q >= 0 && (callsNamed(nodes[q], DIRNAME) || callsNamed(nodes[q], PATH_FORM))) q = parents[q];
    const end = nodes[q];
    if (!end) return false;
    if (end.type === 'ExpressionStatement') return true;
    // One of a build tool's own variables, by what reads it; any other may be read from another module.
    if (end.type !== 'VariableDeclarator' || !isNode(end.id) || end.id.type !== 'Identifier') return false;
    const name = String(end.id.name);
    if (!SHIM.test(name) || exported.has(name.replace(/\$\d+$/, ''))) return false;
    if (seen.has(name)) return true;
    seen.add(name);
    return (reads.get(name) ?? []).every((r) => harmless(r, seen));
  };
  // What a `typeof __filename` decides between: the name isn't defined in a bundle, and the other way is taken.
  const decided = new Map<string, Set<number>>([['__dirname', new Set()], ['__filename', new Set()]]);
  nodes.forEach((node, i) => {
    if (node.type !== 'UnaryExpression' || node.operator !== 'typeof' || !named(node.argument, '__dirname', '__filename')) return;
    for (let at = i; parents[at] >= 0; at = parents[at]) if (BRANCH_TEST[nodes[parents[at]].type] === keys[at]) decided.get(String((node.argument as AstNode).name))!.add(parents[at]);
  });
  const isDecided = (i: number, name: string) => {
    const at = decided.get(name)!;
    if (at.size) for (let p = parents[i]; p >= 0; p = parents[p]) if (at.has(p)) return true;
    return false;
  };
  /** Rolldown's own `require` for what it did not bundle, or one the module made for itself. */
  const isRequire = (callee: unknown): boolean =>
    isNode(callee) && ((callee.type === 'Identifier' && (/^__require(?:\$\d+)?$/.test(String(callee.name)) || made.has(String(callee.name)))) || callsNamed(callee, CREATE_REQUIRE));
  let computed = false;
  let addon = false;
  /** A load or lookup of `spec` as the module runs. */
  const load = (spec: unknown) => {
    const value = isNode(spec) && spec.type === 'Identifier' ? (given.get(String(spec.name)) ?? spec) : spec;
    const plain = plainString(value);
    if (plain !== null) loads.push(plain);
    else {
      computed = true;
      if (/^\.{1,2}\//.test(beginning(value))) reasons.add('lookup');
    }
  };
  nodes.forEach((node, i) => {
    if (node.type === 'CallExpression') {
      const callee = node.callee as AstNode;
      const first = (node.arguments as unknown[])[0];
      if (callee.type === 'MemberExpression' && named(callee.object, 'process') && !own.has('process') && named(callee.property, 'dlopen')) reasons.add('native');
      if (isRequire(callee) || metaProperty(callee) === 'resolve' || (callee.type === 'MemberExpression' && isRequire(callee.object) && named(callee.property, 'resolve'))) load(first);
    } else if (node.type === 'ImportExpression' && plainString(node.source) === null) load(node.source);
    const text = plainString(node) ?? (node.type === 'TemplateElement' ? (node.value as { raw: string }).raw : '');
    if (text.endsWith('.node')) addon = true;
    const meta = metaProperty(node);
    const name = node.type === 'Identifier' ? String(node.name) : '';
    if (meta === 'url' || meta === 'dirname' || meta === 'filename') {
      if (!harmless(i)) reasons.add('files');
    } else if ((name === '__dirname' || name === '__filename') && !own.has(name) && !isKey(i) && !isDecided(i, name) && !harmless(i)) reasons.add('files');
  });
  // Addons tried one after another by a path put together as it runs (sharp's).
  if (computed && addon) reasons.add('native');
  return { reasons, loads };
}

const posix = (path: string) => path.replaceAll('\\', '/');
const withoutQuery = (id: string) => id.replace(/[?#].*$/, '');
/** The package a bare specifier names. */
const packageNamed = (spec: string) => /^(?:@[^/]+\/)?[^/]+/.exec(spec)?.[0] ?? spec;

/** The package a module's file belongs to, or null for the project's own code (`root`). */
export function packageOf(id: string, root: string): string | null {
  const file = posix(withoutQuery(id));
  const at = file.lastIndexOf('/node_modules/');
  if (at >= 0) return packageNamed(file.slice(at + '/node_modules/'.length));
  // A package linked from a folder of its own, in the project or elsewhere: the nearest package.json that names one.
  const top = posix(resolve(root));
  for (let dir = dirname(file); dir !== top; dir = dirname(dir)) {
    try {
      const { name } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: unknown };
      if (typeof name === 'string' && name) return name;
    } catch {
      // None here, or none that names a package.
    }
    if (dir === dirname(dir)) return null;
  }
  return null;
}

/** Where `spec` is found from the file `from`, installed or on disk, or null when it isn't. */
function found(spec: string, from: string): string | null {
  try {
    return createRequire(from).resolve(spec);
  } catch {
    return null;
  }
}

/** The stop's message: each package with its reason, and what to do. */
export function unbundledMessage(packages: ReadonlyMap<string, Reason>): string {
  const all = [...packages].sort(([a, x], [b, y]) => ORDER.indexOf(x) - ORDER.indexOf(y) || (a < b ? -1 : 1));
  const more = all.length - NAMED;
  const said = all.slice(0, NAMED).map(([name, reason]) => `“${name}” ${REASONS[reason]}.`);
  return `The website’s server code uses ${all.length === 1 ? 'a package' : 'packages'} that can’t be bundled for your web server, so nothing was published. ${said.join(' ')}${more > 0 ? ` ${more} more ${more === 1 ? 'package' : 'packages'} can’t be bundled either.` : ''} Replace ${all.length === 1 ? 'it' : 'them'} with ${all.length === 1 ? 'a package' : 'packages'} that can be bundled, then publish again.`;
}

/** Vite's stand-in for an optional peer dependency that isn't installed. */
const ABSENT_PEER = /^\0?__vite-optional-peer-dep:/;
const ADDON = /\.node(?:[?#].*)?$/;

/**
 * The build's plugin, and why it stopped the build once it has (`refusal`): the bundler reports a plugin's error inside
 * one of its own.
 */
export function bundlePackages(root: string): { plugin: Plugin; refusal: () => Error | null } {
  let refusal: Error | null = null;
  const plugin: Plugin = {
    name: 'siteorigin-bundle-packages',
    apply: 'build',
    enforce: 'pre',
    applyToEnvironment: (environment) => environment.name === 'ssr',
    // Once every plugin's settings are merged: adapter-node's list of the project's dependencies, and any of the
    // project's own, is what is left out of the server code. Set in place, as merging would only add to it.
    configEnvironment: {
      order: 'post',
      handler(name, config) {
        if (name !== 'ssr') return;
        config.resolve = { ...config.resolve, external: [], noExternal: true };
      }
    },
    /**
     * An optional peer dependency that isn't installed, loaded as the package runs: left as it is written, so it fails
     * every time it is asked for and with Node.js's own error, whose code packages read. Vite's stand-in is a module.
     */
    async resolveId(source, importer, options) {
      const { kind } = options as { kind?: string };
      if (!importer || (kind !== 'require-call' && kind !== 'dynamic-import') || /^[./\0]/.test(source) || isAbsolute(source) || isBuiltin(source)) return null;
      const at = await this.resolve(source, importer, { ...options, skipSelf: true });
      return at && ABSENT_PEER.test(at.id) ? { id: source, external: true } : null;
    },
    // An addon is no JavaScript: what stands for it is only there to be found in the server code (generateBundle). It is
    // CommonJS, so any import of it links.
    load: (id) => (ADDON.test(id) ? { code: 'module.exports = {};\nthrow new Error("A native addon can’t be bundled.");', moduleType: 'js' } : null),
    generateBundle(options, bundle) {
      const packages = new Map<string, Reason>();
      const refuse = (name: string, reason: Reason) => {
        const known = packages.get(name);
        if (!known || ORDER.indexOf(reason) < ORDER.indexOf(known)) packages.set(name, reason);
      };
      /** What uses a package's loader of addons, or the loader itself when nothing says. */
      const users = (id: string, name: string) => {
        const info = this.getModuleInfo(id);
        const others = [...(info?.importers ?? []), ...(info?.dynamicImporters ?? [])].flatMap((i) => packageOf(i, root) ?? []).filter((n) => n !== name);
        return others.length ? others : [name];
      };
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const spec of new Set([...chunk.imports, ...chunk.dynamicImports])) {
          if (spec in bundle || isBuiltin(spec)) continue;
          // A module on this computer, by its path (relative to the server code, or not) or its address.
          const path = spec.startsWith('file:') ? fileURLToPath(spec) : isAbsolute(spec) ? spec : /^\.{1,2}\//.test(spec) ? resolve(options.dir ?? root, dirname(chunk.fileName), spec) : null;
          if (path !== null) {
            // The module adapter-node writes once the server code is built isn't there yet.
            if (existsSync(path)) refuse(packageOf(path, root) ?? relative(root, path), 'external');
          } else if (!/^(?:#|[a-z][a-z0-9+.-]*:)/i.test(spec)) {
            // One loaded later that isn't installed is done without, or fails, as it does here.
            const name = packageNamed(spec);
            if (chunk.imports.includes(spec) || existsSync(join(root, 'node_modules', name))) refuse(name, 'external');
          }
        }
        for (const [id, module] of Object.entries(chunk.modules)) {
          if (id.startsWith('\0') || !module.code) continue;
          const file = withoutQuery(id);
          const name = packageOf(id, root);
          if (ADDON.test(id)) {
            refuse(name ?? relative(root, file), 'native');
            continue;
          }
          if (name && FRAMEWORK.has(name)) continue;
          if (name && NATIVE_LOADERS.has(name)) {
            for (const user of users(id, name)) refuse(user, 'native');
            continue;
          }
          const { reasons, loads } = judgeModule(this.parse(module.code), new Set(module.renderedExports));
          // The project's own code is its author's to place files for, on this server as on any: only what it loads counts.
          if (name) for (const reason of reasons) refuse(name, reason);
          for (const spec of isAbsolute(file) ? loads : []) {
            if (isBuiltin(spec)) continue;
            const at = found(spec, file);
            if (at === null) continue;
            const of = packageOf(at, root);
            if (ADDON.test(at)) refuse(of ?? name ?? relative(root, at), 'native');
            else if (of && of !== name) refuse(of, 'external');
            else if (name) refuse(name, 'files');
          }
        }
      }
      if (!packages.size) return;
      const message = unbundledMessage(packages);
      refusal = Object.assign(new Error(message), { code: UNBUNDLED_PACKAGE });
      // One of its own: the bundler writes its own code over the one on what it catches.
      throw new Error(message);
    }
  };
  return { plugin, refusal: () => refusal };
}
