// Design capture for the README's screenshots: the real (built) app editing Ember & Clay, a made-up pottery studio
// (readme-site.mjs), in light mode. Opt-in only, never part of `npm run test:e2e`, and it never calls a real provider
// or host: the AI run is pushed through the same `ai:event` channel the agent uses, beside a real edit, the live
// session through `live:state`, and the publish goes to a stand-in Netlify through the hosting test hook, with a
// placeholder key, token and invite link that go nowhere.
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] [DESIGN_ONLY=regex] node tests/e2e/design/readme.mjs
//
// Writes `{state}.png` at the display's density (2x on a Retina Mac): the whole 1440x900 window, and for some states
// a crop as `{state}-crop.png`. Every capture is checked on screen after it settles; a state that did not render
// throws instead of writing a wrong image. To refresh the README, convert the chosen captures to WebP (`cwebp -q 85`)
// and upload them to the R2 bucket the README's images come from (CLAUDE.md, "Audit, issue and PR screenshots").
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MOD, eventually, openAppSettings } from '../harness.mjs';
import { buildSite, SITE_NAME } from './readme-site.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('README capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'readme');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-readme-')));
const ONLY = process.env.DESIGN_ONLY ? new RegExp(process.env.DESIGN_ONLY) : null;
const W = 1440;
const H = 900;

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const pause = (ms) => win.waitForTimeout(ms);
const frame = win.frameLocator('.frame-box iframe');
const written = [];

await win.waitForSelector('.welcome');
await app.evaluate(
  ({ BrowserWindow }, [w, h]) => {
    const bw = BrowserWindow.getAllWindows()[0];
    bw.unmaximize();
    bw.setContentSize(w, h);
  },
  [W, H]
);
await pause(700);
const got = await win.evaluate(() => [innerWidth, innerHeight]);
if (got[0] !== W || got[1] !== H) throw new Error(`window is ${got.join('x')}, expected ${W}x${H}`);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'light' }));
// A placeholder key, never sent: the AI tab then shows the composer rather than the connect prompt.
await win.evaluate(() => window.builder.ai.setKey('openai', 'sk-design-capture-not-a-real-key'));
await win.reload();
await win.waitForSelector('.welcome');
await pause(500);

await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
// A still picture has nothing to scroll: the editor's own scrollbars only cut across the crops.
await win
  .addStyleTag({
    content: '* { scrollbar-width: none !important; } html.readme-bare .frame-handle { visibility: hidden; }'
  })
  .catch(() => {});
/** A crop of the canvas beside a panel: no width handles on its edges, and no scrollbar on the page. */
const bareCanvas = async (on) => {
  await win.evaluate((v) => document.documentElement.classList.toggle('readme-bare', v), on);
  await frame
    .locator('html')
    .evaluate((v) => {
      let st = document.getElementById('readme-bare');
      if (!st) {
        st = Object.assign(document.createElement('style'), { id: 'readme-bare' });
        document.head.append(st);
      }
      st.textContent = v ? 'html { scrollbar-width: none !important; }' : '';
    }, on)
    .catch(() => {});
};

/**
 * Capture `state`: the whole window, plus the box of `crop` (a selector, or a function returning a box) padded by
 * `pad` when given. `check` must be visible at the moment of capture.
 */
async function shot(state, check, { crop, pad = 0, before } = {}) {
  if (ONLY && !ONLY.test(state)) return;
  if (before) await before();
  await pause(400);
  const visible = await win
    .locator(check)
    .first()
    .isVisible()
    .catch(() => false);
  if (!visible) {
    // What was on screen instead, named so it can't pass for the capture.
    await win.screenshot({ path: join(OUT, `FAILED-${state}.png`) });
    throw new Error(`state "${state}" did not render "${check}"; refusing to write`);
  }
  const path = join(OUT, `${state}.png`);
  await win.screenshot({ path });
  written.push(path);
  if (crop) {
    const b = typeof crop === 'function' ? await crop() : await win.locator(crop).first().boundingBox();
    const x = Math.max(0, b.x - pad);
    const y = Math.max(0, b.y - pad);
    const clip = { x, y, width: Math.min(W - x, b.width + pad * 2), height: Math.min(H - y, b.height + pad * 2) };
    const cpath = join(OUT, `${state}-crop.png`);
    await win.screenshot({ path: cpath, clip });
    written.push(cpath);
  }
  console.log('wrote', state);
}

