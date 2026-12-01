// Design capture for the Publish dialog's Publish to web tab. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/publish-dialog.mjs
//
// Drives the real (built) app and writes `{state}--{theme}.png`, cropped to the dialog; `context` is the whole window.
// The hosts are the app's own fakes (src/main/hosting/test-hook.ts), so connecting, choosing a site, the publish's
// stages and the live receipt are the dialog's real states. Every capture checks its state on screen after it settles
// and throws rather than writing a wrong image.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MOD, createProject, setDeveloperMode, eventually, launch, scratch, withTimeout } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('publish dialog capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'publish-dialog');
mkdirSync(OUT, { recursive: true });
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const BUILD_MS = 600000;
const VIEW = { width: 1440, height: 1000 };

const { WORK, cleanup } = scratch('design-publish');
const { app, win, errors } = await launch(WORK, {}, { viewport: VIEW });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const dialog = win.getByRole('dialog', { name: 'Publish your website' });

async function modalClip() {
  const box = await win.locator('.modal').boundingBox();
  const size = win.viewportSize();
  const x = Math.max(0, Math.floor(box.x - 16));
  const y = Math.max(0, Math.floor(box.y - 16));
  return { x, y, width: Math.min(size.width - x, Math.ceil(box.width + 32)), height: Math.min(size.height - y, Math.ceil(box.height + 32)) };
}

/** Capture a state; `check` must be visible at the moment of capture, in each theme. */
async function shot(state, check, themes = BOTH, { full = false, reveal = false } = {}) {
  if (reveal) await win.locator(check).first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await win.mouse.move(4, 4);
    await pause(280);
    const visible = await win.locator(check).first().isVisible().catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, ...(full ? {} : { clip: await modalClip() }) });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

async function openDialog() {
  // The toolbar's main action becomes Publish changes once a site is chosen (#2650); the shortcut always opens the dialog.
  await win.keyboard.press(`${MOD}+e`);
  await dialog.waitFor();
  await pause(400);
}
async function closeDialog() {
  await win.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
}
const toTop = () => win.locator('.modal-body').evaluate((el) => (el.scrollTop = 0));
/** A host, chosen from the destination picker. */
const host = (name) => dialog.getByRole('radio', { name: new RegExp(`^${name}`) });

// ---- Project: the business starter, so the readiness checks have what a new site really has ----
await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });

// ---- Fake hosts: Netlify with one site and a held upload, Cloudflare with no projects yet ----
await app.evaluate(() => {
  const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
  if (!hook) throw new Error('an automated run has the hosting test hook');
  const fake = (globalThis.__fakeNetlify = { held: false, release: null, deploys: 0 });
  const account = { id: 'acc-1', name: 'Harbour Lane' };
  const sites = [
    { id: 'site-1', name: 'harbour-lane', accountId: 'acc-1', kind: 'site', url: 'https://harbour-lane.netlify.app/' },
    { id: 'site-2', name: 'studio-archive', accountId: 'acc-1', kind: 'site', url: 'https://studio-archive.netlify.app/' }
  ];
  hook.use('netlify', {
    capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: false } } },
    listEnv: async () => [],
    setEnv: async () => undefined,
    // A token that starts "bad" is refused, as Netlify refuses a mistyped one.
    verifyToken: async (token) => {
      if (String(token).startsWith('bad')) throw new hook.HostingError('auth-rejected', 'Netlify refused this token. Check that it was copied whole, or make a new one.');
      return { accounts: [account], user: 'Sam Example' };
    },
    listSites: async () => ({ accounts: [account], sites, user: 'Sam Example' }),
    readProductionUrl: async (_t, { siteId }) => sites.find((s) => s.id === siteId)?.url ?? null,
    deployServer: async () => ({ deployId: 'dep-server', url: 'https://harbour-lane.netlify.app/' }),
    createSite: async (_t, { name }) => ({ id: `site-${sites.length + 1}`, name, accountId: 'acc-1', kind: 'site', url: `https://${name}.netlify.app/` }),
    // studio-archive serves a deployment this project did not put there (#2656).
    liveDeployment: async (_t, { siteId }) => (siteId === 'site-2' ? { deployId: 'dep-elsewhere', deployedAt: '2026-11-20T10:00:00.000Z', url: 'https://studio-archive.netlify.app/' } : null),
    deployFiles: async (_t, { files, signal, onProgress }) => {
      onProgress?.(Math.ceil(files.length / 3), files.length);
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
  hook.use('cloudflare', {
    capabilities: { targets: { pages: { modes: ['static'], env: false, domains: false }, worker: { modes: ['full'], env: true, domains: false } } },
    verifyToken: async () => ({ accounts: [account] }),
    listSites: async () => ({ accounts: [account], sites: [] }),
    createSite: async () => ({ id: 'cf-1', name: 'harbour-lane', accountId: 'acc-1', kind: 'pages', url: 'https://harbour-lane.pages.dev/' }),
    liveDeployment: async () => null,
    deployFiles: async () => {
      throw new hook.HostingError('failed', 'Not in this capture.');
    }
  });
});

