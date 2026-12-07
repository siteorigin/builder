// Signing in to a host through the browser from the Publish dialog's host cards (#2636). Fake Cloudflare and Netlify
// adapters with browser sign-in stand in for the providers (src/main/hosting/test-hook.ts); the app's own loopback
// listener, credential store and cards do the rest. The automated launch records the sign-in page the app hands to the
// browser instead of opening it (src/main/headless-desktop.ts), and this script plays the browser: it reads that page's
// address and calls the loopback redirect it names with the code and state, as the host would send the browser back.
//
// Cloudflare: signed in, then signed out with the host out of reach (the card says so); a sign-in called off with
// Cancel, leaving nothing listening; every loopback port busy, so the card says so and a token connects instead.
// Netlify: its sign-in service out of reach, so a token connects instead; then signed in and signed out.
import assert from 'node:assert/strict';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import {
  createProject,
  desktopCursor,
  desktopIntents,
  eventually,
  launch,
  scratch,
  step,
  choosePublishDestination,
  openExistingSites
} from './harness.mjs';

const { WORK, cleanup } = scratch('publish-signin');
const { app, win, errors } = await launch(WORK);
const CF_TOKEN = 'cloudflare-e2e-token-0123456789';
const CF_OAUTH = 'cloudflare-e2e-oauth-access-0123456789';
const NF_TOKEN = 'nfp_e2e_token_0123456789abcdef';
const NF_OAUTH = 'netlify-e2e-oauth-access-0123456789';
const GOOD_CODE = 'e2e-authorization-code';

/** Ports free on loopback now, for the fake hosts' registered redirects. */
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

/** Hold `ports` on loopback, as other programs would: returns how to let them go. Any held is let go if one can't be. */
async function occupy(ports) {
  const held = await Promise.allSettled(
    ports.map(
      (port) =>
        new Promise((resolve, reject) => {
          const s = createServer();
          s.once('error', reject);
          s.listen(port, '127.0.0.1', () => resolve(s));
        })
    )
  );
  const servers = held.filter((h) => h.status === 'fulfilled').map((h) => h.value);
  const release = () => Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  const failed = held.find((h) => h.status === 'rejected');
  if (failed) {
    await release();
    throw failed.reason;
  }
  return release;
}

/** Whether nothing listens on loopback at `port`: a connection to it is refused, within a second. */
const refused = (port) =>
  new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' });
    const done = (is) => (socket.destroy(), clearTimeout(timer), resolve(is));
    const timer = setTimeout(() => done(false), 1000);
    socket.once('connect', () => done(false));
    socket.once('error', (e) => done(e.code === 'ECONNREFUSED'));
  });

const hosting = (method, ...args) => win.evaluate(([m, a]) => window.builder.project[m](...a), [method, args]);
const fake = () => app.evaluate(() => JSON.parse(JSON.stringify(globalThis.__fakeSignIn)));
/** The sign-in pages the app handed to the browser since `mark`: recorded, never opened. */
const opened = async (mark) => (await desktopIntents(app, mark)).filter((x) => x.kind === 'open-external').map((x) => x.target);
/** Play the browser coming back from the host's sign-in page `page` with `code`: what the loopback listener answers. */
async function comeBack(page, code = GOOD_CODE) {
  const url = new URL(page);
  const back = new URL(url.searchParams.get('redirect_uri'));
  back.search = new URLSearchParams({ code, state: url.searchParams.get('state') }).toString();
  const res = await fetch(back);
  return { status: res.status, body: await res.text() };
}

