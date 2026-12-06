/**
 * The pure parts of the native Shopify components (#3220): which combinations of options can be bought, how a visitor's
 * view of a collection is kept in the address, and a merchant's description read without trusting it.
 */
import { describe, expect, it } from 'vitest';
import {
  combinationStates,
  decodeVariants,
  hasChoices,
  startingOptions,
  variantOf,
  withChoice,
  type VariantChoices
} from '@shared/shopify/variants';
import { MAX_FILTERS, MAX_SHOWN, priceFilter, readFilter, readView, writeView, type BrowseView } from '@shared/shopify/browse';
import { readDescription, safeHref, type DescriptionNode } from '@shared/shopify/description';
import type { Product, ProductOption, ProductVariant } from '@shared/shopify/operations';
import multiVariant from './fixtures/shopify/product.multi-variant.json';
import collectionFixture from './fixtures/shopify/collection.json';

const product = multiVariant.data.product as unknown as Product;
const option = (name: string, values: string[]): ProductOption => ({
  id: `gid://shopify/ProductOption/${name}`,
  name,
  optionValues: values.map((v) => ({ id: `gid://shopify/ProductOptionValue/${v}`, name: v, swatch: null }))
});
const pick = (...values: Array<[string, string]>) => values.map(([name, value]) => ({ name, value }));

describe('encoded combinations', () => {
  it('reads what Mock.shop and Shopify send', () => {
    expect([...decodeVariants('v1_0:0-2,1:0-2,', [2, 3])!]).toEqual(['0,0', '0,1', '0,2', '1,0', '1,1', '1,2']);
    expect([...decodeVariants('v1_0:0 2,1:1,', [2, 3])!]).toEqual(['0,0', '0,2', '1,1']);
    expect([...decodeVariants('v1_0-2 4', [5])!]).toEqual(['0', '1', '2', '4']);
    expect([...decodeVariants('v1_0:0:0-1,1:1,,1:0:0,,', [2, 2, 2])!]).toEqual(['0,0,0', '0,0,1', '0,1,1', '1,0,0']);
  });

  it('reads four options, which nothing here limits', () => {
    expect([...decodeVariants('v1_1:0:1:0-1,,,', [2, 2, 2, 2])!]).toEqual(['1,0,1,0', '1,0,1,1']);
  });

  it('says none rather than guess at a string it cannot read whole', () => {
    for (const bad of [
      null,
      undefined,
      'v2_0:0,',
      '0:0,',
      'v1_0:9,',
      'v1_0',
      'v1_0:0:0,,',
      'v1_x',
      'v1_2-1:0,',
      'v1_0:0,,1:0,',
      'v1_0:,',
      'v1_0:,1:0,'
    ])
      expect(decodeVariants(bad, [2, 3]), String(bad)).toBeNull();
    expect(decodeVariants('v1_0-49999', [50_000])).toBeNull();
    expect(decodeVariants('', [2, 3])!.size).toBe(0);
  });
});

describe('combinations of options', () => {
  it('reads them from the variants when the product’s are all there', () => {
    const state = combinationStates(product);
    expect(state(pick(['Vessel Color', 'Sand'], ['Wax Finish', 'Matte']))).toBe('available');
    expect(state(pick(['Vessel Color', 'Charcoal'], ['Wax Finish', 'Glazed']))).toBe('sold-out');
  });

  it('tells a sold-out combination past the variants read from one the product does not come in', () => {
    const many: VariantChoices = {
      options: [option('Size', ['S', 'M']), option('Color', ['Red', 'Blue', 'Green'])],
      variants: { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'x' } },
      encodedVariantExistence: 'v1_0:0-2,1:0-1,',
      encodedVariantAvailability: 'v1_0:0 2,1:0,'
    };
    const state = combinationStates(many);
    expect(state(pick(['Size', 'S'], ['Color', 'Green']))).toBe('available');
    expect(state(pick(['Size', 'S'], ['Color', 'Blue']))).toBe('sold-out');
    expect(state(pick(['Size', 'M'], ['Color', 'Green']))).toBe('missing');
    expect(
      combinationStates({ ...many, encodedVariantExistence: null, encodedVariantAvailability: null })(
        pick(['Size', 'M'], ['Color', 'Green'])
      )
    ).toBe('unknown');
    expect(
      combinationStates({ ...many, variants: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } })(
        pick(['Size', 'S'], ['Color', 'Green'])
      )
    ).toBe('missing');
  });

  it('finds a variant by its options in any order, and only a whole match', () => {
    const v = variantOf(product.variants.nodes, pick(['Wax Finish', 'Satin'], ['Vessel Color', 'Sand']));
    expect(v?.title).toBe('Sand / Satin');
    expect(variantOf(product.variants.nodes, pick(['Vessel Color', 'Sand']))).toBeUndefined();
  });

  it('starts from the visitor’s choices that still exist, then what Shopify offers first', () => {
    expect(startingOptions(product)).toEqual(pick(['Vessel Color', 'Sand'], ['Wax Finish', 'Matte']));
    expect(startingOptions(product, { 'Wax Finish': 'Glazed', 'Vessel Color': 'Gold' })).toEqual(
      pick(['Vessel Color', 'Sand'], ['Wax Finish', 'Glazed'])
    );
    const offered = product.variants.nodes.find((v) => v.title === 'Charcoal / Satin')!;
    expect(startingOptions({ ...product, selectedOrFirstAvailableVariant: offered })).toEqual(
      pick(['Vessel Color', 'Charcoal'], ['Wax Finish', 'Satin'])
    );
    expect(withChoice(startingOptions(product), 'Vessel Color', 'Charcoal')).toEqual(
      pick(['Vessel Color', 'Charcoal'], ['Wax Finish', 'Matte'])
    );
    expect(hasChoices(product)).toBe(true);
    expect(hasChoices({ options: [option('Title', ['Default Title'])] })).toBe(false);
  });
});

