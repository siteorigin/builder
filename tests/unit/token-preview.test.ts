/**
 * A site style changed in Site styles, shown on the canvas before its save (lib/token-preview): what it declares is
 * what the saved token stylesheet declares, in the palettes the change reaches, and each change shown is handed to its
 * own save and to no other.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { Op } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { DARK_PALETTE_RULES, tokenDeclarations } from '@generator/tokens';
import { getTheme } from '@catalogue/index';
import {
  chooseTokens,
  endTokenPreview,
  pointTokens,
  endTypedPreviews,
  previewTokens,
  sendTokens,
  setTokenPreviewSink,
  showTyped,
  tokenLane,
  tokenPreviewId,
  tokenPreviewRules,
  variationPreviewRules,
  type TokenRule
} from '../../src/renderer/src/lib/token-preview';

const set = (tokenId: string, value: unknown, scheme?: 'dark'): Op<'token.set'> => ({
  type: 'token.set',
  tokenId,
  value,
  ...(scheme ? { scheme } : {})
});
const run = (state: ProjectState, ...ops: unknown[]) => applyOperations(state, ops as never).state;
const starter = () => createStarterState('business', 'Preview', false);
const withMode = (mode: 'system' | 'toggle') => run(starter(), { type: 'token.setColorScheme', mode });
/** Each rule's declarations, keyed by its media and selector. */
const byRule = (rules: TokenRule[] | null) =>
  Object.fromEntries((rules ?? []).map((r) => [`${r.media}|${r.selector}`, Object.fromEntries(r.decls)]));