const rail = (name) => win.locator(`.rail [aria-label="${name}"]`);
const openRail = async (name) => {
  if ((await rail(name).getAttribute('aria-pressed')) !== 'true') await rail(name).click();
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await pause(400);
};
// The right panel's views are shown from the right rail (#2965): a shown view's button is left alone, as pressing it hides it.
const dockTab = async (name) => {
  const button = win.locator(`.rail-right [aria-label="${name}"]`);
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await pause(400);
};
const apply = async (operations, label) => {
  const r = await win.evaluate(([ops, l]) => window.builder.project.apply({ operations: ops }, { label: l }), [operations, label]);
  if (!r?.ok) throw new Error(`could not apply "${label}": ${JSON.stringify(r?.error ?? r)}`);
  await pause(600);
};

// ---- 1. Welcome on first run ----
await shot('welcome-first', '.welcome');

const escape = async () => {
  await win.keyboard.press('Escape');
  await pause(300);
};

// ---- New project: the starters, each drawn in its theme ----
if (!ONLY || ONLY.test('new-project')) {
  await win.locator('.welcome-action[aria-keyshortcuts]', { hasText: 'New project' }).click();
  await win.waitForSelector('.starter-grid');
  await win.locator('.starter-grid .starter-art').first().waitFor();
  await pause(2500);
  await shot('new-project', '.starter-grid', { crop: '.modal', pad: 0 });
  await escape();
  await win.locator('.modal').waitFor({ state: 'detached' });
}

// ---- Ember & Clay ----
await win.evaluate(
  ([dir, name]) => window.builder.projects.create({ name, parentDir: dir, starter: 'business', sampleImages: true }),
  [join(WORK, 'sites'), SITE_NAME]
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 180000 });
const site = await buildSite(win, { pause });
await pause(2500);
// The first-steps checklist is for a new author, not a tour of a finished site.
const hide = win.locator('.side-panel button', { hasText: /^Hide$/ }).first();
if (await hide.isVisible().catch(() => false)) await hide.click();
await pause(300);
const dismissToasts = async () => {
  for (const b of await win.locator('.toast-dismiss').all()) await b.click().catch(() => {});
  await pause(300);
};
await dismissToasts();
// The starter's leftover sample copy, kept as it is, so the status bar and Project health show only real findings.
const health = win.locator('.status-bar button.problems');
await health.click();
await win.locator('.modal').first().waitFor();
/** Keep every piece of the starter's sample copy, so Project health shows only the findings that matter here. */
const keepSamples = async () => {
  const all = win.locator('.modal button[aria-label^="Keep all"]').first();
  if (await all.count()) {
    await all.scrollIntoViewIfNeeded();
    await all.click();
    await pause(400);
  }
  for (let i = 0; i < 40; i++) {
    const keep = win.locator('.modal button', { hasText: /^Keep (as is|it|these)$/ }).first();
    if (!(await keep.isVisible().catch(() => false))) break;
    await keep.click();
    await pause(150);
  }
};
await keepSamples();
await escape();
await pause(400);
/** The window from the left edge of `from` to its right edge, between the toolbar and the status bar. */
const below =
  (from, inset = 8) =>
  () =>
    win.evaluate(
      ([sel, inset]) => {
        // Past the splitter that sits on the region's left edge.
        const x = document.querySelector(sel).getBoundingClientRect().left + inset;
        const top = document.querySelector('.toolbar').getBoundingClientRect().bottom;
        const bottom = document.querySelector('.status-bar').getBoundingClientRect().top;
        return { x, y: top, width: innerWidth - x, height: bottom - top };
      },
      [from, inset]
    );
/** A box drawn a few pixels inside its edges, so a rounded dialog's corners never show the dimmed page behind. */
const inside = (b, by = 4) => ({ x: b.x + by, y: b.y + by, width: b.width - 2 * by, height: b.height - by });
/** The box of the first element under `within` whose own text matches `re` (the deepest such element). */
const textBox = (within, re) =>
  win.evaluate(
    ([w, src]) => {
      const hit = (e) => new RegExp(src).test(e.textContent.trim());
      const el = [...document.querySelectorAll(`${w} *`)].find((e) => hit(e) && ![...e.children].some(hit));
      if (!el) throw new Error(`no "${src}" in ${w}`);
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    },
    [within, re.source]
  );
