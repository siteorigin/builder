/**
 * A pattern's tile in Insert draws the component a plain section wraps, not the empty section (#4132).
 */
import { describe, expect, it } from 'vitest';

const PANEL = '../../src/renderer/src/panels/InsertPanel';
type Tree = { rootIds: string[]; nodes: Record<string, any> };
const shown = async (tree: Tree) => {
  const m = (await import(/* @vite-ignore */ PANEL)) as { patternShownComponent: (t: Tree) => string | undefined };
  return m.patternShownComponent(tree);
};
const inst = (id: string, componentId: string, slots?: Record<string, string[]>) => ({
  id,
  kind: 'instance',
  componentId,
  props: {},
  ...(slots ? { slots } : {})
});

describe('pattern tile component', () => {
  it('looks through a section wrapping one component', async () => {
    expect(
      await shown({ rootIds: ['s'], nodes: { s: inst('s', 'layout.section', { content: ['b'] }), b: inst('b', 'block.signup') } })
    ).toBe('block.signup');
  });
  it('keeps the section when it holds several components or none', async () => {
    expect(
      await shown({
        rootIds: ['s'],
        nodes: { s: inst('s', 'layout.section', { content: ['a', 'b'] }), a: inst('a', 'block.signup'), b: inst('b', 'block.table') }
      })
    ).toBe('layout.section');
    expect(await shown({ rootIds: ['s'], nodes: { s: inst('s', 'layout.section') } })).toBe('layout.section');
  });
  it('keeps any other root', async () => {
    expect(await shown({ rootIds: ['h'], nodes: { h: inst('h', 'hero.centered') } })).toBe('hero.centered');
  });
  it('draws Foundation’s Newsletter sign-up as the sign-up form', async () => {
    const pack = JSON.parse((await import('node:fs')).readFileSync('resources/packs/foundation/pack.json', 'utf8'));
    const p = pack.patterns.find((x: any) => x.id === 'signup-section');
    expect(await shown(p.tree)).toBe('block.signup');
  });
});
