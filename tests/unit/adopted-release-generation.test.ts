/**
 * A project is generated from the theme release it adopted (#5351), whatever newer release of that theme is installed:
 * its base stylesheet, the token defaults it hasn't overridden, its fonts, its motion defaults and contrast pairs, and
 * the components placed later. The release a newer one replaces is kept beside it (#5350). Installing the newer release
 * changes nothing in an existing project's output until the project takes it; a project made after the install uses it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { builtinFont, builtinFontStack } from '@catalogue/builtin-fonts';
import { installedFonts } from '@catalogue/fonts';
import { listThemes, registerPacks, type ThemePack } from '@catalogue/index';
import { effectiveMotion } from '@catalogue/motion';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { paletteContrastDiagnostics } from '@pipeline/accessibility';
import { effectiveTokens } from '@engine/effective-tokens';
import { themeUpdates } from '@engine/theme-updates';
import { generateProject, packFileCopies } from '@generator/index';
import { themeCss } from '@generator/element-defaults';
import { loadPackDir } from '../../src/main/packs/loader';
import { trustPackKeyForTests } from '../../src/main/packs/signing';
import { TEST_KEY_ID, TEST_KEYS, writeSignedRelease } from './fixtures/installed-release';
import { restorePacks } from './fixtures/packs';

const roots: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-adopted-generation-'));
  roots.push(dir);
  return dir;
};
afterAll(async () => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  await restorePacks();
});

/** What 1.1.0's base stylesheet adds, and what its code sections carry. */
const NEWER_CSS = '\n/* studio 1.1.0 */\nbody { letter-spacing: 0.01em; }\n';
const NEWER_CODE = '\n<!-- studio 1.1.0 -->\n';
/** The token whose default 1.1.0 changes, which no starter overrides. */
const TOKEN = 'color.accent';
const NEWER_ACCENT = '#123456';

/** The release in `dir`, loaded as the app loads an installed one, with the test's key trusted while it loads. */
async function load(dir: string): Promise<ThemePack> {
  const untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
  try {
    return (await loadPackDir(dir, { dir: join(dir, '..'), source: 'user' }, new Set())).pack;
  } finally {
    untrust();
  }
}

/** Studio 1.0.0, on Foundation's design data with Lora as its body font and no motion defaults. */
async function releaseN(): Promise<ThemePack> {
  const { dir } = writeSignedRelease(tmp(), 'studio', '1.0.0', undefined, (base) => ({
    tokens: base.tokens.map((t) => (t.id === 'font.body' ? { ...t, value: builtinFontStack('Lora') } : t))
  }));
  return load(dir);
}

/**
 * Studio 1.1.0: another base stylesheet, accent default, body font, motion default and button contrast pair, and code
 * sections of its own.
 */
async function releaseNext(): Promise<ThemePack> {
  const { dir } = writeSignedRelease(
    tmp(),
    'studio',
    '1.1.0',
    (c) => (c.kind === 'code' && c.source ? { ...c, source: `${c.source}${NEWER_CODE}` } : c),
    (base) => ({
      baseCss: `${base.baseCss ?? ''}${NEWER_CSS}`,
      tokens: base.tokens.map((t) =>
        t.id === TOKEN ? { ...t, value: NEWER_ACCENT } : t.id === 'font.body' ? { ...t, value: builtinFontStack('Inter') } : t
      ),
      fonts: [builtinFont('Inter')],
      defaults: { motion: { entrance: 'fade', speed: 'brisk' } },
      contrastPairs: [
        ...(base.contrastPairs ?? []),
        { ...base.contrastPairs![0], id: 'accent-on-bg', use: 'Accent text', fg: TOKEN, bg: 'color.background' }
      ]
    })
  );
  return load(dir);
}

/** Run `fn` with `packs` loaded under their IDs and `kept` kept beside them, and the committed releases alone again after. */
async function withReleases<T>(packs: ThemePack[], kept: ThemePack[], fn: () => T): Promise<T> {
  registerPacks(packs, kept);
  try {
    return fn();
  } finally {
    await restorePacks();
  }
}

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
/** A business site on Studio, as the app makes one with it installed (theme.apply pins its release). */
const site = () => run(createStarterState('business', 'Harbour', false), { type: 'theme.apply', themeId: 'studio' });

/** Everything the site's styling reads from its theme release, as the website and the editor's checks read it. */
function styling(state: ProjectState) {
  const files = generateProject(state);
  return {
    files: Object.fromEntries([...files].sort(([a], [b]) => (a < b ? -1 : 1))),
    themeCss: themeCss(state),
    tokens: effectiveTokens(state),
    fonts: installedFonts(state).map((f) => f.family),
    motion: effectiveMotion(state),
    contrast: paletteContrastDiagnostics(state)
  };
}

