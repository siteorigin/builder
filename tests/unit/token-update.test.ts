/**
 * A revised design tokens file brought over the styles an earlier one added (#5915): each it added keeps where in the
 * file it came from, the review matches the new value to it there, and the author may have it updated in place, its
 * uses kept, rather than have the new value come in beside it. Nothing from anywhere else is matched.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EditOperation } from '@shared/ops';
import type { ProjectState, TokenDef } from '@shared/types';
import { getTheme } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { effectiveTokens } from '@engine/effective-tokens';
import { captureStylePreset, previewStylePreset, type PresetUpdates } from '@engine/style-preset';
import { generateTokensCss } from '@generator/tokens';
import { dtcgThemeTokens, readDtcgTokens, withTokenOrigins } from '@shared/dtcg';
import { importFigmaVariables } from '@shared/figma-variables';
import { readTokenSource } from '@shared/token-file';
import { readPresetStyles, sameOrigin, type PresetStyles } from '@shared/style-preset';
import { ProjectSession } from '../../src/main/project/session';
import { usedIn } from '../../src/renderer/src/panels/token-used-in';
import { tokenUsage } from '../../src/renderer/src/lib/project-worker/queries/token-uses';
import { DARK, LIGHT, THEME, collection, response, rgb, variable } from './helpers/figma-variables';

const fresh = () => createStarterState('business', 'Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const theme = (s: ProjectState) => dtcgThemeTokens(getTheme(s.site.themeId).tokens, s.tokens.overrides);
/** A DTCG file as the import reads it, under the name it is saved by. */
const read = (s: ProjectState, file: unknown, name = 'tokens.json', dark?: unknown) => {
  const r = readDtcgTokens(JSON.stringify(file), theme(s), dark ? { text: JSON.stringify(dark), mode: 'system' } : undefined);
  if ('error' in r) throw new Error(r.error);
  return withTokenOrigins(r, { kind: 'dtcg', file: name });
};
const op = (styles: PresetStyles, update?: PresetUpdates): EditOperation => ({
  type: 'token.applyPreset',
  styles,
  ...(update ? { update } : {})
});
const custom = (s: ProjectState, id: string) => s.tokens.custom.find((t) => t.id === id);
const shown = (s: ProjectState, id: string, scheme: 'light' | 'dark' = 'light') =>
  effectiveTokens(s, scheme).find((t) => t.id === id)?.value;
const labels = (s: ProjectState) => s.tokens.custom.map((t) => t.label);

const colors = (action: string) => ({ color: { $type: 'color', action: { $value: action }, accent: { $value: '{color.action}' } } });
const PINK = '#cb3454';
const RUST = '#952d07';
const ACTION = 'color.custom-action';

/** A site with the first file's styles, its home page's first section drawn on Action. */
function delivered(file: unknown = colors(PINK)) {
  const s = fresh();
  const after = run(s, op(read(s, file, 'brand-v1.json')));
  const page = Object.values(after.pages)[0];
  const node = page.rootIds[0];
  return {
    node,
    page: page.id,
    state: run(after, {
      type: 'node.setStyle',
      owner: { kind: 'page', id: page.id },
      nodeId: node,
      property: 'background',
      value: { token: ACTION }
    } as EditOperation)
  };
}

