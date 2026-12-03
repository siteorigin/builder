/**
 * A Node.js server's build that holds the packages its server code imports (#3338), for a web server where nothing can
 * be installed. adapter-node bundles every package but the project's own `dependencies`, which it leaves for
 * `npm ci --omit=dev` on the host: for this build they are bundled too.
 *
 * A package that bundling would break stops the build, named with the reason: one with a native addon, one that finds
 * files by where its own code is, and one that chooses the modules it loads as it runs. Each module is judged as it was
 * written into the server code, so what the build left out of a package is never held against it, and what a package
 * does without (a load or a path it tries, with a fallback) is left to run. A package that isn't installed is no reason
 * either: loading it fails here just as it would after an install.
 */
import { existsSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, relative } from 'node:path';
import type { Plugin } from 'vite';
import { UNBUNDLED_PACKAGE } from './build-diagnostics';

/** Why a package can't be bundled, the first of them said when it has several. */
const REASONS = {
  native: 'is, or needs, a native addon: compiled code that can’t be bundled',
  external: 'is left out of the server code by the project’s vite.config.js',
  files: 'reads files from its own folder as it runs, which it can’t find once it is bundled',
  lookup: 'chooses which modules to load as it runs, so they can’t be bundled with it'
} as const;
type Reason = keyof typeof REASONS;
const ORDER = Object.keys(REASONS) as Reason[];

/** The packages that find and load another package's native addon: what imports one has an addon. */
const NATIVE_LOADERS = new Set(['bindings', 'node-gyp-build', 'node-gyp-build-optional-packages', '@mapbox/node-pre-gyp', 'node-pre-gyp', 'prebuild-install']);

/** SvelteKit's own packages and Svelte, which its adapters always bundle: what they look for as they run is theirs to place. */
const FRAMEWORK = /^(?:svelte|@sveltejs\/.+)$/;

/** How many packages the stop names. */
const NAMED = 3;

type AstNode = { type: string; [key: string]: unknown };
const isNode = (v: unknown): v is AstNode => !!v && typeof v === 'object' && typeof (v as AstNode).type === 'string';
const children = (node: AstNode): AstNode[] => Object.values(node).flatMap((v) => (Array.isArray(v) ? v.filter(isNode) : isNode(v) ? [v] : []));
const named = (node: unknown, ...names: string[]) => isNode(node) && node.type === 'Identifier' && names.includes(String(node.name));
const isFunction = (node: AstNode) => /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node.type);

/** A string written out whole: a literal, or a template with nothing put into it. */
function plainString(node: unknown): string | null {
  if (!isNode(node)) return null;
  if (node.type === 'Literal') return typeof node.value === 'string' ? node.value : null;
  if (node.type !== 'TemplateLiteral' || (node.expressions as unknown[]).length) return null;
  return (node.quasis as Array<{ value: { cooked?: string } }>)[0]?.value.cooked ?? null;
}

/** Whether `node` holds one `test` is true of, below any function of its own too unless `shallow`. */
function holds(node: AstNode, test: (n: AstNode) => boolean, shallow = false): boolean {
  return test(node) || children(node).some((c) => !(shallow && isFunction(c)) && holds(c, test, shallow));
}

/** `import.meta`, and the property read from it when there is one. */
const metaProperty = (node: AstNode): string | null =>
  node.type === 'MemberExpression' && isNode(node.object) && node.object.type === 'MetaProperty' && !node.computed ? String((node.property as AstNode).name) : null;

/** A call whose callee is named `name`, bare, as a property of a module's namespace, or as `(0, ns.name)(…)`. */
function callsNamed(node: unknown, name: RegExp): node is AstNode {
  if (!isNode(node) || node.type !== 'CallExpression') return false;
  let callee = node.callee as AstNode;
  if (callee.type === 'SequenceExpression') callee = (callee.expressions as AstNode[]).at(-1)!;
  const id = callee.type === 'MemberExpression' && !callee.computed ? (callee.property as AstNode) : callee;
  return id.type === 'Identifier' && name.test(String(id.name));
}
const CREATE_REQUIRE = /^createRequire(?:\$\d+)?$/;
/** A path made into an address or back, which says no more of where the code is than what it is given. */
const PATH_FORM = /^(?:fileURLToPath|pathToFileURL)(?:\$\d+)?$/;
const SHIM = /^_*(?:file|dir)name(?:\$\d+)?$/;
/**
 * A path worked out and then used by nothing: what the bundler leaves of a variable nothing reads, since it can't know
 * that the calls that made its value do nothing else.
 */
