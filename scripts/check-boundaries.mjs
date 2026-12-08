#!/usr/bin/env node
/**
 * The architectural import boundaries (`npm run check:boundaries`, part of `npm run check:code`): which layer of `src/`
 * may import which.
 *
 * - `src/shared/` imports only within `src/shared/` (and packages that are neither Node built-ins nor Electron): the
 *   editor, the main process and the generator all load it.
 * - `src/engine/` and `src/generator/` import no Electron and nothing from `src/main/`.
 * - `src/renderer/` imports nothing from `src/main/`, no Node built-ins and no Electron: it runs in the browser.
 *
 * Every import, export, `require` and dynamic `import()` counts, type-only ones included, whether it is written
 * relative or through a path alias (tsconfig.base.json). Imports are read with TypeScript's scanner, so an import
 * written inside a string or comment (code the generator emits) is not one. A `.svelte` file is read by its script
 * blocks.
 *
 * `ALLOWED` lists the edges `src/shared/` had when the rule arrived: each is a module still to be moved to the layer it
 * leans on, or freed of it. The list only shrinks: an edge it names that no longer occurs is reported too, so it is
 * removed as soon as it is fixed.
 *
 * `--root <dir>` checks another git checkout. Every diagnostic reads `path:line: [rule] message`; exit status 1 when
 * there is any.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { listFiles, readAliases } from './check-policy.mjs';

const CODE = /\.(?:[cm]?[jt]sx?|svelte)$/;
const SCRIPT_BLOCK = /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi;
const BUILTINS = new Set(builtinModules.filter((name) => !name.startsWith('_')));

/**
 * The layers the rule covers, each with what it may not import. `only`: the one folder repository modules may come
 * from; `deny`: folders it may not import from; `node` and `electron`: whether Node built-ins and Electron are allowed.
 */
export const LAYERS = [
  { layer: 'src/shared', only: 'src/shared', node: false, electron: false },
  { layer: 'src/engine', deny: ['src/main'], node: true, electron: false },
  { layer: 'src/generator', deny: ['src/main'], node: true, electron: false },
  { layer: 'src/renderer', deny: ['src/main'], node: false, electron: false }
];

/**
 * Edges `src/shared/` already had when the rule arrived, as `importer -> target`: the target is the repository path
 * the import names (alias resolved, query dropped, no extension added). Remove an entry when its import goes.
 */
export const ALLOWED = [
  'src/shared/api.ts -> src/catalogue/font-library',
  'src/shared/api.ts -> src/catalogue/pack',
  'src/shared/api.ts -> src/engine/theme-updates',
  'src/shared/chatSuggestions.ts -> src/engine/shipped-copy',
  'src/shared/chatSuggestions.ts -> src/engine/tree',
  'src/shared/chatSuggestions.ts -> src/generator/checks',
  'src/shared/content.ts -> src/engine/collections',
  'src/shared/content.ts -> src/engine/schema',
  'src/shared/export-summary.ts -> src/engine/storefront-templates',
  'src/shared/export-summary.ts -> src/pipeline/sample-content',
  'src/shared/export-summary.ts -> src/pipeline/validate',
  'src/shared/find-content.ts -> src/engine/business-details',
  'src/shared/find-content.ts -> src/engine/published-state',
  'src/shared/find-content.ts -> src/engine/tree',
  'src/shared/find-content.ts -> src/engine/values',
  'src/shared/find-content.ts -> src/generator/checks',
  'src/shared/find-content.ts -> src/pipeline/apply',
  'src/shared/footer-columns.ts -> src/engine/shipped-copy',
  'src/shared/header-logo.ts -> src/engine/shipped-copy',
  'src/shared/header-logo.ts -> src/engine/tree',
  'src/shared/held.ts -> src/catalogue/index',
  'src/shared/held.ts -> src/engine/collection-sources',
  'src/shared/held.ts -> src/engine/schema',
  'src/shared/held.ts -> src/engine/table',
  'src/shared/held.ts -> src/engine/tree',
  'src/shared/held.ts -> src/engine/values',
  'src/shared/i18n/catalogs/en/welcome.ts -> src/catalogue/content',
  'src/shared/insert-at.ts -> src/engine/insert-role',
  'src/shared/insert-at.ts -> src/engine/semantic-tags',
  'src/shared/insert-at.ts -> src/engine/slots',
  'src/shared/insert-at.ts -> src/engine/tree',
  'src/shared/inspect-check.ts -> src/generator/entry-template',
  'src/shared/layers.ts -> src/engine/tree',
  'src/shared/model.ts -> src/engine/insert-role',
  'src/shared/model.ts -> src/engine/published-state',
  'src/shared/model.ts -> src/engine/tree',
  'src/shared/model.ts -> src/generator/checks',
  'src/shared/model.ts -> src/generator/collection-loops',
  'src/shared/model.ts -> src/generator/entry-template',
  'src/shared/outline.ts -> src/generator/checks',
  'src/shared/outline.ts -> src/generator/shipped-outlines',
  'src/shared/project-feed.ts -> src/engine/draft',
  'src/shared/remote-snapshot.ts -> src/catalogue/index',
  'src/shared/remote-snapshot.ts -> src/engine/shipped-copy',
  'src/shared/section-heading.ts -> src/generator/checks',
  'src/shared/seoHandoff.ts -> src/pipeline/sample-content',
  'src/shared/seoHandoff.ts -> src/pipeline/seo-rules',
  'src/shared/seoHandoff.ts -> src/pipeline/validate',
  'src/shared/studio-samples.ts -> src/engine/table-fixtures',
  'src/shared/studio-samples.ts -> src/engine/values',
  'src/shared/studio.ts -> src/engine/schema',
  'src/shared/studio.ts -> src/engine/tree',
  'src/shared/studio.ts -> src/engine/values',
  'src/shared/studio.ts -> src/generator/index',
  'src/shared/table-editor.ts -> src/engine/table',
  'src/shared/ui-state.ts -> src/engine/schema'
];

