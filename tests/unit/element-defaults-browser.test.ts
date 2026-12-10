/**
 * The site's element defaults (#5386) as a real browser draws them over Foundation's stylesheet: they take over from
 * the theme's own element rules, every element's own styles win over them, a dark section keeps the colour it draws
 * on it, rich text keeps its own colour for its links, a bare anchor keeps the theme's look, and a stronger focus ring
 * is only ever thicker.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, generateTokensCss, themeCss } from '@generator/index';
import { definitionRules, emitRules } from '@generator/style-rules';

const browserInstalled = existsSync(chromium.executablePath());

const starter = () => createStarterState('blank', 'Element Defaults', false, 'foundation');
const set = (tag: string, patch: Record<string, unknown> | null) =>
  ({ type: 'token.setElementDefault', tag, patch }) as unknown as EditOperation;

/** Elements' own styles, as the site's stylesheets write them after theme.css: one class each. */
const OWN = [
  '.so-n-own { font-size: 40px; color: rgb(1, 2, 3); }',
  '.so-n-plain { text-decoration-line: none; }',
  // An author's class from the site's Custom CSS, on a heading a code component writes in its own rich text.
  '.also-heading { font-size: 41px; }',
  // The shell header's notice band, as its theme paints it.
  '.so-header__notice { background: var(--so-color-brand); color: var(--so-color-on-brand); }'
].join('\n');

/** A box on the home page its author coloured, light words on a dark ground, written by the generator itself. */
const OWNER = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
const withBox = (s: ProjectState) =>
  applyOperations(s, [
    { type: 'node.insert', newNodeId: 'n_sec', owner: OWNER(s), parentId: null, componentId: 'layout.section' },
    { type: 'node.insert', owner: OWNER(s), parentId: 'n_sec', slot: 'content', primitive: 'container', newNodeId: 'n_box' },
    { type: 'node.setStyle', owner: OWNER(s), nodeId: 'n_box', scope: 'base', property: 'color', value: { token: 'color.on-inverse' } },
    { type: 'node.setStyle', owner: OWNER(s), nodeId: 'n_box', scope: 'base', property: 'background', value: { token: 'color.inverse' } }
  ] as EditOperation[]).state;
const boxRule = (s: ProjectState) => {
  for (const [path, text] of generateProject(s))
    if (path.endsWith('.css') && typeof text === 'string') {
      const m = /\.so-n-n_box \{[^}]*\}/.exec(text);
      if (m) return m[0];
    }
  return '';
};

/**
 * A heading of the site's own design, inserted while the site gave Heading 2 a style of its own, as the source of the
 * design converted to code writes it (its scoped rule as the page gets it): the same whatever the site's styles are.
 */
const CONVERTED = (() => {
  const made = applyOperations(starter(), [
    { type: 'component.create', definitionId: 'proj.promo-aaaaa', name: 'Promo' } as unknown as EditOperation,
    set('h2', { textStyle: { token: 'text.h3' } })
  ]).state;
  const root = made.components['proj.promo-aaaaa'].tree!.rootIds[0];
  const owner = { kind: 'component' as const, id: 'proj.promo-aaaaa' };
  const s = applyOperations(made, [
    { type: 'node.insert', owner, parentId: root, primitive: 'heading', newNodeId: 'n_conv' }
  ] as EditOperation[]).state;
  return emitRules(definitionRules(s, s.components['proj.promo-aaaaa'], true)).replace(/:global\(([^)]*)\)/g, '$1');
})();

