// Design capture for publishing's status and results: the toolbar's publish state and main button, the popover under it,
// and the Publish dialog's run and result states. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/publish-status.mjs
//
// Drives the real (built) app and writes `{state}--{width}--{theme}.png`: toolbar states cropped to the toolbar's end,
// popover states to the toolbar's end and the popover, dialog states to the dialog. The hosts are the app's own fakes
// (src/main/hosting/test-hook.ts), and so is the check at the host once a publish is live (its smokeFetch): it answers
// as a live site does, or with a server error for the check-failed states, so live, check failed, failed and the
// stages are the app's real states. Every capture checks its state on screen after it settles and throws rather than
// writing a wrong image. Nothing is published anywhere.
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MOD, createProject, eventually, launch, scratch, withTimeout } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('publish status capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT) throw new Error('DESIGN_CAPTURE_DIR must name a directory outside the repository');
mkdirSync(OUT, { recursive: true });
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const BUILD_MS = 600000;
const WIDE = { width: 1440, height: 1000 };
const NARROW = { width: 1180, height: 800 };

const { WORK, cleanup } = scratch('design-publish-status');
const { app, win, errors } = await launch(WORK, {}, { viewport: WIDE });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const dialog = win.getByRole('dialog', { name: 'Publish your website' });
const popover = win.getByTestId('publish-popover');

const widthTag = () => (win.viewportSize().width >= 1400 ? '1440' : '1180');

/** The union of the boxes of `selectors` that are on screen, padded and kept inside the window. */
async function unionClip(selectors, pad) {
  const boxes = [];
  for (const sel of selectors) {
    const b = await win
      .locator(sel)
      .first()
      .boundingBox()
      .catch(() => null);
    if (b) boxes.push(b);
  }
  if (!boxes.length) throw new Error(`nothing on screen for ${selectors.join(', ')}`);
  const size = win.viewportSize();
  const x = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.x)) - pad));
  const y = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.y)) - pad));
  const r = Math.min(size.width, Math.ceil(Math.max(...boxes.map((b) => b.x + b.width)) + pad));
  const bottom = Math.min(size.height, Math.ceil(Math.max(...boxes.map((b) => b.y + b.height)) + pad));
  return { x, y, width: r - x, height: bottom - y };
}

/**
 * Capture a state in each theme: `check` must be on screen at the moment of capture. `region` is what is cropped to:
 * `toolbar` (the toolbar's end), `popover` (that and the popover), `dialog`, or `window`.
 */
async function shot(state, check, region, themes = BOTH) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    if (region !== 'popover') await win.mouse.move(4, 600);
    // At rest: a focus ring left by the last key or click (a tab, the trigger focus came back to) is not the state shown.
    if (region === 'toolbar' || region === 'dialog')
      await win.evaluate(
        () => document.activeElement instanceof HTMLElement && document.activeElement !== document.body && document.activeElement.blur()
      );
    await pause(320);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const clip =
      region === 'window'
        ? null
        : region === 'dialog'
          ? await unionClip(['.modal'], 16)
          : region === 'popover'
            ? await unionClip(['.toolbar-end', '[data-testid="publish-popover"]'], 12)
            : await unionClip(['.toolbar-end'], 10);
    const path = join(OUT, `${state}--${widthTag()}--${theme}.png`);
    await win.screenshot({ path, ...(clip ? { clip } : {}) });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

