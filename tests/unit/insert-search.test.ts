import { describe, expect, it } from 'vitest';
import { catalogueEntries, CATEGORY_LABELS, getTheme } from '@catalogue/index';
import { BASICS, basicHay, basicSpec, searchedAs, searchItems } from '@shared/insert-search';

/** What the Insert panel searches: every section of the starter theme (as it reads them), then the basic elements. */
const offered = () => [
  ...catalogueEntries('foundation').map((e) => ({
    name: e.name,
    hay: `${e.name} ${e.description} ${e.tags.join(' ')} ${CATEGORY_LABELS[e.category] ?? e.category} section`.toLowerCase(),
    ...searchedAs(e.tags, CATEGORY_LABELS[e.category] ?? e.category),
    categoryId: e.category,
    spec: { componentId: e.componentId }
  })),
  ...BASICS.map((b) => ({ name: b.name, hay: basicHay(b), ...searchedAs(b.tags), categoryId: 'element', spec: basicSpec(b) }))
];

describe('finding lists in Insert', () => {
  it('finds both kinds of list for "list", and the one named first for its own name', () => {
    const names = (q: string) => searchItems(offered(), q).map((it) => it.name);
    expect(names('list')).toEqual(expect.arrayContaining(['Bulleted list', 'Numbered list']));
    expect(names('bulleted list')[0]).toBe('Bulleted list');
    expect(names('numbered list')[0]).toBe('Numbered list');
    expect(names('Bulleted List')[0]).toBe('Bulleted list');
    expect(names('ordered')).toContain('Numbered list');
    expect(names('bullet points')).toContain('Bulleted list');
    expect(searchItems(offered(), '  ')).toEqual([]);
  });

  it('adds rich text that starts as a list of each kind', () => {
    const spec = (name: string) => basicSpec(BASICS.find((b) => b.name === name)!);
    expect(spec('Bulleted list')).toEqual({ primitive: 'richtext', text: '- First item\n- Second item\n- Third item' });
    expect(spec('Numbered list')).toEqual({ primitive: 'richtext', text: '1. First step\n2. Second step\n3. Third step' });
    expect(spec('Heading')).toEqual({ primitive: 'heading' });
  });
});

describe('finding the accordion in Insert (#2178)', () => {
  it.each(['faq', 'accordion', 'syllabus', 'curriculum', 'itinerary', 'specifications'])('finds it for "%s"', (q) => {
    expect(searchItems(offered(), q).map((it) => it.spec)).toContainEqual({ componentId: 'faq.list' });
  });

  it('names its list and fields for any use, not only questions', () => {
    const items = getTheme('foundation').components.find((c) => c.componentId === 'faq.list')!.properties.items;
    expect(items).toMatchObject({
      label: 'Items',
      itemLabel: 'Item',
      fields: { question: { label: 'Heading' }, answer: { label: 'Content', type: 'richtext' } }
    });
  });
});

describe('finding the menu and price list in Insert (#2283)', () => {
  it.each(['menu', 'price list', 'dishes', 'services', 'restaurant', 'salon'])('finds it for "%s"', (q) => {
    expect(searchItems(offered(), q).map((it) => it.spec)).toContainEqual({ componentId: 'pricing.menu' });
  });

  it('offers it first for what it is named, ahead of the sections that only mention a menu or a price list', () => {
    for (const q of ['menu', 'price list', 'dishes']) expect(searchItems(offered(), q)[0].spec, q).toEqual({ componentId: 'pricing.menu' });
  });
});

describe('finding the Schedule in Insert (#4206)', () => {
  it.each(['schedule', 'agenda', 'itinerary', 'timeline', 'running order', 'programme'])('offers it first for "%s"', (q) => {
    expect(searchItems(offered(), q)[0].spec).toEqual({ componentId: 'content.schedule' });
  });
});

