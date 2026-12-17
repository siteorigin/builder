/**
 * A component's `var(--so-…)` against the theme contract (#3798, docs/themes.md): a core token, a variable the
 * component sets and one the site sets are read as they are; every other variable a theme's component reads with a
 * fallback, so it still draws on a site of another theme; and a misspelt core token is refused with or without one.
 * The same rule holds at the pack build, at placement on a site of any theme and in the code check of a project's code.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { createPack } from '@catalogue/dsl';
import { builtinFont } from '@catalogue/builtin-fonts';
import { findTheme, listThemes, registerPacks } from '@catalogue/index';
import { BUNDLED_PACK_IDS, type ThemePack } from '@catalogue/pack';
import { CORE_TOKEN_VARS, slipOf, tokenReadProblems } from '@catalogue/token-reads';
import { buildPack, packTokenProblems } from '../../src/main/packs/build';
import { checkSvelteSource, projectTokenVars } from '../../src/main/codecheck';
import { ProjectSession } from '../../src/main/project/session';
import { tokenVarNames } from '@shared/styles';
import { applyOperations } from '@pipeline/apply';
import { checkedStyleValue } from '@engine/apply-nodes';
import { metaOf, releaseAs, restorePacks } from './fixtures/packs';

const dirs: string[] = [];
afterEach(async () => {
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  await restorePacks();
});

/** A site's theme: the core tokens and an extra one, `color.sparkle`. */
const SITE = new Set([...CORE_TOKEN_VARS, ...tokenVarNames([{ id: 'color.sparkle', group: 'color' }])]);

