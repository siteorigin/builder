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
  external:
    'is loaded in a way that leaves it out of the server code (an external in the project’s vite.config.js, or a require made with createRequire)',
  files: 'finds files by where its own code is as it runs, which it can’t once it is bundled',
  lookup: 'chooses which of its own modules to load as it runs, so they can’t be bundled with it',
  module: 'loads with Node.js’s own “module.require”, which it doesn’t have once it is bundled'
} as const;
type Reason = keyof typeof REASONS;
const ORDER = Object.keys(REASONS) as Reason[];

/** The packages that find and load another package's native addon: what imports one has an addon. */
const NATIVE_LOADERS = new Set([
  'bindings',
  'node-gyp-build',
  'node-gyp-build-optional-packages',
  '@mapbox/node-pre-gyp',
  'node-pre-gyp',
  'prebuild-install'
]);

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

/** The name of the property a member expression reads, when it is written out. */
const propertyRead = (node: AstNode): string | null =>
  node.computed ? plainString(node.property) : String((node.property as AstNode).name);

/** The property read from `import.meta`, when that is what `node` reads. */
const metaProperty = (node: AstNode): string | null =>
  node.type === 'MemberExpression' && isNode(node.object) && node.object.type === 'MetaProperty' ? propertyRead(node) : null;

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

/** A name loaded as a module runs, and whether by an import's rules or a require's. */
interface Load {
  spec: string;
  imported: boolean;
}

/** What a module of a package does that bundling breaks, and what it loads by a plain name as it runs. */
export interface ModuleVerdict {
  reasons: Set<Reason>;
  loads: Load[];
  /** How the names it puts together as it runs begin, where they begin with a package's: `words/plugins/`. */
  within: string[];
}

/** A name a module declares: every value it is written as given, and whether it is the bundler's `module` for a CommonJS one. */
interface Binding {
  values: AstNode[];
  wrapped: boolean;
}
const FUNCTION = /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/;
/** What keeps the `let` and `const` declared in it to itself. */
const BLOCK = /^(?:Program|BlockStatement|StaticBlock|SwitchStatement|For\w*Statement)$/;

/**
 * Judge a module by its rendered code (`program`); `exported`: the names other modules may read from it. The syntax tree
 * is laid out flat first, each node with its parent, as a bundled module can nest deeper than a call stack goes.
 */
