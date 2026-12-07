// What one publish's listing learnt of the website's contents (DeployMemo, src/main/hosting/publish.ts): a website
// listed again unchanged is neither hashed twice over nor searched for the user's secrets again, and nothing that
// changed, nor another set of secrets, is ever taken from it.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { DeployMemo, deployBuilt, deployManifest } from '../../src/main/hosting/publish';
import type { DeployFile, HostingProviderAdapter } from '../../src/main/hosting/provider';

const TOKEN = 'host-token-0123456789abcdef';
const SECRET = 'source-secret-9876543210';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A built website in a folder of its own: `files` by path. */
function site(files: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), 'deploy-memo-'));
  dirs.push(root);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

const WEBSITE = {
  'index.html': '<h1>Harbour Lane</h1>',
  'about/index.html': '<p>About &amp; us</p>',
  '_app/app.js': 'console.log(1)',
  '_app/app.js.gz': gzipSync('console.log(1)'),
  'img/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3])
};

/** A host that takes every file it is given, reading each as an upload does. */
function host() {
  const got: { files: DeployFile[]; read: Buffer[] } = { files: [], read: [] };
  const adapter = {
    id: 'netlify',
    capabilities: { targets: {} },
    verifyToken: async () => ({ accounts: [] }),
    listSites: async () => ({ accounts: [], sites: [] }),
    createSite: async () => {
      throw new Error('not here');
    },
    deployFiles: async (_token: string, { files }: { files: DeployFile[] }) => {
      got.files = files;
      for (const f of files) got.read.push(await f.read());
      return { deployId: 'dep-1', url: 'https://harbour.example.com/' };
    }
  } as unknown as HostingProviderAdapter;
  return { adapter, got };
}

const publish = (root: string, memo: DeployMemo, secrets: string[] = [SECRET]) => {
  const { adapter, got } = host();
  return deployBuilt({
    root,
    adapter,
    token: TOKEN,
    accountId: 'acc',
    siteId: 'site',
    secrets,
    signal: new AbortController().signal,
    stage: () => undefined,
    memo
  }).then((r) => ({ r, got }));
};

const sha = (algo: 'sha1' | 'sha256', b: string | Buffer) => createHash(algo).update(b).digest('hex');

