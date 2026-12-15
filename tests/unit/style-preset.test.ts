/**
 * Saved styles (#5312, engine/style-preset.ts, shared/style-preset.ts): a site's styles captured for the personal
 * library, read back from a file, and laid over another site's in one step that keeps what that site already uses.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { effectiveTokens } from '@engine/effective-tokens';
import { madeDarkPalette } from '@engine/apply-site';
import { applyStylePreset, captureStylePreset, previewStylePreset } from '@engine/style-preset';
import { reusedNote } from '../../src/renderer/src/panels/preset-reused';
import { presetIsEmpty, readPresetStyles, readSavedStyle, type PresetStyles } from '@shared/style-preset';
import { ProjectSession } from '../../src/main/project/session';
import { packsGeneration } from '@catalogue/index';
import { frozen } from '@shared/frozen';
import { createMirror } from '../../src/renderer/src/lib/project-worker/mirror';
import type { FromWorker, Stamp, ToWorker } from '../../src/renderer/src/lib/project-worker/protocol';
import { reviewStylePreset } from '../../src/renderer/src/lib/project-worker/queries/style-preset';
import styleAnswer from '../../src/renderer/src/lib/project-worker/queries/style-preset.worker-query';

const fresh = (name = 'Studio') => createStarterState('business', name, false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const apply = (s: ProjectState, styles: PresetStyles) => applyOperations(s, [{ type: 'token.applyPreset', styles }]);
/** Through a file and back, as the library keeps it. */
const roundTrip = (styles: PresetStyles) => readPresetStyles(JSON.parse(JSON.stringify(styles)))!;
const value = (s: ProjectState, id: string, scheme: 'light' | 'dark' = 'light') =>
  effectiveTokens(s, scheme).find((t) => t.id === id)?.value;
const custom = (s: ProjectState, id: string) => s.tokens.custom.find((t) => t.id === id);

/** Project A: a brand that follows its own Sea colour, a badge that follows Sea, a dark palette, and motion. */
function projectA() {
  let s = fresh('Coast');
  s = run(
    s,
    { type: 'token.create', group: 'color', label: 'Sea', value: '#0a7a8f' },
    { type: 'token.create', group: 'color', label: 'Badge', value: { token: 'color.custom-sea' } },
    { type: 'token.set', tokenId: 'color.brand', value: { token: 'color.custom-sea' } },
    { type: 'token.set', tokenId: 'space.md', value: '20px' },
    { type: 'token.setColorScheme', mode: 'system' },
    { type: 'token.set', tokenId: 'color.custom-sea', value: '#4fd1e4', scheme: 'dark' },
    { type: 'token.setMotion', motion: { entrance: 'fade', speed: 'brisk' } }
  );
  return s;
}

describe('capturing saved styles', () => {
  it('keeps what the author changed, and reads back from a file exactly', () => {
    const a = projectA();
    const styles = captureStylePreset(a);
    expect(styles.overrides).toEqual({ 'color.brand': { token: 'color.custom-sea' }, 'space.md': '20px' });
    expect(styles.custom.map((t) => t.id)).toEqual(['color.custom-sea', 'color.custom-badge']);
    expect(styles.colorSchemeMode).toBe('system');
    expect(styles.darkOverrides?.['color.custom-sea']).toBe('#4fd1e4');
    expect(styles.themeTokens['color.brand']).toEqual({ group: 'color', label: expect.any(String) });
    expect(styles.motion).toEqual({ entrance: 'fade', speed: 'brisk' });
    expect(roundTrip(styles)).toEqual(styles);
    expect(presetIsEmpty(captureStylePreset(fresh()))).toBe(true);
  });

  it('leaves a single-palette site’s kept dark colours out', () => {
    const s = run(projectA(), { type: 'token.setColorScheme', mode: 'single' });
    const styles = captureStylePreset(s);
    expect(styles.colorSchemeMode).toBeUndefined();
    expect(styles.darkOverrides).toBeUndefined();
  });

  it('refuses damaged styles whole rather than reading them half', () => {
    const good = captureStylePreset(projectA());
    expect(readPresetStyles(null)).toBeNull();
    expect(readPresetStyles({ ...good, overrides: { 'color.brand': { token: 1 } } })).toBeNull();
    expect(readPresetStyles({ ...good, custom: [...good.custom, good.custom[0]] })).toBeNull();
    expect(readPresetStyles({ ...good, custom: [{ ...good.custom[0], group: 'sound' }] })).toBeNull();
    expect(readPresetStyles({ ...good, colorSchemeMode: 'single' })).toBeNull();
    expect(readPresetStyles({ ...good, motion: { entrance: 'spin', speed: 'brisk' } })).toBeNull();
    expect(readPresetStyles({ ...good, overrides: { 'not an id': '#fff' } })).toBeNull();
    expect(readPresetStyles({ ...good, colorSchemeMode: undefined })).toBeNull();
    // An object key that would change what the record is never comes in.
    const proto = readPresetStyles(JSON.parse(`{"overrides":{"__proto__":{"polluted":1}},"themeTokens":{},"custom":[]}`));
    expect(proto).toEqual({ overrides: {}, themeTokens: {}, custom: [] });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const file = {
      id: 'ss_abcdefgh1234',
      name: 'Coast',
      savedAt: '2026-12-10T00:00:00.000Z',
      theme: { id: 'foundation', name: 'Foundation' },
      styles: good
    };
    expect(readSavedStyle(file, 'ss_abcdefgh1234')).toEqual(file);
    expect(readSavedStyle(file, 'ss_other123456')).toBeNull();
    expect(readSavedStyle({ ...file, name: '  ' }, file.id)).toBeNull();
  });
});