const html = (s: ProjectState) => `<!doctype html><html><head><meta charset="utf-8"><style>
${generateTokensCss(s)}
${themeCss(s)}
${OWN}
${boxRule(s)}
${CONVERTED}
</style></head><body>
<span id="ref-h4" style="font-size: var(--so-text-h4-size)">x</span>
<span id="ref-h2" style="font-size: var(--so-text-h2-size); font-family: var(--so-text-h2-family); font-weight: var(--so-text-h2-weight)">x</span>
<span id="ref-body" style="font-size: var(--so-text-body-size)">x</span>
<span id="ref-brand" style="color: var(--so-color-brand)">x</span>
<span id="ref-muted" style="color: var(--so-color-muted)">x</span>
<span id="ref-accent" style="color: var(--so-color-accent)">x</span>
<span id="ref-text" style="color: var(--so-color-text)">x</span>
<span id="ref-on-inverse" style="color: var(--so-color-on-inverse)">x</span>
<span id="ref-on-brand" style="color: var(--so-color-on-brand)">x</span>
<h2 id="h">Heading</h2>
<h2 id="h-own" class="so-n-own">Its own</h2>
<h2 id="conv-h" class="so-proj-promo_aaaaa__n_conv">Converted</h2>
<p id="p">Paragraph</p>
<div class="so-rich" id="rich"><p id="rich-p">Rich</p><h2 id="rich-h">Rich heading</h2><p><a class="so-link" id="rich-a" href="#a">link</a></p></div>
<div class="so-rich so-n-own" id="rich-own"><p id="rich-own-p">Rich</p><p><a class="so-link" id="rich-own-a" href="#b">link</a></p></div>
<a class="so-link so-n-link so-placed-link" id="link" href="#c">Link</a>
<a class="so-link so-n-plain so-placed-link" id="link-plain" href="#g">Plain</a>
<div role="tablist"><button class="so-link so-n-tab so-placed-link" id="tab-on" role="tab" aria-selected="true">One</button><button class="so-link so-n-tab2 so-placed-link" id="tab-off" role="tab" aria-selected="false">Two</button></div>
<button class="so-link so-n-toggle so-placed-link" id="toggle-on" aria-pressed="true">Grid</button>
<button class="so-link so-n-toggle2 so-placed-link" id="toggle-off" aria-pressed="false">List</button>
<p id="p-with-a">Read <a class="so-link so-placed-link" id="p-a" href="#h">this</a> first.</p>
<span class="so-n-line">Call <a class="so-link so-placed-link" id="span-a" href="#i">us</a> today.</span>
<ul><li class="so-n-item"><span class="so-n-w1">Read the</span> <a class="so-link so-n-l1 so-placed-link" id="li-a" href="#j">terms</a></li><li class="so-n-item2"><a class="so-link so-n-l2 so-placed-link" id="li-first-a" href="#k">Terms</a> <strong class="so-n-w2">apply</strong></li><li class="so-n-item3"><a class="so-link so-x_card__l3 so-placed-link" id="li-only-a" href="#l">Menu</a></li></ul>
<div class="so-n-row2"><small class="so-n-w4">Or</small> <a class="so-link so-n-l5 so-placed-link" id="small-a" href="#o">call</a></div>
<div class="so-n-row3"><a class="so-link so-n-l6 so-placed-link" id="cite-a" href="#p">Read</a> <cite class="so-n-w5">the guide</cite></div>
<div class="so-n-row"><strong class="so-n-w3">Note:</strong> <a class="so-link so-n-l4 so-placed-link" id="div-a" href="#m">details</a></div>
<div class="terms">Read <a class="so-link so-terms__link so-o-x1" id="code-a" href="#n">the terms</a> first.</div>
<div class="so-rich"><h2 class="so-n-placed" id="rich-placed-h">Placed in rich text</h2><h2 class="also-heading" id="rich-also-h">Its own class</h2></div>
<div class="so-header__notice"><p id="notice-p">Open late on Fridays.</p></div>
<div class="so-n-n_box"><h2 id="box-h">In a box</h2><p id="box-p">In a box</p><div class="so-rich"><h3 id="box-rich-h">In a box</h3></div>
  <section class="band band--tone-brand" style="background: rgb(255, 255, 255); color: rgb(9, 9, 9)"><h2 id="box-band-h">A band in it</h2></section>
</div>
<a id="bare" href="#d">Bare</a>
<a class="so-btn so-btn--primary" id="btn" href="#e">Button</a>
<button id="native" type="button">Native</button>
<section class="hero hero--tone-inverse" style="background: #000">
  <h2 id="h-inverse">On dark</h2><p id="p-inverse">On dark</p><a class="so-link" id="link-inverse" href="#f">On dark</a>
</section>
</body></html>`;