describe('site variables in CSS written through the editor', () => {
  it('rejects direct and transitive CSS variable cycles, including inside fallback values', () => {
    const state = createStarterState('business', 'Test', false);
    expect(() => applyOperations(state, [{ type: 'token.set', tokenId: 'shadow.sm', value: 'var(--so-shadow-sm)' }])).toThrow(/loop/);
    expect(() =>
      applyOperations(state, [
        { type: 'token.set', tokenId: 'border.default', value: 'var(--so-border-strong)' },
        { type: 'token.set', tokenId: 'border.strong', value: 'var(--so-border-default)' }
      ])
    ).toThrow(/loop/);
    expect(() =>
      applyOperations(state, [{ type: 'token.set', tokenId: 'shadow.md', value: '0 1px 0 var(--so-color-brand, var(--so-shadow-md))' }])
    ).toThrow(/loop/);
    expect(() => checkedStyleValue(state, 'shadow', '0 0 1px color.brand')).toThrow(/color.brand/);
  });
  it('explains both an unknown variable and what a length token accepts', () => {
    const state = createStarterState('business', 'Test', false);
    for (const tokenId of ['space.md', 'radius.md', 'container.content'])
      expect(() => applyOperations(state, [{ type: 'token.set', tokenId, value: 'calc(var(--so-space-missing) * 2)' }])).toThrow(
        /--so-space-missing.*length.*link/
      );
  });

  it('sees CSS variables in transforms and around comments without treating quoted prose as CSS', async () => {
    const state = createStarterState('business', 'Test', false);
    expect(() =>
      checkedStyleValue(state, 'transform', { transforms: [{ kind: 'move', x: 'var(--so-spac-missing)', y: '0', z: '0' }] })
    ).toThrow(/--so-spac-missing/);
    expect(() => applyOperations(state, [{ type: 'site.update', globalCss: 'p{color:var(/* note */ --so-color-brnad)}' }])).toThrow(
      /--so-color-brnad/
    );
    const source = (css: string) => tokenProblems('<p>Hello</p><style>' + css + '</style>', { strict: true });
    expect(await source('p::before {content:"var(--so-unknown)"}')).toEqual([]);
    expect(await source('p::before {content:"--so-unknown: red"} p{color:var(--so-unknown)}')).toHaveLength(1);
    expect(await tokenProblems('<p>Use var(--so-unknown) in CSS.</p>')).toEqual([]);
    expect(await tokenProblems('<p>--so-unknown: red</p><style>p{color:var(--so-unknown)}</style>')).toHaveLength(1);
  });
  it('catches unresolvable site styles in token values, including styles created together', () => {
    const state = createStarterState('business', 'Test', false);
    const create = { type: 'token.create', group: 'color', label: 'Rope', value: '#8f8877' } as const;
    const border = { type: 'token.create', group: 'border', label: 'Stitched edge', value: '1px dashed var(--so-color-rope)' } as const;
    expect(() => applyOperations(state, [create, border])).toThrow(/--so-color-rope/);
    const fixed = applyOperations(state, [create, { ...border, value: '1px dashed var(--so-color-custom-rope)' }]).state;
    expect(() => applyOperations(fixed, [{ type: 'token.set', tokenId: 'border.custom-stitched-edge', value: 'border.default' }])).toThrow(
      /border.default/
    );
    expect(() => applyOperations(fixed, [{ type: 'token.set', tokenId: 'shadow.sm', value: '0 0 3px var(--so-color-rope)' }])).toThrow(
      /--so-color-rope/
    );
    expect(() => checkedStyleValue(state, 'customCss', 'object-position:start')).toThrow(/object-position/);
    expect(() => checkedStyleValue(state, 'customCss', 'font-size:space.md')).toThrow(/space.md/);
  });
  it('checks bare variables and nested fallbacks against the project before saving a style', () => {
    const state = createStarterState('business', 'Test', false);
    const check = (property: string, value: string) => checkedStyleValue(state, property, value);
    for (const [name, value] of [
      ['customCss', 'color: var(--so-color-brnad)'],
      ['border', '1px solid var(--so-color-brnad, red)'],
      ['shadow', '0 1px 3px var(--so-color-brnad)'],
      ['border', '1px solid var(--so-theme-optional, var(--so-color-brnad))']
    ]) {
      expect(() => check(name, value), value).toThrow(/--so-color-brnad.*--so-color-brand/);
    }
    expect(check('border', '1px solid var(--so-theme-optional, var(--so-color-brand))')).toBeTruthy();
    expect(() => check('customCss', 'color: var(--so-color-brnad, red)')).toThrow(/not allowed in custom CSS/);
    expect(check('border', '1px solid var(--so-color-brand)')).toBeTruthy();
    expect(() => check('customCss', 'padding: var(--so-spacing-unknown)')).toThrow(/--so-spacing-unknown/);
  });
  it('accepts real local declarations, counts lines and ignores comments, strings and names removed by the same edit', () => {
    const state = createStarterState('business', 'Test', false);
    const css = ':root { --so-project-accent: #100; } a { color: var(--so-project-accent) } p::before{ content: "var(--so-prose)" }';
    const next = applyOperations(state, [{ type: 'site.update', globalCss: css }]).state;
    expect(checkedStyleValue(next, 'customCss', 'color: var(--so-project-accent)')).toBeTruthy();
    expect(() =>
      applyOperations(next, [
        { type: 'site.update', globalCss: '/* --so-project-accent: red */\nbody { color: var(--so-project-accent) }' }
      ])
    ).toThrow(/line 2.*--so-project-accent/);
    expect(() =>
      applyOperations(state, [{ type: 'site.update', globalCss: 'a::before { content:"--so-lost: red" } p { color:var(--so-lost) }' }])
    ).toThrow(/--so-lost/);
  });
});

const component = (style: string, markup = '<p>Hi</p>') =>
  `<script>\n\tlet { title = 'x' } = $props();\n</script>\n\n${markup}\n\n<style>\n${style}\n</style>\n`;
const reads = (style: string, opts: Parameters<typeof tokenReadProblems>[1] = {}) =>
  tokenReadProblems(component(style), opts).map((p) => p.message);
const tokenProblems = async (source: string, opts: { strict?: boolean; portable?: boolean } = {}) =>
  (await checkSvelteSource(source, { tokens: SITE, ...opts })).filter((p) => p.message.includes('--so-'));