async function size(view) {
  await win.setViewportSize(view);
  await pause(500);
}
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
const toTop = () => win.locator('.modal-body').evaluate((el) => (el.scrollTop = 0));
const host = async (name) => {
  const picker = dialog.getByRole('combobox', { name: /Where to publish|Publish somewhere else/ });
  if ((await picker.getAttribute('aria-expanded')) !== 'true') await picker.click();
  await win.getByRole('option', { name: new RegExp(`^${name}`) }).click();
};
async function useSite(panel, name) {
  const fold = panel.locator('details.host-panel-list');
  if ((await fold.getAttribute('open')) === null) await fold.locator('summary').click();
  await panel.locator('.host-panel-sites li').filter({ hasText: name }).getByRole('button').click();
}
/** An edit to a page's title, so the live site falls behind. */
let edits = 0;
async function edit() {
  edits++;
  await win.evaluate(async (n) => {
    const snap = await window.builder.project.snapshot();
    const id = snap.state.site.pageOrder[1] ?? snap.state.site.pageOrder[0];
    await window.builder.project.apply(
      { operations: [{ type: 'page.update', pageId: id, title: n % 2 ? 'Our studio' : 'About the studio' }] },
      { label: 'Rename page' }
    );
  }, edits);
  await eventually(async () => {
    if ((await win.getByTestId('publish-button').innerText()).trim() !== 'Publish changes') throw new Error('not behind yet');
  }, 30000);
  await pause(400);
}
const held = () => app.evaluate(() => globalThis.__fakeNetlify.held);
async function untilHeld(what) {
  await withTimeout(
    eventually(
      async () => {
        if (!(await held())) throw new Error('not at the upload yet');
      },
      BUILD_MS,
      500
    ),
    BUILD_MS + 5000,
    what
  );
  await pause(600);
}
const release = () => app.evaluate(() => globalThis.__fakeNetlify.release());
/** The next publish: held at its upload or not, and the check at the host passed or failed, or the upload refused. */
const nextPublish = (opts) => app.evaluate((_electron, o) => void Object.assign(globalThis.__fakeNetlify, o), opts);

// ---- Project: the business starter, so the checks have what a new site really has ----
try {
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });
} catch (error) {
  const again = win.locator('.status-card').getByRole('button', { name: 'Try again' });
  if (!(await again.count())) throw error;
  await again.click();
  const frame = win.frameLocator('.frame-box iframe');
  await frame.locator('h1').first().waitFor({ timeout: 240000 });
  await frame.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 60000 });
}

// ---- A fake Netlify: two sites, an upload that can be held, a check at the host that passes or fails ----
await app.evaluate(() => {
  const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
  if (!hook) throw new Error('an automated run has the hosting test hook');
  const fake = (globalThis.__fakeNetlify = {
    hold: true,
    held: false,
    release: null,
    deploys: 0,
    domains: [],
    production: null,
    smoke: 'pass',
    refuse: false
  });
  const account = { id: 'acc-1', name: 'Harbour Lane' };
  const sites = [
    { id: 'site-1', name: 'harbour-lane', accountId: 'acc-1', kind: 'site', url: 'https://harbour-lane.netlify.app/' },
    { id: 'site-2', name: 'studio-archive', accountId: 'acc-1', kind: 'site', url: 'https://studio-archive.netlify.app/' }
  ];
  hook.use('netlify', {
    capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: true } } },
    listDomains: async () => fake.domains,
    getDomain: async (_t, _target, name) => {
      const d = fake.domains.find((x) => x.name === name);
      if (!d) throw new hook.HostingError('not-found', 'No such domain.');
      return d;
    },
    removeDomain: async (_t, _target, name) => void (fake.domains = fake.domains.filter((x) => x.name !== name)),
    addDomain: async (_t, _target, name) => {
      const d = {
        name,
        status: 'waiting-dns',
        records: [{ type: 'CNAME', name, value: 'harbour-lane.netlify.app' }],
        needsManagedDns: false
      };
      fake.domains = [...fake.domains.filter((x) => x.name !== name), d];
      return d;
    },
    listEnv: async () => [],
    setEnv: async () => undefined,
    verifyToken: async () => ({ accounts: [account], user: 'Sam Example' }),
    listSites: async () => ({ accounts: [account], sites, user: 'Sam Example' }),
    readProductionUrl: async (_t, { siteId }) =>
      (siteId === 'site-1' && fake.production) || (sites.find((s) => s.id === siteId)?.url ?? null),
    deployServer: async () => ({ deployId: 'dep-server', url: 'https://harbour-lane.netlify.app/' }),
    createSite: async (_t, { name }) => ({
      id: `site-${sites.length + 1}`,
      name,
      accountId: 'acc-1',
      kind: 'site',
      url: `https://${name}.netlify.app/`
    }),
    liveDeployment: async () => null,
    deployFiles: async (_t, { files, signal, onProgress }) => {
      onProgress?.(Math.ceil(files.length / 3), files.length);
      if (fake.refuse)
        throw new hook.HostingError(
          'failed',
          'Netlify stopped the upload: the site’s storage is full. Free some space at Netlify, then publish again.'
        );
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
  // The check at the host: a live page, or a server error that every try gets.
  hook.smokeFetch(async () =>
    fake.smoke === 'pass'
      ? new Response('<!doctype html><html><body><h1>Harbour Lane Studio</h1></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' }
        })
      : new Response('Service unavailable', { status: 503, headers: { 'content-type': 'text/plain' } })
  );
});

