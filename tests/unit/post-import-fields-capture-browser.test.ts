/**
 * Design captures of choosing a WordPress export's custom fields in the posts import review (#3879, #6151).
 * Opt-in: it runs only with DESIGN_CAPTURE_DIR set, and writes one PNG per state there (`<state>--<window>.png`). It
 * never runs in CI.
 *
 *   DESIGN_CAPTURE_DIR=/abs/dir npx vitest run --project browser tests/unit/post-import-fields-capture-browser.test.ts
 *   DESIGN_CAPTURE_ONLY=plugin,blog narrows it to some states.
 *
 * Everything on the way is the real thing: each export is written as WordPress writes one, read by the importer's own
 * reader, planned against a Business project and turned into the review the app shows, which the review's own modal
 * renders in Chromium with the app's stylesheet. Four exports: a blog with one custom field, a short ACF field group of
 * events, a directory of properties and their agents, and the Easy Property Listings site of #6151, whose six
 * properties offer about thirty fields with near-identical names.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PostImportPreview } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { readWordPress } from '../../src/main/posts-import/wxr';
import { planPostImport } from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';

const OUT = process.env.DESIGN_CAPTURE_DIR ?? '';
const ONLY = (process.env.DESIGN_CAPTURE_ONLY ?? '').split(',').filter(Boolean);
const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-import-fields.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

/** The windows of #6151: a compact light one, and a wider dark one. */
const WINDOWS = {
  compact: { viewport: { width: 1100, height: 700 }, appearance: 'light' },
  wide: { viewport: { width: 1440, height: 900 }, appearance: 'dark' }
} as const;

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostImportReviewModal } from ${renderer('panels/PostImportReview')};`,
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  'const preview = window.__preview;',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'post-import', opening: 'w1', preview }, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(PostImportReviewModal, { preview, opening: 'w1' })));"
].join('\n');

/** The preload bridge: refreshing the review answers with the next review the harness planned. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  const project = new Proxy({}, { get: (_, key) =>
    key === 'refreshPostImport' ? async () => ({ ok: true, preview: window.__refresh })
    : any('project.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'post-import-fields',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the review did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

// ---- Exports, written as WordPress writes them ----

const cdata = (k: string, v: string) => `<${k}><![CDATA[${v}]]></${k}>`;
const meta = (key: string, value: string) =>
  `<wp:postmeta><wp:meta_key>${key}</wp:meta_key><wp:meta_value><![CDATA[${value}]]></wp:meta_value></wp:postmeta>`;
/** A value ACF keeps, with its reference row. */
const acf = (name: string, key: string, value: string) => meta(name, value) + meta(`_${name}`, key);
const acfField = (id: number, key: string, label: string, name: string, type: string) =>
  `<item><wp:post_id>${id}</wp:post_id>${cdata('wp:post_type', 'acf-field')}${cdata('title', label)}${cdata('wp:post_name', key)}${cdata('wp:status', 'publish')}${cdata('wp:post_parent', '900')}<excerpt:encoded><![CDATA[${name}]]></excerpt:encoded><content:encoded><![CDATA[a:2:{s:4:"type";s:${type.length}:"${type}";s:8:"required";i:0;}]]></content:encoded></item>`;
let nextId = 100;
const item = (type: string, title: string, metas: string, date = '2024-05-04 10:00:00') => {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `<item><wp:post_id>${nextId++}</wp:post_id>${cdata('wp:post_type', type)}${cdata('title', title)}${cdata('wp:post_name', slug)}${cdata('link', `https://quarrylane.example/${type === 'post' ? '' : `${type}/`}${slug}/`)}${cdata('wp:status', 'publish')}${cdata('wp:post_date', date)}<content:encoded><![CDATA[<p>${title}.</p>]]></content:encoded>${metas}</item>`;
};
const wxr = (title: string, items: string[]) =>
  `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><title>${title}</title><link>https://quarrylane.example</link><wp:base_blog_url>https://quarrylane.example</wp:base_blog_url><wp:wxr_version>1.2</wp:wxr_version>${items.join('')}</channel></rss>`;

