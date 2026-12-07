// The made-up site the README's screenshots show: Ember & Clay, a pottery studio and school with a journal and a
// collection of classes. Built on the Business starter through the same project:apply channel the editor uses, with
// the photos in ./readme-photos (made for this site, free to use like the starter's own). Used by readme.mjs.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PHOTOS = join(dirname(fileURLToPath(import.meta.url)), 'readme-photos');
export const SITE_NAME = 'Ember & Clay';

const page = (target) => ({ type: 'page', target });

/** Turn the open Business starter into Ember & Clay. Returns the ids the captures need. */
export async function buildSite(win, { pause = (ms) => win.waitForTimeout(ms) } = {}) {
  const apply = async (operations, label) => {
    const r = await win.evaluate(([ops, l]) => window.builder.project.apply({ operations: ops }, { label: l }), [operations, label]);
    if (!r?.ok) throw new Error(`could not apply "${label}": ${JSON.stringify(r?.error ?? r)}`);
    await pause(300);
    return r;
  };
  const snapshot = async () => (await win.evaluate(() => window.builder.project.snapshot())).state;

  // ---- Photos ----
  const files = ['hero', 'studio', 'kiln', 'bowls', 'class', 'mugs', 'glazes'];
  const imported = await win.evaluate(
    (paths) => window.builder.project.importAssets(paths, 'image'),
    files.map((f) => join(PHOTOS, `${f}.jpg`))
  );
  if (!imported?.ok || imported.assetIds.length !== files.length)
    throw new Error(`could not import the photos: ${JSON.stringify(imported)}`);
  const img = Object.fromEntries(files.map((f, i) => [f, imported.assetIds[i]]));
  const alt = {
    hero: 'A potter shaping a tall stoneware jar on the wheel',
    studio: 'The studio: long benches and shelves of drying bowls under factory windows',
    kiln: 'The kiln opened after a glaze firing, its shelves full of glowing bowls',
    bowls: 'Speckled, celadon and rust-glazed bowls and mugs on a linen cloth',
    class: 'An evening class at the wheels, with the teacher helping a student',
    mugs: 'A row of mugs in cream, ash green, iron red and cobalt glazes',
    glazes: 'Glaze test tiles and jars beside a notebook of recipes'
  };
  const names = {
    hero: 'At the wheel',
    studio: 'The studio',
    kiln: 'Kiln after firing',
    bowls: 'Tableware',
    class: 'Evening class',
    mugs: 'Mugs',
    glazes: 'Glaze tests'
  };
  await apply(
    files.map((f) => ({ type: 'asset.update', assetId: img[f], name: names[f], altSuggestion: alt[f] })),
    'Name the photos'
  );
  const pic = (f) => ({ assetId: img[f], alt: alt[f] });

  // ---- Site, styles and shell ----
  let s = await snapshot();
  const home = s.pages[s.site.homePageId];
  const about = Object.values(s.pages).find((p) => p.title === 'About');
  const contact = Object.values(s.pages).find((p) => p.title === 'Contact');
  const header = s.site.shell.header.rootIds[0];
  const footer = s.site.shell.footer.rootIds[0];
  const tokens = {
    'color.background': '#faf7f2',
    'color.surface-alt': '#f3ece2',
    'color.text': '#231b16',
    'color.muted': '#6a5d53',
    'color.brand': '#9c4221',
    'color.brand-strong': '#7a3218',
    'color.accent': '#c98a3c',
    'color.inverse': '#2b1e18',
    'color.on-inverse': '#f5ede3',
    'color.border': '#e8dfd2'
  };
  await apply(
    [
      {
        type: 'site.update',
        name: SITE_NAME,
        description:
          'A pottery studio and school in an old rope works by the harbour: handmade stoneware, evening classes and commissions.',
        baseUrl: 'https://emberandclay.studio',
        socialImage: img.bowls
      },
      ...Object.entries(tokens).map(([tokenId, value]) => ({ type: 'token.set', tokenId, value })),
      { type: 'instance.setProp', owner: { kind: 'shell', id: 'header' }, nodeId: header, prop: 'siteName', value: SITE_NAME },
      { type: 'instance.setProp', owner: { kind: 'shell', id: 'header' }, nodeId: header, prop: 'ctaLabel', value: 'Book a class' },
      { type: 'instance.setProp', owner: { kind: 'shell', id: 'footer' }, nodeId: footer, prop: 'siteName', value: SITE_NAME },
      {
        type: 'instance.setProp',
        owner: { kind: 'shell', id: 'footer' },
        nodeId: footer,
        prop: 'tagline',
        value: 'Handmade stoneware and pottery classes by the harbour.'
      }
    ],
    'Ember & Clay'
  );

  // ---- Home ----
  const owner = { kind: 'page', id: home.id };
  const byDef = (p, def) => Object.values(p.nodes).find((n) => n.definitionId === def);
  const set = (p, def, props) => {
    const n = byDef(p, def);
    if (!n) throw new Error(`no ${def} on ${p.title}`);
    return Object.entries(props).map(([prop, value]) => ({
      type: 'instance.setProp',
      owner: { kind: 'page', id: p.id },
      nodeId: n.id,
      prop,
      value
    }));
  };
  const items = (p, def, prop, rows) => {
    const n = byDef(p, def);
    return n.props[prop].flatMap((item, i) =>
      rows[i]
        ? Object.entries(rows[i]).map(([field, value]) => ({
            type: 'instance.setProp',
            owner: { kind: 'page', id: p.id },
            nodeId: n.id,
            prop,
            itemId: item.id,
            field,
            value
          }))
        : []
    );
  };
  await apply(
    [
      ...set(home, 'foundation.hero.split', {
        eyebrow: 'Pottery studio & school',
        heading: 'Slow-made stoneware, and a wheel for you',
        lead: 'Ember & Clay is a small pottery in an old rope works by the harbour. We make tableware for everyday use, fire it in our own kiln, and teach evening classes for complete beginners.',
        primaryLabel: 'Book a class',
        secondaryLabel: 'Visit the studio',
        image: pic('hero')
      }),
      ...set(home, 'foundation.logos.strip', { heading: 'Our tableware is in use at' }),
      ...items(home, 'foundation.logos.strip', 'logos', [
        { name: 'Harbour Provisions' },
        { name: 'The Long Table' },
        { name: 'Salt & Ash' },
        { name: 'Northlight Café' }
      ]),
      {
        type: 'instance.listRemove',
        owner,
        nodeId: byDef(home, 'foundation.logos.strip').id,
        prop: 'logos',
        itemId: byDef(home, 'foundation.logos.strip').props.logos[4].id
      },
      ...set(home, 'foundation.features.grid', {
        eyebrow: 'What we do',
        heading: 'Made here, from clay to kiln',
        lead: 'Everything is thrown, trimmed, glazed and fired in the studio, a few dozen pieces at a time.'
      }),
      ...items(home, 'foundation.features.grid', 'items', [
        {
          icon: 'coffee',
          title: 'Everyday tableware',
          description: 'Bowls, mugs and plates in four glazes, made to be used every day and to go in the dishwasher.'
        },
        {
          icon: 'graduation-cap',
          title: 'Evening classes',
          description: 'Six Tuesday evenings at the wheel, small groups, all clay and firings included.'
        },
        { icon: 'gift', title: 'Commissions', description: 'Dinner services for restaurants and one-off pieces for weddings and gifts.' }
      ]),
      ...set(home, 'foundation.content.media', {
        eyebrow: 'The studio',
        heading: 'A working pottery you can walk into',
        body: [
          'Our door is open Thursday to Saturday. Come in, watch a pot being thrown, and pick up seconds from the shelf by the kiln.',
          'Every piece starts as **local stoneware clay** and ends in a slow glaze firing that takes most of a day.'
        ],
        image: pic('studio'),
        actionLabel: 'Plan a visit'
      }),
      ...items(home, 'foundation.content.media', 'points', [
        { text: 'Open Thursday to Saturday, 10 to 5' },
        { text: 'Seconds and studio sales every month' },
        { text: 'Step-free access through the yard' }
      ]),
      ...set(home, 'foundation.stats.row', { eyebrow: 'From the kiln', heading: 'Small batches, fired slowly', note: '' }),
      ...items(home, 'foundation.stats.row', 'items', [
        { value: '1,280', unit: '°C', label: 'Glaze firing', context: 'Hot enough for true stoneware' },
        { value: '14', unit: 'hours', label: 'In the kiln', context: 'Then a day and a half to cool' },
        { value: '6', unit: 'weeks', label: 'Beginners’ course', context: 'From first lump to glazed pot' },
        { value: '8', unit: 'places', label: 'Per class', context: 'So everyone gets a wheel' }
      ]),
      ...set(home, 'foundation.media.gallery', { eyebrow: 'Recent work', heading: 'From this month’s firing' }),
      ...items(home, 'foundation.media.gallery', 'images', [
        { image: pic('bowls'), caption: 'Breakfast bowls in oatmeal and celadon' },
        { image: pic('mugs'), caption: 'Mugs in our four house glazes' },
        { image: pic('kiln'), caption: 'The kiln, opened after a glaze firing' }
      ]),
      ...set(home, 'foundation.testimonials.grid', { eyebrow: 'From the classes', heading: 'What people say after six weeks', lead: '' }),
      ...items(home, 'foundation.testimonials.grid', 'items', [
        {
          quote: 'I had never touched clay before. Six weeks later I have a set of slightly wonky bowls I use every single day.',
          name: 'Priya Natarajan',
          role: 'Autumn beginners’ class'
        },
        {
          quote: 'The best Tuesday evenings of my year. Patient teaching, and the kiln does the magic.',
          name: 'Tom Ellery',
          role: 'Spring beginners’ class'
        },
        {
          quote: 'They made a dinner service for our restaurant that our guests ask about every week.',
          name: 'Martha Lund',
          role: 'Head chef, The Long Table'
        }
      ]),
      ...set(home, 'foundation.cta.banner', {
        eyebrow: 'Classes',
        heading: 'A new beginners’ course starts every month',
        lead: 'Six Tuesday evenings, eight places, all clay and firings included. Leave with pots you made yourself.',
        primaryLabel: 'Book a class'
      })
    ],
    'Home'
  );

  // ---- About and Contact, enough to read right in the SEO view and Pages ----
  await apply(
    [
      ...set(about, 'foundation.intro.page', {
        eyebrow: 'About',
        heading: 'Two potters, one kiln and an old rope works',
        lead: 'Ember & Clay opened in 2019 to make useful pots and to teach people how.'
      }),
      ...set(contact, 'foundation.intro.page', {
        eyebrow: 'Contact',
        heading: 'Come and see the studio',
        lead: 'Book a class, ask about a commission, or just call in when the door is open.'
      }),
      {
        type: 'page.update',
        pageId: about.id,
        description: 'Meet the two potters behind Ember & Clay, a pottery studio and school in an old rope works by the harbour.'
      },
      {
        type: 'page.update',
        pageId: home.id,
        description:
          'Handmade stoneware and evening pottery classes for beginners, from a small studio in an old rope works by the harbour.'
      }
    ],
    'About and Contact'
  );

  // ---- The journal (posts) ----
  await apply(
    [
      { type: 'collection.create', collectionId: 'posts', addToNavigation: true },
      { type: 'collection.update', collectionId: 'posts', name: 'Journal' }
    ],
    'Journal'
  );
  await apply(
    [
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_firing',
        title: 'Inside a glaze firing: fourteen hours at 1,280 °C',
        publishedAt: '2026-11-18',
        draft: false,
        author: 'Nell Ashby',
        excerpt: 'What happens between closing the kiln door on a Thursday night and opening it again on Saturday morning.',
        featuredImage: img.kiln,
        body: [
          'We load the kiln on Thursday afternoon, shelf by shelf, with every pot standing clear of its neighbours.',
          '### Climbing slowly',
          'For the first few hours the temperature barely moves. Water still trapped in the glaze has to leave gently, or it takes the glaze with it.',
          '### The last hundred degrees',
          'The final climb to **1,280 °C** is where the glazes melt and the clay turns to stone. Then we wait a day and a half before we dare open the door.'
        ]
      },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_glaze',
        title: 'Why we test every glaze twice',
        publishedAt: '2026-10-30',
        draft: false,
        author: 'Sam Ashby',
        excerpt: 'Twenty test tiles, two firings and a notebook: how a new glaze earns a place on the shelf.',
        featuredImage: img.glazes,
        body: [
          'A new glaze starts life on a test tile, and most never leave it.',
          'We fire each recipe twice, on two shelves of the kiln, because the top and bottom of the kiln never quite agree.'
        ]
      },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_class',
        title: 'Six weeks on the wheel: notes from the autumn class',
        publishedAt: '2026-10-12',
        draft: false,
        author: 'Nell Ashby',
        excerpt: 'Eight beginners, six Tuesdays, and a shelf of bowls nobody expected to make.',
        featuredImage: img.class,
        body: ['On the first evening nobody could centre their clay. By the last, the shelf was full.']
      },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_winter',
        title: 'Winter opening hours and the December studio sale',
        publishedAt: '2026-12-01',
        draft: true,
        author: 'Sam Ashby',
        excerpt: 'When the studio is open over the holidays, and the date of the seconds sale.'
      }
    ],
    'Journal posts'
  );

  // ---- Classes: a structured collection with its own fields and a page per class ----
  await apply(
    [
      {
        type: 'collection.create',
        collectionId: 'classes',
        name: 'Classes',
        kind: 'structured',
        singularName: 'Class',
        route: '/classes/',
        addToNavigation: true,
        fields: {
          startsOn: { type: 'date', label: 'Starts on' },
          sessions: { type: 'string', label: 'Sessions' },
          level: { type: 'enum', label: 'Level', options: ['Beginner', 'Improver', 'All levels'] },
          price: { type: 'number', label: 'Price (£)' },
          places: { type: 'number', label: 'Places' },
          photo: { type: 'image', label: 'Photo' }
        }
      }
    ],
    'Classes'
  );
  const classes = [
    [
      'en_clwheel',
      'Wheel basics',
      '2027-01-12',
      'Six Tuesday evenings, 6.30 to 9',
      'Beginner',
      285,
      8,
      'class',
      'Centre, open and pull your first pots, then trim and glaze them.'
    ],
    [
      'en_clhand',
      'Handbuilding weekend',
      '2027-01-23',
      'Saturday and Sunday, 10 to 4',
      'All levels',
      160,
      10,
      'studio',
      'Pinch, coil and slab: make a set of plates and a lidded jar without a wheel.'
    ],
    [
      'en_clglaze',
      'Glaze chemistry for potters',
      '2027-02-06',
      'One Saturday, 10 to 5',
      'Improver',
      120,
      8,
      'glazes',
      'Mix your own test glazes and learn to read a recipe, from oxides to firing.'
    ],
    [
      'en_clmugs',
      'Make a set of mugs',
      '2027-02-17',
      'Three Wednesday evenings',
      'Beginner',
      150,
      8,
      'mugs',
      'Throw, handle and glaze two mugs you will drink from for years.'
    ]
  ];
  await apply(
    classes.map(([entryId, title, startsOn, sessions, level, price, places, photo, excerpt]) => ({
      type: 'entry.create',
      collectionId: 'classes',
      entryId,
      title,
      draft: false,
      excerpt,
      values: { startsOn, sessions, level, price, places, photo: pic(photo) }
    })),
    'Class entries'
  );

  // The header names the journal as the site does.
  s = await snapshot();
  const blogLink = s.site.shell.header.nodes[header].props.links.find((l) => l.label === 'Blog');
  if (blogLink)
    await apply(
      [
        {
          type: 'instance.setProp',
          owner: { kind: 'shell', id: 'header' },
          nodeId: header,
          prop: 'links',
          itemId: blogLink.id,
          field: 'label',
          value: 'Journal'
        }
      ],
      'Journal link'
    );
  s = await snapshot();
  return { home, about, contact, img, state: s };
}
