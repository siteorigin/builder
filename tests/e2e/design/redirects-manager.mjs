// Design capture for the Redirects manager in Site settings: the list of redirects, the add and change form, the
// automatic redirects left by moved pages and posts, the ones with a problem, a long list and the empty state.
// Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/redirects-manager.mjs
//
// Drives the real (built) app with a populated business site. The redirects are written into the project's
// siteorigin/site.json and the project reopened, the way a project with a history of moves opens: that is the only seam
// that records automatic redirects (ones a move keeps) without exporting the site first. Writes `{state}--{theme}.png`,
// the whole window. Every capture is checked on screen after it settles, and a state that did not render throws instead
// of writing a wrong image.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('redirects manager capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'redirects-manager');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-redirects-')));
const { app, win } = await launch(WORK);
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 1180, height: 760 };

await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

const view = '.site-settings-view';
const group = `${view} .ssv-group[data-ssv-group="redirects"]:not([hidden])`;
const scroller = `${view} .ssv-scroll`;
const card = `${group} [data-section="site-redirects"]`;

/** Capture `state` per theme, the whole window. `check` must be visible at the moment of capture. */
async function shot(state, check, { themes = ['light'], before } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(250);
    if (before) await before();
    await win.mouse.move(2, 600);
    await pause(250);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const apply = (operations, label) =>
  win.evaluate(([ops, l]) => window.builder.project.apply({ operations: ops }, { label: l }), [operations, label]);
const mustApply = async (operations, label) => {
  const r = await apply(operations, label);
  if (!r?.ok) throw new Error(`could not apply "${label}": ${JSON.stringify(r?.error)}`);
  await pause(900);
};
const scrollTo = (fraction) =>
  win.evaluate(
    ([s, f]) => {
      const el = document.querySelector(s);
      el.scrollTop = (el.scrollHeight - el.clientHeight) * f;
    },
    [scroller, fraction]
  );
/** Scroll so `sel` sits `offset` pixels below the scroller's top edge. */
const scrollToEl = (sel, offset = 24) =>
  win.evaluate(
    ([s, scr, o]) => {
      const el = document.querySelector(s);
      if (!el) throw new Error(`nothing matches ${s}`);
      const box = document.querySelector(scr);
      box.scrollTop = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - o;
    },
    [sel, scroller, offset]
  );
const blur = () => win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());

/** Site settings, at Redirects. */
async function openRedirects() {
  // A reopened project can come back with Site settings already open, where the rail's button would close it.
  if (!(await win.locator(view).isVisible())) await win.locator('[data-rail="site"]').first().click();
  await win.locator(view).waitFor();
  await win.locator('.ssg-row[data-group="redirects"]').click();
  await win.locator(group).waitFor();
  await blur();
  await pause(600);
}

/** Replace the site's redirects on disk and reopen the project on them. */
async function seed(dir, redirects) {
  await win.evaluate(() => window.builder.projects.close());
  await win.waitForSelector('.welcome');
  const file = join(dir, 'siteorigin', 'site.json');
  const site = JSON.parse(readFileSync(file, 'utf8'));
  if (redirects.length) site.redirects = redirects;
  else delete site.redirects;
  writeFileSync(file, JSON.stringify(site, null, 2));
  const opened = await win.evaluate((d) => window.builder.projects.open(d), dir);
  if (!opened?.ok) throw new Error(`could not reopen: ${opened?.message}`);
  await win.waitForSelector('.editor', { timeout: 120000 });
  await pause(2500);
  const count = (await snapshot()).state.site.redirects?.length ?? 0;
  if (count !== redirects.length) throw new Error(`seeded ${redirects.length} redirects, the project has ${count}`);
}

