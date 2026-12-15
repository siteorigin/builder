/**
 * Chat.tsx keeps the panel and re-exports the pieces other code imports, which live in panels/chat/ (#3728): the
 * Markdown renderer, the turn, scope and layout helpers, the mention, reply, result and location sub-components. The
 * pieces never import the panel back, and none of them import each other in a circle. The panel's own body is split too
 * (#5717): the steps that work out what it shows and the views that draw it are pieces like the rest, and no file of the
 * panel grows past a size that can be read.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const CHAT_PATH = '../../src/renderer/src/panels/Chat';
const DIR = resolve('src/renderer/src/panels/chat');
/** The most lines a file of the panel holds (#5717). One that reaches it is split, never given a higher limit. */
const MAX_LINES = 1500;

let chat: Record<string, unknown>;
beforeAll(async () => {
  chat = (await import(/* @vite-ignore */ CHAT_PATH)) as Record<string, unknown>;
});

describe('Chat.tsx after the split', () => {
  it('still exports every symbol that callers and tests import from it', () => {
    const functions = [
      'Chat',
      'Md',
      'StripParts',
      'outcome',
      'openFrom',
      'scopeOf',
      'selectsPart',
      'boundaryOf',
      'widenNoteFor',
      'measureQuestion',
      'markScrolled',
      'sizeToFit',
      'Locations',
      'openLocation',
      'openChange'
    ];
    for (const name of functions) expect(typeof chat[name], name).toBe('function');
    expect(chat.FOLLOW_PX).toBe(48);
    expect(chat.PHASE).toMatchObject({ running: 'Thinking', 'awaiting-input': 'Needs your answer' });
    // Nothing else is public: a helper that moved is not re-exported by accident.
    expect(Object.keys(chat).sort()).toEqual([...functions, 'FOLLOW_PX', 'PHASE'].sort());
  });

  it(`holds every file of the panel to ${MAX_LINES} lines`, () => {
    const files = [resolve(`${DIR}/../Chat.tsx`), ...readdirSync(DIR).map((f) => resolve(DIR, f))];
    const lines = (file: string) => readFileSync(file, 'utf8').replace(/\n$/, '').split('\n').length;
    expect(files.filter((f) => lines(f) > MAX_LINES).map((f) => `${basename(f)}: ${lines(f)}`)).toEqual([]);
  });

  it('keeps the pieces free of imports back into the panel and of cycles between them', () => {
    const files = readdirSync(DIR).filter((f) => /\.tsx?$/.test(f));
    expect(files.length).toBeGreaterThan(5);
    const graph = new Map<string, string[]>();
    for (const file of files) {
      const source = readFileSync(resolve(DIR, file), 'utf8');
      const targets = [...source.matchAll(/(?:from|import)\s*'(\.[^']*)'/g)].map((m) => m[1]);
      // `../Chat` or `../Chat.tsx` would be the panel itself, imported for its exports or for its effects.
      expect(
        targets.filter((t) => /^\.\.\/Chat(\.tsx)?$/.test(t)),
        file
      ).toEqual([]);
      graph.set(
        file.replace(/\.tsx?$/, ''),
        targets.filter((t) => t.startsWith('./')).map((t) => t.slice(2))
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
