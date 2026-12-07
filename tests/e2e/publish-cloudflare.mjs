// Cloudflare in the Publish dialog's Publish to web tab (#2499): its brand mark, connecting an API token, choosing the
// account and a Pages project or making one, publishing through the shared banner to a live .pages.dev address, and
// disconnecting. Then a full site (#2530): the card lists the account's Workers, says which permission a token without
// Workers needs, picks one and makes another named as the Pages project is, publishes the full site, built with
// Cloudflare's own adapter, to a live .workers.dev address, and switching between Static site and Site with server keeps the
// Pages project and the Worker bound apart. A fake Cloudflare stands in for the provider
// (src/main/hosting/test-hook.ts), so the token kept, the build, its checks and the receipt are the app's own.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  MOD,
  createProject,
  setDeveloperMode,
  desktopCursor,
  desktopIntents,
  eventually,
  launch,
  scratch,
  step,
  withTimeout,
  choosePublishDestination,
  chooseExistingSite,
  openExistingSites,
  openPublishDestinations
} from './harness.mjs';

const { WORK, cleanup } = scratch('publish-cloudflare');
const { app, win, errors } = await launch(WORK);
const TOKEN = 'cloudflare-e2e-token-0123456789';
const LIVE = 'https://harbour-lane-web.pages.dev/';
const WORKER_LIVE = 'https://harbour-lane.agency-team.workers.dev/';
const HARBOUR = '0123456789abcdef0123456789abcdef';
const AGENCY = 'fedcba9876543210fedcba9876543210';

const hosting = (method, ...args) => win.evaluate(([m, a]) => window.builder.project[m](...a), [method, args]);
const fake = () => app.evaluate(() => ({ ...globalThis.__fakeCloudflare, release: undefined }));