// ---- A populated business site, with a published post or two ----
// Only the editor is waited for: Site settings needs no preview, and a busy machine can take minutes to start one.
const created = await win.evaluate(
  (d) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: d, starter: 'business', sampleImages: true }),
  join(WORK, 'sites')
);
if (!created?.ok) throw new Error(`project creation failed: ${created?.message}`);
await win.waitForSelector('.editor', { timeout: 120000 });
await pause(2500);
const first = await snapshot();
const dir = first.dir;
const pageId = (title) => {
  const p = Object.values(first.state.pages).find((x) => x.title === title);
  if (!p)
    throw new Error(
      `no page called ${title}; pages: ${Object.values(first.state.pages)
        .map((x) => x.title)
        .join(', ')}`
    );
  return p.id;
};
await mustApply(
  [
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_winter',
      title: 'Winter opening hours',
      publishedAt: '2026-11-14',
      draft: false
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_launch',
      title: 'Introducing the garden design studio',
      publishedAt: '2026-10-02',
      draft: false
    }
  ],
  'Design capture: posts'
);

// ---- Empty ----
await openRedirects();
await shot('empty', card, { themes: ['light', 'dark'] });

// ---- Populated: automatic and added redirects, every kind of destination, and every kind of problem ----
const pages = Object.values(first.state.pages).map((p) => p.title);
console.log('pages', pages.join(', '));
const home = first.state.site.homePageId;
const p1 = pageId('About');
const p2 = pageId('Contact');
const POPULATED = [
  // Kept by moves: no `custom`.
  { from: '/about-us/', pageId: p1 },
  { from: '/get-in-touch/', pageId: p2 },
  { from: '/blog/winter-hours/', entryId: 'en_winter' },
  // Added by the author.
  { from: '/old-services/', custom: true, pageId: home },
  { from: '/brochure.pdf', custom: true, to: '/services/#brochure' },
  { from: '/shop/', custom: true, to: 'https://shop.harbourlane.example/', temporary: true },
  { from: '/garden-design-studio-launch-announcement-2025/', custom: true, entryId: 'en_launch' },
  { from: '/contact-us/', custom: true, pageId: p2, temporary: true },
  // Problems: a chain, a loop, a missing destination, an invalid address, one sending visitors to itself.
  { from: '/services-old/', custom: true, to: '/old-services/' },
  { from: '/studio-a/', custom: true, to: '/studio-b/' },
  { from: '/studio-b/', custom: true, to: '/studio-a/' },
  { from: '/team/', custom: true, to: '/our-people/' },
  { from: '/prices/', custom: true, to: '/Prices & Plans/' },
  { from: '/gallery/', custom: true, to: '/gallery/' },
  { from: '/faq/', custom: true, pageId: p1 }
];
await seed(dir, POPULATED);
await openRedirects();
const healthy = `${card} .so-redirect`;
await shot('populated', healthy, { themes: ['light', 'dark'], before: () => scrollTo(0) });
await shot('populated-problems', `${card} .so-redirect.has-error`, {
  themes: ['light', 'dark'],
  before: () => scrollToEl(`${card} .so-redirect:is(.has-error, .has-warning)`, 60)
});
await shot('populated-end', healthy, { before: () => scrollTo(1) });

// ---- Narrowed to the ones that need attention ----
await scrollTo(0);
await win.locator(`${card} [role="radio"]`, { hasText: 'Needs attention' }).click();
await pause(400);
await blur();
await shot('attention', `${card} .so-redirect.has-error`, { themes: ['light', 'dark'], before: () => scrollTo(0) });
await win.locator(`${card} [role="radio"]`, { hasText: 'All' }).first().click();
await pause(300);

// ---- The add form: open, refused empty, and filled in for an address ----
await scrollTo(0);
await win.locator('#site-redirects-add').click();
await pause(400);
await shot('add-open', `${card} .so-redirect-form`, { before: () => scrollTo(0) });
await win.locator(`${card} .so-redirect-form button[type="submit"]`).click();
await pause(300);
await shot('add-error', `${card} .so-redirect-form .field-error`, { before: () => scrollTo(0) });
await win.locator(`${card} .so-redirect-form input`).first().fill('/spring-sale/');
await win.locator(`${card} .so-redirect-form [role="radio"]`, { hasText: 'An address' }).click();
await win.locator(`${card} .so-redirect-form input`).nth(1).fill('/services/?offer=spring');
await win.locator(`${card} .so-redirect-form [role="radio"]`, { hasText: 'Temporary' }).click();
await pause(300);
await shot('add-address', `${card} .so-redirect-form`, { themes: ['light', 'dark'], before: () => scrollTo(0) });
await win.locator(`${card} .so-redirect-form button`, { hasText: 'Cancel' }).click();
await pause(400);

