// Design capture for two parts of the Publish dialog's Publish to web tab: the Git repository destination, and a
// site's variables on its host. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node --import tsx tests/e2e/design/publish-git-env.mjs
//
// (tsx, for the unit tests' HTTPS Git host, which imports the app's own source.) Drives the real (built) app against a
// local HTTPS Git host made for the run (tests/unit/https-git-server.ts, stock Git behind it), so connecting, a refused
// token, pushing, a branch with pushes made elsewhere and a branch with history of its own are the panel's real states;
// and against the app's own fake Netlify (src/main/hosting/test-hook.ts), so a static site's public variables and a full
// site's variables on the host, set, failed and unreadable, are the section's real states. Writes `{state}--{theme}.png`,
// cropped to the dialog. Every capture checks its state on screen after it settles and throws rather than writing a
// wrong image.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startGitHost } from '../../unit/https-git-server.ts';
import {
  MOD,
  chooseExistingSite,
  choosePublishDestination,
  createProject,
  eventually,
  launch,
  scratch,
  setDeveloperMode
} from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('git and variables capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'publish-git-env');
mkdirSync(OUT, { recursive: true });
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const VIEW = { width: 1440, height: 1300 };
const USER = 'harbour';
const TOKEN = 'git-design-token-0123456789';

const { WORK, cleanup } = scratch('design-publish-git-env');
// An RSA certificate: the host's own is an EC one whose parameters Electron's TLS can't read, though Node's can.
const certDir = join(WORK, 'git-host-cert');
mkdirSync(certDir, { recursive: true });
const made = spawnSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    join(certDir, 'key.pem'),
    '-out',
    join(certDir, 'cert.pem'),
    '-days',
    '1',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1'
  ],
  { encoding: 'utf8' }
);
if (made.status !== 0) throw new Error(`openssl could not make a certificate: ${made.stderr}`);
const git = await startGitHost({
  username: USER,
  password: TOKEN,
  certs: { key: readFileSync(join(certDir, 'key.pem'), 'utf8'), cert: readFileSync(join(certDir, 'cert.pem'), 'utf8') }
});
// The host's certificate, trusted as a user's own root would be: the publishing worker reads it as it starts.
const caFile = join(WORK, 'git-host-ca.pem');
writeFileSync(caFile, git.ca);
const { app, win, errors } = await launch(WORK, { NODE_EXTRA_CA_CERTS: caFile }, { viewport: VIEW });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const pause = (ms) => win.waitForTimeout(ms);
/** Wait until the Git section's Push is there and not held by work in progress. */
const pushFree = () =>
  win.waitForFunction(
    () => {
      const b = [...document.querySelectorAll('.modal [data-testid="git-publish"] button')].find(
        (x) => x.textContent.trim() === 'Push to branch'
      );
      return !!b && !b.hasAttribute('aria-disabled');
    },
    null,
    { timeout: 60000 }
  );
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
async function shot(state, check, themes = LIGHT, { reveal = true, block = 'center' } = {}) {
  if (reveal)
    await win
      .locator(check)
      .first()
      .evaluate((el, b) => el.scrollIntoView({ block: b }), block);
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
    await win.screenshot({ path, clip: await modalClip() });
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
/** Stock Git in the host's bare repository, as someone pushing from elsewhere would leave it. */
const hostGit = (...args) => git.git(['-c', 'user.name=Robin Elsewhere', '-c', 'user.email=robin@example.com', ...args]).trim();
/** Open the destinations to choose another, when where it publishes is settled. */
async function openDestinations() {
  const change = dialog.getByRole('button', { name: 'Change where it publishes' });
  if (await change.count()) await change.click();
}

try {
  try {
    await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });
  } catch (error) {
    if (!(await win.locator('.status-card').getByRole('button', { name: 'Try again' }).count())) throw error;
    console.log('preview did not start; capturing the Publish dialog without it');
  }
  const [projectFolder] = readdirSync(join(WORK, 'sites'));
  const projectDir = join(WORK, 'sites', projectFolder);

  // ---- The fake Netlify: a site for each way of publishing, and variables on the host ----
  await app.evaluate(() => {
    const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
    if (!hook) throw new Error('an automated run has the hosting test hook');
    const host = (globalThis.__fakeNetlify = {
      env: new Map([['STRIPE_SECRET_KEY', 'kept-at-host']]),
      // A variable the host refuses to set, and whether reading them fails.
      refuse: new Set(['MAILER_API_KEY']),
      readFails: false
    });
    const account = { id: 'team-1', name: 'Harbour Lane' };
    const sites = [
      { id: 'site-1', name: 'harbour-lane', accountId: 'team-1', kind: 'site', url: 'https://harbour-lane.netlify.app/' },
      { id: 'site-2', name: 'harbour-lane-app', accountId: 'team-1', kind: 'site', url: 'https://harbour-lane-app.netlify.app/' }
    ];
    hook.use('netlify', {
      capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: false } } },
      listEnv: async (_t, _target, names) => {
        if (host.readFails) throw new hook.HostingError('failed', 'Netlify didn’t answer in time. Check your connection, then try again.');
        return names.filter((n) => host.env.has(n));
      },
      setEnv: async (_t, _target, name, value) => {
        if (host.refuse.has(name))
          throw new hook.HostingError('failed', `Netlify refused ${name}: a variable can’t be set while the site is locked.`);
        host.env.set(name, value);
      },
      removeEnv: async (_t, _target, name) => void host.env.delete(name),
      verifyToken: async () => ({ accounts: [account], user: 'Sam Example' }),
      listSites: async () => ({ accounts: [account], sites, user: 'Sam Example' }),
      readProductionUrl: async (_t, { siteId }) => sites.find((s) => s.id === siteId)?.url ?? null,
      createSite: async () => {
        throw new hook.HostingError('failed', 'Not in this capture.');
      },
      liveDeployment: async () => null,
      deployFiles: async () => {
        throw new hook.HostingError('failed', 'Not in this capture.');
      },
      deployServer: async () => {
        throw new hook.HostingError('failed', 'Not in this capture.');
      }
    });
  });

  // ================= Git repository =================
  await openDialog();
  await choosePublishDestination(dialog, 'Git repository');
  const panel = dialog.getByTestId('git-publish');
  await panel.locator('form').first().waitFor();
  await pause(400);
  await shot('git-01-connect', '.modal [data-testid="git-publish"] form', BOTH);

  // Filled, with Branch and author open: the author's name and email asked for with the connection.
  await panel.getByLabel('Repository address').fill(git.url);
  await panel.getByLabel('User name').fill(USER);
  await panel.getByLabel('Access token').fill('not-the-token-0123456789');
  const more = panel.locator('details').filter({ hasText: 'Branch and author' }).first();
  if ((await more.getAttribute('open')) === null) await more.locator('summary').click();
  await panel.getByLabel('Your name').fill('Sam Example');
  await panel.getByLabel('Email').fill('sam@harbourlane.studio');
  await pause(300);
  await shot('git-02-connect-more', '.modal [data-testid="git-publish"] details[open]');

  // A refused token, said under the token field.
  await panel.getByRole('button', { name: 'Test and connect' }).click();
  await panel.getByRole('alert').first().waitFor({ timeout: 60000 });
  await pause(300);
  await shot('git-03-token-refused', '.modal [data-testid="git-publish"] [role="alert"]');

  // Connected: what it pushes to, as whom, and Push.
  await panel.getByLabel('Access token').fill(TOKEN);
  await panel.getByRole('button', { name: 'Test and connect' }).click();
  await until(dialog.getByTestId('git-publish-state'), /Connected/, 60000);
  // Connecting then asks what the branch holds: done once Push is free again.
  await pushFree();
  await pause(600);
  await shot('git-04-connected', '.modal [data-testid="git-publish"]', BOTH, { block: 'start' });
  // The branch the connection chose, as the line under the head names it.
  const binding = await dialog.getByTestId('git-publish-binding').innerText();
  const branch = /the branch (\S+) of/.exec(binding)?.[1];
  if (!branch) throw new Error(`no branch named in “${binding}”`);

  // Pushed.
  await panel.getByRole('button', { name: /^Push to branch$/ }).click();
  await until(panel.getByTestId('git-publish-outcome'), /Pushed to|already holds/, 180000);
  await pause(400);
  await shot('git-05-pushed', '.modal [data-testid="git-publish-outcome"]', LIGHT, { block: 'start' });

  // Pushes made elsewhere since: Check branch offers to pull them.
  const tip = hostGit('rev-parse', `refs/heads/${branch}`);
  // A push of this project's from another computer: its committer is the app's publishing marker, which is what makes the
  // branch read as moved ahead (pull offered) rather than as history of its own.
  // Written as a raw object: the stock Git helper's environment names its own committer, which beats any -c setting.
  const tree = hostGit('rev-parse', `${tip}^{tree}`);
  const who = 'SiteOrigin Builder <publish@siteorigin.invalid> 1790000600 +0000';
  const ahead = git
    .git(
      ['hash-object', '-t', 'commit', '-w', '--stdin'],
      `tree ${tree}\nparent ${tip}\nauthor ${who}\ncommitter ${who}\n\nPublish from another computer\n`
    )
    .trim();
  hostGit('update-ref', `refs/heads/${branch}`, ahead);
  await panel.getByRole('button', { name: 'Check branch' }).click();
  // The pull offer, not the recovery for history of its own: the state this shot is of.
  await panel.getByRole('button', { name: 'Pull from branch' }).waitFor({ timeout: 60000 });
  await pause(400);
  await shot('git-06-ahead', '.modal [data-testid="git-publish-outcome"]', LIGHT, { block: 'start' });

  // History of its own on the branch: publishing over it is offered.
  const empty = git.git(['hash-object', '-t', 'tree', '-w', '--stdin'], '').trim();
  const other = hostGit('commit-tree', empty, '-m', 'Another project’s first commit');
  hostGit('update-ref', `refs/heads/${branch}`, other);
  await panel.getByRole('button', { name: 'Check branch' }).click();
  await until(panel.getByTestId('git-publish-outcome'), /history this project didn/, 60000);
  await pause(400);
  await shot('git-07-diverged', '.modal [data-testid="git-publish-outcome"]', BOTH, { block: 'start' });

  // The hosts that build from the repository.
  const hosts = panel.getByTestId('git-publish-hosts');
  if ((await hosts.getAttribute('open')) === null) await hosts.locator('summary').click();
  await pause(300);
  await shot('git-08-hosts', '.modal [data-testid="git-publish-hosts"][open]', LIGHT, { block: 'end' });

  // The saved token stops working (it expired at the host): the head says so, with Update access token.
  const userData = await app.evaluate(({ app: electron }) => electron.getPath('userData'));
  const credentialsFile = join(userData, 'remote-credentials.json');
  const credentials = JSON.parse(readFileSync(credentialsFile, 'utf8'));
  for (const entry of Object.values(credentials)) entry.token = 'expired-token-0123456789';
  writeFileSync(credentialsFile, JSON.stringify(credentials));
  await panel.getByRole('button', { name: 'Check branch' }).click();
  await panel.getByTestId('git-publish-refused').waitFor({ timeout: 60000 });
  await pause(400);
  await shot('git-09-refused', '.modal [data-testid="git-publish-refused"]', BOTH);

  // A new token, in place of the refused one: the branch and the last push stay.
  await panel.getByRole('button', { name: 'Update access token' }).click();
  await panel.getByLabel('New access token').fill(TOKEN);
  await pause(300);
  await shot('git-10-replace', '.modal [data-testid="git-publish-replace"]', LIGHT, { block: 'start' });
  await panel.getByRole('button', { name: 'Test and connect' }).click();
  await until(dialog.getByTestId('git-publish-state'), /Connected as/, 60000);
  if (!/last pushed/.test(await dialog.getByTestId('git-publish-binding').innerText()))
    throw new Error('replacing the token lost the last push');

  // Leave the repository: publishing to it is the destination the dialog opens on otherwise.
  await panel.getByRole('button', { name: 'Disconnect' }).click();
  await until(dialog.getByTestId('git-publish-state'), /Not connected/, 60000);
  await closeDialog();

  // ================= Variables =================
  // The site's code reads four, one of them public; .env on this computer has two values.
  writeFileSync(
    join(projectDir, 'src/env-names.json'),
    JSON.stringify(['STRIPE_SECRET_KEY', 'MAILER_API_KEY', 'DATABASE_URL', 'PUBLIC_MAPS_KEY', 'PUBLIC_ANALYTICS_ID'])
  );
  writeFileSync(
    join(projectDir, '.env'),
    'STRIPE_SECRET_KEY=sk_live_from_this_computer\nMAILER_API_KEY=mk_live_42\nPUBLIC_ANALYTICS_ID=G-HARBOUR\n'
  );

  // A static site at Netlify: its public variables, built in from .env on this computer.
  await openDialog();
  await openDestinations();
  await choosePublishDestination(dialog, 'Netlify');
  const nf = dialog.getByTestId('publish-netlify');
  await nf.waitFor();
  const pasteInstead = nf.getByRole('button', { name: 'Paste a token instead' });
  if (await pasteInstead.count()) await pasteInstead.click();
  await nf.getByLabel('Personal access token', { exact: true }).fill('netlify-design-token-0123456789');
  await nf.getByRole('button', { name: 'Test and connect', exact: true }).click();
  const sites = nf.getByTestId('netlify-sites');
  await chooseExistingSite(sites, 'harbour-lane');
  const replace = dialog.getByTestId('publish-replace-target');
  if (await replace.isVisible().catch(() => false)) await replace.getByRole('button', { name: /^Replace/ }).click();
  await dialog.getByTestId('publish-target').waitFor({ timeout: 30000 });
  const env = dialog.getByTestId('publish-env');
  await env.waitFor({ timeout: 30000 });
  await until(env, /PUBLIC_MAPS_KEY/);
  await pause(400);
  await shot('env-01-public', '.modal [data-testid="publish-env"]');
  await closeDialog();

  // A site with a server at Netlify: its variables on the host.
  await setDeveloperMode(win, true);
  await openDialog();
  const modeSwitch = dialog.getByTestId('publish-mode');
  await openDestinations();
  await modeSwitch.getByRole('radio', { name: 'Site with server' }).click();
  await eventually(async () => {
    if ((await modeSwitch.getAttribute('data-mode')) !== 'full') throw new Error('not full yet');
  }, 60000);
  await openDestinations();
  await choosePublishDestination(dialog, 'Netlify');
  await nf.waitFor();
  await chooseExistingSite(sites, 'harbour-lane-app');
  if (await replace.isVisible().catch(() => false)) await replace.getByRole('button', { name: /^Replace/ }).click();
  await eventually(async () => {
    if ((await env.getAttribute('data-review')) === 'local') throw new Error('still the static site’s');
  }, 30000);
  const row = (name) => env.locator(`[data-name="${name}"]`);
  await eventually(async () => {
    if ((await row('DATABASE_URL').getAttribute('data-place')) !== 'none') throw new Error('not read yet');
  }, 30000);
  await pause(400);
  await shot('env-02-rows', '.modal [data-testid="publish-env"]', BOTH);

  // Setting one: its value field open.
  await row('DATABASE_URL').getByRole('button', { name: 'Set value DATABASE_URL' }).click();
  await row('DATABASE_URL').locator('input').fill('postgres://harbour:secret@db.example.com/site');
  await pause(300);
  await shot('env-03-editing', '.modal [data-testid="publish-env"] form');
  await row('DATABASE_URL')
    .getByRole('button', { name: /^Save on/ })
    .click();
  await eventually(async () => {
    if ((await row('DATABASE_URL').getAttribute('data-place')) !== 'host') throw new Error('not set yet');
  }, 30000);

  // One the host refuses, said on its row, beside what was set from the dialog.
  await row('MAILER_API_KEY')
    .getByRole('button', { name: /^Send from \.env MAILER_API_KEY/ })
    .click();
  await row('MAILER_API_KEY').getByTestId('publish-env-failure').waitFor({ timeout: 30000 });
  await pause(400);
  await shot('env-04-set-and-failed', '.modal [data-testid="publish-env-changed"]');

  // The host can't be read.
  await app.evaluate(() => (globalThis.__fakeNetlify.readFails = true));
  await win.evaluate(() => window.dispatchEvent(new Event('focus')));
  await env.locator('.publish-env-problem, [role="alert"]').first().waitFor({ timeout: 30000 });
  await pause(400);
  await shot('env-05-unreadable', '.modal [data-testid="publish-env"] [role="alert"]');
  await app.evaluate(() => (globalThis.__fakeNetlify.readFails = false));
  await closeDialog();
} catch (error) {
  // What the dialog said when a state never came, to tell a slow host from a wrong step.
  console.log('dialog at the failure:\n' + (await dialog.innerText().catch(() => '(no dialog)')));
  throw error;
} finally {
  await app.close().catch(() => {});
  await git.close().catch(() => {});
  cleanup();
}

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`git and variables capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
