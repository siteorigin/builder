/**
 * The Carousel as the server writes it (#2334): before the page's script has measured the list, nothing says it
 * scrolls, so a list that fits (one slide, or three in a row of three) is not a tab stop in the static page.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';

const roots: string[] = [];
afterAll(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** Home of a blank site with a Carousel of `count` slides at the top, server-rendered as the exported site renders it. */
async function renderCarousel(count: number): Promise<string> {
  const start = createStarterState('blank', 'Slides', false);
  const owner = { kind: 'page' as const, id: start.site.homePageId };
  const slides = Array.from({ length: count }, (_, i) => ({ caption: `Slide ${i + 1}`, image: { assetId: null, alt: '' } }));
  const { state } = applyOperations(start, [
    { type: 'node.insert', owner, parentId: null, index: 0, componentId: 'media.carousel', props: { slides } }
  ]);
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), 'carousel-ssr-'));
  roots.push(dir);
  const stubs: Record<string, string> = {
    '$app/paths': 'export const resolve = (p) => p; export const asset = (p) => p; export const base = "";\n',
    '$app/navigation':
      'export const beforeNavigate = () => {}; export const afterNavigate = () => {}; export const onNavigate = () => {};\n',
    '$app/state':
      'export const page = { url: new URL("https://example.com/"), status: 200, error: null, params: {}, data: {}, route: { id: "/" } };\n'
  };
  const stubFiles = Object.fromEntries(
    Object.entries(stubs).map(([name, code]) => {
      const file = join(dir, `${name.replace(/\W/g, '-')}.js`);
      writeFileSync(file, code);
      return [name, file];
    })
  );
  for (const [path, source] of generateProject(state)) {
    if (!path.startsWith('src/') || !/\.(svelte|js)$/.test(path)) continue;
    const out = join(dir, path.endsWith('.svelte') ? `${path}.js` : path);
    mkdirSync(dirname(out), { recursive: true });
    let code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true }).js.code : source;
    code = code
      .replace(/^import (["'])[^"'\n]+\.css\1;?$/gm, '')
      .replace(/(["'])([^"'\n]+?\.svelte)\1/g, '$1$2.js$1')
      .replace(/^\s*import\s+(["'])[^"'\n]+\.css\1;?$/gm, '');
    for (const [name, file] of Object.entries(stubFiles))
      code = code.split(JSON.stringify(name)).join(JSON.stringify(file)).split(`'${name}'`).join(JSON.stringify(file));
    writeFileSync(out, code);
  }
  const Page = (await import(/* @vite-ignore */ join(dir, 'src/routes/+page.svelte.js'))).default as Component<Record<string, unknown>>;
  return render(Page, { props: { children: () => {} } }).body;
}

/** The carousel's list element's opening tag. */
const listTag = (html: string) => /<ul\b[^>]*class="[^"]*so-carousel__list[^"]*"[^>]*>/.exec(html)?.[0];

describe('the Carousel as the server writes it', () => {
  for (const count of [1, 3, 6]) {
    it(`is no tab stop before its script has measured it, with ${count} slide${count === 1 ? '' : 's'}`, async () => {
      const html = await renderCarousel(count);
      const tag = listTag(html);
      expect(tag).toBeDefined();
      expect(html).toContain(`Slide ${count}`);
      expect(tag).not.toMatch(/tabindex/);
    });
  }
});
