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
import { MOD, createProject, eventually, launch, scratch, setDeveloperMode, withTimeout } from '../harness.mjs';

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
  return {
    x,
    y,
    width: Math.min(size.width - x, Math.ceil(box.width + 32)),
    height: Math.min(size.height - y, Math.ceil(box.height + 32))
  };
}

/** Capture a state; `check` must be visible at the moment of capture, in each theme. */
async function shot(state, check, themes = BOTH, { full = false, reveal = false } = {}) {
  if (reveal)
    await win
      .locator(check)
      .first()
      .evaluate((el) => el.scrollIntoView({ block: 'center' }));
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await win.mouse.move(4, 4);
    await pause(280);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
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
/** Developer mode, from Settings as an author turns it on: the Publish dialog is closed around it and opened again. */
async function devMode(on) {
  await closeDialog();
  await setDeveloperMode(win, on);
  await openDialog();
}
/** A site already at the host, chosen from its fold ("Use a site already on …"), by its row's one button. */
async function useSite(panel, name) {
  const fold = panel.locator('details.host-panel-list');
  if (!(await fold.getAttribute('open').then((v) => v !== null))) await fold.locator('summary').click();
  await panel.locator('.host-panel-sites li').filter({ hasText: name }).getByRole('button').click();
}
const toTop = () => win.locator('.modal-body').evaluate((el) => (el.scrollTop = 0));
/**
 * A destination, chosen from the picker: a list that opens from its button (Where to publish), or a card of a radio
 * group, whichever the dialog draws. `.click()` chooses it either way.
 */
const host = (name) => ({
  click: async () => {
    const picker = dialog.getByRole('combobox', { name: /Where to publish|Publish somewhere else/ });
    if (await picker.count()) {
      if ((await picker.getAttribute('aria-expanded')) !== 'true') await picker.click();
      await win.getByRole('option', { name: new RegExp(`^${name}`) }).click();
      return;
    }
    await dialog.getByRole('radio', { name: new RegExp(`^${name}`) }).click();
  }
});

// ---- Project: the business starter, so the readiness checks have what a new site really has ----
// A fresh project's preview loads newly installed native tools, which macOS may still be checking on a busy machine: a
// first start that runs out of time is tried again with the preview's own Try again, as an author would.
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

// ---- Fake hosts: Netlify with one site and a held upload, Cloudflare with no projects yet ----
await app.evaluate(() => {
  const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
  if (!hook) throw new Error('an automated run has the hosting test hook');
  // `domains` are the author's own on the site (none until the reopened states set one); `production` is the address
  // Netlify reports the site at, once a domain is live there.
  const fake = (globalThis.__fakeNetlify = { held: false, release: null, deploys: 0, domains: [], production: null });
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
    removeEnv: async () => undefined,
    // A token that starts "bad" is refused, as Netlify refuses a mistyped one.
    verifyToken: async (token) => {
      if (String(token).startsWith('bad'))
        throw new hook.HostingError('auth-rejected', 'Netlify refused this token. Check that it was copied whole, or make a new one.');
      return { accounts: [account], user: 'Sam Example' };
    },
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
    // studio-archive serves a deployment this project did not put there (#2656).
    liveDeployment: async (_t, { siteId }) =>
      siteId === 'site-2'
        ? { deployId: 'dep-elsewhere', deployedAt: '2026-11-20T10:00:00.000Z', url: 'https://studio-archive.netlify.app/' }
        : null,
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
  // The check at the host once the website is live (smoke.ts): answered as a live page does, so the publish ends live.
  hook.smokeFetch(
    async () =>
      new Response('<!doctype html><html><body><h1>Harbour Lane Studio</h1></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' }
      })
  );
  hook.use('cloudflare', {
    capabilities: {
      targets: { pages: { modes: ['static'], env: false, domains: false }, worker: { modes: ['full'], env: true, domains: false } }
    },
    verifyToken: async () => ({ accounts: [account] }),
    listSites: async () => ({ accounts: [account], sites: [] }),
    createSite: async () => ({
      id: 'cf-1',
      name: 'harbour-lane',
      accountId: 'acc-1',
      kind: 'pages',
      url: 'https://harbour-lane.pages.dev/'
    }),
    liveDeployment: async () => null,
    deployFiles: async () => {
      throw new hook.HostingError('failed', 'Not in this capture.');
    }
  });
});

// ---- First opening: nothing connected, the readiness checks above ----
await openDialog();
await shot('rest', '.modal [data-testid="publish-hosts"]');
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