/** Drag the dock's edge to a width. */
const setDockWidth = async (width) => {
  // The AI and the right panel share the right side's one width, each with its own seam (#3021).
  const ai = await win
    .locator('#editor-ai')
    .isVisible()
    .catch(() => false);
  const box = await win.locator(ai ? '#editor-ai' : '.dock').boundingBox();
  if (Math.abs(box.width - width) <= 2) return;
  const handle = await win.locator(ai ? '.seam.ai .resizer' : '.seam.right .resizer').boundingBox();
  const y = handle.y + handle.height / 2;
  await win.mouse.move(handle.x + handle.width / 2, y);
  await win.mouse.down();
  await win.mouse.move(handle.x + handle.width / 2 + (box.width - width), y, { steps: 6 });
  await win.mouse.up();
  await pause(400);
};
const rightPanel = async (open) => {
  // Whichever of its views shows: the pressed one hides the panel, the Inspector's button shows it.
  const shown = win.locator('.rail-right :is([data-rail="inspect"], [data-rail="styles"])[aria-pressed="true"]');
  const pressed = (await shown.count()) > 0;
  if (pressed && !open) await shown.first().click();
  else if (!pressed && open) await win.locator('.rail-right [data-rail="inspect"]').click();
  await pause(500);
};
await win.evaluate(() =>
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => undefined } })
);

// ---- 2. The editor: the hero selected, in Layers and the Inspector ----
await openRail('Layers');
await win.locator('[role="tree"][aria-label="Layers"]').waitFor();
await dockTab('Inspector');
await frame.locator('h1').first().dispatchEvent('click');
await win.locator('.ov-chip').waitFor({ timeout: 8000 });
await win.locator('[role="tree"][aria-label="Layers"] [aria-selected="true"]').waitFor();
await pause(800);
await shot('editor', '.insp-head', { before: () => win.mouse.move(W / 2, H - 4) });

// ---- 3. The libraries: sections to insert, and the site's components ----
await openRail('Insert');
await win
  .locator('.side-panel img')
  .first()
  .waitFor({ timeout: 20000 })
  .catch(() => {});
await pause(2500);
await shot('insert', '.side-panel', { before: () => win.mouse.move(W / 2, H - 4) });
await openRail('Components');
await pause(2500);
await shot('components', '.side-panel', { before: () => win.mouse.move(W / 2, H - 4) });
await escape();

// ---- 4. The AI at work: a real new section on the canvas, the run's log in the dock ----
await openRail('Pages');
if ((await win.locator('.rail-right [data-rail="ai"]').getAttribute('aria-pressed')) !== 'true')
  await win.locator('.rail-right [data-rail="ai"]').click();
