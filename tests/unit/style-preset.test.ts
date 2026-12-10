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
import { applyStylePreset, captureStylePreset, previewStylePreset } from '@engine/style-preset';
import { presetIsEmpty, readPresetStyles, readSavedStyle, type PresetStyles } from '@shared/style-preset';
import { ProjectSession } from '../../src/main/project/session';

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
    expect(again.reused.map((r) => r.id).sort()).toEqual(['color.custom-badge', 'color.custom-sea-2']);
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
    const b = run(
      fresh(),
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: 'color.accent', value: { token: 'color.brand' }, scheme: 'dark' }
    );
    const styles: PresetStyles = {
      overrides: { 'color.brand': { token: 'color.accent' } },
      themeTokens: { 'color.brand': { group: 'color', label: 'Brand' }, 'color.accent': { group: 'color', label: 'Accent' } },
      custom: [],
      colorSchemeMode: 'system',
      darkOverrides: { 'color.accent': '#8ab4f8' }
    };
    const plan = previewStylePreset(b, styles);
    expect(plan.skipped).toEqual([]);
    const after = apply(b, styles).state;
    expect(after.tokens.overrides['color.brand']).toEqual({ token: 'color.accent' });
    expect(after.tokens.darkOverrides?.['color.accent']).toBe('#8ab4f8');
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