/** A code section of the theme the project hasn't placed. */
const unplaced = (state: ProjectState, pack: ThemePack) =>
  pack.components.find((c) => c.kind === 'code' && c.source && !state.components[c.id] && !c.dependencies?.length)!;

describe('a project on a theme release once a newer one installs beside it (#5351)', () => {
  it('generates the same site, and places later components from the release it adopted', async () => {
    const studio = await releaseN();
    const others = listThemes();
    const { state, before } = await withReleases([...others, studio], [], () => {
      const s = site();
      expect(s.themeLock.theme).toMatchObject({ id: 'studio', version: '1.0.0', digest: studio.digest });
      expect(s.tokens.overrides[TOKEN]).toBeUndefined();
      return { state: s, before: styling(s) };
    });
    const next = await releaseNext();
    // What 1.1.0 would change, so the comparison below is of something.
    expect(next.baseCss).toContain('studio 1.1.0');
    expect(next.tokens.find((t) => t.id === TOKEN)?.value).toBe(NEWER_ACCENT);
    expect(next.fonts.map((f) => f.family)).not.toEqual(studio.fonts.map((f) => f.family));

    await withReleases([...others, next], [studio], () => {
      const after = styling(state);
      expect(after.themeCss).not.toContain('studio 1.1.0');
      expect(after.tokens.find((t) => t.id === TOKEN)?.value).not.toBe(NEWER_ACCENT);
      expect(after.fonts).toEqual(before.fonts);
      expect(after.motion).toEqual(before.motion);
      expect(after.contrast).toEqual(before.contrast);
      expect(Object.keys(after.files)).toEqual(Object.keys(before.files));
      for (const [path, content] of Object.entries(before.files)) expect(after.files[path], path).toBe(content);

      // The theme's font files are copied from the release the project adopted, by its digest, not the newer one's.
      const copies = packFileCopies(state);
      expect(copies.length).toBeGreaterThan(0);
      for (const c of copies) expect(c).toMatchObject({ pack: 'studio', digest: studio.digest });

      // A section placed now comes from the release the project adopted, and its lock entry names that release, whether
      // the placement names the site's theme or not.
      const section = unplaced(state, next);
      const owner = { kind: 'page' as const, id: Object.keys(state.pages)[0] };
      for (const packId of [undefined, 'studio']) {
        const placed = run(state, {
          type: 'node.insert',
          owner,
          parentId: null,
          componentId: section.componentId,
          packId
        } as EditOperation);
        expect(placed.components[section.id].source).not.toContain('studio 1.1.0');
        expect(placed.components[section.id].source).toBe(studio.components.find((c) => c.id === section.id)!.source);
        expect(placed.themeLock.components[section.id]).toMatchObject({ version: '1.0.0', digest: studio.digest });
      }

      // The newer release's sections are written for its own stylesheet and tokens: none is offered as an update on its
      // own while the site is styled with the release it adopted. They come with the release, offered as a whole (#5353).
      const updates = themeUpdates(state);
      expect(updates.available).toEqual([]);
      expect(updates.kept).toEqual([]);
      expect(updates.release).toMatchObject({ from: '1.0.0', version: '1.1.0' });
      expect(updates.release!.available.length).toBeGreaterThan(0);
      const one = updates.release!.available[0].id;
      expect(() => run(state, { type: 'theme.refresh', definitionIds: [one] } as EditOperation)).toThrow(
        'Studio 1.1.0, which this site hasn’t moved to yet'
      );

      // Refreshing leaves the site on the release it adopted: moving it is a step of its own.
      const refreshed = run(state, { type: 'theme.refresh' } as EditOperation);
      expect(refreshed.themeLock.theme).toEqual(state.themeLock.theme);
      expect(themeCss(refreshed)).toBe(before.themeCss);
    });
    // With the release it adopted loaded under the theme's ID again, its files are read as ever, by the ID alone.
    await withReleases([...others, studio], [], () => {
      const copies = packFileCopies(state);
      expect(copies.length).toBeGreaterThan(0);
      for (const c of copies) expect(c.digest).toBeUndefined();
    });
  });

  it('makes a project after the install from the newer release', async () => {
    const studio = await releaseN();
    const next = await releaseNext();
    const others = listThemes();
    await withReleases([...others, next], [studio], () => {
      const s = site();
      expect(s.themeLock.theme).toMatchObject({ id: 'studio', version: '1.1.0', digest: next.digest });
      const now = styling(s);
      expect(now.themeCss).toContain('studio 1.1.0');
      expect(now.tokens.find((t) => t.id === TOKEN)?.value).toBe(NEWER_ACCENT);
      expect(now.fonts).toEqual(next.fonts.map((f) => f.family));
      expect(now.motion).toMatchObject({ entrance: 'fade' });
    });
  });
});
