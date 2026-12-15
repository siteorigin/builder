/**
 * Canvas.tsx keeps the canvas and what other code imports from it; what it does is in panels/canvas/ (#5715): the steps
 * that work out what it shows, called in the order their effects run, and the views that draw it. The pieces never
 * import the canvas back, none of them import each other in a circle, and no file of the canvas grows past a size that
 * can be read.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// The canvas reads the platform as it loads, for how its shortcuts are written.
vi.stubGlobal('window', { builder: { platform: 'darwin' }, addEventListener: () => {}, removeEventListener: () => {} });

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const CANVAS_PATH = '../../src/renderer/src/panels/Canvas';
const DIR = resolve('src/renderer/src/panels/canvas');
/** The most lines a file of the canvas holds (#5715). One that reaches it is split, never given a higher limit. */
const MAX_LINES = 1500;
/** Past that size before the canvas was split, and not yet split itself: the bridge's message handlers. */
const NOT_YET_SPLIT = ['useBridgeMessages.ts'];

let canvas: Record<string, unknown>;
beforeAll(async () => {
  canvas = (await import(/* @vite-ignore */ CANVAS_PATH)) as Record<string, unknown>;
});

describe('Canvas.tsx after the split', () => {
  it('still exports every symbol that callers and tests import from it, and nothing else', () => {
    const functions = ['Canvas', 'SelectionChip', 'showEditedPage', 'stepVisitor', 'visitAddress'];
    for (const name of functions) expect(typeof canvas[name], name).toBe('function');
    expect(Object.keys(canvas).sort()).toEqual([...functions, 'frameTextFocus', 'inlineEdit'].sort());
  });

  it(`holds every file of the canvas to ${MAX_LINES} lines`, () => {
    const files = [resolve(`${DIR}/../Canvas.tsx`), ...readdirSync(DIR).map((f) => resolve(DIR, f))];
    const lines = (file: string) => readFileSync(file, 'utf8').replace(/\n$/, '').split('\n').length;
    const over = files.filter((f) => lines(f) > MAX_LINES).map((f) => basename(f));
    // One split since leaves the list, so it can't grow back.
    expect(over).toEqual(NOT_YET_SPLIT);
  });

  // A test that reads a view's source holds only while the canvas draws that view.
  it('draws every view that takes the canvas’s own groups', () => {
    const source = readFileSync(resolve(`${DIR}/../Canvas.tsx`), 'utf8');
    const views = readdirSync(DIR).flatMap((f) =>
      [...readFileSync(resolve(DIR, f), 'utf8').matchAll(/^export function ([A-Z]\w*)\(canvas: \{/gm)].map((m) => m[1])
    );
    expect(views).toEqual(expect.arrayContaining(['PageMarks', 'PreviewingBar', 'SelectionToolbar']));
    expect(views.filter((view) => !new RegExp(`<${view}\\s`).test(source))).toEqual([]);
  });

  it('keeps the pieces free of imports back into the canvas and of cycles between them', () => {
    const files = readdirSync(DIR).filter((f) => /\.tsx?$/.test(f));
    expect(files.length).toBeGreaterThan(5);
    // Every import by the file it names, however it is written: relative or through the alias, with its extension or not.
    const bare = (path: string) => path.replace(/\.tsx?$/, '');
    const named = (from: string, spec: string) =>
      bare(spec.startsWith('@renderer/') ? resolve('src/renderer/src', spec.slice(10)) : resolve(dirname(from), spec));
    const graph = new Map<string, string[]>();
    for (const file of files) {
      const path = resolve(DIR, file);
      const specs = [...readFileSync(path, 'utf8').matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"]((?:\.|@renderer\/)[^'"]*)['"]/g)].map(
        (m) => m[1]
      );
      const targets = specs.map((spec) => named(path, spec));
      expect(targets, file).not.toContain(resolve(DIR, '../Canvas'));
      graph.set(
        bare(path),
        targets.filter((t) => dirname(t) === DIR)
      );
    }
    const state = new Map<string, 'open' | 'done'>();
    const cycle: string[] = [];
    const visit = (node: string, trail: string[]) => {
      if (state.get(node) === 'done' || cycle.length) return;
      if (state.get(node) === 'open') return void cycle.push(...trail, node);
      state.set(node, 'open');
      for (const next of graph.get(node) ?? []) visit(next, [...trail, node]);
      state.set(node, 'done');
    };
    for (const node of graph.keys()) visit(node, []);
    expect(cycle).toEqual([]);
  });
});
