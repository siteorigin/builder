/**
 * Publishing a project to a folder on the author's own web server through the controller (#2659), against a local
 * SFTP server: the folder is chosen with its password, which is kept for that target alone in the user's own file and
 * never reaches the project, the editor or a log; saving it signs in first (Test and connect, #3161), asking the author
 * to accept the server's host key, and refuses a wrong password or a folder that isn't there;
 * the website goes up with its Apache .htaccess; the receipt names the Public URL the author gave, and the next publish
 * needs nothing typed again. A folder holding an old WordPress site stops the first publish until the author confirms
 * replacing it, which backs up what it replaces first; a subfolder beside it asks nothing.
 */
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FTPS_HOST_AVAILABLE, startFtpsHost, type FtpsHost } from './ftps-test-server';
import { startSftpHost, type SftpHost } from './sftp-test-server';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: () => undefined }
}));

const filesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/'))
        .sort()
    : [];

// The website build without SvelteKit, as in hosting-publish.test.ts: each page module becomes the HTML file a static
// host serves at its address, and static/ is copied as it is.
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  dependenciesReady: async () => true,
  buildProject: async (dir: string) => {
    const out = join(dir, 'build');
    if (existsSync(join(dir, 'static'))) cpSync(join(dir, 'static'), out, { recursive: true });
    for (const f of filesIn(join(dir, 'src/routes')).filter((f) => f.endsWith('+page.svelte'))) {
      const html = dirname(f).endsWith('.html') ? join(out, dirname(f)) : join(out, dirname(f), 'index.html');
      mkdirSync(dirname(html), { recursive: true });
      writeFileSync(
        html,
        `<!doctype html><html><head><meta charset="utf-8"></head><body><main id="main"><p>Built ${f}</p></main></body></html>`
      );
    }
    return { ok: true, logs: [], exited: true };
  }
}));
vi.mock('../../src/main/runtime/stage', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/stage')>()),
  KeptTools: class {
    take = async () => ({ keep: async () => undefined });
  }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { DEPLOY_STATE_FILE, readDeployBinding, writeDeployBinding } = await import('../../src/main/hosting/binding');
const { canonicalDir } = await import('../../src/runtime/policy');
const { WEB_SERVER_CREDENTIALS_FILE } = await import('../../src/main/hosting/web-server-credentials');
const { fakeLiveSite, fixtureServerBuilder } = await import('./fixtures/fake-hosting');
const { answers, fakeSelector, shellSays, SELECTOR_WITH_APPS } = await import('./fixtures/cloudlinux-selector');
const { appFolderMissingMessage } = await import('../../src/main/hosting/web-server');
const {
  NODE_APP_RELEASE_FILE,
  NODE_APP_RELEASE_HEADER,
  NODE_APP_RESTART_FILE,
  WEB_SERVER_APP_SETUP_NEEDED,
  WEB_SERVER_STARTUP_FILE,
  webServerAppSetupKey,
  webServerNodeUnavailableMessage
} = await import('@shared/web-server-app');
const { readReleaseFile, releaseAnswer } = await import('../../src/main/hosting/web-server-release');
type AppRelease = import('../../src/main/hosting/web-server-release').AppRelease;
const { appRestartPending } = await import('@shared/hosting');
const { NODE_SERVER_MIN_VERSION } = await import('@shared/deploy-target');
type WebServerBindingRequest = import('@shared/hosting').WebServerBindingRequest;
type HostingBinding = import('@shared/hosting').HostingBinding;

const PASSWORD = 'sftp-password-for-tests';
const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
let hosts: SftpHost[] = [];
const ftpsHosts: FtpsHost[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-web-server-publish-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  await Promise.all([...hosts, ...ftpsHosts.splice(0)].map((h) => h.close()));
  hosts = [];
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** Every file under `dir` holding `needle`. */
const holds = (dir: string, needle: string) => filesIn(dir).filter((f) => readFileSync(join(dir, f)).includes(needle));

/** A business site whose Public URL is `url`, open in a controller, with a local SFTP server to publish to. */
async function site(opts: { url?: string; name?: string } = {}) {
  const dir = temp('project');
  const state = createStarterState('business', opts.name ?? 'Bookshop', false);
  state.site.baseUrl = opts.url ?? 'https://books.co.za';
  await (await ProjectSession.create(dir, state)).close();
  const c = new Controller(() => null);
  const sent: unknown[] = [];
  c.send = (channel: string, payload?: unknown) => void sent.push([channel, payload]);
  partOf(c, 'lifecycle').startRuntime = async () => undefined;
  c.pageCheck = async () => ({ status: 'working' });
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  const host = await startSftpHost({ password: PASSWORD });
  hosts.push(host);
  // The folder the website is served from is there, as on a cPanel account.
  mkdirSync(join(host.root, 'public_html'));
  const request = (extra: Partial<WebServerBindingRequest> = {}): WebServerBindingRequest => ({
    mode: 'static',
    protocol: 'sftp',
    host: '127.0.0.1',
    port: host.port,
    username: host.username,
    folder: 'public_html',
    publicUrl: 'https://books.co.za',
    auth: 'password',
    password: PASSWORD,
    ...extra
  });
  const served = (folder = 'public_html') => join(host.root, folder);
  return { c, dir, host, sent, request, served };
}

type Opened = Awaited<ReturnType<typeof site>>;

/** Publish to the static site's target as the editor confirms it. */
async function publish(c: Opened['c'], extra: { replaceSite?: true } = {}) {
  const now = await c.hostingBinding('static');
  if (!now.ok || !now.binding) throw new Error('not bound');
  return c.hostingPublish({ bindingId: now.binding.id, mode: 'static', id: `pub-${Math.random()}`, ...extra });
}

/** Saved as Test and connect saves it: asked to accept the host key it shows, then saved again with it. */
async function saved(at: Opened, extra: Partial<WebServerBindingRequest> = {}) {
  const first = await at.c.hostingSetWebServer(at.request(extra));
  if (first.ok || first.code !== 'untrusted-server' || !('identity' in first)) return first;
  return at.c.hostingSetWebServer(at.request({ ...extra, trustedFingerprint: first.identity.fingerprint }));
}

/** Bound to the server, with its host key accepted. */
async function trusted(at: Opened) {
  const set = await saved(at);
  if (!set.ok) throw new Error(`not bound: ${set.message}`);
  return set.binding;
}

describe('publishing to the author’s own web server', () => {
  it('binds a folder with its password kept apart, asks to accept the host key, publishes with .htaccess, and publishes again in one step', async () => {
    const at = await site();
    const { c, dir, host, sent, served } = at;
    // Refused: plain FTP, a key over FTPS, a folder out of the home folder, an http address, no password.
    expect(await c.hostingSetWebServer({ ...at.request(), protocol: 'ftp' as never })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingSetWebServer(at.request({ protocol: 'ftps', auth: 'key', privateKey: 'KEY' }))).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(await c.hostingSetWebServer(at.request({ folder: 'public_html/../etc' }))).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingSetWebServer(at.request({ publicUrl: 'http://books.co.za' }))).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingSetWebServer(at.request({ password: '' }))).toMatchObject({ ok: false, code: 'invalid' });
    // A cloud host's way of choosing a target never takes a web server folder.
    expect(
      await c.hostingSetBinding({
        provider: 'web-server',
        accountId: 'x',
        kind: 'folder',
        siteId: 'public_html',
        siteName: 'x',
        mode: 'static'
      })
    ).toMatchObject({ ok: false, code: 'invalid' });

    // Test and connect: the host key is new, so it is shown to accept before the password is sent, and nothing is saved.
    const asked = await c.hostingSetWebServer(at.request({ publicUrl: 'https://Books.co.za/' }));
    expect(asked).toMatchObject({
      ok: false,
      code: 'untrusted-server',
      identity: { kind: 'host-key', fingerprint: host.fingerprint, changed: false }
    });
    // The fingerprint rides in `identity` for its own line, never inside the sentence.
    expect((asked as { message: string }).message).not.toContain(host.fingerprint);
    expect(host.signIns).toEqual([]);
    expect(await c.hostingBinding('static')).toMatchObject({ ok: true, binding: null });
    expect(await c.webServerCredentials.values()).toEqual([]);
    // Accepted: it signs in, puts a file in the folder and deletes it again, then saves with the identity.
    const set = await c.hostingSetWebServer(at.request({ publicUrl: 'https://Books.co.za/', trustedFingerprint: host.fingerprint }));
    expect(set).toMatchObject({
      ok: true,
      existingSite: false,
      binding: {
        provider: 'web-server',
        kind: 'folder',
        mode: 'static',
        siteId: 'public_html',
        siteName: 'books.co.za',
        receipt: null,
        server: {
          protocol: 'sftp',
          host: '127.0.0.1',
          port: host.port,
          folder: 'public_html',
          publicUrl: 'https://books.co.za',
          auth: 'password',
          trustedFingerprint: host.fingerprint
        }
      },
      // What the server can run (#3336): this one runs no commands, and the report to copy says so, naming the app's version.
      hostReport: { status: 'unknown', reason: 'no-commands', text: expect.stringContaining('Builder: 0.0.0') }
    });
    expect(set.ok && set.hostReport.text).toContain('This account can’t run commands over SSH');
    expect(set.ok && set.hostReport.text).not.toContain(PASSWORD);
    if (!set.ok || !set.binding) throw new Error('not bound');
    expect(host.signIns).toHaveLength(1);
    expect(host.requests.filter((r) => r.startsWith('REMOVE /public_html/siteorigin-write-test-'))).toHaveLength(1);
    expect(filesIn(served())).toEqual([]);

    // The server's key changes after it was saved: the publish asks to accept it, and uploads nothing meanwhile.
    const next = await host.changeHostKey();
    const changed = await publish(c);
    expect(changed).toMatchObject({
      ok: false,
      code: 'untrusted-server',
      identity: { kind: 'host-key', fingerprint: next, changed: true }
    });
    expect((changed as { message: string }).message).not.toContain(next);
    expect(filesIn(served())).toEqual([]);
    // Only the fingerprint shown is accepted.
    expect(await c.hostingTrustServer(set.binding.id, 'SHA256:' + 'A'.repeat(43))).toMatchObject({ ok: false, code: 'not-bound' });
    expect(await c.hostingTrustServer(set.binding.id, next)).toMatchObject({ ok: true, binding: { server: { trustedFingerprint: next } } });
    // Once: a second yes to the same question has nothing to accept.
    expect(await c.hostingTrustServer(set.binding.id, next)).toMatchObject({ ok: false });

    const first = await publish(c);
    expect(first).toMatchObject({
      ok: true,
      firstPublish: true,
      receipt: { url: 'https://books.co.za/', kind: 'folder', mode: 'static' }
    });
    if (!first.ok) throw new Error(first.message);
    expect(first.backup).toBeUndefined();
    const up = filesIn(served());
    expect(up).toEqual(expect.arrayContaining(['index.html', 'about/index.html', '404.html', '.htaccess', '.siteorigin-publish.json']));
    // The Apache build: its .htaccess, and no file only other hosts read.
    expect(readFileSync(join(served(), '.htaccess'), 'utf8')).toContain('DirectoryIndex index.html index.php');
    expect(readFileSync(join(served(), '.htaccess'), 'utf8')).toContain('ErrorDocument 404 /404.html');
    expect(up).not.toContain('_headers');
    expect(up).not.toContain('_redirects');
    // The receipt is kept with the target, and the address is the Public URL the author gave.
    expect(await c.hostingBinding('static')).toMatchObject({
      ok: true,
      binding: { id: set.binding.id, receipt: { url: 'https://books.co.za/', deployId: first.receipt.deployId } }
    });
    expect(await c.hostingProductionUrl()).toEqual({ ok: true, url: 'https://books.co.za/' });
    // A web server has no deployments to look at.
    expect(await c.hostingCheckLive(set.binding.id)).toMatchObject({ ok: false, code: 'unavailable' });

    // One click: nothing typed again, only what changed sent, recorded as a publish of its own.
    expect(
      (await c.apply({ operations: [{ type: 'site.update', name: 'Bookshop, again' }] }, { label: 'Rename' })) as unknown
    ).toMatchObject({ ok: true });
    const again = await publish(c);
    expect(again).toMatchObject({ ok: true, firstPublish: false, receipt: { url: 'https://books.co.za/' } });
    if (!again.ok) throw new Error(again.message);
    expect(again.receipt.deployId).not.toBe(first.receipt.deployId);
    expect(await c.hostingBinding('static')).toMatchObject({ ok: true, binding: { receipt: { deployId: again.receipt.deployId } } });

    // The password is in the user's own file alone, readable by them alone: never the project, the editor or a log.
    expect(holds(dir, PASSWORD)).toEqual([]);
    expect(holds(env.userData, PASSWORD)).toEqual([WEB_SERVER_CREDENTIALS_FILE]);
    if (process.platform !== 'win32') expect(statSync(join(env.userData, WEB_SERVER_CREDENTIALS_FILE)).mode & 0o777).toBe(0o600);
    expect(
      JSON.stringify([asked, set, changed, first, again, sent, await c.hostingStatus(), await c.hostingBinding('static')])
    ).not.toContain(PASSWORD);
    expect(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).not.toContain(PASSWORD);
  });

  it('stops before the first publish over an old WordPress site, and replaces it at the author’s word with a backup', async () => {
    const at = await site();
    const { c, served } = at;
    mkdirSync(served(), { recursive: true });
    writeFileSync(join(served(), 'index.php'), '<?php // WordPress');
    writeFileSync(join(served(), 'wp-config.php'), '<?php // secrets');
    writeFileSync(join(served(), '.htaccess'), '# BEGIN WordPress\n');
    writeFileSync(join(served(), 'index.html'), '<h1>Old home</h1>');
    await trusted(at);

    const stopped = await publish(c);
    expect(stopped).toMatchObject({
      ok: false,
      code: 'existing-site',
      found: expect.arrayContaining(['index.php', 'wp-config.php', 'index.html'])
    });
    expect(readFileSync(join(served(), 'index.html'), 'utf8')).toBe('<h1>Old home</h1>');
    expect(existsSync(join(served(), '.siteorigin-publish.json'))).toBe(false);

    const replaced = await publish(c, { replaceSite: true });
    expect(replaced).toMatchObject({ ok: true, backup: { files: 2 } });
    if (!replaced.ok || !replaced.backup) throw new Error('no backup');
    // The backup is in the app's data folder, outside the project, with the old home page and .htaccess at their paths.
    expect(replaced.backup.path.startsWith(join(env.userData, 'web-server-backups'))).toBe(true);
    expect(filesIn(replaced.backup.path)).toEqual(['.htaccess', 'index.html']);
    expect(readFileSync(join(replaced.backup.path, 'index.html'), 'utf8')).toBe('<h1>Old home</h1>');
    expect(readFileSync(join(served(), 'index.html'), 'utf8')).toContain('Built');
    // What it didn't replace stays.
    expect(readFileSync(join(served(), 'wp-config.php'), 'utf8')).toBe('<?php // secrets');
    // Builder's folder now: the next publish asks nothing, and backs up nothing.
    expect(await publish(c)).toMatchObject({ ok: true });
  });

  it('publishes into a subfolder beside the old site without asking, keeping the password and the accepted host key', async () => {
    const at = await site();
    const { c, host, served } = at;
    mkdirSync(served(), { recursive: true });
    writeFileSync(join(served(), 'index.php'), '<?php // WordPress');
    const was = await trusted(at);
    expect(await publish(c)).toMatchObject({ ok: false, code: 'existing-site' });

    // The Public URL follows the subfolder, as Site details says it.
    expect(
      await c.apply({ operations: [{ type: 'site.update', baseUrl: 'https://books.co.za/new' }] }, { label: 'Public URL' })
    ).toMatchObject({ ok: true });
    // A folder that isn't there is refused, unless it is the subfolder the author was asked to choose.
    expect(
      await c.hostingSetWebServer({
        ...at.request({ folder: 'public_html/new', publicUrl: 'https://books.co.za/new' }),
        password: undefined
      })
    ).toMatchObject({ ok: false, code: 'not-found', canMakeFolder: true });
    expect(existsSync(served('public_html/new'))).toBe(false);
    // Nor is one whose parent isn't there either, which can't be made: nothing is offered.
    const deeper = await c.hostingSetWebServer({
      ...at.request({ folder: 'public_html/gone/new', publicUrl: 'https://books.co.za/new' }),
      password: undefined
    });
    expect(deeper).toMatchObject({ ok: false, code: 'not-found' });
    expect(deeper).not.toHaveProperty('canMakeFolder');
    const sub = await c.hostingSetWebServer({
      ...at.request({ folder: 'public_html/new', publicUrl: 'https://books.co.za/new', makeFolder: true }),
      password: undefined
    });
    expect(statSync(served('public_html/new')).isDirectory()).toBe(true);
    expect(sub).toMatchObject({
      ok: true,
      binding: { siteId: 'public_html/new', siteName: 'books.co.za/new', server: { trustedFingerprint: host.fingerprint } }
    });
    if (!sub.ok || !sub.binding) throw new Error('not bound');
    expect(sub.binding.id).not.toBe(was.id);
    expect(await publish(c)).toMatchObject({ ok: true, receipt: { url: 'https://books.co.za/new' } });
    expect(filesIn(served('public_html/new'))).toEqual(expect.arrayContaining(['index.html', '.htaccess']));
    expect(readFileSync(join(served('public_html/new'), '.htaccess'), 'utf8')).toContain('ErrorDocument 404 /new/404.html');
    expect(readFileSync(join(served(), 'index.php'), 'utf8')).toBe('<?php // WordPress');
    // The old target's password went with it; the new one's is kept.
    expect((await c.webServerCredentials.values()).filter((v) => v === PASSWORD)).toHaveLength(1);
  });

  it('stops before connecting when the site’s Public URL is not where the folder is reached, or the site has none', async () => {
    for (const url of ['https://elsewhere.co.za', '']) {
      const at = await site({ url });
      const { c, host } = at;
      expect(await saved(at)).toMatchObject({ ok: true });
      const signedIn = host.signIns.length;
      const r = await publish(c);
      expect(r).toMatchObject({ ok: false, code: 'invalid' });
      if (r.ok) throw new Error('published');
      if (url) expect(r.message).toContain(url);
      expect(r.message).toContain('https://books.co.za');
      expect(host.signIns).toHaveLength(signedIn);
    }
  });

  it('refuses a placeholder, test or local Website address before connecting, for a folder and an app (#4728)', async () => {
    const at = await site();
    const { c, host } = at;
    for (const url of [
      'https://example.com',
      'https://www.example.org/shop',
      'https://studio.test',
      'https://books.invalid',
      'https://localhost'
    ]) {
      const r = await c.hostingSetWebServer(at.request({ publicUrl: url }));
      expect(r).toMatchObject({ ok: false, code: 'invalid' });
      if (r.ok) throw new Error('saved');
      expect(r.message).toMatch(/placeholder address that is nobody’s website|is this computer/);
      expect(r.message).toContain('Enter the address visitors reach the folder at');
    }
    const app = await c.hostingSetWebServer(
      at.request({ mode: 'full', folder: 'apps/books', appRoot: 'apps/books', publicUrl: 'https://example.com' })
    );
    expect(app).toMatchObject({
      ok: false,
      code: 'invalid',
      message: 'example.com is a placeholder address that is nobody’s website. Enter the address visitors reach the app at, such as https://www.yourbusiness.com.'
    });
    expect(host.signIns).toHaveLength(0);
    expect(await c.hostingBinding('static')).toMatchObject({ ok: true, binding: null });
  });

  it('publishes nothing to a folder saved at a placeholder address, with that Public URL or another, naming Website address (#4728)', async () => {
    for (const url of ['https://example.com', 'https://books.co.za']) {
      const at = await site({ url });
      const { c, dir, host } = at;
      const binding = await trusted(at);
      const owner = { projectId: c.snapshot()!.state.manifest.projectId, dir: canonicalDir(dir) };
      await writeDeployBinding(dir, owner, {
        ...binding,
        siteName: 'example.com',
        server: { ...binding.server!, publicUrl: 'https://example.com' }
      });
      const signedIn = host.signIns.length;
      const r = await publish(c);
      expect(r).toMatchObject({ ok: false, code: 'invalid' });
      if (r.ok) throw new Error('published');
      expect(r.message).toBe(
        'The web server folder is reached at https://example.com, and example.com is a placeholder address that is nobody’s website, so nothing was published. Change its Website address under Web server, then publish again.'
      );
      expect(host.signIns).toHaveLength(signedIn);
    }
  });
    const signedIn = host.signIns.length;
    const r = await publish(c);
    expect(r).toMatchObject({ ok: false, code: 'invalid' });
    if (r.ok) throw new Error('published');
    expect(r.message).toContain('example.com is a placeholder address that is nobody’s website');
    expect(r.message).toContain('Website address');
    expect(host.signIns).toHaveLength(signedIn);
  });

  it('accepts a server identity only for the server it was shown for, and asks again on another one', async () => {
    const at = await site();
    const { c, dir, host } = at;
    const binding = await trusted(at);
    const next = await host.changeHostKey();
    const asked = await publish(c);
    expect(asked).toMatchObject({ code: 'untrusted-server', identity: { fingerprint: next, changed: true } });
    // The target's server changed on disk under the same ID before the author said yes: nothing is pinned to it.
    const owner = { projectId: c.snapshot()!.state.manifest.projectId, dir: canonicalDir(dir) };
    const moved = {
      ...binding,
      accountId: `sftp://${host.username}@127.0.0.1:${host.port + 1}`,
      server: { ...binding.server!, port: host.port + 1 }
    };
    await writeDeployBinding(dir, owner, moved);
    expect(await c.hostingTrustServer(binding.id, next)).toMatchObject({ ok: false, code: 'not-bound' });
    expect((await readDeployBinding(dir, owner, 'static'))?.server?.trustedFingerprint).toBe(binding.server!.trustedFingerprint);
    // Accepted for one server, then moved to another server: its identity is asked for again.
    await writeDeployBinding(dir, owner, binding);
    expect(await publish(c)).toMatchObject({ code: 'untrusted-server' });
    expect(await c.hostingTrustServer(binding.id, next)).toMatchObject({ ok: true });
    const other = await startSftpHost({ password: PASSWORD });
    hosts.push(other);
    mkdirSync(join(other.root, 'public_html'));
    // Saved on another server, its own identity is asked for before the password goes there, and nothing changes.
    expect(await c.hostingSetWebServer(at.request({ port: other.port, trustedFingerprint: next }))).toMatchObject({
      ok: false,
      code: 'untrusted-server',
      identity: { fingerprint: other.fingerprint, changed: false }
    });
    expect(other.signIns).toEqual([]);
    expect(await c.hostingBinding('static')).toMatchObject({
      binding: { id: binding.id, server: { port: host.port, trustedFingerprint: next } }
    });
  });

  it('refuses a wrong password or a folder that isn’t there when the server is saved, keeping what was saved before', async () => {
    const at = await site();
    const { c, host, served } = at;
    // A first save: nothing is kept when the password is refused or the folder isn't there.
    const asked = await c.hostingSetWebServer(at.request({ password: 'not-the-password' }));
    if (asked.ok || !('identity' in asked)) throw new Error('expected a host key to accept');
    const refused = await c.hostingSetWebServer(
      at.request({ password: 'not-the-password', trustedFingerprint: asked.identity.fingerprint })
    );
    expect(refused).toMatchObject({ ok: false, code: 'auth-rejected' });
    if (refused.ok) throw new Error('saved');
    expect(refused.message).toContain('refused');
    expect(refused.message).not.toContain('not-the-password');
    const missing = await c.hostingSetWebServer(at.request({ folder: 'pubic_html', trustedFingerprint: asked.identity.fingerprint }));
    expect(missing).toMatchObject({ ok: false, code: 'not-found' });
    if (missing.ok) throw new Error('saved');
    expect(missing.message).toContain('pubic_html');
    expect(host.requests.filter((r) => r.startsWith('MKDIR') || r.startsWith('OPEN '))).toEqual([]);
    expect(existsSync(join(host.root, 'pubic_html'))).toBe(false);
    expect(await c.hostingBinding('static')).toMatchObject({ ok: true, binding: null });
    expect(await c.webServerCredentials.values()).toEqual([]);

    // Saved, then changed (Save changes) with a wrong password: refused, and the target and its password stay.
    const binding = await trusted(at);
    expect(await c.hostingSetWebServer(at.request({ password: 'still-not-it' }))).toMatchObject({ ok: false, code: 'auth-rejected' });
    expect(await c.hostingSetWebServer({ ...at.request({ folder: 'gone' }), password: undefined })).toMatchObject({
      ok: false,
      code: 'not-found'
    });
    expect(await c.hostingBinding('static')).toMatchObject({ binding: { id: binding.id, siteId: 'public_html' } });
    expect(await c.webServerCredentials.values()).toEqual([PASSWORD]);
    // Save changes tests the same way: the saved password still signs in, and the folder still takes files.
    expect(await c.hostingSetWebServer({ ...at.request(), password: undefined })).toMatchObject({
      ok: true,
      existingSite: false,
      binding: { id: binding.id, server: { trustedFingerprint: host.fingerprint } }
    });
    expect(await publish(c)).toMatchObject({ ok: true });
    expect(filesIn(served()).filter((f) => f.includes('siteorigin-write-test-'))).toEqual([]);
  });

  it('writes Test and connect, a browse and each publish to the log, its check, build, upload and outcome as one, and never the password (#3334)', async () => {
    const at = await site();
    const { c, host } = at;
    const log: string[] = [];
    c.webServerLog = (entry) => void log.push(entry);
    await trusted(at);
    expect(await c.hostingBrowseWebServer({ ...at.request(), directory: '.' })).toMatchObject({ ok: true });
    expect(await publish(c)).toMatchObject({ ok: true });
    /** The lines of the last operation named `name`. */
    const lastOf = (name: string) => {
      const id = log
        .filter((l) => l.startsWith(`${name} #`))
        .at(-1)!
        .match(/#\d+/)![0];
      return log.filter((l) => l.startsWith(`${name} ${id} `)).join('\n');
    };
    expect(log.join('\n')).toMatch(/Test and connect #\d+ \+\d+ms host key SHA256:\S+ is new, and not accepted yet: nothing sent/);
    expect(lastOf('Test and connect')).toContain('done: the folder takes files');
    expect(lastOf('browse folders')).toMatch(/list folder: done in \d+ms, 1 entries/);
    const published = lastOf('publish');
    const order = [
      `sftp://127.0.0.1:${host.port}, folder public_html`,
      'publish stage: prepare',
      'look at folder: done',
      'publish stage: build',
      'publish stage: upload',
      'send files: done',
      'done: published'
    ];
    expect(order.map((part) => published.indexOf(part)).every((i, n, all) => i >= 0 && (n === 0 || i > all[n - 1]))).toBe(true);
    // A publish refused at the server says why, as the author is told.
    host.password = 'changed-at-the-host';
    expect(await publish(c)).toMatchObject({ ok: false, code: 'auth-rejected' });
    expect(lastOf('publish')).toMatch(/connection: sign-in refused: /);
    expect(lastOf('publish')).not.toContain('publish stage: build');
    expect(new Set(log.filter((l) => l.startsWith('publish #')).map((l) => l.split(' ')[1])).size).toBe(2);
    expect(lastOf('publish')).toMatch(/not published \(auth-rejected\): The server at 127\.0\.0\.1/);
    expect(log.join('\n')).not.toContain(PASSWORD);
  });

  it('keeps the receipt of a publish that finished while Save changes tested the server', async () => {
    const at = await site();
    const { c } = at;
    await trusted(at);
    expect(await publish(c)).toMatchObject({ ok: true });
    const connect = c.webServerConnect;
    let during: Awaited<ReturnType<typeof publish>> | null = null;
    // The save's sign-in waits for a publish to finish first.
    c.webServerConnect = async (target, signal) => {
      c.webServerConnect = connect;
      during = await publish(c);
      return connect(target, signal);
    };
    const saving = await c.hostingSetWebServer({ ...at.request(), password: undefined });
    if (!during || !(during as { ok: boolean }).ok) throw new Error(`the publish meanwhile failed: ${JSON.stringify(during)}`);
    const deployId = (during as { receipt: { deployId: string } }).receipt.deployId;
    expect(saving).toMatchObject({ ok: true, binding: { receipt: { deployId } } });
    expect(await c.hostingBinding('static')).toMatchObject({ binding: { receipt: { deployId } } });
  });

  it.runIf(FTPS_HOST_AVAILABLE)('keeps a live site live when only how Builder signs in changes, SFTP to FTPS (#3294)', async () => {
    const at = await site();
    const { c, host } = at;
    const was = await trusted(at);
    const first = await publish(c);
    if (!first.ok) throw new Error(first.message);
    // The same account over FTPS, serving the very same folders.
    const ftps = await startFtpsHost({ username: host.username, password: PASSWORD });
    ftpsHosts.push(ftps);
    rmSync(ftps.root, { recursive: true });
    symlinkSync(host.root, ftps.root);
    const over = { protocol: 'ftps' as const, port: ftps.port, password: undefined };
    // Another protocol and port is another server: its identity is asked about again, before the kept password is sent.
    const asked = await c.hostingSetWebServer(at.request(over));
    // Asked as a server new to the target: the host key accepted over SFTP isn't held against FTPS's certificate.
    expect(asked).toMatchObject({ ok: false, code: 'untrusted-server', identity: { fingerprint: ftps.fingerprint, changed: false } });
    expect(ftps.commands.filter((x) => x.startsWith('PASS'))).toEqual([]);
    // Accepted, it signs in with the password kept for the target, and stays the same target with its receipt.
    const set = await c.hostingSetWebServer(at.request({ ...over, trustedFingerprint: ftps.fingerprint }));
    expect(set).toMatchObject({
      ok: true,
      binding: {
        id: was.id,
        connectionId: was.connectionId,
        receipt: { deployId: first.receipt.deployId },
        server: { protocol: 'ftps', port: ftps.port, trustedFingerprint: ftps.fingerprint }
      }
    });
    expect(await c.hostingBinding('static')).toMatchObject({
      ok: true,
      binding: { id: was.id, receipt: { deployId: first.receipt.deployId, publishedAt: first.receipt.publishedAt } }
    });
    // The password moved with it, kept once, for the account it now signs in to.
    expect((await c.webServerCredentials.values()).filter((v) => v === PASSWORD)).toHaveLength(1);
    // Publishing over FTPS needs nothing typed, and sends nothing: the site there is already this one.
    const saving = ftps.commands.length;
    const again = await publish(c);
    expect(again).toMatchObject({ ok: true, firstPublish: false });
    expect(ftps.commands.slice(saving).filter((x) => /^(STOR|APPE) /.test(x))).toEqual([]);

    // Back to SFTP the same way: still the same target, with the identity accepted there asked about again, as new.
    expect(await c.hostingSetWebServer(at.request({ password: undefined }))).toMatchObject({
      ok: false,
      code: 'untrusted-server',
      identity: { fingerprint: host.fingerprint, changed: false }
    });
    const back = await c.hostingSetWebServer(at.request({ password: undefined, trustedFingerprint: host.fingerprint }));
    expect(back).toMatchObject({
      ok: true,
      binding: { id: was.id, receipt: { url: 'https://books.co.za/' }, server: { protocol: 'sftp', port: host.port } }
    });
    expect(await publish(c)).toMatchObject({ ok: true, firstPublish: false });
    // Another user name on the server is not the account the password was kept for: it isn't sent there.
    expect(await c.hostingSetWebServer(at.request({ username: 'someone-else', password: undefined }))).toMatchObject({
      ok: false,
      code: 'invalid'
    });
  });

  it.runIf(FTPS_HOST_AVAILABLE && process.platform !== 'win32' && process.getuid?.() !== 0)(
    'publishes nothing while a change of protocol is saved, and keeps the password for the way that still signs in when it can’t be saved (#3294)',
    async () => {
      const at = await site();
      const { c, dir, host } = at;
      const was = await trusted(at);
      expect(await publish(c)).toMatchObject({ ok: true });
      const ftps = await startFtpsHost({ username: host.username, password: PASSWORD });
      ftpsHosts.push(ftps);
      rmSync(ftps.root, { recursive: true });
      symlinkSync(host.root, ftps.root);
      const over = { protocol: 'ftps' as const, port: ftps.port, password: undefined, trustedFingerprint: ftps.fingerprint };
      expect(await c.hostingSetWebServer(at.request({ ...over, trustedFingerprint: undefined }))).toMatchObject({
        code: 'untrusted-server'
      });
      // Once the password is kept for FTPS, before the target says FTPS: a publish then is refused, and the target can't
      // be written.
      const set = c.webServerCredentials.set.bind(c.webServerCredentials);
      const state = dirname(join(dir, DEPLOY_STATE_FILE));
      let during: Awaited<ReturnType<typeof publish>> | null = null;
      c.webServerCredentials.set = async (...args) => {
        c.webServerCredentials.set = set;
        await set(...args);
        during = await publish(c);
        // Made read-only only while this app holds no claim on the project's lock (a heartbeat's, on a slow run): one held
        // then could not be let go of, and the save would be refused as read-only rather than failing to write.
        const lock = c.session as unknown as { claimMutex: Promise<void> };
        const prior = lock.claimMutex;
        let release!: () => void;
        lock.claimMutex = new Promise<void>((r) => (release = r));
        await prior;
        chmodSync(state, 0o500);
        release();
      };
      try {
        expect(await c.hostingSetWebServer(at.request(over))).toMatchObject({ ok: false, code: 'failed' });
      } finally {
        chmodSync(state, 0o700);
      }
      expect(during).toMatchObject({ ok: false, code: 'busy' });
      // Still SFTP, with its password: the next publish signs in as before, nothing typed again.
      expect(await c.hostingBinding('static')).toMatchObject({ ok: true, binding: { id: was.id, server: { protocol: 'sftp' } } });
      expect(await publish(c)).toMatchObject({ ok: true, firstPublish: false });
    }
  );

  it.runIf(FTPS_HOST_AVAILABLE)(
    'keeps the password for FTPS when the target written over to FTPS could not be confirmed (#3294)',
    async () => {
      const at = await site();
      const { c, host } = at;
      const was = await trusted(at);
      expect(await publish(c)).toMatchObject({ ok: true });
      const ftps = await startFtpsHost({ username: host.username, password: PASSWORD });
      ftpsHosts.push(ftps);
      rmSync(ftps.root, { recursive: true });
      symlinkSync(host.root, ftps.root);
      expect(await c.hostingSetWebServer(at.request({ protocol: 'ftps', port: ftps.port, password: undefined }))).toMatchObject({
        code: 'untrusted-server'
      });
      // The target is written, and then the write is said to have failed (its folder's sync, say).
      const fenced = partOf<{ writeFence(s: unknown): (f: () => Promise<unknown>) => Promise<unknown> }>(c, 'assets');
      const fence = fenced.writeFence.bind(fenced);
      fenced.writeFence = (s) => async (f) => {
        fenced.writeFence = fence;
        await fence(s)(f);
        throw new Error('could not be confirmed');
      };
      expect(
        await c.hostingSetWebServer(
          at.request({ protocol: 'ftps', port: ftps.port, password: undefined, trustedFingerprint: ftps.fingerprint })
        )
      ).toMatchObject({ ok: false, code: 'failed' });
      // It landed: FTPS, with the password it signs in with kept for it.
      expect(await c.hostingBinding('static')).toMatchObject({ ok: true, binding: { id: was.id, server: { protocol: 'ftps' } } });
      expect(await publish(c)).toMatchObject({ ok: true, firstPublish: false });
    }
  );

  it.runIf(FTPS_HOST_AVAILABLE)(
    'asks again before replacing a website found over SFTP once the target signs in over FTPS (#3294)',
    async () => {
      const at = await site();
      const { c, host, served } = at;
      writeFileSync(join(served(), 'index.php'), '<?php // WordPress');
      await trusted(at);
      expect(await publish(c)).toMatchObject({ ok: false, code: 'existing-site' });
      const ftps = await startFtpsHost({ username: host.username, password: PASSWORD });
      ftpsHosts.push(ftps);
      mkdirSync(join(ftps.root, 'public_html'));
      const over = { protocol: 'ftps' as const, port: ftps.port, password: undefined };
      expect(await c.hostingSetWebServer(at.request(over))).toMatchObject({ code: 'untrusted-server' });
      expect(await c.hostingSetWebServer(at.request({ ...over, trustedFingerprint: ftps.fingerprint }))).toMatchObject({ ok: true });
      // The FTPS account's folder of that name holds another website: the word given for the one over SFTP isn't taken for it.
      writeFileSync(join(ftps.root, 'public_html', 'index.html'), '<h1>Another site</h1>');
      expect(await publish(c, { replaceSite: true })).toMatchObject({ ok: false, code: 'existing-site', found: ['index.html'] });
      expect(readFileSync(join(ftps.root, 'public_html', 'index.html'), 'utf8')).toBe('<h1>Another site</h1>');
      // Asked there, it is replaced at the author's word.
      expect(await publish(c, { replaceSite: true })).toMatchObject({ ok: true, backup: { files: 1 } });
    }
  );

  it.runIf(FTPS_HOST_AVAILABLE)('puts the password back for SFTP when keeping it for FTPS fails (#3294)', async () => {
    const at = await site();
    const { c, host } = at;
    await trusted(at);
    expect(await publish(c)).toMatchObject({ ok: true });
    const ftps = await startFtpsHost({ username: host.username, password: PASSWORD });
    ftpsHosts.push(ftps);
    mkdirSync(join(ftps.root, 'public_html'));
    const over = { protocol: 'ftps' as const, port: ftps.port, password: undefined };
    expect(await c.hostingSetWebServer(at.request(over))).toMatchObject({ code: 'untrusted-server' });
    // Kept for FTPS, and then said to have failed (the folder's sync, say).
    const set = c.webServerCredentials.set.bind(c.webServerCredentials);
    c.webServerCredentials.set = async (...args) => {
      c.webServerCredentials.set = set;
      await set(...args);
      throw new Error('could not be confirmed');
    };
    expect(await c.hostingSetWebServer(at.request({ ...over, trustedFingerprint: ftps.fingerprint }))).toMatchObject({
      ok: false,
      code: 'failed'
    });
    expect(await c.hostingBinding('static')).toMatchObject({ ok: true, binding: { server: { protocol: 'sftp' } } });
    expect(await publish(c)).toMatchObject({ ok: true, firstPublish: false });
  });

  it('saves a folder holding a website, saying so, and the first publish still asks before replacing it', async () => {
    const at = await site();
    const { c, served } = at;
    writeFileSync(join(served(), 'index.php'), '<?php // WordPress');
    expect(await saved(at)).toMatchObject({ ok: true, existingSite: true });
    expect(await publish(c)).toMatchObject({ ok: false, code: 'existing-site' });
    expect(readFileSync(join(served(), 'index.php'), 'utf8')).toBe('<?php // WordPress');
  });

  it('never publishes a website holding the password, nor the password of another web server target', async () => {
    const at = await site({ name: `Bookshop ${PASSWORD}` });
    const { c, served } = at;
    await trusted(at);
    const r = await publish(c);
    expect(r).toMatchObject({ ok: false, code: 'secret' });
    expect(JSON.stringify(r)).not.toContain(PASSWORD);
    expect(filesIn(served())).toEqual([]);
    // Another project's web server password, kept for its own target alone, is searched for too.
    const elsewhere = 'another-projects-ftp-password';
    await c.webServerCredentials.set(
      `hb_${'c'.repeat(24)}`,
      { projectId: 'another', dir: '/projects/another', account: 'ftps://shop@ftp.example.com:21', folder: 'public_html' },
      { password: elsewhere }
    );
    expect(await c.apply({ operations: [{ type: 'site.update', name: `Bookshop ${elsewhere}` }] }, { label: 'Rename' })).toMatchObject({
      ok: true
    });
    const again = await publish(c);
    expect(again).toMatchObject({ ok: false, code: 'secret' });
    expect(JSON.stringify(again)).not.toContain(elsewhere);
    expect(filesIn(served())).toEqual([]);
  });

  it('asks for the password again in a copy of the project made outside the app', async () => {
    const at = await site();
    await trusted(at);
    expect(await publish(at.c)).toMatchObject({ ok: true });
    // The credential is kept for this folder alone.
    const copy = temp('copy');
    cpSync(at.dir, copy, { recursive: true });
    await at.c.close();
    const c = new Controller(() => null);
    c.send = () => undefined;
    partOf(c, 'lifecycle').startRuntime = async () => undefined;
    c.pageCheck = async () => ({ status: 'working' });
    controllers.push(c);
    expect((await c.trustAndOpen(copy)).ok).toBe(true);
    await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
    const former = await c.publishingFormer();
    expect(former).toMatchObject({ ok: true, former: { copy: true, host: { provider: 'web-server' } } });
    if (!former.ok || !former.former?.host) throw new Error('no former target');
    expect(
      await c.publishingAdopt({ opening: c.snapshot()!.workspaceKey!, copy: true, host: former.former.host.bindingId, git: null })
    ).toMatchObject({ ok: true, host: true });
    expect(await publish(c)).toMatchObject({ ok: false, code: 'not-connected' });
  });
});

