/**
 * The layers under the editor (#3893): the document engine (src/engine), then the code generator (src/generator), then
 * src/pipeline, which runs edits and checks a project with both. The engine names neither layer above it, the
 * generator never names the pipeline, and nothing the engine reaches, through any folder, is the generator's, so no
 * import cycle joins the engine and the generator.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

const ROOT = resolve(__dirname, '../..');
/** The folders read here, each with the folders its modules may not name. */
const LAYERS: Record<string, string[]> = {
  'src/engine': ['src/generator', 'src/pipeline'],
  'src/generator': ['src/pipeline']
};
/** The graph is drawn over all of src/, so a route through any folder counts. */
const GRAPH = ['src'];

const sources = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.(?:ts|tsx|mts|cts)$/.test(f) && !f.endsWith('.d.ts'))
    .map((f) => posix.join(dir, f.replace(/\\/g, '/')));

/** The repository path an import names (without its extension), or undefined for a package. */
function target(from: string, specifier: string): string | undefined {
  // The aliases (tsconfig.base.json) are each named for their folder under src/.
  const alias = /^@(shared|engine|generator|pipeline|catalogue|agent|runtime|renderer)\/(.*)$/.exec(specifier);
  const path = alias
    ? posix.join('src', alias[1] === 'renderer' ? 'renderer/src' : alias[1], alias[2])
    : specifier.startsWith('.')
      ? posix.join(posix.dirname(from), specifier)
      : specifier.startsWith('/src/') // Vite's root-relative form
        ? specifier.slice(1)
        : undefined;
  return path?.replace(/\.(?:js|ts|tsx)$/, '');
}

/** The source file a repository path is, if it is one. */
function fileOf(path: string): string | undefined {
  return [`${path}.ts`, `${path}.tsx`, `${path}/index.ts`].find((f) => existsSync(join(ROOT, f)));
}

/** Every module a file names: imports and re-exports (types too), `import()` as a call or in a type, `require`, and `import.meta.glob` patterns. */
function imported(file: string, text: string): string[] {
  const found: string[] = [];
  const name = (node: ts.Node | undefined) => {
    if (node && ts.isStringLiteralLike(node)) found.push(node.text);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) name(node.moduleSpecifier);
    else if (ts.isExternalModuleReference(node)) name(node.expression);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) name(node.argument.literal);
    else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    )
      name(node.arguments[0]);
    else if (ts.isCallExpression(node) && node.expression.getText() === 'import.meta.glob')
      for (const arg of node.arguments) (ts.isArrayLiteralExpression(arg) ? arg.elements : [arg]).forEach(name);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  return found;
}

/** A glob pattern (`import.meta.glob`, its extension already dropped) as a test on repository paths. */
const globMatch = (pattern: string) =>
  new RegExp(
    `^${pattern
      .split(/(\*\*\/|\*)/)
      .map((part) => (part === '**/' ? '(?:.*/)?' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')))
      .join('')}\\.(?:ts|tsx|mts|cts)$`
  );

const inFolder = (path: string | undefined, folder: string) => !!path && (path === folder || path.startsWith(`${folder}/`));

describe('layering', () => {
  it('keeps each layer from naming one above it', () => {
    const found: string[] = [];
    for (const [layer, above] of Object.entries(LAYERS)) {
      const files = sources(layer);
      // A scan that found nothing to read would pass whatever the imports are.
      expect(files.length, layer).toBeGreaterThan(20);
      for (const file of files)
        for (const specifier of imported(file, readFileSync(join(ROOT, file), 'utf8')))
          if (above.some((folder) => inFolder(target(file, specifier), folder))) found.push(`${file} imports ${specifier}`);
    }
    expect(found).toEqual([]);
  });

  it('lets the engine reach nothing of the generator, through any folder, so no cycle joins the two', () => {
    const files = GRAPH.flatMap(sources);
    const known = new Set(files);
    const graph = new Map(
      files.map((file) => [
        file,
        imported(file, readFileSync(join(ROOT, file), 'utf8'))
          .map((specifier) => target(file, specifier))
          .flatMap((path) => (!path ? [] : path.includes('*') ? files.filter((f) => globMatch(path).test(f)) : (fileOf(path) ?? [])))
          .filter((f) => known.has(f))
      ])
    );
    // Every file the engine reaches, through any folder: none of it may be the generator's.
    const reached = new Set<string>();
    const stack = files.filter((f) => inFolder(f, 'src/engine'));
    while (stack.length) {
      const f = stack.pop()!;
      for (const next of graph.get(f) ?? [])
        if (!reached.has(next)) {
          reached.add(next);
          stack.push(next);
        }
    }
    expect([...reached].filter((f) => inFolder(f, 'src/generator') || inFolder(f, 'src/pipeline'))).toEqual([]);
  });

  it('finds an import however a module names it', () => {
    const text = `
      import type { A } from '@generator/a';
      export * as b from '../generator/b';
      type C = typeof import('@generator/c');
      const d = require('@pipeline/d');
      export const View = () => <p>{String(import('../pipeline/e.js'))}</p>;
      const f = import.meta.glob(['../generator/f.ts'], { eager: true });
      const g = import.meta.glob('/src/generator/g.ts');
      import { tree } from '@engine/tree';`;
    const named = imported('src/engine/view.tsx', text).filter((specifier) =>
      LAYERS['src/engine'].some((folder) => inFolder(target('src/engine/view.tsx', specifier), folder))
    );
    expect(named.map((specifier) => specifier.replace(/\.(?:js|ts)$/, '').slice(-1))).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  });

  it('matches a glob pattern as Vite does, however deep', () => {
    expect(globMatch('src/generator/**/*').test('src/generator/a/b/c.ts')).toBe(true);
    expect(globMatch('src/generator/**/*').test('src/generator/c.ts')).toBe(true);
    expect(globMatch('src/generator/*').test('src/generator/c.tsx')).toBe(true);
    expect(globMatch('src/generator/*').test('src/generator/a/c.ts')).toBe(false);
    expect(globMatch('src/generator/*').test('src/generatorx/c.ts')).toBe(false);
  });
});