describe('what a publish learnt of the website it listed (DeployMemo)', () => {
  it('searches a website listed again unchanged no more, and hands over the same digests', async () => {
    const memo = new DeployMemo();
    const first = await publish(site(WEBSITE), memo);
    expect(first.r).toMatchObject({ ok: true, files: 5 });
    expect(memo.searched).toBe(5);
    // Built again into another folder, the same files: nothing is searched again.
    const again = await publish(site(WEBSITE), memo);
    expect(again.r).toMatchObject({ ok: true, files: 5 });
    expect(memo.searched).toBe(5);
    expect(again.got.files.map((f) => [f.path, f.sha1, f.sha256])).toEqual(first.got.files.map((f) => [f.path, f.sha1, f.sha256]));
    for (const f of again.got.files) {
      const body = WEBSITE[f.path as keyof typeof WEBSITE];
      expect(f.sha1, f.path).toBe(sha('sha1', body));
      expect(f.sha256, f.path).toBe(sha('sha256', body));
    }
  });

  it('searches a file changed since, a file moved, and every file for another set of secrets', async () => {
    const memo = new DeployMemo();
    await publish(site(WEBSITE), memo);
    expect(memo.searched).toBe(5);
    await publish(site({ ...WEBSITE, 'index.html': '<h1>Harbour Lane Studio</h1>' }), memo);
    expect(memo.searched).toBe(6);
    // The same bytes at another path: a name can hold a secret, and a precompressed one is searched unpacked.
    const { 'about/index.html': about, ...rest } = WEBSITE;
    await publish(site({ ...rest, 'index.html': '<h1>Harbour Lane Studio</h1>', 'team/index.html': about }), memo);
    expect(memo.searched).toBe(7);
    // A secret saved since: every file is searched for the new set, then the set is known again.
    await publish(site(WEBSITE), memo, [SECRET, 'another-secret-55555']);
    expect(memo.searched).toBe(12);
    await publish(site(WEBSITE), memo, ['another-secret-55555', SECRET, SECRET]);
    expect(memo.searched).toBe(12);
  });

  it('refuses a file holding a secret every time it is listed, and a file found clean once it holds one', async () => {
    const memo = new DeployMemo();
    const holding = { ...WEBSITE, 'about/index.html': `<p>${SECRET}</p>` };
    for (let i = 0; i < 2; i++) {
      const { r, got } = await publish(site(holding), memo);
      expect(r).toMatchObject({
        ok: false,
        code: 'secret',
        message: 'about/index.html holds one of your secrets. Take it out, then publish again.'
      });
      expect(got.files).toEqual([]);
    }
    // Found clean, then the same path holds the secret: other bytes, searched again and refused.
    expect((await publish(site(WEBSITE), memo)).r).toMatchObject({ ok: true });
    expect((await publish(site({ ...WEBSITE, '_app/app.js.gz': gzipSync(`const k = "${SECRET}"`) }), memo)).r).toMatchObject({
      ok: false,
      code: 'secret',
      message: '_app/app.js.gz holds one of your secrets. Take it out, then publish again.'
    });
    // And a file clean of the old set is searched for a new secret it holds.
    expect((await publish(site({ ...WEBSITE, 'index.html': '<h1>new-secret-777777</h1>' }), memo, [SECRET])).r).toMatchObject({ ok: true });
    expect(
      (await publish(site({ ...WEBSITE, 'index.html': '<h1>new-secret-777777</h1>' }), memo, [SECRET, 'new-secret-777777'])).r
    ).toMatchObject({ ok: false, code: 'secret' });
  });

  it('still says an upload that finds a file changed since it was listed', async () => {
    const memo = new DeployMemo();
    const root = site(WEBSITE);
    const files = await deployManifest(root, { memo, inspect: memo.inspector([SECRET]) });
    writeFileSync(join(root, 'index.html'), '<h1>Changed</h1>');
    await expect(files.find((f) => f.path === 'index.html')!.read()).rejects.toThrow(
      'index.html changed after the website was checked, so it was not uploaded.'
    );
    expect(await files.find((f) => f.path === '_app/app.js')!.read()).toEqual(Buffer.from('console.log(1)'));
  });
});