// ---- Connect Netlify; another account, being added ----
await openDialog();
await host('Netlify');
await pause(300);
const netlify = dialog.locator('[data-host="netlify"]');
await netlify.getByLabel('Personal access token').fill('netlify-design-token-0123456789');
await netlify.getByRole('button', { name: /^(Test and connect|Connect)$/ }).click();
await eventually(async () => {
  if (!/harbour-lane/.test(await netlify.textContent())) throw new Error('sites not listed yet');
}, 30000);
await netlify.getByTestId('host-account-add').click();
await pause(400);
await win
  .locator('.modal [data-host="netlify"] .host-accounts-adding')
  .first()
  .evaluate((el) => el.scrollIntoView({ block: 'center' }));
await shot('account-adding', '.modal [data-host="netlify"] .host-accounts-adding', 'dialog');
await netlify.locator('.host-accounts-adding').getByRole('button', { name: 'Cancel' }).click();
await pause(300);

// ---- A site chosen, never published: the toolbar ----
await useSite(netlify, 'harbour-lane');
await dialog.getByTestId('publish-target').waitFor();
await closeDialog();
await shot('toolbar-never', '[data-testid="publish-button"]', 'toolbar', BOTH);

// ---- First publish from the dialog: held at the upload, then live ----
await openDialog();
await toTop();
await dialog.locator('.publish-go').click();
await untilHeld('The first publish');
await toTop();
await shot('dialog-publishing', '.modal [data-publish-stage="upload"]', 'dialog');
await release();
await eventually(async () => {
  if ((await dialog.getByTestId('publish-outcome').getAttribute('data-outcome')) !== 'live') throw new Error('not live yet');
}, 120000);
await pause(400);
await toTop();
await shot('dialog-live', '.modal [data-testid="publish-outcome"][data-outcome="live"]', 'dialog');
await size(NARROW);
await toTop();
await shot('dialog-live', '.modal [data-testid="publish-outcome"][data-outcome="live"]', 'dialog', LIGHT);
await size(WIDE);
// Export files, after a publish.
await dialog.getByRole('tab', { name: 'Export files' }).click();
await pause(400);
await toTop();
await shot('dialog-files', '.modal .export-choice', 'dialog');
await dialog.getByRole('tab', { name: 'Publish to web' }).click();
await pause(300);
await closeDialog();

// ---- Live and up to date: the toolbar, and its popover ----
await shot('toolbar-live', '[data-testid="publish-state"][data-state="live"]', 'toolbar');
await size(NARROW);
await shot('toolbar-live', '[data-testid="publish-state"][data-state="live"]', 'toolbar');
await size(WIDE);
await win.getByTestId('publish-state').click();
await popover.waitFor();
await pause(500);
await shot('popover-site-live', '[data-testid="publish-popover"]', 'popover');
await win.keyboard.press('Escape');
await pause(300);

// ---- Changes waiting ----
await edit();
await shot('toolbar-changes', '[data-testid="publish-button"]', 'toolbar');
await size(NARROW);
await shot('toolbar-changes', '[data-testid="publish-button"]', 'toolbar');
await size(WIDE);
await win.getByTestId('publish-state').click();
await popover.waitFor();
await pause(500);
await shot('popover-site-changes', '[data-testid="publish-popover"]', 'popover', LIGHT);
await win.keyboard.press('Escape');
await pause(300);

