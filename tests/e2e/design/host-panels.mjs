// Design capture for the Publish dialog's cloud hosts on Publish to web: Cloudflare, Netlify and Vercel. Opt-in only,
// never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/host-panels.mjs
//
// Drives the real (built) app with the app's own fake hosts (src/main/hosting/test-hook.ts), so signing in, the token
// steps, a refused or under-permissioned token, choosing an account or team, the sites to use, making a site and a
// publish the host refused are the panels' real states. Cloudflare and Netlify offer browser sign-in, as they ship; the
// browser never comes back, so the sign-in waits until it is called off. Writes `{state}--{theme}.png`, cropped to the
// Where to publish card. Every capture checks its state on screen after it settles and throws rather than writing a
// wrong image.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MOD, choosePublishDestination, createProject, eventually, launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('host panels capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'host-panels');
mkdirSync(OUT, { recursive: true });
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const VIEW = { width: 1440, height: 1400 };

/** Ports nothing listens on, for the fake sign-ins' loopback listeners. */
async function freePorts(n) {
  const servers = await Promise.all(
    Array.from(
      { length: n },
      () =>
        new Promise((resolve, reject) => {
          const s = createServer();
          s.once('error', reject);
          s.listen(0, '127.0.0.1', () => resolve(s));
        })
    )
  );
  const ports = servers.map((s) => s.address().port);
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  return ports;
}

const { WORK, cleanup } = scratch('design-host-panels');
const { app, win, errors } = await launch(WORK, {}, { viewport: VIEW });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const dialog = win.getByRole('dialog', { name: 'Publish your website' });

/** The Where to publish card, with a margin. */
async function cardClip() {
  const box = await win.locator('.modal [data-testid="publish-hosts"]').boundingBox();
  const size = win.viewportSize();
  const x = Math.max(0, Math.floor(box.x - 12));
  const y = Math.max(0, Math.floor(box.y - 12));
  return {
    x,
    y,
    width: Math.min(size.width - x, Math.ceil(box.width + 24)),
    height: Math.min(size.height - y, Math.ceil(box.height + 24))
  };
}

/** Capture a state; `check` must be visible at the moment of capture, in each theme. */
async function shot(state, check, themes = LIGHT) {
  await win.locator('.modal [data-testid="publish-hosts"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await win.mouse.move(4, 4);
    await pause(300);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: await cardClip() });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}
async function openDialog() {
  await win.keyboard.press(`${MOD}+e`);
  await dialog.waitFor();
  await pause(400);
}
async function closeDialog() {
  await win.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
}
/** Wait for the text of `locator` to match `re`. */
const until = (locator, re, ms = 30000) =>
  eventually(async () => {
    if (!re.test(await locator.innerText())) throw new Error(`waiting for ${re}`);
  }, ms);
/** Open a panel's fold of sites already at the host. */
async function openFold(panel) {
  const fold = panel.locator('details.host-panel-list');
  await fold.waitFor();
  if ((await fold.getAttribute('open')) === null) await fold.locator('summary').click();
  await pause(200);
}
/** Set the fake hosts' state (`globalThis.__hosts`) in the main process. */
const setHosts = (patch) => app.evaluate((_e, p) => Object.assign(globalThis.__hosts, p), patch);