describe('the pages of a website opened only once it is to be sent (checkPages)', () => {
  /** A deployBuilt of WEBSITE whose last publish built `last` (a digest) and whose host serves dep-1: what it asked, in order. */
  const run = async (opts: {
    last?: 'same' | 'other';
    force?: boolean;
    renewed?: string[];
    check?: () => Promise<{ ok: false; code: 'build-failed'; message: string } | { ok: true; secrets: readonly string[] }>;
  }) => {
    const asked: string[] = [];
    const { adapter, got } = host();
    (adapter as { liveDeployment?: unknown }).liveDeployment = async () => ({ deployId: 'dep-1', whole: true });
    const root = site(WEBSITE);
    const memo = new DeployMemo();
    const probe = await deployBuilt({
      root,
      adapter,
      token: TOKEN,
      accountId: 'acc',
      siteId: 'site',
      secrets: [SECRET],
      signal: new AbortController().signal,
      stage: () => undefined,
      memo
    });
    const digest = probe.ok ? probe.digest : '';
    got.files = [];
    const r = await deployBuilt({
      root,
      adapter,
      token: TOKEN,
      accountId: 'acc',
      siteId: 'site',
      secrets: [SECRET],
      signal: new AbortController().signal,
      stage: () => undefined,
      memo,
      ...(opts.force ? { force: true } : {}),
      unchanged: { kind: 'site', last: async () => ({ digest: opts.last === 'same' ? digest : 'f'.repeat(64), deployId: 'dep-1' }) },
      uploadToken: async () => (asked.push('token'), { ok: true, token: TOKEN, secrets: opts.renewed ?? [] }),
      checkPages: async () => (asked.push('pages'), (await opts.check?.()) ?? { ok: true, secrets: [SECRET] }),
      beforeUpload: async () => (asked.push('beforeUpload'), null)
    });
    return { r, asked, got };
  };

  it('opens none for a website the host serves, and asks for the token again after opening them for one it sends', async () => {
    const same = await run({ last: 'same' });
    expect(same.r).toMatchObject({ ok: true, upToDate: true });
    expect(same.asked).toEqual(['token', 'beforeUpload']);
    const other = await run({ last: 'other' });
    expect(other.r).toMatchObject({ ok: true, outcome: { deployId: 'dep-1' } });
    expect(other.asked).toEqual(['token', 'pages', 'token', 'beforeUpload']);
    const forced = await run({ last: 'same', force: true });
    expect(forced.r).toMatchObject({ ok: true, outcome: { deployId: 'dep-1' } });
    expect(forced.asked).toEqual(['token', 'pages', 'token', 'beforeUpload']);
  });

  it('sends nothing when the pages stop it, and searches every file for a secret saved meanwhile', async () => {
    const stopped = await run({
      last: 'other',
      check: async () => ({ ok: false, code: 'build-failed', message: `About shows an error page ${TOKEN}` })
    });
    expect(stopped.r).toEqual({ ok: false, code: 'build-failed', message: 'About shows an error page [secret]' });
    expect(stopped.asked).toEqual(['token', 'pages']);
    expect(stopped.got.files).toEqual([]);
    // Saved while the pages were opened, and in a file of the website: refused.
    const saved = await run({ last: 'other', check: async () => ({ ok: true, secrets: [SECRET, 'Harbour Lane'] }) });
    expect(saved.r).toMatchObject({
      ok: false,
      code: 'secret',
      message: 'index.html holds one of your secrets. Take it out, then publish again.'
    });
    expect(saved.got.files).toEqual([]);
    // Known since the listing (said by the renewal, to keep out of what is said) is not searched for: searched now.
    const known = await run({
      last: 'other',
      renewed: ['Harbour Lane'],
      check: async () => ({ ok: true, secrets: [SECRET, 'Harbour Lane'] })
    });
    expect(known.r).toMatchObject({
      ok: false,
      code: 'secret',
      message: 'index.html holds one of your secrets. Take it out, then publish again.'
    });
    expect(known.got.files).toEqual([]);
  });

  it('searches again a file put back with the same bytes while the pages were opened, and sends it', async () => {
    const root = site(WEBSITE);
    const { adapter, got } = host();
    const r = await deployBuilt({
      root,
      adapter,
      token: TOKEN,
      accountId: 'acc',
      siteId: 'site',
      secrets: [SECRET],
      signal: new AbortController().signal,
      stage: () => undefined,
      memo: new DeployMemo(),
      checkPages: async () => {
        // Written anew and moved into place, as a build tool does: another file, the same bytes.
        writeFileSync(join(root, 'index.html.next'), WEBSITE['index.html']);
        renameSync(join(root, 'index.html.next'), join(root, 'index.html'));
        return { ok: true, secrets: [SECRET, 'saved-since-4285'] };
      }
    });
    expect(r).toMatchObject({ ok: true, files: 5 });
    expect(got.files.map((f) => f.path)).toContain('index.html');
  });

  it('searches a full site’s files again by the paths they were listed by, their part’s folder included', async () => {
    // A secret saved while the pages were opened, in nothing but the name of the server code's folder.
    const late = 'fn-late-secret-4285';
    const within = site({
      'build/static/index.html': '<h1>Harbour Lane</h1>',
      [`build/${late}/index.js`]: 'export const handler = () => new Response("ok");'
    });
    const sent: string[] = [];
    const adapter = {
      id: 'netlify',
      deployServer: async () => (sent.push('server'), { deployId: 'dep-1', url: 'https://harbour.example.com/' })
    } as unknown as HostingProviderAdapter;
    const r = await deployBuilt({
      root: join(within, 'build'),
      server: {
        build: {
          provider: 'netlify',
          root: join(within, 'build'),
          assets: { dir: 'static', files: ['index.html'] },
          server: { dir: late, entries: ['index.js'], files: ['index.js'] },
          config: { dir: '', files: [] }
        },
        within,
        kind: 'site'
      },
      adapter,
      token: TOKEN,
      accountId: 'acc',
      siteId: 'site',
      secrets: [SECRET],
      signal: new AbortController().signal,
      stage: () => undefined,
      memo: new DeployMemo(),
      checkPages: async () => ({ ok: true, secrets: [SECRET, late] })
    });
    expect(r).toMatchObject({
      ok: false,
      code: 'secret',
      message: 'A file of the website is named with one of your secrets. Rename it, then publish again.'
    });
    expect(sent).toEqual([]);
  });
});
