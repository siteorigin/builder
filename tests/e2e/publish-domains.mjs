// The author's own domain on Publish to web (#2645), headless, with a fake Netlify the test stands in for the provider
// (src/main/hosting/test-hook.ts). A bare domain the host serves only once it manages its DNS offers its two ways on
// (www with forwarding, or moving the DNS with the email records checked first), and never changes nameservers. www is
// added at the host through the real controller, its CNAME record shown to copy, and the section follows it from
// waiting for DNS (checked again on its own) through securing HTTPS (Check now) to live. Live, it is offered as the
// Public URL, asked first: once confirmed, the website is published again, built with the new address, kept through an
// upload the host refuses (#6871).
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MOD, createProject, eventually, launch, scratch, step, withTimeout } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('publish-domains');
const { app, win, errors } = await launch(WORK);
const TOKEN = 'netlify-e2e-token-0123456789';
const APEX = 'harbourlane.studio';
const WWW = `www.${APEX}`;

const hosting = (method, ...args) => win.evaluate(([m, a]) => window.builder.project[m](...a), [method, args]);
const fake = () =>
  app.evaluate(() => ({
    calls: globalThis.__fakeDomains.calls,
    deploys: globalThis.__fakeDomains.deploys,
    html: globalThis.__fakeDomains.html,
    domains: [...globalThis.__fakeDomains.domains.values()]
  }));

