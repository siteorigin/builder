/**
 * Acorn, for reading a component's script where the engine runs (shown-images.ts). Node loads it on first use, never at
 * launch (src/main/lazy-acorn.ts). The editor and its project worker cannot load a package by name, so each hands in its
 * own copy (src/renderer/src/lib/script-parser.ts). Null where neither is there: a script an exported project runs.
 */
type Acorn = Pick<typeof import('acorn'), 'parse' | 'parseExpressionAt'>;

let parser: Acorn | null | undefined;

export function provideScriptParser(acorn: Acorn): void {
  parser = acorn;
}

export function scriptParser(): Acorn | null {
  if (parser === undefined) {
    const node = (globalThis as { process?: { getBuiltinModule?: (name: string) => unknown } }).process;
    const load = node?.getBuiltinModule?.('node:module') as { createRequire(from: string): (name: string) => unknown } | undefined;
    try {
      parser = load ? (load.createRequire(import.meta.url)('acorn') as Acorn) : null;
    } catch {
      parser = null;
    }
  }
  return parser;
}
