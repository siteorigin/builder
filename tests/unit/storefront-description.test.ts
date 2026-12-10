/**
 * A product's and a collection's description as their templates show it (#3555): the merchant's paragraphs, lists and
 * links, read from `descriptionHtml` without trusting it, the same as Product details shows them. The page's
 * description for search engines stays plain text.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import type { ProjectState } from '@shared/types';
import type { Collection, Product } from '@shared/shopify/operations';
import { createStarterState } from '@catalogue/starters';
import { listThemes, registerPacks } from '@catalogue/index';
import { generateProject } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { RICHTEXT_SVELTE } from '@generator/runtime-files';
import { storefrontTemplate } from '@engine/storefront-templates';
import { listProps, productProps, shownDescription, storefrontHead, type StorefrontSite } from '@shared/storefront';
import collectionAnswer from './fixtures/shopify/collection.json';
import productAnswer from './fixtures/shopify/product.multi-variant.json';

const SITE: StorefrontSite = {
  name: 'Harbour Lane',
  description: 'A shop by the sea.',
  url: 'https://harbour.example',
  image: null,
  locale: 'en-US',
  noindex: false
};
const WORDS = {
  home: 'Home',
  storeShop: 'Shop',
  storeInStock: 'In stock',
  storeSoldOut: 'Sold out',
  storeFrom: 'From {price}',
  storeWas: 'Was {price}',
  storeEmpty: 'Nothing yet',
  storeNone: 'None match “{query}”',
  storeMore: 'More',
  searchButton: 'Search'
};

/** The issue's description: two paragraphs, a bulleted list and a link, as Shopify gives it with its plain text. */
const HTML =
  '<p>Crafted from organic cotton, with a relaxed fit.</p>\n<ul>\n<li>100% organic cotton</li>\n<li>Crew neckline</li>\n<li>Machine wash cold</li>\n</ul>\n<p><a href="https://harbour.example/pages/size-guide">See the size guide</a>.</p>';
const PLAIN = 'Crafted from organic cotton, with a relaxed fit. 100% organic cotton Crew neckline Machine wash cold See the size guide.';
const LINK = { href: 'https://harbour.example/pages/size-guide', rel: 'noopener nofollow' };
const SHOWN = [
  { type: 'p', spans: [{ text: 'Crafted from organic cotton, with a relaxed fit.' }] },
  { type: 'ul', items: [[{ text: '100% organic cotton' }], [{ text: 'Crew neckline' }], [{ text: 'Machine wash cold' }]] },
  { type: 'p', spans: [{ text: 'See the size guide', link: LINK }, { text: '.' }] }
];

const product = {
  ...productAnswer.data.product,
  seo: { title: null, description: null },
  description: PLAIN,
  descriptionHtml: HTML
} as unknown as Product;
const collection = {
  ...collectionAnswer.data.collection,
  seo: { title: null, description: null },
  description: PLAIN,
  descriptionHtml: HTML
} as unknown as Collection;