/** A computed style of one element. A script string: the test files are type-checked without the DOM library. */
const css = (p: Page, id: string, prop: string) =>
  p.evaluate<string>(`getComputedStyle(document.getElementById(${JSON.stringify(id)})).getPropertyValue(${JSON.stringify(prop)})`);

describe.skipIf(!browserInstalled)('element defaults in the browser', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
  }, 20000);

  afterAll(async () => {
    await browser?.close();
  });

  it("draws Foundation's own look while the site has none", async () => {
    await page.setContent(html(starter()));
    // Foundation's headings take their size from the text around them.
    expect(await css(page, 'h', 'font-size')).toBe(await css(page, 'ref-body', 'font-size'));
    expect(await css(page, 'link', 'text-decoration-line')).toBe('underline');
    // A heading converted to code that followed the site's style takes the theme's style for its level.
    for (const prop of ['font-size', 'font-family', 'font-weight'])
      expect(await css(page, 'conv-h', prop), prop).toBe(await css(page, 'ref-h2', prop));
    expect(await css(page, 'conv-h', 'font-size')).not.toBe(await css(page, 'ref-body', 'font-size'));
  });

  it("takes over from the theme's element rules, and loses to every element's own styles", async () => {
    const s = applyOperations(withBox(starter()), [
      set('h2', { textStyle: { token: 'text.h4' }, color: { token: 'color.brand' } }),
      set('p', { color: { token: 'color.muted' } }),
      set('a', { color: { token: 'color.accent' }, underline: 'hover', focus: 'strong' }),
      set('button', { focus: 'strong' })
    ]).state;
    await page.setContent(html(s));
    const ref = (id: string, prop: string) => css(page, id, prop);
    expect(await css(page, 'h', 'font-size')).toBe(await ref('ref-h4', 'font-size'));
    expect(await css(page, 'h', 'color')).toBe(await ref('ref-brand', 'color'));
    expect(await css(page, 'p', 'color')).toBe(await ref('ref-muted', 'color'));
    // An element's own class wins.
    expect(await css(page, 'h-own', 'font-size')).toBe('40px');
    // A heading converted to code follows the site's style for its tag as it changes, as its colour does.
    expect(await css(page, 'conv-h', 'font-size')).toBe(await ref('ref-h4', 'font-size'));
    expect(await css(page, 'conv-h', 'color')).toBe(await ref('ref-brand', 'color'));
    // Foundation's Heading 4 takes its family, line height and tracking from the text around it: so does the converted
    // heading, as the heading the site's rule styles does, never the theme's Heading 2.
    for (const prop of ['font-family', 'font-weight', 'line-height', 'letter-spacing', 'text-transform'])
      expect(await css(page, 'conv-h', prop), prop).toBe(await css(page, 'h', prop));
    expect(await css(page, 'conv-h', 'font-family')).not.toBe(await css(page, 'ref-h2', 'font-family'));
    expect(await css(page, 'h-own', 'color')).toBe('rgb(1, 2, 3)');
    // Rich text: its paragraphs follow the default through the rich text, whose own colour wins and reaches its links.
    expect(await css(page, 'rich-p', 'color')).toBe(await ref('ref-muted', 'color'));
    expect(await css(page, 'rich-a', 'color')).toBe(await ref('ref-muted', 'color'));
    expect(await css(page, 'rich-own-p', 'color')).toBe('rgb(1, 2, 3)');
    expect(await css(page, 'rich-own-a', 'color')).toBe('rgb(1, 2, 3)');
    expect(await css(page, 'rich-h', 'font-size')).toBe(await ref('ref-h4', 'font-size'));
    expect(await css(page, 'rich-h', 'color')).toBe(await ref('ref-brand', 'color'));
    // A heading of the page placed in rich text (a code component's slot) takes the heading default as anywhere else.
    expect(await css(page, 'rich-placed-h', 'font-size')).toBe(await ref('ref-h4', 'font-size'));
    expect(await css(page, 'rich-placed-h', 'color')).toBe(await ref('ref-brand', 'color'));
    // An author's own class on a heading in rich text wins, as anywhere else.
    expect(await css(page, 'rich-also-h', 'font-size')).toBe('41px');
    // The words on the shell header's notice keep the notice's colour.
    expect(await css(page, 'notice-p', 'color')).toBe(await ref('ref-on-brand', 'color'));
    // A box its author coloured keeps that colour for the headings and paragraphs inside it, rich text's too, and a
    // band inside it that draws its own colour keeps that one: the nearest colour wins, as it would without defaults.
    expect(boxRule(s)).toContain('--so-own-ink: currentColor');
    for (const id of ['box-h', 'box-p', 'box-rich-h']) expect(await css(page, id, 'color'), id).toBe(await ref('ref-on-inverse', 'color'));
    expect(await css(page, 'box-band-h', 'color')).toBe('rgb(9, 9, 9)');
    // A link standing on its own takes the colour and is underlined only under the pointer or keyboard focus; one in
    // running text keeps its underline; a bare anchor keeps the theme's colour.
    expect(await css(page, 'link', 'color')).toBe(await ref('ref-accent', 'color'));
    expect(await css(page, 'link', 'text-decoration-line')).toBe('none');
    expect(await css(page, 'rich-a', 'text-decoration-line')).toBe('underline');
    expect(await css(page, 'p-a', 'text-decoration-line')).toBe('underline');
    expect(await css(page, 'span-a', 'text-decoration-line')).toBe('underline');
    // Beside words of their own in a list item, before or after them, too; alone in one, it stands on its own.
    expect(await css(page, 'li-a', 'text-decoration-line')).toBe('underline');
    expect(await css(page, 'li-first-a', 'text-decoration-line')).toBe('underline');
    expect(await css(page, 'li-only-a', 'text-decoration-line')).toBe('none');
    // The theme's underline marking a selected tab or a pressed toggle stays.
    expect(await css(page, 'tab-on', 'text-decoration-line')).toBe('underline');
    expect(await css(page, 'toggle-on', 'text-decoration-line')).toBe('underline');
    expect(await css(page, 'tab-off', 'text-decoration-line')).toBe('none');
    expect(await css(page, 'toggle-off', 'text-decoration-line')).toBe('none');
    expect(await css(page, 'div-a', 'text-decoration-line')).toBe('underline');
    expect(await css(page, 'small-a', 'text-decoration-line')).toBe('underline');
    expect(await css(page, 'cite-a', 'text-decoration-line')).toBe('underline');
    // A code component's link may sit among its markup's own words, which no selector sees: it keeps its underline.
    expect(await css(page, 'code-a', 'text-decoration-line')).toBe('underline');
    expect(await css(page, 'bare', 'color')).toBe(await ref('ref-text', 'color'));
    await page.focus('#link');
    expect(await css(page, 'link', 'text-decoration-line')).toBe('underline');
    // An element's own "no underline" holds under focus too.
    await page.focus('#link-plain');
    expect(await css(page, 'link-plain', 'text-decoration-line')).toBe('none');
    await page.evaluate('document.activeElement.blur()');
    await page.hover('#link');
    expect(await css(page, 'link', 'text-decoration-line')).toBe('underline');
    // On a dark section, the colour the section draws on it, never the default's.
    for (const id of ['h-inverse', 'p-inverse', 'link-inverse'])
      expect(await css(page, id, 'color')).toBe(await ref('ref-on-inverse', 'color'));
  });

  it('draws a thicker focus ring in the theme’s colour and style, never none', async () => {
    const s = applyOperations(starter(), [set('a', { focus: 'strong' }), set('button', { focus: 'strong' })]).state;
    await page.setContent(html(s));
    for (const id of ['link', 'btn', 'native']) {
      await page.focus(`#${id}`);
      expect(await css(page, id, 'outline-style')).toBe('solid');
      expect(await css(page, id, 'outline-width')).toBe('3px');
    }
    // Without the choice, the theme's own ring.
    await page.setContent(html(starter()));
    await page.focus('#native');
    expect(await css(page, 'native', 'outline-width')).toBe('2px');
  });
});
