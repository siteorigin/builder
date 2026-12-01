// Cloudflare in the Publish dialog's Publish to web tab (#2499): its brand mark, connecting an API token, choosing the
// account and a Pages project or making one, publishing through the shared banner to a live .pages.dev address, and
// disconnecting. A fake Cloudflare stands in for the provider (src/main/hosting/test-hook.ts), so the token kept, the
// build, its checks and the receipt are the app's own.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, desktopCursor, desktopIntents, eventually, launch, scratch, step, withTimeout } from './harness.mjs';

const { WORK, cleanup } = scratch('publish-cloudflare');
const { app, win, errors } = await launch(WORK);
const TOKEN = 'cloudflare-e2e-token-0123456789';
const LIVE = 'https://harbour-lane-web.pages.dev/';

const hosting = (method, ...args) => win.evaluate(([m, a]) => window.builder.project[m](...a), [method, args]);
const fake = () => app.evaluate(() => ({ ...globalThis.__fakeCloudflare, release: undefined }));

try {
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });

  step('a fake Cloudflare stands in for the provider, with two accounts and a Pages project in each');
  await app.evaluate(
    (_electron, { token }) => {
      const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
      if (!hook) throw new Error('an automated run has the hosting test hook');
      const host = (globalThis.__fakeCloudflare = { held: false, deploys: 0, files: 0, release: null, tokens: [], made: [], deployedTo: [], live: {} });
      const accounts = [
        { id: '0123456789abcdef0123456789abcdef', name: 'Harbour Lane' },
        { id: 'fedcba9876543210fedcba9876543210', name: 'Agency' }
      ];
      const sites = [
        { id: 'harbour-lane', name: 'harbour-lane', accountId: accounts[0].id, kind: 'pages', url: 'https://harbour-lane.pages.dev/' },
        { id: 'agency-site', name: 'agency-site', accountId: accounts[1].id, kind: 'pages', url: 'https://agency-site.pages.dev/' }
      ];
      const check = (t) => {
        host.tokens.push(t === token);
        if (t !== token) throw new hook.HostingError('auth-rejected', 'Cloudflare refused the API token.');
      };
      hook.use('cloudflare', {
        capabilities: { targets: { pages: { modes: ['static'], env: false, domains: false } } },
        verifyToken: async (t) => (check(t), { accounts }),
        listSites: async (t) => (check(t), { accounts, sites }),
        createSite: async (t, { accountId, name, kind }) => {
          check(t);
          if (sites.some((s) => s.accountId === accountId && s.name === name)) throw new hook.HostingError('invalid', `This Cloudflare account already has a Pages project named ${name}. Choose it from the list, or give the new project another name.`);
          // Cloudflare gives a project whose subdomain is taken an address of its own.
          const site = { id: name, name, accountId, kind, url: `https://${name}-web.pages.dev/` };
          sites.push(site);
          host.made.push(`${accountId}/${name}`);
          return site;
        },
        // What each project serves: nothing until a publish, then the last one (#2656).
        liveDeployment: async (_t, { accountId, siteId }) => host.live[`${accountId}/${siteId}`] ?? null,
        // Each upload is held until the test lets it finish.
        deployFiles: async (t, { accountId, siteId, files, onProgress }) => {
          check(t);
          host.files = files.length;
          host.deployedTo.push(`${accountId}/${siteId}`);
          onProgress?.(1, files.length);
          await new Promise((resolve) => {
            host.held = true;
            host.release = resolve;
          }).finally(() => (host.held = false));
          onProgress?.(files.length, files.length);
          host.deploys++;
          const url = sites.find((s) => s.accountId === accountId && s.id === siteId).url;
          host.live[`${accountId}/${siteId}`] = { deployId: `cf-dep-${host.deploys}`, deployedAt: new Date().toISOString(), url };
          return { deployId: `cf-dep-${host.deploys}`, url };
        }
      });
    },
    { token: TOKEN }
  );
  assert.equal((await hosting('hostingBinding')).binding, null, 'the project publishes nowhere yet');

  step('Cloudflare shows its brand mark, named, and asks for a token with the permission it needs');
  await win.locator('.toolbar').getByRole('button', { name: 'Publish', exact: true }).click();
  const dialog = win.getByRole('dialog', { name: 'Publish your website' });
  await dialog.waitFor();
  await dialog.getByTestId('publish-hosts').getByRole('radio', { name: 'Cloudflare' }).click();
  const panel = dialog.getByTestId('host-panel-cloudflare');
  await panel.waitFor();
  const mark = panel.getByRole('img', { name: 'Cloudflare logo' });
  assert.equal(await mark.getAttribute('viewBox'), '0 0 24 24');
  assert.equal(await mark.evaluate((el) => getComputedStyle(el).fill === getComputedStyle(el).color), true, 'the mark is drawn in the text colour');
  assert.match(await panel.innerText(), /Account › Cloudflare Pages › Edit/);
  assert.match(await panel.innerText(), /Zone › Zone › Read and Zone › DNS › Edit/);
  const mark0 = await desktopCursor(app);
  await panel.getByRole('button', { name: 'Create an API token' }).click();
  await eventually(async () => assert.deepEqual((await desktopIntents(app, mark0)).filter((x) => x.kind === 'open-external').map((x) => x.target), ['https://dash.cloudflare.com/profile/api-tokens']));

  step('a token Cloudflare refuses says so, and the one it accepts connects');
  const field = panel.getByLabel('API token', { exact: true });
  await field.fill('not-the-right-token-0123456789');
  await panel.getByRole('button', { name: 'Connect' }).click();
  await eventually(async () => assert.match(await panel.getByTestId('cloudflare-problem').innerText(), /Cloudflare refused the API token\./));
  assert.equal(await field.inputValue(), '', 'the refused token is not kept in the field');
  await field.fill(TOKEN);
  await panel.getByRole('button', { name: 'Connect' }).click();
  await eventually(async () => assert.equal(await panel.getByTestId('cloudflare-connection').innerText(), 'Connected · 2 accounts'));
  assert.equal((await hosting('hostingStatus')).connections.find((c) => c.provider === 'cloudflare').connected, true, 'the token is kept');

  step('the second account is picked, and a new Pages project made there and chosen from the list');
  await eventually(async () => assert.match(await panel.getByTestId('cloudflare-projects').innerText(), /harbour-lane/));
  await panel.getByLabel('Account').selectOption({ label: 'Agency' });
  await eventually(async () => assert.match(await panel.getByTestId('cloudflare-projects').innerText(), /agency-site/));
  await panel.getByLabel('New Pages project').fill('Agency Site');
  await panel.getByRole('button', { name: 'Make project' }).click();
  await eventually(async () => assert.match(await panel.getByTestId('cloudflare-problem').innerText(), /already has a Pages project named agency-site/));
  await panel.getByLabel('New Pages project').fill('Harbour Lane');
  assert.match(await panel.getByTestId('cloudflare-slug').innerText(), /harbour-lane/);
  await panel.getByRole('button', { name: 'Make project' }).click();
  await eventually(async () => assert.match(await panel.getByTestId('cloudflare-made').innerText(), /Made harbour-lane\./));
  assert.equal(await dialog.getByTestId('publish-target').count(), 0, 'made, not yet chosen');
  await panel.getByTestId('cloudflare-projects').locator('li', { hasText: 'harbour-lane-web.pages.dev' }).getByRole('button', { name: 'Choose harbour-lane' }).click();
  const target = dialog.getByTestId('publish-target');
  await eventually(async () => assert.match(await target.innerText(), /Publishes to harbour-lane on Cloudflare/));
  assert.deepEqual((await fake()).made, ['fedcba9876543210fedcba9876543210/harbour-lane'], 'made in the account picked, not the one with the same name');
  const bound = (await hosting('hostingBinding')).binding;
  assert.deepEqual([bound.provider, bound.accountId, bound.kind, bound.siteId, bound.mode], ['cloudflare', 'fedcba9876543210fedcba9876543210', 'pages', 'harbour-lane', 'static']);

  step('a publish shows its upload in the shared banner, and goes live at its .pages.dev address');
  await target.getByRole('button', { name: 'Publish' }).click();
  await withTimeout(eventually(async () => assert.equal((await fake()).held, true, 'the upload reached the host'), 300000, 500), 310000, 'The publish');
  const banner = dialog.locator('.export-progress');
  const files = (await fake()).files;
  assert.ok(files > 0, 'the built website has files');
  // The heading and the count together: the main process says 0 sent before the host says the first.
  await eventually(async () => {
    const said = await banner.innerText();
    assert.match(said, /Uploading to Cloudflare…/);
    assert.match(said, new RegExp(`(^|\\D)1 of ${files} files sent`));
  });
  assert.equal(await panel.getByRole('button', { name: 'Disconnect' }).getAttribute('aria-disabled'), 'true', 'nothing at the host changes while it publishes');
  await app.evaluate(() => globalThis.__fakeCloudflare.release());
  const outcome = dialog.getByTestId('publish-outcome');
  await eventually(async () => assert.equal(await outcome.getAttribute('data-outcome'), 'live'), 60000);
  assert.match(await outcome.innerText(), /Your website is live on Cloudflare\./);
  assert.equal(await outcome.getByTestId('publish-receipt-url').innerText(), LIVE);
  assert.deepEqual((await fake()).deployedTo, ['fedcba9876543210fedcba9876543210/harbour-lane']);
  assert.equal((await hosting('hostingBinding')).binding.receipt?.url, LIVE, 'the receipt is kept with the target');
  const mark1 = await desktopCursor(app);
  await outcome.getByRole('button', { name: 'Open live site' }).click();
  await eventually(async () => assert.deepEqual((await desktopIntents(app, mark1)).filter((x) => x.kind === 'open-external').map((x) => x.target), [LIVE]));

  step('disconnecting forgets the token, keeps Cloudflare shown, and the project keeps its target for later');
  await panel.getByRole('button', { name: 'Disconnect' }).click();
  await eventually(async () => assert.equal(await panel.getByTestId('cloudflare-connection').innerText(), 'Not connected.'));
  assert.equal(await dialog.getByTestId('publish-host').getAttribute('data-host'), 'cloudflare');
  assert.equal((await hosting('hostingStatus')).connections.find((c) => c.provider === 'cloudflare').connected, false, 'the token is forgotten');
  assert.equal(await panel.getByLabel('API token', { exact: true }).count(), 1, 'a token can be connected again');
  await eventually(async () => assert.match(await target.innerText(), /Connect Cloudflare below to publish to this site\./));
  assert.equal(await target.getByRole('button', { name: 'Publish' }).getAttribute('aria-disabled'), 'true');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('\nPublish to Cloudflare e2e passed');
} finally {
  await app.close().catch(() => {});
  cleanup();
}