describe('applying saved styles', () => {
  it('lays them over another site in one operation, links and dark colours included', () => {
    const styles = roundTrip(captureStylePreset(projectA()));
    const b = fresh('Harbour');
    const plan = previewStylePreset(b, styles);
    const { state: after, results } = apply(b, styles);
    // The preview is what the operation does, and the site it was worked out on is as it was.
    expect(b.tokens).toEqual(fresh('Harbour').tokens);
    expect(results[0]).toEqual({ added: ['color.custom-sea', 'color.custom-badge'], skipped: 0 });
    expect(after.tokens.overrides['color.brand']).toEqual({ token: 'color.custom-sea' });
    expect(after.tokens.overrides['space.md']).toBe('20px');
    expect(custom(after, 'color.custom-badge')?.value).toEqual({ token: 'color.custom-sea' });
    expect(after.tokens.colorSchemeMode).toBe('system');
    expect(after.tokens.darkOverrides?.['color.custom-sea']).toBe('#4fd1e4');
    expect(after.tokens.motion).toEqual({ entrance: 'fade', speed: 'brisk' });
    expect(plan.changed).toBe(true);
    expect(plan.skipped).toEqual([]);
    expect(plan.added.map((a) => a.id)).toEqual(['color.custom-sea', 'color.custom-badge']);
    expect(plan.changes.find((c) => c.id === 'color.brand' && c.scheme === 'light')).toMatchObject({ after: '#0a7a8f' });
    expect(plan.changes.find((c) => c.id === 'color.custom-sea' && c.scheme === 'dark')).toMatchObject({ after: '#4fd1e4' });
    expect(plan.settings.map((x) => x.kind).sort()).toEqual(['colorScheme', 'motion']);
  });

  it('brings a style whose ID the site uses for another one in beside it, and points the links at the new one', () => {
    const styles = captureStylePreset(projectA());
    // B's own Sea is red and is what its accent follows: neither may change.
    const b = run(
      fresh('Harbour'),
      { type: 'token.create', group: 'color', label: 'Sea', value: '#ff0000' },
      { type: 'token.set', tokenId: 'color.accent', value: { token: 'color.custom-sea' } }
    );
    const plan = previewStylePreset(b, styles);
    const after = apply(b, styles).state;
    expect(custom(after, 'color.custom-sea')).toMatchObject({ label: 'Sea', value: '#ff0000' });
    expect(after.tokens.overrides['color.accent']).toEqual({ token: 'color.custom-sea' });
    expect(custom(after, 'color.custom-sea-2')).toMatchObject({ label: 'Sea 2', value: '#0a7a8f' });
    expect(custom(after, 'color.custom-badge')?.value).toEqual({ token: 'color.custom-sea-2' });
    expect(after.tokens.overrides['color.brand']).toEqual({ token: 'color.custom-sea-2' });
    expect(after.tokens.darkOverrides?.['color.custom-sea-2']).toBe('#4fd1e4');
    expect(after.tokens.darkOverrides?.['color.custom-sea']).not.toBe('#4fd1e4');
    expect(plan.added.find((a) => a.id === 'color.custom-sea-2')).toMatchObject({ savedAs: 'color.custom-sea', label: 'Sea 2' });

    // Applied again, the styles are found where they went: nothing changes, and no style is added twice.
    const again = previewStylePreset(after, styles);
    expect(again.changed).toBe(false);
    expect(again.added).toEqual([]);
    // Named as the site has them, with the saved name beside one the site calls something else (#5913).
    expect([...again.reused].sort((x, y) => x.id.localeCompare(y.id))).toEqual([
      { id: 'color.custom-badge', label: 'Badge' },
      { id: 'color.custom-sea-2', label: 'Sea 2', savedLabel: 'Sea' }
    ]);
    expect(apply(after, styles).state.tokens).toEqual(after.tokens);
  });

  it('points a variable naming a moved style at its new name', () => {
    const a = run(
      fresh(),
      { type: 'token.create', group: 'color', label: 'Line', value: '#0a7a8f' },
      { type: 'token.create', group: 'border', label: 'Rule', value: '1px solid var(--so-color-custom-line)' }
    );
    const b = run(fresh(), { type: 'token.create', group: 'color', label: 'Line', value: '#ff0000' });
    const after = apply(b, captureStylePreset(a)).state;
    expect(custom(after, 'color.custom-line')?.value).toBe('#ff0000');
    expect(custom(after, 'color.custom-line-2')?.value).toBe('#0a7a8f');
    expect(custom(after, 'border.custom-rule')?.value).toBe('1px solid var(--so-color-custom-line-2)');
  });

  it('leaves out what the site’s theme lacks or has as another kind, and a font the project lacks, and says why', () => {
    const styles: PresetStyles = {
      overrides: {
        'color.highlight': '#ffcc00',
        'space.md': '6px',
        'text.h1': { family: 'Nowhere Sans', size: '40px', lineHeight: '1.1', weight: 700, tracking: '0' },
        'color.brand': '#123456'
      },
      themeTokens: {
        'color.highlight': { group: 'color', label: 'Highlight' },
        'space.md': { group: 'radius', label: 'Medium' }
      },
      custom: [
        { id: 'font.custom-brand', label: 'Brand font', group: 'font', value: 'Nowhere Sans' },
        {
          id: 'text.custom-quote',
          label: 'Quote',
          group: 'text',
          value: { family: { token: 'font.custom-brand' }, size: '20px', lineHeight: '1.4', weight: 400, tracking: '0' }
        }
      ]
    };
    const b = fresh();
    const plan = previewStylePreset(b, styles);
    const after = apply(b, styles).state;
    expect(after.tokens.overrides['color.brand']).toBe('#123456');
    expect(after.tokens.overrides['color.highlight']).toBeUndefined();
    expect(after.tokens.overrides['space.md']).toBeUndefined();
    expect(after.tokens.overrides['text.h1']).toBeUndefined();
    expect(after.tokens.custom).toEqual([]);
    const why = Object.fromEntries(plan.skipped.map((s) => [s.id, s.reason]));
    expect(why['color.highlight']).toMatch(/has no "Highlight" style/);
    expect(why['space.md']).toMatch(/different kind of style/);
    expect(why['text.h1']).toMatch(/Nowhere Sans/);
    expect(why['font.custom-brand']).toMatch(/Nowhere Sans/);
    // The text style that uses the font left out is said to be left out for it.
    expect(why['text.custom-quote']).toBe('It uses "Brand font", which was left out.');
  });

  it('lets in a light link that loops through the dark palette until a dark colour it brings breaks the loop', () => {
    // B's dark accent follows its brand; the saved brand follows the accent, and the saved dark accent is a colour.
    // Its dark brand has no colour of its own, so in the dark palette it follows its light link.
    const b = run(
      fresh(),
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: 'color.brand', value: null, scheme: 'dark' },
      { type: 'token.set', tokenId: 'color.accent', value: { token: 'color.brand' }, scheme: 'dark' }
    );
    const styles: PresetStyles = {
      overrides: { 'color.brand': { token: 'color.accent' } },
      themeTokens: { 'color.brand': { group: 'color', label: 'Brand' }, 'color.accent': { group: 'color', label: 'Accent' } },
      custom: [],
      colorSchemeMode: 'system',
      darkOverrides: { 'color.accent': '#8ab4f8' }
    };
    // The light link alone loops through the dark palette.
    const alone = previewStylePreset(b, { ...styles, darkOverrides: {} });
    expect(alone.skipped.map((x) => x.id)).toEqual(['color.brand']);
    expect(alone.skipped[0].reason).toMatch(/loop/);
    const plan = previewStylePreset(b, styles);
    expect(plan.skipped).toEqual([]);
    const after = apply(b, styles).state;
    expect(after.tokens.overrides['color.brand']).toEqual({ token: 'color.accent' });
    expect(after.tokens.darkOverrides?.['color.accent']).toBe('#8ab4f8');
  });

  it('reverses a chain of links listed in the order that lets in one per round', () => {
    // The site: background → surface → … → error-on-inverse. The saved style: each follows the one before it instead.
    const chain = [
      'color.background',
      'color.surface',
      'color.surface-alt',
      'color.text',
      'color.muted',
      'color.brand-strong',
      'color.on-brand',
      'color.inverse',
      'color.on-inverse',
      'color.border',
      'color.error',
      'color.error-on-inverse'
    ];
    const b = run(
      fresh(),
      ...chain.slice(0, -1).map((id, i): EditOperation => ({ type: 'token.set', tokenId: id, value: { token: chain[i + 1] } }))
    );
    const overrides: PresetStyles['overrides'] = { [chain[0]]: '#123456' };
    const themeTokens: PresetStyles['themeTokens'] = { [chain[0]]: { group: 'color', label: chain[0] } };
    // Listed last to first, so each lets only the one before it in.
    for (let i = chain.length - 1; i > 0; i--) {
      overrides[chain[i]] = { token: chain[i - 1] };
      themeTokens[chain[i]] = { group: 'color', label: chain[i] };
    }
    const styles: PresetStyles = { overrides, themeTokens, custom: [] };
    expect(previewStylePreset(b, styles).skipped).toEqual([]);
    const after = apply(b, styles).state;
    for (let i = 1; i < chain.length; i++) expect(after.tokens.overrides[chain[i]]).toEqual({ token: chain[i - 1] });
  });

  it('lets two links in together when each alone loops and together they do not', () => {
    // Light: focus → accent → surface → brand → muted. Dark (brand and accent following their light links):
    // border → brand → muted → accent → surface.
    const b = run(
      fresh(),
      { type: 'token.set', tokenId: 'color.brand', value: { token: 'color.muted' } },
      { type: 'token.set', tokenId: 'color.accent', value: { token: 'color.surface' } },
      { type: 'token.set', tokenId: 'color.focus', value: { token: 'color.accent' } },
      { type: 'token.set', tokenId: 'color.surface', value: { token: 'color.brand' } },
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: 'color.brand', value: null, scheme: 'dark' },
      { type: 'token.set', tokenId: 'color.accent', value: null, scheme: 'dark' },
      { type: 'token.set', tokenId: 'color.border', value: { token: 'color.brand' }, scheme: 'dark' },
      { type: 'token.set', tokenId: 'color.muted', value: { token: 'color.accent' }, scheme: 'dark' }
    );
    const link = (id: string, to: string): PresetStyles => ({
      overrides: { [id]: { token: to } },
      themeTokens: { [id]: { group: 'color', label: id } },
      custom: []
    });
    // Brand → focus loops in the light palette, accent → border in the dark one.
    expect(previewStylePreset(b, link('color.brand', 'color.focus')).skipped).toHaveLength(1);
    expect(previewStylePreset(b, link('color.accent', 'color.border')).skipped).toHaveLength(1);
    const both: PresetStyles = {
      overrides: { 'color.brand': { token: 'color.focus' }, 'color.accent': { token: 'color.border' } },
      themeTokens: { 'color.brand': { group: 'color', label: 'Brand' }, 'color.accent': { group: 'color', label: 'Accent' } },
      custom: []
    };
    expect(previewStylePreset(b, both).skipped).toEqual([]);
    const after = apply(b, both).state;
    expect(after.tokens.overrides['color.brand']).toEqual({ token: 'color.focus' });
    expect(after.tokens.overrides['color.accent']).toEqual({ token: 'color.border' });

    // A link its own setter refuses anywhere, or one reading a colour this theme lacks, goes in with neither: the pair
    // still does.
    const more: PresetStyles = {
      overrides: {
        ...both.overrides,
        'space.button-secondary-edge': { token: 'space.md' },
        'color.text': { token: 'color.only-there' }
      },
      themeTokens: {
        ...both.themeTokens,
        'space.button-secondary-edge': { group: 'space', label: 'Edge' },
        'color.only-there': { group: 'color', label: 'Only there' }
      },
      custom: []
    };
    const plan = previewStylePreset(b, more);
    expect(plan.skipped.map((x) => x.id).sort()).toEqual(['color.text', 'space.button-secondary-edge']);
    const mixed = apply(b, more).state;
    expect(mixed.tokens.overrides['color.brand']).toEqual({ token: 'color.focus' });
    expect(mixed.tokens.overrides['space.button-secondary-edge']).toEqual(b.tokens.overrides['space.button-secondary-edge']);

    // A link that loops with the site's own goes in with neither, even when all of them together are refused.
    const looped = run(b, { type: 'token.set', tokenId: 'color.error-on-inverse', value: { token: 'color.error' } });
    const three: PresetStyles = {
      ...both,
      // First, so leaving out only the last one would not find the pair.
      overrides: { 'color.error': { token: 'color.error-on-inverse' }, ...both.overrides },
      themeTokens: { ...both.themeTokens, 'color.error': { group: 'color', label: 'Error' } }
    };
    expect(previewStylePreset(looped, three).skipped.map((x) => x.id)).toEqual(['color.error']);
    expect(apply(looped, three).state.tokens.overrides['color.accent']).toEqual({ token: 'color.border' });

    // Two such loops, each with a link of the site's own: the links on them are left out, and the pair goes in.
    const twice = run(looped, { type: 'token.set', tokenId: 'color.on-inverse', value: { token: 'color.inverse' } });
    const four: PresetStyles = {
      ...three,
      overrides: { ...three.overrides, 'color.inverse': { token: 'color.on-inverse' } },
      themeTokens: { ...three.themeTokens, 'color.inverse': { group: 'color', label: 'Inverse' } }
    };
    expect(
      previewStylePreset(twice, four)
        .skipped.map((x) => x.id)
        .sort()
    ).toEqual(['color.error', 'color.inverse']);
    const landed = apply(twice, four).state;
    expect(landed.tokens.overrides['color.brand']).toEqual({ token: 'color.focus' });
    expect(landed.tokens.overrides['color.accent']).toEqual({ token: 'color.border' });

    // A link to a colour this theme lacks would send the pair to it: it never joins them.
    const lacking: PresetStyles = {
      ...both,
      overrides: { 'color.border': { token: 'color.highlight' }, ...both.overrides },
      themeTokens: {
        ...both.themeTokens,
        'color.border': { group: 'color', label: 'Border' },
        'color.highlight': { group: 'color', label: 'Highlight' }
      }
    };
    expect(previewStylePreset(b, lacking).skipped.map((x) => x.id)).toEqual(['color.border']);

    // A dark link that loops through the pair is the one left out, not the pair's link on the same loop.
    const darkLoop = run(
      b,
      { type: 'token.set', tokenId: 'color.focus', value: { token: 'color.inverse' }, scheme: 'dark' },
      { type: 'token.set', tokenId: 'color.surface', value: { token: 'color.inverse' }, scheme: 'dark' }
    );
    const withDark: PresetStyles = { ...both, colorSchemeMode: 'system', darkOverrides: { 'color.inverse': { token: 'color.brand' } } };
    const darkPlan = previewStylePreset(darkLoop, withDark);
    expect(darkPlan.skipped.map((x) => `${x.scheme ?? 'light'}:${x.id}`)).toEqual(['dark:color.inverse']);
    // Past the joint pass's limit, links refused alone stay refused: the pair among many is left out with the rest.
    const crowd = (n: number) => {
      const styles: PresetStyles = { ...both, custom: [], colorSchemeMode: 'system', darkOverrides: {} };
      for (let i = 0; i < n; i++) {
        // Each dark link loops through its style's own light link.
        styles.custom.push({
          id: `color.custom-back-${i}`,
          label: `Back ${i}`,
          group: 'color',
          value: { token: `color.custom-loop-${i}` }
        });
        styles.custom.push({ id: `color.custom-loop-${i}`, label: `Loop ${i}`, group: 'color', value: '#111111' });
        styles.darkOverrides![`color.custom-loop-${i}`] = { token: `color.custom-back-${i}` };
      }
      return previewStylePreset(b, styles)
        .skipped.filter((x) => !x.scheme)
        .map((x) => x.id);
    };
    expect(crowd(22)).toEqual([]);
    expect(crowd(23).sort()).toEqual(['color.accent', 'color.brand']);
    const darkAfter = apply(darkLoop, withDark).state;
    expect(darkAfter.tokens.overrides['color.brand']).toEqual({ token: 'color.focus' });
    expect(darkAfter.tokens.overrides['color.accent']).toEqual({ token: 'color.border' });
  });

  it('brings a style with the same light colour but another dark one in beside the site’s own', () => {
    const a = run(
      fresh(),
      { type: 'token.create', group: 'color', label: 'Sea', value: '#0a7a8f' },
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: 'color.custom-sea', value: '#4fd1e4', scheme: 'dark' }
    );
    const b = run(
      fresh(),
      { type: 'token.create', group: 'color', label: 'Sea', value: '#0a7a8f' },
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: 'color.custom-sea', value: '#002233', scheme: 'dark' }
    );
    const plan = previewStylePreset(b, captureStylePreset(a));
    expect(plan.reused).toEqual([]);
    const after = apply(b, captureStylePreset(a)).state;
    expect(after.tokens.darkOverrides?.['color.custom-sea']).toBe('#002233');
    expect(after.tokens.darkOverrides?.['color.custom-sea-2']).toBe('#4fd1e4');
    // The same dark colour too is the same style.
    const same = run(b, { type: 'token.set', tokenId: 'color.custom-sea', value: '#4fd1e4', scheme: 'dark' });
    expect(previewStylePreset(same, captureStylePreset(a)).reused).toEqual([{ id: 'color.custom-sea', label: 'Sea' }]);
  });

  it('points a variable read with a fallback, or as VAR(), at a moved style', () => {
    const a = run(
      fresh(),
      { type: 'token.create', group: 'color', label: 'Line', value: '#0a7a8f' },
      { type: 'token.create', group: 'border', label: 'Rule', value: '1px solid var(--so-color-custom-line, #000)' },
      { type: 'token.create', group: 'border', label: 'Edge', value: '2px solid VAR(--so-color-custom-line)' }
    );
    const b = run(fresh(), { type: 'token.create', group: 'color', label: 'Line', value: '#ff0000' });
    const after = apply(b, captureStylePreset(a)).state;
    expect(custom(after, 'border.custom-rule')?.value).toBe('1px solid var(--so-color-custom-line-2, #000)');
    expect(custom(after, 'border.custom-edge')?.value).toBe('2px solid VAR(--so-color-custom-line-2)');
    const odd = run(a, { type: 'token.set', tokenId: 'border.custom-edge', value: '2px solid VaR( --so-color-custom-line , red)' });
    expect(custom(apply(b, captureStylePreset(odd)).state, 'border.custom-edge')?.value).toBe(
      '2px solid VaR( --so-color-custom-line-2 , red)'
    );
  });

  it('leaves out CSS that reads a style this theme lacks, has as another kind, or that was left out', () => {
    const styles: PresetStyles = {
      overrides: {},
      themeTokens: { 'color.highlight': { group: 'color', label: 'Highlight' }, 'space.md': { group: 'color', label: 'Medium' } },
      custom: [
        { id: 'border.custom-glow', label: 'Glow', group: 'border', value: '1px solid var(--so-color-highlight)' },
        { id: 'border.custom-odd', label: 'Odd', group: 'border', value: '1px solid var(--so-space-md)' }
      ]
    };
    const plan = previewStylePreset(fresh(), styles);
    expect(plan.added).toEqual([]);
    const why = Object.fromEntries(plan.skipped.map((x) => [x.id, x.reason]));
    expect(why['border.custom-glow']).toMatch(/uses "Highlight", which .* doesn't have/);
    expect(why['border.custom-odd']).toMatch(/different kind of style/);

    // A style reading one the project had no room for is left out with it.
    let full = fresh();
    full = run(
      full,
      ...Array.from({ length: 200 }, (_, i): EditOperation => ({
        type: 'token.create',
        group: 'space',
        label: `Step ${i}`,
        value: `${i}px`
      }))
    );
    const capped = previewStylePreset(full, {
      overrides: { 'shadow.sm': '0 1px 2px var(--so-color-custom-ink)' },
      themeTokens: { 'shadow.sm': { group: 'shadow', label: 'Small' } },
      custom: [{ id: 'color.custom-ink', label: 'Ink', group: 'color', value: '#111111' }]
    });
    expect(capped.skipped.map((x) => x.id).sort()).toEqual(['color.custom-ink', 'shadow.sm']);
    expect(capped.skipped.find((x) => x.id === 'shadow.sm')?.reason).toBe('It uses "Ink", which was left out.');
  });

  it('applies a text style whole, so what the saved one leaves out is cleared, not kept from the site', () => {
    const a = fresh();
    expect((effectiveTokens(a).find((t) => t.id === 'text.h1')!.value as Record<string, unknown>).transform).toBeUndefined();
    const saved = run(a, { type: 'token.set', tokenId: 'text.h1', value: { size: '41px' } });
    expect((saved.tokens.overrides['text.h1'] as unknown as Record<string, unknown>).transform).toBeUndefined();
    const b = run(fresh(), {
      type: 'token.set',
      tokenId: 'text.h1',
      value: { transform: 'uppercase', features: '"smcp" 1', variations: '"wdth" 90' }
    });
    expect((b.tokens.overrides['text.h1'] as unknown as Record<string, unknown>).variations).toBe('"wdth" 90');
    const after = apply(b, captureStylePreset(saved)).state;
    const got = after.tokens.overrides['text.h1'] as Record<string, unknown>;
    expect(got.size).toBe('41px');
    expect(got.transform ?? 'none').not.toBe('uppercase');
    expect(got.features).toBeUndefined();
    expect(got.variations).toBeUndefined();
  });

  it('keeps a metric given as a number, as token.set does', () => {
    const a = run(fresh(), { type: 'token.set', tokenId: 'text.h1', value: { lineHeight: 1.4, tracking: 0 } });
    const styles = roundTrip(captureStylePreset(a));
    expect(styles).not.toBeNull();
    expect((styles.overrides['text.h1'] as unknown as Record<string, unknown>).lineHeight).toBe(1.4);
    expect((styles.overrides['text.h1'] as unknown as Record<string, unknown>).tracking).toBe(0);
  });

  it('takes the author’s own style IDs only under their kind, as token.create and component imports name them', () => {
    const one = (id: string, group = 'container') =>
      readPresetStyles({ overrides: {}, themeTokens: {}, custom: [{ id, label: 'X', group, value: '4' }] });
    expect(one('grid.columns-phone')).toBeNull();
    expect(one('color.custom-x')).toBeNull();
    expect(one('container')).toBeNull();
    expect(one('container.custom-x')).not.toBeNull();
    expect(one('container.custom-x-2')).not.toBeNull();
    expect(one('color.accent-copy', 'color')).not.toBeNull();
    // A theme's own IDs as a pack can write them, one name long included.
    expect(
      readPresetStyles({ overrides: { brand: '#111111' }, themeTokens: { brand: { group: 'color', label: 'Brand' } }, custom: [] })
    ).not.toBeNull();
  });

  it('makes a first dark palette from the light colours a late link left, not the ones before it', () => {
    // One palette, with a dark colour a component import staged: Sea follows Brand. Brand following Sea loops through
    // it until the palette made for Brand breaks the loop, so Brand's link goes in after the palette is made.
    const b = run(fresh(), { type: 'token.create', group: 'color', label: 'Sea', value: '#0a7a8f' });
    b.tokens.darkOverrides = { 'color.custom-sea': { token: 'color.brand' } };
    b.tokens.darkPending = true;
    expect(() => run(b, { type: 'token.set', tokenId: 'color.brand', value: { token: 'color.custom-sea' } })).toThrow(/loop/);
    const styles: PresetStyles = {
      overrides: { 'color.brand': { token: 'color.custom-sea' } },
      themeTokens: { 'color.brand': { group: 'color', label: 'Brand' } },
      custom: [{ id: 'color.custom-sea', label: 'Sea', group: 'color', value: '#0a7a8f' }],
      colorSchemeMode: 'system',
      darkOverrides: {}
    };
    const after = apply(b, styles).state;
    expect(after.tokens.overrides['color.brand']).toEqual({ token: 'color.custom-sea' });
    expect(after.tokens.darkOverrides?.['color.custom-sea']).toEqual({ token: 'color.brand' });
    expect(after.tokens.darkOverrides?.['color.brand']).toEqual(madeDarkPalette(after)['color.brand']);
    const old = { ...b, tokens: { ...structuredClone(b.tokens), darkPending: undefined } } as ProjectState;
    expect(after.tokens.darkOverrides?.['color.brand']).not.toEqual(madeDarkPalette(old)['color.brand']);
  });

  it('remakes the whole first palette after a late link, adding and dropping colours, but never into a loop', () => {
    // Staged: dark Sea follows Focus. Focus following Sea, or Accent, loops through it until the palette is made.
    for (const [mode, to] of [
      ['system', 'color.custom-sea'],
      ['toggle', 'color.custom-sea'],
      ['system', 'color.accent']
    ] as const) {
      const b = run(
        fresh(),
        { type: 'token.create', group: 'color', label: 'Sea', value: '#0a7a8f' },
        { type: 'token.set', tokenId: 'color.accent', value: { token: 'color.custom-sea' } }
      );
      b.tokens.darkOverrides = { 'color.custom-sea': { token: 'color.focus' } };
      b.tokens.darkPending = true;
      const styles: PresetStyles = {
        overrides: { 'color.focus': { token: to } },
        themeTokens: { 'color.focus': { group: 'color', label: 'Focus' }, 'color.accent': { group: 'color', label: 'Accent' } },
        custom: [{ id: 'color.custom-sea', label: 'Sea', group: 'color', value: '#0a7a8f' }],
        colorSchemeMode: mode,
        darkOverrides: {}
      };
      const plan = previewStylePreset(b, styles);
      expect(plan.skipped, `${mode} ${to}`).toEqual([]);
      const after = apply(b, styles).state;
      expect(after.tokens.overrides['color.focus']).toEqual({ token: to });
      const made = madeDarkPalette(after);
      const dark = after.tokens.darkOverrides ?? {};
      for (const id of new Set([...Object.keys(made), ...Object.keys(dark)])) {
        if (id === 'color.custom-sea') continue;
        // Each made colour is the palette made now: Focus following Accent has none of its own.
        expect(dark[id], `${mode} ${to} ${id}`).toEqual(made[id]);
      }
    }
  });

  it('brings in, rather than reuses, a style whose dark link points at one of its own that moved', () => {
    // Sea's dark colour follows Ink in both, but the Inks differ, so the saved Sea is not the site's.
    const sea = (ink: string) =>
      run(
        fresh(),
        { type: 'token.create', group: 'color', label: 'Sea', value: '#0a7a8f' },
        { type: 'token.create', group: 'color', label: 'Ink', value: ink },
        { type: 'token.setColorScheme', mode: 'system' },
        { type: 'token.set', tokenId: 'color.custom-sea', value: { token: 'color.custom-ink' }, scheme: 'dark' }
      );
    const b = sea('#222222');
    const after = apply(b, captureStylePreset(sea('#111111'))).state;
    expect(after.tokens.darkOverrides?.['color.custom-sea']).toEqual({ token: 'color.custom-ink' });
    expect(after.tokens.darkOverrides?.['color.custom-sea-2']).toEqual({ token: 'color.custom-ink-2' });
    expect(custom(after, 'color.custom-ink-2')?.value).toBe('#111111');
  });

  it('reuses on a second apply styles that follow a theme style, or read each other across the palettes', () => {
    // Badge → Sea → the theme's Brand; Pen follows Ink in the light palette and Ink follows Pen in the dark one.
    const a = run(
      fresh(),
      { type: 'token.create', group: 'color', label: 'Sea', value: { token: 'color.brand' } },
      { type: 'token.create', group: 'color', label: 'Badge', value: { token: 'color.custom-sea' } },
      { type: 'token.create', group: 'color', label: 'Ink', value: '#111111' },
      { type: 'token.create', group: 'color', label: 'Pen', value: { token: 'color.custom-ink' } },
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: 'color.custom-pen', value: '#eeeeee', scheme: 'dark' },
      { type: 'token.set', tokenId: 'color.custom-ink', value: { token: 'color.custom-pen' }, scheme: 'dark' }
    );
    const styles = captureStylePreset(a);
    const once = apply(fresh(), styles).state;
    const plan = previewStylePreset(once, styles);
    expect(plan.added).toEqual([]);
    expect(plan.reused.map((r) => r.id).sort()).toEqual(['color.custom-badge', 'color.custom-ink', 'color.custom-pen', 'color.custom-sea']);
    expect(plan.changed).toBe(false);
  });

  it('keeps a variable reading one text style’s metric when another is named like it', () => {
    // `text.caption-size` writes only its metrics, so `--so-text-caption-size` is Caption's size and nothing else.
    const styles: PresetStyles = {
      overrides: {},
      themeTokens: {},
      custom: [
        {
          id: 'text.caption',
          label: 'Caption',
          group: 'text',
          value: { family: 'system-ui', size: '18px', lineHeight: '1.4', weight: 400, tracking: '0' }
        },
        {
          id: 'text.caption-size',
          label: 'Caption size',
          group: 'text',
          value: { family: 'system-ui', size: '12px', lineHeight: 'var(--so-text-caption-size, 1rem)', weight: 400, tracking: '0' }
        }
      ]
    };
    const after = apply(fresh(), styles).state;
    expect((custom(after, 'text.caption-size')!.value as Record<string, unknown>).lineHeight).toBe('var(--so-text-caption-size, 1rem)');
  });

  it('does not take a style as the site’s own when it reads a theme style this theme lacks', () => {
    // The site has its own colour under the ID of a theme colour the saved style's theme had.
    const b = fresh();
    b.tokens.custom.push(
      { id: 'color.highlight', label: 'Highlight', group: 'color', value: '#ff0000' },
      { id: 'color.custom-badge', label: 'Badge', group: 'color', value: { token: 'color.highlight' } }
    );
    const styles: PresetStyles = {
      overrides: {},
      themeTokens: { 'color.highlight': { group: 'color', label: 'Highlight' } },
      custom: [{ id: 'color.custom-badge', label: 'Badge', group: 'color', value: { token: 'color.highlight' } }]
    };
    const plan = previewStylePreset(b, styles);
    expect(plan.reused).toEqual([]);
    expect(plan.skipped.map((x) => x.id)).toEqual(['color.custom-badge']);
    expect(plan.skipped[0].reason).toMatch(/uses "Highlight", which .* doesn't have/);
  });

  it('leaves out, rather than copies, a style whose dark colour reads a theme style this theme lacks', () => {
    // The site's Badge, and Brand following it, stay as they are: a copy would take Brand's link.
    const b = fresh();
    b.tokens.custom.push(
      { id: 'color.highlight', label: 'Highlight', group: 'color', value: '#ff0000' },
      { id: 'color.custom-badge', label: 'Badge', group: 'color', value: '#2468ac' }
    );
    const before = structuredClone(b.tokens);
    const styles: PresetStyles = {
      overrides: { 'color.brand': { token: 'color.custom-badge' } },
      themeTokens: { 'color.brand': { group: 'color', label: 'Brand' }, 'color.highlight': { group: 'color', label: 'Highlight' } },
      custom: [{ id: 'color.custom-badge', label: 'Badge', group: 'color', value: '#2468ac' }],
      colorSchemeMode: 'system',
      darkOverrides: { 'color.custom-badge': { token: 'color.highlight' } }
    };
    const plan = previewStylePreset(b, styles);
    expect(plan.added).toEqual([]);
    const why = Object.fromEntries(plan.skipped.map((x) => [`${x.scheme ?? 'light'}:${x.id}`, x.reason]));
    expect(why['light:color.custom-badge']).toMatch(/uses "Highlight", which .* doesn't have/);
    expect(why['dark:color.custom-badge']).toBe('"Badge" was left out.');
    expect(why['light:color.brand']).toBe('It uses "Badge", which was left out.');
    const after = apply(b, styles).state;
    expect(after.tokens.custom).toEqual(before.custom);
    expect(after.tokens.overrides['color.brand']).toBeUndefined();
    expect(after.tokens.darkOverrides?.['color.custom-badge']).toBeUndefined();

    // Left out for its light colour, its own dark colour (not a link) is not written over the site's Badge either.
    const dark = run(
      b,
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: 'color.custom-badge', value: '#654321', scheme: 'dark' }
    );
    const lightMisfit: PresetStyles = {
      ...styles,
      custom: [{ id: 'color.custom-badge', label: 'Badge', group: 'color', value: { token: 'color.highlight' } }],
      darkOverrides: { 'color.custom-badge': '#123456' }
    };
    expect(apply(dark, lightMisfit).state.tokens.darkOverrides?.['color.custom-badge']).toBe('#654321');
  });

  it('names a style found under its own ID as the site calls it now, with the saved name beside it (#5913)', () => {
    const styles = captureStylePreset(run(fresh(), { type: 'token.create', group: 'color', label: 'Action', value: '#cb3454' }));
    const once = apply(fresh(), styles).state;
    const renamed = run(once, { type: 'token.rename', tokenId: 'color.custom-action', label: 'Brand pink' });
    const plan = previewStylePreset(renamed, styles);
    expect(plan.changed).toBe(false);
    expect(plan.reused).toEqual([{ id: 'color.custom-action', label: 'Brand pink', savedLabel: 'Action' }]);
    expect(reusedNote(plan.reused, 'the saved style')).toBe('Already here: “Brand pink” (“Action” in the saved style).');
    // Only the case or the spaces differing is the same name.
    const recased = run(once, { type: 'token.rename', tokenId: 'color.custom-action', label: 'action' });
    expect(previewStylePreset(recased, styles).reused).toEqual([{ id: 'color.custom-action', label: 'action' }]);
  });

  it('reuses, on a second apply, a moved text style that reads its own metrics', () => {
    const caption = (size: string) =>
      run(fresh(), {
        type: 'token.create',
        group: 'text',
        label: 'Caption',
        value: { family: 'system-ui', size, weight: 400, tracking: '0', lineHeight: 'var(--so-text-custom-caption-size, 1em)' }
      });
    const styles = captureStylePreset(caption('14px'));
    const once = apply(caption('18px'), styles).state;
    const second = custom(once, 'text.custom-caption-2')?.value as Record<string, unknown>;
    expect(second.lineHeight).toBe('var(--so-text-custom-caption-2-size, 1em)');
    const plan = previewStylePreset(once, styles);
    expect(plan.reused).toEqual([{ id: 'text.custom-caption-2', label: 'Caption 2', savedLabel: 'Caption' }]);
    expect(plan.changed).toBe(false);
  });

  it('keeps a toggle palette and font loading when it saves', () => {
    const s = run(projectA(), { type: 'token.setColorScheme', mode: 'toggle' });
    s.tokens.fontDisplay = { 'brand sans': 'optional' };
    const styles = captureStylePreset(s);
    expect(styles.colorSchemeMode).toBe('toggle');
    expect(styles.fontDisplay).toEqual({ 'brand sans': 'optional' });
    expect(roundTrip(styles).fontDisplay).toEqual({ 'brand sans': 'optional' });
    expect(readPresetStyles({ ...styles, fontDisplay: { 'Brand Sans': 'sometimes' } })).toBeNull();
    // The theme styles its own styles read by variable are kept by kind and name, for a site on another theme to check.
    const reads = run(fresh(), { type: 'token.create', group: 'border', label: 'Rule', value: '1px solid var(--so-color-brand)' });
    expect(captureStylePreset(reads).themeTokens['color.brand']).toEqual({ group: 'color', label: expect.any(String) });
  });

  it('leaves a dark-palette site’s palettes as they are for saved styles from a site with one', () => {
    const b = run(fresh(), { type: 'token.setColorScheme', mode: 'toggle' });
    const after = apply(b, { overrides: { 'color.brand': '#222222' }, themeTokens: {}, custom: [] }).state;
    expect(after.tokens.colorSchemeMode).toBe('toggle');
    expect(after.tokens.darkOverrides).toEqual(b.tokens.darkOverrides);
  });

  it('adds no more of the author’s own styles than a project can have', () => {
    let b = fresh();
    b = run(
      b,
      ...Array.from({ length: 199 }, (_, i): EditOperation => ({
        type: 'token.create',
        group: 'space',
        label: `Step ${i}`,
        value: `${i}px`
      }))
    );
    const styles: PresetStyles = {
      overrides: {},
      themeTokens: {},
      custom: [
        { id: 'color.custom-one', label: 'One', group: 'color', value: '#111111' },
        { id: 'color.custom-two', label: 'Two', group: 'color', value: '#222222' }
      ]
    };
    const plan = previewStylePreset(b, styles);
    expect(plan.added.map((a) => a.id)).toEqual(['color.custom-one']);
    expect(plan.skipped).toEqual([
      { id: 'color.custom-two', label: 'Two', reason: 'A project can have at most 200 of your own site styles.' }
    ]);
  });

  it('refuses damaged styles as an operation, changing nothing', () => {
    const b = fresh();
    expect(() => applyOperations(b, [{ type: 'token.applyPreset', styles: { overrides: 'x' } }])).toThrow(/damaged/);
    // Run on the state itself (as the operation's draft is), an entry refused is undone.
    const s = structuredClone(b);
    applyStylePreset(s, { overrides: { 'color.brand': 'not a colour' }, themeTokens: {}, custom: [] });
    expect(s.tokens).toEqual(b.tokens);
  });
});

