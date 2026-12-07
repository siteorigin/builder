/**
 * Component Studio opened from a placement on a page (#4533): the surroundings taken from the page (the custom
 * properties and type the element around the placement hands down, and the surface behind it) go with every preview
 * the studio asks for while the canvas shows the palette they were taken in and the author has not chosen the site's
 * own surface; they are checked wherever they are read, kept beside the preview in the dev cache, and set on the
 * preview's page through the CSSOM. Never in the project.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import {
  PREVIEW_SURROUND,
  SURROUND_MAX_CHARS,
  SURROUND_MAX_VARS,
  SURROUND_SURFACE,
  SURROUND_TEXT,
  previewSurround,
  type PreviewSurround
} from '@shared/component-preview';
import {
  NEW_STUDIO,
  capturingSurround,
  studioBoard,
  studioSpec,
  studioSurround,
  surroundAnswer,
  takenSurround,
  type StudioPalette,
  type StudioView
} from '@shared/studio';
import { generateComponentPreview } from '@generator/preview';
import { devPlugin, previewEntry } from '@runtime/dev-plugin';
import { previewSpec, writeComponentPreview } from '../../src/main/runtime/component-preview';
import { servicesGrid } from './fixtures/component-studio-designs';
import { splitHero } from './fixtures/definition-tools-designs';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-surround-'));
  dirs.push(d);
  return d;
};

/** What a dark band around a placement gives it. */
const BAND: PreviewSurround = {
  vars: { '--so-color-text': '#fff', '--so-color-background': '#102040', '--so-gap': 'initial' },
  text: { color: 'rgb(255, 255, 255)', 'font-family': 'Georgia, serif', 'line-height': '1.5' },
  surface: { 'background-color': 'rgb(16, 32, 64)', 'background-image': 'none' }
};
const LIGHT: StudioPalette = { choice: 'system', scheme: 'light' };
const taken = (view: Partial<StudioView> = {}): StudioView => ({
  ...NEW_STUDIO,
  surround: { label: 'Home', palette: LIGHT, styles: BAND },
  ...view
});

/** The services grid with a Tone axis of three options, for the board. */
function toned(): ComponentDefinition {
  const def = servicesGrid();
  return {
    ...def,
    variantAxes: { tone: { label: 'Tone', default: 'a', options: { a: { label: 'A' }, b: { label: 'B' }, c: { label: 'C' } } } }
  };
}