describe('the theme contract for CSS variables', () => {
  it('reads core tokens, a text style by metric, variables the component sets and the site sets, without a fallback', () => {
    expect(
      reads(
        'p { color: var(--so-color-brand); padding: var(--so-space-md); font-size: var(--so-text-h1-size); gap: var(--so-gap); --so-gap: 2px; }'
      )
    ).toEqual([]);
    expect(
      reads('p { color: var(--so-surface-ink, var(--so-color-brand)); top: var(--so-header-offset, 4rem); background: var(--so-btn-bg); }')
    ).toEqual([]);
    expect(reads('p { color: var(--so-btn-fg-hover); margin: var(--so-appear-step); }')).toEqual([]);
    for (const metric of ['family', 'size', 'line-height', 'weight', 'tracking', 'transform'])
      expect(reads(`p { x: var(--so-text-lead-${metric}); }`), metric).toEqual([]);
    // Set with a directive, or from the script (a space before the call's parenthesis is still a call).
    expect(
      tokenReadProblems(
        `<script>\n\tlet el;\n\t$effect(() => el.style.setProperty ('--so-glow', 'red'));\n</script>\n\n<p bind:this={el} style:--so-tint="red" style="color: var(--so-tint); background: var(--so-glow)">Hi</p>\n`
      )
    ).toEqual([]);
  });

  it('reads a core token bare even on a site whose theme lacks it: that theme breaks the contract, not the component', () => {
    expect(reads('p { color: var(--so-color-brand); }', { vars: new Set(['--so-color-sparkle']), portable: true })).toEqual([]);
  });

  it('leaves a name put together as the code runs to the code', () => {
    expect(
      tokenReadProblems(
        '<script>\n\tlet { step = 1 } = $props();\n\tconst pad = `var(--so-space-${step}, 1rem)`;\n</script>\n\n<p style="padding: {pad}">Hi</p>\n'
      )
    ).toEqual([]);
  });

  it("lets a component read its own theme's extra token with a fallback where the site's theme lacks it", () => {
    expect(reads('p { color: var(--so-color-sparkle, var(--so-color-brand)); }')).toEqual([]);
    expect(reads('p { color: var(--so-color-sparkle, red); }', { vars: SITE, portable: true })).toEqual([]);
    // An empty fallback is a fallback, and so is one on the next line.
    expect(reads('p { color: var(--so-color-sparkle,); }')).toEqual([]);
    expect(reads('p { color: var(\n  --so-color-sparkle\n  , red); }')).toEqual([]);
    // Without the comma it is a bare read.
    expect(reads('p { color: var(\n  --so-color-sparkle\n  ); }')).toHaveLength(1);
  });

  it("holds a theme's component to a fallback for an extra token, even on a site whose theme defines it", () => {
    expect(reads('p { color: var(--so-color-sparkle); }', { vars: SITE, portable: true })).toEqual([
      '--so-color-sparkle is not a core token, so a site of another theme may lack it. Read it with a fallback: var(--so-color-sparkle, …).'
    ]);
    // A theme's component is what the rule assumes when not told otherwise.
    expect(reads('p { color: var(--so-color-sparkle); }', { vars: SITE })).toEqual([expect.stringContaining('is not a core token')]);
    expect(reads('p { color: var(--so-color-sparkle); }')).toEqual([
      expect.stringMatching(
        /^--so-color-sparkle is not a token of this theme\. (Did you mean --so-[\w-]+\? )?A token only some themes define is read with a fallback: var\(--so-color-sparkle, …\)\.$/
      )
    ]);
  });

  it("lets a project's own component read what its site's theme defines without a fallback", () => {
    expect(reads('p { color: var(--so-color-sparkle); }', { vars: SITE, portable: false })).toEqual([]);
    expect(reads('p { color: var(--so-color-sparkl); }', { vars: SITE, portable: false })).toEqual([
      '--so-color-sparkl is not a token of this theme. Did you mean --so-color-sparkle? A token only some themes define is read with a fallback: var(--so-color-sparkl, …).'
    ]);
    // Behind a fallback, a name one slip from the site's extra token may be another theme's (`color.highlights` beside
    // `color.highlight`): only a slip of a core token is refused there.
    expect(reads('p { color: var(--so-color-sparkl, red); }', { vars: SITE, portable: false })).toEqual([]);
    expect(reads('p { color: var(--so-color-brnd, red); }', { vars: SITE, portable: false })).toEqual([
      '--so-color-brnd is not a token of this theme. Did you mean --so-color-brand?'
    ]);
    expect(reads('p { color: var(--so-color-highlight, red); }', { vars: SITE, portable: false })).toEqual([]);
  });

  it('refuses a misspelt core token with or without a fallback', () => {
    for (const name of ['--so-color-brnd', '--so-color-barnd', '--so-color-brandd', '--so-color-brant']) {
      const message = `${name} is not a token of this theme. Did you mean --so-color-brand?`;
      expect(reads(`p { color: var(${name}); }`), name).toEqual([message]);
      expect(reads(`p { color: var(${name}, red); }`), name).toEqual([message]);
      expect(reads(`p { color: var(${name}, red); }`, { vars: SITE, portable: false }), name).toEqual([message]);
    }
    expect(reads('p { font-size: var(--so-text-h1-sise, 2rem); padding: var(--so-space-mdd, 1rem); }')).toEqual([
      '--so-text-h1-sise is not a token of this theme. Did you mean --so-text-h1-size?',
      '--so-space-mdd is not a token of this theme. Did you mean --so-space-md?'
    ]);
    // A hyphen dropped, added or swapped is a slip too, in a size step as anywhere else.
    for (const [name, meant] of [
      ['--so-colorbrand', '--so-color-brand'],
      ['--so-color-brand-', '--so-color-brand'],
      ['--so-color-surfacealt', '--so-color-surface-alt'],
      ['--so-color-surface-alt', null],
      ['--so-color-surfac-ealt', '--so-color-surface-alt'],
      ['--so-space-lg-', '--so-space-lg'],
      ['--so-space-s-m', '--so-space-sm']
    ] as const)
      expect(reads(`p { color: var(${name}, red); }`), name).toEqual(
        meant ? [`${name} is not a token of this theme. Did you mean ${meant}?`] : []
      );
  });

  it("takes a step of a scale for another theme's token, not a slip", () => {
    expect(
      reads(
        'p { font-size: var(--so-text-h4-size, 1rem); padding: var(--so-space-4xl, 8rem) var(--so-space-3xs, 2px); border-radius: var(--so-radius-xl, 2rem); }'
      )
    ).toEqual([]);
    expect(slipOf('--so-space-4xl', '--so-space-3xl')).toBe(false);
    expect(slipOf('--so-space-4xl', '--so-space-xl')).toBe(false);
    expect(slipOf('--so-space-3xs', '--so-space-3xl')).toBe(false);
    expect(slipOf('--so-space-xxs', '--so-space-xs')).toBe(false);
    expect(slipOf('--so-space-mdd', '--so-space-md')).toBe(true);
    expect(slipOf('--so-space-ls', '--so-space-lg')).toBe(true);
    expect(slipOf('--so-space-lx', '--so-space-xl')).toBe(true);
    expect(slipOf('--so-space-3l', '--so-space-3xl')).toBe(true);
    expect(slipOf('--so-color-brand', '--so-color-brand')).toBe(false);
  });

  it("refuses a name one slip from a core token even when the site's theme defines it, unless the component is the project's", () => {
    const vars = new Set([...SITE, '--so-color-brands']);
    expect(reads('p { color: var(--so-color-brands, red); }', { vars, portable: true })).toEqual([
      '--so-color-brands is one slip from the core token --so-color-brand, so it reads as a misspelling of it. Did you mean --so-color-brand? Otherwise name the token so that it is not.'
    ]);
    expect(reads('p { color: var(--so-color-brands, red); }', { vars, portable: false })).toEqual([]);
  });

  it('reads a var() inside a fallback on its own', () => {
    expect(reads('p { color: var(--so-color-sparkle, var(--so-nope)); }')).toEqual([
      expect.stringMatching(/^--so-nope is not a token of this theme\./)
    ]);
    expect(reads('p { color: var(--so-nope, var(--so-colour-brand, red)); }')).toEqual([
      '--so-colour-brand is not a token of this theme. Did you mean --so-color-brand?'
    ]);
  });

  it('suggests the nearest token for an invented one read without a fallback', () => {
    expect(reads('p { color: var(--so-color-primary); }', { vars: SITE, portable: false })).toEqual([
      '--so-color-primary is not a token of this theme. Did you mean --so-color-brand? A token only some themes define is read with a fallback: var(--so-color-primary, …).'
    ]);
    // A theme's component is pointed at a core token, never at an extra one it may not read bare either.
    expect(reads('p { color: var(--so-color-sparkl); }', { vars: SITE, portable: true })[0]).not.toContain(
      'Did you mean --so-color-sparkle'
    );
    expect(reads('p { color: var(--so-zzzzzzzzzzzzzzzzzzzz); }')[0]).toBe(
      '--so-zzzzzzzzzzzzzzzzzzzz is not a token of this theme. A token only some themes define is read with a fallback: var(--so-zzzzzzzzzzzzzzzzzzzz, …).'
    );
  });
});

