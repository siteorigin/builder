// Publish changes in one click (#2650): once the project publishes to a host, the toolbar's main action is Publish
// changes. One click builds, checks and publishes to the bound site through the real controller and build, to a fake
// Netlify the test stands in for the provider (src/main/hosting/test-hook.ts), with its stages, Cancel publish and the
// receipt in a popover under the button. Something in the way (a link to a draft) opens the Publish dialog at it
// instead, a failure leads to the dialog with View details, ⌘E still opens the dialog, and ⇧⌘E publishes changes. Once
// the site is up to date, the Live state is the only publishing control (#2898).
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MOD, createProject, desktopCursor, desktopIntents, eventually, launch, menuItem, scratch, step, withTimeout } from './harness.mjs';

const { WORK, cleanup } = scratch('publish-changes');
const { app, win, errors } = await launch(WORK);
const TOKEN = 'netlify-e2e-token-0123456789';
const LIVE = 'https://studio-archive.netlify.app/';
const BUILD = 300000;

const hosting = (method, ...args) => win.evaluate(([m, a]) => window.builder.project[m](...a), [method, args]);
const apply = (operations) =>
  win.evaluate((ops) => window.builder.project.apply({ operations: ops }, { label: 'Author edit' }), operations);
/** What the fake host has seen: uploads it was asked for, deployments it confirmed, and whether one is held now. */
const fake = () =>
  app.evaluate(() => ({
    held: globalThis.__fakeNetlify.held,
    deploys: globalThis.__fakeNetlify.deploys,
    uploads: globalThis.__fakeNetlify.uploads
  }));
const release = () => app.evaluate(() => globalThis.__fakeNetlify.release());

