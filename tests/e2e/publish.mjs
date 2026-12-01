// The Publish dialog (#2497): the toolbar's Publish opens it on Publish to web for a static website, with the readiness
// checks above both tabs. Netlify's controls (#2500) connect a token, make a site, choose it and disconnect. A publish to
// the project's site goes through the real controller, build and checks to a fake Netlify the test stands in for the
// provider (src/main/hosting/test-hook.ts), so its stages, Cancel publish (and Escape) and the live address's receipt
// are the app's own. Export files still saves the website as before, and a
// Node.js server opens there, with Publish to web saying to export it.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MOD, answerChoosers, createProject, desktopCursor, desktopIntents, eventually, launch, scratch, step, withTimeout } from './harness.mjs';

const { WORK, cleanup } = scratch('publish');
const { app, win, errors } = await launch(WORK);
const TOKEN = 'netlify-e2e-token-0123456789';
// The address as the app keeps it: the host's own, with the path it is served at.
const LIVE = 'https://harbour-lane.netlify.app/';

const hosting = (method, ...args) => win.evaluate(([m, a]) => window.builder.project[m](...a), [method, args]);
/** What the fake host has seen: how many deployments it confirmed, and whether one is held at its upload now. */
const fake = () => app.evaluate(() => ({ held: globalThis.__fakeNetlify.held, deploys: globalThis.__fakeNetlify.deploys, files: globalThis.__fakeNetlify.files }));

