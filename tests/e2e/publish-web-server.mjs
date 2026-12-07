// Your own web server in the Publish dialog's Publish to web tab (#2660), against local SFTP and FTPS servers made for
// the run (the unit tests' own, tests/unit/sftp-test-server.ts and ftps-test-server.ts). Over SFTP: the card connects
// to browse the account's home, asks to accept the host key before the password is sent, suggests public_html, which
// is chosen, and saves the folder with the host key accepted. The first publish stops at the website already in
// public_html, which is backed up and replaced at the author's word; a publish after one edit sends only the files that
// changed. Over FTPS: browsing asks to accept the server's self-signed certificate, and the folder chosen is saved with
// it. Everything the app does (the password kept, the build, the upload and its record, the receipt) is its own.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { startFtpsHost, FTPS_HOST_AVAILABLE } from '../unit/ftps-test-server.ts';
import { startSftpHost } from '../unit/sftp-test-server.ts';
import {
  createProject,
  eventually,
  launch,
  scratch,
  step,
  withTimeout,
  choosePublishDestination,
  openPublishDestinations
} from './harness.mjs';

const { WORK, cleanup } = scratch('publish-web-server');
const PASSWORD = 'web-server-e2e-password';
const ADDRESS = 'https://harbour-lane.studio';
const RECORD = '.siteorigin-publish.json';
const BUILD = 300000;
const sftp = await startSftpHost({ username: 'harbour', password: PASSWORD });
const ftps = FTPS_HOST_AVAILABLE ? await startFtpsHost({ username: 'harbour', password: PASSWORD }) : null;
const { app, win, errors } = await launch(WORK);

const hosting = (method, ...args) => win.evaluate(([m, a]) => window.builder.project[m](...a), [method, args]);
const apply = (operations) =>
  win.evaluate((ops) => window.builder.project.apply({ operations: ops }, { label: 'Author edit' }), operations);

/** Every file under `dir`, by its path there, with a digest of its bytes. */
function digests(dir) {
  const out = new Map();
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const path = relative(dir, join(e.parentPath, e.name)).split('\\').join('/');
    out.set(
      path,
      createHash('sha256')
        .update(readFileSync(join(e.parentPath, e.name)))
        .digest('hex')
    );
  }
  return out;
}

/** The file Test and connect puts in the folder and deletes again (#3161). */
const WRITE_TEST = 'siteorigin-write-test-';

/** The files sent to public_html in the requests from `from` on, by the path each was for, the record and Test and connect's file left out. */
const sentFrom = (from) =>
  sftp.requests
    .slice(from)
    .filter((r) => r.startsWith('OPEN w /public_html/'))
    .map((r) => r.slice('OPEN w /public_html/'.length))
    .filter((p) => p !== `${RECORD}.part` && !p.endsWith(`/${RECORD}.part`) && !p.startsWith(WRITE_TEST))
    .map((p) => p.replace(/(^|\/)\.([^/]+)\.[0-9a-f]{16}\.so-part$/, '$1$2'));