describe('browsing the folders on the author’s own web server (#2660)', () => {
  /** A browse request for the server `at` serves, signed in with its password. */
  const browseOf = (at: Opened, extra: Record<string, unknown> = {}) => ({
    protocol: 'sftp' as const,
    host: '127.0.0.1',
    port: at.host.port,
    username: at.host.username,
    auth: 'password' as const,
    password: PASSWORD,
    ...extra
  });

  it('asks to accept the host key before signing in, then lists the home’s folders and keeps the identity with the target saved', async () => {
    const at = await site();
    const { c, host } = at;
    mkdirSync(join(host.root, 'public_html', 'blog'), { recursive: true });
    mkdirSync(join(host.root, 'mail'));
    mkdirSync(join(host.root, 'Logs'));
    writeFileSync(join(host.root, '.bashrc'), '# not a folder');

    const asked = await c.hostingBrowseWebServer(browseOf(at));
    expect(asked).toMatchObject({
      ok: false,
      code: 'untrusted-server',
      identity: { kind: 'host-key', fingerprint: host.fingerprint, changed: false }
    });
    // Nothing was sent: the password waits for the author's word on the server.
    expect(host.signIns).toEqual([]);

    const home = await c.hostingBrowseWebServer(browseOf(at, { trustedFingerprint: host.fingerprint }));
    expect(home).toEqual({ ok: true, directory: '.', folders: ['Logs', 'mail', 'public_html'], truncated: false });
    expect(await c.hostingBrowseWebServer(browseOf(at, { trustedFingerprint: host.fingerprint, directory: 'public_html' }))).toEqual({
      ok: true,
      directory: 'public_html',
      folders: ['blog'],
      truncated: false
    });
    expect(await c.hostingBrowseWebServer(browseOf(at, { trustedFingerprint: host.fingerprint, directory: 'nowhere' }))).toMatchObject({
      ok: false,
      code: 'not-found'
    });
    expect(
      await c.hostingBrowseWebServer(browseOf(at, { trustedFingerprint: host.fingerprint, directory: 'public_html/../..' }))
    ).toMatchObject({ ok: false, code: 'invalid' });
    // A wrong password is said as such.
    expect(
      await c.hostingBrowseWebServer(browseOf(at, { trustedFingerprint: host.fingerprint, password: 'not-the-password' }))
    ).toMatchObject({ ok: false, code: 'auth-rejected' });

    // Saved with the identity accepted while browsing: the first publish asks nothing more.
    const set = await c.hostingSetWebServer(at.request({ trustedFingerprint: host.fingerprint }));
    expect(set).toMatchObject({ ok: true, binding: { server: { trustedFingerprint: host.fingerprint } } });
    expect(await publish(c)).toMatchObject({ ok: true, receipt: { url: 'https://books.co.za/' } });
    expect(filesIn(at.served())).toEqual(expect.arrayContaining(['index.html', '.htaccess']));
  });

  it('saves with an identity only when that very server showed it to the open project, browsing or saving', async () => {
    const at = await site();
    const { c, host } = at;
    // Never shown: a fingerprint the editor sends is not signed in with. The server is asked, and nothing is saved.
    expect(await c.hostingSetWebServer(at.request({ trustedFingerprint: host.fingerprint }))).toMatchObject({
      ok: false,
      code: 'untrusted-server',
      identity: { fingerprint: host.fingerprint }
    });
    expect(host.signIns).toEqual([]);
    // A fingerprint the server never showed isn't signed in with either.
    const wrong = `SHA256:${'A'.repeat(43)}`;
    expect(await c.hostingSetWebServer(at.request({ trustedFingerprint: wrong }))).toMatchObject({
      ok: false,
      code: 'untrusted-server',
      identity: { fingerprint: host.fingerprint, changed: false }
    });
    expect(host.signIns).toEqual([]);
    expect(await c.hostingBinding('static')).toMatchObject({ binding: null });
    // Shown to a browse: another server (another port) keeps nothing of it, and is asked about its own.
    expect(await c.hostingBrowseWebServer(browseOf(at))).toMatchObject({ code: 'untrusted-server' });
    const other = await startSftpHost({ password: PASSWORD });
    hosts.push(other);
    mkdirSync(join(other.root, 'public_html'));
    expect(await c.hostingSetWebServer(at.request({ port: other.port, trustedFingerprint: host.fingerprint }))).toMatchObject({
      ok: false,
      code: 'untrusted-server',
      identity: { fingerprint: other.fingerprint, changed: false }
    });
    expect(other.signIns).toEqual([]);
    // The server that showed it signs in with it, and keeps it.
    expect(await c.hostingSetWebServer(at.request({ trustedFingerprint: host.fingerprint }))).toMatchObject({
      ok: true,
      binding: { server: { trustedFingerprint: host.fingerprint } }
    });
    expect(host.signIns).toHaveLength(1);
  });

  it('never signs in with an identity the server didn’t show a browse, over the one accepted for the target', async () => {
    const at = await site();
    const { c, host } = at;
    await trusted(at);
    const before = host.signIns.length;
    // The server's key changes: the saved password is never sent on the editor's word for a key nobody was shown.
    const next = await host.changeHostKey();
    expect(await c.hostingBrowseWebServer(browseOf(at, { password: undefined, trustedFingerprint: next }))).toMatchObject({
      ok: false,
      code: 'untrusted-server',
      identity: { fingerprint: next, changed: true }
    });
    expect(host.signIns).toHaveLength(before);
    // Shown, and then accepted: the browse signs in with it, and saving keeps it in place of the old one.
    expect(await c.hostingBrowseWebServer(browseOf(at, { password: undefined, trustedFingerprint: next }))).toMatchObject({ ok: true });
    expect(await c.hostingSetWebServer({ ...at.request({ trustedFingerprint: next }), password: undefined })).toMatchObject({
      ok: true,
      binding: { server: { trustedFingerprint: next } }
    });
  });

  it('keeps nothing a server didn’t show: an accepted identity is dropped once the server shows another', async () => {
    const at = await site();
    const { c, host } = at;
    expect(await c.hostingBrowseWebServer(browseOf(at))).toMatchObject({ code: 'untrusted-server' });
    expect(await c.hostingBrowseWebServer(browseOf(at, { trustedFingerprint: host.fingerprint }))).toMatchObject({ ok: true });
    const before = host.fingerprint;
    const next = await host.changeHostKey();
    expect(await c.hostingBrowseWebServer(browseOf(at, { trustedFingerprint: before }))).toMatchObject({
      code: 'untrusted-server',
      identity: { fingerprint: next }
    });
    // The one accepted before is not signed in with by a later save: the server is asked again, and nothing is saved.
    const signedIn = host.signIns.length;
    expect(await c.hostingSetWebServer(at.request({ trustedFingerprint: before }))).toMatchObject({
      ok: false,
      code: 'untrusted-server',
      identity: { fingerprint: next, changed: false }
    });
    expect(host.signIns).toHaveLength(signedIn);
    expect(await c.hostingBinding('static')).toMatchObject({ binding: null });
    // The one shown now is, once accepted: the save signs in with it and keeps it.
    expect(await c.hostingSetWebServer(at.request({ trustedFingerprint: next }))).toMatchObject({
      ok: true,
      binding: { server: { trustedFingerprint: next } }
    });
  });

  it('browses with the password kept for the target on the same account, and never says or lists a password', async () => {
    const at = await site();
    const { c, host, sent } = at;
    // No password given and no target: nothing to sign in with.
    expect(await c.hostingBrowseWebServer(browseOf(at, { password: undefined }))).toMatchObject({ ok: false, code: 'invalid' });
    await trusted(at);
    mkdirSync(join(host.root, 'public_html'), { recursive: true });
    mkdirSync(join(host.root, `backup-${PASSWORD}`));
    // The target's password and accepted host key, for its account: the folder named with the password isn't shown.
    const listed = await c.hostingBrowseWebServer(browseOf(at, { password: undefined }));
    expect(listed).toEqual({ ok: true, directory: '.', folders: ['public_html'], truncated: false });
    // Another user on the same server has no password kept.
    expect(await c.hostingBrowseWebServer(browseOf(at, { password: undefined, username: 'someone-else' }))).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(JSON.stringify(sent)).not.toContain(PASSWORD);
  });

  it('is called off when the project closes', async () => {
    const at = await site();
    const { c } = at;
    let started!: () => void;
    const begun = new Promise<void>((r) => (started = r));
    let seen: AbortSignal | null = null;
    c.webServerConnect = (_target, signal) =>
      new Promise((_resolve, reject) => {
        seen = signal;
        started();
        signal.addEventListener('abort', () => reject(new (class extends Error {})('aborted')), { once: true });
      });
    const browsing = c.hostingBrowseWebServer(browseOf(at));
    await begun;
    await c.close();
    expect(await browsing).toMatchObject({ ok: false });
    expect(seen!.aborted).toBe(true);
  });

  it('calls off Test and connect when the project closes while the server holds back its answer to the probe, saving nothing (#3336)', async () => {
    const at = await site();
    const { c, dir, host } = at;
    // The folder is checked, then the probe's command is never answered, nor even refused.
    host.exec = () => 'withhold';
    const first = await c.hostingSetWebServer(at.request());
    if (first.ok || !('identity' in first)) throw new Error('expected the host key to be asked about');
    const saving = c.hostingSetWebServer(at.request({ trustedFingerprint: first.identity.fingerprint }));
    await vi.waitFor(() => expect(host.commands).toHaveLength(1));
    // Called off at once, not when the probe's own deadline (10 s) gives up on the command.
    const closing = Date.now();
    await c.close();
    expect(await saving).toMatchObject({ ok: false, code: 'closed' });
    expect(Date.now() - closing).toBeLessThan(5000);
    expect(existsSync(join(dir, DEPLOY_STATE_FILE))).toBe(false);
    expect(await c.webServerCredentials.values()).toEqual([]);
    // The test file went before the probe began, and the connection with the project.
    expect(filesIn(at.served())).toEqual([]);
    await vi.waitFor(() => expect(host.connections()).toBe(0));
  });

  it('calls off Test and connect when the project closes, saving nothing', async () => {
    const at = await site();
    const { c, dir } = at;
    let started!: () => void;
    const begun = new Promise<void>((r) => (started = r));
    let seen: AbortSignal | null = null;
    c.webServerConnect = (_target, signal) =>
      new Promise((_resolve, reject) => {
        seen = signal;
        started();
        signal.addEventListener('abort', () => reject(new (class extends Error {})('aborted')), { once: true });
      });
    const saving = c.hostingSetWebServer(at.request());
    await begun;
    await c.close();
    expect(await saving).toMatchObject({ ok: false, code: 'closed' });
    expect(seen!.aborted).toBe(true);
    expect(existsSync(join(dir, DEPLOY_STATE_FILE))).toBe(false);
  });
});