describe('the declarations a token change shows before its save', () => {
  it('declares what the saved stylesheet will, on :root, and leaves the state alone', () => {
    const state = starter();
    const before = JSON.stringify(state.tokens);
    const rules = tokenPreviewRules(state, [set('color.brand', '#ff0000')]);
    expect(rules).toEqual([{ media: 'all', selector: ':root', decls: [['--so-color-brand', '#ff0000']] }]);
    expect(JSON.stringify(state.tokens)).toBe(before);
    // Exactly the saved stylesheet's value for it.
    const saved = new Map(tokenDeclarations(run(state, set('color.brand', '#ff0000'))).root);
    expect(saved.get('--so-color-brand')).toBe('#ff0000');
  });

  it('shows the site’s column count with its tablet and phone counts, changed or not (#4902)', () => {
    // From the theme's 12 to 16: the tablet and phone counts stay 8 and 4, declared again over an earlier change still shown.
    expect(byRule(tokenPreviewRules(starter(), [set('grid.columns', '16')]))['all|:root']).toEqual({
      '--so-grid-columns': '16',
      '--so-grid-columns-tablet': '8',
      '--so-grid-columns-phone': '4'
    });
    expect(byRule(tokenPreviewRules(starter(), [set('grid.columns', '3')]))['all|:root']).toEqual({
      '--so-grid-columns': '3',
      '--so-grid-columns-tablet': '3',
      '--so-grid-columns-phone': '3'
    });
  });

  it('declares a link as the var() it follows, so a chain follows on the page', () => {
    const rules = tokenPreviewRules(starter(), [set('color.brand-strong', { token: 'color.accent' })]);
    expect(byRule(rules)['all|:root']).toEqual({ '--so-color-brand-strong': 'var(--so-color-accent)' });
  });

  it('declares a changed style again where the state already says it (A to B and back, B on its way)', () => {
    const state = starter();
    const same = new Map(tokenDeclarations(state).root).get('--so-color-brand')!;
    expect(byRule(tokenPreviewRules(state, [set('color.brand', same)]))['all|:root']).toEqual({ '--so-color-brand': same });
    // Typed text that is already the saved value shows nothing.
    expect(tokenPreviewRules(state, [set('color.brand', same)], { unchanged: false })).toBeNull();
  });

  it('shows a text style metric by metric: only the metrics a change names, its family never re-declared', () => {
    const state = starter();
    // A size alone: the weight an earlier change of the style may have on its way is not declared over again.
    expect(byRule(tokenPreviewRules(state, [set('text.h1', { size: '40px' })]))['all|:root']).toEqual({ '--so-text-h1-size': '40px' });
    expect(byRule(tokenPreviewRules(state, [set('text.h1', { tracking: '0.1em' })]))['all|:root']).toEqual({
      '--so-text-h1-tracking': '0.1em'
    });
    // A whole style changes every metric; a reset declares every one but the family, its features and axes included.
    const changed = run(state, set('text.h1', { size: '40px', weight: 700 }));
    const reset = byRule(tokenPreviewRules(changed, [set('text.h1', null)]))['all|:root'];
    expect(Object.keys(reset).sort()).toEqual(
      ['size', 'line-height', 'weight', 'tracking', 'transform', 'features', 'variations'].map((k) => `--so-text-h1-${k}`).sort()
    );
  });

  it('shows nothing the save would refuse, nor a font, nor a family', () => {
    const state = starter();
    expect(tokenPreviewRules(state, [set('color.brand', 'not a colour')])).toBeNull();
    expect(tokenPreviewRules(state, [set('nope.nothing', '#fff')])).toBeNull();
    expect(tokenPreviewRules(state, [set('font.body', 'Georgia, serif')])).toBeNull();
    expect(tokenPreviewRules(state, [set('text.h1', { family: { token: 'font.body' } })])).toBeNull();
    expect(tokenPreviewRules(state, [])).toBeNull();
    // A dark value on a site with one palette, or one that is no colour.
    expect(tokenPreviewRules(state, [set('color.brand', '#123456', 'dark')])).toBeNull();
    expect(tokenPreviewRules(withMode('system'), [set('color.brand', 'nope', 'dark')])).toBeNull();
  });

  it('declares a light colour’s own dark value beside it, in each of the dark palette’s rules', () => {
    for (const mode of ['system', 'toggle'] as const) {
      const state = withMode(mode);
      const dark = new Map(tokenDeclarations(state).dark ?? []);
      const rules = byRule(tokenPreviewRules(state, [set('color.brand', '#ff0000')]));
      expect(rules['all|:root']).toEqual({ '--so-color-brand': '#ff0000' });
      for (const r of DARK_PALETTE_RULES[mode])
        expect(rules[`${r.media}|${r.selector}`], `${mode} ${r.selector}`).toEqual({ '--so-color-brand': dark.get('--so-color-brand') });
    }
  });

  it('declares a dark value taken away as the light value the dark palette falls back to', () => {
    const state = withMode('toggle');
    const light = new Map(tokenDeclarations(state).root).get('--so-color-brand');
    const rules = byRule(tokenPreviewRules(state, [set('color.brand', null, 'dark')]));
    expect(rules['all|:root']).toBeUndefined();
    for (const r of DARK_PALETTE_RULES.toggle) expect(rules[`${r.media}|${r.selector}`]).toEqual({ '--so-color-brand': light });
    // And once saved, the dark palette declares none of its own there.
    const saved = run(state, set('color.brand', null, 'dark'));
    expect(new Map(tokenDeclarations(saved).dark ?? []).has('--so-color-brand')).toBe(false);
  });

  it('declares a light colour with no dark value under the dark rules too, as the light value', () => {
    const state = run(withMode('system'), set('color.brand', null, 'dark'));
    const rules = byRule(tokenPreviewRules(state, [set('color.brand', '#00ff00')]));
    expect(rules['screen and (prefers-color-scheme: dark)|:root']).toEqual({ '--so-color-brand': '#00ff00' });
  });

  it('shows a dark palette change only under the dark palette’s rules', () => {
    const rules = byRule(tokenPreviewRules(withMode('system'), [set('color.brand', '#123456', 'dark')]));
    expect(rules).toEqual({ 'screen and (prefers-color-scheme: dark)|:root': { '--so-color-brand': '#123456' } });
  });
});

