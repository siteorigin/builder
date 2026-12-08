/**
 * Site styles' variation tiles pointed at, moved to with the keys and chosen (lib/variation-preview, #4594): the
 * pointer goes before the keys, Escape takes the look off until either moves again, a choice is kept for its save,
 * and nothing shows while the project is quiet.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { pointTokens, setTokenPreviewSink, type TokenRule } from '../../src/renderer/src/lib/token-preview';
import { VariationPointer } from '../../src/renderer/src/lib/variation-preview';

const state = createStarterState('business', 'Looks', false);
const pack = getTheme(state.site.themeId);
const brandOf = (id: string) => pack.styleVariations!.find((v) => v.id === id)!.tokens['color.brand'];

/** The brand colour each message shows, or what it does. */
const sent: Array<[string, string, unknown]> = [];
const brand = (rules: TokenRule[]) => rules.flatMap((r) => r.decls).find(([n]) => n === '--so-color-brand')?.[1] ?? null;
setTokenPreviewSink(null);
/** Each choice shows under an id of its own: told here by the kind of look alone. */
const look = (id: string) => id.replace(/^(variation:chosen):\d+$/, '$1');
const sink = () =>
  setTokenPreviewSink({
    show: (id, _seq, rules) => (sent.push(['show', look(id), brand(rules)]), true),
    handoff: (id) => void sent.push(['handoff', look(id), null]),
    clear: (id) => void sent.push(['clear', look(id), null])
  });
let quiet = false;
let current: ProjectState = state;
const pointer = () => new VariationPointer(() => ({ state: current, pack, quiet }));
/** What the canvas shows as pointed at now: the brand colour of the last look shown, or null. */
const pointed = () => {
  let now: unknown = null;
  for (const [what, id, b] of sent) if (id === 'variation:pointed') now = what === 'show' ? b : null;
  return now;
};

afterEach(() => {
  pointTokens(null);
  setTokenPreviewSink(null);
  sent.length = 0;
  quiet = false;
  current = state;
});

describe('variation tiles pointed at (#4594)', () => {
  it('shows the tile the pointer is on before the one the keys moved to, and each as the other leaves', () => {
    sink();
    const p = pointer();
    p.focusOn('night', true);
    expect(pointed()).toBe(brandOf('night'));
    p.pointerOn('terracotta', true);
    expect(pointed()).toBe(brandOf('terracotta'));
    p.pointerOn('terracotta', false);
    expect(pointed()).toBe(brandOf('night'));
    p.focusOn('night', false);
    expect(pointed()).toBeNull();
  });

  it('shows nothing for the look the site has, and tells the canvas only as the tile changes', () => {
    sink();
    const p = pointer();
    p.pointerOn('', true);
    expect(sent).toEqual([]);
    p.pointerOn('night', true);
    p.pointerOn('night', true);
    expect(sent.filter(([what]) => what === 'show')).toHaveLength(1);
  });

  it('takes the look off on Escape until the pointer or the keys move to a tile again', () => {
    sink();
    const p = pointer();
    expect(p.escape()).toBe(false);
    p.pointerOn('night', true);
    expect(p.escape()).toBe(true);
    expect(pointed()).toBeNull();
    p.focusOn('night', true);
    expect(pointed()).toBe(brandOf('night'));
  });

  it('keeps a look chosen for its save, and shows a tile again once the pointer comes back to it', async () => {
    sink();
    const p = pointer();
    p.pointerOn('night', true);
    await p.choose('night', () => Promise.resolve({ ok: true, revision: 3 }));
    await new Promise((r) => setTimeout(r, 0));
    expect(sent.map(([what, id]) => `${what} ${id}`)).toEqual([
      'show variation:pointed',
      'show variation:chosen',
      'clear variation:pointed',
      'handoff variation:chosen'
    ]);
    expect(sent[1][2]).toBe(brandOf('night'));
    p.pointerOn('night', true);
    expect(pointed()).toBe(brandOf('night'));
  });

  it('shows nothing while the project is quiet, and saves a choice made then without showing it', () => {
    sink();
    quiet = true;
    const p = pointer();
    p.pointerOn('night', true);
    let saved = false;
    p.choose('night', () => (saved = true));
    expect(saved).toBe(true);
    expect(sent.filter(([what]) => what === 'show')).toEqual([]);
  });

  it('keeps a look Escape took off until a tile is moved onto, and counts only a look that showed', () => {
    sink();
    const p = pointer();
    p.focusOn('night', true);
    p.pointerOn('terracotta', true);
    expect(p.escape()).toBe(true);
    // The pointer leaving the tile does not bring the focused one back.
    p.pointerOn('terracotta', false);
    expect(pointed()).toBeNull();
    // The look the site has shows nothing, so Escape there puts nothing back.
    p.pointerOn('', true);
    expect(p.escape()).toBe(false);
  });

  it('takes the look off as the project goes quiet, shows it again after, and works looks out again for a new project', () => {
    sink();
    const p = pointer();
    p.pointerOn('night', true);
    quiet = true;
    p.refresh();
    expect(pointed()).toBeNull();
    quiet = false;
    p.refresh();
    expect(pointed()).toBe(brandOf('night'));
    // Night applied since: the same tile now shows nothing.
    current = applyOperations(state, [{ type: 'theme.applyVariation', variationId: 'night' }]).state;
    p.refresh();
    expect(pointed()).toBeNull();
  });

  it('takes what was pointed at off as the tiles go', () => {
    sink();
    const p = pointer();
    p.focusOn('night', true);
    p.close();
    expect(pointed()).toBeNull();
  });
});