/**
 * A site with a server published to a Node.js app already set up in cPanel's Setup Node.js App (#3339), against a local
 * SFTP server: the target is kept for the full site beside the static site's, the app's folder is never made, and a
 * publish builds the site with adapter-node, uploads it into the app's folder as a static site goes up, asks the app to
 * restart, then checks the site at its address.
 */
describe('publishing a site with a server to a Node.js app on the author’s own web server', () => {
  const APP = 'apps/books';
  /**
   * The site with a server, built by the fixture's adapter-node and checked live by a fake, with the app's folder made as
   * cPanel makes it. The live app restarts as Passenger does, at the first request after its restart file is written,
   * reading the release named in its folder then (as the startup file does), and answers a release check as the
   * startup file does; until it first restarts, cPanel's stub answers. `runtime.stuck` keeps it from restarting: a
   * restart asked for meanwhile is lost, as Passenger never saw it. `runtime.hold` holds a release check's answer.
   */
  async function appSite() {
    const at = await site();
    const builder = fixtureServerBuilder();
    // Each request the check of the live site makes, with whether the app had been asked to restart by then.
    const restartedAtCheck: boolean[] = [];
    const runtime: { stuck: boolean; running: AppRelease | null; restarts: number; hold: Promise<void> | null } = {
      stuck: false,
      running: null,
      restarts: 0,
      hold: null
    };
    const live = fakeLiveSite(async (path, init) => {
      restartedAtCheck.push(existsSync(join(at.host.root, APP, NODE_APP_RESTART_FILE)));
      const asked = at.host.requests.filter((rq) => rq === `OPEN w /${APP}/${NODE_APP_RESTART_FILE}`).length;
      if (asked !== runtime.restarts) {
        runtime.restarts = asked;
        const file = join(at.host.root, APP, NODE_APP_RELEASE_FILE);
        if (!runtime.stuck) runtime.running = readReleaseFile(existsSync(file) ? readFileSync(file) : null);
      }
      if (init?.method === 'OPTIONS') {
        await runtime.hold;
        const question = new Headers(init.headers).get(NODE_APP_RELEASE_HEADER);
        const signed = runtime.running && question ? releaseAnswer(runtime.running, question) : null;
        return new Response(runtime.running ? null : 'It works!', {
          status: runtime.running ? 204 : 200,
          headers: signed ? { [NODE_APP_RELEASE_HEADER]: signed } : {}
        });
      }
      return path.includes('/siteorigin-check-')
        ? new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } })
        : new Response('<!doctype html><title>Page</title>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    });
    at.c.hostingServerBuilder = builder;
    at.c.hostingSmoke = { fetch: live.fetch, budgetMs: 0, releaseBudgetMs: 0, backoffMs: [0] };
    expect((await at.c.apply({ operations: [{ type: 'site.update', deployTarget: 'node' }] })).ok).toBe(true);
    mkdirSync(join(at.host.root, APP), { recursive: true });
    // cPanel's own: the startup file's stub, and the link to the app's packages.
    writeFileSync(
      join(at.host.root, APP, WEB_SERVER_STARTUP_FILE),
      "require('http').createServer((q, r) => r.end('It works!')).listen(process.env.PORT);\n"
    );
    mkdirSync(join(at.host.root, APP, 'node_modules'));
    writeFileSync(join(at.host.root, APP, 'node_modules', 'kept.js'), 'cPanel’s');
    const app = (extra: Partial<WebServerBindingRequest> = {}) =>
      at.request({
        mode: 'full',
        folder: APP,
        appRoot: APP,
        publicUrl: 'https://books.co.za',
        trustedFingerprint: at.host.fingerprint,
        ...extra
      });
    return { ...at, builder, live, restartedAtCheck, runtime, app };
  }
  /**
   * The author's word that the app is set up in cPanel (#3343), as the target's card gives it: the local SFTP server runs
   * no commands, so Builder can't see its Node.js apps, and the author sets the app up.
   */
  const confirmApp = async (c: Opened['c']) => {
    const now = await c.hostingBinding('full');
    if (!now.ok || !now.binding) throw new Error('not bound');
    const r = await c.hostingConfirmWebServerApp(now.binding.id, webServerAppSetupKey(now.binding));
    if (!r.ok) throw new Error(r.message);
    return r.binding!;
  };
  /** Publish the site with a server to its target, as the editor confirms it. */
  const publishFull = async (c: Opened['c'], extra: { replaceSite?: true } = {}) => {
    const now = await c.hostingBinding('full');
    if (!now.ok || !now.binding) throw new Error('not bound');
    return c.hostingPublish({ bindingId: now.binding.id, mode: 'full', id: `pub-${Math.random()}`, ...extra });
  };

  it('keeps the app as the full site’s target beside the static site’s folder, and never makes or takes an app folder it can’t open', async () => {
    const at = await appSite();
    const { c, host } = at;
    const status = await c.hostingStatus();
    expect(status.ok && status.connections.find((h) => h.provider === 'web-server')).toMatchObject({
      capabilities: { targets: { folder: { modes: ['static'] }, app: { modes: ['full'] } } }
    });
    const folder = await trusted(at);
    // Not an address cPanel's Setup Node.js App gives, nor an app's folder without its root.
    expect(await c.hostingSetWebServer(at.app({ publicUrl: 'https://books.co.za:3000' }))).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingSetWebServer(at.app({ appRoot: undefined }))).toMatchObject({ ok: false, code: 'invalid' });
    // Never made: cPanel makes the app's folder with the app.
    expect(await c.hostingSetWebServer(at.app({ folder: 'apps/gone', appRoot: 'apps/gone', makeFolder: true }))).toMatchObject({
      ok: false,
      code: 'invalid',
      message: expect.stringContaining('Setup Node.js App')
    });
    const missing = await c.hostingSetWebServer(at.app({ folder: 'apps/gone', appRoot: 'apps/gone' }));
    // The host report found before stopping goes with the error, so it can be copied (#4241).
    expect(missing).toMatchObject({ ok: false, code: 'not-found', message: appFolderMissingMessage('apps/gone') });
    expect(missing).toHaveProperty(
      'hostReport.text',
      expect.stringContaining('The app’s folder: not found, so Test and connect stopped there')
    );
    expect(existsSync(join(host.root, 'apps/gone'))).toBe(false);
    expect(host.requests.filter((r) => r.startsWith('MKDIR'))).toEqual([]);

    // Saved with the password the static site's target keeps for the same account: none typed again.
    const set = await c.hostingSetWebServer({ ...at.app(), password: undefined });
    expect(set).toMatchObject({
      ok: true,
      binding: {
        provider: 'web-server',
        kind: 'app',
        mode: 'full',
        siteId: APP,
        app: { root: APP, startupFile: WEB_SERVER_STARTUP_FILE, minNode: NODE_SERVER_MIN_VERSION },
        server: { folder: APP, publicUrl: 'https://books.co.za', trustedFingerprint: host.fingerprint }
      }
    });
    expect(await c.hostingBinding('static')).toMatchObject({ ok: true, binding: { id: folder.id, kind: 'folder', siteId: 'public_html' } });
    expect(await c.hostingBinding('full')).toMatchObject({ ok: true, binding: { kind: 'app', siteId: APP } });
    // cPanel's stub startup file is no app of the author's own: nothing to ask about.
    expect(set.ok && set.existingSite).toBe(false);
  });

  it('builds with adapter-node, uploads into the app’s folder, restarts the app and checks the site at its address', async () => {
    const at = await appSite();
    const { c, host, builder, live } = at;
    await trusted(at);
    const saved = await c.hostingSetWebServer({ ...at.app(), password: undefined });
    if (!saved.ok) throw new Error(saved.message);
    await confirmApp(c);
    const r = await publishFull(c);
    expect(r).toMatchObject({
      ok: true,
      firstPublish: true,
      receipt: { url: 'https://books.co.za/', kind: 'app', mode: 'full', smoke: { status: 'passed' } }
    });
    if (!r.ok) throw new Error(r.message);
    expect(builder.calls.map((b) => b.provider)).toEqual(['web-server']);
    const root = join(host.root, APP);
    const up = filesIn(root);
    expect(up).toEqual(
      expect.arrayContaining([
        WEB_SERVER_STARTUP_FILE,
        'package.json',
        'index.js',
        'handler.js',
        'adapter-node.js',
        'server/handler.js',
        'prerendered/index.html',
        'prerendered/about/index.html',
        'client/_app/immutable/app.js',
        NODE_APP_RESTART_FILE,
        '.siteorigin-publish.json'
      ])
    );
    expect(readFileSync(join(root, WEB_SERVER_STARTUP_FILE), 'utf8')).toContain("import('./index.js')");
    expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))).toMatchObject({
      type: 'module',
      engines: { node: `>=${NODE_SERVER_MIN_VERSION}` }
    });
    // cPanel's stub was backed up before it was replaced, and the rest of what cPanel keeps there is as it was.
    expect(r.backup?.files).toBe(1);
    expect(readFileSync(join(root, 'node_modules', 'kept.js'), 'utf8')).toBe('cPanel’s');
    // No static site's files: no .htaccess of Builder's, nothing in public_html.
    expect(up).not.toContain('.htaccess');
    expect(filesIn(at.served())).toEqual([]);
    // The app asked to restart after the record of the files was final, then the site checked at its address.
    const order = host.requests
      .filter((rq) => rq.includes(`/${APP}/.siteorigin-publish.json`) || rq.includes(`/${APP}/${NODE_APP_RESTART_FILE}`))
      .map((rq) => rq.replace(/ \/.*\//, ' '));
    expect(order.lastIndexOf(`OPEN w ${NODE_APP_RESTART_FILE.split('/').pop()}`)).toBe(order.length - 1);
    expect(live.calls[0].url).toBe('https://books.co.za/');
    expect(at.restartedAtCheck.length).toBeGreaterThan(0);
    expect(at.restartedAtCheck.every(Boolean)).toBe(true);
    expect(await c.hostingBinding('full')).toMatchObject({
      ok: true,
      binding: { receipt: { deployId: r.receipt.deployId, smoke: { status: 'passed' } } }
    });
    // The static site's target saved again leaves the app's, and the receipt of what is live there, as they were.
    expect(await c.hostingSetWebServer({ ...at.request(), password: undefined })).toMatchObject({ ok: true, binding: { kind: 'folder' } });
    expect(await c.hostingBinding('full')).toMatchObject({
      ok: true,
      binding: { id: saved.binding!.id, receipt: { deployId: r.receipt.deployId } }
    });

    // The app answered as the release this publish named in its folder, before anything else was asked of it.
    expect(live.calls[0].init?.method).toBe('OPTIONS');
    expect(r.receipt.smoke?.checks[0]).toEqual({ kind: 'release', result: 'passed', path: '/' });
    const named = readReleaseFile(readFileSync(join(root, NODE_APP_RELEASE_FILE)));
    expect(named).toMatchObject({ deployId: r.receipt.deployId });
    // Named once the record of the files is final, and before the app is asked to restart.
    const named_at = host.requests.indexOf(`OPEN w /${APP}/${NODE_APP_RELEASE_FILE}`);
    expect(
      host.requests.findLastIndex((rq) => rq.startsWith('RENAME ') && rq.endsWith(` -> /${APP}/.siteorigin-publish.json`))
    ).toBeGreaterThan(-1);
    expect(named_at).toBeGreaterThan(
      host.requests.findLastIndex((rq) => rq.startsWith('RENAME ') && rq.endsWith(` -> /${APP}/.siteorigin-publish.json`))
    );
    expect(named_at).toBeLessThan(host.requests.indexOf(`OPEN w /${APP}/${NODE_APP_RESTART_FILE}`));

    // Again, with nothing changed: no file sent again, and the app still asked to restart, as a release of its own
    // with the key the folder keeps.
    const restarted = statSync(join(root, NODE_APP_RESTART_FILE)).mtimeMs;
    const before = host.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    const again = await publishFull(c);
    expect(again).toMatchObject({ ok: true, firstPublish: false, receipt: { smoke: { status: 'passed' } } });
    const opened = host.requests.slice(before).filter((rq) => rq.startsWith('OPEN w '));
    expect(opened.filter((rq) => !rq.includes('.siteorigin-publish.json'))).toEqual([
      `OPEN w /${APP}/${NODE_APP_RELEASE_FILE}`,
      `OPEN w /${APP}/${NODE_APP_RESTART_FILE}`
    ]);
    expect(statSync(join(root, NODE_APP_RESTART_FILE)).mtimeMs).toBeGreaterThan(restarted);
    const renamed = readReleaseFile(readFileSync(join(root, NODE_APP_RELEASE_FILE)));
    expect(renamed).toMatchObject({ key: named!.key, deployId: again.ok ? again.receipt.deployId : '' });
    expect(renamed!.release).not.toBe(named!.release);
    // The record of the files names the publish they are now, though none was sent.
    expect(JSON.parse(readFileSync(join(root, '.siteorigin-publish.json'), 'utf8'))).toMatchObject({
      deployId: again.ok ? again.receipt.deployId : ''
    });
  });

  it('says the upload finished while the app still runs the release before, and restarts it to check again with nothing sent (#3340)', async () => {
    const at = await appSite();
    const { c, host, runtime } = at;
    const root = join(host.root, APP);
    await trusted(at);
    const saved = await c.hostingSetWebServer({ ...at.app(), password: undefined });
    if (!saved.ok || !saved.binding) throw new Error('not bound');
    await confirmApp(c);
    const first = await publishFull(c);
    if (!first.ok) throw new Error(first.message);
    const before = runtime.running;

    // Changed and published again, but Passenger hasn't restarted the app: the release before still answers.
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Harbour Lane Books' }] })).ok).toBe(true);
    runtime.stuck = true;
    const calls = at.live.calls.length;
    const r = await publishFull(c);
    expect(r).toMatchObject({
      ok: false,
      code: 'smoke-failed',
      receipt: {
        kind: 'app',
        smoke: {
          status: 'failed',
          checks: [{ kind: 'release', result: 'failed', path: '/', answer: 'the previous version' }],
          asks: { mount: '', page: '/' }
        }
      }
    });
    if (r.ok || !('receipt' in r) || !r.receipt) throw new Error('no receipt');
    expect(r.message).toBe(
      'The upload finished, but the app still runs the previous version, so visitors don’t get the new one. In cPanel’s Setup Node.js App, choose Stop app, then Start app straight after it (the site is down between the two), then choose Restart app and check again.'
    );
    // Nothing else was asked of the release before: a check of it would pass for the new one.
    expect(at.live.calls.slice(calls).every((call) => call.init?.method === 'OPTIONS')).toBe(true);
    expect(runtime.running).toBe(before);
    expect(await c.hostingBinding('full')).toMatchObject({
      ok: true,
      binding: { receipt: { deployId: r.receipt.deployId, smoke: { status: 'failed', asks: { mount: '', page: '/' } } } }
    });
    expect(c.snapshot()!.publishStatus?.hostTarget?.checkFailed).toContain('still runs the previous version');
    // Edited since: an old address added, which that publish never had. It is no part of checking that publish.
    expect((await c.apply({ operations: [{ type: 'redirect.add', from: '/old/', to: '/' }] })).ok).toBe(true);

    // Restarted and checked again while it still hasn't: only the restart file is written, and it is said again.
    const sent = host.requests.length;
    const still = await c.hostingRestartApp({ bindingId: saved.binding.id, id: 'restart-1' });
    expect(still).toMatchObject({
      ok: false,
      code: 'smoke-failed',
      receipt: { deployId: r.receipt.deployId, smoke: { status: 'failed', checks: [{ kind: 'release', answer: 'the previous version' }] } }
    });
    expect(
      host.requests
        .slice(sent)
        .filter((rq) => rq.startsWith('OPEN w ') || rq.startsWith('RENAME') || rq.startsWith('REMOVE') || rq.startsWith('MKDIR'))
    ).toEqual([`OPEN w /${APP}/${NODE_APP_RESTART_FILE}`]);
    // The restart asked for while it was stuck is lost: the next one asks again.
    expect(runtime.running).toBe(before);

    // Once it restarts, it answers as that publish's release, and the site is checked as that publish would have.
    runtime.stuck = false;
    const checked = await c.hostingRestartApp({ bindingId: saved.binding.id, id: 'restart-2' });
    expect(checked).toMatchObject({
      ok: true,
      firstPublish: false,
      receipt: {
        deployId: r.receipt.deployId,
        revision: r.receipt.revision,
        publishedAt: r.receipt.publishedAt,
        smoke: { status: 'passed' }
      }
    });
    if (!checked.ok) throw new Error(checked.message);
    expect(checked.receipt.smoke?.checks.map((ch) => `${ch.kind} ${ch.result}`)).toEqual([
      'release passed',
      'page passed',
      'not-found passed',
      'redirect skipped',
      'endpoint skipped'
    ]);
    expect(runtime.running?.release).toBe(readReleaseFile(readFileSync(join(root, NODE_APP_RELEASE_FILE)))?.release);
    expect(await c.hostingBinding('full')).toMatchObject({
      ok: true,
      binding: { receipt: { deployId: r.receipt.deployId, smoke: { status: 'passed' } } }
    });
    expect(c.snapshot()!.publishStatus?.hostTarget?.checkFailed).toBeUndefined();
    // With no app waiting to restart, nothing is asked of the server.
    const idle = host.requests.length;
    expect(await c.hostingRestartApp({ bindingId: saved.binding.id })).toMatchObject({ ok: false, code: 'invalid' });
    expect(host.requests.length).toBe(idle);
  });

  it('keeps what is still to ask before the app is asked, so a project closed while it restarts can restart it and check again (#3340)', async () => {
    const at = await appSite();
    const { c, runtime } = at;
    await trusted(at);
    const saved = await c.hostingSetWebServer({ ...at.app(), password: undefined });
    if (!saved.ok || !saved.binding) throw new Error('not bound');
    await confirmApp(c);
    let answer = () => undefined as void;
    runtime.hold = new Promise<void>((resolve) => (answer = resolve));
    const publishing = publishFull(c);
    await vi.waitFor(() => expect(at.live.calls.length).toBeGreaterThan(0), { timeout: 30_000 });
    // As the project has it while the app is asked: not checked yet, with what is still to ask, and a restart to offer.
    const kept = await readDeployBinding(at.dir, { projectId: c.snapshot()!.state.manifest.projectId, dir: canonicalDir(at.dir) }, 'full');
    expect(kept?.receipt?.smoke).toEqual({ status: 'interrupted', checks: [], asks: { mount: '', page: '/' } });
    expect(appRestartPending(kept?.receipt)).toBe(true);
    answer();
    expect(await publishing).toMatchObject({ ok: true, receipt: { smoke: { status: 'passed' } } });
    expect(await c.hostingBinding('full')).toMatchObject({ ok: true, binding: { receipt: { smoke: { status: 'passed' } } } });
    const after = await c.hostingBinding('full');
    expect(after.ok && appRestartPending(after.binding?.receipt)).toBe(false);
  });

  it('never restarts an app whose folder no longer holds just what the publish that is waiting put there (#3340)', async () => {
    const at = await appSite();
    const { c, host, runtime } = at;
    const root = join(host.root, APP);
    await trusted(at);
    const saved = await c.hostingSetWebServer({ ...at.app(), password: undefined });
    if (!saved.ok || !saved.binding) throw new Error('not bound');
    await confirmApp(c);
    runtime.stuck = true;
    const r = await publishFull(c);
    expect(r).toMatchObject({ ok: false, code: 'smoke-failed', receipt: { smoke: { checks: [{ kind: 'release', answer: 'HTTP 200' }] } } });
    const restartFile = join(root, NODE_APP_RESTART_FILE);
    const restartedAt = statSync(restartFile).mtimeMs;
    const named = readFileSync(join(root, NODE_APP_RELEASE_FILE));
    // Another publish (of another copy of the project, say) has named its own release there since.
    writeFileSync(
      join(root, NODE_APP_RELEASE_FILE),
      JSON.stringify({ ...JSON.parse(named.toString('utf8')), deployId: 'ws_0123456789abcdef' })
    );
    const touched = () => host.requests.filter((rq) => /^(OPEN w|RENAME|REMOVE|MKDIR|TRUNCATE) /.test(rq)).length;
    const untouched = touched();
    const refused = await c.hostingRestartApp({ bindingId: saved.binding.id, id: 'restart-1' });
    expect(refused).toMatchObject({ ok: false, code: 'failed', message: expect.stringContaining('wasn’t asked to restart') });
    expect(statSync(restartFile).mtimeMs).toBe(restartedAt);
    expect(touched()).toBe(untouched);
    // Nor once its release file is gone, or its record of the files is unfinished.
    rmSync(join(root, NODE_APP_RELEASE_FILE));
    expect(await c.hostingRestartApp({ bindingId: saved.binding.id })).toMatchObject({ ok: false, code: 'failed' });
    writeFileSync(join(root, NODE_APP_RELEASE_FILE), named);
    const record = JSON.parse(readFileSync(join(root, '.siteorigin-publish.json'), 'utf8'));
    writeFileSync(join(root, '.siteorigin-publish.json'), JSON.stringify({ ...record, pending: { phase: 'staging', puts: {} } }));
    expect(await c.hostingRestartApp({ bindingId: saved.binding.id })).toMatchObject({ ok: false, code: 'failed' });
    expect(statSync(restartFile).mtimeMs).toBe(restartedAt);
    expect(touched()).toBe(untouched);
    // As it was: restarted.
    writeFileSync(join(root, '.siteorigin-publish.json'), JSON.stringify(record));
    runtime.stuck = false;
    expect(await c.hostingRestartApp({ bindingId: saved.binding.id })).toMatchObject({
      ok: true,
      receipt: { smoke: { status: 'passed' } }
    });
  });

  it('says a publish whose app couldn’t be asked to restart as unconfirmed, with the new version on the server', async () => {
    const at = await appSite();
    const { c, host } = at;
    await trusted(at);
    const saved = await c.hostingSetWebServer({ ...at.app(), password: undefined });
    if (!saved.ok) throw new Error(saved.message);
    await confirmApp(c);
    // Where cPanel keeps the app's tmp folder, a file.
    writeFileSync(join(host.root, APP, 'tmp'), 'not a folder');
    const r = await publishFull(c);
    expect(r).toMatchObject({ ok: false, code: 'outcome-unknown' });
    expect((r as { message: string }).message).toMatch(
      /^The new version is on the server, but SiteOrigin Builder couldn’t ask the app to restart \(tmp in the app’s folder is not a plain folder\)/
    );
    expect(readFileSync(join(host.root, APP, 'prerendered/index.html'), 'utf8')).toContain('Built');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'says an app folder the server refuses this account as one the connection can’t open, never the server’s reply',
    async () => {
      const at = await appSite();
      const { c, host } = at;
      await trusted(at);
      mkdirSync(join(host.root, 'apps/locked'));
      chmodSync(join(host.root, 'apps/locked'), 0o000);
      try {
        expect(
          await c.hostingSetWebServer({ ...at.app({ folder: 'apps/locked', appRoot: 'apps/locked' }), password: undefined })
        ).toMatchObject({
          ok: false,
          code: 'not-found',
          message: appFolderMissingMessage('apps/locked')
        });
        // A static site's folder refused the same way is said with the server's reply, as before.
        const refused = await c.hostingSetWebServer({ ...at.request({ folder: 'apps/locked' }), password: undefined });
        expect(refused).toMatchObject({ ok: false, code: 'failed', message: expect.stringContaining('could not be read on the server') });
      } finally {
        chmodSync(join(host.root, 'apps/locked'), 0o755);
      }
    }
  );

  it('signs in to the app with the static site’s password for the very same sign-in alone, and keeps it for the app too', async () => {
    const at = await appSite();
    const { c, host } = at;
    await trusted(at);
    const signIns = host.signIns.length;
    // Another port on the same server is another service: the static site's password is never sent to it.
    expect(await c.hostingSetWebServer({ ...at.app({ port: host.port + 1 }), password: undefined })).toMatchObject({
      ok: false,
      code: 'invalid',
      message: 'Enter the password to sign in with.'
    });
    expect(await c.hostingSetWebServer({ ...at.app({ protocol: 'ftps', port: host.port }), password: undefined })).toMatchObject({
      ok: false,
      code: 'invalid',
      message: 'Enter the password to sign in with.'
    });
    const browse = {
      mode: 'full' as const,
      protocol: 'sftp' as const,
      host: '127.0.0.1',
      username: host.username,
      auth: 'password' as const,
      directory: '.'
    };
    expect(await c.hostingBrowseWebServer({ ...browse, port: host.port + 1 })).toMatchObject({ ok: false, code: 'invalid' });
    expect(host.signIns.length).toBe(signIns);
    // The very same sign-in: browsed and saved with it, with the identity accepted there.
    expect(await c.hostingBrowseWebServer({ ...browse, port: host.port })).toMatchObject({
      ok: true,
      folders: expect.arrayContaining(['apps', 'public_html'])
    });
    const set = await c.hostingSetWebServer({ ...at.app({ trustedFingerprint: undefined }), password: undefined });
    if (!set.ok || !set.binding) throw new Error('not bound');
    expect(set.binding.server?.trustedFingerprint).toBe(host.fingerprint);
    // The app's target found without a password of its own (as in a copy of the project): saved again with the static
    // site's, it is kept for the app's target too.
    const resolve = c.webServerCredentials.resolve.bind(c.webServerCredentials);
    c.webServerCredentials.resolve = async (id, owner) => (id === set.binding!.id ? null : resolve(id, owner));
    const kept = vi.spyOn(c.webServerCredentials, 'set');
    try {
      expect(await c.hostingSetWebServer({ ...at.app(), password: undefined })).toMatchObject({
        ok: true,
        binding: { id: set.binding.id }
      });
      expect(kept.mock.calls.map(([id]) => id)).toEqual([set.binding.id]);
    } finally {
      kept.mockRestore();
      c.webServerCredentials.resolve = resolve;
    }
  });

  it('asks before replacing an app of the author’s own in the folder, and leaves its other files there', async () => {
    const at = await appSite();
    const { c, host } = at;
    const root = join(host.root, APP);
    writeFileSync(join(root, 'package.json'), '{"name":"my-api"}');
    writeFileSync(join(root, 'server.js'), 'listen();');
    await trusted(at);
    const saved = await c.hostingSetWebServer({ ...at.app(), password: undefined });
    expect(saved).toMatchObject({ ok: true, existingSite: true });
    await confirmApp(c);
    const stopped = await publishFull(c);
    expect(stopped).toMatchObject({ ok: false, code: 'existing-site', found: ['package.json'] });
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe('{"name":"my-api"}');
    expect(existsSync(join(root, NODE_APP_RESTART_FILE))).toBe(false);
    expect(await publishFull(c, { replaceSite: true })).toMatchObject({ ok: true });
    expect(readFileSync(join(root, 'server.js'), 'utf8')).toBe('listen();');
    expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))).toMatchObject({ type: 'module' });
    expect(existsSync(join(root, NODE_APP_RESTART_FILE))).toBe(true);
  });

  /**
   * The site with a server, on a cPanel account whose sessions start in /home/books and whose Node.js selector runs apps
   * (#3341): `selector` answers its commands, and nothing is set up in cPanel first.
   */
  async function selectorSite(apps: Record<string, import('./fixtures/cloudlinux-selector').FakeApp> = {}) {
    const at = await site();
    at.host.home = '/home/books';
    mkdirSync(join(at.host.root, 'home/books/public_html'), { recursive: true });
    const selector = fakeSelector({ apps, username: at.host.username });
    at.host.exec = selector.exec;
    const builder = fixtureServerBuilder();
    // The live app restarts as the selector restarts it, reading the release named in its folder then (#3340).
    const runtime: { running: AppRelease | null; restarts: number } = { running: null, restarts: 0 };
    const live = fakeLiveSite(async (path, init) => {
      const asked = selector.changes().filter((cmd) => cmd.startsWith('cloudlinux-selector restart ')).length;
      if (asked !== runtime.restarts) {
        runtime.restarts = asked;
        const file = join(at.host.root, 'home/books', APP, NODE_APP_RELEASE_FILE);
        runtime.running = readReleaseFile(existsSync(file) ? readFileSync(file) : null);
      }
      if (init?.method === 'OPTIONS') {
        const question = new Headers(init.headers).get(NODE_APP_RELEASE_HEADER);
        const signed = runtime.running && question ? releaseAnswer(runtime.running, question) : null;
        return new Response(runtime.running ? null : 'It works!', {
          status: runtime.running ? 204 : 200,
          headers: signed ? { [NODE_APP_RELEASE_HEADER]: signed } : {}
        });
      }
      return path.includes('/siteorigin-check-')
        ? new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } })
        : new Response('<!doctype html><title>Page</title>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    });
    at.c.hostingServerBuilder = builder;
    at.c.hostingSmoke = { fetch: live.fetch, budgetMs: 0, releaseBudgetMs: 0, backoffMs: [0] };
    expect((await at.c.apply({ operations: [{ type: 'site.update', deployTarget: 'node' }] })).ok).toBe(true);
    await trusted(at);
    const app = (extra: Partial<WebServerBindingRequest> = {}) =>
      at.request({
        mode: 'full',
        folder: APP,
        appRoot: APP,
        publicUrl: 'https://books.co.za',
        trustedFingerprint: at.host.fingerprint,
        password: undefined,
        ...extra
      });
    return { ...at, builder, selector, app, root: join(at.host.root, 'home/books', APP) };
  }

  it('sets up the app over SSH where the server’s Node.js selector runs apps, with nothing done in cPanel first (#3341)', async () => {
    const at = await selectorSite();
    const { c, selector, root } = at;
    // Saved with no app's folder yet: the first publish makes it, as the host report says.
    const saved = await c.hostingSetWebServer(at.app());
    expect(saved).toMatchObject({
      ok: true,
      existingSite: false,
      hostReport: { status: 'available' },
      binding: { kind: 'app', app: { root: APP } }
    });
    expect(saved.ok && saved.hostReport.text).toContain('the first publish sets up the app, and makes its folder');
    expect(existsSync(root)).toBe(false);
    const r = await publishFull(c);
    expect(r).toMatchObject({
      ok: true,
      firstPublish: true,
      receipt: { url: 'https://books.co.za/', kind: 'app', smoke: { status: 'passed' } }
    });
    expect(selector.changes()).toEqual([
      `cloudlinux-selector create --json --interpreter nodejs --app-root='${APP}' --domain='books.co.za' --app-uri='' --version='24' --app-mode='production' --startup-file='${WEB_SERVER_STARTUP_FILE}'`,
      `cloudlinux-selector restart --json --interpreter nodejs --app-root='${APP}'`
    ]);
    expect(filesIn(root)).toEqual(
      expect.arrayContaining([WEB_SERVER_STARTUP_FILE, 'package.json', 'prerendered/index.html', '.siteorigin-publish.json'])
    );
    expect(existsSync(join(root, NODE_APP_RESTART_FILE))).toBe(false);
    // The release is named in the app's folder before the selector restarts it, and the app answered as it (#3340).
    expect(r.ok && r.receipt.smoke?.checks[0]).toEqual({ kind: 'release', result: 'passed', path: '/' });
    expect(readReleaseFile(readFileSync(join(root, NODE_APP_RELEASE_FILE)))).toMatchObject({ deployId: r.ok ? r.receipt.deployId : '' });
    // Published again: the app is found as the build needs it, and restarted.
    expect(await publishFull(c)).toMatchObject({ ok: true, firstPublish: false });
    expect(selector.changes().slice(2)).toEqual([`cloudlinux-selector restart --json --interpreter nodejs --app-root='${APP}'`]);
  });

  it('asks before changing an app in the folder that isn’t this project’s, for the app as the author was shown it (#3341)', async () => {
    const theirs = {
      domain: 'books.co.za',
      uri: '',
      version: '20.19.0',
      startup: 'server.js',
      mode: 'production' as const,
      status: 'started' as const
    };
    const at = await selectorSite({ [APP]: theirs });
    const { c, selector, root, builder } = at;
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'server.js'), 'listen();');
    expect(await c.hostingSetWebServer(at.app())).toMatchObject({ ok: true });
    const asked = await publishFull(c);
    expect(asked).toMatchObject({
      ok: false,
      code: 'existing-site',
      message: expect.stringContaining('(Node.js 20.19.0, starting from server.js, at books.co.za, production)')
    });
    expect(builder.calls).toEqual([]);
    expect(selector.changes()).toEqual([]);
    // Changed since the author was shown it: asked again, about the app as it is now.
    selector.apps.set(APP, { ...theirs, version: '22.18.0' });
    expect(await publishFull(c, { replaceSite: true })).toMatchObject({
      ok: false,
      code: 'existing-site',
      message: expect.stringContaining('(Node.js 22.18.0, starting from server.js')
    });
    expect(selector.changes()).toEqual([]);
    expect(await publishFull(c, { replaceSite: true })).toMatchObject({ ok: true });
    expect(selector.apps.get(APP)).toMatchObject({ version: '22.18.0', startup: WEB_SERVER_STARTUP_FILE });
    expect(readFileSync(join(root, 'server.js'), 'utf8')).toBe('listen();');
  });

  /** The full site's target's ID, as the editor names it in a call about its variables. */
  const fullId = async (c: Opened['c']) => {
    const now = await c.hostingBinding('full');
    if (!now.ok || !now.binding) throw new Error('not bound');
    return now.binding.id;
  };

  it('lists, sets and removes the site’s variables on the app the selector keeps, restarting it, and never logs a value (#3342)', async () => {
    const at = await selectorSite();
    const { c, selector, dir } = at;
    const logged: string[] = [];
    c.webServerLog = (entry) => void logged.push(entry);
    const status = await c.hostingStatus();
    expect(status.ok && status.connections.find((h) => h.provider === 'web-server')?.capabilities.targets.app).toMatchObject({ env: true });
    expect(await c.hostingSetWebServer(at.app())).toMatchObject({ ok: true });
    writeFileSync(join(dir, 'src/env-names.json'), JSON.stringify(['API_KEY', 'MAIL_KEY']));
    const id = await fullId(c);
    // No app yet: the first publish sets it up, then its variables are set here.
    expect(await c.hostingEnv(id)).toEqual({ ok: true, setup: 'publish-first', names: ['API_KEY', 'MAIL_KEY'] });
    expect(await c.hostingSetEnv({ bindingId: id, name: 'API_KEY', source: 'entered', value: 'sk_live_early' })).toEqual({
      ok: false,
      code: 'failed',
      message: 'SiteOrigin Builder changes the app’s variables once it has published the site to it. Publish the site, then set API_KEY.'
    });
    expect(selector.changes()).toEqual([]);

    expect(await publishFull(c)).toMatchObject({ ok: true });
    selector.apps.get(APP)!.env = { MAIL_KEY: 'mail-secret-value' };
    expect(await c.hostingEnv(id)).toEqual({
      ok: true,
      variables: [
        { name: 'API_KEY', host: false, local: false },
        { name: 'MAIL_KEY', host: true, local: false }
      ]
    });
    const restarts = selector.changes('restart').length;
    const secret = 'sk_live_9f8e7d6c5b4a';
    expect(await c.hostingSetEnv({ bindingId: id, name: 'API_KEY', source: 'entered', value: secret })).toEqual({
      ok: true,
      variable: { name: 'API_KEY', host: true, local: false }
    });
    expect(selector.apps.get(APP)!.env).toEqual({ MAIL_KEY: 'mail-secret-value', API_KEY: secret });
    expect(selector.changes('restart')).toHaveLength(restarts + 1);
    expect(await c.hostingRemoveEnv({ bindingId: id, name: 'MAIL_KEY' })).toEqual({
      ok: true,
      variable: { name: 'MAIL_KEY', host: false, local: false }
    });
    expect(selector.apps.get(APP)!.env).toEqual({ API_KEY: secret });
    expect(await c.hostingEnv(id)).toEqual({
      ok: true,
      variables: [
        { name: 'API_KEY', host: true, local: false },
        { name: 'MAIL_KEY', host: false, local: false }
      ]
    });

    // A restart the selector refused: set all the same, and the author told to restart the app.
    selector.next.restart = { instead: { stdout: JSON.stringify({ result: 'Passenger is busy' }), code: 1 } };
    expect(await c.hostingSetEnv({ bindingId: id, name: 'MAIL_KEY', source: 'entered', value: 'mail-second-value' })).toEqual({
      ok: true,
      variable: { name: 'MAIL_KEY', host: true, local: false },
      notice:
        'MAIL_KEY is set on the server, but SiteOrigin Builder couldn’t confirm the app restarted, so the live site may not use it yet. Restart the app in cPanel’s Setup Node.js App.'
    });
    selector.next.restart = { instead: { stdout: JSON.stringify({ result: 'Passenger is busy' }), code: 1 } };
    expect(await c.hostingRemoveEnv({ bindingId: id, name: 'MAIL_KEY' })).toEqual({
      ok: true,
      variable: { name: 'MAIL_KEY', host: false, local: false },
      notice:
        'MAIL_KEY is removed from the server, but SiteOrigin Builder couldn’t confirm the app restarted, so the live site may still use it. Restart the app in cPanel’s Setup Node.js App.'
    });
    // Set as asked while another variable changed in cPanel: done, the app left as it is, and the author told to check.
    at.host.exec = (command) => {
      const answer = selector.exec(command);
      if (command.includes('--env-vars=')) selector.apps.get(APP)!.env = { ...selector.apps.get(APP)!.env, API_KEY: 'changed in cPanel' };
      return answer;
    };
    const restartsNow = selector.changes('restart').length;
    expect(await c.hostingSetEnv({ bindingId: id, name: 'MAIL_KEY', source: 'entered', value: 'mail-third-value' })).toEqual({
      ok: true,
      variable: { name: 'MAIL_KEY', host: true, local: false },
      notice:
        'MAIL_KEY is set on the server, but the app’s other variables aren’t as SiteOrigin Builder sent them, so it didn’t restart the app. Check them under the app in cPanel’s Setup Node.js App, then restart the app there.'
    });
    expect(selector.changes('restart')).toHaveLength(restartsNow);
    const text = logged.join('\n');
    expect(text).toMatch(/variables #\d+ \+\d+ms Node\.js selector: set the app’s variables: API_KEY set/);
    for (const value of [PASSWORD, secret, 'mail-secret-value', 'mail-second-value', 'mail-third-value', 'changed in cPanel', '--env-vars'])
      expect(text).not.toContain(value);
  });

  it('names the variables for cPanel’s Setup Node.js App where the server can’t run commands, and changes none (#3342)', async () => {
    const at = await appSite();
    const { c, dir, host } = at;
    await trusted(at);
    expect(await c.hostingSetWebServer({ ...at.app(), password: undefined })).toMatchObject({ ok: true });
    writeFileSync(join(dir, 'src/env-names.json'), JSON.stringify(['API_KEY', 'PUBLIC_MAP_KEY']));
    const id = await fullId(c);
    expect(await c.hostingEnv(id)).toEqual({ ok: true, setup: 'cpanel', names: ['API_KEY', 'PUBLIC_MAP_KEY'] });
    expect(await c.hostingSetEnv({ bindingId: id, name: 'API_KEY', source: 'entered', value: 'sk_live_manual' })).toEqual({
      ok: false,
      code: 'failed',
      message:
        'SiteOrigin Builder can’t set API_KEY on this web server. Add it under the app in cPanel’s Setup Node.js App, then restart the app.'
    });
    expect(await c.hostingRemoveEnv({ bindingId: id, name: 'API_KEY' })).toEqual({
      ok: false,
      code: 'failed',
      message:
        'SiteOrigin Builder can’t remove API_KEY on this web server. Remove it under the app in cPanel’s Setup Node.js App, then restart the app.'
    });
    // Only the probe's shell check was asked of the server, and refused.
    expect(host.commands.every((command) => command.startsWith('/bin/sh -c'))).toBe(true);
  });

  it('never reads or changes a web server’s app variables without the password kept for it (#3342)', async () => {
    const at = await selectorSite();
    const { c, selector } = at;
    expect(await c.hostingSetWebServer(at.app())).toMatchObject({ ok: true });
    const id = await fullId(c);
    expect(await publishFull(c)).toMatchObject({ ok: true });
    writeFileSync(join(at.dir, 'src/env-names.json'), JSON.stringify(['API_KEY']));
    // The password kept for another copy of the project is no password for this one.
    rmSync(join(env.userData, WEB_SERVER_CREDENTIALS_FILE));
    expect(await c.hostingEnv(id)).toMatchObject({
      ok: false,
      code: 'not-connected',
      message: expect.stringContaining('Enter it again under Web server')
    });
    expect(await c.hostingSetEnv({ bindingId: id, name: 'API_KEY', source: 'entered', value: 'sk_live_x' })).toMatchObject({
      ok: false,
      code: 'not-connected'
    });
    expect(selector.changes('set')).toEqual([]);
  });

  it('never takes over another app at the app’s address, saying what is there (#3341)', async () => {
    const at = await selectorSite({
      'apps/old': { domain: 'books.co.za', uri: '', version: '22.18.0', startup: 'server.js', mode: 'production', status: 'started' }
    });
    const refused = await at.c.hostingSetWebServer(at.app());
    expect(refused).toMatchObject({
      ok: false,
      code: 'invalid',
      message: expect.stringMatching(/^books\.co\.za is already the address of another app on the server, in the folder apps\/old /)
    });
    expect(at.selector.changes()).toEqual([]);
  });

  it('shows the Setup Node.js App step where Builder can’t run commands, and publishes once the author says that very app is set up (#3343)', async () => {
    const at = await appSite();
    const { c, host, builder } = at;
    await trusted(at);
    const saved = await c.hostingSetWebServer({ ...at.app(), password: undefined });
    if (!saved.ok) throw new Error(saved.message);
    // The server runs no commands for this account: what it can run is unknown, so the author sets the app up.
    expect(host.commands.length).toBeGreaterThan(0);
    expect(saved.hostReport).toMatchObject({ status: 'unknown', reason: 'no-commands' });
    expect(saved.binding.app).toEqual({
      root: APP,
      startupFile: WEB_SERVER_STARTUP_FILE,
      minNode: NODE_SERVER_MIN_VERSION,
      manualSetup: { confirmed: false },
      nodeUnavailable: null
    });

    // Not until they say so: nothing is signed in to or built, however Publish is pressed.
    const asked = host.requests.length;
    for (const extra of [{}, { replaceSite: true as const }])
      expect(await publishFull(c, extra)).toMatchObject({ ok: false, code: 'invalid', message: WEB_SERVER_APP_SETUP_NEEDED });
    expect(await c.hostingPublish({ bindingId: saved.binding.id, mode: 'full', force: true })).toMatchObject({
      ok: false,
      code: 'invalid',
      message: WEB_SERVER_APP_SETUP_NEEDED
    });
    expect(builder.calls).toEqual([]);
    expect(host.requests.length).toBe(asked);

    // Said for another app (the values shown for another port, address or folder), or another target: not taken.
    for (const shown of [{ port: host.port + 1 }, { publicUrl: 'https://books.co.za/shop' }, { folder: 'apps/other' }])
      expect(
        await c.hostingConfirmWebServerApp(
          saved.binding.id,
          webServerAppSetupKey({ ...saved.binding, server: { ...saved.binding.server!, ...shown } })
        )
      ).toMatchObject({ ok: false, code: 'not-bound' });
    expect(await c.hostingConfirmWebServerApp(`hb_${'f'.repeat(24)}`, webServerAppSetupKey(saved.binding))).toMatchObject({
      ok: false,
      code: 'not-bound'
    });
    expect(await c.hostingConfirmWebServerApp(saved.binding.id, 42)).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingBinding('full')).toMatchObject({ ok: true, binding: { app: { manualSetup: { confirmed: false } } } });

    // Their word for the very app shown: kept, and the next publish goes ahead.
    expect(await confirmApp(c)).toMatchObject({ id: saved.binding.id, app: { manualSetup: { confirmed: true } } });
    expect(await c.hostingBinding('full')).toMatchObject({ ok: true, binding: { app: { manualSetup: { confirmed: true } } } });
    expect(await publishFull(c)).toMatchObject({ ok: true, receipt: { smoke: { status: 'passed' } } });

    // The same app saved again (a new password, nothing else): their word holds.
    expect(await c.hostingSetWebServer(at.app())).toMatchObject({
      ok: true,
      binding: { id: saved.binding.id, app: { manualSetup: { confirmed: true } } }
    });
    // Another app's folder, as cPanel names it: set up again, and asked again.
    mkdirSync(join(host.root, 'apps/other'), { recursive: true });
    const other = await c.hostingSetWebServer({ ...at.app({ folder: 'apps/other', appRoot: 'apps/other' }), password: undefined });
    expect(other).toMatchObject({ ok: true, binding: { app: { root: 'apps/other', manualSetup: { confirmed: false } } } });
    expect(await publishFull(c)).toMatchObject({ ok: false, code: 'invalid', message: WEB_SERVER_APP_SETUP_NEEDED });
  });

  it('asks again for an app reached another way under the same target, and never takes a word given for the way before (#3343)', async () => {
    const at = await appSite();
    const { c, dir, host } = at;
    await trusted(at);
    const saved = await c.hostingSetWebServer({ ...at.app(), password: undefined });
    if (!saved.ok) throw new Error(saved.message);
    // The target as saved for another port of the same server, with the author's word: the same site, so the same ID.
    const owner = { projectId: c.snapshot()!.state.manifest.projectId, dir: canonicalDir(dir) };
    const before = {
      ...saved.binding,
      accountId: `sftp://${host.username}@127.0.0.1:${host.port + 1}`,
      server: { ...saved.binding.server!, port: host.port + 1 },
      app: { ...saved.binding.app!, manualSetup: { confirmed: true } }
    };
    await writeDeployBinding(dir, owner, before);
    const moved = await c.hostingSetWebServer(at.app());
    expect(moved).toMatchObject({
      ok: true,
      binding: { id: saved.binding.id, server: { port: host.port }, app: { manualSetup: { confirmed: false } } }
    });
    // The card shown for the port before, its word given late: not taken for this one.
    expect(await c.hostingConfirmWebServerApp(saved.binding.id, webServerAppSetupKey(before))).toMatchObject({
      ok: false,
      code: 'not-bound'
    });
    expect(await c.hostingBinding('full')).toMatchObject({ ok: true, binding: { app: { manualSetup: { confirmed: false } } } });
    expect(await publishFull(c)).toMatchObject({ ok: false, code: 'invalid', message: WEB_SERVER_APP_SETUP_NEEDED });
  });

  it('asks again for the app once the server shows another identity and the author trusts it (#3343)', async () => {
    const at = await appSite();
    const { c, host } = at;
    await trusted(at);
    const saved = await c.hostingSetWebServer({ ...at.app(), password: undefined });
    if (!saved.ok) throw new Error(saved.message);
    await confirmApp(c);
    // Another server behind the same name, as far as Builder can tell: its app is not known to be set up.
    const next = await host.changeHostKey();
    expect(await publishFull(c)).toMatchObject({ ok: false, code: 'untrusted-server', identity: { fingerprint: next, changed: true } });
    expect(await c.hostingTrustServer(saved.binding.id, next)).toMatchObject({
      ok: true,
      binding: { server: { trustedFingerprint: next }, app: { manualSetup: { confirmed: false } } }
    });
    expect(await publishFull(c)).toMatchObject({ ok: false, code: 'invalid', message: WEB_SERVER_APP_SETUP_NEEDED });
    await confirmApp(c);
    expect(await publishFull(c)).toMatchObject({ ok: true });
  });

  it('says to check the Setup Node.js App step when no app answers at the site’s address after publishing (#3343)', async () => {
    const at = await appSite();
    const { c } = at;
    await trusted(at);
    const saved = await c.hostingSetWebServer({ ...at.app(), password: undefined });
    if (!saved.ok) throw new Error(saved.message);
    await confirmApp(c);
    // No app at the address: Passenger has none to start there, and the server says so, to the question of which
    // release it runs (#3340) too.
    const gone = fakeLiveSite((path) =>
      path.includes('/siteorigin-check-')
        ? new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } })
        : new Response('Service Unavailable', { status: 503, headers: { 'content-type': 'text/html' } })
    );
    c.hostingSmoke = { fetch: gone.fetch, budgetMs: 0, releaseBudgetMs: 0, backoffMs: [0] };
    const r = await publishFull(c);
    expect(r).toMatchObject({ ok: false, code: 'smoke-failed', receipt: { smoke: { status: 'failed' } } });
    const said = (r as { message: string }).message;
    expect(said).toMatch(
      /^The home page didn’t load \(HTTP 503\) when it was checked, so the Node\.js app isn’t answering at that address\. Check the Setup Node\.js App step/
    );
    // The toolbar says the same, from the receipt, until the next publish.
    expect(c.snapshot()!.publishStatus?.hostTarget).toMatchObject({ checkFailed: said });
    // Their word stands: once the app answers, publishing again checks it without asking.
    c.hostingSmoke = { fetch: at.live.fetch, budgetMs: 0, releaseBudgetMs: 0, backoffMs: [0] };
    expect(await publishFull(c)).toMatchObject({ ok: true, receipt: { smoke: { status: 'passed' } } });
    // Published again with the app gone since: said the same way.
    c.hostingSmoke = { fetch: gone.fetch, budgetMs: 0, releaseBudgetMs: 0, backoffMs: [0] };
    const again = await publishFull(c);
    expect(again).toMatchObject({ ok: false, code: 'smoke-failed' });
    expect((again as { message: string }).message).toMatch(
      /^The home page didn’t load \(HTTP 503\) when it was checked, so the Node\.js app isn’t answering at that address\./
    );
  });

  it('says a failed check of an app Builder found it can run as any other (#3343)', async () => {
    // The server runs Node.js apps, and says so: Builder sets the app up itself (#3341), not the author by hand.
    const at = await selectorSite();
    const { c } = at;
    const saved = await c.hostingSetWebServer(at.app());
    expect(saved).toMatchObject({ ok: true, hostReport: { status: 'available' }, binding: { app: { manualSetup: null } } });
    const gone = fakeLiveSite((path) =>
      path.includes('/siteorigin-check-')
        ? new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } })
        : new Response('Service Unavailable', { status: 503, headers: { 'content-type': 'text/html' } })
    );
    c.hostingSmoke = { fetch: gone.fetch, budgetMs: 0, releaseBudgetMs: 0, backoffMs: [0] };
    const r = await publishFull(c);
    expect(r).toMatchObject({ ok: false, code: 'smoke-failed' });
    expect((r as { message: string }).message).not.toContain('Setup Node.js App');
  });

  it('refuses a site with a server on a server that runs no Node.js apps, with why, while its static site still publishes (#3343)', async () => {
    const at = await site();
    const { c, host } = at;
    // SSH runs commands for this account, and CloudLinux's Node.js selector isn't there.
    host.exec = answers({ stdout: shellSays('missing') });
    const folder = await saved(at);
    expect(folder).toMatchObject({ ok: true, binding: { kind: 'folder' }, hostReport: { status: 'unavailable', reason: 'no-selector' } });
    expect(await publish(c)).toMatchObject({ ok: true });

    expect((await c.apply({ operations: [{ type: 'site.update', deployTarget: 'node' }] })).ok).toBe(true);
    c.hostingServerBuilder = fixtureServerBuilder();
    const app = (extra: Partial<WebServerBindingRequest> = {}) =>
      at.request({ mode: 'full', folder: APP, appRoot: APP, trustedFingerprint: host.fingerprint, password: undefined, ...extra });
    const refused = {
      ok: false,
      code: 'unsupported-target',
      message: webServerNodeUnavailableMessage('no-selector'),
      hostReport: { status: 'unavailable', reason: 'no-selector', text: expect.stringContaining('cloudlinux-selector') }
    };
    // No app's folder, as there is no Setup Node.js App to make one: said as that, not as a folder to check. The report
    // says where Test and connect stopped.
    expect(await c.hostingSetWebServer(app())).toEqual({
      ...refused,
      hostReport: {
        ...refused.hostReport,
        text: expect.stringMatching(
          /\nChecks\n- Sign in: done\n- The app’s folder: not found, so Test and connect stopped there\n[^]*cloudlinux-selector/
        )
      }
    });
    mkdirSync(join(host.root, APP), { recursive: true });
    expect(await c.hostingSetWebServer(app())).toEqual(refused);
    expect(await c.hostingBinding('full')).toMatchObject({ ok: true, binding: null });
    expect(await c.hostingBinding('static')).toMatchObject({ ok: true, binding: { kind: 'folder' } });
  });

  it('stops publishing to an app saved before its server was found to run no Node.js apps, until it is saved where it can run (#3343)', async () => {
    const at = await appSite();
    const { c, host, builder } = at;
    await trusted(at);
    const saved = await c.hostingSetWebServer({ ...at.app(), password: undefined });
    if (!saved.ok) throw new Error(saved.message);
    await confirmApp(c);
    // The host has since turned Node.js apps off: Test and connect finds them so, over SSH, and refuses.
    host.exec = answers({ stdout: shellSays('missing') });
    expect(await c.hostingSetWebServer({ ...at.app(), password: undefined })).toMatchObject({
      ok: false,
      code: 'unsupported-target',
      message: webServerNodeUnavailableMessage('no-selector')
    });
    // The target saved before keeps why, and nothing more is published to it.
    expect(await c.hostingBinding('full')).toMatchObject({
      ok: true,
      binding: { id: saved.binding.id, app: { nodeUnavailable: 'no-selector', manualSetup: { confirmed: true } } }
    });
    const refused = { ok: false, code: 'unsupported-target', message: webServerNodeUnavailableMessage('no-selector') };
    for (const extra of [{}, { replaceSite: true as const }]) expect(await publishFull(c, extra)).toMatchObject(refused);
    expect(await c.hostingPublish({ bindingId: saved.binding.id, mode: 'full', force: true })).toMatchObject(refused);
    expect(builder.calls).toEqual([]);
    // Saved again where Builder can't see what the server runs (no commands): no longer said to run none, but the
    // author's word that the app is set up is asked for again, there being none when it was last found.
    host.exec = null;
    expect(await c.hostingSetWebServer({ ...at.app(), password: undefined })).toMatchObject({
      ok: true,
      binding: { id: saved.binding.id, app: { nodeUnavailable: null, manualSetup: { confirmed: false } } }
    });
    expect(await publishFull(c)).toMatchObject({ ok: false, code: 'invalid', message: WEB_SERVER_APP_SETUP_NEEDED });
    await confirmApp(c);
    expect(await publishFull(c)).toMatchObject({ ok: true });
  });

  it('starts no publish of the site with a server while Test and connect tests its web server, and uploads nothing to an app found meanwhile to have none (#3343)', async () => {
    const at = await appSite();
    const { c, dir, host, builder } = at;
    await trusted(at);
    const saved = await c.hostingSetWebServer({ ...at.app(), password: undefined });
    if (!saved.ok) throw new Error(saved.message);
    await confirmApp(c);
    // Test and connect started, then Publish while it signs in: the publish waits for what the test finds.
    const connect = c.webServerConnect;
    let during: unknown = null;
    c.webServerConnect = async (target, signal) => {
      c.webServerConnect = connect;
      during = await publishFull(c);
      return connect(target, signal);
    };
    host.exec = answers({ stdout: shellSays('missing') });
    expect(await c.hostingSetWebServer({ ...at.app(), password: undefined })).toMatchObject({ ok: false, code: 'unsupported-target' });
    expect(during).toMatchObject({ ok: false, code: 'busy' });
    expect(builder.calls).toEqual([]);
    // Found to run none while the site builds (kept by another window of it, say): nothing is sent there.
    const owner = { projectId: c.snapshot()!.state.manifest.projectId, dir: canonicalDir(dir) };
    const ready = { ...saved.binding, app: { ...saved.binding.app!, manualSetup: { confirmed: true }, nodeUnavailable: null } };
    await writeDeployBinding(dir, owner, ready);
    c.hostingServerBuilder = fixtureServerBuilder({
      during: () => writeDeployBinding(dir, owner, { ...ready, app: { ...ready.app, nodeUnavailable: 'selector-off' } })
    });
    expect(await publishFull(c)).toMatchObject({
      ok: false,
      code: 'unsupported-target',
      message: webServerNodeUnavailableMessage('selector-off')
    });
    expect(existsSync(join(host.root, APP, 'prerendered'))).toBe(false);
    expect(existsSync(join(host.root, APP, NODE_APP_RESTART_FILE))).toBe(false);
  });

  it('keeps what a static site’s test found the account runs on its full site’s app, until a test finds otherwise (#3343)', async () => {
    const at = await appSite();
    const { c, host } = at;
    await trusted(at);
    const saved = await c.hostingSetWebServer({ ...at.app(), password: undefined });
    if (!saved.ok) throw new Error(saved.message);
    await confirmApp(c);
    // The static site's folder tested on the same account: Node.js apps are found unavailable there.
    host.exec = answers({ stdout: shellSays('missing') });
    expect(await c.hostingSetWebServer({ ...at.request(), password: undefined })).toMatchObject({
      ok: true,
      binding: { kind: 'folder' },
      hostReport: { status: 'unavailable', reason: 'no-selector' }
    });
    expect(await c.hostingBinding('full')).toMatchObject({
      ok: true,
      binding: { id: saved.binding.id, app: { nodeUnavailable: 'no-selector' } }
    });
    expect(await publishFull(c)).toMatchObject({ ok: false, code: 'unsupported-target' });
    // A test that can't tell (no commands) leaves it as it was.
    host.exec = null;
    expect(await c.hostingSetWebServer({ ...at.request(), password: undefined })).toMatchObject({
      ok: true,
      hostReport: { status: 'unknown' }
    });
    expect(await c.hostingBinding('full')).toMatchObject({ ok: true, binding: { app: { nodeUnavailable: 'no-selector' } } });
    // One that finds them running clears it, and the app the author set up publishes again.
    host.exec = answers({ stdout: shellSays('found') }, { stdout: SELECTOR_WITH_APPS });
    const found = await c.hostingSetWebServer({ ...at.request(), password: undefined });
    expect(found).toMatchObject({ ok: true, hostReport: { status: 'available' } });
    expect(await c.hostingBinding('full')).toMatchObject({
      ok: true,
      binding: { app: { nodeUnavailable: null, manualSetup: { confirmed: true } } }
    });
    expect(await publishFull(c)).toMatchObject({ ok: true });
    // The same user's FTPS on that server is the same cPanel account, and takes what SFTP found; an SFTP service at
    // another port of the same name may be another machine, and doesn't.
    const owner = { projectId: c.snapshot()!.state.manifest.projectId, dir: canonicalDir(at.dir) };
    const full = (await c.hostingBinding('full')) as { binding: HostingBinding };
    host.exec = answers({ stdout: shellSays('missing') });
    for (const [other, carried] of [
      [{ protocol: 'ftps' as const, port: 21 }, 'no-selector'],
      [{ port: host.port + 1 }, null]
    ] as const) {
      const server = { ...full.binding.server!, ...other, ...(other.protocol === 'ftps' ? { trustedFingerprint: null } : {}) };
      const elsewhere = {
        ...full.binding,
        accountId: `${server.protocol}://${server.username}@${server.host}:${server.port}`,
        server,
        app: { ...full.binding.app!, nodeUnavailable: null }
      };
      await writeDeployBinding(at.dir, owner, elsewhere);
      expect(await c.hostingSetWebServer({ ...at.request(), password: undefined })).toMatchObject({
        ok: true,
        hostReport: { status: 'unavailable' }
      });
      expect(await c.hostingBinding('full'), JSON.stringify(other)).toMatchObject({
        ok: true,
        binding: { app: { nodeUnavailable: carried } }
      });
    }
  });
});
