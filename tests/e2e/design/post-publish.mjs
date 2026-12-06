// Design capture for the two publishes the post writer sits between: the post's own Publish (out of drafts, into the
// website) under the toolbar's site Publish (the whole website, to its host). Drives the real (built) app through a
// draft and a published post with no host, a host bound but never published to, a live site, a post published since
// the site was, the review Publish asks first, the notice after it, a site publish under way and a post whose text
// could not be saved, at 1440, 1280 and 960 wide, in light and dark. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/post-publish.mjs
//
// The host is the app's own fake (src/main/hosting/test-hook.ts), as in publish-status.mjs: nothing is published
// anywhere. Every capture checks its state on screen after it settles and throws rather than writing a wrong image.
// Files are named `{state}--{width}--{theme}.png`: `top` crops are the toolbar, the post bar and the top of the paper
// across the whole window; `window` captures are the whole window.
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MOD, createProject, eventually, launch, scratch, withTimeout } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('post publish capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT) throw new Error('DESIGN_CAPTURE_DIR must name a directory outside the repository');
mkdirSync(OUT, { recursive: true });
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const WIDTHS = { 1440: 960, 1280: 800, 960: 900 };

const { WORK, cleanup } = scratch('design-post-publish');
const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1440, height: 960 } });
win.setDefaultTimeout(15000);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const dialog = win.getByRole('dialog', { name: 'Publish your website' });
const bar = win.locator('.post-bar');

async function size(width) {
  await win.setViewportSize({ width, height: WIDTHS[width] });
  await pause(700);
}

/** The toolbar, the post bar and the top of the paper, the whole window wide. */
async function topClip() {
  const vp = win.viewportSize();
  const b = await bar.boundingBox();
  if (!b) throw new Error('the post bar has no box');
  return { x: 0, y: 0, width: vp.width, height: Math.min(vp.height, Math.ceil(b.y + b.height + 110)) };
}

/**
 * Capture a state at the window's width in each theme: `verify` must hold at the moment of capture. `region` is
 * `top` or `window`.
 */
async function shot(state, verify, { themes = BOTH, region = 'top', keepPointer = false } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    if (!keepPointer) await win.mouse.move(24, win.viewportSize().height - 60);
    await pause(320);
    if (!(await verify().catch(() => false))) throw new Error(`state "${state}" (${theme}) did not render; refusing to write`);
    const path = join(OUT, `${state}--${win.viewportSize().width}--${theme}.png`);
    await win.screenshot({ path, ...(region === 'top' ? { clip: await topClip() } : {}) });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}
/** At 1440 in both themes, then 1280 and 960 in light. */
async function atWidths(state, verify, opts = {}) {
  await shot(state, verify, opts);
  for (const w of [1280, 960]) {
    await size(w);
    await shot(state, verify, { ...opts, themes: LIGHT });
  }
  await size(1440);
}

const apply = (operations, label = 'Seed') =>
  win.evaluate(
    async ({ operations, label }) => {
      const r = await window.builder.project.apply({ operations }, { label });
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      return r;
    },
    { operations, label }
  );
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());

// ---- A project with a blog: a draft and a published post ----
const sites = join(WORK, 'sites');
try {
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: sites, starter: 'business', sampleImages: true });
} catch (error) {
  const again = win.locator('.status-card').getByRole('button', { name: 'Try again' });
  if (!(await again.count())) throw error;
  await again.click();
  await win.frameLocator('.frame-box iframe').locator('h1').first().waitFor({ timeout: 240000 });
}
await pause(1200);
await win.locator('.rail [aria-label="Content"]').click();
await win.locator('.post-writer [data-starter="posts"]').click();
await eventually(async () => {
  if (!(await snapshot()).state.collections.posts) throw new Error('no blog yet');
}, 20000);
const BODY = [
  'Every firing is a small act of faith. We load the kiln on a Friday afternoon, close the lid, and for two days the work is out of our hands.',
  '### What we changed this time',
  'This month we moved the **celadon** pots to the middle shelf, where the heat is most even, and slowed the last hundred degrees to let the glaze settle.',
  'Next month we try a long cool-down for the tenmoku, which should bring out the rust tones on the rims.'
];
await apply([
  {
    type: 'entry.create',
    collectionId: 'posts',
    entryId: 'en_kiln0001',
    title: 'Opening the kiln after the spring glaze firing',
    publishedAt: '2026-11-12',
    author: 'Mere Tākao',
    excerpt: 'What changed in the March firing, and why the celadon came out the way it did.',
    body: BODY
  },
  {
    type: 'entry.create',
    collectionId: 'posts',
    entryId: 'en_open0002',
    title: 'Open studio weekend',
    publishedAt: '2026-10-02',
    draft: false,
    author: 'Mere Tākao',
    excerpt: 'Two days of demonstrations, a seconds table and tea.',
    body: [
      'We opened the doors for two days and nearly three hundred people came through.',
      'Thank you to everyone who bought a mug from the seconds table.'
    ]
  }
]);
await pause(600);