try {
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });

  step('a fake Cloudflare stands in for the provider, with two accounts and a Pages project in each');
  await app.evaluate(
    (_electron, { token }) => {
      const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
      if (!hook) throw new Error('an automated run has the hosting test hook');
      const host = (globalThis.__fakeCloudflare = {
        held: false,
        deploys: 0,
        files: 0,
        release: null,
        tokens: [],
        made: [],
        deployedTo: [],
        servers: [],
        live: {}
      });
      // The token may use Pages in both accounts, and Workers in the agency's alone.
      const accounts = [
        { id: '0123456789abcdef0123456789abcdef', name: 'Harbour Lane', denied: ['worker'] },
        { id: 'fedcba9876543210fedcba9876543210', name: 'Agency' }
      ];
      const sites = [
        { id: 'harbour-lane', name: 'harbour-lane', accountId: accounts[0].id, kind: 'pages', url: 'https://harbour-lane.pages.dev/' },
        { id: 'agency-site', name: 'agency-site', accountId: accounts[1].id, kind: 'pages', url: 'https://agency-site.pages.dev/' },
        // A Worker has no address until a site is first published to it.
        { id: 'agency-api', name: 'agency-api', accountId: accounts[1].id, kind: 'worker', url: null }
      ];
      const check = (t) => {
        host.tokens.push(t === token);
        if (t !== token) throw new hook.HostingError('auth-rejected', 'Cloudflare refused the API token.');
      };
      hook.use('cloudflare', {
        // A static site in a Pages project, a full site in a Worker (#2529).
        capabilities: {
          targets: { pages: { modes: ['static'], env: false, domains: false }, worker: { modes: ['full'], env: false, domains: false } }
        },
        verifyToken: async (t) => (check(t), { accounts: accounts.map(({ id, name }) => ({ id, name })) }),
        listSites: async (t) => (check(t), { accounts, sites }),
        // By kind: a Pages project and a Worker may share a name. A Worker has no address until it is first published.
        readProductionUrl: async (_t, { accountId, siteId, kind }) =>
          kind === 'worker'
            ? host.servers?.length
              ? 'https://harbour-lane.agency-team.workers.dev/'
              : null
            : sites.find((s) => s.accountId === accountId && s.id === siteId && s.kind === kind).url,
        createSite: async (t, { accountId, name, kind }) => {
          check(t);
          // A Pages project and a Worker may share a name: each is its own kind of target.
          if (sites.some((s) => s.accountId === accountId && s.name === name && s.kind === kind))
            throw new hook.HostingError(
              'invalid',
              `This Cloudflare account already has a Pages project named ${name}. Choose it from the list, or give the new project another name.`
            );
          // Cloudflare gives a project whose subdomain is taken an address of its own; a Worker has none yet.
          const site = { id: name, name, accountId, kind, url: kind === 'worker' ? null : `https://${name}-web.pages.dev/` };
          sites.push(site);
          host.made.push(`${accountId}/${name}`);
          return site;
        },
        // What each Pages project and Worker serves: nothing until a publish, then the last one (#2656).
        liveDeployment: async (_t, { accountId, kind, siteId }) => host.live[`${accountId}/${kind}/${siteId}`] ?? null,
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
          host.live[`${accountId}/pages/${siteId}`] = { deployId: `cf-dep-${host.deploys}`, deployedAt: new Date().toISOString(), url };
          return { deployId: `cf-dep-${host.deploys}`, url };
        },
        // A full site: the build of Cloudflare's own SvelteKit adapter, its Worker code among it, live on workers.dev.
        deployServer: async (t, { accountId, siteId, kind, artifact }) => {
          check(t);
          host.servers.push({
            to: `${accountId}/${kind}/${siteId}`,
            provider: artifact.provider,
            entries: artifact.server.entries.length,
            assets: artifact.assets.files.length
          });
          const url = `https://${siteId}.agency-team.workers.dev/`;
          host.live[`${accountId}/${kind}/${siteId}`] = {
            deployId: `cf-wrk-${host.servers.length}`,
            deployedAt: new Date().toISOString(),
            url
          };
          return { deployId: `cf-wrk-${host.servers.length}`, url };
        }
      });
    },
    { token: TOKEN }
  );
  assert.equal((await hosting('hostingBinding', 'static')).binding, null, 'the project publishes nowhere yet');
  assert.equal((await hosting('hostingBinding', 'full')).binding, null);

  step('Cloudflare shows its brand mark, named, and asks for a token with the permission it needs');
  await win.locator('.toolbar').getByRole('button', { name: 'Publish', exact: true }).click();
  const dialog = win.getByRole('dialog', { name: 'Publish your website' });
  await dialog.waitFor();
  await choosePublishDestination(dialog, 'Cloudflare');
  const panel = dialog.getByTestId('host-panel-cloudflare');
  await panel.waitFor();
  const destination = dialog.getByTestId('publish-destination').getByRole('combobox', { name: /Cloudflare/ });
  const mark = destination.locator('svg[data-host-mark="cloudflare"]');
  assert.equal(await mark.getAttribute('viewBox'), '0 0 24 24');
  assert.equal(
    await mark.evaluate((el) => getComputedStyle(el).fill === getComputedStyle(el).color),
    true,
    'the mark is drawn in the text colour'
  );
  await panel.getByText('Which permissions it needs', { exact: true }).click();
  assert.match(await panel.innerText(), /Account › Cloudflare Pages › Edit/);
  assert.match(await panel.innerText(), /Zone › Zone › Read and Zone › DNS › Edit/);
  const mark0 = await desktopCursor(app);
  await panel.getByRole('button', { name: 'Create an API token in Cloudflare' }).click();
  // The token page with every permission publishing needs filled in (#2632).
  await eventually(async () => {
    const opened = (await desktopIntents(app, mark0)).filter((x) => x.kind === 'open-external').map((x) => x.target);
    assert.equal(opened.length, 1);
    const url = new URL(opened[0]);
    assert.equal(`${url.origin}${url.pathname}`, 'https://dash.cloudflare.com/profile/api-tokens');
    assert.deepEqual(
      JSON.parse(url.searchParams.get('permissionGroupKeys')).map((p) => `${p.key}:${p.type}`),
      [
        'account_settings:read',
        'user_details:read',
        'page:edit',
        'workers_scripts:edit',
        'workers_routes:edit',
        'zone:read',
        'dns:edit',
        'dynamic_redirect:edit'
      ]
    );
  });

  step('a token Cloudflare refuses says so, and the one it accepts connects');
  const field = panel.getByLabel('API token', { exact: true });
  await field.fill('not-the-right-token-0123456789');
  await panel.getByRole('button', { name: 'Test and connect' }).click();
  await eventually(async () =>
    assert.match(await panel.getByTestId('cloudflare-problem').innerText(), /Cloudflare refused the API token\./)
  );
  assert.equal(await field.inputValue(), '', 'the refused token is not kept in the field');
  await field.fill(TOKEN);
  await panel.getByRole('button', { name: 'Test and connect' }).click();
  await eventually(async () => assert.equal(await panel.getByTestId('cloudflare-connection').innerText(), 'Connected to 2 accounts'));
  assert.equal((await hosting('hostingStatus')).connections.find((c) => c.provider === 'cloudflare').connected, true, 'the token is kept');

  step('the second account is picked, and a new Pages project made and chosen there');
  const projects = panel.getByTestId('cloudflare-projects');
  await openExistingSites(projects);
  await eventually(async () => assert.match(await projects.innerText(), /harbour-lane/));
  await panel.getByLabel('Account').selectOption({ label: 'Agency' });
  await openExistingSites(projects);
  await eventually(async () => assert.match(await projects.innerText(), /agency-site/));
  await panel.getByRole('textbox', { name: 'Your website’s address', exact: true }).fill('Agency Site');
  await panel.getByRole('button', { name: 'Create site' }).click();
  await eventually(async () =>
    assert.match(await panel.getByTestId('cloudflare-problem').innerText(), /already has a Pages project named agency-site/)
  );
  await panel.getByRole('textbox', { name: 'Your website’s address', exact: true }).fill('Harbour Lane');
  assert.match(await panel.getByTestId('cloudflare-slug').innerText(), /harbour-lane/);
  await panel.getByRole('button', { name: 'Create site' }).click();

  const target = dialog.getByTestId('publish-target');
  await eventually(async () => assert.match(await target.innerText(), /Publishes to harbour-lane on Cloudflare \(Agency\)/));
  assert.deepEqual(
    (await fake()).made,
    ['fedcba9876543210fedcba9876543210/harbour-lane'],
    'made in the account picked, not the one with the same name'
  );
  const bound = (await hosting('hostingBinding', 'static')).binding;
  assert.deepEqual(
    [bound.provider, bound.accountId, bound.kind, bound.siteId, bound.mode],
    ['cloudflare', 'fedcba9876543210fedcba9876543210', 'pages', 'harbour-lane', 'static']
  );

  step('a publish shows its upload in the shared banner, and goes live at its .pages.dev address');
  await target.getByRole('button', { name: /^Publish(?: again)?$/ }).click();
  await withTimeout(
    eventually(async () => assert.equal((await fake()).held, true, 'the upload reached the host'), 300000, 500),
    310000,
    'The publish'
  );
  const banner = dialog.locator('.export-progress');
  const files = (await fake()).files;
  assert.ok(files > 0, 'the built website has files');
  // The heading and the count together, in the target card: the main process says 0 sent before the host says the first.
  await eventually(async () => {
    const said = await dialog.getByTestId('publish-target-progress').innerText();
    assert.match(said, /Uploading files…/);
    assert.match(said, new RegExp(`(^|\\D)1 of ${files} files sent`));
  });
  assert.equal(await panel.isVisible(), false, 'destination settings are out of the way while it publishes');
  await app.evaluate(() => globalThis.__fakeCloudflare.release());
  const outcome = dialog.getByTestId('publish-outcome');
  await eventually(async () => assert.equal(await outcome.getAttribute('data-outcome'), 'live'), 60000);
  assert.match(await outcome.innerText(), /Your website is live on Cloudflare \(Agency\)\./);
  // The new site had no Public URL: set to the target's address before it was built (#2641).
  assert.equal((await win.evaluate(() => window.builder.project.snapshot())).state.site.baseUrl, LIVE.replace(/\/$/, ''));
  assert.equal(await outcome.getByTestId('publish-receipt-url').innerText(), LIVE);
  assert.deepEqual((await fake()).deployedTo, ['fedcba9876543210fedcba9876543210/harbour-lane']);
  assert.equal((await hosting('hostingBinding', 'static')).binding.receipt?.url, LIVE, 'the receipt is kept with the target');
  const mark1 = await desktopCursor(app);
  await outcome.getByRole('button', { name: 'Open live site' }).click();
  await eventually(async () =>
    assert.deepEqual(
      (await desktopIntents(app, mark1)).filter((x) => x.kind === 'open-external').map((x) => x.target),
      [LIVE]
    )
  );

  step(
    'Site with server, chosen in Developer mode (#2798): the card turns to Workers, and an account whose token may not use them says which permission to add'
  );
  await win.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await setDeveloperMode(win, true);
  // With a site chosen the toolbar's main action is Publish changes (#2650): ⌘E opens the dialog.
  await win.keyboard.press(`${MOD}+e`);
  await dialog.waitFor();
  const mode = dialog.getByTestId('publish-mode');
  const radio = (name) => mode.getByRole('radio', { name });
  const siteSettings = async () => (await win.evaluate(() => window.builder.project.snapshot())).state.site.deployTarget ?? 'static';
  await eventually(async () =>
    assert.equal(await radio('Site with server').getAttribute('aria-disabled'), null, 'Cloudflare takes a site with a server')
  );
  await radio('Site with server').click();
  await eventually(async () => assert.equal(await siteSettings(), 'node', 'the site is set to run as a server'));
  await eventually(async () => assert.match(await panel.innerText(), /Cloudflare Workers/));
  // The static site's Pages project is kept, and named: never the full site's target.
  await eventually(async () =>
    assert.match(
      await dialog.getByTestId('publish-other-target').innerText(),
      /Your static site publishes to harbour-lane on Cloudflare, kept for when you publish it that way\. Choose a worker below to publish it with a server/
    )
  );
  assert.equal(await target.count(), 0, 'the full site has no target yet');
  await panel.getByLabel('Account').selectOption({ label: 'Harbour Lane' });
  const permission = panel.getByTestId('cloudflare-permission');
  await eventually(async () =>
    assert.match(
      await permission.innerText(),
      /This API token can’t publish Workers in Harbour Lane\. In Cloudflare, edit it to add the Account › Workers Scripts › Edit permission for this account, then select Check again\./
    )
  );
  assert.equal(
    await panel.getByRole('textbox', { name: 'Your website’s address', exact: true }).count(),
    0,
    'no Worker is offered to be made where the token may not'
  );
  const mark2 = await desktopCursor(app);
  await permission.getByRole('button', { name: 'Open API Tokens in Cloudflare' }).click();
  await eventually(async () =>
    assert.deepEqual(
      (await desktopIntents(app, mark2)).filter((x) => x.kind === 'open-external').map((x) => x.target),
      ['https://dash.cloudflare.com/profile/api-tokens']
    )
  );

  step('the agency’s Workers are listed: one is picked, then a Worker named as the Pages project is made and chosen in its place');
  await panel.getByLabel('Account').selectOption({ label: 'Agency' });
  await openExistingSites(projects);
  await eventually(async () => assert.match(await projects.innerText(), /agency-api/));
  assert.doesNotMatch(await projects.innerText(), /agency-site/, 'Pages projects are not offered for a full site');
  await chooseExistingSite(projects, 'agency-api');
  await eventually(async () => assert.match(await target.innerText(), /Publishes to agency-api on Cloudflare \(Agency\)/));
  assert.match(await target.innerText(), /Ready\. Nothing is live until you publish\./);
  await openPublishDestinations(dialog);
  await panel.getByRole('textbox', { name: 'Your website’s address', exact: true }).fill('Harbour Lane');
  assert.match(await panel.getByTestId('cloudflare-slug').innerText(), /harbour-lane\.<your-subdomain>\.workers\.dev/);
  await panel.getByRole('button', { name: 'Create site' }).click();
  assert.deepEqual(
    (await fake()).made,
    [`${AGENCY}/harbour-lane`, `${AGENCY}/harbour-lane`],
    'a Worker made beside the Pages project of the same name'
  );

  await eventually(async () => assert.match(await target.innerText(), /Publishes to harbour-lane on Cloudflare \(Agency\)/));
  const workerBound = (await hosting('hostingBinding', 'full')).binding;
  assert.deepEqual(
    [workerBound.provider, workerBound.accountId, workerBound.kind, workerBound.siteId, workerBound.mode],
    ['cloudflare', AGENCY, 'worker', 'harbour-lane', 'full']
  );
  const pagesBound = (await hosting('hostingBinding', 'static')).binding;
  assert.deepEqual(
    [pagesBound.id, pagesBound.kind, pagesBound.siteId, pagesBound.receipt?.url],
    [bound.id, 'pages', 'harbour-lane', LIVE],
    'the Pages project is still the static site’s target, with its receipt'
  );

  step('the full site goes to the Worker, built with Cloudflare’s adapter and checked there, to a live .workers.dev address');
  await app.evaluate(() =>
    globalThis[Symbol.for('siteorigin.hostingTestHook')].smokeFetch(async (url) => {
      (globalThis.__fakeCloudflare.asked ??= []).push(String(url));
      if (new URL(url).pathname === '/')
        return new Response('<!doctype html><title>Harbour Lane</title>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' }
        });
      return new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } });
    })
  );
  await eventually(async () =>
    assert.equal(
      await target.getByRole('button', { name: /^Publish(?: again)?$/ }).getAttribute('aria-disabled'),
      null,
      'Publish is offered'
    )
  );
  await target.getByRole('button', { name: /^Publish(?: again)?$/ }).click();
  await eventually(
    async () =>
      assert.equal(
        await outcome.getAttribute('data-outcome'),
        'live',
        `the full site went live: ${await outcome.innerText().catch(() => '')}`
      ),
    600000,
    500
  );
  assert.equal(await outcome.getByTestId('publish-receipt-url').innerText(), WORKER_LIVE);
  const servers = (await fake()).servers;
  assert.equal(servers.length, 1, 'one full site went to Cloudflare');
  assert.equal(servers[0].to, `${AGENCY}/worker/harbour-lane`, 'to the Worker, never the Pages project of the same name');
  assert.equal(servers[0].provider, 'cloudflare', 'built with Cloudflare’s adapter');
  assert.ok(servers[0].entries > 0 && servers[0].assets > 0, 'its Worker code and assets went');
  assert.deepEqual((await fake()).deployedTo, [`${AGENCY}/harbour-lane`], 'nothing more went to the Pages project');
  const workerReceipt = (await hosting('hostingBinding', 'full')).binding.receipt;
  assert.equal(workerReceipt?.url, WORKER_LIVE, 'the receipt is kept with the Worker');
  assert.equal(workerReceipt.kind, 'worker');
  assert.equal(workerReceipt.smoke?.status, 'passed', `checked at the host: ${JSON.stringify(workerReceipt.smoke)}`);
  await eventually(async () => assert.match(await target.innerText(), /Last published today at/));
  await app.evaluate(() => globalThis[Symbol.for('siteorigin.hostingTestHook')].smokeFetch(null));

  step('switching to Static site and back keeps the Pages project and the Worker, each with its own last publish');
  await radio('Static site').click();
  await eventually(async () => assert.equal(await siteSettings(), 'static'));
  await eventually(async () => assert.match(await target.innerText(), /Publishes to harbour-lane on Cloudflare \(Agency\)/));
  await eventually(async () =>
    assert.equal(await target.getByTestId('publish-receipt-url').innerText(), LIVE, 'the Pages project’s own live address')
  );
  assert.equal(await outcome.count(), 0, 'the full site’s result is not said for the static site');
  await openPublishDestinations(dialog);
  await openExistingSites(projects);
  await projects
    .getByRole('listitem')
    .filter({ hasText: 'harbour-lane-web.pages.dev' })
    .getByText('Publishing here', { exact: true })
    .waitFor();
  assert.equal((await hosting('hostingBinding', 'static')).binding.id, bound.id);
  await radio('Site with server').click();
  await eventually(async () => assert.equal(await siteSettings(), 'node'));
  await eventually(async () => assert.match(await panel.innerText(), /Cloudflare Workers/));
  await eventually(async () => assert.match(await target.innerText(), /Publishes to harbour-lane on Cloudflare \(Agency\)/));
  await eventually(async () => assert.ok((await dialog.innerText()).includes(WORKER_LIVE), 'the Worker’s own live address'));
  assert.equal((await hosting('hostingBinding', 'full')).binding.id, workerBound.id, 'the Worker is still the full site’s target');
  assert.equal((await hosting('hostingBinding', 'full')).binding.receipt?.url, WORKER_LIVE);
  await radio('Static site').click();
  await eventually(async () => assert.equal(await siteSettings(), 'static'));
  await eventually(async () => assert.match(await target.innerText(), /Publishes to harbour-lane on Cloudflare \(Agency\)/));

  step('disconnecting forgets the token, keeps Cloudflare shown, and the project keeps its target for later');
  await openPublishDestinations(dialog);
  await panel.getByRole('button', { name: 'Disconnect' }).click();
  // Asked first (#3080).
  await win
    .getByRole('dialog', { name: /^(Disconnect|Sign out of) / })
    .getByRole('button', { name: 'Disconnect', exact: true })
    .click();
  await eventually(async () => assert.equal(await panel.getByTestId('cloudflare-connection').innerText(), 'Not connected'));
  assert.equal(await dialog.getByTestId('publish-host').getAttribute('data-host'), 'cloudflare');
  assert.equal(
    (await hosting('hostingStatus')).connections.find((c) => c.provider === 'cloudflare').connected,
    false,
    'the token is forgotten'
  );
  assert.equal(await panel.getByLabel('API token', { exact: true }).count(), 1, 'a token can be connected again');
  await eventually(async () => assert.match(await target.innerText(), /Connect Cloudflare below to publish to this site\./));
  assert.equal(await target.getByRole('button', { name: /^Publish(?: again| changes)?$/ }).getAttribute('aria-disabled'), 'true');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('\nPublish to Cloudflare e2e passed');
} finally {
  await app.close().catch(() => {});
  cleanup();
}