describe('a description as a template shows it', () => {
  it('keeps the paragraphs, the list and the link', () => {
    expect(shownDescription(HTML, PLAIN)).toEqual(SHOWN);
  });

  it('is plain text as one paragraph when the HTML is too large to read, and nothing when it says nothing', () => {
    expect(shownDescription('<b>'.repeat(60), ' Plain words ')).toEqual([{ type: 'p', spans: [{ text: 'Plain words' }] }]);
    expect(shownDescription('<b>'.repeat(60), '')).toEqual([]);
    expect(shownDescription('', 'Plain')).toEqual([]);
    expect(shownDescription(' \n<p> </p>\n<ul> </ul><p><br></p>', 'x')).toEqual([]);
    expect(shownDescription(null, 'x')).toEqual([]);
  });

  it('never keeps a link the website would not open, nor anything that runs', () => {
    expect(shownDescription('<p><a href="javascript:alert(1)">Click</a> <script>x()</script><b onclick="y()">now</b></p>', '')).toEqual([
      { type: 'p', spans: [{ text: 'Click ' }, { text: 'now', strong: true }] }
    ]);
  });

  it('keeps marks, line breaks and HTML’s spacing within a line', () => {
    expect(
      shownDescription(
        'Loose   <em>intro</em>\n<u>under</u><br> next&nbsp;line<p>Para <strong>bold <em>both</em></strong> <code>c</code></p>',
        ''
      )
    ).toEqual([
      { type: 'p', spans: [{ text: 'Loose ' }, { text: 'intro', em: true }, { text: ' under\nnext line' }] },
      {
        type: 'p',
        spans: [
          { text: 'Para ' },
          { text: 'bold ', strong: true },
          { text: 'both', strong: true, em: true },
          { text: ' ' },
          { text: 'c', code: true }
        ]
      }
    ]);
  });

  it('nests a list inside an item one level deeper, keeping the item’s words and links, and loose words in a list', () => {
    const html =
      '<p>Overview</p><ul>Care<li>Wash<ol><li>Cold</li></ol> then read <a href="https://example.test/guide">the guide</a></li><li>Fold</li></ul><p>Done</p>';
    expect(shownDescription(html, '')).toEqual([
      { type: 'p', spans: [{ text: 'Overview' }] },
      {
        type: 'ul',
        items: [
          [{ text: 'Care' }],
          [{ text: 'Wash\nthen read ' }, { text: 'the guide', link: { href: 'https://example.test/guide', rel: 'noopener nofollow' } }]
        ]
      },
      { type: 'ol', items: [[{ text: 'Cold' }]], depth: 1 },
      { type: 'ul', items: [[{ text: 'Fold' }]] },
      { type: 'p', spans: [{ text: 'Done' }] }
    ]);
    // A list straight inside a list belongs to the item before it.
    expect(shownDescription('<ul><li>a</li><ul><li>b</li></ul><li>c</li></ul>', '')).toEqual([
      { type: 'ul', items: [[{ text: 'a' }]] },
      { type: 'ul', items: [[{ text: 'b' }]], depth: 1 },
      { type: 'ul', items: [[{ text: 'c' }]] }
    ]);
    // One with no item before it in its list starts on an empty item of that list, never the item of the list before.
    expect(shownDescription('<ol><li>A</li></ol><ul><ol><li>B</li></ol><li>C</li></ul>', '')).toEqual([
      { type: 'ol', items: [[{ text: 'A' }]] },
      { type: 'ul', items: [[]] },
      { type: 'ol', items: [[{ text: 'B' }]], depth: 1 },
      { type: 'ul', items: [[{ text: 'C' }]] }
    ]);
    // Elements straight inside a list read as Product details reads them: readDescription keeps no space alone there.
    expect(shownDescription('<ul><b>SKU</b><em>-123</em></ul>', '')).toEqual([
      {
        type: 'ul',
        items: [
          [
            { text: 'SKU', strong: true },
            { text: '-123', em: true }
          ]
        ]
      }
    ]);
    // A list inside that shows nothing makes no item.
    expect(shownDescription('<ol><ul></ul><li>A</li></ol>', '')).toEqual([{ type: 'ol', items: [[{ text: 'A' }]] }]);
    // Loose words with marks in them are one item; a rule in an item ends a line; a list in an item’s code is its code.
    expect(shownDescription('<ul>Wash <em>cold</em> only<li>Fold<hr>Flat</li><li><pre><ul><li>x</li></ul></pre></li></ul>', '')).toEqual([
      { type: 'ul', items: [[{ text: 'Wash ' }, { text: 'cold', em: true }, { text: ' only' }], [{ text: 'Fold\nFlat' }], [{ text: 'x' }]] }
    ]);
  });

  it('keeps a link around a block on every word of it, and never leaves a link of nothing', () => {
    const link = { href: 'https://example.test/', rel: 'noopener nofollow' };
    expect(shownDescription('<a href="https://example.test/"><ul><li>Care</li></ul><table><tr><td>S</td></tr></table></a>', '')).toEqual([
      { type: 'ul', items: [[{ text: 'Care', link }]] },
      { type: 'table', rows: [[[{ text: 'S', link }]]] }
    ]);
    expect(shownDescription('<a href="https://example.test/"><ul><li>A<ul><li>B</li></ul></li></ul></a>', '')).toEqual([
      { type: 'ul', items: [[{ text: 'A', link }]] },
      { type: 'ul', items: [[{ text: 'B', link }]], depth: 1 }
    ]);
    expect(shownDescription('<p>A<a href="https://example.test/"> </a><br>B</p>', '')).toEqual([{ type: 'p', spans: [{ text: 'A\nB' }] }]);
  });

  it('repeats links’ addresses only so far, and reads long runs of spaces and line breaks in one pass', () => {
    // Each linked run of words is a link of its own: past 100,000 characters of addresses, the words keep no link.
    const href = `https://example.test/${'a'.repeat(1900)}`;
    const [shown] = shownDescription(`<p><a href="${href}">${'<b>x</b>y'.repeat(2000)}</a></p>`, '') as Array<{
      spans: Array<{ link?: { href: string } }>;
    }>;
    const linked = shown.spans.filter((s) => s.link);
    // 52 addresses of 1,921 characters fit in 100,000; the 53rd would not.
    expect(linked).toHaveLength(52);
    expect(shown.spans.slice(0, 52).every((s) => s.link)).toBe(true);
    expect(shown.spans).toHaveLength(4000);
    // Code in a list item, and a run of line breaks, near the largest description readDescription reads.
    expect(shownDescription(`<ul><li><pre>${' '.repeat(150_000)}x</pre></li></ul>`, '')).toEqual([
      { type: 'ul', items: [[{ text: 'x' }]] }
    ]);
    expect(shownDescription(`<ul><li><pre>${'\n'.repeat(150_000)} x</pre></li></ul>`, '')).toEqual([
      { type: 'ul', items: [[{ text: `${'\n'.repeat(150_000)}x` }]] }
    ]);
    expect(shownDescription(`<p>a${' <br>'.repeat(9000)}b</p>`, '')).toEqual([{ type: 'p', spans: [{ text: `a${'\n'.repeat(9000)}b` }] }]);
    expect(shownDescription('<pre>\r\nx</pre>', '')).toEqual([{ type: 'pre', spans: [{ text: 'x' }] }]);
    // Thousands of rules or empty paragraphs after spaces in an item, and a long run of words grown piece by piece.
    expect(shownDescription(`<ul><li>${'<u> </u>'.repeat(2499)}${'<hr>'.repeat(4998)}x</li></ul>`, '')).toEqual([
      { type: 'ul', items: [[{ text: 'x' }]] }
    ]);
    expect(shownDescription(`<ul>${'<u> </u>'.repeat(2499)}${'<p></p>'.repeat(2499)}x</ul>`, '')).toEqual([
      { type: 'ul', items: [[{ text: 'x' }]] }
    ]);
    const [grown] = shownDescription(`<ul><u>${'界'.repeat(150_000)}</u>${'<u>x</u>'.repeat(4998)}</ul>`, '') as Array<{
      items: Array<Array<{ text: string }>>;
    }>;
    expect(grown.items[0][0].text).toBe(`${'界'.repeat(150_000)}${'x'.repeat(4998)}`);
  });

  it('keeps headings, quotes, code, rules, tables and definition lists as rich text can show them', () => {
    const html =
      '<h2>Care</h2><h6>Small print</h6><blockquote><p>One</p><p>Two</p></blockquote><pre>a  b\n  c</pre><hr><table><caption>Sizes</caption><tr><th>Size</th><th>Chest</th></tr><tr><td colspan="2">S</td></tr></table><dl>Intro<dt>Fit</dt><dd>Relaxed</dd></dl><pre><br>x</pre><table><p>Heights</p><tr><th>H</th></tr></table>';
    expect(shownDescription(html, '')).toEqual([
      { type: 'h3', spans: [{ text: 'Care' }] },
      { type: 'h5', spans: [{ text: 'Small print' }] },
      { type: 'blockquote', spans: [{ text: 'One\nTwo' }] },
      { type: 'pre', spans: [{ text: 'a  b\n  c' }] },
      { type: 'hr' },
      { type: 'p', spans: [{ text: 'Sizes' }] },
      { type: 'table', rows: [[[{ text: 'Size' }], [{ text: 'Chest' }]], [[{ text: 'S' }]]], head: true },
      { type: 'p', spans: [{ text: 'Intro' }] },
      { type: 'p', spans: [{ text: 'Fit', strong: true }] },
      { type: 'p', spans: [{ text: 'Relaxed' }] },
      { type: 'pre', spans: [{ text: '\nx' }] },
      { type: 'p', spans: [{ text: 'Heights' }] },
      { type: 'table', rows: [[[{ text: 'H' }]]], head: true }
    ]);
    // A ragged table is never filled out: thousands of cells stay thousands.
    const ragged = `<table><tr>${'<td>a'.repeat(3000)}${'<tr><td>b'.repeat(3000)}</table>`;
    const [big] = shownDescription(ragged, '') as Array<{ rows: unknown[][] }>;
    expect(big.rows.reduce((n, r) => n + r.length, 0)).toBe(6000);
  });
});