/** Open a post of the blog in the writer. */
async function open(title) {
  const back = win.locator('.posts-panel .posts-back');
  if (await back.isVisible().catch(() => false)) {
    await back.click();
    await pause(400);
  }
  await win
    .locator('.posts-panel [data-collection="posts"]')
    .first()
    .click()
    .catch(() => undefined);
  await pause(400);
  const row = win.locator('.post-row', { hasText: title }).first();
  await ((await row.locator('.post-open').count()) ? row.locator('.post-open').first() : row).click();
  await eventually(async () => {
    if ((await win.locator('.post-title-input').inputValue()) !== title) throw new Error(`the writer does not show “${title}” yet`);
  }, 20000);
  await win.locator('.post-scroll').evaluate((el) => (el.scrollTop = 0));
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await pause(500);
}
const writerShows = (title) => async () => (await win.locator('.post-title-input').inputValue()) === title && (await bar.isVisible());
const DRAFT = 'Opening the kiln after the spring glaze firing';
const PUBLISHED = 'Open studio weekend';
const isDraft = async () => /Draft/.test(await bar.innerText());

// ---- No host: the site is published from the dialog, or exported ----
await open(DRAFT);
await atWidths('draft-nohost', async () => (await writerShows(DRAFT)()) && (await isDraft()));
await open(PUBLISHED);
await shot('published-nohost', writerShows(PUBLISHED), { themes: LIGHT });

// ---- A fake Netlify, as publish-status.mjs has it: an upload that can be held, a check at the host that passes ----
await app.evaluate(() => {
  const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
  if (!hook) throw new Error('an automated run has the hosting test hook');
  const fake = (globalThis.__fakeNetlify = { hold: false, held: false, release: null, deploys: 0 });
  const account = { id: 'acc-1', name: 'Harbour Lane' };
  const sites = [{ id: 'site-1', name: 'harbour-lane', accountId: 'acc-1', kind: 'site', url: 'https://harbour-lane.netlify.app/' }];
  hook.use('netlify', {
    capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: true } } },
    listDomains: async () => [],
    getDomain: async () => {
      throw new hook.HostingError('not-found', 'No such domain.');
    },
    removeDomain: async () => undefined,
    addDomain: async (_t, _target, name) => ({ name, status: 'waiting-dns', records: [], needsManagedDns: false }),
    listEnv: async () => [],
    setEnv: async () => undefined,
    verifyToken: async () => ({ accounts: [account], user: 'Sam Example' }),
    listSites: async () => ({ accounts: [account], sites, user: 'Sam Example' }),
    readProductionUrl: async (_t, { siteId }) => sites.find((s) => s.id === siteId)?.url ?? null,
    deployServer: async () => ({ deployId: 'dep-server', url: 'https://harbour-lane.netlify.app/' }),
    createSite: async (_t, { name }) => ({ id: 'site-2', name, accountId: 'acc-1', kind: 'site', url: `https://${name}.netlify.app/` }),
    liveDeployment: async () => null,
    deployFiles: async (_t, { files, signal, onProgress }) => {
      onProgress?.(Math.ceil(files.length / 3), files.length);
      if (fake.hold)
        await new Promise((resolve, reject) => {
          fake.held = true;
          fake.release = resolve;
          signal.addEventListener('abort', () => reject(new hook.HostingError('cancelled', 'The upload was called off.')), { once: true });
        }).finally(() => (fake.held = false));
      onProgress?.(files.length, files.length);
      fake.deploys++;
      return { deployId: `dep-${fake.deploys}`, url: 'https://harbour-lane.netlify.app/' };
    }
  });
  hook.smokeFetch(
    async () =>
      new Response('<!doctype html><html><body><h1>Harbour Lane Studio</h1></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' }
      })
  );
});
const held = () => app.evaluate(() => globalThis.__fakeNetlify.held);
const release = () => app.evaluate(() => globalThis.__fakeNetlify.release());
const holdNext = (hold) => app.evaluate((_e, h) => void (globalThis.__fakeNetlify.hold = h), hold);

async function openDialog() {
  await win.keyboard.press(`${MOD}+e`);
  await dialog.waitFor();
  await pause(400);
}
async function closeDialog() {
  await win.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  await pause(300);
}

// ---- Netlify connected and a site chosen, never published to ----
await openDialog();
const picker = dialog.getByRole('combobox', { name: /Where to publish|Publish somewhere else/ });
if ((await picker.getAttribute('aria-expanded')) !== 'true') await picker.click();
await win.getByRole('option', { name: /^Netlify/ }).click();
await pause(300);
const netlify = dialog.locator('[data-host="netlify"]');
await netlify.getByLabel('Personal access token').fill('netlify-design-token-0123456789');
await netlify.getByRole('button', { name: /^(Test and connect|Connect)$/ }).click();
await eventually(async () => {
  if (!/harbour-lane/.test(await netlify.textContent())) throw new Error('sites not listed yet');
}, 30000);
const fold = netlify.locator('details.host-panel-list');
if ((await fold.count()) && (await fold.getAttribute('open')) === null) await fold.locator('summary').click();
await netlify.locator('.host-panel-sites li').filter({ hasText: 'harbour-lane' }).getByRole('button').click();
await dialog.getByTestId('publish-target').waitFor();
await closeDialog();

