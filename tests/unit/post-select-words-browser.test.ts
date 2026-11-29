/**
 * Opening a Find and Replace match in a post's text (#1850) selects its words in the writer, in a real browser: the
 * writer draws the text (renderArticle) and selectWords counts it as Find does, a line break as one character.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RichText } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());

let browser: Browser;
let page: Page;

describe.skipIf(!browserInstalled)('selecting a match in the post writer', () => {
  beforeAll(async () => {
    const out = (await build({
      configFile: false,
      logLevel: 'silent',
      resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'runtime'].map((d) => [`@${d}`, resolve(`src/${d}`)])) },
      build: { write: false, minify: false, lib: { entry: resolve('src/renderer/src/lib/post-dom.ts'), formats: ['iife'], name: 'postDom' } }
    })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
    const script = (Array.isArray(out) ? out[0] : out).output[0].code;
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    await page.setContent(`<!doctype html><div id="body" contenteditable="true"></div><script>${script}</script>`);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it('selects the words of a paragraph or list item, across formatting and line breaks', async () => {
    const body: RichText = [
      { type: 'p', spans: [{ text: 'Read the ' }, { text: 'Driftglass', strong: true }, { text: ' Register\n476 now' }] },
      { type: 'ul', items: [[{ text: 'one' }], [{ text: 'Two ' }, { text: 'Driftglass', em: true }]] }
    ];
    const select = (block: number, item: number | null, start: number, end: number) =>
      page.evaluate(
        ([body, block, item, start, end]) => {
          const root = document.getElementById('body')!;
          const w = window as unknown as { postDom: { renderArticle: (...a: unknown[]) => void; selectWords: (el: Element, s: number, e: number) => void } };
          w.postDom.renderArticle(root, body, { pages: {}, collections: {}, assets: { assets: {} } }, null);
          const b = root.children[block as number];
          w.postDom.selectWords(item === null ? b : b.children[item as number], start as number, end as number);
          return getSelection()!.toString();
        },
        [body, block, item, start, end] as const
      );
    // "Read the " is 9 characters; the line break after "Register" is one.
    expect(await select(0, null, 9, 32)).toBe('Driftglass Register\n476');
    expect(await select(0, null, 29, 36)).toBe('476 now');
    expect(await select(1, 1, 4, 14)).toBe('Driftglass');
  });
});