// ---- Publish changes from the toolbar: the run, then live ----
await nextPublish({ hold: true, smoke: 'pass', refuse: false });
await win.getByTestId('publish-button').click();
await untilHeld('Publish changes');
await shot('popover-running', '[data-testid="publish-popover-stage"]', 'popover');
await release();
await eventually(async () => {
  if ((await popover.getAttribute('data-view')) !== 'outcome') throw new Error('no outcome yet');
}, 120000);
await pause(600);
await shot('popover-live', '[data-testid="publish-popover"][data-outcome="live"]', 'popover');
await win.keyboard.press('Escape');
await pause(300);

// ---- Changes, published, and the check at the host fails ----
await edit();
await nextPublish({ hold: false, smoke: 'fail', refuse: false });
await win.getByTestId('publish-button').click();
await eventually(
  async () => {
    const at = await popover.getAttribute('data-outcome', { timeout: 1000 }).catch(() => null);
    if (at !== 'smoke-failed')
      throw new Error(`no check result yet: outcome ${at}, popover ${await popover.innerText({ timeout: 1000 }).catch(() => 'not shown')}`);
  },
  180000,
  500
);
await pause(600);
await shot('popover-check-failed', '[data-testid="publish-popover"][data-outcome="smoke-failed"]', 'popover');
await size(NARROW);
await shot('popover-check-failed', '[data-testid="publish-popover"][data-outcome="smoke-failed"]', 'popover', LIGHT);
await size(WIDE);
// Its details, in the dialog.
await popover.getByRole('button', { name: /^View details/ }).click();
await dialog.waitFor();
await pause(500);
await toTop();
await shot('dialog-check-failed', '.modal [data-testid="publish-outcome"][data-outcome="smoke-failed"]', 'dialog');
await closeDialog();
await shot('toolbar-after-check-failed', '[data-testid="publish-state"][data-check-failed]', 'toolbar', LIGHT);
await size(NARROW);
await shot('toolbar-after-check-failed', '[data-testid="publish-state"][data-check-failed]', 'toolbar', LIGHT);
await size(WIDE);
await win.getByTestId('publish-state').click();
await popover.waitFor();
await pause(500);
await shot('popover-site-check-failed', '[data-testid="publish-popover-check-failed"]', 'popover', LIGHT);
await win.keyboard.press('Escape');
await pause(300);

// ---- Changes, and the host refuses the upload ----
await edit();
await nextPublish({ hold: false, smoke: 'pass', refuse: true });
await win.getByTestId('publish-button').click();
await eventually(
  async () => {
    if ((await popover.getAttribute('data-view').catch(() => null)) !== 'outcome') throw new Error('no outcome yet');
  },
  180000,
  500
);
await pause(600);
await shot('popover-failed', '[data-testid="publish-popover"][data-view="outcome"]', 'popover', LIGHT);
await win.keyboard.press('Escape');
await pause(300);

// ---- Opened again later, with the author's own domain waiting for DNS ----
await nextPublish({ hold: false, smoke: 'pass', refuse: false });
await app.evaluate(() => {
  globalThis.__fakeNetlify.domains = [
    {
      name: 'www.harbourlane.com',
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'www.harbourlane.com', value: 'harbour-lane.netlify.app' }],
      needsManagedDns: false
    }
  ];
});
await openDialog();
await dialog.getByTestId('publish-target').waitFor();
await eventually(async () => {
  if (!(await dialog.locator('[data-testid="publish-domain"][data-domain="www.harbourlane.com"]').count()))
    throw new Error('domain not listed yet');
}, 30000);
await pause(400);
await toTop();
await shot('dialog-reopened', '.modal [data-testid="publish-target"]', 'dialog');
await closeDialog();

await app.close();
cleanup();

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`publish status capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
