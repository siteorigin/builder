#!/usr/bin/env node
/**
 * The architectural import boundaries (`npm run check:boundaries`, part of `npm run check:code`): which layer of `src/`
 * may import which.
 *
 * - `src/shared/` imports only within `src/shared/` (and packages that are neither Node built-ins nor Electron): the
 *   editor, the main process and the generator all load it.
 * - `src/engine/` and `src/generator/` import no Electron and nothing from `src/main/`.
 * - `src/renderer/` imports nothing from `src/main/`, no Node built-ins and no Electron: it runs in the browser. Nor
 *   does any module it loads at run time, through whatever folder: an engine module the editor calls that took up
 *   `node:fs` is reported with the chain of imports from the editor to it. Type-only imports and assets Vite loads as
 *   text or an address (`?raw`, `?url`) load no code and are not followed.
 *
 * Every import, export, `require`, dynamic `import()`, `import.meta.glob` match and worker URL counts, type-only ones
 * included, whether it is written relative or through a path alias (tsconfig.base.json). Imports are read with TypeScript's parser, so an import
 * written inside a string, comment or regular expression (code the generator emits) is not one. A `.svelte` file is read by its script
 * blocks, found with Svelte's parser.
 *
 * `ALLOWED` lists the edges `src/shared/` had when the rule arrived: each is a module still to be moved to the layer it
 * leans on, or freed of it. The list only shrinks: an edge it names that no longer occurs is reported too, so it is
 * removed as soon as it is fixed.
 *
 * `--root <dir>` checks another git checkout. Every diagnostic reads `path:line: [rule] message`; exit status 1 when
 * there is any.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import picomatch from 'picomatch';
import { parse as parseSvelte } from 'svelte/compiler';
import ts from 'typescript';
import { listFiles, readAliases } from './check-policy.mjs';

const CODE = /\.(?:[cm]?[jt]sx?|svelte)$/;
const DECLARATION = /\.d\.[cm]?ts$/;
/** A path segment of an `import.meta.glob` pattern that holds glob syntax. */
const GLOB_SYNTAX = /[*?{}[\]()!+@]/;
/** The extensions a path that leaves its own out may name, also after `/index` for a folder, in Vite's order. */
const EXTENSIONS = ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.svelte'];
/** The TypeScript source a `.js`-style specifier names (TypeScript's and Vite's own rule). */
const JS_TO_TS = { '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] };
/**
 * Whether a query has Vite load the module as text or an address rather than as code, so nothing it imports runs. A
 * worker's address (`?worker&url`) is code all the same, since Vite bundles the worker, and so is a script `?inline`.
 */
const loadsNoCode = (query) => /[?&](?:raw|url)(?:&|$)/.test(query) && !/[?&](?:shared)?worker(?:&|$)/.test(query);

/**
 * The layers the rule covers, each with what it may not import. `only`: the one folder repository modules may come
 * from; `deny`: folders it may not import from; `node` and `electron`: whether Node built-ins and Electron are allowed.
 * `reach`: the same holds for every module the layer's code loads at run time, through any folder.
 */
export const LAYERS = [
  { layer: 'src/shared', only: 'src/shared', node: false, electron: false },
  { layer: 'src/engine', deny: ['src/main'], node: true, electron: false },
  { layer: 'src/generator', deny: ['src/main'], node: true, electron: false },
  { layer: 'src/renderer', deny: ['src/main'], node: false, electron: false, reach: true }
];

/**
 * Edges `src/shared/` already had when the rule arrived, as `importer -> target`: the target is the file the import
 * names (alias resolved, query dropped, extension found). Remove an entry when its import goes.
 */
export const ALLOWED = [
  'src/shared/api.ts -> src/catalogue/font-library.ts',
  'src/shared/api.ts -> src/catalogue/pack.ts',
  'src/shared/api.ts -> src/catalogue/theme-catalogue.ts',
  'src/shared/api.ts -> src/engine/theme-updates.ts',
  'src/shared/chatSuggestions.ts -> src/engine/shipped-copy.ts',
  'src/shared/chatSuggestions.ts -> src/engine/tree.ts',
  'src/shared/chatSuggestions.ts -> src/generator/checks.ts',
  'src/shared/content.ts -> src/engine/collections.ts',
  'src/shared/content.ts -> src/engine/schema.ts',
  'src/shared/export-summary.ts -> src/engine/storefront-templates.ts',
  'src/shared/export-summary.ts -> src/pipeline/sample-content.ts',
  'src/shared/export-summary.ts -> src/pipeline/validate.ts',
  'src/shared/find-content.ts -> src/engine/business-details.ts',
  'src/shared/find-content.ts -> src/engine/published-state.ts',
  'src/shared/find-content.ts -> src/engine/tree.ts',
  'src/shared/find-content.ts -> src/engine/values.ts',
  'src/shared/find-content.ts -> src/generator/checks.ts',
  'src/shared/find-content.ts -> src/pipeline/apply.ts',
  'src/shared/footer-columns.ts -> src/engine/shipped-copy.ts',
  'src/shared/header-logo.ts -> src/engine/shipped-copy.ts',
  'src/shared/header-logo.ts -> src/engine/tree.ts',
  'src/shared/held.ts -> src/catalogue/index.ts',
  'src/shared/held.ts -> src/engine/collection-sources.ts',
  'src/shared/held.ts -> src/engine/schema.ts',
  'src/shared/held.ts -> src/engine/table.ts',
  'src/shared/held.ts -> src/engine/tree.ts',
  'src/shared/held.ts -> src/engine/values.ts',
  'src/shared/i18n/catalogs/en/welcome.ts -> src/catalogue/content.ts',
  'src/shared/insert-at.ts -> src/engine/insert-role.ts',
  'src/shared/insert-at.ts -> src/engine/semantic-tags.ts',
  'src/shared/insert-at.ts -> src/engine/slots.ts',
  'src/shared/insert-at.ts -> src/engine/tree.ts',
  'src/shared/inspect-check.ts -> src/generator/entry-template.ts',
  'src/shared/layers.ts -> src/engine/tree.ts',
  'src/shared/model.ts -> src/engine/insert-role.ts',
  'src/shared/model.ts -> src/engine/published-state.ts',
  'src/shared/model.ts -> src/engine/tree.ts',
  'src/shared/model.ts -> src/generator/checks.ts',
  'src/shared/model.ts -> src/generator/collection-loops.ts',
  'src/shared/model.ts -> src/generator/entry-template.ts',
  'src/shared/outline.ts -> src/generator/checks.ts',
  'src/shared/outline.ts -> src/generator/shipped-outlines.ts',
  'src/shared/project-feed.ts -> src/engine/draft.ts',
  'src/shared/remote-snapshot.ts -> src/catalogue/index.ts',
  'src/shared/remote-snapshot.ts -> src/engine/shipped-copy.ts',
  'src/shared/section-heading.ts -> src/generator/checks.ts',
  'src/shared/seoHandoff.ts -> src/pipeline/sample-content.ts',
  'src/shared/seoHandoff.ts -> src/pipeline/seo-rules.ts',
  'src/shared/seoHandoff.ts -> src/pipeline/validate.ts',
  'src/shared/studio-samples.ts -> src/engine/table-fixtures.ts',
  'src/shared/studio-samples.ts -> src/engine/values.ts',
  'src/shared/studio.ts -> src/engine/schema.ts',
  'src/shared/studio.ts -> src/engine/tree.ts',
  'src/shared/studio.ts -> src/engine/values.ts',
  'src/shared/studio.ts -> src/generator/index.ts',
  'src/shared/table-editor.ts -> src/engine/table.ts',
  'src/shared/ui-state.ts -> src/engine/schema.ts'
];

const within = (path, folder) => path === folder || path.startsWith(`${folder}/`);
const layerOf = (path) => LAYERS.find((l) => within(path, l.layer));
const lineAt = (text, offset) => text.slice(0, offset).split('\n').length;

/** The repository path a specifier names, before its extension is found, or undefined when it names none. */
function repositoryPath(from, bare, aliases) {
  if (bare.startsWith('.')) return posix.normalize(posix.join(posix.dirname(from), bare));
  // Vite's root-relative form.
  if (bare === '/src' || bare.startsWith('/src/')) return posix.normalize(bare.slice(1));
  const alias = Object.keys(aliases).find((a) => bare === a || bare.startsWith(`${a}/`));
  return alias ? posix.normalize(aliases[alias] + bare.slice(alias.length)) : undefined;
}

/**
 * What an import names: `[{ kind: 'path', path }]` (one per file a glob matches), or `[{ kind: 'node' }]`,
 * `[{ kind: 'electron' }]` or `[{ kind: 'package' }]`. A path is the file it resolves to when there is one.
 */
function classify(from, { specifier, glob }, aliases, files) {
  if (glob) {
    // Matched as Vite matches them (tinyglobby, through picomatch): no dotfiles, no extglobs, and only the pattern's
    // own glob part is syntax; the folder it starts from (the importer's, an alias's, and the pattern's literal leading
    // segments) is a path. A glob's `?` matches a character; Vite takes its query from the options instead. Where the
    // match is uncertain it errs towards reporting: with `caseSensitive: false` an included path is compared without
    // case throughout, and an exclusion always with case.
    const tests = (patterns, nocase) =>
      patterns.flatMap((pattern) => {
        const segments = pattern.split('/');
        const first = segments.findIndex((segment) => GLOB_SYNTAX.test(segment));
        const base = repositoryPath(from, (first < 0 ? segments : segments.slice(0, first)).join('/') || '.', aliases);
        if (base === undefined) return [];
        const fold = (text) => (nocase ? text.toLowerCase() : text);
        if (first < 0) return [(file) => fold(file) === fold(base)];
        const match = picomatch(segments.slice(first).join('/'), { dot: false, noextglob: true, nocase });
        const prefix = base === '.' ? '' : `${base}/`;
        return [(file) => fold(file).startsWith(fold(prefix)) && match(file.slice(prefix.length))];
      });
    const include = tests(glob.include, !glob.caseSensitive);
    const exclude = tests(glob.exclude, false);
    return [...files]
      .filter((f) => include.some((match) => match(f)) && !exclude.some((match) => match(f)))
      .map((f) => ({ kind: 'path', path: f }));
  }
  const bare = specifier.replace(/[?#].*$/, '');
  const path = repositoryPath(from, bare, aliases);
  if (path !== undefined) return [{ kind: 'path', path: resolveFile(path, files) ?? path }];
  if (bare === 'electron' || bare.startsWith('electron/')) return [{ kind: 'electron' }];
  if (isBuiltin(bare)) return [{ kind: 'node' }];
  return [{ kind: 'package' }];
}

/** The file a repository path names: itself, its TypeScript source, the path with an extension, or a folder's index. */
function resolveFile(path, files) {
  if (files.has(path)) return path;
  const ext = /\.[cm]?jsx?$/.exec(path)?.[0];
  const sources = (JS_TO_TS[ext] ?? []).map((to) => path.slice(0, -ext.length) + to);
  return [...sources, ...EXTENSIONS.map((e) => path + e), ...EXTENSIONS.map((e) => `${path}/index${e}`)].find((f) => files.has(f));
}

/** The script blocks of a Svelte component, as `{ code, offset }`, from Svelte's own parser. */
function svelteScripts(path, text) {
  const ast = parseSvelte(text, { filename: path, modern: true });
  return [ast.module, ast.instance]
    .filter(Boolean)
    .map((script) => ({ code: text.slice(script.content.start, script.content.end), offset: script.content.start }));
}

/**
 * The specifiers a file imports: `[{ specifier, line, typeOnly, noCode, glob }]`. Imports and re-exports (types too),
 * `import x = require()`, `import()` as a call or in a type, `require()`, `import.meta.glob` calls (`glob`: their
 * `include` and `!`-negated `exclude` patterns), and the `new URL('…', import.meta.url)` a worker is started from.
 * `typeOnly` marks an import nothing of which is loaded at run time; `noCode` one Vite loads as text or an address.
 */
export function importsOf(path, text) {
  const chunks = path.endsWith('.svelte') ? svelteScripts(path, text) : [{ code: text, offset: 0 }];
  const out = [];
  for (const { code, offset } of chunks) {
    const kind = /\.[cm]?jsx$/.test(path)
      ? ts.ScriptKind.JSX
      : /\.[cm]?js$/.test(path)
        ? ts.ScriptKind.JS
        : /x$/.test(path)
          ? ts.ScriptKind.TSX
          : ts.ScriptKind.TS;
    const source = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true, kind);
    const name = (node, typeOnly = false) => {
      if (node && ts.isStringLiteralLike(node))
        out.push({ specifier: node.text, line: lineAt(text, offset + node.getStart(source)), typeOnly, noCode: loadsNoCode(node.text) });
    };
    const visit = (node) => {
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause;
        const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : undefined;
        const typeOnly = !!clause && (clause.isTypeOnly || (!clause.name && !!named?.length && named.every((e) => e.isTypeOnly)));
        name(node.moduleSpecifier, typeOnly);
      } else if (ts.isExportDeclaration(node)) {
        const named = node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : undefined;
        name(node.moduleSpecifier, node.isTypeOnly || (!!named?.length && named.every((e) => e.isTypeOnly)));
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference))
        name(node.moduleReference.expression, node.isTypeOnly);
      else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) name(node.argument.literal, true);
      else if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
      )
        name(node.arguments[0]);
      else if (ts.isCallExpression(node) && node.expression.getText(source) === 'import.meta.glob' && node.arguments.length) {
        const [first, options] = node.arguments;
        const patterns = (ts.isArrayLiteralExpression(first) ? first.elements : [first]).filter(ts.isStringLiteralLike).map((e) => e.text);
        const option = (key) => {
          const prop =
            options && ts.isObjectLiteralExpression(options) ? options.properties.find((p) => p.name?.getText(source) === key) : undefined;
          return prop && ts.isPropertyAssignment(prop) && ts.isStringLiteralLike(prop.initializer) ? prop.initializer.text : undefined;
        };
        const query = option('query') ?? (option('as') ? `?${option('as')}` : '');
        const caseSensitive = !(
          options &&
          ts.isObjectLiteralExpression(options) &&
          options.properties.some(
            (p) =>
              p.name?.getText(source) === 'caseSensitive' && ts.isPropertyAssignment(p) && p.initializer.kind === ts.SyntaxKind.FalseKeyword
          )
        );
        out.push({
          specifier: patterns.join(', '),
          line: lineAt(text, offset + first.getStart(source)),
          typeOnly: false,
          noCode: loadsNoCode(query.startsWith('?') ? query : `?${query}`),
          glob: {
            caseSensitive,
            include: patterns.filter((p) => !p.startsWith('!')),
            exclude: patterns.filter((p) => p.startsWith('!')).map((p) => p.slice(1))
          }
        });
      } else if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        /^(?:Shared)?Worker$/.test(node.expression.text) &&
        node.arguments?.length
      ) {
        let url = node.arguments[0];
        // Vite reads the address through parentheses and type assertions (`new URL(…) as URL`).
        while (
          ts.isParenthesizedExpression(url) ||
          ts.isAsExpression(url) ||
          ts.isSatisfiesExpression(url) ||
          ts.isTypeAssertionExpression(url) ||
          ts.isNonNullExpression(url)
        )
          url = url.expression;
        if (
          ts.isNewExpression(url) &&
          ts.isIdentifier(url.expression) &&
          url.expression.text === 'URL' &&
          url.arguments?.length === 2 &&
          url.arguments[1].getText(source) === 'import.meta.url'
        )
          name(url.arguments[0]);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return out;
}

