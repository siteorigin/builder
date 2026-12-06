import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

/**
 * The stages split out of src/generator/index.ts (#3719), in the order they build on each other. index.ts imports
 * them, and modules they import (collection-loops, search, rss…) import ./index back, so the stages are loaded
 * mid-cycle: they never import ./index or a later stage, and nothing they run while loading reads another module's
 * export, which whichever module is imported first may not have set yet.
 */
const STAGES = ['primitives', 'translations', 'resolve', 'tokens', 'style-rules', 'markup'];

const parse = (name: string) => ts.createSourceFile(`${name}.ts`, readFileSync(`src/generator/${name}.ts`, 'utf8'), ts.ScriptTarget.Latest, true);

/** The local names of a module's value imports from other generator modules, by the module they come from. */
function generatorImports(source: ts.SourceFile): Map<string, string> {
  const names = new Map<string, string>();
  for (const st of source.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !st.moduleSpecifier.text.startsWith('./')) continue;
    const clause = st.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) names.set(clause.name.text, st.moduleSpecifier.text);
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) for (const el of clause.namedBindings.elements) if (!el.isTypeOnly) names.set(el.name.text, st.moduleSpecifier.text);
  }
  return names;
}

/** Imported names a module reads while it loads: in its top-level statements, outside every function. */
function readWhileLoading(source: ts.SourceFile): string[] {
  const imported = generatorImports(source);
  const read = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isIdentifier(node) && imported.has(node.text)) read.add(`${node.text} (${imported.get(node.text)})`);
    ts.forEachChild(node, visit);
  };
  for (const st of source.statements) if (!ts.isImportDeclaration(st) && !ts.isFunctionDeclaration(st) && !ts.isInterfaceDeclaration(st) && !ts.isTypeAliasDeclaration(st)) visit(st);
  return [...read];
}

describe('generator stage modules', () => {
  it.each(STAGES)('%s imports no later stage and never ./index', (name) => {
    const from = parse(name).statements.filter(ts.isImportDeclaration).map((st) => (st.moduleSpecifier as ts.StringLiteral).text);
    expect(from).not.toContain('./index');
    expect(from.filter((m) => STAGES.slice(STAGES.indexOf(name)).includes(m.slice(2)))).toEqual([]);
  });

  it.each(STAGES)('%s reads no other module while loading', (name) => {
    expect(readWhileLoading(parse(name))).toEqual([]);
  });

  it('index.ts still exports what the stages took from it', async () => {
    const generator = await import('@generator/index');
    expect(Object.entries(generator).filter(([, value]) => value === undefined).map(([key]) => key)).toEqual([]);
    expect(generator.js('</script>')).toBe('"\\u003c/script>"');
    for (const name of ['resolveLink', 'resolveValue', 'effectiveTokens', 'generateTokensCss', 'nodeClass', 'translationVersions', 'usesLanguageSelector', 'stateActionWorks', 'defFile', 'propLocals'] as const) expect(generator[name]).toBeTypeOf('function');
  });
});