function discarded(node: AstNode): boolean {
  if (node.type !== 'ExpressionStatement') return false;
  let at = node.expression as AstNode;
  while (callsNamed(at, PATH_FORM) || callsNamed(at, /^dirname(?:\$\d+)?$/)) at = (at.arguments as AstNode[])[0] ?? node;
  return metaProperty(at) !== null || (at.type === 'Identifier' && SHIM.test(String(at.name)));
}
const COMPARISONS = new Set(['===', '!==', '==', '!=']);

/**
 * Why a module of a package can't run once it is bundled, by its rendered code (`program`); null when it can.
 * `exported`: the names other modules may read from it. `addonAt`: whether a relative path from its file, without an
 * extension, is a native addon's.
 */
export function unbundledReason(program: unknown, exported: ReadonlySet<string> = new Set(), addonAt: (spec: string) => boolean = () => false): Reason | null {
  if (!isNode(program)) return null;
  const found = new Set<Reason>();
  // Rolldown's own `require` for what it did not bundle, and each one the module makes for itself.
  const made = new Set<string>();
  const declared = new Set<string>();
  // Where each variable's value is written, and how often its name is read outside its own declaration.
  const reads = new Map<string, Array<AstNode | null>>();
  const survey = (node: AstNode, within: AstNode | null) => {
    if (discarded(node)) return;
    if (node.type === 'VariableDeclarator' && isNode(node.id) && node.id.type === 'Identifier') {
      declared.add(String(node.id.name));
      if (callsNamed(node.init, CREATE_REQUIRE)) made.add(String(node.id.name));
      if (isNode(node.init)) survey(node.init, node);
      return;
    }
    if (node.type === 'Identifier') {
      const name = String(node.name);
      reads.set(name, [...(reads.get(name) ?? []), within]);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      // A property's name is no variable's.
      if (!node.computed && ((node.type === 'MemberExpression' && key === 'property') || (node.type === 'Property' && key === 'key'))) continue;
      for (const c of Array.isArray(value) ? value : [value]) if (isNode(c)) survey(c, within);
    }
  };
  survey(program, null);
  /**
   * Whether `declarator` is one of the `__filename` and `__dirname` a build tool writes at the top of every ES module it
   * makes, used by nothing but another of them. Any other variable may be read from another module.
   */
  const unused = (declarator: AstNode, seen = new Set<AstNode>()): boolean => {
    if (seen.has(declarator)) return true;
    seen.add(declarator);
    const name = String((declarator.id as AstNode).name);
    return SHIM.test(name) && !exported.has(name.replace(/\$\d+$/, '')) && (reads.get(name) ?? []).every((by) => by !== null && unused(by, seen));
  };
  const isRequire = (callee: unknown): boolean => isNode(callee) && ((callee.type === 'Identifier' && (/^__require(?:\$\d+)?$/.test(String(callee.name)) || made.has(String(callee.name)))) || callsNamed(callee, CREATE_REQUIRE));
  const own = (callee: AstNode) => callee.type !== 'Identifier' || made.has(String(callee.name));

  let computed = false;
  /**
   * `guarded`: a failure here is caught, and the module goes on without. `checked`: the names the code around asks
   * after with `typeof` first, which are not defined in a bundle. `ancestors`: innermost last.
   */
  const walk = (node: AstNode, guarded: boolean, checked: ReadonlySet<string>, ancestors: AstNode[]): void => {
    if (discarded(node)) return;
    const parent = ancestors.at(-1);
    if (node.type === 'VariableDeclarator' && isNode(node.id) && node.id.type === 'Identifier' && isNode(node.init) && unused(node) && holds(node.init, (n) => metaProperty(n) !== null)) return;
    if (node.type === 'CallExpression') {
      const callee = node.callee as AstNode;
      const spec = plainString((node.arguments as unknown[])[0]);
      if (callee.type === 'MemberExpression' && named(callee.object, 'process') && named(callee.property, 'dlopen')) found.add('native');
      if (isRequire(callee)) {
        if (spec === null) {
          computed = true;
          if (!guarded) found.add('lookup');
        } else if (spec.endsWith('.node') || (/^\.{1,2}\//.test(spec) && addonAt(spec))) found.add('native');
        // Rolldown leaves only what is not installed; what the module requires by itself was never looked at.
        else if (own(callee) && !guarded && !isBuiltin(spec)) found.add('lookup');
      } else if (callee.type === 'MemberExpression' && isRequire(callee.object) && named(callee.property, 'resolve') && !guarded && !(spec !== null && isBuiltin(spec))) found.add('lookup');
      if (metaProperty(callee) === 'resolve' && !guarded) found.add('lookup');
    }
    if (node.type === 'ImportExpression' && plainString(node.source) === null && !guarded) found.add('lookup');
    const meta = metaProperty(node);
    const path = meta === 'url' || meta === 'dirname' || meta === 'filename' || (named(node, '__dirname', '__filename') && !declared.has(String(node.name)));
    const key = parent && !parent.computed && ((parent.type === 'MemberExpression' && parent.property === node) || (parent.type === 'Property' && parent.key === node && parent.value !== node));
    if (path && !key && !guarded && !checked.has(String(node.name))) {
      // Made into a path or an address first, it still only says where the code is.
      let at = ancestors.length - 1;
      while (at >= 0 && callsNamed(ancestors[at], PATH_FORM)) at--;
      const use = ancestors[at];
      const harmless = !!use && ((use.type === 'UnaryExpression' && use.operator === 'typeof') || (use.type === 'BinaryExpression' && COMPARISONS.has(String(use.operator))) || (meta !== null && callsNamed(use, CREATE_REQUIRE)));
      if (!harmless) found.add('files');
    }

    // What runs in a function runs whenever it is called: nothing around where it is written catches it then.
    const inner = isFunction(node) ? false : guarded;
    const below = [...ancestors, node];
    if (node.type === 'TryStatement') {
      const handler = node.handler as AstNode | null;
      // A catch that throws again lets the failure through.
      const caught = !!handler && !holds(handler, (n) => n.type === 'ThrowStatement', true);
      walk(node.block as AstNode, inner || caught, checked, below);
      if (handler) walk(handler, inner, checked, below);
      if (isNode(node.finalizer)) walk(node.finalizer, inner, checked, below);
      return;
    }
    const test = node.type === 'ConditionalExpression' || node.type === 'IfStatement' ? node.test : node.type === 'LogicalExpression' ? node.left : null;
    const asked = isNode(test) ? ['__dirname', '__filename'].filter((name) => holds(test, (n) => n.type === 'UnaryExpression' && n.operator === 'typeof' && named(n.argument, name))) : [];
    const known = asked.length ? new Set([...checked, ...asked]) : checked;
    for (const c of children(node)) walk(c, inner, known, below);
  };
  walk(program, false, new Set(), []);
  // Addons tried one after another by a path put together as it runs (sharp's), whatever is caught between them.
  if (computed && holds(program, (n) => (plainString(n) ?? (n.type === 'TemplateElement' ? (n.value as { raw: string }).raw : '')).endsWith('.node'))) found.add('native');
  return ORDER.find((r) => found.has(r)) ?? null;
}

const posix = (path: string) => path.replaceAll('\\', '/');
const withoutQuery = (id: string) => id.replace(/[?#].*$/, '');

/** The package a module's file belongs to, or null for the project's own code (`root`). */
export function packageOf(id: string, root: string): string | null {
  const file = posix(withoutQuery(id));
  const at = file.lastIndexOf('/node_modules/');
  if (at >= 0) return /^(?:@[^/]+\/)?[^/]+/.exec(file.slice(at + '/node_modules/'.length))?.[0] ?? null;
  // A package linked from a folder elsewhere: the nearest package.json that names one.
  const rel = posix(relative(root, file));
  if (!rel.startsWith('../') && !/^[a-z]:/i.test(rel)) return null;
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    try {
      const { name } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: unknown };
      if (typeof name === 'string' && name) return name;
    } catch {
      // None here, or none that names a package.
    }
    if (dir === dirname(dir)) return null;
  }
}

/** The stop's message: each package with its reason, and what to do. */
export function unbundledMessage(packages: ReadonlyMap<string, Reason>): string {
  const all = [...packages].sort(([a, x], [b, y]) => ORDER.indexOf(x) - ORDER.indexOf(y) || (a < b ? -1 : 1));
  const more = all.length - NAMED;
  const said = all.slice(0, NAMED).map(([name, reason]) => `“${name}” ${REASONS[reason]}.`);
  return `The website’s server code uses ${all.length === 1 ? 'a package' : 'packages'} that can’t be bundled for your web server, so nothing was published. ${said.join(' ')}${more > 0 ? ` ${more} more ${more === 1 ? 'package' : 'packages'} can’t be bundled either.` : ''} Use ${all.length === 1 ? 'a package' : 'packages'} written only in JavaScript instead, then publish again.`;
}

/** Vite's stand-in for an optional peer dependency that isn't installed: `__vite-optional-peer-dep:<package>:<its user>`. */
const ABSENT_PEER = /^(?:\0)?__vite-optional-peer-dep:(.+):[^:]*$/;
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
    // project's own, is what is left out of the server code. Changed in place, as merging would only add to it.
    configEnvironment: {
      order: 'post',
      handler(name, config) {
        if (name !== 'ssr') return;
        config.resolve = { ...config.resolve, external: [], noExternal: true };
      }
    },
    load(id) {
      // An addon is no JavaScript: what stands for it is only there to be found in the server code (generateBundle).
      if (ADDON.test(id)) return { code: 'throw new Error("A native addon can’t be bundled.");', moduleType: 'js' };
      // Packages go on without an optional one by its error's code, as Node.js gives it.
      const absent = ABSENT_PEER.exec(id)?.[1];
      if (absent !== undefined) return { code: `throw Object.assign(new Error(${JSON.stringify(`Cannot find module '${absent}'`)}), { code: 'MODULE_NOT_FOUND' });`, moduleType: 'js' };
      return null;
    },
    generateBundle(_options, bundle) {
      const packages = new Map<string, Reason>();
      const refuse = (name: string, reason: Reason) => {
        const known = packages.get(name);
        if (!known || ORDER.indexOf(reason) < ORDER.indexOf(known)) packages.set(name, reason);
      };
      /** What uses a package's own loader of addons, or an addon's file: the package it belongs to, else itself. */
      const users = (id: string, name: string) => {
        const others = [...(this.getModuleInfo(id)?.importers ?? []), ...(this.getModuleInfo(id)?.dynamicImporters ?? [])].flatMap((i) => packageOf(i, root) ?? []).filter((n) => n !== name);
        return others.length ? others : [name];
      };
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const spec of [...chunk.imports, ...chunk.dynamicImports]) {
          // The other files of the server code, Node.js's own modules, and the module adapter-node writes later.
          if (spec in bundle || isBuiltin(spec) || /^(?:[./#]|[a-z][a-z0-9+.-]*:)/i.test(spec)) continue;
          const name = /^(?:@[^/]+\/)?[^/]+/.exec(spec)![0];
          // One loaded later that isn't installed is done without, or fails, as it does here.
          if (chunk.imports.includes(spec) || existsSync(join(root, 'node_modules', name))) refuse(name, 'external');
        }
        for (const [id, module] of Object.entries(chunk.modules)) {
          if (id.startsWith('\0') || !module.code) continue;
          const name = packageOf(id, root);
          if (ADDON.test(id)) refuse(name ?? relative(root, withoutQuery(id)), 'native');
          if (!name || ADDON.test(id) || FRAMEWORK.test(name)) continue;
          if (NATIVE_LOADERS.has(name)) {
            for (const user of users(id, name)) refuse(user, 'native');
            continue;
          }
          const folder = dirname(withoutQuery(id));
          const reason = unbundledReason(this.parse(module.code), new Set(module.renderedExports), (spec) => existsSync(join(folder, `${spec}.node`)));
          if (reason) refuse(name, reason);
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