const within = (path, folder) => path === folder || path.startsWith(`${folder}/`);
const layerOf = (path) => LAYERS.find((l) => within(path, l.layer));

/** What a specifier names: `{ kind: 'path', path }` in the repository, `{ kind: 'node' }`, `{ kind: 'electron' }` or `{ kind: 'package' }`. */
function classify(from, specifier, aliases) {
  const bare = specifier.replace(/[?#].*$/, '');
  if (bare.startsWith('.') || bare.startsWith('/')) return { kind: 'path', path: posix.normalize(posix.join(posix.dirname(from), bare)) };
  const alias = Object.keys(aliases).find((a) => bare === a || bare.startsWith(`${a}/`));
  if (alias) return { kind: 'path', path: posix.normalize(aliases[alias] + bare.slice(alias.length)) };
  if (bare === 'electron' || bare.startsWith('electron/')) return { kind: 'electron' };
  if (bare.startsWith('node:') || BUILTINS.has(bare) || BUILTINS.has(bare.split('/')[0])) return { kind: 'node' };
  return { kind: 'package' };
}

/** The specifiers a file imports, each with its line: `[{ specifier, line }]`. */
export function importsOf(path, text) {
  const chunks = path.endsWith('.svelte')
    ? [...text.matchAll(SCRIPT_BLOCK)].map((m) => ({ code: m[1], offset: m.index + m[0].indexOf(m[1]) }))
    : [{ code: text, offset: 0 }];
  const out = [];
  for (const { code, offset } of chunks) {
    for (const f of ts.preProcessFile(code, true, true).importedFiles) {
      out.push({ specifier: f.fileName, line: text.slice(0, offset + f.pos).split('\n').length });
    }
  }
  return out;
}

/** Why `from` may not import what `specifier` names, or undefined when it may. */
function forbidden(rule, from, specifier, aliases) {
  const target = classify(from, specifier, aliases);
  if (target.kind === 'electron' && !rule.electron) return { edge: `${rule.layer} -> electron`, why: `'${specifier}' is Electron` };
  if (target.kind === 'node' && !rule.node) return { edge: `${rule.layer} -> node`, why: `'${specifier}' is a Node built-in` };
  if (target.kind !== 'path') return undefined;
  const blocked = rule.only ? !within(target.path, rule.only) : rule.deny.find((d) => within(target.path, d));
  if (!blocked) return undefined;
  const folder = /^src\/[^/]+/.exec(target.path)?.[0] ?? target.path;
  return { edge: `${rule.layer} -> ${folder}`, why: `'${specifier}' resolves to ${target.path}`, target: target.path };
}

/** Check a tree. `files` is the list of `{ path }` to check, read from `root`. Returns `[{ file, line, rule, message }]`. */
export function checkBoundaries({ root, files = listFiles(root), aliases = readAliases(root), allowed = ALLOWED }) {
  const violations = [];
  const allowance = new Set(allowed);
  const used = new Set();
  const checked = new Set();
  for (const { path } of files) {
    const rule = layerOf(path);
    if (!rule || !CODE.test(path)) continue;
    let text;
    try {
      text = readFileSync(join(root, path), 'utf8');
    } catch {
      continue;
    }
    checked.add(path);
    for (const { specifier, line } of importsOf(path, text)) {
      const hit = forbidden(rule, path, specifier, aliases);
      if (!hit) continue;
      const key = `${path} -> ${hit.target}`;
      if (hit.target && allowance.has(key)) {
        used.add(key);
        continue;
      }
      violations.push({ file: path, line, rule: 'import-boundary', message: `forbidden import edge ${hit.edge}: ${hit.why}` });
    }
  }
  for (const key of allowance) {
    const file = key.split(' -> ')[0];
    if (checked.has(file) && !used.has(key)) {
      violations.push({
        file,
        line: 1,
        rule: 'import-boundary',
        message: `\`${key}\` is listed in ALLOWED (scripts/check-boundaries.mjs) but no longer imported; remove it`
      });
    }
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