/** A blog whose posts keep one custom field: the simplest import, which must stay simple. */
const BLOG = wxr('Garden notes', [
  item('post', 'Planting garlic in autumn', meta('subtitle', 'Why October is the month for it')),
  item('post', 'A winter pruning checklist', meta('subtitle', 'Apples, pears and the roses')),
  item('post', 'Saving tomato seed', meta('subtitle', 'Ferment, rinse and dry'))
]);

/** Events with a short ACF field group. */
const EVENTS = wxr('Riverside Hall', [
  acfField(901, 'field_date', 'Event date', 'event_date', 'date_picker'),
  acfField(902, 'field_venue', 'Venue', 'venue', 'text'),
  acfField(903, 'field_price', 'Ticket price', 'ticket_price', 'number'),
  acfField(904, 'field_free', 'Free entry', 'free_entry', 'true_false'),
  acfField(905, 'field_booking', 'Booking link', 'booking_link', 'url'),
  ...[
    ['Spring open day', '20250315', 'Main hall', '0', '1', 'https://riverside.example/book/open-day'],
    ['Folk night', '20250412', 'The Long Room', '12', '0', 'https://riverside.example/book/folk-night'],
    ['Craft fair', '20250510', 'Courtyard', '4', '0', 'https://riverside.example/book/craft-fair'],
    ['Summer concert', '20250621', 'Main hall', '18', '0', 'https://riverside.example/book/summer-concert']
  ].map(([title, date, venue, price, free, link]) =>
    item(
      'event',
      title,
      acf('event_date', 'field_date', date) +
        acf('venue', 'field_venue', venue) +
        acf('ticket_price', 'field_price', price) +
        acf('free_entry', 'field_free', free) +
        acf('booking_link', 'field_booking', link)
    )
  )
]);

/** An Easy Property Listings property's meta, as the plugin keeps it, plus Astra's layout switches. */
const property = (
  p: {
    number: string;
    street: string;
    suburb: string;
    postcode: string;
    price: string;
    bedrooms: string;
    bathrooms: string;
    garage: string;
    land: string;
    building: string;
    status: string;
    category: string;
    id: string;
    heading: string;
  },
  extra = ''
) =>
  meta('property_address_display', 'yes') +
  meta('property_address_street_number', p.number) +
  meta('property_address_street', p.street) +
  meta('property_address_suburb', p.suburb) +
  meta('property_address_state', 'VIC') +
  meta('property_address_postal_code', p.postcode) +
  meta('property_address_country', 'Australia') +
  meta('property_address_hide_map', 'no') +
  meta('property_price_global', p.price) +
  meta('property_price', p.price) +
  meta('property_price_view', `$${Number(p.price).toLocaleString('en-US')}`) +
  meta('property_price_display', 'yes') +
  meta('property_heading', p.heading) +
  meta('property_status', p.status) +
  meta('property_authority', 'exclusive') +
  meta('property_unique_id', p.id) +
  meta('property_category', p.category) +
  meta('property_featured', 'no') +
  meta('property_bedrooms', p.bedrooms) +
  meta('property_bathrooms', p.bathrooms) +
  meta('property_garage', p.garage) +
  meta('property_land_area', p.land) +
  meta('property_land_area_unit', 'squareMeter') +
  meta('property_building_area', p.building) +
  meta('property_building_area_unit', 'squareMeter') +
  extra;