describe('the review’s colors (#5914)', () => {
  it('pairs each color it changes or adds with its main and dark values, and says the site ends with a dark palette', () => {
    const plan = previewStylePreset(fresh('Harbour'), roundTrip(captureStylePreset(projectA())));
    expect(plan.darkPalette).toBe(true);
    expect(new Set(plan.colors.map((c) => c.id)).size).toBe(plan.colors.length);
    expect(plan.colors.find((c) => c.id === 'color.custom-sea')).toMatchObject({
      added: true,
      main: { before: null, after: '#0a7a8f' },
      dark: { before: null, after: '#4fd1e4', given: true }
    });
    const brand = plan.colors.find((c) => c.id === 'color.brand')!;
    expect(brand.added).toBe(false);
    expect(brand.main.after).toBe('#0a7a8f');
    expect(brand.main.before).not.toBe('#0a7a8f');
  });

  it('lists a color it sets with no dark value of its own when it brings dark ones, however little it changes', () => {
    const b = fresh();
    const accent = value(b, 'color.accent');
    const styles: PresetStyles = {
      overrides: { 'color.brand': '#123456', 'color.accent': accent! },
      themeTokens: { 'color.brand': { group: 'color', label: 'Brand' }, 'color.accent': { group: 'color', label: 'Accent' } },
      custom: [],
      darkOverrides: { 'color.brand': '#abcdef' },
      colorSchemeMode: 'system'
    };
    const plan = previewStylePreset(b, styles);
    const row = plan.colors.find((c) => c.id === 'color.accent')!;
    expect(row).toMatchObject({ added: false, dark: { given: false } });
    expect(row.main.before).toEqual(row.main.after);
    expect(plan.colors.find((c) => c.id === 'color.brand')?.dark).toMatchObject({ after: '#abcdef', given: true });
    // Bringing no dark colors, an unchanged color is no row, and the site keeps its one palette.
    const light = previewStylePreset(b, { ...styles, darkOverrides: undefined, colorSchemeMode: undefined });
    expect(light.colors.map((c) => c.id)).toEqual(['color.brand']);
    expect(light.darkPalette).toBe(false);
  });
});