describe('Component Studio: surroundings taken from a page (#4533)', () => {
  it('asks every preview for them while the canvas shows the palette they were taken in, and none while it does not', () => {
    const def = toned();
    const view = taken({ sample: 'long' });
    expect(studioSurround(view, LIGHT)).toEqual(BAND);
    expect(studioSpec(def, view, undefined, undefined, LIGHT).surround).toEqual(BAND);
    // Everything else the studio shows goes with them unchanged.
    const { surround, ...rest } = studioSpec(def, view, undefined, undefined, LIGHT);
    expect(surround).toBeDefined();
    expect(rest).toStrictEqual(studioSpec(def, { ...view, surround: undefined }));
    // The toolbar's Light or Dark chosen since, or this computer's setting changed under System: the site's own surface.
    for (const other of [
      { choice: 'light', scheme: 'light' },
      { choice: 'dark', scheme: 'dark' },
      { choice: 'system', scheme: 'dark' }
    ] as StudioPalette[]) {
      expect(studioSurround(view, other)).toBeUndefined();
      expect(studioSpec(def, view, undefined, undefined, other)).not.toHaveProperty('surround');
    }
    // Back in that palette, they show again.
    expect(studioSpec(def, view, undefined, undefined, { ...LIGHT }).surround).toEqual(BAND);
  });

  it('gives way to the site’s own surface when the author chooses it, and while the page is still being asked', () => {
    const def = toned();
    expect(studioSpec(def, taken({ surface: 'site' }), undefined, undefined, LIGHT)).not.toHaveProperty('surround');
    const asking: StudioView = { ...NEW_STUDIO, surround: { capturing: true } };
    expect(capturingSurround(asking)).toBe(true);
    expect(takenSurround(asking)).toBeNull();
    expect(studioSurround(asking, LIGHT)).toBeUndefined();
    // Opened from anywhere else: no surroundings at all, the request exactly as before.
    expect(capturingSurround(NEW_STUDIO)).toBe(false);
    expect(studioSpec(def, NEW_STUDIO, undefined, undefined, LIGHT)).toStrictEqual(studioSpec(def, NEW_STUDIO));
    expect(studioSpec(def, NEW_STUDIO)).not.toHaveProperty('surround');
  });

  it('keeps the page’s answer in the palette it was asked in, and none once the canvas has changed palette since', () => {
    expect(surroundAnswer({ ...BAND, text: { ...BAND.text, display: 'none' } }, 'Home', LIGHT, { ...LIGHT })).toEqual({
      label: 'Home',
      palette: LIGHT,
      styles: BAND
    });
    // The page measured the other palette's colours: kept, they would show as this one's.
    expect(surroundAnswer(BAND, 'Home', LIGHT, { choice: 'dark', scheme: 'dark' })).toBeNull();
    expect(surroundAnswer(BAND, 'Home', LIGHT, { choice: 'system', scheme: 'dark' })).toBeNull();
    // Nothing measured (the page left, the placement gone): nothing kept.
    expect(surroundAnswer(null, 'Home', LIGHT, LIGHT)).toBeNull();
    expect(surroundAnswer({ text: { display: 'none' } }, 'Home', LIGHT, LIGHT)).toBeNull();
  });

  it('shows every frame of the board in them, as the studio’s own preview', () => {
    const def = toned();
    const view = taken({ board: 'tone' });
    const board = studioBoard(def, view, undefined, undefined, LIGHT)!;
    expect(board.frames).toHaveLength(3);
    for (const f of board.frames) expect(f.spec.surround).toEqual(BAND);
    const dark = studioBoard(def, view, undefined, undefined, { choice: 'dark', scheme: 'dark' })!;
    for (const f of dark.frames) expect(f.spec).not.toHaveProperty('surround');
  });

  it('keeps only custom properties with plain names and the properties the preview sets, as text, within bounds', () => {
    expect(previewSurround(BAND)).toEqual(BAND);
    for (const nothing of [undefined, null, 'x', [], {}, { vars: [] }, { vars: { color: 'red' } }, { text: { margin: '0' } }])
      expect(previewSurround(nothing)).toBeUndefined();
    const kept = previewSurround({
      vars: {
        '--ok': '1px',
        'not-custom': 'x',
        '--a b': 'x',
        '--num': 3,
        '--ctl': 'a\nb',
        '--long': 'x'.repeat(9000),
        '--url': 'url("a.png")'
      },
      text: { color: 'red', position: 'fixed', 'font-size': '18px', 'line-height': 2 },
      surface: { 'background-color': '#fff', background: 'red', 'background-image': 'linear-gradient(red, blue)' },
      extra: { anything: true }
    });
    expect(kept).toEqual({
      vars: { '--ok': '1px', '--url': 'url("a.png")' },
      text: { color: 'red', 'font-size': '18px' },
      surface: { 'background-color': '#fff', 'background-image': 'linear-gradient(red, blue)' }
    });
    // Only inherited type and the background longhands: nothing that moves or sizes the preview.
    expect(SURROUND_TEXT).not.toContain('display');
    expect(SURROUND_SURFACE.every((p) => p.startsWith('background-'))).toBe(true);
    // A long list of custom properties is cut at the count and the budget, never crowding out the surface or type.
    const many = Object.fromEntries(Array.from({ length: SURROUND_MAX_VARS + 50 }, (_, i) => [`--v${i}`, 'v']));
    expect(Object.keys(previewSurround({ vars: many })!.vars!)).toHaveLength(SURROUND_MAX_VARS);
    const heavy = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`--h${i}`, 'x'.repeat(7000)]));
    const cut = previewSurround({ vars: heavy, ...BAND })!;
    expect(cut.surface).toEqual(BAND.surface);
    expect(cut.text).toEqual(BAND.text);
    expect(JSON.stringify(cut.vars).length).toBeLessThanOrEqual(SURROUND_MAX_CHARS + 2000);
  });

  it('is checked on its way to the preview, and never refuses the request it comes with', () => {
    expect(previewSpec({ definitionId: 'c1', surround: BAND })).toEqual({ definitionId: 'c1', surround: BAND });
    expect(previewSpec({ definitionId: 'c1', surround: { text: { position: 'fixed' } } })).toEqual({ definitionId: 'c1' });
    expect(previewSpec({ definitionId: 'c1', surround: 'dark' })).toEqual({ definitionId: 'c1' });
    // Surroundings past the request's own size are trimmed, not refused with it.
    const heavy = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`--h${i}`, 'x'.repeat(7900)]));
    const spec = previewSpec({ definitionId: 'c1', surround: { vars: heavy } });
    expect(spec?.definitionId).toBe('c1');
    expect(Object.keys(spec?.surround?.vars ?? {}).length).toBeLessThan(60);
    // A request too big on its own is still refused.
    expect(previewSpec({ definitionId: 'c1', props: { big: 'x'.repeat(300_000) }, surround: BAND })).toBeNull();
  });

  it('is kept beside the preview, and the preview’s page sets it: the surface on the body, the rest on its main', async () => {
    const state = structuredClone(createStarterState('business', 'Surround', false)) as ProjectState;
    const def = splitHero();
    def.owner = 'project';
    state.components[def.id] = def;
    const made = generateComponentPreview(state, { definitionId: def.id, surround: { ...BAND, text: { ...BAND.text, position: 'x' } } });
    if ('error' in made) throw new Error(made.error);
    expect(JSON.parse(made.files.get(PREVIEW_SURROUND)!)).toEqual(BAND);
    const plain = generateComponentPreview(state, { definitionId: def.id });
    if ('error' in plain) throw new Error(plain.error);
    expect(plain.files.has(PREVIEW_SURROUND)).toBe(false);

    const dir = tempDir();
    const plugin = devPlugin(dir);
    const { key } = await writeComponentPreview(dir, made.files);
    const entry = plugin.load(`\0virtual:siteorigin-component-preview/${key}.js`) as string;
    expect(entry).toContain(`const surround = ${JSON.stringify(BAND)};`);
    // The surface goes on before the component mounts; what the element around it hands down, as it mounts.
    const at = (s: string) => entry.indexOf(s);
    expect(at('setAll(document.body, surround.surface);')).toBeGreaterThan(0);
    expect(at('setAll(document.body, surround.surface);')).toBeLessThan(at('mount(Preview'));
    expect(at('setAll(main, surround.vars);')).toBeGreaterThan(at('mount(Preview'));
    expect(at('setAll(main, surround.text);')).toBeLessThan(at('flushSync();'));
    // Each value through the CSSOM, never into a stylesheet's text.
    expect(entry).toContain('el.style.setProperty(name, value)');

    // Without surroundings, the entry is as it always was.
    const { key: bare } = await writeComponentPreview(dir, plain.files);
    const url = (rel: string) => `/.siteorigin/cache/dev/isolated/${bare}/${rel}`;
    expect(plugin.load(`\0virtual:siteorigin-component-preview/${bare}.js`)).toBe(previewEntry(bare, url));
    expect(previewEntry(bare, url)).not.toContain('surround');

    // A sidecar edited by hand is checked again: what is left of it, or nothing.
    const { key: edited } = await writeComponentPreview(
      dir,
      new Map([...plain.files, [PREVIEW_SURROUND, JSON.stringify({ text: { color: 'red', display: 'none' } })]])
    );
    expect(plugin.load(`\0virtual:siteorigin-component-preview/${edited}.js`)).toContain(
      `const surround = ${JSON.stringify({ text: { color: 'red' } })};`
    );
    const { key: broken } = await writeComponentPreview(dir, new Map([...plain.files, [PREVIEW_SURROUND, '{not json']]));
    expect(plugin.load(`\0virtual:siteorigin-component-preview/${broken}.js`)).not.toContain('surround');
    writeFileSync(join(dir, '.siteorigin', 'cache', 'dev', 'isolated', broken, PREVIEW_SURROUND), JSON.stringify(BAND));
    expect(plugin.load(`\0virtual:siteorigin-component-preview/${broken}.js`)).toContain('const surround');
  });
});