describe('a view of a collection in the address', () => {
  const start: BrowseView = { sort: 'featured', filters: [], shown: 12 };
  const inStock = collectionFixture.data.collection.products.filters[0].values[0].input;

  it('comes back as it was written, beside whatever else the address holds', () => {
    const view: BrowseView = { sort: 'price-up', filters: [inStock, '{"price":{"min":5,"max":30}}'], shown: 36 };
    const url = writeView(new URL('https://site.test/candles/?ref=mail&lamps.sort=newest#list'), 'candles', view, start);
    expect(readView(url.searchParams, 'candles', start)).toEqual(view);
    expect(url.searchParams.get('ref')).toBe('mail');
    expect(url.hash).toBe('#list');
    expect(readView(url.searchParams, 'lamps', start).sort).toBe('newest');
    expect(writeView(url, 'candles', start, start).search).toBe('?ref=mail&lamps.sort=newest');
  });

  it('sends nothing an address made up', () => {
    const params = new URLSearchParams(
      'c.sort=cheapest&c.show=99999&c.filter=%7B%22query%22%3A1%7D&c.filter=nonsense&c.filter=%7B%22available%22%3Atrue%2C%22tag%22%3A%22x%22%7D'
    );
    expect(readView(params, 'c', start)).toEqual({ sort: 'featured', filters: [], shown: MAX_SHOWN });
    for (const bad of [
      '[]',
      '{"available":"yes"}',
      '{"price":{"min":-1}}',
      '{"price":{}}',
      '{"price":{"low":1}}',
      '{"tag":3}',
      '{"variantOption":{"name":"Size"}}',
      '{"variantOption":{"name,value":"Size"}}',
      '{"constructor":{}}'
    ])
      expect(readFilter(bad), bad).toBeNull();
    for (const good of [
      '{"available":false}',
      '{"price":{"max":30}}',
      '{"variantOption":{"name":"Size","value":"S"}}',
      '{"productMetafield":{"namespace":"a","key":"b","value":"c"}}'
    ])
      expect(readFilter(good), good).toEqual(JSON.parse(good));
    // No more filters than a view can hold are read.
    const many = new URLSearchParams(Array.from({ length: MAX_FILTERS + 5 }, (_, i): [string, string] => ['c.filter', `{"tag":"t${i}"}`]));
    expect(readView(many, 'c', start).filters).toHaveLength(MAX_FILTERS);
  });

  it('reads a price range as typed', () => {
    expect(priceFilter('5', '')).toBe('{"price":{"min":5}}');
    expect(priceFilter('5.50', '30')).toBe('{"price":{"min":5.5,"max":30}}');
    for (const [a, b] of [
      ['', ''],
      ['9', '3'],
      ['-1', ''],
      ['x', '2']
    ])
      expect(priceFilter(a, b)).toBeNull();
  });
});