describe('the templates’ description', () => {
  it('is the product’s and the collection’s rich description, while search engines read the plain text', () => {
    expect(productProps({ kind: 'product', product }, SITE, WORDS).description).toEqual(SHOWN);
    expect(listProps({ kind: 'collection', collection }, SITE, WORDS).description).toEqual(SHOWN);
    expect(listProps({ kind: 'search', query: '', results: null }, SITE, WORDS).description).toEqual([]);
    for (const data of [
      { kind: 'product', product },
      { kind: 'collection', collection }
    ] as const) {
      const head = storefrontHead(data, SITE, WORDS);
      expect(head.description).toBe(PLAIN);
      expect(head.graph).not.toMatch(/<|size-guide/);
    }
    const graph = JSON.parse(storefrontHead({ kind: 'product', product }, SITE, WORDS).graph!)['@graph'][0];
    expect(graph.description).toBe(PLAIN);
  });
});

const roots: string[] = [];
afterAll(() => roots.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A site connected to a store, with each template as the website is made from it. */
function connected(): ProjectState {
  const s = createStarterState('blank', 'Harbour Lane', false);
  s.site.shopify = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'candles.mock.shop', apiVersion: '2026-10' };
  return s;
}

/** A template as the website renders it, given `props`: the description part of its body. */
async function renderTemplate(s: ProjectState, kind: 'product' | 'collection', props: Record<string, unknown>): Promise<string> {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), 'storefront-description-'));
  roots.push(dir);
  const paths = join(dir, 'app-paths.js');
  writeFileSync(paths, 'export const resolve = (p) => p; export const asset = (p) => "/" + p; export const base = "";\n');
  const navigation = join(dir, 'app-navigation.js');
  writeFileSync(navigation, 'export const beforeNavigate = () => {}; export const afterNavigate = () => {};\n');
  const files = generateProject(s);
  const file = defFile(storefrontTemplate(s, kind));
  expect(files.has(file)).toBe(true);
  for (const [path, source] of files) {
    if (!path.startsWith('src/') || !/\.(svelte|js)$/.test(path)) continue;
    const out = join(dir, path.endsWith('.svelte') ? `${path}.js` : path);
    mkdirSync(dirname(out), { recursive: true });
    const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true }).js.code : source;
    writeFileSync(
      out,
      code
        .replace(/^import (["'])[^"'\n]+\.css\1;?$/gm, '')
        .replace(/(["'])([^"'\n]+?\.svelte)\1/g, '$1$2.js$1')
        .replace(/(["'])\$app\/paths\1/g, JSON.stringify(paths))
        .replace(/(["'])\$app\/navigation\1/g, JSON.stringify(navigation))
    );
  }
  const Template = (await import(/* @vite-ignore */ join(dir, `${file}.js`))).default as Component<Record<string, unknown>>;
  const body = render(Template, { props }).body.replace(/<!--[\s\S]*?-->/g, '');
  // The description alone, the one rich text of the page: the collection's products are a list of their own.
  const shown = body.match(/<div class="so-rich [^"]*"[^>]*>[\s\S]*?<\/div>/g);
  expect(shown, body).toHaveLength(1);
  return shown![0].replace(/ class="svelte-[a-z0-9]+"| svelte-[a-z0-9]+/g, '');
}

describe('a template’s description on the website', () => {
  it('scrolls a wide table or a long line of code in its own box, outside an article too', () => {
    expect(RICHTEXT_SVELTE).toMatch(
      /:global\(\.so-rich__table\),\s*:global\(\.so-rich__code\) \{\s*max-inline-size: 100%;\s*overflow-x: auto;\s*\}/
    );
  });

  for (const kind of ['product', 'collection'] as const) {
    it(`shows the ${kind}’s paragraphs, list and link as the merchant wrote them`, async () => {
      const props = kind === 'product' ? productProps({ kind, product }, SITE, WORDS) : listProps({ kind, collection }, SITE, WORDS);
      // Where a theme has Product details, the default Product template is built around it (#3533) and the description
      // is that section's own, read from the same descriptionHtml. The template's Description is the page's where no
      // theme has one, as here.
      const packs = listThemes();
      if (kind === 'product')
        registerPacks(packs.map((p) => ({ ...p, components: p.components.filter((c) => c.componentId !== 'shop.product-details') })));
      try {
        const shown = await renderTemplate(connected(), kind, props);
        expect(shown.replace(/^<div [^>]*>/, '')).toBe(
          '<p>Crafted from organic cotton, with a relaxed fit.</p>' +
            '<ul class="so-rich--bullet"><li>100% organic cotton</li><li>Crew neckline</li><li>Machine wash cold</li></ul>' +
            '<p><a href="https://harbour.example/pages/size-guide" class="so-link" rel="noopener nofollow">See the size guide</a>.</p></div>'
        );
      } finally {
        registerPacks(packs);
      }
    });
  }
});
