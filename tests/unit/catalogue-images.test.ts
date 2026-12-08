/**
 * The theme catalogue's covers in the main process (#5062): fetched through the app's own fetch from a server of the
 * test's on loopback (safe-fetch-harness.ts), checked against the size and SHA-256 the index lists, and kept by digest
 * in a folder of the test's. A miss, a hit, a file that is not the index's, an offline launch with and without a kept
 * copy, eviction of the picture used longest ago, and a launch that may fetch nothing.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogueFile } from '@catalogue/catalogue-index';
import { createCatalogueImages, type CatalogueImagesOptions } from '../../src/main/packs/catalogue-images';
import { FIXTURE_IMAGES_DIR } from '../../src/main/packs/theme-catalogue-source';
import type { SafeFetch } from '../../src/main/safe-fetch';
import { serve, testNetwork, type TestServer } from './safe-fetch-harness';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** A picture of `size` bytes that reads as a PNG by its first bytes, different each time. */
const picture = (size = 1000) => Buffer.concat([PNG, randomBytes(size - PNG.length)]);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const listed = (bytes: Buffer, name = sha(bytes)): CatalogueFile => ({
  url: `https://themes.example.com/covers/${name}.png`,
  size: bytes.length,
  sha256: sha(bytes)
});

const servers: TestServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'catalogue-images-'));
  dirs.push(d);
  return d;
};

/** The catalogue's server: each published path's bytes, and every path asked for. */
async function publisher() {
  const files = new Map<string, Buffer>();
  const asked: string[] = [];
  const server = await serve((req: IncomingMessage, res: ServerResponse) => {
    asked.push(req.url ?? '');
    const body = files.get(req.url ?? '');
    if (!body) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'image/png' }).end(body);
  });
  servers.push(server);
  const publish = (file: CatalogueFile, bytes: Buffer) => files.set(new URL(file.url).pathname, bytes);
  return { publish, asked, net: testNetwork({ port: server.port }) };
}

/** Images over `offered` covers (all of them unless said), kept in `dir`, on a clock the test moves. */
function images(over: Partial<CatalogueImagesOptions> & Pick<CatalogueImagesOptions, 'fetch'>, offered: CatalogueFile[] = []) {
  const clock = { now: new Date('2026-12-08T12:00:00Z') };
  const logs: string[] = [];
  const offers = [...offered];
  const service = createCatalogueImages({
    source: { kind: 'remote', url: 'https://themes.example.com/index.json' },
    offered: async (digest) => offers.find((f) => f.sha256 === digest) ?? null,
    dir: tempDir(),
    now: () => clock.now,
    log: (m) => logs.push(m),
    ...over
  });
  const tick = () => (clock.now = new Date(clock.now.getTime() + 60_000));
  return { service, clock, tick, logs, offers };
}

