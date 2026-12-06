/**
 * Opening a Find and Replace match in a post's text (#1850) selects its words in the writer, in a real browser: the
 * writer draws the text (renderArticle) and selectWords counts it as Find does, a line break as one character;
 * revealWords finds the words again when the writer's text has moved since Find read it.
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

/** The writer's text drawn fresh from `body` (with `edit` typed above it, unsaved), then `run` on its root; returns what `run` gives. */
const inWriter = <T>(body: RichText, run: string, edit = '') =>
  page.evaluate<T>(`(() => {
    const root = document.getElementById('body');
    postDom.renderArticle(root, ${JSON.stringify(body)}, { pages: {}, collections: {}, assets: { assets: {} } }, null);
    root.insertAdjacentHTML('afterbegin', ${JSON.stringify(edit)});
    return (${run})(root);
  })()`);

describe.skipIf(!browserInstalled)('selecting a match in the post writer', () => {
  beforeAll(async () => {
    const out = (await build({
      configFile: false,
      logLevel: 'silent',
      resolve: {
        alias: Object.fromEntries(
          ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'runtime'].map((d) => [`@${d}`, resolve(`src/${d}`)])
        )
      },
      build: {
        write: false,
        minify: false,
        lib: { entry: resolve('src/renderer/src/lib/post-dom.ts'), formats: ['iife'], name: 'postDom' }
      }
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
    const select = (path: string, start: number, end: number) =>
      inWriter<string>(body, `(root) => (postDom.selectWords(root.${path}, ${start}, ${end}), getSelection().toString())`);
    // "Read the " is 9 characters; the line break after "Register" is one.
    expect(await select('children[0]', 9, 32)).toBe('Driftglass Register\n476');
    expect(await select('children[0]', 29, 36)).toBe('476 now');
    expect(await select('children[1].children[1]', 4, 14)).toBe('Driftglass');
  });

  it('starts at the text when the paragraph opens with a line break, and finds words that moved', async () => {
    const reveal = (body: RichText, at: { block: number; item?: number; start: number; end: number; words: string }, edit = '') =>
      inWriter<[number, string]>(
        body,
        `(root) => { const el = postDom.revealWords(root, ${JSON.stringify(at)}); return [el ? Array.prototype.indexOf.call(root.children, el.closest('#body > *')) : -1, getSelection().toString()]; }`,
        edit
      );
    const opensWithBreak: RichText = [
      { type: 'p', spans: [{ text: '\nSee ' }, { text: 'the pier', link: { type: 'url', target: 'https://example.com/' } }] }
    ];
    expect(await reveal(opensWithBreak, { block: 0, start: 0, end: 0, words: '' })).toEqual([0, '']);
    expect(await reveal(opensWithBreak, { block: 0, start: 5, end: 13, words: 'the pier' })).toEqual([0, 'the pier']);
    const body: RichText = [
      { type: 'p', spans: [{ text: 'Intro.' }] },
      { type: 'p', spans: [{ text: 'The Driftglass Register' }] }
    ];
    // Typed in the writer and not saved yet: a paragraph above the words.
    expect(await reveal(body, { block: 1, start: 4, end: 14, words: 'Driftglass' }, '<p>New words</p>')).toEqual([2, 'Driftglass']);
    // Words no longer in the text select nothing.
    expect((await reveal(body, { block: 1, start: 4, end: 14, words: 'Seaglass' }))[0]).toBe(-1);
    // A picture's caption is not where the words went, though it holds them too.
    const withPicture: RichText = [{ type: 'image', assetId: 'as_x', alt: 'A pier', caption: 'Driftglass' }, ...body];
    expect(await reveal(withPicture, { block: 2, start: 4, end: 14, words: 'Driftglass' }, '<p>New words</p>')).toEqual([3, 'Driftglass']);
  });

  it('scrolls the selected words into view in a paragraph taller than the view', async () => {
    const long = Array.from({ length: 300 }, (_, i) => `word${i}`).join(' ');
    const body: RichText = [{ type: 'p', spans: [{ text: `${long} Driftglass end.` }] }];
    const start = long.length + 1;
    const shown = await inWriter<boolean>(
      body,
      `(root) => {
        root.style.cssText = 'height: 80px; width: 200px; overflow: auto';
        postDom.selectWords(root.children[0], ${start}, ${start + 10});
        postDom.scrollToSelection(root.children[0]);
        const r = getSelection().getRangeAt(0).getBoundingClientRect();
        const b = root.getBoundingClientRect();
        root.style.cssText = '';
        return r.top >= b.top && r.bottom <= b.bottom;
      }`
    );
    expect(shown).toBe(true);
  });
});