await pause(400);
await win.waitForSelector('.chat-empty');
const convId = (await win.evaluate(() => window.builder.ai.conversations())).active.id;
const emit = async (e) => {
  await app.evaluate(({ BrowserWindow }, ev) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('ai:event', ev)), e);
  await pause(150);
};
const home = site.state.pages[site.state.site.homePageId];
const gallery = home.rootIds.findIndex((id) => home.nodes[id].definitionId === 'foundation.media.gallery');
const owner = { kind: 'page', id: home.id };
await apply(
  [
    {
      type: 'node.insert',
      owner,
      parentId: null,
      index: gallery + 1,
      definitionId: 'foundation.content.media',
      newNodeId: 'n_salesection'
    },
    ...Object.entries({
      eyebrow: 'Saturday 13 December',
      heading: 'The winter studio sale',
      body: [
        'Seconds, glaze tests and one-off pieces from the year’s firings, at half price or less.',
        'Mulled cider by the kiln from ten, and the wheels are free to try all day.'
      ],
      image: { assetId: site.img.glazes, alt: 'Glaze test tiles and jars beside a notebook of recipes' },
      actionLabel: 'Plan your visit',
      actionLink: { type: 'page', target: site.contact.id },
      linkLabel: '',
      points: []
    }).map(([prop, value]) => ({ type: 'instance.setProp', owner, nodeId: 'n_salesection', prop, value }))
  ],
  'Add the winter sale'
);
const t = (min) => new Date(Date.UTC(2026, 10, 28, 9, min)).toISOString();
const MODEL = { provider: 'openai', id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' };
const ctx = { pageId: home.id, pageTitle: home.title, selection: null, selectionLabel: null, viewport: 1280, scope: 'page' };
const done = (id, label) => ({ id, label, status: 'done' });
// An earlier, finished request above the one in progress.
await emit({ runId: 'r_readme1', conversationId: convId, kind: 'status', status: 'preparing' });
await emit({
  runId: 'r_readme1',
  conversationId: convId,
  kind: 'message',
  message: { id: 'm_u1', role: 'user', text: 'Make the statistics read less like a brochure', time: t(1), context: ctx, runId: 'r_readme1' }
});
await emit({
  runId: 'r_readme1',
  conversationId: convId,
  kind: 'message',
  message: {
    id: 'm_a1',
    role: 'assistant',
    time: t(2),
    runId: 'r_readme1',
    model: MODEL,
    text: 'Rewrote the four statistic labels so they read like someone showing you round. The numbers are unchanged.',
    activities: [done('a1', 'Reading Home'), done('a2', 'Updating content'), done('a3', 'Checking Home at phone width')],
    result: {
      status: 'completed',
      summary: 'Rewrote the four statistic labels so they read like someone showing you round. The numbers are unchanged.',
      changes: [],
      validation: [],
      canUndo: false
    }
  }
});
await emit({ runId: 'r_readme1', conversationId: convId, kind: 'status', status: 'completed' });
// The request in progress.
const run = 'r_readme2';
await emit({ runId: run, conversationId: convId, kind: 'status', status: 'preparing' });
await emit({
  runId: run,
  conversationId: convId,
  kind: 'message',
  message: {
    id: 'm_u2',
    role: 'user',
    text: 'Add a section about the winter studio sale after the gallery, with the glaze tests photo. Keep it short.',
    time: t(5),
    context: ctx,
    runId: run
  }
});
await emit({
  runId: run,
  conversationId: convId,
  kind: 'message',
  message: {
    id: 'm_a2',
    role: 'assistant',
    time: t(5),
    runId: run,
    model: MODEL,
    text: '',
    activities: [
      done('b1', 'Reading Home'),
      done('b2', 'Adding a section'),
      { id: 'b3', label: 'Checking Home at phone width', status: 'running' }
    ]
  }
});
await emit({ runId: run, conversationId: convId, kind: 'status', status: 'validating' });
await pause(800);
await frame.locator('h2', { hasText: 'The winter studio sale' }).scrollIntoViewIfNeeded();
await frame.locator('html').evaluate(() => window.scrollBy(0, -220));
await pause(800);
const aiDock = (await win.locator('#editor-ai').boundingBox()).width;
await setDockWidth(460);
await pause(600);
await bareCanvas(true);
await shot('ai', '.run-strip', { crop: below('.canvas'), before: () => win.mouse.move(W / 2, H - 4) });
await bareCanvas(false);
await setDockWidth(aiDock);
await emit({
  runId: run,
  conversationId: convId,
  kind: 'message',
  message: {
    id: 'm_a2',
    role: 'assistant',
    time: t(6),
    runId: run,
    model: MODEL,
    text: 'Stopped.',
    activities: [done('b1', 'Reading Home'), done('b2', 'Adding a section')],
    result: { status: 'cancelled', summary: 'Stopped.', changes: [], validation: [], canUndo: false }
  }
});
await emit({ runId: run, conversationId: convId, kind: 'status', status: 'cancelled' });
await frame.locator('html').evaluate(() => window.scrollTo(0, 0));
await pause(500);

// ---- 5. Site styles: the palette and its contrast checks ----
await dockTab('Site styles');
await win.locator('.dock').waitFor();
const dockWidth = (await win.locator('.dock').boundingBox()).width;
await setDockWidth(460);
await win.locator('#dock-panel-styles .ss-color').first().waitFor();
const jump = win.locator('#dock-panel-styles .insp-jump button', { hasText: 'Colors' });
if (await jump.isVisible().catch(() => false)) await jump.click();
await pause(600);
// Down to the palette's contrast verdict, so the dock is the subject and the canvas the proof.
const verdict = await win.evaluate(() => {
  const el = [...document.querySelectorAll('#dock-panel-styles *')].find(
    (e) => e.children.length === 0 && /Every color pair in this preview is readable/.test(e.textContent)
  );
  el?.setAttribute('data-readme-verdict', '');
  return !!el;
});
if (!verdict) throw new Error('Site styles did not show its contrast verdict; refusing to write');
await bareCanvas(true);
await shot('site-styles', '#dock-panel-styles .ss-color', {
  crop: async () => {
    const b = await below('.canvas')();
    // Down to the end of Brand and accent, so the palette's verdict and the brand colours are the subject.
    const end = await textBox('#dock-panel-styles', /^Backgrounds$/);
    return { ...b, height: end.y - 14 - b.y };
  }
});
await bareCanvas(false);
await setDockWidth(dockWidth);

// ---- 6. Content: the Classes collection and one class open in its editor ----
await rightPanel(false);
await openRail('Content');
const showCollection = async (name) => {
  // Content opens on its index of collections; a collection already open goes back to it first.
  const heading = win.locator('.posts-panel .posts-head h3');
  if ((await heading.count()) && (await heading.textContent()).includes(name)) return;
  const back = win.locator('.posts-panel .posts-back');
  if (await back.isVisible().catch(() => false)) await back.click();
  await win.locator('.posts-panel .content-collection', { hasText: name }).first().click();
  await win.locator('.posts-panel .post-row').first().waitFor();
  await pause(400);
};
await showCollection('Classes');
await win.locator('.posts-panel .post-row', { hasText: 'Wheel basics' }).first().click();
await win.locator('[data-testid="entry-values"]').waitFor();
await pause(900);
await shot('content', '[data-testid="entry-values"]', {
  // The collection's list and the class's own fields, from the toolbar down to its photo.
  crop: async () => {
    const box = await win.evaluate(() => {
      const list = document.querySelector('.posts-panel').getBoundingClientRect();
      let card = document.querySelector('[data-testid="entry-values"]');
      while (card.parentElement && getComputedStyle(card).borderTopLeftRadius === '0px') card = card.parentElement;
      const top = document.querySelector('.toolbar').getBoundingClientRect().bottom;
      return { x: list.left, y: top, right: card.getBoundingClientRect().right + 32 };
    });
    const end = await textBox('[data-testid="entry-values"]', /^Decorative image$/);
    return { x: box.x, y: box.y, width: box.right - box.x, height: end.y + end.height + 18 - box.y };
  },
  before: () => win.mouse.move(W / 2, H - 4)
});
// The journal: a post in the writer.
await showCollection('Journal');
await win.locator('.posts-panel .post-row', { hasText: 'Inside a glaze firing' }).first().click();
await win.locator('.post-body').waitFor({ timeout: 20000 });
await pause(900);
await shot('posts', '.post-body', { before: () => win.mouse.move(W / 2, H - 4) });
// The library: the hero photo's details, with where it is used.
await openRail('Assets');
await win.locator(`[data-asset="${site.img.bowls}"]`).first().click();
await win.locator('.asset-detail').waitFor();
await pause(1200);
await shot('assets', '.asset-detail', { before: () => win.mouse.move(W / 2, H - 4) });
await win.locator('.asset-detail .asset-back').click();
await openRail('Pages');
await pause(600);

// ---- 7. SEO: the overview, then Home's search result ----
await win.locator('.rail [data-rail="seo"]').click();
await win.locator('.seo-view .seo-ov').waitFor();
await pause(900);
await shot('seo-overview', '.seo-view .seo-ov-table');
await win.locator('.seo-panel .seo-open', { hasText: 'Home' }).first().click();
await win.locator('.seo-view [data-seo-doc]').waitFor();
await pause(1200);
await shot('seo', '.seo-view .seo-doc', {
  crop: async () => {
    // The view's own header (which page), its notice, its tabs and the first two results, the second of them yours.
    const v = await win.evaluate(() => {
      const r = document.querySelector('.seo-view').getBoundingClientRect();
      return { x: r.left + 8, right: r.right, y: document.querySelector('.toolbar').getBoundingClientRect().bottom };
    });
    const mine = await textBox('.seo-view', /^Handmade stoneware/);
    return { x: v.x, y: v.y, width: v.right - v.x, height: mine.y + mine.height + 16 - v.y };
  }
});
await win.locator('.seo-view [role="tab"]', { hasText: 'Link preview' }).first().click();
await pause(1000);
await shot('seo-link', '.seo-view .share-preview');
await win.locator('.seo-view [role="tab"]', { hasText: 'Structured data' }).first().click();
await pause(1200);
await shot('seo-data', '.seo-view .seo-doc');
await escape();
await escape();
await win.locator('.toolbar button', { hasText: 'Edit' }).first().click();
await pause(800);
await rightPanel(true);

// ---- 8. Publish: to a stand-in Netlify, through to live ----
if (!ONLY || ONLY.test('publish')) {
  await app.evaluate(() => {
    const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
    if (!hook) throw new Error('an automated run has the hosting test hook');
    const account = { id: 'acc-1', name: 'Ember & Clay' };
    const sites = [{ id: 'site-1', name: 'ember-and-clay', accountId: 'acc-1', kind: 'site', url: 'https://ember-and-clay.netlify.app/' }];
    let deploys = 0;
    hook.use('netlify', {
      capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: true } } },
      listDomains: async () => [],
      listEnv: async () => [],
      verifyToken: async () => ({ accounts: [account], user: 'Ada Marsh' }),
      listSites: async () => ({ accounts: [account], sites, user: 'Ada Marsh' }),
      readProductionUrl: async () => 'https://ember-and-clay.netlify.app/',
      createSite: async (_t, { name }) => ({ id: 'site-2', name, accountId: 'acc-1', kind: 'site', url: `https://${name}.netlify.app/` }),
      liveDeployment: async () => null,
      deployFiles: async (_t, { files, onProgress }) => {
        onProgress?.(files.length, files.length);
        deploys++;
        return { deployId: `dep-${deploys}`, url: 'https://ember-and-clay.netlify.app/' };
      }
    });
    hook.smokeFetch(
      async () =>
        new Response('<!doctype html><html><body><h1>Ember &amp; Clay</h1></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' }
        })
    );
  });
  const dialog = win.getByRole('dialog', { name: 'Publish your website' });
  await win.keyboard.press(`${MOD}+e`);
  await dialog.waitFor();
  await pause(600);
  const picker = dialog.getByRole('combobox', { name: /Where to publish|Publish somewhere else/ });
  if (await picker.count()) {
    if ((await picker.getAttribute('aria-expanded')) !== 'true') await picker.click();
    await win.getByRole('option', { name: /^Netlify/ }).click();
  } else await dialog.getByRole('radio', { name: /^Netlify/ }).click();
  await pause(300);
  const netlify = dialog.locator('[data-host="netlify"]');
  await netlify.getByLabel('Personal access token').fill('netlify-design-token-0123456789');
  await netlify.getByRole('button', { name: /^(Test and connect|Connect)$/ }).click();
  await eventually(async () => {
    if (!/ember-and-clay/.test(await netlify.textContent())) throw new Error('sites not listed yet');
  }, 30000);
  const fold = netlify.locator('details.host-panel-list');
  if ((await fold.count()) && (await fold.getAttribute('open')) === null) await fold.locator('summary').click();
  await netlify.locator('.host-panel-sites li').filter({ hasText: 'ember-and-clay' }).getByRole('button').first().click();
  await dialog.getByTestId('publish-target').waitFor();
  await pause(600);
  await dialog.locator('.publish-go').click();
  await eventually(
    async () => {
      if (
        (await dialog
          .getByTestId('publish-outcome')
          .getAttribute('data-outcome')
          .catch(() => null)) !== 'live'
      )
        throw new Error('not live yet');
    },
    600000,
    1000
  );
  await win.locator('.modal-body').evaluate((el) => (el.scrollTop = 0));
  await pause(900);
  await shot('publish', '.modal [data-testid="publish-outcome"][data-outcome="live"]', {
    // The live result and where it publishes; the address question and the checks below are for another day.
    crop: async () => {
      const m = await win.locator('.modal').first().boundingBox();
      const t = await dialog.getByTestId('publish-target').boundingBox();
      return inside({ x: m.x, y: m.y, width: m.width, height: t.y + t.height + 14 - m.y });
    }
  });
  await win.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
}

