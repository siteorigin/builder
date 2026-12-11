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
import { listThemes, registerPacks, type ThemePack } from '@catalogue/index';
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
const take = (offer: ThemeReleaseUpdate): EditOperation => ({
  type: 'theme.refresh',
  release: { version: offer.version, ...(offer.digest ? { digest: offer.digest } : {}) },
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
      expect(offer).toMatchObject({ name: 'Studio', from: '1.0.0', version: '1.1.0', digest: next.pack.digest, blocked: [] });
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
    const start: ProjectState = {
      ...state,
      components: { ...state.components, [edited.id]: { ...edited, description: 'Edited here.' } }
    };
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
      const op = take(offer) as Extract<EditOperation, { type: 'theme.refresh' }>;
      expect(() => run(state, { ...op, release: { version: '1.1.0', digest: 'f'.repeat(64) } })).toThrow(/is installed now/);
      expect(() => run(state, { ...op, release: { version: '1.2.0', digest: offer.digest } })).toThrow(/is installed now/);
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
      expect(() => run(state, { type: 'theme.refresh', release: { version: '1.1.0', digest: next.pack.digest } })).toThrow(
        /already uses the newest release/
      );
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
      expect(offer.blocked).toEqual([expect.stringMatching(/^Lora: your site uses this font, which Studio 1\.1\.0 does not include/)]);
      expect(() => run(state, take(offer))).toThrow(/can't be taken yet/);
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
      expect(styling(s.state).css).toContain('studio 1.1.0');
      expect(s.state.components[offer.available[0].id]).not.toEqual(components[offer.available[0].id]);

      expect((await s.undo()).ok).toBe(true);
      expect(lockFile()).toEqual(lock);
      expect(styling(s.state)).toEqual(before);
      for (const id of Object.keys(components)) expect(definitionHash(s.state.components[id]), id).toBe(definitionHash(components[id]));
      expect(themeUpdates(s.state).release?.version).toBe('1.1.0');
    });
  });
});