const PROPERTIES = [
  {
    number: '14',
    street: 'Quarry Lane',
    suburb: 'Castlemaine',
    postcode: '3450',
    price: '875000',
    bedrooms: '3',
    bathrooms: '2',
    garage: '1',
    land: '612',
    building: '184',
    status: 'current',
    category: 'House',
    id: 'QL-1014',
    heading: 'Heritage cottage with a deep garden'
  },
  {
    number: '3/27',
    street: 'Mostyn Street',
    suburb: 'Castlemaine',
    postcode: '3450',
    price: '540000',
    bedrooms: '2',
    bathrooms: '1',
    garage: '1',
    land: '0',
    building: '96',
    status: 'current',
    category: 'Apartment',
    id: 'QL-1027',
    heading: 'Light apartment above the main street'
  },
  {
    number: '8',
    street: 'Hargraves Street',
    suburb: 'Chewton',
    postcode: '3451',
    price: '1120000',
    bedrooms: '4',
    bathrooms: '2',
    garage: '2',
    land: '1840',
    building: '246',
    status: 'sold',
    category: 'House',
    id: 'QL-1008',
    heading: 'Family home on a quiet acre'
  },
  {
    number: '52',
    street: 'Barker Street',
    suburb: 'Castlemaine',
    postcode: '3450',
    price: '695000',
    bedrooms: '3',
    bathrooms: '1',
    garage: '1',
    land: '540',
    building: '142',
    status: 'current',
    category: 'Townhouse',
    id: 'QL-1052',
    heading: 'Townhouse a stroll from the station'
  },
  {
    number: '2',
    street: 'Wattle Rise',
    suburb: 'Campbells Creek',
    postcode: '3451',
    price: '760000',
    bedrooms: '3',
    bathrooms: '2',
    garage: '2',
    land: '820',
    building: '170',
    status: 'current',
    category: 'House',
    id: 'QL-1102',
    heading: 'Garden cottage with a studio'
  },
  {
    number: '19',
    street: 'Forest Street',
    suburb: 'Castlemaine',
    postcode: '3450',
    price: '930000',
    bedrooms: '4',
    bathrooms: '2',
    garage: '1',
    land: '700',
    building: '210',
    status: 'current',
    category: 'House',
    id: 'QL-1119',
    heading: 'Weatherboard family home near the gardens'
  }
];
const PROPERTY_TITLES = [
  '14 Quarry Lane',
  '3/27 Mostyn Street',
  '8 Hargraves Street',
  '52 Barker Street',
  '2 Wattle Rise',
  '19 Forest Street'
];

/** The Easy Property Listings site of #6151: six properties, one sold, the first two with Astra's layout switches. */
const LISTINGS = wxr('Quarry Lane Property', [
  item('post', 'Moving to Castlemaine', ''),
  item('post', 'What a building inspection covers', ''),
  ...PROPERTIES.map((p, i) =>
    item(
      'property',
      PROPERTY_TITLES[i],
      property(
        p,
        (i === 0 ? meta('site-content-style', 'boxed') + meta('site-sidebar-style', 'unboxed') : '') +
          (p.status === 'sold'
            ? meta('property_sold_price', '1095000') + meta('property_sold_date', '2024-11-02') + meta('property_sold_price_display', 'no')
            : '')
      )
    )
  )
]);

/** A directory of properties and the agents who list them. */
const AGENT = (name: string, position: string, phone: string, email: string, years: string) =>
  item(
    'agent',
    name,
    meta('agent_position', position) + meta('agent_phone', phone) + meta('agent_email', email) + meta('agent_years', years)
  );
const DIRECTORY = wxr('Quarry Lane Property', [
  ...PROPERTIES.slice(0, 3).map((p, i) => item('property', PROPERTY_TITLES[i], property(p))),
  AGENT('Mara Quinn', 'Principal', '03 5470 1182', 'mara@quarrylane.example', '18'),
  AGENT('Tom Albers', 'Sales agent', '03 5470 1190', 'tom@quarrylane.example', '6'),
  AGENT('Priya Shah', 'Property manager', '03 5470 1201', 'priya@quarrylane.example', '9')
]);

/** The 18 fields #6151 chose: the formatted and numeric prices and the sold date in, the display switches and Astra's out. */
const CHOSEN = [
  'property_address_street_number',
  'property_address_street',
  'property_address_suburb',
  'property_address_state',
  'property_address_postal_code',
  'property_price',
  'property_price_view',
  'property_heading',
  'property_status',
  'property_unique_id',
  'property_category',
  'property_bedrooms',
  'property_bathrooms',
  'property_garage',
  'property_land_area',
  'property_building_area',
  'property_sold_price',
  'property_sold_date'
];