describe('column layouts in Insert (#514)', () => {
  const names = (q: string) => searchItems(offered(), q).map((it) => it.name);

  it('finds the two- and three-column layouts by number or by word, each once', () => {
    expect(names('2 columns')[0]).toBe('2 columns');
    expect(names('2-column')[0]).toBe('2 columns');
    expect(names('3 columns')[0]).toBe('3 columns');
    expect(names('three column')[0]).toBe('3 columns');
    expect(names('two columns')).toContain('2 columns');
    expect(names('side by side')).toEqual(expect.arrayContaining(['2 columns', '3 columns', 'Row']));
    const columns = names('columns');
    expect(columns).toEqual(expect.arrayContaining(['2 columns', '3 columns', 'Grid']));
    expect(columns.filter((n) => n === '2 columns')).toHaveLength(1);
  });

  // Ahead of Feature bento and Testimonials, whose descriptions only say two columns: the layout's tags name it (#5303).
  it('finds the two-column layout first by word', () => {
    expect(names('two columns')[0]).toBe('2 columns');
  });

  it('finds the uneven layout starters by their names and by what they are for (#665)', () => {
    expect(names('bento')[0]).toBe('Bento grid');
    expect(names('featured tiles')[0]).toBe('Bento grid');
    expect(names('sidebar')[0]).toBe('4 / 8 sidebar');
    expect(names('sticky')).toContain('4 / 8 sidebar');
    expect(names('asymmetric')).toEqual(expect.arrayContaining(['Bento grid', '4 / 8 sidebar', '5 / 7 split', '7 / 5 split']));
  });

  it('finds the twelve-column starters and the card by their names and by what they are for (#4898)', () => {
    expect(names('12 column')[0]).toBe('Twelve-column grid');
    expect(names('twelve')[0]).toBe('Twelve-column grid');
    expect(names('5/7')[0]).toBe('5 / 7 split');
    expect(names('7/5')[0]).toBe('7 / 5 split');
    expect(names('4/8')[0]).toBe('4 / 8 sidebar');
    expect(names('4 columns')[0]).toBe('4 columns');
    expect(names('card')).toContain('Card');
    expect(names('box')).toContain('Card');
  });

  it('adds a Grid that starts with its columns, offered with the Row and Grid ahead of the other elements', () => {
    const spec = (name: string) => basicSpec(BASICS.find((b) => b.name === name)!);
    expect(spec('2 columns')).toEqual({ primitive: 'grid', columns: 2 });
    expect(spec('3 columns')).toEqual({ primitive: 'grid', columns: 3 });
    expect(spec('Grid')).toEqual({ primitive: 'grid' });
    expect(BASICS.filter((b) => b.layout).map((b) => b.name)).toEqual([
      '2 columns',
      '3 columns',
      '4 columns',
      '5 / 7 split',
      '7 / 5 split',
      '4 / 8 sidebar',
      'Twelve-column grid',
      'Bento grid',
      'Row',
      'Grid'
    ]);
    // Every tile has a key of its own.
    expect(new Set(BASICS.map((b) => b.id)).size).toBe(BASICS.length);
  });
});

describe('word forms in Insert (#1360)', () => {
  const names = (q: string) => searchItems(offered(), q).map((it) => it.name);
  const pricing = ['Pricing', 'Pricing with billing switch', 'Pricing comparison'];

  it('finds every pricing section by price, prices or pricing, ahead of what only mentions a price', () => {
    for (const q of ['price', 'prices', 'pricing', 'Prices']) expect(names(q).slice(0, 3), q).toEqual(pricing);
    expect(names('price')).toEqual(expect.arrayContaining(['Data table', 'Downloads']));
    expect(names('prices')).toEqual(expect.arrayContaining(['Data table', 'Downloads']));
  });

  it('matches another form only as a whole word, and only for the words listed', () => {
    const items = ['Repricing notes', 'Sitemap'].map((name) => ({ name, hay: `${name} location_x relocation`.toLowerCase() }));
    expect(searchItems(items, 'prices')).toEqual([]);
    expect(searchItems(items, 'map').map((it) => it.name)).toEqual(['Sitemap']);
    expect(searchItems(items, 'constructor')).toEqual([]);
    // General plurals are not stripped: Contact details says "There is no form".
    expect(names('forms')).not.toContain('Contact details');
  });

  it('still needs every word, so a second word narrows what price finds', () => {
    expect(names('price list')).toEqual(expect.arrayContaining(['Data table', 'Downloads']));
    expect(names('price list')).not.toContain('Pricing');
    expect(names('prices billing')).toEqual(['Pricing with billing switch']);
  });

  it('ranks names: as typed, then named by another form, starting with it, holding it, and last a description', () => {
    const item = (name: string, about = '') => ({ name, hay: `${name} ${about}`.toLowerCase() });
    const ranked = (items: ReturnType<typeof item>[], q: string) => searchItems(items, q).map((it) => it.name);
    // Listed worst first, so panel order alone would give the reverse.
    expect(
      ranked(
        [item('Rates', 'a price list'), item('All pricing options'), item('Pricing: seasonal'), item('Pricing'), item('Price card')],
        'price'
      )
    ).toEqual(['Price card', 'Pricing', 'Pricing: seasonal', 'All pricing options', 'Rates']);
    // Another form counts in any word of the search, not only its first.
    expect(ranked([item('Featured product price'), item('Product Pricing Grid')], 'product price')).toEqual([
      'Product Pricing Grid',
      'Featured product price'
    ]);
    // A project's own component, listed first, does not displace the section named for the search.
    expect(ranked([item('Pricing plans comparison'), item('Pricing comparison')], 'price comparison')).toEqual([
      'Pricing comparison',
      'Pricing plans comparison'
    ]);
  });

  it('reads another form in any word, beside punctuation, and in the name an item shows', () => {
    const items = [
      { name: 'Rates', hay: 'rates dark pricing variant', shownAs: 'Rates Light' },
      { name: 'Plans', hay: 'plans (pricing) dark variant', shownAs: 'Plans (pricing) Dark' }
    ];
    expect(searchItems(items, 'dark price', (it) => it.shownAs).map((it) => it.name)).toEqual(['Plans', 'Rates']);
  });

  it('finds the contact details by map', () => {
    // The Map section and its compact block, named for it, come before the section that only mentions a map.
    expect(names('map')).toEqual(['Map', 'Compact map', 'Contact details']);
  });
});

