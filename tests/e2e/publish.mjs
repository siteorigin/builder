// The Publish dialog (#2497): the toolbar's Publish opens it on Publish to web for a static website, with the readiness
// checks above both tabs. Netlify's controls (#2500) connect a token, make a site, choose it and disconnect. A publish to
// the project's site goes through the real controller, build and checks to a fake Netlify the test stands in for the
// provider (src/main/hosting/test-hook.ts), so its stages, Cancel publish (and Escape) and the live address's receipt
// are the app's own. Export files still saves the website as before. Publish to web chooses Static site or Site with server
// in Developer mode (#2525, #2798), the same setting as Site settings › Deployment, and outside it picks Static site for a
// site with no server code: Site with server only at a host that takes one, Static site not while
// an endpoint needs a server, and a full site built with Netlify's own adapter goes to a target chosen for one, checked
// at the host (answered by the test) to a receipt. Before it goes, the variables its endpoints read say whether the host
// has each (#2526); one is set typed and one sent from .env, and publishing with one missing warns first.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MOD,
  answerChoosers,
  setDeveloperMode,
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
  openPublishChecks,
  openPublishDestinations
} from './harness.mjs';

const { WORK, cleanup } = scratch('publish');
const { app, win, errors } = await launch(WORK);
const TOKEN = 'netlify-e2e-token-0123456789';
// The address as the app keeps it: the host's own, with the path it is served at.
const LIVE = 'https://harbour-lane.netlify.app/';

const hosting = (method, ...args) => win.evaluate(([m, a]) => window.builder.project[m](...a), [method, args]);
/** What the fake host has seen: how many deployments it confirmed, and whether one is held at its upload now. */
const fake = () =>
  app.evaluate(() => ({
    held: globalThis.__fakeNetlify.held,
    deploys: globalThis.__fakeNetlify.deploys,
    files: globalThis.__fakeNetlify.files,
    server: globalThis.__fakeNetlify.server
  }));