// ---- 9. A live session: guests in, one waiting ----
const workspaceKey = await win.evaluate(async () => (await window.builder.project.snapshot()).workspaceKey);
const now = Date.now();
const MIN = 60_000;
const guest = (guestId, displayName, role, colorSlot) => ({
  guestId,
  displayName,
  status: 'admitted',
  role,
  guestExpiresAt: null,
  colorSlot,
  connected: true
});
await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('live:state', s)), {
  workspaceKey,
  runId: 'run-readme',
  phase: 'active',
  roomId: 'r7Kq2mXa9PzL',
  inviteUrl: 'https://siteorigin.link/s/r7Kq2mXa9PzL#k=Qm4vT8nB2xYw',
  projectName: SITE_NAME,
  duration: '2h',
  startedAt: now - 18 * MIN,
  expiresAt: now + 102 * MIN,
  relayClockOffsetMs: 0,
  locked: false,
  guestNotes: true,
  participants: [
    { guestId: 'g3', displayName: 'Martha Lund', status: 'pending' },
    guest('g1', 'Nell Ashby', 'copy-editor', 0),
    guest('g2', 'Tom Ellery', 'viewer', 1)
  ],
  previewReady: true,
  lastError: null,
  ai: {}
});
await pause(400);
await rightPanel(false);
await win.locator('.toolbar .share-btn').click();
await win.locator('.share-popover .live-roster').waitFor();
await pause(600);
await shot('share', '.share-popover .live-roster', {
  // The link and who is in the session; the switches below it are for the host's own session.
  crop: async () => {
    const p = await win.locator('.share-popover').first().boundingBox();
    const r = await win.locator('.share-popover .live-roster').first().boundingBox();
    return inside({ x: p.x, y: p.y, width: p.width, height: r.y + r.height + 6 - p.y }, 3);
  }
});
await escape();
await rightPanel(true);