describe('catalogue covers', () => {
  it('fetches a miss, checks it, keeps it by digest, and serves the kept copy after', async () => {
    const bytes = picture();
    const file = listed(bytes);
    const { publish, asked, net } = await publisher();
    publish(file, bytes);
    const dir = tempDir();
    const { service } = images({ fetch: net.fetch, dir }, [file]);

    const first = await service.get(file.sha256);
    expect(first).toMatchObject({ state: 'ready', type: 'image/png' });
    expect(Buffer.from((first as { bytes: Uint8Array }).bytes).equals(bytes)).toBe(true);
    expect(asked).toHaveLength(1);
    expect(readdirSync(dir)).toEqual([file.sha256]);

    const second = await service.get(file.sha256);
    expect(second).toMatchObject({ state: 'ready', type: 'image/png' });
    expect(asked).toHaveLength(1);
  });

  it('asks the server once for a picture asked for twice at once', async () => {
    const bytes = picture();
    const file = listed(bytes);
    const { publish, asked, net } = await publisher();
    publish(file, bytes);
    const { service } = images({ fetch: net.fetch }, [file]);
    const [a, b] = await Promise.all([service.get(file.sha256), service.get(file.sha256)]);
    expect(a.state).toBe('ready');
    expect(b.state).toBe('ready');
    expect(asked).toHaveLength(1);
  });

  it('discards a file whose digest or size is not the index’s, and keeps nothing of it', async () => {
    const bytes = picture();
    const file = listed(bytes);
    const { publish, asked, net } = await publisher();
    const dir = tempDir();
    const { service } = images({ fetch: net.fetch, dir }, [file]);

    // The same size, other bytes.
    publish(file, picture(bytes.length));
    expect(await service.get(file.sha256)).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('not the one its index lists')
    });
    expect(existsSync(join(dir, file.sha256))).toBe(false);

    // Larger than the index says: refused before more than its size is read.
    publish(file, picture(bytes.length + 10));
    expect((await service.get(file.sha256)).state).toBe('failed');
    expect(existsSync(join(dir, file.sha256))).toBe(false);

    // Each failure is asked again: nothing of it was kept.
    publish(file, bytes);
    expect((await service.get(file.sha256)).state).toBe('ready');
    expect(asked).toHaveLength(3);
  });

  it('removes a kept copy that changed on disk, and fetches the picture again', async () => {
    const bytes = picture();
    const file = listed(bytes);
    const { publish, asked, net } = await publisher();
    publish(file, bytes);
    const dir = tempDir();
    const { service, logs } = images({ fetch: net.fetch, dir }, [file]);
    await service.get(file.sha256);
    writeFileSync(join(dir, file.sha256), picture(bytes.length));

    expect((await service.get(file.sha256)).state).toBe('ready');
    expect(asked).toHaveLength(2);
    expect(logs.join('\n')).toContain('did not match its digest');
  });

  it('serves a kept copy offline, and says it is offline without one', async () => {
    const kept = picture();
    const other = picture();
    const keptFile = listed(kept);
    const otherFile = listed(other);
    const { publish, net } = await publisher();
    publish(keptFile, kept);
    const dir = tempDir();
    const online = images({ fetch: net.fetch, dir }, [keptFile, otherFile]);
    expect((await online.service.get(keptFile.sha256)).state).toBe('ready');

    // The next launch, with no network: no name resolves.
    const offline = testNetwork({ resolve: {} });
    const later = images({ fetch: offline.fetch, dir }, [keptFile, otherFile]);
    const hit = await later.service.get(keptFile.sha256);
    expect(hit).toMatchObject({ state: 'ready', type: 'image/png' });
    expect(Buffer.from((hit as { bytes: Uint8Array }).bytes).equals(kept)).toBe(true);
    expect(await later.service.get(otherFile.sha256)).toMatchObject({ state: 'offline' });
    expect(offline.lookups).toEqual(['themes.example.com']);
  });

  it('lets go of the pictures used longest ago once the kept ones pass the cap', async () => {
    const [a, b, c, d] = [picture(), picture(), picture(), picture()];
    const files = [a, b, c, d].map((bytes) => listed(bytes));
    const { publish, asked, net } = await publisher();
    files.forEach((f, i) => publish(f, [a, b, c, d][i]));
    const dir = tempDir();
    // Room for three.
    const { service, tick } = images({ fetch: net.fetch, dir, maxBytes: 3 * a.length }, files);
    for (const f of files.slice(0, 3)) {
      tick();
      expect((await service.get(f.sha256)).state).toBe('ready');
    }
    // A, kept first, is used again: B is now the one used longest ago.
    tick();
    await service.get(files[0].sha256);
    tick();
    await service.get(files[3].sha256);

    expect(readdirSync(dir).sort()).toEqual([files[0], files[2], files[3]].map((f) => f.sha256).sort());
    expect(asked).toHaveLength(4);
    // B is fetched again when it is next asked for.
    tick();
    expect((await service.get(files[1].sha256)).state).toBe('ready');
    expect(asked).toHaveLength(5);
  });

  it('clears a temporary file a write left behind when it next keeps a picture', async () => {
    const bytes = picture();
    const file = listed(bytes);
    const { publish, net } = await publisher();
    publish(file, bytes);
    const dir = tempDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.abandoned.tmp'), 'x');
    utimesSync(join(dir, '.abandoned.tmp'), new Date(0), new Date(0));
    const { service } = images({ fetch: net.fetch, dir }, [file]);
    await service.get(file.sha256);
    expect(readdirSync(dir)).toEqual([file.sha256]);
  });

  it('never fetches a picture the catalogue does not offer, nor one past the size limit', async () => {
    const fetch = vi.fn<SafeFetch>();
    const big = listed(picture(), 'big');
    const { service } = images({ fetch, maxImageBytes: 100 }, [big]);
    expect(await service.get('a'.repeat(64))).toMatchObject({ state: 'failed', reason: 'The theme catalog does not offer this picture.' });
    expect(await service.get('not a digest')).toMatchObject({ state: 'failed' });
    expect(await service.get(big.sha256)).toMatchObject({ state: 'failed', reason: expect.stringContaining('larger than') });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('neither keeps nor shows a picture withdrawn while it was fetched', async () => {
    const bytes = picture();
    const file = listed(bytes);
    const { publish, net } = await publisher();
    publish(file, bytes);
    const dir = tempDir();
    let offered = true;
    const { service } = images({
      fetch: async (url, opts) => {
        const r = await net.fetch(url, opts);
        offered = false;
        return r;
      },
      dir,
      offered: async (digest) => (offered && digest === file.sha256 ? file : null)
    });
    expect(await service.get(file.sha256)).toMatchObject({ state: 'failed', reason: 'The theme catalog does not offer this picture.' });
    expect(existsSync(join(dir, file.sha256))).toBe(false);
  });

  it('reads an automated launch’s pictures from its fixture, and fetches nothing', async () => {
    const bytes = picture();
    const file = listed(bytes);
    const missing = listed(picture());
    const fixture = tempDir();
    mkdirSync(join(fixture, FIXTURE_IMAGES_DIR));
    writeFileSync(join(fixture, FIXTURE_IMAGES_DIR, file.sha256), bytes);
    const fetch = vi.fn<SafeFetch>();
    const cache = tempDir();
    const { service } = images({ fetch, dir: cache, source: { kind: 'fixture', dir: fixture } }, [file, missing]);
    expect(await service.get(file.sha256)).toMatchObject({ state: 'ready', type: 'image/png' });
    expect(await service.get(missing.sha256)).toMatchObject({ state: 'offline' });
    expect(fetch).not.toHaveBeenCalled();
    expect(readdirSync(cache)).toEqual([]);

    const off = images({ fetch, source: { kind: 'off', reason: 'No catalog.' } }, [file]);
    expect(await off.service.get(file.sha256)).toEqual({ state: 'failed', reason: 'No catalog.' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('stops a fetch under way when disposed, and keeps nothing of it', async () => {
    const bytes = picture();
    const file = listed(bytes);
    const dir = tempDir();
    let signal: AbortSignal | undefined;
    const { service } = images(
      {
        fetch: (_url, opts) =>
          new Promise((resolve) => {
            signal = opts.signal;
            opts.signal?.addEventListener('abort', () =>
              resolve({ ok: false, code: 'cancelled', message: 'Canceled.', host: 'themes.example.com', redirected: false })
            );
          }),
        dir
      },
      [file]
    );
    const asked = service.get(file.sha256);
    await vi.waitFor(() => expect(signal).toBeDefined());
    service.dispose();
    expect((await asked).state).toBe('failed');
    expect(signal?.aborted).toBe(true);
    expect(await service.get(file.sha256)).toMatchObject({ state: 'failed', reason: 'Canceled.' });
    expect(existsSync(join(dir, file.sha256))).toBe(false);
  });
});
