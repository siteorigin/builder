/**
 * What a module of a website's server code loads, read from its source with Acorn (netlify-build.ts `unloadable`, #2992).
 * Imports only Acorn (loaded on its first read), so it runs in a task thread (thread-tasks/module-loads.ts, #4287) as well as in the main process.
 *
 * A module is read one top-level statement at a time: each is walked as it is parsed, then dropped, so the most held at
 * once is the source and one statement's tree, never the whole module's (a tree takes some 15 times its source's memory,
 * and a bundled server chunk can run to megabytes). A read can be held to a number of nodes per statement, so it never
 * needs more memory than a task thread has: one statement can be a whole bundle, or a data table of millions of values.
 */
import type { Parser } from 'acorn';
import { acorn } from '../lazy-packages';

/** A specifier a module loads, and whether it loads it as it starts (an import or re-export) or later (`import()`). */
export interface ModuleLoad {
  spec: string;
  dynamic: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A specifier written as a plain string: a string literal, or a template literal with nothing put into it. */
function plainSpecifier(node: unknown): string | null {
  if (!isRecord(node)) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type !== 'TemplateLiteral' || !Array.isArray(node.expressions) || node.expressions.length || !Array.isArray(node.quasis))
    return null;
  const cooked = (node.quasis[0] as { value?: { cooked?: unknown } } | undefined)?.value?.cooked;
  return typeof cooked === 'string' ? cooked : null;
}

/** Every load in `root`'s tree, in the order a depth-first walk from its last child to its first finds them. */
function walk(root: unknown, out: ModuleLoad[]): void {
  const stack: unknown[] = [root];
  while (stack.length) {
    const node = stack.pop();
    if (Array.isArray(node)) {
      // One at a time: a chunk can have more statements than a call takes arguments. Only nodes: an array's holes
      // (`[, , ,]`, which make no node) are never copied onto the stack.
      for (const item of node as unknown[]) if (item && typeof item === 'object') stack.push(item);
      continue;
    }
    if (!isRecord(node)) continue;
    if (
      node.type === 'ImportDeclaration' ||
      node.type === 'ExportNamedDeclaration' ||
      node.type === 'ExportAllDeclaration' ||
      node.type === 'ImportExpression'
    ) {
      const spec = plainSpecifier(node.source);
      if (spec !== null) out.push({ spec, dynamic: node.type === 'ImportExpression' });
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
  }
}

/** What reading a module found: its loads, or that it cannot be parsed, or that a statement of it has too many nodes. */
export type ModuleScan = { loads: ModuleLoad[] } | { unreadable: true } | { tooLarge: true };

/** The nodes the statement being read may still make: set for each read, which runs to its end before another starts. */
let nodesLeft = Infinity;
/** Thrown out of a parse whose statement went past its nodes. */
const TOO_LARGE = Symbol('too large');

interface NodeMaker {
  startNode(): unknown;
  startNodeAt(pos: number, loc: unknown): unknown;
  copyNode(node: unknown): unknown;
}

/** Acorn's parser, counting every node it makes (all are made by these three), made on first use. */
let countingParser: typeof Parser | undefined;
const CountingParser = (): typeof Parser =>
  (countingParser ??= acorn().Parser.extend((Base) => {
    const count = () => {
      if (--nodesLeft < 0) throw TOO_LARGE;
    };
    const Maker = Base as unknown as new (...args: never[]) => NodeMaker;
    return class extends Maker {
      override startNode() {
        count();
        return super.startNode();
      }
      override startNodeAt(pos: number, loc: unknown) {
        count();
        return super.startNodeAt(pos, loc);
      }
      override copyNode(node: unknown) {
        count();
        return super.copyNode(node);
      }
    } as unknown as typeof Parser;
  }));

/**
 * What `source`, an ES module, loads, by the specifiers written as plain strings: its imports and re-exports, and each
 * `import()` of one. An `import()` of a computed specifier cannot be followed. With `maxNodes`, a statement whose tree
 * would have more nodes stops the read (`tooLarge`), whatever it holds.
 *
 * The loads come in the order a walk of the whole tree from its last statement back finds them, as they always have
 * (the first one that cannot land is the one a publish names): each statement's own, the last statement's first.
 */
export function scanModule(source: string, maxNodes = Infinity): ModuleScan {
  // Every load in one list, statement after statement, and how many each statement that has any has, in order.
  const loads: ModuleLoad[] = [];
  const runs: number[] = [];
  // Acorn appends each top-level statement to its program's `body`, and reads the body back only to find directives
  // ("use strict"), which need no statement kept: none is, once its loads are taken.
  const body = {
    length: 0,
    push(statement: unknown) {
      const from = loads.length;
      walk(statement, loads);
      if (loads.length > from) runs.push(loads.length - from);
      nodesLeft = maxNodes;
      return 0;
    }
  };
  nodesLeft = maxNodes;
  try {
    CountingParser().parse(source, { ecmaVersion: 'latest', sourceType: 'module', program: { type: 'Program', body } as never });
  } catch (e) {
    return e === TOO_LARGE ? { tooLarge: true } : { unreadable: true };
  } finally {
    nodesLeft = Infinity;
  }
  // The last statement's first, each in its own order: the whole list turned round, then each statement's turned back,
  // in place, so a module of a million imports holds no second list of them.
  loads.reverse();
  let at = 0;
  for (let i = runs.length - 1; i >= 0; i--) {
    for (let a = at, b = at + runs[i] - 1; a < b; a++, b--) [loads[a], loads[b]] = [loads[b], loads[a]];
    at += runs[i];
  }
  return { loads };
}

/** What `source` loads, read whole however large (in the main process); null when it cannot be parsed. */
export function scanModuleLoads(source: string): ModuleLoad[] | null {
  const scan = scanModule(source);
  return 'loads' in scan ? scan.loads : null;
}