// The list of destinations, opened, when the dialog draws one.
const picker = dialog.getByRole('combobox', { name: /Where to publish/ });
if (await picker.count()) {
  await host('Cloudflare').click();
  await pause(200);
  await picker.click();
  // The list is in the body, over the dialog (#3774).
  await win.getByTestId('publish-destination-list').waitFor();
  await pause(300);
  await shot('picker-open', '[data-testid="publish-destination-list"]', BOTH);
  await win.keyboard.press('Escape');
  await pause(200);
}
// The author's own web server: hosting they already have.
await host('Web server').click();
await pause(300);
await shot('host-web-server', '.modal [data-host="web-server"]', LIGHT, { reveal: true });

// Site with server, the other way of publishing, chosen with Cloudflare shown: a host that takes one is shown instead. The
// choice shows only in Developer mode for a site with no server code (#2798).
await devMode(true);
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
// The choice as most developers leave it: Static site, the way SiteOrigin Builder picks for a site with no server code.
await shot('site-type', '.modal [data-testid="publish-mode"][data-mode="static"]', BOTH, { reveal: true });
await devMode(false);
await host('Cloudflare').click();
await pause(300);

// A Git repository, the other way to put the website online.
await host('Git').click();
await pause(400);
await shot('git', '.modal [data-testid="git-publish"] input', LIGHT, { reveal: true });
await host('Netlify').click();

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
  if (!/harbour-lane/.test(await netlify.textContent())) throw new Error('sites not listed yet');
}, 30000);
await shot('connected', '.modal [data-testid="publish-netlify"]', LIGHT, { reveal: true });
// Another account, added by pasting its token.
await netlify.getByTestId('host-account-add').click();
await pause(400);
await shot('account-adding', '.modal [data-testid="publish-netlify"]', LIGHT, { reveal: true });
await netlify.locator('.host-panel-row').getByRole('button', { name: 'Cancel', exact: true }).click();
await pause(300);

// ---- A site chosen: ready to publish ----
await useSite(netlify, 'harbour-lane');
await dialog.getByTestId('publish-target').waitFor();
await toTop();
await shot('ready', '.modal [data-testid="publish-target"]', BOTH);
// What to check before publishing, opened: it follows the site to publish to, once there is one.
await dialog.getByTestId('publish-checks').getByRole('button').first().click();
await pause(300);
await shot('checks-open', '.modal #publish-checks-body', LIGHT, { reveal: true });
await dialog.getByTestId('publish-checks').getByRole('button').first().click();
await pause(200);
await toTop();

// ---- Publishing: the stages, held at the upload ----
await dialog.locator('.publish-go').click();
await withTimeout(
  eventually(
    async () => {
      if (!(await app.evaluate(() => globalThis.__fakeNetlify.held))) throw new Error('not at the upload yet');
    },
    BUILD_MS,
    500
  ),
  BUILD_MS + 5000,
  'The publish'
);
await pause(500);
await shot('publishing', '.modal [data-testid="publish-target-progress"]', LIGHT);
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

// ---- Opened again later: the last publish, ready to publish again, with the author's own domain waiting for DNS ----
await closeDialog();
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
}, 30000).catch(async (error) => {
  // What the app reads, said when the domain never shows, so a capture that refuses to write says why.
  const said = await win.evaluate(async () => {
    const b = await window.builder.project.hostingBinding('static');
    return { binding: b, domains: b?.binding ? await window.builder.project.hostingDomains(b.binding.id) : null };
  });
  console.error('domains read', JSON.stringify(said));
  throw error;
});
await pause(300);
await shot('reopened', '.modal [data-testid="publish-target"] [data-testid="publish-receipt"]', BOTH);
// The domain live, and Netlify serving the website there: the address question, asked once.
await closeDialog();
await app.evaluate(() => {
  globalThis.__fakeNetlify.domains = [{ name: 'www.harbourlane.com', status: 'live', records: [], needsManagedDns: false }];
  globalThis.__fakeNetlify.production = 'https://www.harbourlane.com/';
});
await openDialog();
await dialog.getByTestId('publish-target').waitFor();
await eventually(async () => {
  if (!(await dialog.getByTestId('publish-url-mismatch').count())) throw new Error('no address question yet');
}, 30000);
await pause(300);
await shot('domain-live', '.modal [data-testid="publish-url-mismatch"]', LIGHT);
// Publishing somewhere else: the destinations unfolded under the target, then a site that serves something else.
await dialog.getByTestId('publish-target').getByRole('button', { name: 'Change' }).click();
await pause(400);
await shot('change', '.modal [data-testid="publish-hosts"]', LIGHT);
// The destinations listed with two hosts connected: the one it publishes to, the other connected, the rest not.
const elsewhere = dialog.getByRole('combobox', { name: /Publish somewhere else/ });
await elsewhere.click();
await win.getByTestId('publish-destination-list').waitFor();
await pause(300);
await shot('change-picker-open', '[data-testid="publish-destination-list"]', BOTH);
await win.keyboard.press('Escape');
await pause(200);
await useSite(dialog.locator('[data-host="netlify"]'), 'studio-archive');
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