describe('applying saved styles in an open project', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('is one History step that one Undo takes back whole', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'saved-styles-'));
    dirs.push(dir);
    const s = await ProjectSession.create(
      dir,
      run(fresh('Harbour'), { type: 'token.create', group: 'color', label: 'Sea', value: '#ff0000' })
    );
    try {
      const before = structuredClone(s.state.tokens);
      const styles = captureStylePreset(projectA());
      const r = await s.apply(
        { operations: [{ type: 'token.applyPreset', styles }], expectedRevision: s.revision },
        { label: 'Apply the Coast styles' }
      );
      expect(r.ok).toBe(true);
      expect(custom(s.state, 'color.custom-sea-2')).toBeDefined();
      expect(value(s.state, 'color.brand')).toEqual({ token: 'color.custom-sea-2' });
      expect((await s.undo()).ok).toBe(true);
      expect(s.state.tokens).toEqual(before);
      expect((await s.redo()).ok).toBe(true);
      expect(custom(s.state, 'color.custom-sea-2')).toBeDefined();
      // A review of an older revision is refused, so what was reviewed is what lands.
      const stale = await s.apply(
        { operations: [{ type: 'token.applyPreset', styles }], expectedRevision: s.revision - 1 },
        { label: 'x' }
      );
      expect(stale.ok).toBe(false);
    } finally {
      await s.close();
    }
  });
});