await open(DRAFT);
await atWidths(
  'draft-never',
  async () =>
    (await writerShows(DRAFT)()) && (await isDraft()) && (await win.getByTestId('publish-state').getAttribute('data-state')) === 'never'
);
await open(PUBLISHED);
await shot(
  'published-never',
  async () => (await writerShows(PUBLISHED)()) && (await win.getByTestId('publish-state').getAttribute('data-state')) === 'never',
  { themes: LIGHT }
);

// ---- The first publish, from the dialog: live ----
await openDialog();
await win.locator('.modal-body').evaluate((el) => (el.scrollTop = 0));
await dialog.locator('.publish-go').click();
await eventually(
  async () => {
    if ((await dialog.getByTestId('publish-outcome').getAttribute('data-outcome')) !== 'live') throw new Error('not live yet');
  },
  300000,
  500
);
await closeDialog();
const siteState = () => win.getByTestId('publish-state').getAttribute('data-state');
await eventually(async () => {
  if ((await siteState()) !== 'live') throw new Error('the toolbar does not say Live yet');
}, 30000);

// ---- A live site: the published post on it, and a draft not on it ----
await open(PUBLISHED);
await atWidths('published-live', async () => (await writerShows(PUBLISHED)()) && (await siteState()) === 'live');
await open(DRAFT);
await atWidths('draft-live', async () => (await writerShows(DRAFT)()) && (await isDraft()) && (await siteState()) === 'live');

// ---- Publish the draft: the review it asks first, the notice after, and the post published but not live ----
await bar.locator('.btn-primary').first().click();
await pause(900);
if (
  await win
    .locator('.modal')
    .isVisible()
    .catch(() => false)
) {
  await shot('publish-review', () => win.locator('.modal').isVisible(), { region: 'window' });
  await size(960);
  await shot('publish-review', () => win.locator('.modal').isVisible(), { region: 'window', themes: LIGHT });
  await size(1440);
  await win.locator('.modal-foot .btn-primary').click();
  await win.locator('.modal').waitFor({ state: 'detached' });
} else console.log('Publish asked nothing first: no publish-review capture');
await eventually(async () => {
  if (await isDraft()) throw new Error('still a draft');
}, 20000);
await pause(700);
await shot('published-notice', async () => (await win.locator('.toast').count()) > 0, { region: 'window', themes: BOTH });
await win.evaluate(() => document.querySelectorAll('[aria-label="Dismiss notice"]').forEach((b) => b instanceof HTMLElement && b.click()));
await pause(500);
await atWidths('published-pending', async () => (await writerShows(DRAFT)()) && !(await isDraft()) && (await siteState()) === 'changes');

// ---- The site published from the toolbar, held at its upload: publishing under way ----
await holdNext(true);
await win.getByTestId('publish-button').click();
await withTimeout(
  eventually(
    async () => {
      if (!(await held())) throw new Error('not at the upload yet');
    },
    300000,
    500
  ),
  305000,
  'the toolbar publish'
);
await pause(600);
await shot(
  'publishing',
  async () => (await writerShows(DRAFT)()) && /Publishing/.test(await win.getByTestId('publish-button').innerText()),
  { keepPointer: true, region: 'window' }
);
await size(960);
await shot('publishing', async () => /Publishing/.test(await win.getByTestId('publish-button').innerText()), {
  keepPointer: true,
  region: 'window',
  themes: LIGHT
});
await size(1440);
await release();
await eventually(
  async () => {
    if ((await siteState().catch(() => null)) !== 'live') throw new Error('not live yet');
  },
  300000,
  500
);
await win.keyboard.press('Escape');
await pause(600);
await shot('published-live-after', async () => (await writerShows(DRAFT)()) && (await siteState()) === 'live', { themes: LIGHT });

// ---- Text that could not be saved: the post changed elsewhere before it saved ----
const p = win.locator('.post-body p').last();
await p.click();
await win.keyboard.press('End');
await win.keyboard.type(' One more sentence before it saves.');
await apply(
  [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_kiln0001', body: ['Someone else rewrote this post.'] }],
  'Changed elsewhere'
);
await eventually(async () => {
  if (!(await win.locator('.post-problem').isVisible())) throw new Error('no note yet');
}, 20000);
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
await win.locator('.post-scroll').evaluate((el) => (el.scrollTop = 0));
await pause(400);
await shot('not-saved', () => win.locator('.post-problem').isVisible(), { themes: LIGHT });
await size(960);
await shot('not-saved', () => win.locator('.post-problem').isVisible(), { themes: LIGHT });
await size(1440);

await app.close();
const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`post publish capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
cleanup();
