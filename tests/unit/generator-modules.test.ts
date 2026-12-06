import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

/**
 * The stages split out of src/generator/index.ts (#3719, #3720), in the order they build on each other. index.ts imports
 * them, and modules they import (collection-loops, search, rss…) import ./index back, so the stages are loaded
 * mid-cycle: they never depend on ./index or a later stage, and nothing they run while loading reads another module's
 * export, which whichever module is imported first may not have set yet. The one exception is primitives, a leaf that
 * imports no generator module: it is always fully evaluated before whatever imports it runs, so a constant built from
 * its folders and notes (the not-found route's file text) may read it while loading.
 */
const LEAF = 'primitives';
const STAGES = [
  'primitives',
  'translations',
  'resolve',
  'tokens',
  'style-rules',
  'markup',
  'published',
  'components',
  'route-languages',
  'redirects',
  'sitemap',
  'routes',
  'entries',
  'not-found',
  'site-handle'
];

const parse = (name: string) =>
  ts.createSourceFile(`${name}.ts`, readFileSync(`src/generator/${name}.ts`, 'utf8'), ts.ScriptTarget.Latest, true);

/** A specifier as the generator module it names (`./x` or `@generator/x`), or null for one outside the generator. */
function generatorModule(specifier: string): string | null {
  const m = /^(?:\.\/|@generator\/)([\w./-]+?)(?:\.ts)?$/.exec(specifier);
  return m ? m[1].replace(/\/index$/, '') || 'index' : null;
}

/** Every generator module a module depends on: static imports, re-exports and literal dynamic imports. */
function dependencies(source: ts.SourceFile): string[] {
  const found: string[] = [];
  const add = (node: ts.Expression | undefined) => {
    const name = node && ts.isStringLiteralLike(node) ? generatorModule(node.text) : null;
    if (name) found.push(name);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The local names of a module's value imports from other generator modules, namespaces included. */
function generatorImports(source: ts.SourceFile): Map<string, string> {
  const names = new Map<string, string>();
  for (const st of source.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const from = generatorModule(st.moduleSpecifier.text);
    const clause = st.importClause;
    if (!from || !clause || clause.isTypeOnly) continue;
    if (clause.name) names.set(clause.name.text, from);
    if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) names.set(clause.namedBindings.name.text, from);
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings))
      for (const el of clause.namedBindings.elements) if (!el.isTypeOnly) names.set(el.name.text, from);
  }
  return names;
}

/**
 * Imported names a module reads while it loads: in its top-level statements, outside every function that is not
 * called there and then (an immediately invoked one runs while loading).
 */
function readWhileLoading(source: ts.SourceFile): string[] {
  const imported = generatorImports(source);
  const read = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      let callee: ts.Expression = node.expression;
      while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
      if (ts.isFunctionExpression(callee) || ts.isArrowFunction(callee)) ts.forEachChild(callee, visit);
      node.arguments.forEach(visit);
      if (!(ts.isFunctionExpression(callee) || ts.isArrowFunction(callee))) visit(node.expression);
      return;
    }
    if (ts.isFunctionLike(node)) return;
    if (ts.isIdentifier(node) && imported.has(node.text) && imported.get(node.text) !== LEAF)
      read.add(`${node.text} (${imported.get(node.text)})`);
    ts.forEachChild(node, visit);
  };
  for (const st of source.statements)
    if (!ts.isImportDeclaration(st) && !ts.isFunctionDeclaration(st) && !ts.isInterfaceDeclaration(st) && !ts.isTypeAliasDeclaration(st))
      visit(st);
  return [...read];
}

describe('generator stage modules', () => {
  it.each(STAGES)('%s depends on no later stage and never on ./index', (name) => {
    const deps = dependencies(parse(name));
    expect(deps).not.toContain('index');
    expect(deps.filter((m) => STAGES.slice(STAGES.indexOf(name)).includes(m))).toEqual([]);
  });

  it('primitives imports no other generator module', () => {
    expect(dependencies(parse(LEAF))).toEqual([]);
  });

  it.each(STAGES)('%s reads no other module while loading', (name) => {
    expect(readWhileLoading(parse(name))).toEqual([]);
  });

  it('finds what the checks look for', () => {
    const source = ts.createSourceFile(
      'probe.ts',
      `import { a } from './one';\nimport { p } from './primitives';\nimport * as two from '@generator/two';\nexport { c } from './index';\nconst x = (() => a)();\nconst y = two.z;\nconst leaf = p;\nconst lazy = () => a;\nvoid import('./three');`,
      ts.ScriptTarget.Latest,
      true
    );
    expect(dependencies(source)).toEqual(['one', 'primitives', 'two', 'index', 'three']);
    expect(readWhileLoading(source).sort()).toEqual(['a (one)', 'two (two)']);
  });

  it('index.ts declares only the whole-project orchestration', () => {
    const declared: string[] = [];
    for (const st of parse('index').statements) {
      if (
        ts.isFunctionDeclaration(st) ||
        ts.isInterfaceDeclaration(st) ||
        ts.isTypeAliasDeclaration(st) ||
        ts.isClassDeclaration(st) ||
        ts.isEnumDeclaration(st)
      )
        declared.push(st.name?.text ?? '');
      else if (ts.isVariableStatement(st))
        for (const d of st.declarationList.declarations) declared.push(ts.isIdentifier(d.name) ? d.name.text : '');
    }
    expect(declared.sort()).toEqual([
      'FileMaker',
      'LibraryFile',
      'addLibrary',
      'generateFiles',
      'generateLibrary',
      'generateProject',
      'libraryFiles'
    ]);
  });

  it('index.ts re-exports each stage binding as the stage has it', async () => {
    const generator: Record<string, unknown> = await import('@generator/index');
    expect(
      Object.entries(generator)
        .filter(([, value]) => value === undefined)
        .map(([key]) => key)
    ).toEqual([]);
    const forwarded: string[] = [];
    const differ: string[] = [];
    for (const name of STAGES) {
      const stage: Record<string, unknown> = await import(`../../src/generator/${name}.ts`);
      for (const key of Object.keys(stage)) {
        if (!Object.hasOwn(generator, key)) continue;
        forwarded.push(key);
        if (generator[key] !== stage[key]) differ.push(`${key} (${name})`);
      }
    }
    expect(differ).toEqual([]);
    expect(forwarded).toEqual(
      expect.arrayContaining([
        'resolveLink',
        'packFileCopies',
        'generateTokensCss',
        'groupStateSelector',
        'usesLanguageSelector',
        'stateActionWorks',
        'designCalled',
        'js',
        'ARTICLE_BODY_CLASS',
        'generateLayout',
        'generateEntry',
        'generateNotFound',
        'generateManagedComponent',
        'generateSiteHandle',
        'entryFile',
        'generateRedirect',
        'SEARCH_NOINDEX_META',
        'generateSitemap',
        'generateRobots',
        'generateRedirectModule',
        'ERROR_PAGE_SVELTE'
      ])
    );
    expect(forwarded.length).toBeGreaterThan(110);
  });
});