describe('finding the Posts section in Insert (#2626)', () => {
  it.each(['posts', 'post grid', 'post list', 'headlines'])('offers it first for "%s"', (q) => {
    expect(searchItems(offered(), q)[0]?.spec).toEqual({ componentId: 'blog.posts' });
  });

  it('offers no section by the names it replaced', () => {
    expect(catalogueEntries('foundation').map((e) => e.componentId)).not.toContain('blog.grid');
    expect(catalogueEntries('foundation').map((e) => e.componentId)).not.toContain('blog.list');
  });
});

describe('finding a category’s sections in Insert (#5303)', () => {
  const found = (q: string) => searchItems(offered(), q);

  it('offers the Shop sections for "shop" ahead of the sections that only mention a shop or a workshop', () => {
    for (const q of ['shop', 'Shop', ' shop ']) {
      const results = found(q);
      const shop = results.filter((it) => it.categoryId === 'commerce');
      expect(shop.length, q).toBeGreaterThan(4);
      // Every Shop section first, so Enter adds one of them.
      expect(
        results.slice(0, shop.length).map((it) => it.categoryId),
        q
      ).toEqual(shop.map(() => 'commerce'));
    }
    const names = found('shop').map((it) => it.name);
    expect(names).toEqual(expect.arrayContaining(['Product grid', 'Product card', 'Collection grid', 'Product search', 'Product details']));
    expect(names.indexOf('Map')).toBeGreaterThan(names.indexOf('Product details'));
  });

  it('ranks a word in a category, then in a tag, then starting a word anywhere, then only inside another', () => {
    const item = (name: string, about: string, tags = '', category?: string) => ({
      name,
      hay: `${name} ${about} ${tags} ${category ?? ''} section`.toLowerCase(),
      ...searchedAs(tags, category)
    });
    // Listed worst first, so panel order alone would give the reverse.
    const items = [
      item('Schedule', 'a running order', 'agenda workshop', 'Content'),
      item('Map', 'for a shop’s location', 'map', 'Media'),
      item('Gift card', 'a voucher', 'shops gift', 'Content'),
      item('Basket', 'a shopping basket', 'basket', 'Shopping'),
      item('Product grid', 'cards', 'products', 'Shop')
    ];
    const ranked = (q: string) => searchItems(items, q).map((it) => it.name);
    // A whole word of the category, then a category it starts, then a tag, then a word of the text, then inside one.
    expect(ranked('shop')).toEqual(['Product grid', 'Basket', 'Gift card', 'Map', 'Schedule']);
    // Each word counts, so a word every item has does not hand the lead back to panel order.
    expect(ranked('shop section')).toEqual(['Product grid', 'Basket', 'Gift card', 'Map', 'Schedule']);
    // And a later word decides between items the first word ties, listed worse first.
    const tied = [item('Talk', 'an agenda for the day', 'talk', 'Content'), item('Programme', 'the day', 'agenda', 'Content')];
    expect(searchItems(tied, 'content agenda').map((it) => it.name)).toEqual(['Programme', 'Talk']);
    // A whole word of a name says more than one the name only starts: a project's Shopping list, listed first, does not
    // displace the Shop sections.
    expect(searchItems([item('Shopping list', 'a list section'), ...items], 'shop section')[0].name).toBe('Product grid');
  });

  it('counts a word of the name an item shows, so the one named for a word leads', () => {
    const item = (name: string, about: string, tags = '') => ({ name, hay: `${name} ${about} ${tags}`.toLowerCase(), ...searchedAs(tags) });
    // Listed worse first: both hold both words, but only Banner is named by one.
    expect(
      searchItems([item('Promo strip', 'for a shop', 'banner'), item('Banner', 'a strip', 'shop')], 'banner shop').map((it) => it.name)
    ).toEqual(['Banner', 'Promo strip']);
  });

  it('counts a word that starts a word of the name, so the layout named for it leads', () => {
    expect(found('two columns layout')[0]?.name).toBe('2 columns');
  });

  it('keeps a typed word with regular-expression characters a plain search', () => {
    const items = [
      { name: 'Notes', hay: 'notes axb [x] \\path', ...searchedAs('c++ (beta)', 'Content') },
      { name: 'Code', hay: 'code a.b c++ (beta) [x] \\path', ...searchedAs('c++ (beta) a.b', 'Content') }
    ];
    for (const q of ['c++', '(beta', 'a.b', '[', '\\', '[x', '\\path']) expect(() => searchItems(items, q), q).not.toThrow();
    expect(searchItems(items, 'c++').map((it) => it.name)).toEqual(['Code']);
    // A dot is a dot, not any character: "a.b" is not found in "axb".
    expect(searchItems(items, 'a.b').map((it) => it.name)).toEqual(['Code']);
    expect(searchItems(items, '[x').map((it) => it.name)).toEqual(['Notes', 'Code']);
  });
});