try {
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });

  step('a fake Netlify that takes domains stands in for the provider');
  await app.evaluate(() => {
    const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
    if (!hook) throw new Error('an automated run has the hosting test hook');
    // Who runs the domain's DNS, as its nameservers would say (#3330).
    hook.dnsManager(async (names) => ({
      zone: names[0].replace(/^www\./, ''),
      companies: [{ name: 'Namecheap', help: 'https://www.namecheap.com/support/' }],
      nameservers: []
    }));
    const account = { id: 'acc-1', name: 'Harbour Lane' };
    const sites = [{ id: 'site-1', name: 'harbour-lane', accountId: 'acc-1', kind: 'site', url: 'https://harbour-lane.netlify.app/' }];
    // The domains the host has for the one site, as it reports them: a bare domain waits until its DNS is at the host.
    const host = (globalThis.__fakeDomains = { domains: new Map(), calls: [], deploys: 0, html: '', live: null });
    // A static site on Netlify has its page asked for as a visitor would (#2815): each address the fake serves answers with a page.
    hook.smokeFetch(
      async (url) => (
        (host.asked ??= []).push(String(url)),
        new URL(url).pathname === '/'
          ? new Response('<!doctype html><title>Harbour Lane</title>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' }
            })
          : new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } })
      )
    );
    const copy = (d) => structuredClone(d);
    host.progress = (name, status) => Object.assign(host.domains.get(name), { status, records: [], needsManagedDns: false });
    hook.use('netlify', {
      capabilities: { targets: { site: { modes: ['static', 'full'], env: false, domains: true } } },
      verifyToken: async () => ({ accounts: [account], user: 'Sam Example' }),
      listSites: async () => ({ accounts: [account], sites, user: 'Sam Example' }),
      createSite: async () => sites[0],
      // Its custom domain once that is live (#2640), else its own address.
      readProductionUrl: async () => {
        const live = [...host.domains.values()].find((d) => d.status === 'live');
        return live ? `https://${live.name}/` : sites[0].url;
      },
      liveDeployment: async () => host.live,
      deployFiles: async (_token, { files, onProgress }) => {
        if (host.refuse) throw new hook.HostingError('failed', 'Netlify refused the upload.');
        const index = files.find((f) => f.path === 'index.html');
        host.html = index ? (await index.read()).toString('utf8') : '';
        onProgress?.(files.length, files.length);
        host.deploys++;
        host.live = { deployId: `dep-${host.deploys}`, deployedAt: new Date().toISOString(), url: sites[0].url };
        return { deployId: `dep-${host.deploys}`, url: sites[0].url };
      },
      addDomain: async (_token, _target, name) => {
        host.calls.push(['add', name]);
        if (!host.domains.has(name)) {
          const apex = name.split('.').length === 2;
          host.domains.set(name, {
            name,
            status: 'waiting-dns',
            records: apex ? [] : [{ type: 'CNAME', name, value: 'harbour-lane.netlify.app' }],
            needsManagedDns: apex
          });
        }
        return copy(host.domains.get(name));
      },
      listDomains: async () => (host.calls.push(['list']), [...host.domains.values()].map(copy)),
      getDomain: async (_token, _target, name) => {
        host.calls.push(['get', name]);
        const d = host.domains.get(name);
        if (!d) throw new hook.HostingError('not-found', `The site has no domain ${name}.`);
        return copy(d);
      },
      removeDomain: async (_token, _target, name) => void (host.calls.push(['remove', name]), host.domains.delete(name))
    });
  });

  step('the project publishes to the fake site, connected and chosen through the controller');
  assert.equal((await hosting('hostingConnect', 'netlify', TOKEN)).ok, true);
  const bound = await hosting('hostingSetBinding', {
    provider: 'netlify',
    accountId: 'acc-1',
    kind: 'site',
    siteId: 'site-1',
    siteName: 'harbour-lane',
    mode: 'static'
  });
  assert.equal(bound.ok, true, `bound: ${JSON.stringify(bound)}`);

  // A project that publishes to a host has Publish changes in the toolbar (#2650): the shortcut opens the dialog.
  await win.keyboard.press(`${MOD}+e`);
  const dialog = win.getByRole('dialog', { name: 'Publish your website' });
  await dialog.waitFor();
  const section = dialog.getByTestId('publish-domains');
  const outcome = dialog.getByTestId('publish-outcome');
  const originalAddress = 'https://harbour-lane.netlify.app';
  const publicUrl = async () => (await win.evaluate(() => window.builder.project.snapshot())).state.site.baseUrl ?? '';
  await dialog.getByTestId('publish-target').getByRole('button', { name: 'Publish', exact: true }).click();
  await eventually(async () => assert.equal(await outcome.getAttribute('data-outcome'), 'live'), 300000);
  assert.equal(await publicUrl(), originalAddress, 'the first publication uses the host’s address');
  const initialDeploys = (await fake()).deploys;
  assert.equal(initialDeploys, 1);
  await eventually(async () => assert.equal(await section.getAttribute('data-supported'), 'true'), 30000);
  await dialog.getByTestId('publish-next-domain').getByRole('button', { name: 'Add a domain' }).click();
  await section.getByRole('textbox', { name: 'Your domain' }).waitFor();
  // The headless window is not focused, so the page's clipboard would refuse; record what the section copies instead.
  await win.evaluate(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => void window.__copied.push(t) } });
  });
  const domain = (name) => section.locator(`[data-testid="publish-domain"][data-domain="${name}"]`);
  const status = (name) => domain(name).getByTestId('publish-domain-status').innerText();
  /** Opens a domain's menu of actions; an item is chosen from it by name. */
  const actions = async (name) => {
    await domain(name).getByTestId('publish-domain-menu').click();
    const menu = win.getByRole('menu', { name: `Actions for ${name}` });
    await menu.waitFor();
    return menu;
  };
  const choose = async (name, item) => (await actions(name)).getByRole('menuitem', { name: item }).click();
  /** Opens a domain's row over what the author has to do for it. */
  const unfold = async (name) => {
    const toggle = domain(name).getByTestId('publish-domain-toggle');
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  };

  step('a bare domain the host serves only on its own DNS offers www or moving the DNS, and changes no nameservers');
  await section.getByRole('textbox', { name: 'Your domain' }).fill(APEX);
  await section.getByRole('button', { name: 'Add domain' }).click();
  const choices = domain(APEX).getByTestId('publish-domain-managed');
  await choices.waitFor({ timeout: 30000 });
  assert.equal(await status(APEX), 'Choose setup');
  assert.match(await choices.innerText(), /never changes your nameservers/);
  await choices.getByRole('radio', { name: 'Move DNS to Netlify' }).click();
  assert.match(await choices.getByTestId('publish-domain-email-warning').innerText(), /MX, SPF, DKIM and DMARC/);
  assert.equal(await choices.getByRole('button', { name: 'Open Netlify dashboard' }).count(), 1);
  await choices.getByRole('radio', { name: 'Use www instead' }).click();
  assert.match(
    await choices.getByTestId('publish-domain-choice-www').innerText(),
    new RegExp(`forwarding from ${APEX.replace('.', '\\.')} to https://${WWW.replace(/\./g, '\\.')}`)
  );

  step('www is added at the host, its CNAME record shown to copy');
  await choices.getByRole('button', { name: `Add ${WWW}` }).click();
  await eventually(async () => assert.equal(await status(WWW), 'Record needed'), 30000);
  assert.deepEqual(
    (await fake()).calls.filter((c) => c[0] === 'add'),
    [
      ['add', APEX],
      ['add', WWW]
    ]
  );
  assert.equal(await status(APEX), 'Not used');
  await unfold(APEX);
  assert.match(await domain(APEX).getByTestId('publish-domain-text').innerText(), new RegExp(`Forward ${APEX.replace('.', '\\.')}`));
  const records = domain(WWW).getByTestId('publish-domain-records');
  assert.deepEqual(await records.locator('th').allInnerTexts(), ['Type', 'Name/Host', 'Value/Points to']);
  const record = records.getByTestId('publish-domain-record');
  assert.equal(await record.getAttribute('data-type'), 'CNAME');
  assert.equal(await record.getByTestId('publish-domain-record-name').innerText(), WWW);
  assert.equal(await record.getByTestId('publish-domain-record-value').innerText(), 'harbour-lane.netlify.app');
  await record.getByRole('button', { name: 'Copy the value of the CNAME record' }).click();
  await eventually(async () => assert.deepEqual(await win.evaluate(() => window.__copied), ['harbour-lane.netlify.app']));
  assert.match(await domain(WWW).getByTestId('publish-domain-text').innerText(), /up to 48 hours/);
  await eventually(async () =>
    assert.match(
      await domain(WWW).getByTestId('publish-domain-text').innerText(),
      new RegExp(`^Add this record at Namecheap, where ${APEX.replace('.', '\\.')}’s DNS is managed\\.`)
    )
  );
  assert.equal(await domain(WWW).getByRole('button', { name: 'Namecheap DNS help' }).count(), 1);
  assert.match(await section.getByTestId('publish-domains-auto').innerText(), /^Checks automatically, last checked /);

  step('Check now says when it checked and that nothing changed');
  const line = section.getByTestId('publish-domains-line');
  const beforeManual = Number(await line.getAttribute('data-check'));
  await choose(WWW, 'Check now');
  await eventually(
    async () => {
      assert.ok(Number(await line.getAttribute('data-check')) > beforeManual, 'Check now recorded a new check');
      assert.equal(await section.getByTestId('publish-domains-found').innerText(), 'Nothing new.');
      assert.match(
        await section.getByTestId('publish-domains-announce').innerText(),
        new RegExp(`${WWW.replace(/\./g, '\\.')}: Checked at .+: Netlify hasn’t seen the record yet\\.`)
      );
    },
    4000,
    100
  );

  step('waiting, the section checks again on its own, and Check now asks at once');
  await app.evaluate((_electron, name) => globalThis.__fakeDomains.progress(name, 'issuing-certificate'), WWW);
  // The first check of its own comes within ten seconds.
  await eventually(async () => assert.equal(await status(WWW), 'Securing HTTPS'), 20000, 250);
  await app.evaluate((_electron, name) => globalThis.__fakeDomains.progress(name, 'live'), WWW);
  // The next check of its own is ten seconds after the one that saw it move on: Check now answers well before.
  const asked = (await fake()).calls.length;
  await section.getByTestId('publish-domains-check').click();
  await eventually(async () => assert.equal(await status(WWW), 'Live'), 4000, 100);
  assert.ok((await fake()).calls.length > asked, 'Check now asked the host');
  assert.match(await (await actions(WWW)).innerText(), new RegExp(`Your website is live at https://${WWW.replace(/\./g, '\\.')}\\.`));
  await win.keyboard.press('Escape');

  step('live, it is offered as the website address, asked first, then the website is published with it');
  const offer = section.getByTestId('publish-domain-cue');
  await offer.getByRole('button', { name: 'Use as website address and publish' }).click();
  const question = win.getByRole('dialog', { name: 'Make this the Public URL and publish?' });
  await question.waitFor();
  await question.getByRole('button', { name: 'Not now' }).click();
  await question.waitFor({ state: 'hidden' });
  assert.equal(await publicUrl(), originalAddress, 'the host’s address is kept until the author says so');
  assert.equal((await fake()).deploys, initialDeploys, 'dismissing the prompt makes no deployment');
  await offer.getByRole('button', { name: 'Use as website address and publish' }).click();
  await question.waitFor();
  await app.evaluate(() => void (globalThis.__fakeDomains.refuse = true));
  await question.getByRole('button', { name: 'Use it and publish' }).click();

  step('its upload refused, the domain stays the address, still to be published, and no earlier one is offered (#6871)');
  await eventually(async () => assert.equal(await outcome.getAttribute('data-outcome'), 'failed'), 300000);
  assert.equal(await publicUrl(), `https://${WWW}`, 'the address chosen is kept');
  await eventually(async () =>
    assert.match(
      await dialog.getByTestId('publish-url-set').innerText(),
      /Search and sharing links use it once the website’s files are published/
    )
  );
  assert.equal(await dialog.getByTestId('publish-url-mismatch').count(), 0, 'the earlier address is not offered in its place');
  await dialog.getByTestId('publish-url-set').scrollIntoViewIfNeeded();
  await win.screenshot({ path: join(SHOTS, 'publish-domains-refused.png') });
  await app.evaluate(() => void (globalThis.__fakeDomains.refuse = false));
  await dialog
    .getByTestId('publish-target')
    .getByRole('button', { name: /^Publish/ })
    .first()
    .click();
  await eventually(async () => assert.equal((await fake()).deploys, initialDeploys + 1), 300000);
  await withTimeout(
    eventually(async () => assert.equal(await outcome.getAttribute('data-outcome'), 'live'), 300000, 500),
    310000,
    'The publish with the new Public URL'
  );
  assert.equal(await publicUrl(), `https://${WWW}`, 'the Public URL is the live domain');
  const { deploys, html } = await fake();
  assert.equal(deploys, initialDeploys + 1, 'published once with the new address');
  assert.match(
    html,
    new RegExp(
      `<link[^>]+rel="canonical"[^>]+href="https://${WWW.replace(/\./g, '\\.')}/?"|<link[^>]+href="https://${WWW.replace(/\./g, '\\.')}/?"[^>]+rel="canonical"`
    ),
    'the home page’s canonical link is the new address'
  );
  await eventually(async () => assert.equal(await status(WWW), 'Live, website address'));
  assert.deepEqual(
    (await fake()).calls.filter((c) => c[0] === 'remove'),
    [],
    'nothing was taken off the host'
  );

  step('a domain can be removed from the dialog after confirmation');
  await choose(APEX, 'Remove…');
  const removeConfirm = win.getByRole('dialog', { name: `Remove ${APEX}?` });
  await removeConfirm.waitFor();
  assert.match(await removeConfirm.innerText(), /harbour-lane/);
  await removeConfirm.getByRole('button', { name: 'Cancel' }).click();
  await removeConfirm.waitFor({ state: 'hidden' });
  assert.equal(await domain(APEX).count(), 1, 'cancelling leaves the domain attached');
  assert.deepEqual(
    (await fake()).calls.filter((c) => c[0] === 'remove'),
    [],
    'cancelling sends no remove to the host'
  );
  await choose(APEX, 'Remove…');
  await removeConfirm.waitFor();
  await removeConfirm.getByRole('button', { name: 'Remove domain' }).click();
  await eventually(async () => assert.equal(await domain(APEX).count(), 0), 10000, 100);
  assert.deepEqual(
    (await fake()).calls.filter((c) => c[0] === 'remove'),
    [['remove', APEX]]
  );

  // Removing the live Public URL domain warns about visitor access and Public URL, leaves the saved Public URL alone, and refreshes the live address to the host fallback.
  await choose(WWW, 'Remove…');
  const liveRemoveConfirm = win.getByRole('dialog', { name: `Remove ${WWW}?` });
  await liveRemoveConfirm.waitFor();
  const liveConfirmText = await liveRemoveConfirm.innerText();
  assert.match(liveConfirmText, /harbour-lane/);
  assert.match(liveConfirmText, /stop reaching this site/);
  assert.match(liveConfirmText, /set as the website’s Public URL/);
  await liveRemoveConfirm.getByRole('button', { name: 'Remove domain' }).click();
  await eventually(async () => assert.equal(await domain(WWW).count(), 0), 10000, 100);
  assert.deepEqual(
    (await fake()).calls.filter((c) => c[0] === 'remove'),
    [
      ['remove', APEX],
      ['remove', WWW]
    ]
  );
  assert.equal(await publicUrl(), `https://${WWW}`, 'removing a domain does not overwrite the saved Public URL');
  await eventually(
    async () => assert.match(await dialog.getByTestId('publish-url-mismatch').innerText(), /harbour-lane\.netlify\.app/),
    10000,
    100
  );

  assert.deepEqual(errors, [], 'no page errors');
  console.log('\npublish-domains: ok');
} finally {
  await app.close().catch(() => {});
  cleanup();
}
