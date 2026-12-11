/**
 * Moving a project onto a newer release of its own theme in one step (#5353). A project keeps the release it adopted
 * after a newer one installs (#5350, #5351); Project health then offers the newer release, saying what moves, and one
 * `theme.refresh` naming it moves the theme lock's release, so the site's base stylesheet, token defaults, fonts and
 * motion defaults, together with every one of its components that can safely take the release's version. Held
 * components stay on their version, and one undo restores all of it.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { definitionHash } from '@shared/definition-hash';
import { builtinFont, builtinFontStack } from '@catalogue/builtin-fonts';
import { installedFonts } from '@catalogue/fonts';
import { listThemes, registerPacks } from '@catalogue/index';
import { effectiveMotion } from '@catalogue/motion';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { effectiveTokens } from '@engine/effective-tokens';
import { themeUpdates, type ThemeReleaseUpdate } from '@engine/theme-updates';
import { themeCss } from '@generator/element-defaults';
import { loadPackDir, type LoadedPack } from '../../src/main/packs/loader';
import { clearPackFiles, registerPackFiles } from '../../src/main/packs/files';
import { trustPackKeyForTests } from '../../src/main/packs/signing';
import { ProjectSession } from '../../src/main/project/session';
import { toolsForRun } from '@agent/tools';
import { projectSummary } from '@agent/context';
import { themeUpdateNote } from '@agent/theme-update';
import { checkAuthority } from '@agent/scope';
import { diffDesign, type DesignSide } from '@engine/design-diff';
import { releaseComponentsLine, releaseStylingLines } from '../../src/renderer/src/lib/theme-release-description';
import { TEST_KEY_ID, TEST_KEYS, writeSignedRelease } from './fixtures/installed-release';
import { restorePacks } from './fixtures/packs';

const roots: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-release-update-'));
  roots.push(dir);
  return dir;
};
const open: ProjectSession[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
});
afterAll(async () => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  clearPackFiles();
  await restorePacks();
});

/** What 1.1.0's base stylesheet adds, and what its code sections carry. */
const NEWER_CSS = '\n/* studio 1.1.0 */\nbody { letter-spacing: 0.01em; }\n';
const NEWER_CODE = '\n<!-- studio 1.1.0 -->\n';
/** The token whose default 1.1.0 changes, which no starter overrides. */
const TOKEN = 'color.accent';
const NEWER_ACCENT = '#123456';

/** The release in `dir`, loaded as the app loads an installed one, with the test's key trusted while it loads. */
async function load(dir: string): Promise<LoadedPack> {
  const untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
  try {
    return await loadPackDir(dir, { dir: join(dir, '..'), source: 'user' }, new Set());
  } finally {
    untrust();
  }
}

/** Studio 1.0.0, on Foundation's design data with Lora as its body font and no motion defaults. */
const releaseN = async () =>
  load(
    writeSignedRelease(tmp(), 'studio', '1.0.0', undefined, (base) => ({
      tokens: base.tokens.map((t) => (t.id === 'font.body' ? { ...t, value: builtinFontStack('Lora') } : t))
    })).dir
  );

/**
 * Studio 1.1.0: another base stylesheet, accent default, body font and motion default, and with `code`, code sections of
 * its own. Without it, its code is Foundation's, which a session takes as the app's own.
 */
const releaseNext = async (code = true) =>
  load(
    writeSignedRelease(
      tmp(),
      'studio',
      '1.1.0',
      (c) => (code && c.kind === 'code' && c.source ? { ...c, source: `${c.source}${NEWER_CODE}` } : c),
      (base) => ({
        baseCss: `${base.baseCss ?? ''}${NEWER_CSS}`,
        tokens: base.tokens.map((t) =>
          t.id === TOKEN ? { ...t, value: NEWER_ACCENT } : t.id === 'font.body' ? { ...t, value: builtinFontStack('Inter') } : t
        ),
        fonts: [builtinFont('Inter')],
        defaults: { motion: { entrance: 'fade', speed: 'brisk' } }
      })
    ).dir
  );