try {
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });

  step('a fake Netlify stands in for the provider');
  await app.evaluate(() => {
    const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
    if (!hook) throw new Error('an automated run has the hosting test hook');
    const host = (globalThis.__fakeNetlify = {
      held: false,
      deploys: 0,
      files: 0,
      release: null,
      server: null,
      env: new Map([['HOST_KEY', 'kept-at-host']]),
      envSets: [],
      live: {}
    });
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
      // A Netlify site takes a static site or a full site (#2525), and its variables are read and set here (#2526).
      capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: false } } },
      // The variables the fake host keeps, by name: the test reads them, the app is told only which are set.
      listEnv: async (_token, _target, names) => names.filter((n) => host.env.has(n)),
      setEnv: async (_token, _target, name, value) => void (host.env.set(name, value), host.envSets.push(name)),
      removeEnv: async (_token, _target, name) => void host.env.delete(name),
      verifyToken: async () => ({ accounts: [account], user: 'Sam Example' }),
      listSites: async () => ({ accounts: [account], sites, user: 'Sam Example' }),
      readProductionUrl: async (_token, { siteId }) => sites.find((s) => s.id === siteId).url,
      createSite: async (_token, { name }) => {
        const made = { id: `site-${sites.length + 1}`, name, accountId: 'acc-1', kind: 'site', url: `https://${name}.netlify.app/` };
        sites.push(made);
        return made;
      },
      // What each site serves: nothing until a publish, then the last one (#2656).
      liveDeployment: async (_token, { siteId }) => host.live[siteId] ?? null,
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
        host.live[siteId] = {
          deployId: `dep-${host.deploys}`,
          deployedAt: new Date().toISOString(),
          url: sites.find((s) => s.id === siteId).url
        };
        return { deployId: `dep-${host.deploys}`, url: sites.find((s) => s.id === siteId).url };
      },
      // A full site: the build of Netlify's own SvelteKit adapter, its server code among it.
      deployServer: async (_token, { siteId, kind, artifact }) => {
        host.server = {
          kind,
          provider: artifact.provider,
          entries: artifact.server.entries.length,
          serverFiles: artifact.server.files.length,
          assets: artifact.assets.files.map((f) => f.path)
        };
        host.deploys++;
        host.live[siteId] = {
          deployId: `dep-${host.deploys}`,
          deployedAt: new Date().toISOString(),
          url: sites.find((s) => s.id === siteId).url
        };
        return { deployId: `dep-${host.deploys}`, url: sites.find((s) => s.id === siteId).url };
      }
    });
    // Cloudflare as a host that takes a static site alone, in a Pages project.
    hook.use('cloudflare', {
      capabilities: { targets: { pages: { modes: ['static'], env: false, domains: false } } },
      verifyToken: async () => ({ accounts: [account] }),
      listSites: async () => ({ accounts: [account], sites: [] }),
      createSite: async () => ({ ...sites[0], kind: 'pages' }),
      liveDeployment: async () => null,
      deployFiles: async () => {
        throw new hook.HostingError('failed', 'Not in this test.');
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
  await choosePublishDestination(dialog, 'Netlify');
  const netlify = dialog.getByTestId('publish-netlify');
  const account = netlify.getByTestId('netlify-account');
  await eventually(async () => assert.equal(await account.innerText(), 'Not connected'));
  const before = await desktopCursor(app);
  await netlify.getByRole('button', { name: /Create a token in Netlify/ }).click();
  await eventually(async () =>
    assert.deepEqual(
      (await desktopIntents(app, before)).filter((x) => x.kind === 'open-external').map((x) => x.target),
      ['https://app.netlify.com/user/applications#personal-access-tokens']
    )
  );
  assert.equal(await netlify.getByLabel('Personal access token', { exact: true }).getAttribute('type'), 'password');
  await netlify.getByLabel('Personal access token', { exact: true }).fill(TOKEN);
  await netlify.getByRole('button', { name: 'Test and connect', exact: true }).click();
  await eventually(async () => assert.equal(await account.innerText(), 'Connected as Sam Example'));
  assert.ok(!(await dialog.innerText()).includes(TOKEN), 'the token is not shown again');

  step('its sites are listed, and a new one is made and chosen');
  const sites = netlify.getByTestId('netlify-sites');
  await eventually(async () => assert.match(await sites.textContent(), /studio-archive/));
  await netlify.getByRole('textbox', { name: 'Your website’s address', exact: true }).fill('harbour-lane');
  await netlify.getByRole('button', { name: 'Create site' }).click();
  await eventually(async () =>
    assert.equal((await hosting('hostingBinding', 'static')).binding?.siteId, 'site-2', 'creating a site chooses it')
  );
  assert.equal((await fake()).deploys, 0, 'creating the destination sends nothing live');
  await eventually(async () => assert.match(await target.innerText(), /Publishes to harbour-lane on Netlify \(Sam Example\)/));
  assert.match(await target.innerText(), /Ready\. Nothing is live until you publish\./);
  // The headless window is not focused, so the page's clipboard would refuse; record what the dialog copies instead.
  await win.evaluate(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => void window.__copied.push(t) } });
  });

  step('the advisory readiness checks can be opened from both tabs');
  const readiness = dialog.getByTestId('publish-checks');
  await openPublishChecks(dialog);
  assert.equal(await readiness.isVisible(), true, 'the readiness checks show on Publish to web');
  assert.ok((await readiness.innerText()).trim().length > 0, 'the business starter has something to see to');
  await tab('Export files').click();
  assert.equal(await tab('Export files').getAttribute('aria-selected'), 'true');
  await openPublishChecks(dialog);
  assert.equal(await readiness.isVisible(), true, 'and on Export files');
  assert.equal(
    await dialog.getByRole('button', { name: /Website files, ready to upload/ }).count(),
    1,
    'Export files has the website card'
  );
  assert.equal(await target.isVisible(), false, 'Publish to web is put away');
  await tab('Publish to web').click();

  const publicUrl = async () => (await win.evaluate(() => window.builder.project.snapshot())).state.site.baseUrl ?? '';
  assert.equal(await publicUrl(), '', 'the new site has no Public URL yet');

  step('a publish says its stages, locks the tabs, and Escape calls it off');
  const go = target.getByRole('button', { name: /^Publish(?: again)?$/ });
  await go.click();
  const banner = dialog.locator('.export-progress');
  await withTimeout(
    eventually(async () => assert.equal((await fake()).held, true, 'the upload reached the host'), 300000, 500),
    310000,
    'The first publish'
  );
  await eventually(async () => assert.match(await banner.innerText(), /Uploading files…/));
  // Set before the website was built (#2641): the host's address, said in the readiness checks.
  assert.equal(await publicUrl(), LIVE.replace(/\/$/, ''), 'the Public URL is the site’s address');
  const files = (await fake()).files;
  assert.ok(files > 0, 'the built website has files');
  // The target card counts the files, once; the banner only announces the stage on Publish to web.
  assert.match(
    await dialog.getByTestId('publish-target-progress').innerText(),
    new RegExp(`1 of ${files} files sent`),
    'the target card counts the files sent'
  );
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
  assert.match(
    await dialog.getByTestId('publish-url-set').innerText(),
    /Your website’s address is now https:\/\/harbour-lane\.netlify\.app\. Search and sharing links use it once the website’s files are published/
  );
  assert.equal((await fake()).deploys, 0, 'nothing went live');
  assert.equal((await hosting('hostingBinding')).binding.receipt, null, 'and nothing was recorded');
  assert.equal(await tab('Export files').getAttribute('aria-disabled'), null, 'both tabs can be chosen again');

  step('published, it shows the live address, to open or copy');
  await go.click();
  await withTimeout(
    eventually(async () => assert.equal((await fake()).held, true, 'the upload reached the host'), 300000, 500),
    310000,
    'The second publish'
  );
  await app.evaluate(() => globalThis.__fakeNetlify.release());
  await eventually(async () => assert.equal(await outcome.getAttribute('data-outcome'), 'live'), 60000);
  assert.match(await outcome.innerText(), /Your website is live on Netlify \(Sam Example\)\./);
  assert.equal(await outcome.getByTestId('publish-receipt-url').innerText(), LIVE);
  const kept = (await hosting('hostingBinding')).binding.receipt;
  assert.equal(kept?.url, LIVE, 'the receipt is kept with the target');
  assert.equal(kept?.deployId, 'dep-1');
  const mark = await desktopCursor(app);
  await outcome.getByRole('button', { name: 'Open live site' }).click();
  await eventually(async () =>
    assert.deepEqual(
      (await desktopIntents(app, mark)).filter((x) => x.kind === 'open-external').map((x) => x.target),
      [LIVE],
      'the live site opens in the browser'
    )
  );
  await outcome.getByTestId('publish-receipt').getByRole('button', { name: 'Copy address' }).click();
  await eventually(async () => assert.deepEqual(await win.evaluate(() => window.__copied), [LIVE], 'the address is copied'));

  step('opened again with the shortcut, the dialog shows the last publish');
  await win.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await win.keyboard.press(`${MOD}+e`);
  await dialog.waitFor();
  await eventually(async () => assert.equal(await target.getByTestId('publish-receipt-url').innerText(), LIVE));
  assert.match(await target.innerText(), /Last published (today at|on) .+\./);

  step('Share copies the published address, and says visitors see the last published version once edits wait (#6848)');
  await win.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'hidden' });
  const shared = win.getByTestId('share-published');
  const openShare = async () => {
    await win.locator('.toolbar .share-btn').click();
    await shared.waitFor();
  };
  await win.evaluate(() => void (window.__copied = []));
  await openShare();
  await eventually(async () => assert.match(await shared.innerText(), /This link keeps working after you close SiteOrigin Studio\./));
  await shared.getByRole('button', { name: 'Copy published address' }).click();
  await eventually(async () => assert.deepEqual(await win.evaluate(() => window.__copied), [LIVE], 'Share copies the live address'));
  await win.keyboard.press('Escape');
  await shared.waitFor({ state: 'hidden' });
  const renamed = await win.evaluate(() =>
    window.builder.project.apply({ operations: [{ type: 'site.update', name: 'Harbour Lane Edited' }] }, { label: 'Author edit' })
  );
  assert.equal(renamed.ok, true, `the edit is saved: ${renamed.error?.message}`);
  await openShare();
  await eventually(async () => assert.match(await shared.innerText(), /Visitors see the last published version\./));
  assert.ok((await shared.innerText()).includes(LIVE), 'the address is the one published to');
  await win.keyboard.press('Escape');
  await shared.waitFor({ state: 'hidden' });
  assert.equal((await win.evaluate(() => window.builder.project.undo())).ok, true, 'the edit is undone');
  await win.keyboard.press(`${MOD}+e`);
  await dialog.waitFor();

  step('disconnected, the project keeps its site and receipt, and publishing waits');
  await eventually(async () => assert.equal(await account.innerText(), 'Connected as Sam Example'));
  await openPublishDestinations(dialog);
  await netlify.getByRole('button', { name: 'Disconnect' }).click();
  // Asked first (#3080).
  await win
    .getByRole('dialog', { name: /^(Disconnect|Sign out of) / })
    .getByRole('button', { name: 'Disconnect', exact: true })
    .click();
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
  assert.ok((await result.innerText()).includes(join(exportsDir, made[0])), 'the result gives the exported folder');
  await dialog.locator('.export-done').getByRole('button', { name: 'Show in folder' }).waitFor();
  await win.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'hidden' });

  step('Publish to web picks Static site for a site with no server code, with no choice outside Developer mode (#2798)');
  // With a site chosen the toolbar's main action is Publish changes (#2650): ⌘E opens the dialog.
  await win.keyboard.press(`${MOD}+e`);
  await dialog.waitFor();
  // Connected again: the steps below publish to Netlify.
  await eventually(async () => assert.equal(await account.innerText(), 'Not connected'));
  await netlify.getByLabel('Personal access token', { exact: true }).fill(TOKEN);
  await netlify.getByRole('button', { name: 'Test and connect', exact: true }).click();
  await eventually(async () => assert.equal(await account.innerText(), 'Connected as Sam Example'));
  const mode = dialog.getByTestId('publish-mode');
  const radio = (name) => mode.getByRole('radio', { name });
  const siteSettings = async () => (await win.evaluate(() => window.builder.project.snapshot())).state.site.deployTarget ?? 'static';
  assert.equal(await tab('Publish to web').getAttribute('aria-selected'), 'true');
  assert.equal(await siteSettings(), 'static', 'the site is set to publish statically');
  assert.equal((await hosting('hostingBinding')).binding?.mode, 'static', 'Publish uses the static target');
  assert.equal(await mode.count(), 0, 'the default static site has no site type controls outside Developer mode');

  step('in Developer mode, choosing Site with server moves the host selection off a destination that only takes static sites');
  await win.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await setDeveloperMode(win, true);
  await win.keyboard.press(`${MOD}+e`);
  await dialog.waitFor();
  await eventually(async () => assert.equal(await radio('Static site').getAttribute('aria-checked'), 'true', 'a static site'));
  // The route scan can finish before the saved Netlify target arrives. Wait for its card to settle before
  // opening the destination picker, which folds away when that target first appears.
  await dialog.getByRole('button', { name: 'Change where it publishes' }).waitFor();
  await choosePublishDestination(dialog, 'Cloudflare');
  await radio('Site with server').click();
  await eventually(async () =>
    assert.match(await dialog.getByTestId('publish-host-moved').innerText(), /Cloudflare takes a static site only/)
  );
  const destination = await openPublishDestinations(dialog);
  await destination.click();
  const cloudflare = dialog.page().getByTestId('publish-destination-list').getByRole('option', { name: 'Cloudflare', exact: true });
  assert.equal(await cloudflare.getAttribute('aria-disabled'), 'true', 'Cloudflare cannot be chosen for a site with server');
  await choosePublishDestination(dialog, 'Netlify');

  step(
    'choosing Site with server is Site settings › Deployment, an edit undone like any other, and never publishes to the static site’s target'
  );
  await eventually(async () => assert.equal(await siteSettings(), 'node', 'the site is set to run as a server'));
  await eventually(async () => assert.equal(await radio('Site with server').getAttribute('aria-checked'), 'true'));
  // The static site's target is kept, and named as its own: the full site has none yet, so there is nothing to publish.
  await eventually(async () =>
    assert.match(
      await dialog.getByTestId('publish-other-target').innerText(),
      /Your static site publishes to harbour-lane on Netlify, kept for when you publish it that way\. Choose a site below to publish it with a server\./
    )
  );
  assert.equal(await target.count(), 0, 'the static site’s target takes no full site');
  const goButton = target.getByRole('button', { name: /^Publish(?: again)?$/ });
  assert.equal((await fake()).deploys, 1, 'nothing more went to the host');
  const undone = await win.evaluate(() => window.builder.project.undo());
  assert.equal(undone.ok, true, `the choice is undone: ${undone.error?.message}`);
  await eventually(async () =>
    assert.equal(await radio('Static site').getAttribute('aria-checked'), 'true', 'the dialog follows the undo')
  );
  assert.equal(await siteSettings(), 'static');
  step('a live page switches publishing to a server while other pages stay prebuilt');
  const sitesDir = join(WORK, 'sites');
  const [projectFolder] = readdirSync(sitesDir);
  const liveDir = join(sitesDir, projectFolder, 'src/routes/live');
  mkdirSync(liveDir, { recursive: true });
  writeFileSync(join(liveDir, '+page.svelte'), '<script>let {data} = $props();</script><h1>{data.title}</h1>');
  const liveModule = join(liveDir, '+page.server.js');
  writeFileSync(liveModule, 'export const prerender = false;\nexport const load = ({url}) => ({title: url.searchParams.get("q")});\n');
  await win.evaluate(() => window.dispatchEvent(new Event('focus')));
  await eventually(async () => {
    assert.equal(await radio('Site with server').getAttribute('aria-checked'), 'true');
    assert.equal(await radio('Static site').getAttribute('aria-disabled'), 'true');
  }, 30000);
  await radio('Static site').click({ force: true });
  assert.match(await dialog.getByTestId('publish-static-blocked').innerText(), /live\/\+page\.server\.js needs a server/);
  writeFileSync(liveModule, 'export const load = () => ({title: "Prebuilt"});\n');
  await win.evaluate(() => window.dispatchEvent(new Event('focus')));
  await eventually(async () => assert.equal(await radio('Static site').getAttribute('aria-disabled'), null), 30000);
  await radio('Site with server').click();
  await eventually(async () => assert.equal(await siteSettings(), 'node'));

  step('an endpoint that needs a server makes Static site unavailable, naming it');
  const endpointDir = join(sitesDir, projectFolder, 'src/routes/api/hello');
  mkdirSync(endpointDir, { recursive: true });
  writeFileSync(
    join(endpointDir, '+server.js'),
    "import { json } from '@sveltejs/kit';\n\nexport function GET() {\n  return json({ hello: 'world' });\n}\n"
  );
  // Asked again as the app comes back into focus, as for an endpoint made in another editor.
  await win.evaluate(() => window.dispatchEvent(new Event('focus')));
  await eventually(
    async () => assert.equal(await radio('Static site').getAttribute('aria-disabled'), 'true', 'Static site is unavailable'),
    30000
  );
  assert.equal(await dialog.getByTestId('publish-static-blocked').count(), 0, 'the reason is not a standing line');
  await radio('Static site').click({ force: true });
  assert.match(
    await dialog.getByTestId('publish-static-blocked').innerText(),
    /the API endpoint \/api\/hello isn’t set to prerender, so it needs a server/
  );
  assert.equal(await siteSettings(), 'node', 'Static site can’t be chosen');
  await win.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'hidden' });

  step('a site with a server goes to a target chosen for one, built with Netlify’s adapter and checked at the host, to a receipt');
  const FULL_LIVE = 'https://studio-archive.netlify.app/';
  // The host's address is the fake's: the check there is answered by the test, as the host would answer it.
  await app.evaluate(() =>
    globalThis[Symbol.for('siteorigin.hostingTestHook')].smokeFetch(async (url) => {
      (globalThis.__fakeNetlify.asked ??= []).push(String(url));
      const path = new URL(url).pathname;
      if (path === '/')
        return new Response('<!doctype html><title>Harbour Lane</title>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' }
        });
      if (path === '/api/hello') return Response.json({ hello: 'world' });
      return new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } });
    })
  );
  // The endpoints read four variables (#2526): one the host has, one in .env on this computer only, two set nowhere.
  const projectDir = join(sitesDir, projectFolder);
  writeFileSync(join(projectDir, 'src/env-names.json'), JSON.stringify(['HOST_KEY', 'LOCAL_KEY', 'MISSING_A', 'MISSING_B']));
  const DOTENV = 'LOCAL_KEY=from-this-computer-42\n';
  writeFileSync(join(projectDir, '.env'), DOTENV);
  // With a site chosen the toolbar's main action is Publish changes (#2650): ⌘E opens the dialog.
  await win.keyboard.press(`${MOD}+e`);
  await dialog.waitFor();
  await eventually(async () => assert.equal(await radio('Site with server').getAttribute('aria-checked'), 'true'));
  // Chosen with Netlify's own controls, for the full site (#2526): a Netlify site takes either way.
  await eventually(async () => assert.match(await sites.textContent(), /studio-archive/));
  await chooseExistingSite(sites, 'studio-archive');
  await eventually(async () => assert.match(await target.innerText(), /Publishes to studio-archive on Netlify \(Sam Example\)/));
  const fullBound = (await hosting('hostingBinding')).binding;
  assert.deepEqual([fullBound?.siteId, fullBound?.mode], ['site-1', 'full'], 'the project publishes its full site there');
  await eventually(async () =>
    assert.match(await target.innerText(), /Ready\. Nothing is live until you publish\./, 'the full site’s target is a new one')
  );
  // The Public URL is still the static site's address: said, and switched only when asked (#2641).
  const mismatch = dialog.getByTestId('publish-url-mismatch');
  await eventually(async () => assert.match(await mismatch.innerText(), /studio-archive\.netlify\.app/));
  assert.equal(await publicUrl(), LIVE.replace(/\/$/, ''), 'nothing changed by itself');
  await mismatch.getByRole('button', { name: `Use ${new URL(FULL_LIVE).host}`, exact: true }).click();
  await eventually(async () => assert.equal(await publicUrl(), FULL_LIVE.replace(/\/$/, '')));
  await mismatch.waitFor({ state: 'hidden' });
  await eventually(async () => assert.equal(await goButton.getAttribute('aria-disabled'), null, 'Publish is offered'));

  step('the full site’s variables say where each is set, and one is set typed and one sent from .env, only when asked');
  const envRow = (name) => dialog.getByTestId('publish-env').locator(`[data-name="${name}"]`);
  await eventually(async () => assert.equal(await envRow('MISSING_B').getAttribute('data-place'), 'none'), 30000);
  assert.equal(await envRow('HOST_KEY').getAttribute('data-place'), 'host');
  assert.match(await envRow('HOST_KEY').innerText(), /Set on Netlify/);
  assert.equal(await envRow('LOCAL_KEY').getAttribute('data-place'), 'local');
  assert.match(await envRow('LOCAL_KEY').innerText(), /Not on Netlify yet and in \.env/);
  assert.match(await envRow('MISSING_A').innerText(), /Not set anywhere/);
  assert.deepEqual(await app.evaluate(() => globalThis.__fakeNetlify.envSets), [], 'nothing is sent to the host on opening');
  await envRow('MISSING_A').getByRole('button', { name: 'Set value MISSING_A' }).click();
  const valueField = envRow('MISSING_A').getByLabel('Value for MISSING_A on Netlify');
  await valueField.fill('typed-at-publish-7');
  await envRow('MISSING_A').getByRole('button', { name: 'Save on Netlify' }).click();
  await eventually(async () => assert.equal(await envRow('MISSING_A').getAttribute('data-place'), 'host'));
  assert.equal(await valueField.count(), 0, 'the typed value is gone with its field');
  await envRow('LOCAL_KEY').getByRole('button', { name: 'Send from .env LOCAL_KEY' }).click();
  await eventually(async () => assert.equal(await envRow('LOCAL_KEY').getAttribute('data-place'), 'host'));
  const keptEnv = await app.evaluate(() => Object.fromEntries(globalThis.__fakeNetlify.env));
  assert.deepEqual(
    keptEnv,
    { HOST_KEY: 'kept-at-host', MISSING_A: 'typed-at-publish-7', LOCAL_KEY: 'from-this-computer-42' },
    'the host has the values set'
  );
  assert.equal(readFileSync(join(projectDir, '.env'), 'utf8'), DOTENV, '.env is as it was');
  assert.match(await dialog.getByTestId('publish-env-changed').innerText(), /MISSING_A and LOCAL_KEY were set on Netlify from this dialog/);
  assert.ok(
    !(await dialog.innerText()).includes('typed-at-publish-7') && !(await dialog.innerText()).includes('from-this-computer-42'),
    'no value is shown'
  );

  step('publishing with a variable the host lacks warns first, and goes ahead only when the author says so');
  const deploysBefore = (await fake()).deploys;
  await goButton.click();
  const missingQuestion = win.getByRole('dialog', { name: 'MISSING_B isn’t set on Netlify' });
  await missingQuestion.waitFor({ timeout: 120000 });
  await missingQuestion.getByRole('button', { name: 'Review variables' }).click();
  await missingQuestion.waitFor({ state: 'hidden' });
  await eventually(async () => assert.equal(await goButton.getAttribute('aria-disabled'), null, 'Publish is offered again'));
  assert.equal((await fake()).server, null, 'nothing was published');
  assert.equal((await fake()).deploys, deploysBefore, 'nor asked for');
  await goButton.click();
  await missingQuestion.waitFor({ timeout: 120000 });
  await missingQuestion.getByRole('button', { name: 'Publish anyway' }).click();
  const fullOutcome = dialog.getByTestId('publish-outcome');
  await eventually(
    async () =>
      assert.equal(
        await fullOutcome.getAttribute('data-outcome'),
        'live',
        `the full site went live: ${await fullOutcome.innerText().catch(() => '')}`
      ),
    600000,
    500
  );
  assert.equal(await fullOutcome.getByTestId('publish-receipt-url').innerText(), FULL_LIVE);
  const server = (await fake()).server;
  assert.equal(server?.provider, 'netlify', 'built with Netlify’s adapter');
  assert.equal(server.kind, 'site');
  assert.ok(server.entries > 0 && server.serverFiles > 0, 'its server code went to the host');
  const fullReceipt = (await hosting('hostingBinding')).binding.receipt;
  assert.equal(fullReceipt?.mode, 'full', 'its receipt is a full site’s');
  assert.equal(fullReceipt.smoke?.status, 'passed', `checked at the host: ${JSON.stringify(fullReceipt.smoke)}`);
  assert.ok(
    fullReceipt.smoke.checks.some((c) => c.kind === 'endpoint' && c.result === 'passed' && c.path === '/api/hello'),
    'its endpoint answered there'
  );
  const asked = await app.evaluate(() => globalThis.__fakeNetlify.asked ?? []);
  assert.ok(
    asked.length > 0 && asked.every((u) => new URL(u).origin === new URL(FULL_LIVE).origin),
    `the check asked the address the host gave: ${asked.join(', ')}`
  );
  await app.evaluate(() => globalThis[Symbol.for('siteorigin.hostingTestHook')].smokeFetch(null));
  await win.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'hidden' });

  assert.deepEqual(errors, [], 'no page errors');
  console.log('\nPublish dialog e2e passed');
} finally {
  await app.close().catch(() => {});
  cleanup();
}