describe.skipIf(!OUT || !browserInstalled)('Custom fields capture (#6151)', { timeout: 600_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  const scratch = mkdtempSync(join(tmpdir(), 'post-import-fields-'));
  const state = createStarterState('business', 'Quarry Lane Property', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const written: string[] = [];

  /** The review the app shows for `text`, with `types` and `fields` chosen, read and planned as the app does. */
  const review = async (name: string, text: string, types: string[], fields: string[] = []): Promise<PostImportPreview> => {
    const file = join(scratch, `${name}.xml`);
    writeFileSync(file, text);
    const source = await readWordPress(file, {}, undefined, undefined, false, types);
    const plan = planPostImport(state, source, '2026-12-15', { customFields: fields });
    const p = postImportPreview(`r-${name}`, plan);
    if (!p.customFields?.length) throw new Error(`${name}: the review offers no custom fields`);
    return p;
  };

  beforeAll(async () => {
    mkdirSync(OUT, { recursive: true });
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 300_000);
  afterAll(async () => {
    await browser?.close();
    rmSync(scratch, { recursive: true, force: true });
    // Every capture asked for is on disk: a harness that wrote nothing is a failure, never a pass.
    const files = new Set(readdirSync(OUT));
    const missing = written.filter((f) => !files.has(f));
    if (missing.length) throw new Error(`captures missing: ${missing.join(', ')}`);
    console.log(`DESIGN_CAPTURES ${written.length} in ${OUT}`);
  }, 60_000);

  const open = async (p: PostImportPreview, win: keyof typeof WINDOWS, refresh?: PostImportPreview, height?: number) => {
    const { viewport, appearance } = WINDOWS[win];
    const page = await (
      await browser.newContext({ viewport: height ? { width: viewport.width, height } : viewport, reducedMotion: 'reduce' })
    ).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const data = JSON.stringify(p).replace(/</g, '\\u003c');
    const next = JSON.stringify(refresh ?? null).replace(/</g, '\\u003c');
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html data-appearance="${appearance}"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__preview = ${data}; window.__refresh = ${next};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.getByTestId('post-import-fields').waitFor();
    await page.evaluate('document.fonts.ready');
    return { page, errors };
  };

  /** The custom fields' heading at the top of the review's scrolling body, as an author arriving at them sees it. */
  const toFields = async (page: Page) => {
    // A string, run in the page: the tests are type-checked without the DOM's types.
    await page.evaluate(`(() => {
      const fields = document.querySelector('[data-testid="post-import-fields"]').closest('.post-import-choice');
      let box = fields.parentElement;
      while (box && !(box.scrollHeight > box.clientHeight + 1 && getComputedStyle(box).overflowY !== 'visible')) box = box.parentElement;
      if (box) box.scrollTop += fields.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
    })()`);
    await page.waitForTimeout(150);
  };

  const shoot = async (page: Page, errors: string[], name: string) => {
    expect(errors).toEqual([]);
    const file = `${name}.png`;
    // Verified on screen before it is written: the field list is there and shows its labels.
    const shown = await page.getByTestId('post-import-fields').isVisible();
    if (!shown) throw new Error(`${name}: the custom fields are not on screen`);
    await page.screenshot({ path: join(OUT, file) });
    written.push(file);
  };

  /** The checkbox that ticks custom field `key`: by its meta key where the row carries it, else by its label and kind. */
  const fieldBox = (page: Page, p: PostImportPreview, key: string) => {
    const group = page.getByTestId('post-import-fields');
    const keyed = group.locator(`input[type="checkbox"][data-field-key="${key}"]`);
    const label = p.customFields!.find((f) => f.key === key)!.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const named = group.getByRole('checkbox', { name: new RegExp(`^${label}( (Text|Number|Yes or no|Date|Link|Choice|List)\\b|$)`) });
    return keyed.or(named).first();
  };

  const wanted = (state: string) => !ONLY.length || ONLY.some((o) => state.startsWith(o));

  it('captures each export in each window', async () => {
    if (wanted('blog')) {
      const p = await review('blog', BLOG, ['post']);
      for (const win of ['compact', 'wide'] as const) {
        const { page, errors } = await open(p, win);
        await toFields(page);
        await shoot(page, errors, `blog-one-field--${win}`);
        await page.context().close();
      }
    }
    if (wanted('acf')) {
      const p = await review('events', EVENTS, ['event'], ['event_date', 'venue', 'ticket_price']);
      for (const win of ['compact', 'wide'] as const) {
        const { page, errors } = await open(p, win);
        await toFields(page);
        await shoot(page, errors, `acf-short--${win}`);
        await page.context().close();
      }
    }
    if (wanted('directory')) {
      const p = await review('directory', DIRECTORY, ['property', 'agent'], ['property_price_view', 'agent_phone', 'agent_email']);
      for (const win of ['compact', 'wide'] as const) {
        const { page, errors } = await open(p, win);
        await toFields(page);
        await shoot(page, errors, `directory-mixed--${win}`);
        // The sample, reached from the list's Preview.
        if (win === 'wide') {
          await page.getByRole('button', { name: /^Preview the chosen fields/ }).click();
          await page.waitForTimeout(200);
          await shoot(page, errors, 'directory-preview--wide');
        }
        await page.context().close();
      }
    }
    if (wanted('plugin')) {
      const fresh = await review('listings', LISTINGS, ['post', 'property']);
      const chosen = await review('listings-chosen', LISTINGS, ['post', 'property'], CHOSEN);
      for (const win of ['compact', 'wide'] as const) {
        // Arriving: nothing ticked yet.
        {
          const { page, errors } = await open(fresh, win);
          await toFields(page);
          await shoot(page, errors, `plugin-arrive--${win}`);
          await page.context().close();
        }
        // Choosing: the 18 ticked one by one, as an author does, before the review is updated.
        {
          const { page, errors } = await open(fresh, win, chosen);
          await toFields(page);
          for (const key of CHOSEN) await fieldBox(page, fresh, key).check();
          await toFields(page);
          await shoot(page, errors, `plugin-choosing--${win}`);
          // The rest of the list, below the fold of the window.
          await fieldBox(page, fresh, fresh.customFields!.at(-1)!.key).scrollIntoViewIfNeeded();
          await page.waitForTimeout(150);
          await shoot(page, errors, `plugin-choosing-end--${win}`);
          if (win === 'compact') {
            // Going back up by keyboard: the focused box clears the held bar.
            await fieldBox(page, fresh, fresh.customFields!.at(-1)!.key).focus();
            for (let i = 0; i < 9; i++) await page.keyboard.press('Shift+Tab');
            await page.waitForTimeout(150);
            await shoot(page, errors, 'plugin-focus-up--compact');
            // Finding a field by what it holds: the example that matched shows first.
            await page.getByRole('textbox', { name: /^Find a field/ }).fill('apartment');
            await page.waitForTimeout(150);
            await shoot(page, errors, 'plugin-find--compact');
            await page.getByRole('textbox', { name: /^Find a field/ }).fill('');
          }
          await page.context().close();
        }
        // Revisiting: the 18 ticked, the review updated with them, and the author back to check them.
        {
          const { page, errors } = await open(fresh, win, chosen);
          await toFields(page);
          for (const key of CHOSEN) await fieldBox(page, fresh, key).check();
          await page.getByRole('button', { name: 'Update review' }).click();
          await page.getByRole('button', { name: /^Preview the chosen fields/ }).waitFor();
          await toFields(page);
          await shoot(page, errors, `plugin-revisit--${win}`);
          // Checking them: the chosen ones alone, then the sample from the bar's Preview.
          await page.getByRole('radio', { name: 'Chosen' }).click();
          await toFields(page);
          await shoot(page, errors, `plugin-revisit-chosen--${win}`);
          await page.getByRole('button', { name: /^Preview the chosen fields/ }).click();
          await page.waitForTimeout(200);
          await shoot(page, errors, `plugin-preview--${win}`);
          await page.context().close();
        }
      }
      // The whole section at once, in a window tall enough to hold it, for reading the list end to end.
      {
        const { page, errors } = await open(chosen, 'compact', undefined, 2400);
        await toFields(page);
        await shoot(page, errors, 'plugin-revisit-full--compact');
        await page.context().close();
      }
    }
    expect(written.length).toBeGreaterThan(0);
  });
});