/** Run `fn` with `current` loaded under its ID beside the other themes and `kept` kept beside it, files and all. */
async function withReleases<T>(current: LoadedPack, kept: LoadedPack[], fn: () => T | Promise<T>): Promise<T> {
  const others = listThemes().filter((p) => p.id !== current.pack.id);
  registerPacks(
    [...others, current.pack],
    kept.map((k) => k.pack)
  );
  registerPackFiles(current.pack.id, current.files, current.pack.digest, true);
  for (const k of kept) registerPackFiles(k.pack.id, k.files, k.pack.digest, false);
  try {
    return await fn();
  } finally {
    clearPackFiles();
    await restorePacks();
  }
}

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
/** A business site on Studio, as the app makes one with it installed (theme.apply pins its release). */
const site = () => run(createStarterState('business', 'Harbour', false), { type: 'theme.apply', themeId: 'studio' });

/** The site's sections from its own theme. */
const sections = (s: ProjectState) => Object.values(s.components).filter((d) => d.owner === 'theme' && d.provenance?.pack === 'studio');

/** The operation Project health sends for the offer it lists. */
const take = (offer: ThemeReleaseUpdate): Extract<EditOperation, { type: 'theme.refresh' }> => ({
  type: 'theme.refresh',
  release: { from: { version: offer.from, digest: offer.fromDigest }, to: { version: offer.version, digest: offer.digest } },
  expected: Object.fromEntries(offer.available.map((u) => [u.id, { from: u.from, to: u.to }]))
});

/** Everything the site's styling reads from its theme release. */
const styling = (state: ProjectState) => ({
  css: themeCss(state),
  accent: effectiveTokens(state).find((t) => t.id === TOKEN)?.value,
  fonts: installedFonts(state).map((f) => f.family),
  motion: effectiveMotion(state)
});