try {
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });

  step('a cPanel-like account: public_html holding an old website, beside the mail and tmp folders');
  const served = join(sftp.root, 'public_html');
  mkdirSync(served, { recursive: true });
  mkdirSync(join(sftp.root, 'mail'));
  mkdirSync(join(sftp.root, 'tmp'));
  writeFileSync(join(served, 'index.html'), '<h1>The old site</h1>');
  writeFileSync(join(served, '.htaccess'), '# The old rules\n');

  step('the card is Your own web server, offering FTPS first as cPanel hosting does');
  await win.locator('.toolbar').getByRole('button', { name: 'Publish', exact: true }).click();
  const dialog = win.getByRole('dialog', { name: 'Publish your website' });
  await dialog.waitFor();
  await choosePublishDestination(dialog, 'Web server');
  const panel = dialog.getByTestId('web-server-host');
  await panel.waitFor();
  assert.match(await panel.innerText(), /Your own web server/);
  assert.match(await panel.innerText(), /cPanel FTP account/);
  assert.equal(await panel.getByRole('radio', { name: 'FTPS' }).getAttribute('aria-checked'), 'true');

  step('Browse connects over SFTP, and asks to accept the host key before the password is sent');
  await panel.getByRole('radio', { name: 'SFTP' }).click();
  await panel.getByLabel('Server', { exact: true }).fill('127.0.0.1');
  await panel.getByLabel('Port').fill(String(sftp.port));
  await panel.getByLabel('User name').fill('harbour');
  await panel.locator('input[type="password"]').fill(PASSWORD);
  await panel.getByLabel('Folder', { exact: true }).fill('');
  await panel.getByRole('button', { name: 'Browse…' }).click();
  const browser = panel.getByTestId('web-server-browser');
  await eventually(async () => assert.equal(await browser.getByTestId('web-server-fingerprint').innerText(), sftp.fingerprint), 30000);
  assert.match(await browser.innerText(), /Host key fingerprint/);
  assert.deepEqual(sftp.signIns, [], 'nothing was sent before the host key was accepted');

  step('accepted, the account’s home is listed with public_html suggested, which is chosen');
  await browser.getByRole('button', { name: 'Trust this server' }).click();
  const folders = browser.getByTestId('web-server-folders');
  await eventually(
    async () =>
      assert.deepEqual(
        (await folders.innerText())
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean),
        ['mail', 'public_html', 'Suggested', 'tmp']
      ),
    30000
  );
  assert.equal(await browser.getByTestId('web-server-trail').innerText(), 'Home');
  await browser
    .getByTestId('web-server-folders')
    .getByRole('button', { name: /public_html/ })
    .click();
  await eventually(async () => assert.equal(await browser.getByTestId('web-server-trail').innerText(), 'Home / public_html'), 30000);
  await eventually(async () => assert.match(await browser.innerText(), /No folders here\./));
  await browser.getByRole('button', { name: 'Use public_html' }).click();
  const folder = panel.getByLabel('Folder', { exact: true });
  await folder.and(win.locator(':focus')).waitFor();
  assert.equal(await folder.inputValue(), 'public_html');
  assert.equal(existsSync(join(served, RECORD)), false, 'browsing changed nothing on the server');

  step('Test and connect says a wrong password under the button, and saves nothing');
  await panel.getByRole('textbox', { name: 'Website address', exact: true }).fill(ADDRESS);
  assert.equal(await panel.getByRole('button', { name: 'Use this server' }).count(), 0);
  await panel.locator('input[type="password"]').fill('not-the-password');
  await panel.getByRole('button', { name: 'Test and connect' }).click();
  await eventually(
    async () => assert.match(await panel.getByTestId('web-server-refused').innerText(), /refused this user name or password/),
    30000
  );
  assert.equal(
    await panel.locator('input[type="password"]').evaluate((el) => el === document.activeElement),
    true,
    'the password is focused to be corrected'
  );
  assert.equal((await hosting('hostingBinding', 'static')).binding, null);

  step(
    'saved with the site’s address once it signs in and puts a file in the folder: the target keeps the host key accepted, and the password stays in the main process'
  );
  await panel.locator('input[type="password"]').fill(PASSWORD);
  const testMark = sftp.requests.length;
  await panel.getByRole('button', { name: 'Test and connect' }).click();
  const target = dialog.getByTestId('publish-target');
  await eventually(async () => assert.match(await target.innerText(), /Publishes to harbour-lane\.studio on Web server/), 30000);
  const tested = sftp.requests.slice(testMark);
  assert.equal(
    tested.filter((r) => r.startsWith(`OPEN w /public_html/${WRITE_TEST}`)).length,
    1,
    'Test and connect put one file in the folder'
  );
  assert.equal(tested.filter((r) => r.startsWith(`REMOVE /public_html/${WRITE_TEST}`)).length, 1, 'and deleted it again');
  assert.match(await panel.getByTestId('web-server-note').innerText(), /already holds a website/);
  const bound = (await hosting('hostingBinding', 'static')).binding;
  assert.deepEqual(
    [bound.provider, bound.kind, bound.siteId, bound.server.protocol, bound.server.port, bound.server.trustedFingerprint],
    ['web-server', 'folder', 'public_html', 'sftp', sftp.port, sftp.fingerprint]
  );
  assert.equal(
    (await win.evaluate(() => window.builder.project.snapshot())).state.site.baseUrl,
    ADDRESS,
    'Site details › Public URL follows the address'
  );
  assert.equal((await win.locator('body').innerHTML()).includes(PASSWORD), false, 'the password is not on screen');

  step('the first publish stops at the website already in public_html, before anything is written there');
  await target.getByRole('button', { name: /^Publish(?: again)?$/ }).click();
  const outcome = dialog.getByTestId('publish-outcome');
  await withTimeout(
    eventually(async () => assert.equal(await outcome.getAttribute('data-outcome'), 'existing-site'), BUILD, 500),
    BUILD + 10000,
    'The first publish'
  );
  assert.match(await outcome.innerText(), /already holds a website \(index\.html, \.htaccess\)/);
  assert.equal(readFileSync(join(served, 'index.html'), 'utf8'), '<h1>The old site</h1>');
  assert.equal(existsSync(join(served, RECORD)), false);
  assert.deepEqual(sentFrom(0), [], 'no file of the website was sent');

  step('replaced at the author’s word, the old files backed up first, and live at the address given');
  await outcome.getByRole('button', { name: 'Back up and replace the site' }).click();
  await withTimeout(
    eventually(async () => assert.equal(await outcome.getAttribute('data-outcome'), 'live'), BUILD, 500),
    BUILD + 10000,
    'The publish replacing the site'
  );
  assert.match(await outcome.innerText(), /Your website is live on Web server\./);
  assert.equal(await outcome.getByTestId('publish-receipt-url').innerText(), `${ADDRESS}/`);
  assert.match(await outcome.getByTestId('publish-backup').innerText(), /The 2 files it replaced were backed up first/);
  assert.notEqual(readFileSync(join(served, 'index.html'), 'utf8'), '<h1>The old site</h1>');
  assert.match(readFileSync(join(served, '.htaccess'), 'utf8'), /ErrorDocument 404/);
  assert.equal(existsSync(join(served, RECORD)), true, 'Builder keeps its record in the folder');
  const first = digests(served);
  const firstSent = sentFrom(0);
  assert.ok(firstSent.includes('index.html') && firstSent.length > 3, 'the whole website went up');

  step('after one edit, publishing again sends only the files that changed');
  const mark = sftp.requests.length;
  const edited = await apply([{ type: 'page.create', pageId: 'pg_news', title: 'News', route: '/news/' }]);
  assert.equal(edited.ok, true, `the edit is made: ${JSON.stringify(edited)}`);
  await target.getByRole('button', { name: /^Publish(?: again)?$/ }).click();
  // Live again only once this publish has put its record in place: the outcome still says the first one until then.
  const recorded = () =>
    sftp.requests.slice(mark).filter((r) => r.startsWith('RENAME ') && r.endsWith(` -> /public_html/${RECORD}`)).length;
  await withTimeout(
    eventually(
      async () => {
        assert.ok(recorded() >= 1, 'the second publish finished its upload');
        assert.equal(await outcome.getAttribute('data-outcome'), 'live');
      },
      BUILD,
      500
    ),
    BUILD + 10000,
    'The second publish'
  );
  // The record says the publish finished: nothing is left pending for the next one to pick up.
  assert.equal(JSON.parse(readFileSync(join(served, RECORD), 'utf8')).pending ?? null, null, 'the record has nothing pending');
  const second = digests(served);
  const resent = sentFrom(mark);
  const changed = [...second.keys()].filter((p) => p !== RECORD && first.get(p) !== second.get(p));
  assert.ok(resent.includes('news/index.html'), 'the new page was sent');
  // The new page is listed in the sitemap, which went up again with it.
  if (first.has('sitemap.xml')) assert.match(readFileSync(join(served, 'sitemap.xml'), 'utf8'), /\/news\//);
  assert.deepEqual([...resent].sort(), changed.sort(), 'exactly the files whose bytes changed were sent');
  assert.ok(resent.length < firstSent.length, `fewer files than the whole website (${resent.length} of ${firstSent.length})`);
  assert.equal(
    sftp.requests.slice(mark).some((r) => r.startsWith('OPEN w /public_html/') && r.includes('.htaccess.')),
    false,
    'the unchanged .htaccess was not sent again'
  );

  if (ftps) {
    step('FTPS: browsing asks to accept the self-signed certificate, and the folder chosen is saved with it');
    mkdirSync(join(ftps.root, 'public_html'), { recursive: true });
    await openPublishDestinations(dialog);
    await panel.getByRole('button', { name: 'Change', exact: true }).click();
    await panel.getByRole('radio', { name: 'FTPS' }).click();
    await panel.getByLabel('Port').fill(String(ftps.port));
    await panel.locator('input[type="password"]').fill(PASSWORD);
    await panel.getByRole('button', { name: 'Browse…' }).click();
    await eventually(async () => assert.equal(await browser.getByTestId('web-server-fingerprint').innerText(), ftps.fingerprint), 30000);
    assert.match(await browser.innerText(), /Certificate fingerprint/);
    assert.equal(
      ftps.commands.some((c) => c.startsWith('USER') || c.startsWith('PASS')),
      false,
      'nothing was signed in with before the certificate was accepted'
    );
    await browser.getByRole('button', { name: 'Trust this server' }).click();
    await eventually(
      async () => assert.match(await browser.getByTestId('web-server-folders').innerText(), /public_html\s*Suggested/),
      30000
    );
    await browser
      .getByTestId('web-server-folders')
      .getByRole('button', { name: /public_html/ })
      .click();
    await eventually(async () => assert.equal(await browser.getByTestId('web-server-trail').innerText(), 'Home / public_html'), 30000);
    await browser.getByRole('button', { name: 'Use public_html' }).click();
    await panel.getByLabel('Folder', { exact: true }).and(win.locator(':focus')).waitFor();
    await panel.getByRole('button', { name: 'Save changes' }).click();
    await eventually(async () => {
      const b = (await hosting('hostingBinding', 'static')).binding;
      assert.deepEqual(
        [b.server.protocol, b.server.port, b.siteId, b.server.trustedFingerprint],
        ['ftps', ftps.port, 'public_html', ftps.fingerprint]
      );
    });

    step('FTPS: a folder typed that isn’t there is offered to be made, and is made and saved at the author’s word');
    ftps.listsMissingAsEmpty = true;
    // The save before folds the destinations once it is done with.
    await dialog.getByRole('button', { name: 'Change where it publishes' }).waitFor({ state: 'visible', timeout: 30000 });
    await openPublishDestinations(dialog);
    await panel.getByRole('button', { name: 'Change', exact: true }).click();
    await panel.getByLabel('Folder', { exact: true }).fill('public_html/ftps-test');
    await panel.getByRole('button', { name: 'Save changes' }).click();
    const offer = panel.getByTestId('web-server-make-folder');
    await eventually(async () => assert.match(await offer.innerText(), /public_html\/ftps-test isn’t on the server yet\./), 30000);
    assert.equal(existsSync(join(ftps.root, 'public_html', 'ftps-test')), false, 'nothing is made before the author says so');
    await offer.getByRole('button', { name: 'Make it and save' }).click();
    await eventually(async () => assert.equal((await hosting('hostingBinding', 'static')).binding.siteId, 'public_html/ftps-test'), 30000);
    assert.equal(existsSync(join(ftps.root, 'public_html', 'ftps-test')), true);
  } else console.log('FTPS skipped: openssl is not available to make a certificate');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('\nYour own web server e2e passed');
} catch (e) {
  // What the dialog said when it failed, to see why.
  console.log(
    await win
      .getByRole('dialog')
      .innerText()
      .catch(() => '(no dialog)')
  );
  throw e;
} finally {
  await app.close().catch(() => {});
  await sftp.close().catch(() => {});
  await ftps?.close().catch(() => {});
  cleanup();
}
