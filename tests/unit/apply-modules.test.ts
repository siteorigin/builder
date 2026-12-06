import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as apply from '@pipeline/apply';

// The operation handlers live in per-domain engine modules (#3723), and the dispatcher that runs them, apply.ts, in
// src/pipeline (#3893): no handler may import it back, the shared types and helpers stay leaves every handler can
// import, and no engine module closes a runtime cycle through them.
const ENGINE = join(__dirname, '../../src/engine');
const DISPATCHER = join(__dirname, '../../src/pipeline/apply.ts');
const engineFiles = readdirSync(ENGINE).filter((f) => f.endsWith('.ts'));
const applyModules = engineFiles.filter((f) => /^apply-[a-z]+\.ts$/.test(f)).map((f) => f.replace(/\.ts$/, ''));
const source = (name: string) => readFileSync(join(ENGINE, `${name}.ts`), 'utf8');

/** The engine modules a module imports, by name: `./x`, `../engine/x` and `@engine/x` (`.js` or not), with or without a binding; `runtime` leaves out `import type`. */
function importsOf(name: string, runtime = false): string[] {
  const out: string[] = [];
  for (const m of source(name).matchAll(
    /^\s*(import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?['"](?:\.\/|\.\.\/engine\/|@engine\/)([\w-]+)(?:\.js)?['"]/gm
  )) {
    if (runtime && m[2]) continue;
    out.push(m[3]);
  }
  return out;
}

describe('apply modules', () => {
  it('never import apply.ts back', () => {
    expect(applyModules.length).toBeGreaterThan(5);
    for (const m of applyModules) expect(source(m), m).not.toMatch(/['"](?:@pipeline\/|\.\.\/pipeline\/)apply(?:\.js)?['"]/);
  });

  it('keep the shared types and helpers as leaves', () => {
    expect(importsOf('apply-types').filter((m) => m.startsWith('apply'))).toEqual([]);
    expect(importsOf('apply-helpers').filter((m) => m.startsWith('apply'))).toEqual(['apply-types']);
  });

  it('close no runtime import cycle through an apply module', () => {
    const names = new Set(engineFiles.map((f) => f.replace(/\.ts$/, '')));
    const graph = new Map([...names].map((n) => [n, importsOf(n, true).filter((m) => names.has(m))]));
    for (const start of applyModules) {
      // Every module reachable from `start`, then whether any of them leads straight back to it.
      const seen = new Set<string>();
      const stack = [...graph.get(start)!];
      while (stack.length) {
        const m = stack.pop()!;
        if (seen.has(m)) continue;
        seen.add(m);
        stack.push(...graph.get(m)!);
      }
      expect(seen.has(start), `${start} imports a module that leads back to it`).toBe(false);
    }
  });

  it('still export the public surface from apply.ts', () => {
    for (const name of [
      'applyOperation',
      'applyOperations',
      'walkOperations',
      'walkChecks',
      'sourceHash',
      'collectionAssetValues',
      'isDocumentLink',
      'assetUsages',
      'pageLinkReferences',
      'planHomeChange',
      'dependsOn',
      'ungroupRefusal',
      'captureClipboard',
      'ensureProjectOwned',
      'convertEditedDesign'
    ])
      expect(typeof (apply as Record<string, unknown>)[name], name).toBe('function');
    // Types leave nothing at runtime: their re-exports are read from the source.
    const text = readFileSync(DISPATCHER, 'utf8');
    for (const name of ['OpResult', 'Clipboard', 'ApplyContext', 'CollectionAssetValue', 'HomeChange', 'RouteMove'])
      expect(text, name).toMatch(new RegExp(`^export type \\{[^}]*\\b${name}\\b`, 'm'));
  });
});