try {
  // A fresh project's preview may run out of time on a busy machine. The Publish dialog doesn't need it: the project
  // being open is enough.
  try {
    await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });
  } catch (error) {
    if (!(await win.locator('.status-card').getByRole('button', { name: 'Try again' }).count())) throw error;
    console.log('preview did not start; capturing the Publish dialog without it');
  }
  const [cf1, cf2, nf1, nf2] = await freePorts(4);

  // ---- The fake hosts: each state below is a flag in __hosts the adapters read ----
  await app.evaluate(
    (_e, { cfPorts, nfPorts }) => {
      const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
      if (!hook) throw new Error('an automated run has the hosting test hook');
      const hosts = (globalThis.__hosts = {
        // Cloudflare: 'none' (no sites), 'denied' (the token may not use Pages), 'two' (two accounts with sites).
        cf: 'none',
        // Netlify: one team or two.
        nfTeams: 1,
        // Vercel: the personal account and a team.
        // A held token test: resolved by the capture once it is drawn.
        hold: null,
        // A publish Netlify refuses, as a revoked token is.
        nfRefuse: false
      });
      const held = async () => {
        if (hosts.holdNext) {
          hosts.holdNext = false;
          await new Promise((r) => (hosts.hold = r));
        }
      };
      // A sign-in whose browser never comes back: it waits until called off.
      const signIn = (provider, ports) => ({
        ports,
        callbackPath: `/oauth/${provider}/callback`,
        begin: async (redirectUri) => {
          const state = `${provider}-${Math.random().toString(36).slice(2)}`;
          return {
            url: `https://${provider}.signin.example/authorize?${new URLSearchParams({ redirect_uri: redirectUri, state }).toString()}`,
            state,
            finish: async () => {
              throw new hook.HostingError('auth-rejected', 'Not in this capture.');
            }
          };
        }
      });
      const common = {
        liveDeployment: async () => null,
        deployFiles: async () => {
          throw new hook.HostingError('failed', 'Not in this capture.');
        }
      };
      const refuse = (label) => {
        throw new hook.HostingError('auth-rejected', `${label} refused this token. Check that it was copied whole, or make a new one.`);
      };

      // ---- Cloudflare ----
      const harbour = { id: '0123456789abcdef0123456789abcdef', name: 'Harbour Lane' };
      const agency = { id: 'fedcba9876543210fedcba9876543210', name: 'Northwind Agency' };
      const cfSites = [
        { id: 'harbour-lane', name: 'harbour-lane', accountId: harbour.id, kind: 'pages', url: 'https://harbour-lane.pages.dev/' },
        {
          id: 'harbour-lane-staging',
          name: 'harbour-lane-staging',
          accountId: harbour.id,
          kind: 'pages',
          url: 'https://harbour-lane-staging.pages.dev/'
        },
        { id: 'northwind-site', name: 'northwind-site', accountId: agency.id, kind: 'pages', url: 'https://northwind-site.pages.dev/' }
      ];
      const cfList = () =>
        hosts.cf === 'denied'
          ? { accounts: [{ ...harbour, denied: ['pages'] }], sites: [] }
          : hosts.cf === 'two'
            ? { accounts: [harbour, agency], sites: cfSites }
            : { accounts: [harbour], sites: [] };
      hook.use('cloudflare', {
        ...common,
        capabilities: {
          targets: { pages: { modes: ['static'], env: false, domains: false }, worker: { modes: ['full'], env: true, domains: false } }
        },
        verifyToken: async (t) => {
          await held();
          if (String(t).startsWith('bad')) refuse('Cloudflare');
          return { accounts: cfList().accounts };
        },
        listSites: async () => cfList(),
        createSite: async (_t, { accountId, name, kind }) => ({ id: name, name, accountId, kind, url: `https://${name}.pages.dev/` }),
        signIn: signIn('cloudflare', cfPorts),
        revoke: async () => undefined
      });

      // ---- Netlify ----
      const team = { id: 'team-1', name: 'Harbour Lane' };
      const team2 = { id: 'team-2', name: 'Northwind Agency' };
      const nfSites = [
        { id: 'site-1', name: 'harbour-lane', accountId: 'team-1', kind: 'site', url: 'https://harbour-lane.netlify.app/' },
        { id: 'site-2', name: 'studio-archive', accountId: 'team-1', kind: 'site', url: 'https://studio-archive.netlify.app/' },
        { id: 'site-3', name: 'northwind-launch', accountId: 'team-2', kind: 'site', url: 'https://northwind-launch.netlify.app/' }
      ];
      const nfList = () => ({
        accounts: hosts.nfTeams > 1 ? [team, team2] : [team],
        sites: nfSites.filter((s) => hosts.nfTeams > 1 || s.accountId === 'team-1'),
        user: 'Sam Example'
      });
      hook.use('netlify', {
        ...common,
        capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: true } } },
        verifyToken: async (t) => {
          await held();
          if (String(t).startsWith('bad')) refuse('Netlify');
          const l = nfList();
          return { accounts: l.accounts, user: l.user };
        },
        listSites: async () => {
          if (hosts.nfRefuse) refuse('Netlify');
          return nfList();
        },
        createSite: async (_t, { name }) => ({
          id: `site-${name}`,
          name: name || 'brave-otter-1234',
          accountId: 'team-1',
          kind: 'site',
          url: `https://${name || 'brave-otter-1234'}.netlify.app/`
        }),
        deployFiles: async () => {
          if (hosts.nfRefuse) refuse('Netlify');
          throw new hook.HostingError('failed', 'Not in this capture.');
        },
        signIn: signIn('netlify', nfPorts),
        revoke: async () => undefined
      });

      // ---- Vercel ----
      const personal = { id: 'user-1', name: 'Sam Example' };
      const vteam = { id: 'team_harbour', name: 'Harbour Lane' };
      hook.use('vercel', {
        ...common,
        capabilities: { targets: { site: { modes: ['static'], env: false, domains: false } } },
        verifyToken: async (t) => {
          await held();
          if (String(t).startsWith('bad')) refuse('Vercel');
          return { accounts: [personal, vteam] };
        },
        listSites: async () => ({
          accounts: [personal, vteam],
          sites: [
            { id: 'prj_1', name: 'harbour-lane', accountId: 'user-1', kind: 'site', url: 'https://harbour-lane.vercel.app/' },
            { id: 'prj_2', name: 'harbour-lane-blog', accountId: 'user-1', kind: 'site', url: 'https://harbour-lane-blog.vercel.app/' }
          ]
        }),
        createSite: async (_t, { accountId, name }) => ({
          id: `prj_${name}`,
          name,
          accountId,
          kind: 'site',
          url: `https://${name}.vercel.app/`
        })
      });
    },
    { cfPorts: [cf1, cf2], nfPorts: [nf1, nf2] }
  );

  await openDialog();
  const cf = dialog.getByTestId('host-panel-cloudflare');
  const nf = dialog.getByTestId('publish-netlify');
  const vc = dialog.getByTestId('vercel-host');

  // ================= Cloudflare =================
  await choosePublishDestination(dialog, 'Cloudflare');
  await cf.waitFor();
  await cf.getByRole('button', { name: 'Sign in with Cloudflare' }).waitFor();
  await pause(300);
  await shot('cf-01-sign-in', '.modal [data-testid="cloudflare-sign-in"]', BOTH);

  // Waiting for the browser, which never comes back here.
  await cf.getByRole('button', { name: 'Sign in with Cloudflare' }).click();
  await until(cf.getByTestId('cloudflare-sign-in'), /Waiting for you to sign in/);
  await shot('cf-02-waiting', '.modal .host-sign-in-waiting');
  await cf.getByTestId('cloudflare-sign-in').getByRole('button', { name: 'Cancel' }).click();
  await cf.getByRole('button', { name: 'Sign in with Cloudflare' }).waitFor();
  await pause(300);

  // The token steps, asked for.
  await cf.getByRole('button', { name: 'Paste a token instead' }).click();
  const cfToken = cf.getByRole('textbox', { name: 'API token', exact: true });
  await cfToken.waitFor();
  await pause(300);
  await shot('cf-03-token-steps', '.modal [data-host="cloudflare"] .host-steps');
  await cf.getByText('Which permissions it needs').click();
  await pause(200);
  await cfToken.fill('cloudflare-design-token-0123456789');
  await pause(200);
  await shot('cf-04-token-filled', '.modal [data-host="cloudflare"] .host-panel-more[open]');

  // Testing it: held until drawn.
  await setHosts({ holdNext: true });
  await cf.getByRole('button', { name: 'Test and connect' }).click();
  await until(cf, /Testing…/);
  await shot(
    'cf-05-testing',
    '.modal [data-host="cloudflare"] .host-panel-test .spinner, .modal [data-host="cloudflare"] .host-panel-test'
  );
  await app.evaluate(() => globalThis.__hosts.hold?.());
  // Connected, but the token may not use Pages in the account.
  await setHosts({ cf: 'denied' });
  await until(cf.getByTestId('cloudflare-connection'), /Connected/);
  await cf.getByTestId('cloudflare-permission').waitFor();
  await pause(400);
  await shot('cf-06-denied', '.modal [data-testid="cloudflare-permission"]', BOTH);

  // Permission added at Cloudflare: Check again reads it again, and the account has no sites yet.
  await setHosts({ cf: 'none' });
  await cf.getByTestId('cloudflare-permission').getByRole('button', { name: 'Check again' }).click();
  await cf.locator('.host-panel-create input').waitFor();
  await pause(400);
  await shot('cf-07-connected-empty', '.modal [data-host="cloudflare"] .host-panel-create');

  // Two accounts, with sites in each: the account picker and the fold of sites.
  await setHosts({ cf: 'two' });
  await cf.getByRole('button', { name: 'Check again' }).click();
  await cf.getByTestId('cloudflare-account-select').waitFor();
  await openFold(cf);
  await shot('cf-08-accounts-sites', '.modal [data-testid="cloudflare-projects"]');

  // Disconnected again, then a mistyped token, refused.
  await cf.getByRole('button', { name: 'Disconnect' }).click();
  await win
    .getByRole('dialog', { name: /^Disconnect / })
    .getByRole('button', { name: 'Disconnect', exact: true })
    .click();
  await until(cf.getByTestId('cloudflare-connection'), /Not connected/);
  await cf.getByRole('button', { name: 'Paste a token instead' }).click();
  await cfToken.fill('bad-cloudflare-token-0123456789');
  await cf.getByRole('button', { name: 'Test and connect' }).click();
  await cf.getByTestId('cloudflare-problem').waitFor();
  await pause(300);
  await shot('cf-09-token-refused', '.modal [data-testid="cloudflare-problem"]');

  // ================= Netlify =================
  await choosePublishDestination(dialog, 'Netlify');
  await nf.waitFor();
  await nf.getByRole('button', { name: 'Sign in with Netlify' }).waitFor();
  await pause(300);
  await shot('nf-01-sign-in', '.modal [data-testid="netlify-sign-in"]');
  await nf.getByRole('button', { name: 'Paste a token instead' }).click();
  const nfToken = nf.getByRole('textbox', { name: 'Personal access token' });
  await nfToken.waitFor();
  await nfToken.fill('bad-netlify-token-0123456789');
  await nf.getByRole('button', { name: 'Test and connect' }).click();
  await nf.getByRole('alert').waitFor();
  await pause(300);
  await shot('nf-02-token-refused', '.modal [data-host="netlify"] [role="alert"]');

  await nfToken.fill('netlify-design-token-0123456789');
  await nf.getByRole('button', { name: 'Test and connect' }).click();
  await until(nf.getByTestId('netlify-account'), /Sam Example/);
  await nf.locator('details.host-panel-list').waitFor();
  await pause(400);
  await shot('nf-03-connected', '.modal [data-host="netlify"] .host-panel-create', BOTH);
  await openFold(nf);
  await shot('nf-04-sites-open', '.modal [data-testid="netlify-sites"]');

  // Another account, added.
  await nf.getByTestId('host-account-add').click();
  await pause(400);
  await shot('nf-05-adding-account', '.modal [data-host="netlify"] .host-accounts-adding');
  await nf.getByTestId('netlify-sign-in').getByRole('button', { name: 'Cancel' }).click();
  await pause(300);

  // Two teams.
  await setHosts({ nfTeams: 2 });
  await openFold(nf);
  await nf.getByRole('button', { name: 'Check again' }).click();
  await nf.getByRole('combobox', { name: 'Team' }).waitFor();
  await pause(400);
  await shot('nf-06-teams', '.modal [data-host="netlify"] .host-panel-account');
  await nf.getByRole('combobox', { name: 'Team' }).selectOption('team-1');

  // A site chosen, then Netlify refuses the saved token (revoked at Netlify): the next read of its sites says so, as a
  // publish would.
  await openFold(nf);
  await nf.locator('.host-panel-sites li').filter({ hasText: 'harbour-lane' }).getByRole('button').click();
  const replace = dialog.getByTestId('publish-replace-target');
  if (await replace.isVisible().catch(() => false)) await replace.getByRole('button', { name: 'Replace on next publish' }).click();
  await dialog.getByTestId('publish-target').waitFor({ timeout: 30000 });
  await pause(400);
  await setHosts({ nfRefuse: true });
  const changeBtn = dialog.getByRole('button', { name: /^Change/ });
  if (!(await nf.isVisible().catch(() => false)) && (await changeBtn.count())) await changeBtn.first().click();
  await nf.waitFor();
  await openFold(nf);
  await nf.getByRole('button', { name: 'Check again' }).click();
  await until(nf.getByTestId('netlify-account'), /refused/);
  await pause(400);
  await shot('nf-07-refused-saved', '.modal [data-host="netlify"] .host-panel-refused');
  await nf.getByRole('button', { name: 'Replace token' }).click();
  await pause(300);
  await shot('nf-08-replace-token', '.modal [data-host="netlify"] .host-panel-form');
  await setHosts({ nfRefuse: false });

  // ================= Vercel =================
  await choosePublishDestination(dialog, 'Vercel');
  await vc.waitFor();
  const vcToken = vc.getByRole('textbox', { name: 'Access token' });
  await vcToken.waitFor();
  await pause(300);
  await shot('vc-01-token-steps', '.modal [data-host="vercel"] .host-steps', BOTH);
  await vcToken.fill('bad-vercel-token-0123456789');
  await vc.getByRole('button', { name: 'Test and connect' }).click();
  await vc.getByRole('alert').waitFor();
  await pause(300);
  await shot('vc-02-token-refused', '.modal [data-host="vercel"] [role="alert"]');
  await vcToken.fill('vercel-design-token-0123456789');
  await vc.getByRole('button', { name: 'Test and connect' }).click();
  await until(vc.getByTestId('vercel-account'), /Connected/);
  await vc.locator('details.host-panel-list').waitFor();
  await pause(400);
  await shot('vc-03-connected', '.modal [data-host="vercel"] .host-panel-create');
  await openFold(vc);
  await shot('vc-04-sites-open', '.modal [data-testid="vercel-projects"]');
  // A site made: chosen at once, then shown as the one publishing here.
  await vc.locator('.host-panel-create input').fill('harbour-lane-studio');
  await vc.locator('.host-panel-create').getByRole('button', { name: 'Create site' }).click();
  await dialog.getByTestId('publish-target').waitFor({ timeout: 30000 });
  await pause(400);
  const change = dialog.getByRole('button', { name: /^Change/ });
  if (await change.count()) await change.first().click();
  await vc.waitFor();
  await openFold(vc);
  await vc.locator('.host-panel-chosen').waitFor();
  await shot('vc-05-publishing-here', '.modal [data-testid="vercel-projects"] .host-panel-chosen');

  // ---- The Web server, redesigned in #3380, for comparison only ----
  await choosePublishDestination(dialog, 'Web server');
  await dialog.getByTestId('web-server-host').waitFor();
  await pause(400);
  await shot('ws-reference', '.modal [data-testid="web-server-form"]');
  await closeDialog();
} finally {
  await app.close().catch(() => {});
  cleanup();
}

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`host panels capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