try {
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
  const [cf1, cf2, nf1] = await freePorts(3);

  step('fake Cloudflare and Netlify, each with browser sign-in switched on, stand in for the providers');
  await app.evaluate(
    (_electron, { cfPorts, nfPorts, CF_TOKEN, CF_OAUTH, NF_TOKEN, NF_OAUTH, GOOD_CODE }) => {
      const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
      if (!hook) throw new Error('an automated run has the hosting test hook');
      const host = (globalThis.__fakeSignIn = { begun: [], finished: [], revoked: [], netlifyUnreachable: true });
      /** A host's sign-in: its page carries the redirect and the state, and the code it brings back is traded for `auth`. */
      const signIn = (provider, ports, auth, before) => ({
        ports,
        callbackPath: `/oauth/${provider}/callback`,
        begin: async (redirectUri) => {
          before?.();
          const state = `${provider}-state-${host.begun.length}-${Math.random().toString(36).slice(2)}`;
          host.begun.push({ provider, redirectUri });
          const url = `https://${provider}.signin.example/authorize?${new URLSearchParams({ redirect_uri: redirectUri, state }).toString()}`;
          return {
            url,
            state,
            finish: async (code) => {
              host.finished.push({ provider, code });
              if (code !== GOOD_CODE) throw new hook.HostingError('auth-rejected', 'The host refused the sign-in.');
              return auth();
            }
          };
        }
      });
      const site = { modes: ['static'], env: false, domains: false };
      const common = { liveDeployment: async () => null, deployFiles: async () => ({ deployId: 'never', url: 'https://never.example/' }) };

      // The sign-in and the pasted token each reach an account of their own, so the card shows which it connected with.
      const cfAccounts = (t) => [{ id: '0123456789abcdef0123456789abcdef', name: t === CF_OAUTH ? 'Harbour Lane' : 'Harbour Lane Tokens' }];
      const cfCheck = (t) => {
        if (t !== CF_TOKEN && t !== CF_OAUTH) throw new hook.HostingError('auth-rejected', 'Cloudflare refused the API token.');
      };
      hook.use('cloudflare', {
        ...common,
        capabilities: { targets: { pages: site } },
        verifyToken: async (t) => (cfCheck(t), { accounts: cfAccounts(t) }),
        listSites: async (t) => (
          cfCheck(t),
          {
            accounts: cfAccounts(t),
            sites: [
              {
                id: 'harbour-lane',
                name: 'harbour-lane',
                accountId: cfAccounts(t)[0].id,
                kind: 'pages',
                url: 'https://harbour-lane.pages.dev/'
              }
            ]
          }
        ),
        createSite: async () => {
          throw new hook.HostingError('invalid', 'Not made in this test.');
        },
        signIn: signIn('cloudflare', cfPorts, () => ({
          kind: 'cloudflare-oauth',
          accessToken: CF_OAUTH,
          refreshToken: 'cloudflare-e2e-refresh-0123456789',
          expiresAt: Date.now() + 3600_000,
          grantedScopes: ['account-settings.read', 'offline_access', 'page.write']
        })),
        // Cloudflare out of reach as the author signs out: forgotten here all the same, and the card says so.
        revoke: async (auth) => {
          host.revoked.push(auth.kind);
          throw new Error('Cloudflare is out of reach.');
        }
      });

      const nfTeams = [{ id: 'team-1', name: 'Harbour team' }];
      const nfCheck = (t) => {
        if (t !== NF_TOKEN && t !== NF_OAUTH) throw new hook.HostingError('auth-rejected', 'Netlify refused the token.');
      };
      hook.use('netlify', {
        ...common,
        capabilities: { targets: { site } },
        // Who each connection belongs to: the one signed in, or the one whose token was pasted.
        verifyToken: async (t) => (nfCheck(t), { accounts: nfTeams, user: t === NF_OAUTH ? 'Sam Browser' : 'Sam Pasted' }),
        listSites: async (t) => (
          nfCheck(t),
          {
            accounts: nfTeams,
            user: t === NF_OAUTH ? 'Sam Browser' : 'Sam Pasted',
            sites: [{ id: 'site-1', name: 'harbour-lane', accountId: 'team-1', kind: 'site', url: 'https://harbour-lane.netlify.app/' }]
          }
        ),
        createSite: async () => {
          throw new hook.HostingError('invalid', 'Not made in this test.');
        },
        // The sign-in service out of reach until the test says otherwise.
        signIn: signIn(
          'netlify',
          nfPorts,
          () => ({ kind: 'netlify-oauth', accessToken: NF_OAUTH }),
          () => {
            if (host.netlifyUnreachable)
              throw new hook.HostingError(
                'unavailable',
                'Netlify’s sign-in could not be reached. Connect with a personal access token instead.'
              );
          }
        ),
        revoke: async (auth) => void host.revoked.push(auth.kind)
      });
    },
    { cfPorts: [cf1, cf2], nfPorts: [nf1], CF_TOKEN, CF_OAUTH, NF_TOKEN, NF_OAUTH, GOOD_CODE }
  );

  await win.locator('.toolbar').getByRole('button', { name: 'Publish', exact: true }).click();
  const dialog = win.getByRole('dialog', { name: 'Publish your website' });
  await dialog.waitFor();
  await choosePublishDestination(dialog, 'Cloudflare');
  const cf = dialog.getByTestId('host-panel-cloudflare');
  await cf.waitFor();

  step('Cloudflare: Sign in with Cloudflare is the main way in, with the token beside it');
  const cfSignIn = cf.getByRole('button', { name: 'Sign in with Cloudflare' });
  await cfSignIn.waitFor();
  assert.match(await cfSignIn.getAttribute('class'), /btn-primary/);
  assert.equal(await cf.locator('.host-sign-in-token').count(), 1, 'the token can be chosen instead');

  step('Cloudflare: signing in waits for the browser, which comes back to the app, and the card says how it connected');
  let mark = await desktopCursor(app);
  await cfSignIn.click();
  await eventually(async () =>
    assert.match(await cf.getByTestId('cloudflare-sign-in').innerText(), /Waiting for you to sign in to Cloudflare in your browser/)
  );
  let pages = [];
  await eventually(async () => assert.equal((pages = await opened(mark)).length, 1, 'the sign-in page is handed to the browser once'));
  assert.equal(
    new URL(pages[0]).origin,
    'https://cloudflare.signin.example',
    'recorded, not opened: an automated run opens nothing on the desktop'
  );
  assert.equal(new URL(new URL(pages[0]).searchParams.get('redirect_uri')).port, String(cf1), 'back to the first registered port');
  // A callback with another state is refused, and the sign-in keeps waiting for the right one.
  const wrong = new URL(new URL(pages[0]).searchParams.get('redirect_uri'));
  wrong.search = new URLSearchParams({ code: GOOD_CODE, state: 'not-this-sign-in' }).toString();
  assert.notEqual((await fetch(wrong)).status, 200, 'a stranger’s state is refused');
  const back = await comeBack(pages[0]);
  assert.equal(back.status, 200);
  assert.match(back.body, /return to/i, 'the page tells the author to go back to the app');
  await eventually(async () => assert.equal(await cf.getByTestId('cloudflare-connection').innerText(), 'Connected to Harbour Lane'));
  await eventually(async () => assert.equal(await cf.getByTestId('cloudflare-method').innerText(), 'signed in through your browser'));
  const projects = cf.getByTestId('cloudflare-projects');
  await openExistingSites(projects);
  await eventually(async () => assert.match(await projects.innerText(), /harbour-lane\.pages\.dev/));
  const cfStatus = (await hosting('hostingStatus')).connections.find((c) => c.provider === 'cloudflare');
  assert.equal(cfStatus.connected, true);
  assert.deepEqual(
    cfStatus.accounts.map((a) => [a.name, a.method]),
    [['Harbour Lane', 'oauth']],
    'kept as a sign-in, not a token'
  );

  step('Cloudflare: signing out with Cloudflare out of reach forgets the sign-in here and says Cloudflare could not be told');
  await cf.getByRole('button', { name: 'Sign out' }).click();
  // Asked first (#3080).
  await win
    .getByRole('dialog', { name: /^(Disconnect|Sign out of) / })
    .getByRole('button', { name: 'Sign out', exact: true })
    .click();
  await eventually(async () => assert.equal(await cf.getByTestId('cloudflare-connection').innerText(), 'Not connected'));
  await eventually(async () => assert.match(await cf.getByRole('alert').innerText(), /could not confirm the sign-in was revoked/));
  assert.deepEqual((await fake()).revoked, ['cloudflare-oauth'], 'Cloudflare was asked to revoke it');
  mark = await desktopCursor(app);
  await cf.getByRole('button', { name: 'Open Connected Applications in Cloudflare' }).click();
  await eventually(async () =>
    assert.deepEqual(await opened(mark), ['https://dash.cloudflare.com/profile/access-management/authorization'])
  );
  assert.equal(
    (await hosting('hostingStatus')).connections.find((c) => c.provider === 'cloudflare').connected,
    false,
    'forgotten here all the same'
  );

  step('Cloudflare: Cancel calls the sign-in off and leaves nothing listening');
  mark = await desktopCursor(app);
  await cfSignIn.click();
  await eventually(async () => assert.equal((pages = await opened(mark)).length, 1));
  await cf.getByRole('button', { name: 'Cancel' }).click();
  await cfSignIn.waitFor();
  assert.equal(await cf.getByTestId('cloudflare-sign-in-problem').count(), 0, 'called off quietly');
  const cancelledPort = Number(new URL(new URL(pages[0]).searchParams.get('redirect_uri')).port);
  await eventually(async () => assert.equal(await refused(cancelledPort), true, 'nothing listens for the browser any more'));
  assert.equal((await hosting('hostingStatus')).connections.find((c) => c.provider === 'cloudflare').connected, false, 'nothing kept');

  step('Cloudflare: every loopback port busy, so the card says so and a token connects instead');
  const release = await occupy([cf1, cf2]);
  try {
    mark = await desktopCursor(app);
    await cfSignIn.click();
    await eventually(async () =>
      assert.match(
        await cf.getByTestId('cloudflare-sign-in-problem').innerText(),
        /using every port the Cloudflare sign-in can come back to/
      )
    );
    assert.deepEqual(await opened(mark), [], 'no sign-in page was opened');
    await cf.getByLabel('API token', { exact: true }).fill(CF_TOKEN);
    await eventually(async () =>
      assert.match(
        await cf.getByRole('button', { name: 'Test and connect' }).getAttribute('class'),
        /btn-primary/,
        'the token is the way in now'
      )
    );
    await cf.getByRole('button', { name: 'Test and connect' }).click();
    await eventually(async () => assert.equal(await cf.getByTestId('cloudflare-method').innerText(), 'using a token'));
    assert.equal(await cf.getByTestId('cloudflare-connection').innerText(), 'Connected to Harbour Lane Tokens');
  } finally {
    await release();
  }
  await cf.getByRole('button', { name: 'Disconnect' }).click();
  // Asked first (#3080).
  await win
    .getByRole('dialog', { name: /^(Disconnect|Sign out of) / })
    .getByRole('button', { name: 'Disconnect', exact: true })
    .click();
  await eventually(async () => assert.equal(await cf.getByTestId('cloudflare-connection').innerText(), 'Not connected'));

  step('Netlify: its sign-in service out of reach, so the card says so and a token connects instead');
  await choosePublishDestination(dialog, 'Netlify');
  const nf = dialog.getByTestId('publish-netlify');
  await nf.waitFor();
  const nfSignIn = nf.getByRole('button', { name: 'Sign in with Netlify' });
  mark = await desktopCursor(app);
  await nfSignIn.click();
  await eventually(async () =>
    assert.match(await nf.getByTestId('netlify-sign-in-problem').innerText(), /Netlify’s sign-in could not be reached/)
  );
  assert.deepEqual(await opened(mark), [], 'no sign-in page was opened');
  await nf.getByLabel('Personal access token', { exact: true }).fill(NF_TOKEN);
  await nf.getByRole('button', { name: 'Test and connect' }).click();
  await eventually(async () => assert.equal(await nf.getByTestId('netlify-account').innerText(), 'Connected as Sam Pasted'));
  assert.equal(await nf.getByTestId('netlify-method').innerText(), 'using a token');
  await nf.getByRole('button', { name: 'Disconnect' }).click();
  // Asked first (#3080).
  await win
    .getByRole('dialog', { name: /^(Disconnect|Sign out of) / })
    .getByRole('button', { name: 'Disconnect', exact: true })
    .click();
  await eventually(async () => assert.equal(await nf.getByTestId('netlify-account').innerText(), 'Not connected'));

  step('Netlify: signs out locally and explains how to revoke access at Netlify');
  await app.evaluate(() => void (globalThis.__fakeSignIn.netlifyUnreachable = false));
  mark = await desktopCursor(app);
  await nfSignIn.click();
  await eventually(async () => assert.equal((pages = await opened(mark)).length, 1));
  assert.equal((await comeBack(pages[0])).status, 200);
  await eventually(async () => assert.equal(await nf.getByTestId('netlify-account').innerText(), 'Connected as Sam Browser'));
  assert.equal(await nf.getByTestId('netlify-method').innerText(), 'signed in through your browser');
  mark = await desktopCursor(app);
  await nf.getByRole('button', { name: 'Sign out' }).click();
  // Asked first (#3080).
  await win
    .getByRole('dialog', { name: /^(Disconnect|Sign out of) / })
    .getByRole('button', { name: 'Sign out', exact: true })
    .click();
  await eventually(async () => assert.equal(await nf.getByTestId('netlify-account').innerText(), 'Not connected'));
  await eventually(async () =>
    assert.match(
      await nf.getByRole('alert').innerText(),
      /Sam Browser: Signed out of Netlify here, but the access is still live at Netlify.*remove SiteOrigin Builder from your authorized applications in Netlify/
    )
  );
  // The way there: handed to the browser only when asked, and recorded rather than opened.
  assert.deepEqual(await opened(mark), []);
  await nf.getByRole('button', { name: 'Open authorized applications in Netlify' }).click();
  await eventually(async () => assert.deepEqual(await opened(mark), ['https://app.netlify.com/user/applications']));
  assert.deepEqual((await fake()).revoked, ['cloudflare-oauth'], 'Netlify leaves revocation to the account owner');
  assert.equal((await hosting('hostingStatus')).connections.find((c) => c.provider === 'netlify').connected, false, 'forgotten here');
  // Only the two sign-ins the browser came back from were traded, each with the code it brought: the one called off never was.
  assert.deepEqual((await fake()).finished, [
    { provider: 'cloudflare', code: GOOD_CODE },
    { provider: 'netlify', code: GOOD_CODE }
  ]);
  // The two sign-in pages, recorded and never opened; the token page, once, from the fallback.
  assert.deepEqual(
    (await opened(0)).map((u) => new URL(u).origin).filter((o) => o.endsWith('.signin.example')),
    ['https://cloudflare.signin.example', 'https://cloudflare.signin.example', 'https://netlify.signin.example']
  );

  assert.deepEqual(errors, [], 'no page errors');
  console.log('\nPublish sign-in e2e passed');
} finally {
  await app.close().catch(() => {});
  cleanup();
}