describe('the review in the project worker', () => {
  it('answers what applying would do to the worker’s copy, as the editor would work it out, and leaves the copy as it was', () => {
    const b = frozen(run(fresh(), { type: 'token.create', group: 'color', label: 'Sea', value: '#ff0000' }));
    const styles = captureStylePreset(projectA());
    const tasks: Array<() => void> = [];
    const posted: FromWorker[] = [];
    const mirror = createMirror([styleAnswer], {
      post: (m) => void posted.push(structuredClone(m)),
      install: () => undefined,
      later: (fn) => void tasks.push(fn),
      now: () => 0
    });
    const stamp: Stamp = { opening: 'w1', seq: 1, revision: 1, packs: packsGeneration() };
    mirror.receive(structuredClone({ kind: 'seed', stamp, state: b, packs: [] } satisfies ToWorker));
    mirror.receive(structuredClone({ kind: 'query', id: 1, stamp, query: reviewStylePreset.id, input: { styles } } satisfies ToWorker));
    while (tasks.length) tasks.shift()!();
    const answer = posted.find((m) => m.kind === 'answer');
    expect(answer && answer.kind === 'answer' && answer.value).toEqual(structuredClone(previewStylePreset(b, styles)));
    expect((answer as { value: { added: { id: string }[] } }).value.added.map((a) => a.id)).toContain('color.custom-sea-2');
    // A second question of the same copy sees it unchanged.
    mirror.receive(structuredClone({ kind: 'query', id: 2, stamp, query: reviewStylePreset.id, input: { styles } } satisfies ToWorker));
    while (tasks.length) tasks.shift()!();
    const again = posted.find((m) => m.kind === 'answer' && m.id === 2);
    expect(again && again.kind === 'answer' && again.value).toEqual(answer && answer.kind === 'answer' && answer.value);
  });
});