describe('finding the contact details by what a visitor asks for (#6850)', () => {
  const specs = (q: string) => searchItems(offered(), q).map((it) => it.spec);

  it.each(['phone', 'phone number', 'business hours', 'opening times', 'opening hours'])('finds them for "%s"', (q) => {
    expect(specs(q)).toContainEqual({ componentId: 'contact.details' });
  });

  it.each(['business hours', 'opening times', 'opening hours'])('offers the ways to lay out hours beside them for "%s"', (q) => {
    expect(specs(q).slice(0, 3)).toEqual(
      expect.arrayContaining([{ componentId: 'contact.details' }, { componentId: 'data.table' }, { componentId: 'block.facts' }])
    );
  });

  it('keeps a price list to what lists prices', () => {
    expect(specs('price list')[0]).toEqual({ componentId: 'pricing.menu' });
    expect(specs('price list')).not.toContainEqual({ componentId: 'contact.details' });
  });

  it.each(['phone num', 'business hou', 'opening tim', 'contact phone number'])(
    'finds them while typing and among other words, "%s"',
    (q) => {
      expect(specs(q)).toContainEqual({ componentId: 'contact.details' });
    }
  );

  it.each(['number', 'business', 'times', 'number hours'])('reads a phrase only when it is typed, not "%s"', (q) => {
    expect(specs(q)).not.toContainEqual({ componentId: 'contact.details' });
  });

  const tagged = (name: string, tags: string[], text = '') => ({
    name,
    hay: `${name} ${tags.join(' ')} ${text}`.toLowerCase(),
    ...searchedAs(tags)
  });

  it('leaves alone what is tagged with one word of a phrase for another reason', () => {
    const items = [tagged('Phone mockup', ['phone']), tagged('Timesheet', ['hours']), tagged('Tap to pay', ['contactless', 'phone'])];
    expect(searchItems(items, 'phone number')).toEqual([]);
    expect(searchItems(items, 'business hours')).toEqual([]);
  });

  it('still needs every other word typed beside a phrase', () => {
    expect(specs('phone number giraffe')).toEqual([]);
  });

  it('ranks by the phrase, and leaves the items as they were for the next search', () => {
    const items = [tagged('Mockup', ['phone'], 'with a number'), tagged('Reach us', ['contact', 'phone'])];
    const found = searchItems(items, 'phone number');
    expect(found.map((it) => it.name)).toEqual(['Reach us', 'Mockup']);
    expect(found[0]).toBe(items[1]);
    expect(searchItems(items, 'number').map((it) => it.name)).toEqual(['Mockup']);
  });

  it('searches an item with no tags by its own text alone', () => {
    const items = [{ name: 'Office', hay: 'office business hours' }];
    expect(searchItems(items, 'business hours')).toEqual(items);
  });
});