export function judgeModule(program: unknown, exported: ReadonlySet<string> = new Set()): ModuleVerdict {
  const reasons = new Set<Reason>();
  const loads: Load[] = [];
  const within: string[] = [];
  if (!isNode(program)) return { reasons, loads, within };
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
    return (
      !!p &&
      !p.computed &&
      ((p.type === 'MemberExpression' && keys[i] === 'property') || (p.type === 'Property' && keys[i] === 'key' && !p.shorthand))
    );
  };
  // The names the module declares, each in the part of it that can read it: a Node.js name declared there is its own.
  const scopes = new Map<number, Map<string, Binding>>();
  const declare = (scope: number, pattern: unknown, value: AstNode | null, wrapped = false) => {
    const names = scopes.get(scope) ?? new Map<string, Binding>();
    scopes.set(scope, names);
    const stack = [pattern];
    while (stack.length) {
      const n = stack.pop();
      if (!isNode(n)) continue;
      if (n.type === 'Identifier') {
        const known = names.get(String(n.name)) ?? { values: [], wrapped };
        if (value && n === pattern) known.values.push(value);
        names.set(String(n.name), known);
      } else if (n.type === 'AssignmentPattern') stack.push(n.left);
      else if (n.type === 'RestElement') stack.push(n.argument);
      else if (n.type === 'Property') stack.push(n.value);
      else if (n.type === 'ArrayPattern') stack.push(...(n.elements as unknown[]));
      else if (n.type === 'ObjectPattern') stack.push(...(n.properties as unknown[]));
    }
  };
  /** The nearest part of the module around the node at `i` that is one of `type`. */
  const around = (i: number, type: RegExp) => {
    let at = parents[i];
    while (at > 0 && !type.test(nodes[at].type)) at = parents[at];
    return Math.max(at, 0);
  };
  nodes.forEach((node, i) => {
    if (node.type === 'VariableDeclarator')
      declare(around(i, nodes[parents[i]].kind === 'var' ? FUNCTION : BLOCK), node.id, isNode(node.init) ? node.init : null);
    else if (FUNCTION.test(node.type)) {
      let by = parents[i];
      while (by >= 0 && /^(?:ParenthesizedExpression|Property|ObjectExpression)$/.test(nodes[by].type)) by = parents[by];
      const wrapped = callsNamed(nodes[by], /^__commonJS(?:Min)?(?:\$\d+)?$/);
      (node.params as unknown[]).forEach((p, at) => declare(i, p, null, wrapped && at === 1));
      if (isNode(node.id)) declare(node.type === 'FunctionDeclaration' ? around(i, BLOCK) : i, node.id, null);
    } else if (node.type === 'ClassDeclaration') declare(around(i, BLOCK), node.id, null);
    else if (node.type === 'CatchClause') declare(i, node.param, null);
  });
  /** What `name` is where the node at `i` reads it, or undefined for one the module doesn't declare there. */
  const bindingAt = (i: number, name: string): Binding | undefined => {
    for (let at = i; at >= 0; at = parents[at]) {
      const found = scopes.get(at)?.get(name);
      if (found) return found;
    }
    return undefined;
  };
  // Every later value a variable is given, and where each is read.
  const reads = new Map<Binding, number[]>();
  nodes.forEach((node, i) => {
    if (node.type !== 'Identifier' || isKey(i) || (nodes[parents[i]]?.type === 'VariableDeclarator' && keys[i] === 'id')) return;
    const binding = bindingAt(i, String(node.name));
    if (!binding) return;
    const by = nodes[parents[i]];
    if (by?.type === 'AssignmentExpression' && keys[i] === 'left') binding.values.push(by.right as AstNode);
    else {
      const list = reads.get(binding);
      if (list) list.push(i);
      else reads.set(binding, [i]);
    }
  });
  /**
   * Whether a value that says where the code is (the node at `i`) is only asked after: compared, or worked out and then
   * used by nothing, as the bundler leaves a variable nothing reads. `typeof` asks no more.
   */
  const harmless = (i: number, seen = new Set<Binding>()): boolean => {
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
    const binding = bindingAt(q, name);
    if (!binding || seen.has(binding)) return !!binding;
    seen.add(binding);
    return (reads.get(binding) ?? []).every((at) => harmless(at, seen));
  };
  // What a `typeof __filename` decides between: the name isn't defined in a bundle, and the other way is taken.
  const decided = new Map<string, Set<number>>([
    ['__dirname', new Set()],
    ['__filename', new Set()]
  ]);
  nodes.forEach((node, i) => {
    if (node.type !== 'UnaryExpression' || node.operator !== 'typeof' || !named(node.argument, '__dirname', '__filename')) return;
    for (let at = i; parents[at] >= 0; at = parents[at])
      if (BRANCH_TEST[nodes[parents[at]].type] === keys[at]) decided.get(String((node.argument as AstNode).name))!.add(parents[at]);
  });
  const isDecided = (i: number, name: string) => {
    const at = decided.get(name)!;
    if (at.size) for (let p = parents[i]; p >= 0; p = parents[p]) if (at.has(p)) return true;
    return false;
  };
  /** CommonJS's own `module`, which the bundler gives each module as `(exports, module) => …` and leaves bare. */
  const isModule = (i: number) => {
    const binding = bindingAt(i, 'module');
    return named(nodes[i], 'module') && (!binding || binding.wrapped);
  };
  /** Rolldown's own `require` for what it did not bundle, one the module made for itself, or its `module.require`. */
  const isRequire = (callee: unknown): boolean => {
    if (!isNode(callee)) return false;
    const i = at.get(callee)!;
    if (callee.type === 'Identifier')
      return (
        /^__require(?:\$\d+)?$/.test(String(callee.name)) ||
        !!bindingAt(i, String(callee.name))?.values.some((v) => callsNamed(v, CREATE_REQUIRE))
      );
    return (
      callsNamed(callee, CREATE_REQUIRE) ||
      (callee.type === 'MemberExpression' && propertyRead(callee) === 'require' && isModule(at.get(callee.object as AstNode)!))
    );
  };
  const at = new Map(nodes.map((node, i) => [node, i]));
  /** Whether the module asks for `module.require` before it uses it, and so does without. */
  const asked = nodes.some(
    (node) =>
      node.type === 'UnaryExpression' &&
      node.operator === 'typeof' &&
      isNode(node.argument) &&
      node.argument.type === 'MemberExpression' &&
      isRequire(node.argument)
  );
  let computed = false;
  let addon = false;
  /** A load or lookup of `spec` as the module runs: of each value it is given, when it is a variable. */
  const load = (spec: unknown, imported: boolean) => {
    const values = isNode(spec) && spec.type === 'Identifier' ? (bindingAt(at.get(spec)!, String(spec.name))?.values ?? []) : [spec];
    if (!values.length) computed = true;
    for (const value of values) {
      const plain = plainString(value);
      if (plain !== null) {
        loads.push({ spec: plain, imported });
        continue;
      }
      computed = true;
      const start = beginning(value);
      if (/^\.{1,2}\//.test(start)) reasons.add('lookup');
      else if (/^(?:@[^/]+\/)?[^/@]+\//.test(start)) within.push(start);
    }
  };
  nodes.forEach((node, i) => {
    if (node.type === 'CallExpression') {
      const callee = node.callee as AstNode;
      const first = (node.arguments as unknown[])[0];
      if (
        callee.type === 'MemberExpression' &&
        named(callee.object, 'process') &&
        !bindingAt(i, 'process') &&
        propertyRead(callee) === 'dlopen'
      )
        reasons.add('native');
      if (
        isRequire(callee) ||
        metaProperty(callee) === 'resolve' ||
        (callee.type === 'MemberExpression' && isRequire(callee.object) && propertyRead(callee) === 'resolve')
      )
        load(first, metaProperty(callee) === 'resolve');
      // Nothing to call in a bundle, whatever it names: one that isn't installed fails either way.
      if (callee.type === 'MemberExpression' && isRequire(callee) && !callsNamed(callee, CREATE_REQUIRE)) {
        const plain = plainString(first);
        if (!asked && (plain === null || isBuiltin(plain))) reasons.add('module');
      }
    } else if (node.type === 'ImportExpression') {
      // One written out whole that leads to a file is one of the server code's own.
      const plain = plainString(node.source);
      if (plain === null || !/^(?:[./]|[a-z]:)/i.test(plain)) load(node.source, true);
    }
    const text = plainString(node) ?? (node.type === 'TemplateElement' ? (node.value as { raw: string }).raw : '');
    if (text.endsWith('.node')) addon = true;
    const meta = metaProperty(node);
    const name = node.type === 'Identifier' ? String(node.name) : '';
    const placed =
      meta === 'url' ||
      meta === 'dirname' ||
      meta === 'filename' ||
      (node.type === 'MemberExpression' &&
        /^(?:filename|path|paths)$/.test(propertyRead(node) ?? '') &&
        isModule(at.get(node.object as AstNode)!));
    if (placed) {
      if (!harmless(i)) reasons.add('files');
    } else if ((name === '__dirname' || name === '__filename') && !bindingAt(i, name) && !isKey(i) && !isDecided(i, name) && !harmless(i))
      reasons.add('files');
  });
  // Addons tried one after another by a path put together as it runs (sharp's).
  if (computed && addon) reasons.add('native');
  return { reasons, loads, within };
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

/**
 * Where `spec` is found from the file `from`, or null when it isn't there. A package that is, but gives `require` nothing
 * (one only to be imported), is found at its own folder by an import (`imported`); a require of it fails here
 * too, by a code of its own: one a module reads is told from a package that isn't there.
 */
function found(spec: string, from: string, imported: boolean): string | null {
  const require = createRequire(from);
  try {
    return require.resolve(spec);
  } catch (e) {
    if (!imported || (e as { code?: string }).code === 'MODULE_NOT_FOUND' || /^\.{1,2}\//.test(spec)) return null;
    return (require.resolve.paths(spec) ?? []).map((dir) => join(dir, packageNamed(spec))).find((dir) => existsSync(dir)) ?? null;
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
      if (
        !importer ||
        (kind !== 'require-call' && kind !== 'dynamic-import') ||
        /^[./\0]/.test(source) ||
        isAbsolute(source) ||
        isBuiltin(source)
      )
        return null;
      const at = await this.resolve(source, importer, { ...options, skipSelf: true });
      return at && ABSENT_PEER.test(at.id) ? { id: source, external: true } : null;
    },
    // An addon is no JavaScript: what stands for it is only there to be found in the server code (generateBundle). It is
    // CommonJS, so any import of it links.
    load: (id) =>
      ADDON.test(id) ? { code: 'module.exports = {};\nthrow new Error("A native addon can’t be bundled.");', moduleType: 'js' } : null,
    generateBundle(options, bundle) {
      const packages = new Map<string, Reason>();
      const refuse = (name: string, reason: Reason) => {
        const known = packages.get(name);
        if (!known || ORDER.indexOf(reason) < ORDER.indexOf(known)) packages.set(name, reason);
      };
      /** What uses a package's loader of addons, or the loader itself when nothing says. */
      const users = (id: string, name: string) => {
        const info = this.getModuleInfo(id);
        const others = [...(info?.importers ?? []), ...(info?.dynamicImporters ?? [])]
          .flatMap((i) => packageOf(i, root) ?? [])
          .filter((n) => n !== name);
        return others.length ? others : [name];
      };
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const spec of new Set([...chunk.imports, ...chunk.dynamicImports])) {
          if (spec in bundle || isBuiltin(spec)) continue;
          // A module on this computer, by its path (relative to the server code, or not) or its address.
          const path = spec.startsWith('file:')
            ? fileURLToPath(spec)
            : isAbsolute(spec)
              ? spec
              : /^\.{1,2}\//.test(spec)
                ? resolve(options.dir ?? root, dirname(chunk.fileName), spec)
                : null;
          if (path !== null) {
            // The module adapter-node writes once the server code is built isn't there yet.
            if (existsSync(path)) refuse(packageOf(path, root) ?? relative(root, path), 'external');
          } else if (spec.includes('node_modules/')) refuse(packageOf(`/${spec}`, root) ?? spec, 'external');
          // One loaded later that isn't installed is done without, or fails, as it does here. The module that loads it is
          // judged below too, for one installed beneath it; a plugin's own module has no place to look from.
          else if (
            !/^(?:#|[a-z][a-z0-9+.-]*:)/i.test(spec) &&
            (chunk.imports.includes(spec) || found(spec, join(root, 'package.json'), true) !== null)
          )
            refuse(packageNamed(spec), 'external');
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
          const { reasons, loads, within } = judgeModule(this.parse(module.code), new Set(module.renderedExports));
          // The project's own code is its author's to place files for, on this server as on any: only what it loads counts.
          if (name) for (const reason of reasons) refuse(name, reason);
          for (const start of isAbsolute(file) ? within : []) {
            const of = packageNamed(start);
            // Of the package itself, or of another that is installed.
            if (of === name || found(`${of}/package.json`, file, true) !== null) refuse(name ?? of, 'lookup');
          }
          for (const { spec, imported } of isAbsolute(file) ? loads : []) {
            if (isBuiltin(spec)) continue;
            const at = found(spec, file, imported || module.code.includes('ERR_PACKAGE_PATH_NOT_EXPORTED'));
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