describe('theme token names in component code', () => {
  it('reports at the policy’s severity, on the line of the read', async () => {
    const source = component('p { color: var(--so-color-brnd, red); }');
    expect(await tokenProblems(source)).toEqual([
      expect.objectContaining({
        severity: 'warning',
        line: 8,
        message: '--so-color-brnd is not a token of this theme. Did you mean --so-color-brand?'
      })
    ]);
    expect(await tokenProblems(source, { strict: true })).toEqual([expect.objectContaining({ severity: 'error' })]);
  });

  it("holds a theme's component to fallbacks only when it is checked as one", async () => {
    const source = component('p { color: var(--so-color-sparkle); }');
    expect(await tokenProblems(source)).toEqual([]);
    expect(await tokenProblems(source, { portable: true })).toEqual([
      expect.objectContaining({ message: expect.stringContaining('is not a core token') })
    ]);
  });

  it('reads inline styles in the markup, var( in any case, and ignores comments', async () => {
    expect(await tokenProblems(component('', '<p style="margin: var(--so-space-mdx)">Hi</p>'))).toHaveLength(1);
    expect(await tokenProblems(component('p { color: VAR(--so-color-brnd, red); }'))).toHaveLength(1);
    expect(await tokenProblems(component('p { color: var(--so-nope); }\na { color: var(--so-nope); }'))).toHaveLength(2);
    expect(await tokenProblems(component('/* var(--so-oops) */ p { color: red; }', '<!-- var(--so-oops) --><p>Hi</p>'))).toEqual([]);
  });

  it('checks nothing without a token list', async () => {
    expect((await checkSvelteSource(component('p { color: var(--so-nope); }'))).filter((p) => p.message.includes('not a token'))).toEqual(
      []
    );
  });

  it('is built from the project theme, so a project token counts', () => {
    const state = createStarterState('business', 'Tokens', false);
    const vars = projectTokenVars(state);
    expect(vars.has('--so-color-brand')).toBe(true);
    expect(vars.has('--so-text-h1-size')).toBe(true);
    expect(vars.has('--so-color-primary')).toBe(false);
    state.tokens.custom.push({ id: 'color.sunset', label: 'Sunset', group: 'color', value: '#f80' });
    expect(projectTokenVars(state).has('--so-color-sunset')).toBe(true);
  });
});