try {
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });

  step('a fake Netlify stands in for the provider');
  await app.evaluate(() => {
    const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
    if (!hook) throw new Error('an automated run has the hosting test hook');
    const host = (globalThis.__fakeNetlify = { held: false, deploys: 0, uploads: 0, release: null, fail: null, live: null });
    // A static site on Netlify has its page asked for as a visitor would (#2815): the fake's address answers with a page.
    hook.smokeFetch(async (url) =>
      new URL(url).pathname === '/'
        ? new Response('<!doctype html><title>Harbour Lane</title>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' }
          })
        : new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } })
    );
    const account = { id: 'acc-1', name: 'Harbour Lane' };
    const sites = [{ id: 'site-1', name: 'studio-archive', accountId: 'acc-1', kind: 'site', url: 'https://studio-archive.netlify.app/' }];
    hook.use('netlify', {
      capabilities: { targets: { site: { modes: ['static'], env: false, domains: false } } },
      verifyToken: async () => ({ accounts: [account], user: 'Sam Example' }),
      listSites: async () => ({ accounts: [account], sites, user: 'Sam Example' }),
      createSite: async () => sites[0],
      liveDeployment: async () => host.live,
      // Each upload is held until the test lets it finish or it is called off, which the host answers definitely; one
      // the test set to fail is refused by the host.
      deployFiles: async (_token, { siteId, files, signal, onProgress }) => {
        host.uploads++;
        onProgress?.(1, files.length);
        if (host.fail) throw new hook.HostingError('failed', host.fail);
        await new Promise((resolve, reject) => {
          host.held = true;
          host.release = resolve;
          signal.addEventListener('abort', () => reject(new hook.HostingError('cancelled', 'The upload was called off.')), { once: true });
        }).finally(() => (host.held = false));
        onProgress?.(files.length, files.length);
        host.deploys++;
        host.live = { deployId: `dep-${host.deploys}`, deployedAt: new Date().toISOString(), url: sites.find((s) => s.id === siteId).url };
        return host.live;
      }
    });
  });

  const toolbar = win.locator('.toolbar');
  const button = toolbar.getByTestId('publish-button');
  const popover = win.getByTestId('publish-popover');
  const dialog = win.getByRole('dialog', { name: 'Publish your website' });

  step('without a host, the toolbar has Publish, which opens the dialog');
  assert.equal((await button.innerText()).trim(), 'Publish');
  await button.click();
  await dialog.waitFor();
  await win.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'hidden' });

  step('with a site chosen at Netlify, Publish can send directly, and the menu offers the shortcut');
  assert.equal((await hosting('hostingConnect', 'netlify', TOKEN)).ok, true, 'Netlify connects');
  const bound = await hosting('hostingSetBinding', {
    provider: 'netlify',
    accountId: 'acc-1',
    kind: 'site',
    siteId: 'site-1',
    siteName: 'studio-archive',
    mode: 'static'
  });
  assert.equal(bound.ok, true, 'the site is chosen');
  await eventually(async () =>
    assert.equal(await button.getAttribute('data-one-click'), 'true', 'the binding enables one-click publishing')
  );
  assert.equal((await button.innerText()).trim(), 'Publish', 'the site has never been published');
  assert.equal(await button.getAttribute('aria-haspopup'), 'dialog');
  const menu = await menuItem(app, 'File', 'Publish Changes');
  assert.ok(menu, 'File › Publish Changes');
  assert.equal(menu.accelerator, 'CmdOrCtrl+Shift+E');
  assert.equal((await menuItem(app, 'File', 'Publish…')).accelerator, 'CmdOrCtrl+E', 'Publish… keeps ⌘E');

  step('one click publishes, saying its stages in the popover, without the dialog');
  // Its Public URL is the site's address, as the dialog sets it on the first publish (#2641).
  await apply([{ type: 'site.update', baseUrl: LIVE.replace(/\/$/, '') }]);
  await button.click();
  await popover.waitFor();
  await withTimeout(
    eventually(async () => assert.equal((await fake()).held, true, 'the upload reached the host'), BUILD, 500),
    BUILD + 10000,
    'The first publish'
  );
  await eventually(async () => {
    const progress = await win.getByTestId('publish-popover-stage').innerText();
    assert.match(progress, /Uploading files…/);
    assert.match(progress, /\b1 of \d+ files? sent\b/);
  });
  assert.equal((await button.innerText()).trim(), 'Publishing…');
  assert.equal(await dialog.count(), 0, 'the dialog never opened');
  await release();
  await eventually(async () => assert.equal(await popover.getAttribute('data-outcome'), 'live'), 60000);
  assert.match(await popover.innerText(), /Your changes are live/);
  assert.equal(await popover.getByTestId('publish-receipt-url').innerText(), LIVE);
  assert.equal((await fake()).deploys, 1, 'one deployment went live');
  const mark = await desktopCursor(app);
  await popover.getByRole('button', { name: 'Open live site' }).click();
  await eventually(async () =>
    assert.deepEqual(
      (await desktopIntents(app, mark)).filter((x) => x.kind === 'open-external').map((x) => x.target),
      [LIVE],
      'the live site opens in the browser'
    )
  );
  await eventually(async () => assert.equal(await toolbar.getByTestId('publish-state').getAttribute('data-state'), 'live'), 30000);
  await button.waitFor({ state: 'detached' });
  await win.keyboard.press('Escape');
  await popover.waitFor({ state: 'hidden' });

  step('⌘E still opens the dialog');
  await win.keyboard.press(`${MOD}+e`);
  await dialog.waitFor();
  await win.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'hidden' });

  step('a link to a draft stops it: the dialog opens at the link, and nothing is built or sent');
  const home = await win.evaluate(() => window.builder.project.snapshot().then((s) => s.state.site.homePageId));
  const owner = { kind: 'page', id: home };
  await apply([
    { type: 'page.create', pageId: 'pg_plan', title: 'Plan', route: '/plan/' },
    { type: 'page.update', pageId: 'pg_plan', draft: true },
    { type: 'node.insert', newNodeId: 'n_plan', owner, parentId: null, componentId: 'cta.banner' },
    { type: 'instance.setProp', owner, nodeId: 'n_plan', prop: 'primaryLink', value: { type: 'page', target: 'pg_plan' } }
  ]);
  await eventually(async () => assert.equal(await toolbar.getByTestId('publish-state').getAttribute('data-state'), 'changes'));
  assert.equal((await button.innerText()).trim(), 'Publish changes', 'the website has edits to publish');
  const uploads = (await fake()).uploads;
  await button.click();
  await dialog.waitFor();
  await eventually(async () =>
    assert.equal(await win.evaluate(() => document.activeElement?.closest('[data-testid]')?.dataset.testid), 'export-draft-links')
  );
  assert.equal(await popover.count(), 0, 'no popover');
  assert.equal((await fake()).uploads, uploads, 'nothing was sent');
  await win.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await apply([{ type: 'page.update', pageId: 'pg_plan', draft: false }]);

  step('⇧⌘E publishes changes, and Cancel publish calls it off');
  await win.keyboard.press(`${MOD}+Shift+e`);
  await popover.waitFor();
  await withTimeout(
    eventually(async () => assert.equal((await fake()).held, true, 'the upload reached the host'), BUILD, 500),
    BUILD + 10000,
    'The second publish'
  );
  await popover.getByRole('button', { name: 'Cancel publish' }).click();
  await eventually(async () => assert.equal(await popover.getAttribute('data-outcome'), 'cancelled'), 60000);
  assert.match(await popover.innerText(), /The site at the host is unchanged\./);
  assert.equal((await fake()).deploys, 1, 'nothing more went live');
  assert.equal(await toolbar.getByTestId('publish-state').getAttribute('data-state'), 'changes');
  await popover.getByRole('button', { name: 'Close' }).click();
  await popover.waitFor({ state: 'hidden' });

  step('a failure says its message, and View details opens the dialog at it');
  await app.evaluate(() => (globalThis.__fakeNetlify.fail = 'Netlify refused the upload.'));
  await button.click();
  await withTimeout(
    eventually(async () => assert.equal(await popover.getAttribute('data-outcome'), 'failed'), BUILD, 500),
    BUILD + 10000,
    'The failed publish'
  );
  assert.match(await popover.innerText(), /Netlify refused the upload\./);
  await popover.getByRole('button', { name: 'View details' }).click();
  await dialog.waitFor();
  const outcome = dialog.getByTestId('publish-outcome');
  await eventually(async () => assert.equal(await outcome.getAttribute('data-outcome'), 'failed'));
  assert.match(await outcome.innerText(), /Netlify refused the upload\./);
  await eventually(async () => assert.equal(await win.evaluate(() => document.activeElement?.dataset.testid), 'publish-outcome'));
  assert.equal((await fake()).deploys, 1, 'nothing more went live');
  await win.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'hidden' });

  assert.deepEqual(errors, [], 'no page errors');
  console.log('\nPublish changes e2e passed');
} finally {
  await app.close().catch(() => {});
  cleanup();
}