// ---- 10. Developer mode: the Code workspace, with a code component of the site's own ----
await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('live:state', s)), {
  workspaceKey,
  runId: 'run-readme',
  phase: 'idle'
});
await dismissToasts();
await openAppSettings(win);
await win.locator('.modal').waitFor();
await win.getByRole('switch', { name: 'Developer mode' }).click();
await pause(400);
await escape();
await win.locator('.modal').waitFor({ state: 'detached' });
await pause(500);
// Five days ahead at ten, so the countdown always has days left on it.
const OPENS = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10) + 'T10:00';
const KILN = `<script>
  let { heading = 'The next kiln opening', opensAt = '${OPENS}', note = 'Come and watch us unload: the first pick of the firing is yours.' } = $props();

  let now = $state(Date.now());
  $effect(() => {
    const tick = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(tick);
  });
  const left = $derived(Math.max(0, new Date(opensAt).getTime() - now));
  const units = $derived([
    ['days', Math.floor(left / 86_400_000)],
    ['hours', Math.floor(left / 3_600_000) % 24],
    ['minutes', Math.floor(left / 60_000) % 60]
  ]);
</script>

<section class="kiln">
  <p class="eyebrow">From the kiln</p>
  <h2>{heading}</h2>
  <div class="units">
    {#each units as [label, value] (label)}
      <div class="unit"><strong>{value}</strong><span>{label}</span></div>
    {/each}
  </div>
  <p class="note">{note}</p>
</section>

<style>
  .kiln {
    display: grid;
    align-content: center;
    min-height: 39rem;
    padding: 4rem var(--so-container-gutter);
    text-align: center;
    background: var(--so-color-inverse);
    color: var(--so-color-on-inverse);
  }
  .eyebrow {
    color: var(--so-color-accent);
    text-transform: uppercase;
    letter-spacing: 0.12em;
    font-size: 0.75rem;
  }
  h2 {
    margin: 0.25rem 0 0;
    font-family: var(--so-font-display);
    font-size: 1.75rem;
    font-weight: 500;
  }
  .note {
    max-width: 28rem;
    margin: 0 auto;
    opacity: 0.85;
  }
  .units {
    display: flex;
    justify-content: center;
    gap: 2.5rem;
    margin: 2rem 0;
  }
  .unit strong {
    display: block;
    font-family: var(--so-font-display);
    font-size: 3.5rem;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
</style>
`;
{
  const s = (await win.evaluate(() => window.builder.project.snapshot())).state;
  const h = s.pages[s.site.homePageId];
  const stats = h.rootIds.findIndex((id) => h.nodes[id].definitionId === 'foundation.stats.row');
  const r = await win.evaluate(
    ([src, opens]) =>
      window.builder.project.apply(
        {
          operations: [
            {
              type: 'component.createCode',
              name: 'Kiln countdown',
              description: 'Counts down to the next kiln opening.',
              source: src,
              properties: {
                heading: { type: 'string', label: 'Heading', default: 'The next kiln opening' },
                opensAt: { type: 'string', label: 'Opens at', default: opens },
                note: { type: 'string', label: 'Note', default: 'Come and watch us unload: the first pick of the firing is yours.' }
              }
            }
          ]
        },
        { label: 'Kiln countdown' }
      ),
    [KILN, OPENS]
  );
  if (!r?.ok) throw new Error(`could not create the code component: ${JSON.stringify(r)}`);
  const def = r.results?.[0]?.definitionId;
  await apply(
    [{ type: 'node.insert', owner: { kind: 'page', id: h.id }, parentId: null, index: stats + 1, definitionId: def }],
    'Place the countdown'
  );
}
await win.mouse.move(4, 4);
await win.keyboard.press(`${MOD}+K`);
await win.locator('.cmdk').waitFor({ timeout: 15000 });
await win.locator('.cmdk input').fill('Code workspace');
await pause(500);
await win.keyboard.press('Enter');
await win.locator('.code-workspace').waitFor({ timeout: 30000 });
await pause(1000);
await win.locator('.code-workspace').getByText('Kiln countdown', { exact: false }).first().click();
await win.locator('.code-workspace .cm-content').waitFor({ timeout: 30000 });
const wrap = win.locator('.modal .code-status-toggle', { hasText: 'Wrap' }).first();
if ((await wrap.getAttribute('aria-pressed')) !== 'true') await wrap.click();
const checks = win.locator('.cw-pane-toggle[aria-label="Checks"]').first();
if ((await checks.getAttribute('aria-pressed')) === 'true') await checks.click();
await pause(4000);
await shot('code', '.code-workspace', {
  // The whole workspace, files and path included, down to the panes' lower edge (the footer's Save is for another day).
  crop: async () =>
    inside(
      await win.evaluate(() => {
        const modal = document.querySelector('.modal:has(.code-workspace)').getBoundingClientRect();
        const files = document.querySelector('.cw-files').getBoundingClientRect();
        return { x: modal.left, y: modal.top, width: modal.width, height: files.bottom + 22 - modal.top };
      })
    )
});
await escape();