/** Foundation as another theme, `studio`, with an extra token and one component (its logo strip) that reads it as `read` says. */
function studio(read: string): ThemePack {
  const foundation = findTheme('foundation')!;
  const meta = metaOf(foundation, { fonts: foundation.fonts.map((f) => builtinFont(f.name)) });
  const author = createPack({
    ...meta,
    id: 'studio',
    name: 'Studio',
    version: '1.0.0',
    license: 'MIT',
    devOnly: undefined,
    tokens: [...meta.tokens, { id: 'color.sparkle', label: 'Sparkle', group: 'color', value: '#f0c' }]
  });
  const components = foundation.components.map((c) =>
    author.adopt(
      c.componentId === 'logos.strip'
        ? { ...c, source: c.source!.replace('</style>', `:global(.studio-sparkle) { color: ${read}; }\n</style>`) }
        : c
    )
  );
  return { ...buildPack(author.define(components)).pack, ...releaseAs('unsigned'), digest: 'studio' };
}

describe('theme packs', () => {
  it('bundled ones read CSS variables as the theme contract says', () => {
    // The committed releases, as the app loads them (tests/unit/setup.ts).
    expect(listThemes().map((p) => p.id)).toEqual(BUNDLED_PACK_IDS);
    for (const pack of listThemes()) expect(packTokenProblems(pack), pack.id).toEqual([]);
  });

  it("build with a component that reads the theme's extra token with a fallback, and not without one", () => {
    expect(packTokenProblems(studio('var(--so-color-sparkle, var(--so-color-brand))'))).toEqual([]);
    expect(packTokenProblems(studio('var(--so-color-sparkle)'))).toEqual([
      expect.stringMatching(/^[\w ]+ \(studio\.logos\.strip\) line \d+: --so-color-sparkle is not a core token/)
    ]);
  });

  it("refuse a theme that lacks a core token, which any theme's component reads bare", () => {
    const pack = studio('var(--so-color-sparkle, red)');
    expect(packTokenProblems({ ...pack, tokens: pack.tokens.filter((t) => t.id !== 'text.display') })).toEqual([
      'The theme defines no text.display token, which every theme must (CORE_TOKEN_IDS).'
    ]);
  });

  it('refuse a misspelt core token, fallback or not', () => {
    for (const read of ['var(--so-color-brnd)', 'var(--so-color-brnd, red)'])
      expect(packTokenProblems(studio(read)), read).toEqual([
        expect.stringContaining('--so-color-brnd is not a token of this theme. Did you mean --so-color-brand?')
      ]);
  });
});