try {
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });

  step('a fake Netlify stands in for the provider');
  await app.evaluate(() => {
    const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
    if (!hook) throw new Error('an automated run has the hosting test hook');
    const host = (globalThis.__fakeNetlify = { held: false, deploys: 0, files: 0, release: null });
    const account = { id: 'acc-1', name: 'Harbour Lane' };
    const sites = [{ id: 'site-1', name: 'studio-archive', accountId: 'acc-1', kind: 'site', url: 'https://studio-archive.netlify.app/' }];
    hook.use('netlify', {
      capabilities: { targets: { site: { modes: ['static'], env: false } } },
      verifyToken: async () => ({ accounts: [account], user: 'Sam Example' }),
      listSites: async () => ({ accounts: [account], sites, user: 'Sam Example' }),
      createSite: async (_token, { name }) => {
        const made = { id: `site-${sites.length + 1}`, name, accountId: 'acc-1', kind: 'site', url: `https://${name}.netlify.app/` };
        sites.push(made);
        return made;
      },
      // Each upload is held until the test lets it finish or it is called off, which the host answers definitely.
      deployFiles: async (_token, { siteId, files, signal, onProgress }) => {
        host.files = files.length;
        onProgress?.(1, files.length);
        await new Promise((resolve, reject) => {
          host.held = true;
          host.release = resolve;
          signal.addEventListener('abort', () => reject(new hook.HostingError('cancelled', 'The upload was called off.')), { once: true });
        }).finally(() => (host.held = false));
        onProgress?.(files.length, files.length);
        host.deploys++;
        return { deployId: `dep-${host.deploys}`, url: sites.find((s) => s.id === siteId).url };
      }
    });
  });
  step('the toolbar reads Publish, and opens the tabbed dialog on Publish to web with no hosting notice');
  const publishButton = win.locator('.toolbar').getByRole('button', { name: 'Publish', exact: true });
  assert.equal(await publishButton.count(), 1, 'the toolbar has Publish');
  assert.equal(await win.locator('.toolbar').getByRole('button', { name: 'Export', exact: true }).count(), 0, 'and no Export');
  await publishButton.click();
  const dialog = win.getByRole('dialog', { name: 'Publish your website' });
  await dialog.waitFor();
  const tab = (name) => dialog.getByRole('tab', { name });
  assert.equal(await tab('Publish to web').getAttribute('aria-selected'), 'true', 'a static website opens on Publish to web');
  assert.equal(await tab('Export files').getAttribute('aria-selected'), 'false');
  assert.ok(!(await dialog.innerText()).includes('SiteOrigin Hosting'), 'nothing says SiteOrigin Hosting');
  const target = dialog.getByTestId('publish-target');

  step('Netlify connects with a personal access token, with a link to make one');
  await dialog.getByTestId('publish-hosts').getByRole('radio', { name: 'Netlify' }).click();
  const netlify = dialog.getByTestId('publish-netlify');
  const account = netlify.getByTestId('netlify-account');
  await eventually(async () => assert.equal(await account.innerText(), 'Not connected'));
  const before = await desktopCursor(app);
  await netlify.getByRole('button', { name: /Create a token in Netlify/ }).click();
  await eventually(async () => assert.deepEqual((await desktopIntents(app, before)).filter((x) => x.kind === 'open-external').map((x) => x.target), ['https://app.netlify.com/user/applications#personal-access-tokens']));
  assert.equal(await netlify.getByLabel('Personal access token').getAttribute('type'), 'password');
  await netlify.getByLabel('Personal access token').fill(TOKEN);
  await netlify.getByRole('button', { name: 'Connect', exact: true }).click();
  await eventually(async () => assert.equal(await account.innerText(), 'Connected as Sam Example'));
  assert.ok(!(await dialog.innerText()).includes(TOKEN), 'the token is not shown again');

  step('its sites are listed, and a new one is made and chosen');
  const picker = netlify.getByLabel('Site', { exact: true });
  await eventually(async () => assert.match(await picker.innerText(), /studio-archive/));
  await netlify.getByLabel('Subdomain (optional)').fill('harbour-lane');
  await netlify.getByRole('button', { name: 'Create site' }).click();
  await eventually(async () => assert.equal(await picker.inputValue(), 'site-2'));
  assert.equal((await hosting('hostingBinding')).binding, null, 'a new site is not chosen until the author says so');
  await netlify.getByRole('button', { name: 'Use this site' }).click();
  await eventually(async () => assert.match(await target.innerText(), /Publishes to harbour-lane on Netlify/));
  assert.match(await netlify.innerText(), /Site address: https:\/\/harbour-lane\.netlify\.app/);
  // The headless window is not focused, so the page's clipboard would refuse; record what the dialog copies instead.
  await win.evaluate(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => void window.__copied.push(t) } });
  });

  step('the readiness checks are above both tabs');
  const readiness = dialog.getByTestId('publish-readiness');
  assert.equal(await readiness.isVisible(), true, 'the readiness checks show on Publish to web');
  assert.ok((await readiness.innerText()).trim().length > 0, 'the business starter has something to see to');
  await tab('Export files').click();
  assert.equal(await tab('Export files').getAttribute('aria-selected'), 'true');
  assert.equal(await readiness.isVisible(), true, 'and on Export files');
  assert.equal(await dialog.getByRole('button', { name: /Website files, ready to upload/ }).count(), 1, 'Export files has the website card');
  assert.equal(await target.isVisible(), false, 'Publish to web is put away');
  await tab('Publish to web').click();

  step('a publish says its stages, locks the tabs, and Escape calls it off');
  const go = target.getByRole('button', { name: 'Publish', exact: true });
  await go.click();
  const banner = dialog.locator('.export-progress');
  await withTimeout(eventually(async () => assert.equal((await fake()).held, true, 'the upload reached the host'), 300000, 500), 310000, 'The first publish');
  await eventually(async () => assert.match(await banner.innerText(), /Uploading to Netlify…/));
  const files = (await fake()).files;
  assert.ok(files > 0, 'the built website has files');
  assert.match(await banner.innerText(), new RegExp(`1 of ${files} files sent`), 'the banner counts the files sent');
  await tab('Export files').click({ force: true });
  assert.equal(await tab('Publish to web').getAttribute('aria-selected'), 'true', 'the tab stays while it publishes');
  const foot = win.locator('.modal-foot');
  assert.equal(await foot.getByRole('button', { name: 'Close' }).count(), 0, 'Cancel publish is in Close’s place');
  assert.equal(await foot.getByRole('button', { name: 'Cancel publish' }).count(), 1);
  await win.keyboard.press('Escape');
  const outcome = dialog.getByTestId('publish-outcome');
  await outcome.waitFor({ timeout: 60000 });
  assert.equal(await outcome.getAttribute('data-outcome'), 'cancelled', `called off: ${await outcome.innerText()}`);
  assert.match(await outcome.innerText(), /The site at the host is unchanged\./);
  assert.equal(await dialog.isVisible(), true, 'Escape called the publish off, and left the dialog open');
  assert.equal((await fake()).deploys, 0, 'nothing went live');
  assert.equal((await hosting('hostingBinding')).binding.receipt, null, 'and nothing was recorded');
  assert.equal(await tab('Export files').getAttribute('aria-disabled'), null, 'both tabs can be chosen again');

  step('published, it shows the live address, to open or copy');
  await go.click();
  await withTimeout(eventually(async () => assert.equal((await fake()).held, true, 'the upload reached the host'), 300000, 500), 310000, 'The second publish');
  await app.evaluate(() => globalThis.__fakeNetlify.release());
  await eventually(async () => assert.equal(await outcome.getAttribute('data-outcome'), 'live'), 60000);
  assert.match(await outcome.innerText(), /Your website is live on Netlify\./);
  assert.equal(await outcome.getByTestId('publish-receipt-url').innerText(), LIVE);
  const kept = (await hosting('hostingBinding')).binding.receipt;
  assert.equal(kept?.url, LIVE, 'the receipt is kept with the target');
  assert.equal(kept?.deployId, 'dep-1');
  const mark = await desktopCursor(app);
  await outcome.getByRole('button', { name: 'Open live site' }).click();
  await eventually(async () => assert.deepEqual((await desktopIntents(app, mark)).filter((x) => x.kind === 'open-external').map((x) => x.target), [LIVE], 'the live site opens in the browser'));
  await outcome.getByRole('button', { name: 'Copy URL' }).click();
  await eventually(async () => assert.deepEqual(await win.evaluate(() => window.__copied), [LIVE], 'the address is copied'));

  step('opened again with the shortcut, the dialog shows the last publish');
  await win.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await win.keyboard.press(`${MOD}+e`);
  await dialog.waitFor();
  await eventually(async () => assert.equal(await target.getByTestId('publish-receipt-url').innerText(), LIVE));
  assert.match(await target.innerText(), /Last published .*, revision \d+\./);

  step('disconnected, the project keeps its site and receipt, and publishing waits');
  await eventually(async () => assert.equal(await account.innerText(), 'Connected as Sam Example'));
  await netlify.getByRole('button', { name: 'Disconnect' }).click();
  await eventually(async () => assert.equal(await account.innerText(), 'Not connected'));
  await eventually(async () => assert.match(await target.innerText(), /Connect Netlify below to publish to this site\./));
  assert.equal(await go.getAttribute('aria-disabled'), 'true');
  assert.equal(await target.getByTestId('publish-receipt-url').innerText(), LIVE);
  assert.equal((await hosting('hostingStatus')).connections.find((c) => c.provider === 'netlify').connected, false);

  step('Export files still saves the website as a folder');
  await tab('Export files').click();
  const exportsDir = join(WORK, 'exports');
  mkdirSync(exportsDir, { recursive: true });
  await answerChoosers(app, [{ dialog: 'open', selection: 'folder', paths: [exportsDir] }]);
  await dialog.getByRole('button', { name: /Website files, ready to upload/ }).click();
  const result = dialog.locator('.export-result');
  await result.waitFor({ timeout: 300000 });
  assert.equal(await result.getAttribute('role'), 'status', `the export succeeded: ${await result.innerText()}`);
  const made = readdirSync(exportsDir);
  assert.equal(made.length, 1, `one export folder: ${made.join(', ')}`);
  assert.ok(existsSync(join(exportsDir, made[0], 'index.html')), 'the website has its home page');
  assert.match(await dialog.locator('.export-history').innerText(), /Website/, 'Recent exports lists it');
  await win.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'hidden' });

  step('a Node.js server opens on Export files, and Publish to web says to export it');
  const node = await win.evaluate(() => window.builder.project.apply({ operations: [{ type: 'site.update', deployTarget: 'node' }] }, { label: 'Run as a Node.js server' }));
  assert.equal(node.ok, true, `the site runs as a Node.js server: ${node.error?.message}`);
  await publishButton.click();
  await dialog.waitFor();
  assert.equal(await tab('Export files').getAttribute('aria-selected'), 'true', 'a Node.js server opens on Export files');
  assert.equal(await dialog.getByRole('button', { name: /Node\.js server, ready to run/ }).count(), 1, 'its card exports the server');
  await tab('Publish to web').click();
  const guidance = dialog.getByTestId('publish-node');
  assert.match(await guidance.innerText(), /This website runs as a Node\.js server\./);
  assert.equal(await target.count(), 0, 'no publish is offered for it');
  await guidance.getByRole('button', { name: 'Go to Export files' }).click();
  await eventually(async () => assert.equal(await tab('Export files').getAttribute('aria-selected'), 'true'));

  assert.deepEqual(errors, [], 'no page errors');
  console.log('\nPublish dialog e2e passed');
} finally {
  await app.close().catch(() => {});
  cleanup();
}