// ---- 11. Project health: two real findings, a link to a draft post and a photo nobody described ----
{
  const s = (await win.evaluate(() => window.builder.project.snapshot())).state;
  const h = s.pages[s.site.homePageId];
  const gal = Object.values(h.nodes).find((n) => n.definitionId === 'foundation.media.gallery');
  await apply(
    [
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_glaze',
        body: [
          'A new glaze starts life on a test tile, and most never leave it.',
          'We fire each recipe twice, on two shelves of the kiln, because the top and bottom of the kiln never quite agree.',
          'The winners go on sale at the [December studio sale](entry:en_winter).'
        ]
      },
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: h.id },
        nodeId: gal.id,
        prop: 'images',
        itemId: gal.props.images[2].id,
        field: 'image',
        value: { assetId: site.img.kiln, alt: '' }
      }
    ],
    'Seed health findings'
  );
}
await health.click();
await win.locator('.modal').first().waitFor();
await pause(600);
await keepSamples();
await win
  .locator('.modal')
  .first()
  .evaluate((m) => m.querySelectorAll('*').forEach((e) => (e.scrollTop = 0)));
await pause(600);
await shot('health', '.modal', {
  crop: async () => {
    const m = await win.locator('.modal').first().boundingBox();
    const end = await textBox('.modal', /^Why it matters$/);
    // Past the card's own lower edge.
    return inside({ x: m.x, y: m.y, width: m.width, height: end.y + end.height + 24 - m.y });
  }
});
await escape();

// ---- 12. Welcome, with the project among the recents ----
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
await pause(1500);
await shot('welcome', '.welcome');

if (errors.length) console.log('page errors:', errors);
console.log(`${written.length} images in ${OUT}`);
await app.close();