// ---- Changing one: an automatic redirect to a page, and an added one to an address ----
await win.locator(`${card} [data-from="/get-in-touch/"] .so-redirect-edit`).click();
await pause(400);
await shot('edit-page', `${card} [data-from="/get-in-touch/"] .so-redirect-form`, {
  themes: ['light', 'dark'],
  before: () => scrollToEl(`${card} [data-from="/get-in-touch/"]`, 120)
});
await win.locator(`${card} .so-redirect-form button`, { hasText: 'Cancel' }).click();
await pause(300);
await win.locator(`${card} [data-from="/prices/"] .so-redirect-edit`).click();
await pause(400);
await shot('edit-problem', `${card} [data-from="/prices/"] .so-redirect-form`, {
  before: () => scrollToEl(`${card} [data-from="/prices/"]`, 160)
});
await win.locator(`${card} .so-redirect-form button`, { hasText: 'Cancel' }).click();
await pause(300);

// ---- The narrower window ----
await win.setViewportSize(NARROW);
await pause(700);
await shot('narrow', healthy, { before: () => scrollTo(0) });
await win.setViewportSize(WIDE);
await pause(500);

// ---- Built as a Node.js server: the server answers the old addresses itself ----
await mustApply([{ type: 'site.update', deployTarget: 'node' }], 'Design capture: node');
await shot('node', `${card} .so-redirects-node`, { before: () => scrollTo(1) });
await mustApply([{ type: 'site.update', deployTarget: null }], 'Design capture: static');

// ---- A long list: a migrated site's worth of old addresses ----
const LONG = [];
const sections = ['news', 'services', 'projects', 'team', 'events', 'shop'];
for (let i = 0; i < 84; i++) {
  const s = sections[i % sections.length];
  const auto = i % 5 === 0;
  const target =
    i % 3 === 0
      ? { pageId: [p1, p2, home][(i / 3) % 3] }
      : i % 3 === 1
        ? { to: ['/about/', '/contact/', '/about/#team'][i % 3 === 1 ? ((i - 1) / 3) % 3 : 0] }
        : { entryId: i % 2 ? 'en_winter' : 'en_launch' };
  LONG.push({
    from: `/archive/${s}/${2014 + (i % 9)}/item-${String(i + 1).padStart(3, '0')}.html`,
    ...(auto ? {} : { custom: true }),
    ...target,
    ...(i % 11 === 4 ? { temporary: true } : {})
  });
}
LONG.splice(37, 0, { from: '/archive/missing/', custom: true, to: '/nowhere-now/' });
await seed(dir, LONG);
await openRedirects();
await shot('long', healthy, { themes: ['light', 'dark'], before: () => scrollTo(0) });
await shot('long-mid', healthy, { before: () => scrollTo(0.45) });

// ---- Finding one in the long list, and finding none ----
await scrollTo(0);
await win.locator(`${card} input[type="search"]`).fill('contact');
await pause(500);
await shot('find', healthy, { before: () => scrollTo(0) });
await win.locator(`${card} input[type="search"]`).fill('/no-such-page/');
await pause(500);
await shot('find-none', `${card} input[type="search"]`, { before: () => scrollTo(0) });
await win.locator(`${card} input[type="search"]`).fill('');
await pause(400);

// ---- Removing one from the middle: the notice offers Undo, and focus stays in the list ----
await scrollToEl(`${card} [data-from="/archive/missing/"]`, 300);
await win.locator(`${card} [data-from="/archive/missing/"] button`, { hasText: 'Remove' }).click();
await pause(700);
await shot('removed', '.toast-text', { before: () => win.mouse.move(2, 600) });

await app.close();
rmSync(WORK, { recursive: true, force: true });

// Count what is on disk ourselves, rather than trusting the run.
const pngs = readdirSync(OUT).filter((f) => f.endsWith('.png'));
for (const p of written) if (!pngs.includes(p.split('/').pop())) throw new Error(`missing ${p}`);
if (errors.length) console.log('page errors:', errors.join('\n'));
console.log(`redirects manager capture: ${written.length} images in ${OUT}`);
