/**
 * A Heading 4 inside text (#4183), as a real browser draws Foundation's stylesheet over a site's tokens: left as the
 * theme has it, it is a step above the text around it in that text's own font, leading and spacing, as it was before
 * it had a text style; set in Site styles, it follows the style; and right-to-left text drops its spacing and case.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { generateTokensCss } from '@generator/index';

const browserInstalled = existsSync(chromium.executablePath());

const starter = () => createStarterState('business', 'Heading Four', false);
/** An edit as the engine applies it; one it refuses throws. */
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const setH4 = (s: ProjectState, value: Record<string, unknown>) => apply(s, [{ type: 'token.set', tokenId: 'text.h4', value }]);

/** A post's text in the theme's own type, and a text block given a font, size, leading and spacing of its own. */
const html = (s: ProjectState, dir: 'ltr' | 'rtl' = 'ltr') => `<!doctype html><html dir="${dir}"><head><meta charset="utf-8"><style>
${generateTokensCss(s)}
${getTheme(s.site.themeId).baseCss}
</style></head><body>
<div class="so-rich" id="post"><p>Text.</p><h4 id="post-h4">A subheading</h4></div>
<div class="so-rich" id="own" style="font-family: Georgia, serif; font-size: 24px; line-height: 32px; letter-spacing: 2px; text-transform: uppercase">
  <p>Text.</p><h4 id="own-h4">A subheading</h4>
</div>
<p id="display" style="font-family: var(--so-font-display)">Display</p>
</body></html>`;

interface Drawn {
  family: string;
  size: number;
  lineHeight: number;
  weight: string;
  tracking: string;
  transform: string;
}

/** An element's type as the browser computed it. A script string: the test files are type-checked without the DOM library. */
const drawn = (p: Page, id: string) =>
  p.evaluate<Drawn>(`(() => {
    const s = getComputedStyle(document.getElementById(${JSON.stringify(id)}));
    return { family: s.fontFamily, size: parseFloat(s.fontSize), lineHeight: parseFloat(s.lineHeight), weight: s.fontWeight, tracking: s.letterSpacing, transform: s.textTransform };
  })()`);

describe.skipIf(!browserInstalled)('a Heading 4 inside text', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
  }, 20000);

  afterAll(async () => {
    await browser?.close();
  });

  it('is a step above the text around it, in its font, leading and spacing, left as the theme has it', async () => {
    const s = starter();
    expect(generateTokensCss(s)).toMatch(/--so-text-h4-size: 1\.05em;/);
    await page.setContent(html(s));
    for (const box of ['post', 'own']) {
      const text = await drawn(page, box);
      const h4 = await drawn(page, `${box}-h4`);
      expect(h4.size, box).toBeCloseTo(text.size * 1.05, 1);
      expect(h4.family, box).toBe(text.family);
      expect(h4.weight, box).toBe('600');
      expect(h4.tracking, box).toBe(text.tracking);
      expect(h4.transform, box).toBe(text.transform);
      // The text's leading: a length as it is, a bare number times the heading's own size.
      expect(h4.lineHeight / (box === 'own' ? 1 : h4.size), box).toBeCloseTo(text.lineHeight / (box === 'own' ? 1 : text.size), 2);
    }
    expect(await drawn(page, 'own-h4')).toMatchObject({ family: 'Georgia, serif', tracking: '2px', transform: 'uppercase' });
  });

  it('follows the Heading 4 text style once the site sets it, and can take the font of its text again', async () => {
    let s = setH4(starter(), {
      family: { token: 'font.display' },
      size: '1.5rem',
      lineHeight: '1.2',
      weight: 700,
      tracking: '0.02em',
      transform: 'uppercase'
    });
    await page.setContent(html(s));
    const display = (await drawn(page, 'display')).family;
    for (const id of ['post-h4', 'own-h4']) {
      expect(await drawn(page, id), id).toMatchObject({
        family: display,
        size: 24,
        lineHeight: 28.8,
        weight: '700',
        tracking: '0.48px',
        transform: 'uppercase'
      });
    }
    // Back to the surrounding text's font, keeping the rest of the change.
    s = setH4(s, { family: 'inherit' });
    expect(s.tokens.overrides['text.h4']).toMatchObject({ family: 'inherit', size: '1.5rem' });
    await page.setContent(html(s));
    expect(await drawn(page, 'own-h4')).toMatchObject({
      family: 'Georgia, serif',
      size: 24,
      lineHeight: 28.8,
      weight: '700',
      tracking: '0.48px',
      transform: 'uppercase'
    });
    // And back to the surrounding text's case: a post's text as typed, the block's own in capitals.
    s = setH4(s, { transform: 'inherit' });
    expect(s.tokens.overrides['text.h4']).toMatchObject({ transform: 'inherit' });
    await page.setContent(html(s));
    expect((await drawn(page, 'post-h4')).transform).toBe('none');
    expect((await drawn(page, 'own-h4')).transform).toBe('uppercase');
  });

  it('drops its letter spacing and capitals in right-to-left text, as every text style does', async () => {
    const s = setH4(starter(), { tracking: '0.1em', transform: 'uppercase' });
    await page.setContent(html(s));
    expect(await drawn(page, 'post-h4')).toMatchObject({ tracking: '1.68px', transform: 'uppercase' });
    await page.setContent(html(s, 'rtl'));
    const h4 = await drawn(page, 'post-h4');
    expect(['normal', '0px']).toContain(h4.tracking);
    expect(h4.transform).toBe('none');
  });
});
