/**
 * The hosting coordinator's split into layers (#5720): `controller/hosting.ts` stays the one entry point, each layer
 * builds only on those before it, and none of them, nor any one method, grows past what can be read.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const controller = fileURLToPath(new URL('../../src/main/controller/', import.meta.url));
const modules = readdirSync(controller)
  .filter((f) => /^hosting(?:-[a-z0-9]+)*\.ts$/.test(f))
  .map((f) => f.replace(/\.ts$/, ''));
const sources = new Map(
  modules.map((name) => [
    name,
    ts.createSourceFile(`${name}.ts`, readFileSync(join(controller, `${name}.ts`), 'utf8'), ts.ScriptTarget.Latest, true)
  ])
);

/** The hosting modules `name` imports, types included. */
const reached = (name: string): string[] =>
  sources
    .get(name)!
    .statements.filter((s) => ts.isImportDeclaration(s) || ts.isExportDeclaration(s))
    .map((s) => (s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier) ? s.moduleSpecifier.text.replace(/^\.\//, '') : ''))
    .filter((m) => modules.includes(m));

/** The class each module holds, and the one it extends. */
const classes = new Map(
  [...sources].flatMap(([name, source]) =>
    source.statements.filter(ts.isClassDeclaration).map((c) => [c.name!.text, { name, base: c.heritageClauses?.[0]?.types[0]?.getText() }])
  )
);

describe('hosting modules', () => {
  it('builds HostingPublishing from every layer, one on the other', () => {
    const chain: string[] = [];
    for (let at: string | undefined = 'HostingPublishing'; at; at = classes.get(at)?.base) chain.push(at);
    expect(chain.at(-1)).toBe('HostingState');
    expect([...chain].sort()).toEqual([...classes.keys()].sort());
  });

  it('never imports back from a layer to one built on it', () => {
    expect(reached('hosting').length).toBeGreaterThan(0);
    const visit = (name: string, path: string[]): void => {
      expect(path, `${[...path, name].join(' → ')} is a cycle`).not.toContain(name);
      for (const next of reached(name)) visit(next, [...path, name]);
    };
    for (const name of modules) visit(name, []);
  });

  it('keeps each file to 1,500 lines and each method to 500', () => {
    const long: string[] = [];
    for (const [name, source] of sources) {
      const lineOf = (at: number) => source.getLineAndCharacterOfPosition(at).line + 1;
      if (lineOf(source.end) > 1500) long.push(name);
      const visit = (node: ts.Node) => {
        if (ts.isFunctionLike(node) && lineOf(node.end) - lineOf(node.getStart()) >= 500)
          long.push(`${name}: line ${lineOf(node.getStart())}`);
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(long).toEqual([]);
  });
});
