// Vercel on Publish to web (#2501), driven through the dialog: connect an access token, pick a team and one of its
// projects or make one, publish with its progress to a live .vercel.app receipt, and disconnect. A fake Vercel stands
// in for the provider (src/main/hosting/test-hook.ts); the token kept, the build, its checks and the receipt are the
// app's own, and nothing reaches the network.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  createProject,
  desktopCursor,
  desktopIntents,
  eventually,
  launch,
  scratch,
  step,
  withTimeout,
  choosePublishDestination,
  chooseExistingSite,
  openPublishDestinations
} from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('publish-vercel');
const { app, win, errors } = await launch(WORK);
const TOKEN = 'vercel-e2e-token-0123456789';
// Not the address the project's name would give: the receipt says what the host answered.
const LIVE = 'https://harbour-lane-live.vercel.app/';

const hosting = (method, ...args) => win.evaluate(([m, a]) => window.builder.project[m](...a), [method, args]);
const fake = () =>
  app.evaluate(() => ({
    held: globalThis.__fakeVercel.held,
    token: globalThis.__fakeVercel.token,
    created: globalThis.__fakeVercel.created,
    deployedTo: globalThis.__fakeVercel.deployedTo
  }));

try {
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
  await app.evaluate(() => {
    const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
    if (!hook) throw new Error('an automated run has the hosting test hook');
    const host = (globalThis.__fakeVercel = { held: false, token: null, created: [], deployedTo: null, release: null, live: {} });
    const accounts = [
      { id: 'user-1', name: 'ada' },
      { id: 'team_harbour', name: 'Harbour Team' }
    ];
    const sites = [
      { id: 'prj_harbour', name: 'harbour-lane', accountId: 'team_harbour', kind: 'site', url: 'https://harbour-lane.vercel.app/' }
    ];
    hook.use('vercel', {
      capabilities: { targets: { site: { modes: ['static'], env: false, domains: false } } },
      verifyToken: async (token) => {
        host.token = token;
        return { accounts };
      },
      listSites: async () => ({ accounts, sites }),
      // The address the deployment is served at, as the receipt says it.
      readProductionUrl: async () => 'https://harbour-lane-live.vercel.app/',
      createSite: async (_token, { accountId, name }) => {
        if (sites.some((s) => s.accountId === accountId && s.name === name))
          throw new hook.HostingError(
            'invalid',
            `This Vercel team already has a project named ${name}. Choose that project, or another name.`
          );
        const site = { id: `prj_${name}`, name, accountId, kind: 'site', url: `https://${name}.vercel.app/` };
        sites.push(site);
        host.created.push({ accountId, name });
        return site;
      },
      // What each project serves: nothing until a publish, then the last one (#2656).
      liveDeployment: async (_token, { siteId }) => host.live[siteId] ?? null,
      // The upload is held until the test lets it finish.
      deployFiles: async (_token, { siteId, files, onProgress }) => {
        host.deployedTo = siteId;
        onProgress?.(1, files.length);
        await new Promise((resolve) => {
          host.held = true;
          host.release = resolve;
        });
        host.held = false;
        onProgress?.(files.length, files.length);
        host.live[siteId] = { deployId: 'dpl_e2e', deployedAt: new Date().toISOString(), url: 'https://harbour-lane-live.vercel.app/' };
        return { deployId: 'dpl_e2e', url: 'https://harbour-lane-live.vercel.app' };
      }
    });
  });

  step('Publish to web shows Vercel’s card, not connected');
  await win.locator('.toolbar').getByRole('button', { name: 'Publish', exact: true }).click();
  const dialog = win.getByRole('dialog', { name: 'Publish your website' });
  await dialog.waitFor();
  await choosePublishDestination(dialog, 'Vercel');
  const card = dialog.getByTestId('vercel-host');
  await card.waitFor();
  const destination = dialog.getByTestId('publish-destination').getByRole('combobox', { name: /Vercel/ });
  assert.equal(await destination.locator('svg[data-host-mark="vercel"]').count(), 1, 'with its mark');
  assert.match(await card.innerText(), /Not connected/);
  const mark = await desktopCursor(app);
  await card.getByRole('button', { name: 'Create an access token in Vercel' }).click();
  await eventually(async () =>
    assert.deepEqual(
      (await desktopIntents(app, mark)).filter((x) => x.kind === 'open-external').map((x) => x.target),
      ['https://vercel.com/account/tokens']
    )
  );

  const shoot = async (name) => {
    for (const appearance of ['light', 'dark']) {
      await win.evaluate((a) => window.builder.app.setSettings({ appearance: a }), appearance);
      await eventually(async () => assert.equal(await win.evaluate(() => document.documentElement.dataset.appearance), appearance));
      await dialog.screenshot({ path: join(SHOTS, `publish-vercel-${name}-${appearance}.png`) });
    }
  };
  await shoot('connect');

  step('a token connects it, and the account is named');
  await card.getByLabel('Access token', { exact: true }).fill(TOKEN);
  await card.getByLabel('Access token', { exact: true }).press('Enter');
  await eventually(async () => assert.match(await card.innerText(), /Connected as ada/));
  assert.equal((await fake()).token, TOKEN);

  step('a team’s project is picked for the website');
  await card.getByLabel('Account or team').selectOption('team_harbour');
  await chooseExistingSite(card.getByTestId('vercel-projects'), 'harbour-lane');
  const target = dialog.getByTestId('publish-target');
  await eventually(async () => assert.match(await target.innerText(), /Publishes to harbour-lane on Vercel \(ada\)/));

  step('a taken name is said, and a new project is made and chosen');
  await openPublishDestinations(dialog);
  await card.getByRole('textbox', { name: 'Your website’s address', exact: true }).fill('harbour-lane');
  await card.getByRole('button', { name: 'Create site' }).click();
  await eventually(async () => assert.match(await card.getByRole('alert').innerText(), /already has a project named harbour-lane/));
  await card.getByRole('textbox', { name: 'Your website’s address', exact: true }).fill('harbour-lane-two');
  await card.getByRole('button', { name: 'Create site' }).click();
  await eventually(async () => assert.match(await target.innerText(), /Publishes to harbour-lane-two on Vercel \(ada\)/));
  assert.deepEqual((await fake()).created, [{ accountId: 'team_harbour', name: 'harbour-lane-two' }]);
  await shoot('projects');

  step('publishing says its progress and ends at a live .vercel.app receipt');
  await target.getByRole('button', { name: /^Publish(?: again)?$/ }).click();
  await withTimeout(
    eventually(async () => assert.equal((await fake()).held, true), 300000, 500),
    310000,
    'The publish'
  );
  await eventually(async () =>
    assert.match(await dialog.getByTestId('publish-target-progress').innerText(), /Uploading files…[\s\S]*1 of \d+ files sent/)
  );
  assert.equal(await card.isVisible(), false, 'destination settings are out of the way while it publishes');
  await app.evaluate(() => globalThis.__fakeVercel.release());
  const outcome = dialog.getByTestId('publish-outcome');
  await eventually(async () => assert.equal(await outcome.getAttribute('data-outcome'), 'live'), 60000);
  assert.match(await outcome.innerText(), /Your website is live on Vercel \(ada\)\./);
  // The new site had no Public URL: set to the target's address before it was built (#2641).
  assert.equal((await win.evaluate(() => window.builder.project.snapshot())).state.site.baseUrl, LIVE.replace(/\/$/, ''));
  assert.equal(await outcome.getByTestId('publish-receipt-url').innerText(), LIVE);
  assert.equal((await fake()).deployedTo, 'prj_harbour-lane-two');
  assert.equal(await outcome.getByRole('button', { name: 'Open live site' }).count(), 1);
  assert.equal(await outcome.getByTestId('publish-receipt').getByRole('button', { name: 'Copy address' }).count(), 1);
  await eventually(async () => assert.match(await target.innerText(), /Last published (today at|on) .+\./));
  assert.equal((await hosting('hostingBinding')).binding.receipt.deployId, 'dpl_e2e');
  await shoot('published');

  step('disconnecting forgets the token and keeps the project and its last publish');
  await openPublishDestinations(dialog);
  await card.getByRole('button', { name: 'Disconnect' }).click();
  // Asked first (#3080).
  await win
    .getByRole('dialog', { name: /^(Disconnect|Sign out of) / })
    .getByRole('button', { name: 'Disconnect', exact: true })
    .click();
  await eventually(async () => assert.match(await card.innerText(), /Not connected/));
  await eventually(async () => assert.match(await target.innerText(), /Connect Vercel below to publish to this site\./));
  assert.equal(await target.getByRole('button', { name: /^Publish(?: again)?$/ }).getAttribute('aria-disabled'), 'true');
  const status = await hosting('hostingStatus');
  assert.equal(status.connections.find((c) => c.provider === 'vercel').connected, false);
  assert.equal((await hosting('hostingBinding')).binding.receipt.url, LIVE);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('\nVercel publish e2e passed');
} finally {
  await app.close().catch(() => {});
  cleanup();
}