describe('the way a token change reaches the canvas', () => {
  const sent: Array<[string, ...unknown[]]> = [];
  const sink = (accept = true) =>
    setTokenPreviewSink({
      show: (id, seq, rules) => (sent.push(['show', id, seq, rules.length]), accept),
      handoff: (id, seq, revision) => void sent.push(['handoff', id, seq, revision]),
      clear: (id, seq) => void sent.push(['clear', id, seq])
    });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  afterEach(() => {
    for (const id of [
      'a',
      'b',
      tokenPreviewId(set('color.brand', 0)),
      tokenPreviewId(set('color.accent', 0)),
      tokenPreviewId(set('text.h1', 0))
    ])
      endTokenPreview(id);
    setTokenPreviewSink(null);
    sent.length = 0;
  });

  it('hands a change to its own save, and never an earlier step’s save to a later step', async () => {
    sink();
    const state = starter();
    const first = previewTokens('a', state, [set('color.brand', '#ff0000')])!;
    const second = previewTokens('a', state, [set('color.brand', '#00ff00')])!;
    const [, , n1] = sent[0];
    const [, , n2] = sent[1];
    // The first step's save comes back after the second step showed: nothing is handed over or cleared.
    first.handOver(Promise.resolve({ ok: true, revision: 5 }));
    first.cancel();
    await tick();
    expect(sent.slice(2)).toEqual([]);
    second.handOver(Promise.resolve({ ok: true, revision: 6 }));
    // Handed over, it is no longer the control's to cancel.
    second.cancel();
    await tick();
    expect(sent.slice(2)).toEqual([['handoff', 'a', n2, 6]]);
    expect(n2).toBeGreaterThan(n1 as number);
  });

  it('takes a change off when its save is refused or fails, and when it is cancelled', async () => {
    sink();
    const state = starter();
    previewTokens('a', state, [set('color.brand', '#ff0000')])!.handOver(Promise.resolve(null));
    await tick();
    expect(sent.at(-1)?.[0]).toBe('clear');
    previewTokens('a', state, [set('color.brand', '#ff0000')])!.handOver(Promise.reject(new Error('gone')));
    await tick();
    expect(sent.at(-1)?.[0]).toBe('clear');
    previewTokens('a', state, [set('color.brand', '#ff0000')])!.cancel();
    expect(sent.at(-1)?.[0]).toBe('clear');
  });

  it('keeps a change waiting for its save while another control shows the same property', () => {
    sink();
    const state = starter();
    expect(previewTokens('a', state, [set('color.brand', '#ff0000')])).not.toBeNull();
    expect(previewTokens('b', state, [set('color.brand', '#00ff00')])).toBeNull();
    expect(previewTokens('b', state, [set('color.accent', '#00ff00')])).not.toBeNull();
  });

  it('takes a control’s last change off when its next one cannot show, and shows nothing without a canvas', () => {
    sink();
    const state = starter();
    previewTokens('a', state, [set('color.brand', '#ff0000')]);
    expect(previewTokens('a', state, [set('color.brand', 'nonsense')])).toBeNull();
    expect(sent.at(-1)?.[0]).toBe('clear');
    setTokenPreviewSink(null);
    expect(previewTokens('a', state, [set('color.brand', '#ff0000')])).toBeNull();
    sink(false);
    expect(previewTokens('a', state, [set('color.brand', '#ff0000')])).toBeNull();
  });

  it('lets typed text that comes to nothing take off only what it showed, never a pick shown since', () => {
    sink();
    const state = starter();
    const op = set('color.brand', null);
    const id = tokenPreviewId(op);
    showTyped(state, op, '#ff0000');
    // The swatch is picked from: its pick shows under the same control.
    previewTokens(id, state, [set('color.brand', '#00ff00')]);
    const shownCount = sent.length;
    // The field's text is put back a moment later (a refused or held edit): the pick stays.
    showTyped(state, op, null);
    endTypedPreviews();
    expect(sent.length).toBe(shownCount);
    // Typed text still shown goes with its fields: only the styles named, when only theirs went.
    showTyped(state, set('color.accent', null), '#0000ff');
    showTyped(state, set('text.h1', null), { size: '41px' });
    endTypedPreviews((tokenId) => tokenId.startsWith('color.'));
    expect(sent.at(-1)).toEqual(['clear', tokenPreviewId(set('color.accent', null)), sent.at(-3)?.[2]]);
    const kept = sent.length;
    endTypedPreviews();
    expect(sent.length).toBe(kept + 1);
    expect(sent.at(-1)?.slice(0, 2)).toEqual(['clear', tokenPreviewId(set('text.h1', null))]);
  });

  it('shows typed text under the same control its save takes over, and nothing for no value', async () => {
    sink();
    const state = starter();
    const op = set('color.brand', null);
    const id = tokenPreviewId(op);
    showTyped(state, op, '#ff0000');
    expect(sent.at(-1)?.slice(0, 2)).toEqual(['show', id]);
    showTyped(state, op, null);
    expect(sent.at(-1)?.slice(0, 2)).toEqual(['clear', id]);
    // The save shows the value it sends under the same control, and hands it over.
    const saved = sendTokens(state, [set('color.brand', '#ff0000')], () => Promise.resolve({ ok: true, revision: 9 }));
    await saved;
    await tick();
    expect(sent.at(-1)).toEqual(['handoff', id, sent.at(-2)?.[2], 9]);
    // A picker's save is only saved: the picker hands its pick over itself.
    const count = sent.length;
    await sendTokens(state, [set('color.brand', '#00ff00')], () => Promise.resolve({ ok: true, revision: 10 }), false);
    await tick();
    expect(sent.length).toBe(count);
  });
});

