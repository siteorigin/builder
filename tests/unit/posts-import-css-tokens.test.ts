/**
 * The colors and fonts a website's stylesheets declare outright (#5513): the custom properties of `:root`, and the
 * `color`, `background-color` and `font-family` of the top-level `body` and heading rules, read with no cascade, and
 * placed on the theme's styles. Whatever is malformed is skipped without failing the rest.
 */
import { describe, expect, it } from 'vitest';
import { brandTokenEntries, mergeCssDeclarations, readCssDeclarations } from '../../src/main/posts-import/css-tokens';
import { dtcgThemeTokens, mapImportTokens } from '@shared/dtcg';
import { getTheme } from '@catalogue/index';

const entries = (...css: string[]) => brandTokenEntries(mergeCssDeclarations(css.map(readCssDeclarations)));
/** The entries as `id → value`, by the style each names. */
const byId = (...css: string[]) => Object.fromEntries(entries(...css).map((e) => [e.segments.join('.'), e.value]));

describe('reading a stylesheet’s declared colors and fonts (#5513)', () => {
  it('reads the custom properties of :root, the brand and accent by their roles and the rest as colors of their own', () => {
    expect(
      byId(`:root { --brand: #C0392B; --color-accent: rgb(10, 20, 30); --sand: hsl(40 50% 80%); --gap: 12px; --size: red blue; }`)
    ).toEqual({ 'color.brand': '#c0392b', 'color.accent': '#0a141e', 'color.sand': '#e6d5b3' });
  });

  it('reads the body’s text color, background and font, and a heading’s font and color', () => {
    const read = byId(`
      body { color: #222; background-color: white; font-family: "Open Sans", Helvetica, sans-serif; }
      h2 { font-family: 'Georgia', serif; }
      h1, h3 { color: #b00; font-family: Playfair Display, serif; }`);
    expect(read).toEqual({
      'color.text': '#222222',
      'color.background': '#ffffff',
      'font.body': ['Open Sans', 'Helvetica', 'sans-serif'],
      // h1 comes before h2: the first level that names one.
      'font.display': ['Playfair Display', 'serif'],
      'color.heading': '#bb0000'
    });
  });

  it('follows a whole-value var() through the root’s properties, and gives up on a loop or a missing one', () => {
    const read = byId(`
      :root { --ink: #101010; --paper: var(--ink); --loop-a: var(--loop-b); --loop-b: var(--loop-a); }
      body { color: var(--ink); background-color: var(--paper); font-family: var(--nope); }
      h1 { color: var(--loop-a); }
      h2 { color: var(--gone, #0f0); }`);
    expect(read['color.text']).toBe('#101010');
    expect(read['color.background']).toBe('#101010');
    expect(read['font.body']).toBeUndefined();
    expect(read['color.heading']).toBe('#00ff00');
  });

  it('takes the declaration the cascade would at one level: the last, and !important over a later one', () => {
    expect(byId('body { color: red; } body { color: blue; }')['color.text']).toBe('#0000ff');
    expect(byId('body { color: red !important; } body { color: blue; }')['color.text']).toBe('#ff0000');
    // A later sheet wins over an earlier one.
    expect(byId('body { color: red; }', 'body { color: blue; }')['color.text']).toBe('#0000ff');
  });

  it('reads only the rules at the top: not a media query, a nested rule, a class, a descendant or a shorthand', () => {
    expect(
      byId(`
        @media print { body { color: red; } :root { --brand: #f00; } }
        @font-face { font-family: X; color: red; }
        .dark body { color: #111; }
        body.home { color: #222; }
        body p { color: #333; }
        body { background: #444; font: 16px Arial; color: transparent; }
        h1 { color: rgba(0, 0, 0, .5); }
        .card { --brand: #555; }`)
    ).toEqual({});
    // A rule nested in the body's own is not the body's.
    expect(byId('body { color: #123456; .x { color: red; } & p { color: blue } }')).toEqual({ 'color.text': '#123456' });
  });

  it('skips what is malformed and reads on', () => {
    const css = `/* unclosed ; { */ :root { --brand: #123456; --bad: ; --also bad; brand: #fff }
      body { color: ; background-color: #fff; font-family: ; } }}} @import url(x.css);
      h2 { color: nonsense(; } h3 { font-family: "Unclosed, serif; }
      p { color: red `;
    expect(() => readCssDeclarations(css)).not.toThrow();
    const read = byId(css);
    expect(read['color.brand']).toBe('#123456');
    expect(read['color.background']).toBe('#ffffff');
    expect(read['font.display']).toBeUndefined();
    // A rule that never closes runs to the end of the sheet and takes only what it declared.
    expect(byId('body { color: #fff; h1 { color: red }\n')).toEqual({ 'color.text': '#ffffff' });
    expect(byId('body { color: #00', '', '\u0000{{{{', 'x'.repeat(2_000_000))).toEqual({});
    expect(byId(`body { color: #fff; ${'{'.repeat(50_000)}`)).toEqual({ 'color.text': '#ffffff' });
  });

  it('reads names the language’s own objects have as the custom properties they are', () => {
    const read = byId(
      ':root { --constructor: red; --toString: #00f; --font-constructor: Georgia; --font-hasOwnProperty: Arial; --__proto__: #0f0 }'
    );
    expect(read).toEqual({
      'color.constructor': '#ff0000',
      'color.tostring': '#0000ff',
      'font.constructor': ['Georgia'],
      'font.hasownproperty': ['Arial']
    });
  });

  it('is not multiplied by a selector list that repeats, and stays bounded on a hostile sheet', () => {
    const many = `${Array(5000).fill('body').join(', ')} { color: #111; background-color: #222; font-family: Arial }`;
    expect(readCssDeclarations(many).list.length).toBeLessThanOrEqual(5000);
    expect(byId(many)['color.text']).toBe('#111111');
    const sheet = `body { color: #123; }\n`.repeat(40_000);
    const started = Date.now();
    expect(byId(sheet)['color.text']).toBe('#112233');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('is not thrown off by an address with a brace, a selector function or an escape before a comment', () => {
    expect(byId('.a { background: url(/a{.png) } body { color: #111 }')['color.text']).toBe('#111111');
    expect(byId(':is(.x, body, .y) { color: #222 }')).toEqual({});
    expect(byId('.a::after { content: "\\"" } /* } */ body { color: #333 }')['color.text']).toBe('#333333');
    expect(byId('p { content: \\" } /* { */ body { color: #444 }')['color.text']).toBe('#444444');
  });

  it('keeps an earlier readable declaration when a later one is not, and reads var() fallbacks', () => {
    expect(byId('body { color: #222; color: bogus; font-family: Arial,,serif; }')).toEqual({ 'color.text': '#222222' });
    expect(byId('body { color: var(--missing, rgb(255 0 0)); background-color: var(--ink, #0f0) } :root { --ink: initial }')).toEqual({
      'color.text': '#ff0000',
      'color.background': '#00ff00'
    });
    expect(byId('h1 { background-color: #eee }')['color.heading-background']).toBe('#eeeeee');
    expect(byId(':root { --font-mono: Menlo, monospace }')['font.mono']).toEqual(['Menlo', 'monospace']);
  });

  it('reads nested selector functions whole, and a hostile sheet of openers or repeats in bounded time', () => {
    expect(byId(':is(.x:not(.y), body, .z) > p { color: red }')).toEqual({});
    expect(byId(':is(.x:not(.y), body) { color: red } body { color: #111 }')['color.text']).toBe('#111111');
    const started = Date.now();
    expect(byId('('.repeat(500_000) + ' body { color: #fff }')).toEqual({});
    expect(byId('body { color: var(--a) }\n:root { --a: var(--a) }\n'.repeat(20_000))).toEqual({});
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('follows each custom property once, however many name a loop, and charges a long string against its budget', () => {
    const loop = ':root { --a: var(--b); --a: var(--b); --a: var(--b); --b: var(--a); --b: var(--a); --b: var(--a) }';
    const aliases = Array.from({ length: 3000 }, (_, i) => `--x${i}: var(--a);`).join(' ');
    const started = Date.now();
    expect(byId(`${loop} :root { ${aliases} } body { color: var(--x1) }`)).toEqual({});
    expect(byId(`${'("'.repeat(2000)}${'x'.repeat(100_000)}" body { color: #fff }`)).toEqual({});
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('follows each custom property once, so a long chain, repeated declarations and a deep one cost no more than their length', () => {
    const chain = Array.from({ length: 30 }, (_, i) => `--v${i}: var(--v${i + 1}); --v${i}: var(--v${i + 1});`).join(' ');
    const css = `:root { ${chain} --v30: #123456; --brand: var(--v0) } body { color: var(--v0) }`;
    const started = Date.now();
    expect(byId(css)).toMatchObject({ 'color.text': '#123456', 'color.brand': '#123456' });
    const deep = Array.from({ length: 4000 }, (_, i) => `--w${i}: var(--w${i + 1});`).join(' ');
    expect(() => byId(`:root { ${deep} --w4000: #fff } body { color: var(--w0) }`)).not.toThrow();
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('leaves sizes and weights out of the fonts, and a number out of a family', () => {
    expect(byId(':root { --font-size-lg: 18px; --font-weight-bold: 700; --font-body: Georgia } body { font-family: 123 }')).toEqual({
      'font.body': ['Georgia']
    });
    expect(byId('body { font-family: Arial; font-family: 123 }')['font.body']).toEqual(['Arial']);
  });

  it('keeps the most of its own colors, and ignores a value longer than a style holds', () => {
    const vars = Array.from({ length: 40 }, (_, i) => `--c${i}: #${String(i).padStart(2, '0')}0000;`).join(' ');
    expect(Object.keys(byId(`:root { ${vars} }`))).toHaveLength(12);
    expect(byId(`body { font-family: ${'a'.repeat(500)}; }`)).toEqual({});
  });
});

describe('placing the declared colors and fonts on the theme’s styles (#5513)', () => {
  it('sets the theme styles they name and adds the rest as the author’s own', () => {
    const theme = dtcgThemeTokens(getTheme('foundation').tokens, {});
    const e = entries(
      `:root { --brand: #C0392B; --sand: #e6d9b3; } body { color: #222; font-family: Georgia, serif; } h1 { font-family: "Helvetica Neue", Arial }`
    );
    const read = mapImportTokens(e, e.length, theme);
    expect(read.skipped).toEqual([]);
    expect(read.styles.overrides).toMatchObject({
      'color.brand': '#c0392b',
      'color.text': '#222222',
      'font.body': expect.stringContaining('Georgia'),
      'font.display': expect.stringContaining('Helvetica Neue')
    });
    expect(read.styles.custom.map((c) => [c.group, c.value])).toEqual([['color', '#e6d9b3']]);
  });
});