describe('placing a component of another theme', () => {
  /** Insert Studio's numbers-and-logos pattern on a Foundation site; whether its logo strip, with `read`, was saved. */
  const place = async (read: string) => {
    registerPacks([...listThemes().filter((t) => t.source === 'bundled'), studio(read)]);
    const dir = mkdtempSync(join(tmpdir(), 'so-code-tokens-'));
    dirs.push(dir);
    const state = createStarterState('business', 'Sparkle', false);
    expect(state.site.themeId).toBe('foundation');
    const session = await ProjectSession.create(dir, state);
    try {
      const r = await session.apply(
        {
          operations: [
            { type: 'pattern.insert', owner: { kind: 'page', id: state.site.homePageId }, patternId: 'numbers-and-logos', packId: 'studio' }
          ]
        },
        { label: 'Insert', source: 'user' }
      );
      const placed = Object.values(session.state.components).some((c) => c.kind === 'code' && c.source?.includes(read));
      return { r, placed };
    } finally {
      await session.close();
    }
  };

  it("places one that reads its theme's extra token with a fallback on a site whose theme lacks it", async () => {
    const { r, placed } = await place('var(--so-color-sparkle, var(--so-color-brand))');
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(placed).toBe(true);
  });

  it('refuses one that reads an extra token bare, or a misspelt core token behind a fallback', async () => {
    const bare = await place('var(--so-color-sparkle)');
    expect(bare.r).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED', message: expect.stringContaining('--so-color-sparkle is not a token of this theme') }
    });
    expect(bare.placed).toBe(false);
    const slip = await place('var(--so-color-brnd, red)');
    expect(slip.r).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED', message: expect.stringContaining('Did you mean --so-color-brand?') }
    });
    expect(slip.placed).toBe(false);
  });
});