describe('a theme style variation shown before its save (#4594)', () => {
  const pack = (state: ProjectState) => getTheme(state.site.themeId);
  const apply = (state: ProjectState, variationId: string | null) => run(state, { type: 'theme.applyVariation', variationId });
  const root = (rules: TokenRule[] | null) => byRule(rules)['all|:root'] ?? {};

  it('declares what the saved stylesheet will once the variation is applied, and leaves the state alone', () => {
    const state = starter();
    expect(state.site.themeId).toBe('foundation');
    const before = JSON.stringify(state.tokens);
    const shown = root(variationPreviewRules(state, pack(state), 'night'));
    expect(JSON.stringify(state.tokens)).toBe(before);
    const saved = new Map(tokenDeclarations(apply(state, 'night')).root);
    expect(Object.keys(shown).length).toBeGreaterThan(5);
    for (const [name, value] of Object.entries(shown)) expect(saved.get(name)).toBe(value);
    // Every colour the variation sets is declared, the page showing it over whatever it had.
    const night = pack(state).styleVariations!.find((v) => v.id === 'night')!;
    for (const id of Object.keys(night.tokens).filter((id) => id.startsWith('color.')))
      expect(shown).toHaveProperty(`--so-${id.replace('.', '-')}`);
  });

  it('shows nothing for the look the site has when pointed at, and declares it all again when chosen', () => {
    const state = apply(starter(), 'night');
    expect(variationPreviewRules(state, pack(state), 'night', { unchanged: false })).toBeNull();
    const again = root(variationPreviewRules(state, pack(state), 'night'));
    expect(again['--so-color-brand']).toBe(new Map(tokenDeclarations(state).root).get('--so-color-brand'));
  });

  it('takes a variation away for the theme’s own look, as the save does', () => {
    const state = apply(starter(), 'night');
    const shown = root(variationPreviewRules(state, pack(state), null));
    const saved = new Map(tokenDeclarations(apply(state, null)).root);
    expect(shown['--so-color-brand']).toBe(saved.get('--so-color-brand'));
    expect(shown['--so-color-brand']).not.toBe(new Map(tokenDeclarations(state).root).get('--so-color-brand'));
  });

  it('shows a font the page has the faces of, and leaves out one it has not, showing the rest', () => {
    const state = starter();
    // Mono sets headings in the body's family, whose faces the page has.
    const mono = root(variationPreviewRules(state, pack(state), 'mono'));
    expect(mono['--so-font-display']).toBe(new Map(tokenDeclarations(apply(state, 'mono')).root).get('--so-font-display'));
    // Harbour's Lora is a family the site does not use yet: its faces arrive with the save.
    const harbour = root(variationPreviewRules(state, pack(state), 'harbour'));
    expect(harbour).not.toHaveProperty('--so-font-display');
    expect(harbour['--so-color-brand']).toBe(new Map(tokenDeclarations(apply(state, 'harbour')).root).get('--so-color-brand'));
  });

  it.each(['system', 'toggle'] as const)('declares each of the dark palette’s rules too on a %s site', (mode) => {
    const state = withMode(mode);
    const rules = byRule(variationPreviewRules(state, pack(state), 'night'));
    for (const r of DARK_PALETTE_RULES[mode])
      expect(Object.keys(rules[`${r.media}|${r.selector}`] ?? {}).length, r.selector).toBeGreaterThan(0);
  });

  it('shows nothing for a variation the theme has not, or another theme’s', () => {
    const state = starter();
    expect(variationPreviewRules(state, pack(state), 'nope')).toBeNull();
    expect(variationPreviewRules(state, { ...pack(state), id: 'other' }, 'night')).toBeNull();
  });
});