describe('moving a project onto a newer release of its theme (#5353)', () => {
  it('is offered once a newer release installs, saying what moves', async () => {
    const n = await releaseN();
    const state = await withReleases(n, [], () => site());
    expect(themeUpdates(state).release).toBeUndefined();
    const next = await releaseNext();
    await withReleases(next, [n], () => {
      const u = themeUpdates(state);
      const offer = u.release!;
      expect(offer).toMatchObject({
        name: 'Studio',
        from: '1.0.0',
        fromDigest: n.pack.digest,
        version: '1.1.0',
        digest: next.pack.digest,
        blocked: []
      });
      expect(offer.styling.stylesheet).toBe(true);
      expect(offer.styling.tokens).toContain(next.pack.tokens.find((t) => t.id === TOKEN)!.label);
      expect(offer.styling.fonts).toEqual({ added: ['Inter'], removed: ['Lora'] });
      expect(offer.styling.motion).toBe(true);
      // Every section the site placed from its theme moves with the release, and is listed there alone.
      expect(offer.available.map((a) => a.id).sort()).toEqual(
        sections(state)
          .map((d) => d.id)
          .sort()
      );
      expect(offer.kept).toEqual([]);
      for (const id of offer.available.map((a) => a.id)) {
        expect(u.available.some((a) => a.id === id)).toBe(false);
        expect(u.kept.some((k) => k.id === id)).toBe(false);
      }
    });
  });

  it('moves the release, its site-wide styling and its components in one operation, holding what it must', async () => {
    const n = await releaseN();
    const next = await releaseNext();
    const state = await withReleases(n, [], () => site());
    // One section edited by hand: it stays on its version, whatever the release.
    const edited = sections(state).find((d) => d.kind === 'code')!;
    const edits: ProjectState = {
      ...state,
      components: { ...state.components, [edited.id]: { ...edited, description: 'Edited here.' } }
    };
    // And one mixed in from Foundation, which keeps its own theme's version.
    const start = run(edits, {
      type: 'node.insert',
      owner: { kind: 'page', id: state.site.homePageId },
      parentId: null,
      componentId: 'faq.list',
      packId: 'foundation'
    } as EditOperation);
    const mixed = Object.values(start.components).find((d) => d.owner === 'theme' && d.provenance?.pack === 'foundation')!;
    expect(mixed).toBeDefined();
    await withReleases(next, [n], () => {
      const before = styling(start);
      const offer = themeUpdates(start).release!;
      expect(offer.kept.map((k) => k.id)).toEqual([edited.id]);
      expect(offer.available.map((a) => a.id)).not.toContain(edited.id);

      const after = run(start, take(offer));
      expect(after.themeLock.theme).toEqual({ id: 'studio', version: '1.1.0', digest: next.pack.digest });
      const now = styling(after);
      expect(now.css).toContain('studio 1.1.0');
      expect(before.css).not.toContain('studio 1.1.0');
      expect(now.accent).toBe(NEWER_ACCENT);
      expect(now.fonts).toEqual(next.pack.fonts.map((f) => f.family));
      expect(now.motion).toMatchObject({ entrance: 'fade' });
      for (const u of offer.available) {
        expect(after.components[u.id]).toEqual(next.pack.components.find((c) => c.id === u.id));
        expect(after.themeLock.components[u.id]).toMatchObject({ version: '1.1.0', digest: next.pack.digest });
      }
      // The held one keeps its definition and its lock entry, naming the release it came from.
      expect(after.components[edited.id]).toEqual(start.components[edited.id]);
      expect(after.themeLock.components[edited.id]).toEqual(start.themeLock.components[edited.id]);
      expect(after.themeLock.components[edited.id]).toMatchObject({ version: '1.0.0', digest: n.pack.digest });
      expect(after.components[mixed.id]).toBe(start.components[mixed.id]);
      expect(after.themeLock.components[mixed.id]).toEqual(start.themeLock.components[mixed.id]);
      // Nothing is left to offer: the site is on the newest release.
      expect(themeUpdates(after).release).toBeUndefined();
    });
  });

  it('can be taken when no component moves with it', async () => {
    const n = await releaseN();
    const next = await releaseNext();
    const state = await withReleases(n, [], () => site());
    // Every section of the theme edited by hand: none can take the release's version.
    const start: ProjectState = {
      ...state,
      components: Object.fromEntries(
        Object.entries(state.components).map(([id, d]) => [id, d.owner === 'theme' ? { ...d, description: 'Edited here.' } : d])
      )
    };
    await withReleases(next, [n], () => {
      const offer = themeUpdates(start).release!;
      expect(offer.available).toEqual([]);
      const after = run(start, take(offer));
      expect(after.themeLock.theme).toMatchObject({ version: '1.1.0', digest: next.pack.digest });
      expect(themeCss(after)).toContain('studio 1.1.0');
      expect(after.components).toEqual(start.components);
      expect(after.themeLock.components).toEqual(start.themeLock.components);
    });
  });

  it('is refused for another release than the one listed, or another set of updates', async () => {
    const n = await releaseN();
    const next = await releaseNext();
    const state = await withReleases(n, [], () => site());
    await withReleases(next, [n], () => {
      const offer = themeUpdates(state).release!;
      const op = take(offer);
      const release = op.release!;
      expect(() => run(state, { ...op, release: { ...release, to: { version: '1.1.0', digest: 'f'.repeat(64) } } })).toThrow(
        /is installed now/
      );
      expect(() => run(state, { ...op, release: { ...release, to: { version: '1.2.0', digest: offer.digest } } })).toThrow(
        /is installed now/
      );
      expect(() => run(state, { ...op, release: { ...release, from: { version: '0.9.0', digest: offer.fromDigest } } })).toThrow(
        /no longer uses Studio 0\.9\.0/
      );
      expect(() => run(state, { type: 'theme.refresh', release })).toThrow(/Name the component updates/);
      // One more listed than can be taken, or one fewer, is another set of updates.
      expect(() => run(state, { ...op, expected: { ...op.expected, 'no.such': { from: 'a', to: 'b' } } })).toThrow(/has no update/);
      const [first, ...rest] = Object.keys(op.expected!);
      expect(() => run(state, { ...op, expected: Object.fromEntries(rest.map((id) => [id, op.expected![id]])) })).toThrow(
        /was not among the updates listed/
      );
      expect(() => run(state, { ...op, expected: { ...op.expected, [first]: { from: 'sha256:0', to: op.expected![first].to } } })).toThrow(
        /has changed since/
      );
      expect(() => run(state, { ...op, definitionIds: [first] })).toThrow(/every component/);
      // A section of the release can't be taken without the release.
      expect(() => run(state, { type: 'theme.refresh', definitionIds: [first] })).toThrow(/hasn’t moved to yet/);
    });
    // Without a newer release installed, there's nothing to move to.
    await withReleases(n, [], () => {
      expect(() =>
        run(state, {
          type: 'theme.refresh',
          release: { from: { version: '1.0.0', digest: n.pack.digest! }, to: { version: '1.1.0', digest: next.pack.digest! } },
          expected: {}
        })
      ).toThrow(/already uses the newest release/);
    });
  });

  it('is held while the site uses a font the newer release no longer has', async () => {
    const n = await releaseN();
    const next = await releaseNext();
    const state = await withReleases(n, [], () =>
      run(site(), { type: 'token.set', tokenId: 'font.display', value: builtinFontStack('Lora') } as EditOperation)
    );
    await withReleases(next, [n], () => {
      const offer = themeUpdates(state).release!;
      expect(offer.blocked).toEqual([expect.stringMatching(/^Lora: your site uses this font, which Studio 1\.1\.0 doesn’t include/)]);
      expect(() => run(state, take(offer))).toThrow(/can’t be taken yet/);
    });
  });

  it('is undone in one step through a session, back to the release, styling and components it had', async () => {
    const n = await releaseN();
    const next = await releaseNext(false);
    const state = await withReleases(n, [], () => site());
    const dir = tmp();
    await withReleases(next, [n], async () => {
      const s = await ProjectSession.create(dir, state);
      open.push(s);
      const lockFile = () => JSON.parse(readFileSync(join(dir, 'siteorigin/theme-lock.json'), 'utf8'));
      const lock = lockFile();
      const before = styling(s.state);
      const components = s.state.components;
      const offer = themeUpdates(s.state).release!;
      const r = await s.apply({ operations: [take(offer)] }, { label: `Update the site to ${offer.name} ${offer.version}` });
      expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
      expect(lockFile().theme).toMatchObject({ version: '1.1.0', digest: next.pack.digest });
      // The release it moved off is kept while Undo can take it back there.
      expect(s.themeReleasesInUse()).toContainEqual({ id: 'studio', digest: n.pack.digest });
      // And as one it moved off, for the recent list to keep once the project closes.
      expect(s.releasesMovedOff()).toEqual([{ id: 'studio', digest: n.pack.digest }]);
      expect(styling(s.state).css).toContain('studio 1.1.0');
      expect(s.state.components[offer.available[0].id]).not.toEqual(components[offer.available[0].id]);

      expect((await s.undo()).ok).toBe(true);
      expect(lockFile()).toEqual(lock);
      expect(styling(s.state)).toEqual(before);
      for (const id of Object.keys(components)) expect(definitionHash(s.state.components[id]), id).toBe(definitionHash(components[id]));
      expect(themeUpdates(s.state).release?.version).toBe('1.1.0');
      // Undone, its Redo puts the newer release back: that one is kept for it too.
      expect(s.releasesMovedOff()).toEqual([
        { id: 'studio', digest: n.pack.digest },
        { id: 'studio', digest: next.pack.digest }
      ]);
      expect(s.themeReleasesInUse()).toContainEqual({ id: 'studio', digest: next.pack.digest });
    });
  });
  it('lists a section the newer release no longer has as held, and leaves it as it is', async () => {
    const n = await releaseN();
    const state = await withReleases(n, [], () => site());
    const gone = sections(state)[0];
    const next = await load(
      writeSignedRelease(
        tmp(),
        'studio',
        '1.1.0',
        (c) => c,
        (base) => ({ baseCss: `${base.baseCss ?? ''}${NEWER_CSS}` })
      ).dir
    );
    // Without the section: a release built without it.
    next.pack.components = next.pack.components.filter((c) => c.id !== gone.id);
    await withReleases(next, [n], () => {
      const offer = themeUpdates(state).release!;
      expect(offer.kept).toContainEqual({ id: gone.id, name: gone.name, reason: 'Studio 1.1.0 no longer has it, so it stays as it is.' });
      expect(offer.available.map((a) => a.id)).not.toContain(gone.id);
      const after = run(state, take(offer));
      expect(after.components[gone.id]).toBe(state.components[gone.id]);
      expect(after.themeLock.components[gone.id]).toEqual(state.themeLock.components[gone.id]);
    });
  });

  it('is held while the site sets a style the newer release no longer has', async () => {
    const n = await releaseN();
    // A style beyond the theme contract (CORE_TOKEN_IDS), which a release may drop.
    const style = 'color.button-secondary';
    const state = await withReleases(n, [], () => run(site(), { type: 'token.set', tokenId: style, value: '#abcdef' } as EditOperation));
    const label = n.pack.tokens.find((t) => t.id === style)!.label;
    const next = await load(
      writeSignedRelease(
        tmp(),
        'studio',
        '1.1.0',
        (c) => c,
        (base) => ({ tokens: base.tokens.filter((t) => t.id !== style) })
      ).dir
    );
    expect(next.pack.tokens.some((t) => t.id === style)).toBe(false);
    await withReleases(next, [n], () => {
      const offer = themeUpdates(state).release!;
      expect(offer.blocked).toEqual([expect.stringMatching(new RegExp(`^${label}: your site sets this style`))]);
      expect(() => run(state, take(offer))).toThrow(/can’t be taken yet/);
    });
  });
  it('is held while part of the site follows a style the newer release no longer has', async () => {
    const n = await releaseN();
    const style = 'color.button-secondary';
    // The accent follows the style, which the site leaves at the theme's value.
    const state = await withReleases(n, [], () =>
      run(site(), { type: 'token.set', tokenId: 'color.accent', value: { token: style } } as EditOperation)
    );
    expect(Object.hasOwn(state.tokens.overrides, style)).toBe(false);
    const label = n.pack.tokens.find((t) => t.id === style)!.label;
    const next = await load(
      writeSignedRelease(
        tmp(),
        'studio',
        '1.1.0',
        (c) => c,
        (base) => ({ tokens: base.tokens.filter((t) => t.id !== style) })
      ).dir
    );
    await withReleases(next, [n], () => {
      const offer = themeUpdates(state).release!;
      expect(offer.blocked).toEqual([expect.stringMatching(new RegExp(`^${label}: part of your site follows this style`))]);
      expect(() => run(state, take(offer))).toThrow(/can’t be taken yet/);
    });
  });

  it('is held while a section of the theme that stays as it is uses a font the newer release no longer has', async () => {
    const n = await releaseN();
    const next = await releaseNext();
    const lora = n.pack.fonts.find((f) => f.name === 'Lora')!.family;
    const state = await withReleases(n, [], () => site());
    // Edited by hand, so it stays on its version: its code names Lora, which only the older release loads.
    const edited = sections(state).find((d) => d.kind === 'code' && typeof d.source === 'string')!;
    const edits: ProjectState = {
      ...state,
      components: {
        ...state.components,
        [edited.id]: { ...edited, source: `${edited.source}\n<style>.so-lora { font-family: '${lora}', serif; }</style>` }
      }
    };
    await withReleases(next, [n], () => {
      const offer = themeUpdates(edits).release!;
      expect(offer.kept.map((k) => k.id)).toContain(edited.id);
      expect(offer.blocked).toEqual([
        `Lora: “${edited.name}” uses this font and stays as it is, but Studio 1.1.0 doesn’t include it. Remove it from your site, or choose another font in it, first.`
      ]);
      // The same section moving with the release takes its font question with it.
      expect(themeUpdates(state).release!.blocked).toEqual([]);
      // It is read as the site's own font uses are (familiesUsedBy): its code wherever it names the font, a comment
      // included, and a default of a property its code may set a font from.
      const held = (source: string): ProjectState => ({
        ...state,
        components: { ...state.components, [edited.id]: { ...edited, source: `${edited.source}\n${source}` } }
      });
      for (const code of [
        `<style>.so-x { font: italic 1rem '${lora}', serif; }</style>`,
        `<style>.so-x { --title: '${lora}', serif; font-family: var(--title); }</style>`,
        `<p style:font-family={"'${lora}', serif"}>Set in it</p>`,
        `<p style={\`font-family: '${lora}', serif\`}>Set in it</p>`,
        `<!-- Fonts: ${lora} -->`
      ])
        expect(themeUpdates(held(code)).release!.blocked, code).toEqual([expect.stringContaining(`“${edited.name}” uses this font`)]);
      const defaults: ProjectState = {
        ...state,
        components: {
          ...state.components,
          [edited.id]: {
            ...edited,
            properties: { ...edited.properties, face: { type: 'string', label: 'Face', default: `'${lora}', serif` } }
          }
        }
      };
      expect(themeUpdates(defaults).release!.blocked).toEqual([expect.stringContaining(`“${edited.name}” uses this font`)]);
      // A font of the same family's start (Lora is not Lorax) is not it.
      expect(themeUpdates(held(`<style>.so-x { font-family: '${lora}x', serif; }</style>`)).release!.blocked).toEqual([]);
    });
  });

  it('is held while a section of the theme that stays as it is reads a style the newer release no longer has', async () => {
    const n = await releaseN();
    const style = 'color.button-secondary';
    const state = await withReleases(n, [], () => site());
    // Edited by hand, so it stays on its version: its code reads the style's variable.
    const edited = sections(state).find((d) => d.kind === 'code' && typeof d.source === 'string')!;
    const edits: ProjectState = {
      ...state,
      components: {
        ...state.components,
        [edited.id]: { ...edited, source: `${edited.source}\n<style>.so-edge { color: var(--so-color-button-secondary); }</style>` }
      }
    };
    const label = n.pack.tokens.find((t) => t.id === style)!.label;
    const next = await load(
      writeSignedRelease(
        tmp(),
        'studio',
        '1.1.0',
        (c) => c,
        (base) => ({ tokens: base.tokens.filter((t) => t.id !== style) })
      ).dir
    );
    await withReleases(next, [n], () => {
      expect(themeUpdates(edits).release!.kept.map((k) => k.id)).toContain(edited.id);
      expect(themeUpdates(edits).release!.blocked).toEqual([
        expect.stringMatching(new RegExp(`^${label}: part of your site follows this style`))
      ]);
      // Moving with the release, its newer code is the release's own business.
      expect(themeUpdates(state).release!.blocked).toEqual([]);
    });
  });

  it('is offered to a whole-site run of the assistant, through the same operation, and to no narrower run', async () => {
    const n = await releaseN();
    const next = await releaseNext();
    const state = await withReleases(n, [], () => site());
    await withReleases(next, [n], () => {
      const base = {
        state,
        selection: null,
        capabilities: { toolCalling: 'native' as const, contextWindowTokens: 200000 },
        codeEnabled: false,
        definitionOps: false
      };
      const tool = toolsForRun(base).tools.find((t) => t.name === 'update_theme_release');
      expect(tool).toBeDefined();
      expect((tool!.parameters as { properties: { version: { enum: string[] } } }).properties.version.enum).toEqual(['1.1.0']);
      expect(toolsForRun({ ...base, page: { route: '/' } }).tools.map((t) => t.name)).not.toContain('update_theme_release');
      // The project summary names the release and what it changes; a section of the theme says it comes with it.
      const summary = projectSummary(state, 1) as unknown as { themeUpdates: { release: { version: string; uses: string } } };
      expect(summary.themeUpdates.release).toMatchObject({ version: '1.1.0', uses: '1.0.0' });
      const section = themeUpdates(state).release!.available[0].id;
      const note = themeUpdateNote(state, state.components[section]);
      expect(note).toMatchObject({ status: 'held' });
      expect(note!.heldBecause).toContain('update_theme_release');
      // A page's run never takes it, whatever it is granted.
      const op = take(themeUpdates(state).release!);
      expect(
        checkAuthority(state, [op], { kind: 'page', pageId: state.site.homePageId, label: 'this page' }, { themeRefresh: section })
      ).toMatch(/changes every page/);
      expect(checkAuthority(state, [op], { kind: 'site' })).toBeNull();
    });
  });

  it('is worded as Project health says it', () => {
    const styling = { stylesheet: true, tokens: ['Accent', 'Body font'], fonts: { added: ['Inter'], removed: ['Lora'] }, motion: true };
    expect(releaseStylingLines({ styling })).toEqual([
      'Changes the theme’s base stylesheet.',
      'Changes the theme’s defaults for “Accent” and “Body font”.',
      'Adds the Inter font.',
      'No longer includes the Lora font.',
      'Changes the theme’s default motion.'
    ]);
    expect(
      releaseStylingLines({
        styling: { stylesheet: false, tokens: ['A', 'B', 'C', 'D', 'E', 'F'], fonts: { added: [], removed: [] }, motion: false }
      })
    ).toEqual(['Changes the theme’s defaults for “A”, “B”, “C”, “D” and 2 more.']);
    expect(releaseStylingLines({ styling: { stylesheet: false, tokens: [], fonts: { added: [], removed: [] }, motion: false } })).toEqual([
      'Leaves the site’s styles as they are.'
    ]);
    const u = { id: 'a', name: 'A', from: 'x', to: 'y', changes: { adds: [], redesigned: false } } as never;
    const k = { id: 'b', name: 'B', reason: 'Edited.' };
    expect(releaseComponentsLine({ available: [u, u], kept: [k] })).toBe(
      '2 theme components update with it, keeping your content and settings, and one stays on its version.'
    );
    expect(releaseComponentsLine({ available: [], kept: [] })).toBe('No theme component updates with it.');
    for (const line of [...releaseStylingLines({ styling }), releaseComponentsLine({ available: [u], kept: [k, k] })])
      expect(line).not.toMatch(/[·•|]/);
  });
  it('shows the theme defaults a release move changes in a design comparison of the live project', async () => {
    const n = await releaseN();
    const next = await releaseNext(false);
    const before = await withReleases(n, [], () => site());
    await withReleases(next, [n], () => {
      const after = applyOperations(before, [take(themeUpdates(before).release!)]).state;
      // The same tokens document on both sides, no stored theme tokens: only the release each lock names differs.
      const side = (s: ProjectState): DesignSide => ({
        site: s.site,
        tokens: before.tokens,
        themeLock: s.themeLock,
        pages: {},
        components: {}
      });
      const diff = diffDesign(side(before), side(after));
      expect(diff.tokens.color.map((t) => t.id)).toContain('color.accent');
      expect(diffDesign(side(before), side(before)).tokens.color).toEqual([]);
    });
  });
});