describe('a revised tokens file (#5915)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('matches a changed token to the style an earlier file added, and by default still adds it beside', () => {
    const { state } = delivered();
    expect(custom(state, ACTION)?.origin).toEqual({ kind: 'dtcg', path: 'color.action', file: 'brand-v1.json' });
    const styles = read(state, colors(RUST), 'brand-v2.json');
    const plan = previewStylePreset(state, styles);
    expect(plan.matches).toEqual([
      {
        id: ACTION,
        label: 'Action',
        group: 'color',
        origin: { kind: 'dtcg', path: 'color.action', file: 'brand-v2.json' },
        styles: [{ id: ACTION, label: 'Action', file: 'brand-v1.json', before: PINK, after: RUST }]
      }
    ]);
    const after = run(state, op(styles));
    expect(labels(after)).toEqual(['Action', 'Action 2']);
    expect(custom(after, ACTION)?.value).toBe(PINK);
    expect(custom(after, `${ACTION}-2`)?.origin).toEqual({ kind: 'dtcg', path: 'color.action', file: 'brand-v2.json' });
    expect(shown(after, 'color.accent')).toBe(RUST);
  });

  it('updates the style in place when chosen, with every use kept, in one Undo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-token-update-'));
    dirs.push(dir);
    const { state, page, node } = delivered();
    const renamed = run(state, { type: 'token.rename', tokenId: ACTION, label: 'Call to action', description: 'Buttons and links.' });
    const s = await ProjectSession.create(dir, renamed);
    try {
      const before = structuredClone(s.state.tokens);
      const styles = read(s.state, colors(RUST), 'brand-v2.json');
      const update = { [ACTION]: ACTION };
      const plan = previewStylePreset(s.state, styles, update);
      expect(plan.matches[0].to).toBe(ACTION);
      expect(plan.added).toEqual([]);
      expect(plan.colors.find((c) => c.id === ACTION)).toMatchObject({ added: false, main: { before: PINK, after: RUST } });
      const r = await s.apply({ operations: [op(styles, update)], expectedRevision: s.revision }, { label: 'Import design tokens' });
      expect(r.ok).toBe(true);
      // Its ID, and the name and note the author gave it, are its own still; it says the file it now has its value from.
      expect(s.state.tokens.custom).toEqual([
        {
          id: ACTION,
          label: 'Call to action',
          group: 'color',
          value: RUST,
          description: 'Buttons and links.',
          origin: { kind: 'dtcg', path: 'color.action', file: 'brand-v2.json' }
        }
      ]);
      expect(shown(s.state, 'color.accent')).toBe(RUST);
      expect(tokenUsage(s.state).places.get(ACTION)?.pages.has(page)).toBe(true);
      expect(JSON.stringify(s.state.pages[page].nodes[node])).toContain(`"background":{"token":"${ACTION}"}`);
      expect(s.state.pages[page]).toEqual(state.pages[page]);
      expect(generateTokensCss(s.state)).toContain(`--so-color-custom-action: ${RUST};`);
      // The same file again changes nothing, and asks nothing.
      const again = previewStylePreset(s.state, read(s.state, colors(RUST), 'brand-v3.json'));
      expect(again.changed).toBe(false);
      expect(again.matches).toEqual([]);
      expect((await s.undo()).ok).toBe(true);
      expect(s.state.tokens).toEqual(before);
    } finally {
      await s.close();
    }
  });

  it('updates sizes, and text styles keeping the casing a file can’t say', () => {
    const file = (inset: string, size: string) => ({
      spacing: { $type: 'dimension', inset: { $value: inset } },
      type: {
        $type: 'typography',
        lead: {
          $value: {
            fontFamily: 'system-ui',
            fontSize: { value: parseFloat(size), unit: 'px' },
            fontWeight: 400,
            lineHeight: 1.4,
            letterSpacing: { value: 0, unit: 'px' }
          }
        }
      }
    });
    const s = fresh();
    let state = run(s, op(read(s, file('2.25rem', '20px'))));
    const inset = state.tokens.custom.find((t) => t.group === 'space')!;
    const lead = state.tokens.custom.find((t) => t.group === 'text')!;
    state = run(state, { type: 'token.set', tokenId: lead.id, value: { transform: 'uppercase' } as unknown as TokenDef['value'] });
    // Casing set here is no change of the file's: the same file finds its style still.
    const same = previewStylePreset(state, read(state, file('2.25rem', '20px')));
    expect([same.changed, same.matches]).toEqual([false, []]);
    const styles = read(state, file('3rem', '24px'));
    const plan = previewStylePreset(state, styles);
    expect(plan.matches.find((m) => m.id === inset.id)?.styles[0]).toMatchObject({ before: '2.25rem', after: '3rem' });
    expect(plan.matches.find((m) => m.id === lead.id)?.styles[0].after).toMatchObject({ size: '24px', transform: 'uppercase' });
    const after = run(state, op(styles, { [inset.id]: inset.id, [lead.id]: lead.id }));
    expect(after.tokens.custom).toHaveLength(2);
    expect(custom(after, inset.id)?.value).toBe('3rem');
    expect(custom(after, lead.id)?.value).toMatchObject({ size: '24px', transform: 'uppercase' });
  });

  it('never offers a same-named style made here, or brought from another path, kind of file or collection', () => {
    const local = run(fresh(), { type: 'token.create', group: 'color', label: 'Action', value: PINK });
    expect(local.tokens.custom[0].id).toBe(ACTION);
    const styles = read(local, colors(RUST));
    expect(previewStylePreset(local, styles).matches).toEqual([]);
    // Asked for all the same, nothing is applied: the local style is never written over, or the value added unasked.
    expect(() => run(local, op(styles, { [ACTION]: ACTION }))).toThrow(/can't update/);
    expect(previewStylePreset(local, styles, { [ACTION]: ACTION }).added.map((a) => a.label)).toEqual(['Action 2']);
    // Found to be the file's already, it is the author's own still: a revision of the file comes in beside it.
    const found = run(local, op(read(local, colors(PINK))));
    expect(custom(found, ACTION)?.origin).toBeUndefined();
    expect(previewStylePreset(found, read(found, colors(RUST))).matches).toEqual([]);

    const { state } = delivered();
    const other = read(state, { palette: { $type: 'color', action: { $value: RUST } } });
    expect(previewStylePreset(state, other).matches).toEqual([]);
    const at = { kind: 'figma' as const, path: 'color/action', collection: 'Theme', file: 'a.json' };
    expect(sameOrigin(at, { ...at, file: 'b.json' })).toBe(true);
    expect(sameOrigin(at, { ...at, collection: 'Campaign' })).toBe(false);
    expect(sameOrigin(at, { ...at, kind: 'dtcg' })).toBe(false);
    expect(sameOrigin(undefined, undefined)).toBe(false);
  });

  it('refuses a choice that names no style here, another kind, or one another choice took', () => {
    const file = (action: string, link: string) => ({ color: { $type: 'color', action: { $value: action }, link: { $value: link } } });
    const { state } = delivered(file(PINK, '#111111'));
    const styles = read(state, file(RUST, '#222222'));
    const refused: PresetUpdates[] = [
      { [ACTION]: 'color.custom-gone' },
      { [ACTION]: 'color.brand' },
      { [ACTION]: 'color.custom-link' },
      { 'color.custom-none': ACTION },
      { [ACTION]: ACTION, 'color.custom-link': ACTION }
    ];
    for (const update of refused) expect(() => run(state, op(styles, update)), JSON.stringify(update)).toThrow(/can't update/);
  });

  it('offers each earlier style when the value came in beside the first, and the first still once the second has it', () => {
    const { state } = delivered();
    const two = run(state, op(read(state, colors(RUST))));
    const blue = previewStylePreset(two, read(two, colors('#0044cc')));
    expect(blue.matches[0].styles.map((x) => [x.label, x.before])).toEqual([
      ['Action', PINK],
      ['Action 2', RUST]
    ]);
    // The same file again: Action 2 has its value, and Action, which the pages use, can be brought up to it.
    const styles = read(two, colors(RUST));
    const again = previewStylePreset(two, styles);
    expect(again.changed).toBe(false);
    expect(again.matches).toMatchObject([{ here: 'Action 2', styles: [{ id: ACTION, before: PINK, after: RUST }] }]);
    const after = run(two, op(styles, { [ACTION]: ACTION }));
    expect(after.tokens.custom.map((t) => t.value)).toEqual([RUST, RUST]);
    expect(previewStylePreset(after, read(after, colors(RUST))).matches).toEqual([]);
  });

  it('updates the style chosen even where another of the file’s would be found to be it', () => {
    // A local Action holds the plain ID, so the file's Action came in as `-2`: the ID its new `action-2` goes by.
    let s = run(fresh(), { type: 'token.create', group: 'color', label: 'Action', value: '#000000' });
    s = run(s, op(read(s, { color: { $type: 'color', action: { $value: PINK } } })));
    const mine = `${ACTION}-2`;
    expect(custom(s, mine)?.origin?.path).toBe('color.action');
    const styles = read(s, { color: { $type: 'color', action: { $value: RUST }, 'action-2': { $value: PINK } } });
    const after = run(s, op(styles, { [ACTION]: mine }));
    expect(custom(after, ACTION)?.value).toBe('#000000');
    expect(custom(after, mine)?.value).toBe(RUST);
    // The other token comes in on its own, and a color updated under another ID is known by the file's.
    expect(after.tokens.custom.find((t) => t.origin?.path === 'color.action-2')?.value).toBe(PINK);
    expect(previewStylePreset(s, styles, { [ACTION]: mine }).colors.find((c) => c.id === mine)?.from).toBe(ACTION);
  });

  it('updates a style’s dark color with it, or alone', () => {
    const dark = (action: string) => ({ color: { $type: 'color', action: { $value: action } } });
    const s = fresh();
    const state = run(s, op(read(s, colors(PINK), 'v1.json', dark('#ff99aa'))));
    expect(shown(state, ACTION, 'dark')).toBe('#ff99aa');
    const styles = read(state, colors(PINK), 'v2.json', dark('#ffccdd'));
    const plan = previewStylePreset(state, styles);
    expect(plan.matches[0].styles[0]).toMatchObject({ before: PINK, after: PINK, dark: { before: '#ff99aa', after: '#ffccdd' } });
    const after = run(state, op(styles, { [ACTION]: ACTION }));
    expect(after.tokens.custom).toHaveLength(1);
    expect([shown(after, ACTION), shown(after, ACTION, 'dark')]).toEqual([PINK, '#ffccdd']);
    expect(custom(after, ACTION)?.origin?.file).toBe('v2.json');
    // A file with no dark color for it leaves the site's.
    const light = run(after, op(read(after, colors(RUST)), { [ACTION]: ACTION }));
    expect([shown(light, ACTION), shown(light, ACTION, 'dark')]).toEqual([RUST, '#ffccdd']);
  });

  it('updates a style on a site with all the styles it can hold, where a new one is left out', () => {
    const { state } = delivered();
    const full = structuredClone(state);
    for (let i = 1; i < 200; i++) full.tokens.custom.push({ id: `color.custom-x${i}`, label: `X ${i}`, group: 'color', value: '#123456' });
    const styles = read(full, colors(RUST));
    expect(previewStylePreset(full, styles)).toMatchObject({ skipped: [{ id: ACTION }], matches: [{ id: ACTION }] });
    const plan = previewStylePreset(full, styles, { [ACTION]: ACTION });
    expect(plan.skipped).toEqual([]);
    expect(plan.changes.find((c) => c.id === ACTION)?.after).toBe(RUST);
    expect(custom(run(full, op(styles, { [ACTION]: ACTION })), ACTION)?.value).toBe(RUST);
  });

  it('finds a style from the same place under any ID, and never has two of the file’s update one', () => {
    const { state } = delivered();
    const at = (file: string) => ({ kind: 'dtcg' as const, path: 'color.action', file });
    const own = (id: string, value: TokenDef['value']): TokenDef => ({ id, label: 'Action', group: 'color', value, origin: at('v2.json') });
    const of = (...custom: TokenDef[]): PresetStyles => ({ overrides: {}, themeTokens: {}, custom });
    // The file numbers its style another way now: the same value from the same place is the one here still.
    const same = previewStylePreset(state, of(own('color.custom-cta', PINK)));
    expect([same.changed, same.reused.map((x) => x.id)]).toEqual([false, [ACTION]]);
    const moved = run(state, op(of(own('color.custom-cta', RUST)), { 'color.custom-cta': ACTION }));
    expect(moved.tokens.custom.map((t) => [t.id, t.value])).toEqual([[ACTION, RUST]]);
    // Two of one name in a Figma file: the first has the style, the second comes in beside it, or is refused.
    const two = of(own(ACTION, RUST), own('color.custom-cta', '#0044cc'));
    const both = { [ACTION]: ACTION, 'color.custom-cta': ACTION };
    expect(previewStylePreset(state, two, both).matches.map((m) => m.to)).toEqual([ACTION, undefined]);
    expect(() => run(state, op(two, both))).toThrow(/can't update/);
    // One that follows another of the file's, which comes in under a new ID, is updated to follow it there.
    const linked = run(state, { type: 'token.create', group: 'color', label: 'Base', value: '#111111' });
    const follows = structuredClone(linked);
    custom(follows, ACTION)!.value = { token: 'color.custom-base' };
    const base: TokenDef = { id: 'color.custom-base', label: 'Base', group: 'color', value: '#222222' };
    const after = run(follows, op(of(own(ACTION, { token: 'color.custom-base' }), base), { [ACTION]: ACTION }));
    expect(custom(after, ACTION)?.value).toEqual({ token: 'color.custom-base-2' });
  });

  it('leaves a style as it was, its dark color and what follows it too, when its new value is refused', () => {
    const { state } = delivered();
    const at = (path: string) => ({ kind: 'dtcg' as const, path, file: 'v2.json' });
    const styles: PresetStyles = {
      overrides: { 'color.brand': { token: ACTION } },
      themeTokens: { 'color.brand': { group: 'color', label: 'Brand' } },
      custom: [
        { id: ACTION, label: 'Action', group: 'color', value: 'not a color', origin: at('color.action') },
        { id: 'color.custom-badge', label: 'Badge', group: 'color', value: { token: ACTION } }
      ],
      colorSchemeMode: 'system',
      darkOverrides: { [ACTION]: '#ffccdd' }
    };
    const plan = previewStylePreset(state, styles, { [ACTION]: ACTION });
    expect(plan.skipped.map((x) => [x.id, x.scheme ?? 'light'])).toEqual(
      expect.arrayContaining([
        [ACTION, 'light'],
        [ACTION, 'dark'],
        ['color.custom-badge', 'light'],
        ['color.brand', 'light']
      ])
    );
    const after = run(state, op(styles, { [ACTION]: ACTION }));
    expect(custom(after, ACTION)).toEqual(custom(state, ACTION));
    expect(after.tokens.darkOverrides?.[ACTION]).not.toBe('#ffccdd');
    expect(labels(after)).toEqual(['Action']);
    const results = (s: PresetStyles) => applyOperations(state, [op(s, { [ACTION]: ACTION })]).results[0] as { updated?: string[] };
    expect(results(styles).updated).toEqual([]);
    expect(results(read(state, colors(RUST))).updated).toEqual([ACTION]);
  });

  it('matches a Figma variable by its name and collection', () => {
    const file = (name: string, light: ReturnType<typeof rgb>) =>
      response(
        [
          collection(
            THEME,
            name,
            [
              [LIGHT, 'Light'],
              [DARK, 'Dark']
            ],
            ['VariableID:2:1']
          )
        ],
        [variable('VariableID:2:1', 'color/sea', THEME, 'COLOR', { [LIGHT]: light, [DARK]: light })]
      );
    const figma = (s: ProjectState, name: string, light: ReturnType<typeof rgb>, saved: string) => {
      const source = readTokenSource(JSON.stringify(file(name, light)));
      if (!('kind' in source) || source.kind !== 'figma') throw new Error('not a Figma export');
      const r = importFigmaVariables(source.figma, { collectionId: THEME, modeId: LIGHT, darkModeId: null }, theme(s), 'system');
      if ('error' in r) throw new Error(r.error);
      return withTokenOrigins(r, { kind: 'figma', collection: name, file: saved });
    };
    const s = fresh();
    const state = run(s, op(figma(s, 'Theme', rgb(0, 0, 0), 'march.json')));
    const sea = 'color.custom-sea';
    expect(custom(state, sea)?.origin).toEqual({ kind: 'figma', collection: 'Theme', path: 'color/sea', file: 'march.json' });
    expect(previewStylePreset(state, figma(state, 'Campaign', rgb(1, 0, 0), 'april.json')).matches).toEqual([]);
    const styles = figma(state, 'Theme', rgb(1, 0, 0), 'april.json');
    expect(previewStylePreset(state, styles).matches[0].styles[0]).toMatchObject({
      file: 'march.json',
      before: '#000000',
      after: '#ff0000'
    });
    expect(custom(run(state, op(styles, { [sea]: sea })), sea)?.value).toBe('#ff0000');
  });

  it('says where a style is used: pages, styles that follow it and code that names it, the first few by name', () => {
    const { state } = delivered();
    const home = Object.values(state.pages)[0].title;
    expect(usedIn(tokenUsage(state), 'color.custom-none')).toBe('Not used anywhere yet.');
    expect(usedIn(tokenUsage(state), ACTION)).toBe(`Used in ${home}.`);
    const more = run(
      state,
      { type: 'token.set', tokenId: 'color.brand', value: { token: ACTION } },
      { type: 'token.setElementDefault', tag: 'a', patch: { color: { token: ACTION } } }
    );
    const brand = effectiveTokens(more).find((t) => t.id === 'color.brand')!.label;
    expect(usedIn(tokenUsage(more), ACTION)).toBe(`Used in ${home}, Links (site default) and ${brand} (style).`);
    const places = new Map([[ACTION, { ...tokenUsage(state).places.get(ACTION)!, pages: new Map([...'abcdef'].map((x) => [x, x])) }]]);
    expect(usedIn({ places, written: { [ACTION]: ['the site’s head code'] } }, ACTION)).toBe('Used in a, b, c, d and 3 more places.');
  });

  it('keeps where a style came from in a saved style, and drops one a hand edit spoiled', () => {
    const { state } = delivered();
    const saved = readPresetStyles(JSON.parse(JSON.stringify(captureStylePreset(state))))!;
    expect(saved.custom[0].origin).toEqual(custom(state, ACTION)?.origin);
    expect(custom(run(fresh(), op(saved)), ACTION)?.origin).toEqual(custom(state, ACTION)?.origin);
    const spoiled = readPresetStyles({ ...saved, custom: [{ ...saved.custom[0], origin: { kind: 'dtcg', path: 7 } }] })!;
    expect(spoiled.custom).toEqual([{ id: ACTION, label: 'Action', group: 'color', value: PINK }]);
  });
});