describe('a look pointed at or chosen, on its way to the canvas (#4594)', () => {
  const sent: Array<[string, ...unknown[]]> = [];
  const sink = (accept = true) =>
    setTokenPreviewSink({
      show: (id, seq, _rules, pointed) => (sent.push(['show', look(id), seq, pointed === true]), accept),
      handoff: (id, seq, revision) => void sent.push(['handoff', look(id), seq, revision]),
      clear: (id, seq) => void sent.push(['clear', look(id), seq])
    });
  /** Each choice shows under an id of its own: told here by the kind of look alone, its number apart. */
  const look = (id: string) => id.replace(/^(variation:chosen):\d+$/, '$1');
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const rules: TokenRule[] = [{ media: 'all', selector: ':root', decls: [['--so-color-brand', '#ff0000']] }];
  afterEach(() => {
    pointTokens(null);
    endTokenPreview('a');
    setTokenPreviewSink(null);
    sent.length = 0;
  });

  it('shows one look pointed at, replaced in place, and takes it off by its number', () => {
    sink();
    pointTokens(rules);
    pointTokens(rules);
    const [[, id1, n1, pointed], [, id2, n2]] = sent;
    expect([id1, id2, pointed]).toEqual(['variation:pointed', 'variation:pointed', true]);
    pointTokens(null);
    expect(sent.at(-1)).toEqual(['clear', 'variation:pointed', n2]);
    expect(sent.some((m) => m[0] === 'clear' && m[2] === n1)).toBe(false);
    // Nothing more to take off.
    pointTokens(null);
    expect(sent).toHaveLength(3);
  });

  it('shows a choice before the look pointed at comes off, and hands it to its save', async () => {
    sink();
    pointTokens(rules);
    const saved = chooseTokens(rules, () => Promise.resolve({ ok: true, revision: 9 }));
    expect(sent.map((m) => [m[0], m[1]])).toEqual([
      ['show', 'variation:pointed'],
      ['show', 'variation:chosen'],
      ['clear', 'variation:pointed']
    ]);
    expect(sent[1][3]).toBe(false);
    await saved;
    await tick();
    expect(sent.at(-1)).toEqual(['handoff', 'variation:chosen', sent[1][2], 9]);
  });

  it('takes a choice off when its save is refused, and never waits for another control’s change', async () => {
    sink();
    const state = starter();
    expect(previewTokens('a', state, [set('color.brand', '#00ff00')])).not.toBeNull();
    await chooseTokens(rules, () => Promise.resolve(null));
    await tick();
    expect(sent.map((m) => [m[0], m[1]])).toContainEqual(['show', 'variation:chosen']);
    expect(sent.at(-1)?.slice(0, 2)).toEqual(['clear', 'variation:chosen']);
  });

  it('keeps a first choice under a second made before its save answers, and shows it again if the second is refused', async () => {
    const raw: unknown[][] = [];
    setTokenPreviewSink({
      show: (...a) => (raw.push(['show', ...a.slice(0, 2)]), true),
      handoff: (...a) => void raw.push(['handoff', ...a]),
      clear: (...a) => void raw.push(['clear', ...a])
    });
    let answer!: (r: unknown) => void;
    const first = chooseTokens(rules, () => new Promise((r) => (answer = r)));
    await chooseTokens(rules, () => Promise.resolve(null));
    await tick();
    const [[, a, na], [, b, nb]] = raw;
    expect(a).not.toBe(b);
    // The second refused: only it comes off.
    expect(raw.slice(2)).toEqual([['clear', b, nb]]);
    answer({ ok: true, revision: 5 });
    await first;
    await tick();
    expect(raw.at(-1)).toEqual(['handoff', a, na, 5]);
  });

  it('tells the next canvas to take off a look let go while there was none', () => {
    sink();
    pointTokens(rules);
    const [, , n] = sent[0];
    setTokenPreviewSink(null);
    expect(pointTokens(null)).toBe(false);
    sent.length = 0;
    sink();
    expect(sent).toEqual([['clear', 'variation:pointed', n]]);
  });

  it('still saves a choice that cannot show, after taking the look pointed at off', () => {
    sink();
    pointTokens(rules);
    let ran = false;
    chooseTokens(null, () => (ran = true));
    expect(ran).toBe(true);
    expect(sent.at(-1)?.slice(0, 2)).toEqual(['clear', 'variation:pointed']);
  });
});

describe('the lane a token change is saved in (#4596)', () => {
  it('keeps each field of a text style to its own lane, so a newer patch never takes the place of another field’s', () => {
    const size: Op<'token.set'> = { type: 'token.set', tokenId: 'text.lead', value: { size: '1.2rem' } };
    const weight: Op<'token.set'> = { type: 'token.set', tokenId: 'text.lead', value: { weight: 600 } };
    expect(tokenLane(size)).not.toBe(tokenLane(weight));
    // The same field again is the same lane: the newer size stands for the older.
    expect(tokenLane({ ...size, value: { size: '1.3rem' } })).toBe(tokenLane(size));
    // A whole value, and each palette, are lanes of their own.
    const colour: Op<'token.set'> = { type: 'token.set', tokenId: 'color.primary', value: '#123456' };
    expect(tokenLane({ ...colour, value: '#654321' })).toBe(tokenLane(colour));
    expect(tokenLane({ ...colour, scheme: 'dark' })).not.toBe(tokenLane(colour));
    expect(tokenLane({ ...colour, tokenId: 'color.accent' })).not.toBe(tokenLane(colour));
    expect(tokenLane({ ...size, tokenId: 'text.small' })).not.toBe(tokenLane(size));
  });
});