describe('a merchant’s description', () => {
  /** The tree as markup, only to compare. */
  const show = (nodes: DescriptionNode[] | null): string =>
    (nodes ?? ['!'])
      .map((n) =>
        typeof n === 'string'
          ? n.replace(/</g, '&lt;')
          : `<${n.tag}${n.href ? ` href="${n.href}"` : ''}${n.colspan ? ` colspan=${n.colspan}` : ''}>${show(n.children)}</${n.tag}>`
      )
      .join('');

  it('keeps prose, lists, tables and links, and entities as text', () => {
    expect(
      show(
        readDescription(
          '<h1>Care</h1><div class="x"><p style="color:red">Trim &amp; light&nbsp;&#8212; <b>now</b><p>Then</div><ul> <li>One<li>Two</ul>'
        )
      )
    ).toBe('<h3>Care</h3><p>Trim & light\u00a0— <strong>now</strong></p><p>Then</p><ul><li>One</li><li>Two</li></ul>');
    expect(show(readDescription('<table><tr><td colspan="2">A<td>B<tr><td>C</table>'))).toBe(
      '<table><tr><td colspan=2>A</td><td>B</td></tr><tr><td>C</td></tr></table>'
    );
    expect(show(readDescription('<a href="https://example.com/a">Read</a> <a href="mailto:a@b.c">write</a>'))).toBe(
      '<a href="https://example.com/a">Read</a> <a href="mailto:a@b.c">write</a>'
    );
  });

  it('drops what runs, loads or submits, with everything in it', () => {
    for (const bad of [
      '<script>alert(1)</script>',
      '<SCRIPT src=//x></SCRIPT >',
      '<style>p{}</style>',
      '<iframe src="x"><p>in</p></iframe>',
      '<svg><svg></svg><a href="javascript:x">y</a></svg>',
      '<math><mi>x</mi></math>',
      '<form><input></form>',
      '<template><p>t</p></template>',
      '<object><embed></object>',
      '<img src=x onerror=alert(1)>',
      '<!-- <p>c</p> -->',
      '<script>never closed <p>x</p>'
    ])
      expect(show(readDescription(`a${bad}`)), bad).toBe('a');
  });

  it('reads names an object is born with as unknown elements, and entities in their own case', () => {
    expect(show(readDescription('<ul><li>a<constructor>b</constructor><toString>c</toString></ul>'))).toBe('<ul><li>abc</li></ul>');
    expect(show(readDescription('&Eacute;&eacute; &AMP; &eAcute;'))).toBe('Éé & &eAcute;');
  });

  it('keeps out of sight all of what it drops, whatever a comment or attribute in it says', () => {
    expect(show(readDescription('a<object><!-- </object> --><p title="</object>">x</p></object>b'))).toBe('ab');
    for (const bad of [
      '<form action=/><a href="https://example.test/">x</a></form>',
      `<form title="${'A'.repeat(9000)}"><a href="https://example.test/">x</a></form>`,
      '<form title=">"><b>x</b></form>',
      '<script>1</script title=">">',
      '<svg/>',
      '<svg data-x= /><a href="https://example.test/">x</a></svg>'
    ])
      expect(show(readDescription(`a${bad}b`)), bad.slice(0, 40)).toBe('ab');
  });

  it('is quick with markup cut off again and again', () => {
    const t = performance.now();
    for (const piece of ['</script', '<object></object', '<svg><', '<p "', "<a '", '<a b="', `<${'a'.repeat(3500)}`])
      readDescription(piece.repeat(Math.floor(199_000 / piece.length)));
    expect(performance.now() - t).toBeLessThan(1500);
    expect(readDescription('<br>'.repeat(10_001))).toBeNull();
  });

  it('keeps no attribute, and no address but a web, mail or phone one', () => {
    expect(show(readDescription('<p onclick="x()" id="y">hi</p>'))).toBe('<p>hi</p>');
    for (const bad of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'java\nscript:alert(1)',
      ' \u0001javascript:alert(1)',
      'data:text/html,x',
      'vbscript:x',
      '//evil.test',
      'https://u:p@evil.test/',
      '&#106;avascript:alert(1)'
    ])
      expect(show(readDescription(`<a href="${bad}">t</a>`)), bad).toBe('t');
    // Quotes inside an unquoted value or a name start no attribute of their own.
    for (const bad of [
      "<a title=x'href=https://example.test/>t</a>",
      `<a title=x"href=https://example.test/>t</a>`,
      "<a x'href=https://example.test/>t</a>"
    ])
      expect(show(readDescription(bad)), bad).toBe('t');
    expect(safeHref('tel:+27115551234')).toBe('tel:+27115551234');
  });

  it('reads an angle bracket that is no tag as text, and gives up on what is too deep or too large', () => {
    expect(show(readDescription('2 < 3 <p'))).toBe('2 &lt; 3 &lt;p');
    // A picture holding its own data is far longer than any tag read whole, and is no text.
    expect(show(readDescription(`a<img src="data:image/png;base64,${'A'.repeat(9000)}">b`))).toBe('ab');
    expect(readDescription('<b>'.repeat(60))).toBeNull();
    expect(readDescription('x'.repeat(200_001))).toBeNull();
    expect(readDescription(null)).toEqual([]);
  });
});