/** Why a module of `rule`'s layer may not import `target`, as `{ edge, what }`, or undefined when it may. */
function forbidden(rule, target) {
  if (target.kind === 'electron' && !rule.electron) return { edge: `${rule.layer} -> electron`, what: 'Electron' };
  if (target.kind === 'node' && !rule.node) return { edge: `${rule.layer} -> node`, what: 'a Node built-in' };
  if (target.kind !== 'path') return undefined;
  const blocked = rule.only ? !within(target.path, rule.only) : rule.deny.some((d) => within(target.path, d));
  if (!blocked) return undefined;
  const folder = /^src\/[^/]+/.exec(target.path)?.[0] ?? target.path;
  return { edge: `${rule.layer} -> ${folder}`, what: target.path };
}

/** Check a tree. `files` is the list of `{ path }` to check, read from `root`. Returns `[{ file, line, rule, message }]`. */
export function checkBoundaries({ root, files = listFiles(root), aliases = readAliases(root), allowed = ALLOWED }) {
  const violations = [];
  const add = (file, line, message) => violations.push({ file, line, rule: 'import-boundary', message });
  const paths = new Set(files.map((f) => f.path));
  const allowance = new Set(allowed);
  const used = new Set();

  /** A listed code file's imports, each with what it names, read once; undefined for anything else. */
  const graph = new Map();
  const importsFor = (path) => {
    if (!graph.has(path)) {
      let imports;
      if (paths.has(path) && CODE.test(path)) {
        try {
          const text = readFileSync(join(root, path), 'utf8');
          imports = importsOf(path, text).map((entry) => ({ ...entry, targets: classify(path, entry, aliases, paths) }));
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error;
        }
      }
      graph.set(path, imports);
    }
    return graph.get(path);
  };

  // The layer's own imports.
  for (const path of paths) {
    const rule = layerOf(path);
    const imports = rule && importsFor(path);
    if (!imports) continue;
    for (const { specifier, line, targets } of imports) {
      for (const target of targets) {
        const hit = forbidden(rule, target);
        if (!hit) continue;
        const key = `${path} -> ${target.path}`;
        if (target.kind === 'path' && allowance.has(key)) {
          used.add(key);
          continue;
        }
        add(
          path,
          line,
          `forbidden import edge ${hit.edge}: '${specifier}' ${target.kind === 'path' ? `resolves to ${hit.what}` : `is ${hit.what}`}`
        );
      }
    }
  }

  // What a `reach` layer loads at run time, through any folder: only imports that load code are followed.
  for (const rule of LAYERS.filter((l) => l.reach)) {
    const from = new Map();
    const queue = [...paths].filter((p) => within(p, rule.layer) && CODE.test(p) && !DECLARATION.test(p));
    for (const p of queue) from.set(p, undefined);
    const reported = new Set();
    for (let i = 0; i < queue.length; i++) {
      const path = queue[i];
      for (const { specifier, line, typeOnly, noCode, targets } of importsFor(path) ?? []) {
        if (typeOnly || noCode) continue;
        for (const target of targets) {
          const hit = forbidden(rule, target);
          if (hit) {
            // The layer's own imports are reported above; a forbidden module is not walked into.
            const key = `${path}:${line}:${specifier}`;
            if (within(path, rule.layer) || reported.has(key)) continue;
            reported.add(key);
            const chain = [];
            for (let p = path; p; p = from.get(p)) chain.unshift(p);
            add(
              path,
              line,
              `forbidden import edge ${hit.edge}, reached at run time through ${chain.join(' -> ')}: '${specifier}' ${target.kind === 'path' ? `resolves to ${hit.what}` : `is ${hit.what}`} (an import whose types alone are used is followed too: write it \`import type\`)`
            );
          } else if (target.kind === 'path' && !from.has(target.path) && importsFor(target.path)) {
            from.set(target.path, path);
            queue.push(target.path);
          }
        }
      }
    }
  }

  for (const key of allowance) {
    if (!used.has(key))
      add(
        key.split(' -> ')[0],
        1,
        `\`${key}\` is listed in ALLOWED (scripts/check-boundaries.mjs) but that import no longer exists; remove it from the list`
      );
  }
  return violations;
}

export function formatViolation(v) {
  return `${v.file}:${v.line}: [${v.rule}] ${v.message}`;
}

const self = fileURLToPath(import.meta.url);
const real = (p) => {
  try {
    return realpathSync(resolve(p));
  } catch {
    return undefined;
  }
};
if (process.argv[1] && real(process.argv[1]) === real(self)) {
  const flag = process.argv.indexOf('--root');
  const root = flag > 0 ? resolve(process.argv[flag + 1] ?? '.') : resolve(dirname(self), '..');
  const started = Date.now();
  let violations;
  try {
    violations = checkBoundaries({ root });
  } catch (error) {
    console.error(`check:boundaries could not run in ${root}: ${error instanceof Error ? error.message : error}`);
    process.exit(2);
  }
  for (const v of violations) console.error(formatViolation(v));
  if (violations.length) {
    console.error(`\n${violations.length} import boundary violation${violations.length === 1 ? '' : 's'}.`);
    process.exit(1);
  }
  console.log(`Import boundaries hold (${Date.now() - started} ms).`);
}