// ---- First opening: nothing connected, the readiness checks above ----
await openDialog();
await shot('rest', '.modal [data-testid="publish-hosts"]');
// What to check before publishing, opened.
await dialog.getByTestId('publish-checks').getByRole('button').first().click();
await pause(300);
await shot('checks-open', '.modal #publish-checks-body', LIGHT);
await dialog.getByTestId('publish-checks').getByRole('button').first().click();
await pause(200);
await win.setViewportSize({ width: 1024, height: 640 });
await pause(400);
await shot('small-window', '.modal [data-testid="publish-hosts"]', LIGHT);
await win.setViewportSize(VIEW);
await pause(400);

// Each host, before it is connected.
await host('Netlify').click();
await pause(300);
await shot('host-netlify', '.modal [data-host="netlify"]', LIGHT, { reveal: true });
await host('Vercel').click();
await pause(300);
await shot('host-vercel', '.modal [data-host="vercel"]', LIGHT, { reveal: true });

// Site with server, the other way of publishing, chosen in Developer mode with Cloudflare shown (#2798): a host that
// takes one is shown instead.
await win.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
await dialog.waitFor({ state: 'hidden' });
await setDeveloperMode(win, true);
await win.keyboard.press(`${MOD}+e`);
await dialog.waitFor();
await host('Cloudflare').click();
await pause(300);
const fullRadio = dialog.getByTestId('publish-mode').getByRole('radio', { name: 'Site with server' });
await eventually(async () => {
  if ((await fullRadio.getAttribute('aria-disabled')) === 'true') throw new Error('Netlify does not take a site with a server yet');
}, 30000);
await fullRadio.click();
await eventually(async () => {
  if ((await dialog.getByTestId('publish-mode').getAttribute('data-mode')) !== 'full') throw new Error('not full yet');
}, 30000);
await toTop();
await shot('full-site', '.modal [data-testid="publish-mode"][data-mode="full"]', LIGHT);
await dialog.getByTestId('publish-mode').getByRole('radio', { name: 'Static site' }).click();
await eventually(async () => {
  if ((await dialog.getByTestId('publish-mode').getAttribute('data-mode')) !== 'static') throw new Error('not static yet');
}, 60000);
await host('Cloudflare').click();
await pause(300);

// A Git repository, the other way to put the website online.
const gitChoice = dialog.getByRole('radio', { name: /^Git( repository)?$/ });
if (await gitChoice.count()) await gitChoice.click();
else await dialog.getByRole('button', { name: 'Publish to a Git repository' }).click();
await pause(400);
await shot('git', '.modal [data-testid="git-publish"] input', LIGHT, { reveal: true });
if (await gitChoice.count()) await host('Netlify').click();
else {
  await dialog.getByRole('button', { name: 'Publish to a Git repository' }).click();
  await host('Netlify').click();
}

// ---- Cloudflare connected: its account, no projects yet ----
await host('Cloudflare').click();
await pause(300);
const cloudflare = dialog.locator('[data-host="cloudflare"]');
await cloudflare.getByLabel('API token', { exact: true }).fill('cloudflare-design-token-0123456789');
await cloudflare.getByRole('button', { name: /^(Test and connect|Connect)$/ }).click();
await eventually(async () => {
  if (!/Connected/.test(await cloudflare.innerText())) throw new Error('Cloudflare not connected yet');
}, 30000);
await pause(600);
await shot('cloudflare-connected', '.modal [data-host="cloudflare"]', LIGHT, { reveal: true });
await host('Netlify').click();
await pause(300);

// ---- Netlify: a refused token, then connected, its sites listed, none chosen yet ----
const netlify = dialog.locator('[data-host="netlify"]');
await netlify.getByLabel('Personal access token').fill('bad-token-0123456789abcdef');
await netlify.getByRole('button', { name: /^(Test and connect|Connect)$/ }).click();
await eventually(async () => {
  if (!(await netlify.getByRole('alert').count())) throw new Error('no refusal shown yet');
}, 30000);
await shot('connect-failed', '.modal [data-host="netlify"] [role="alert"]', LIGHT, { reveal: true });
await netlify.getByLabel('Personal access token').fill('netlify-design-token-0123456789');
await netlify.getByRole('button', { name: /^(Test and connect|Connect)$/ }).click();
await eventually(async () => {
  if (!/Sam Example/.test(await netlify.innerText())) throw new Error('not connected yet');
}, 30000);
await eventually(async () => {
  if (!/harbour-lane/.test(await netlify.innerText())) throw new Error('sites not listed yet');
}, 30000);
await shot('connected', '.modal [data-testid="publish-netlify"]', LIGHT, { reveal: true });

// ---- A site chosen: ready to publish ----
const useSite = netlify.getByRole('button', { name: 'Use harbour-lane' });
if (await useSite.count()) await useSite.click();
else {
  await netlify.getByLabel('Site', { exact: true }).selectOption('site-1');
  await netlify.getByRole('button', { name: 'Use this site' }).click();
}
await dialog.getByTestId('publish-target').waitFor();
await toTop();
await shot('ready', '.modal [data-testid="publish-target"]', BOTH);

// ---- Publishing: the stages, held at the upload ----
await dialog.locator('.publish-go').click();
await withTimeout(
  eventually(async () => {
    if (!(await app.evaluate(() => globalThis.__fakeNetlify.held))) throw new Error('not at the upload yet');
  }, BUILD_MS, 500),
  BUILD_MS + 5000,
  'The publish'
);
await pause(500);
await shot('publishing', '.modal .export-progress:not(.is-idle)', LIGHT);
await app.evaluate(() => globalThis.__fakeNetlify.release());
await eventually(async () => {
  if ((await dialog.getByTestId('publish-outcome').getAttribute('data-outcome')) !== 'live') throw new Error('not live yet');
}, 60000);
await toTop();
await shot('live', '.modal [data-testid="publish-outcome"][data-outcome="live"]', BOTH);
await shot('context', '.modal', LIGHT, { full: true });

// ---- Export files: the other tab, the files to save and how ----
await dialog.getByRole('tab', { name: 'Export files' }).click();
await pause(400);
await toTop();
await shot('files', '.modal .export-choice', LIGHT);
await dialog.getByRole('tab', { name: 'Publish to web' }).click();
await pause(300);

// ---- Opened again later: the last publish, ready to publish again ----
await closeDialog();
await openDialog();
await dialog.getByTestId('publish-target').waitFor();
await shot('reopened', '.modal [data-testid="publish-target"] [data-testid="publish-receipt"]', LIGHT);
// Publishing somewhere else: the destinations unfolded under the target, then a site that serves something else.
await dialog.getByTestId('publish-target').getByRole('button', { name: 'Change' }).click();
await pause(400);
await shot('change', '.modal [data-testid="publish-hosts"]', LIGHT);
await dialog.locator('[data-host="netlify"]').getByRole('button', { name: 'Use studio-archive' }).click();
await dialog.getByTestId('publish-replace-target').waitFor({ timeout: 30000 });
await pause(300);
await shot('replace-target', '.modal [data-testid="publish-replace-target"]', LIGHT);
await dialog.getByRole('button', { name: 'Keep current site' }).click();
await pause(300);
await closeDialog();

await app.close();
cleanup();

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`publish dialog capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
