/**
 * The theme catalogue's covers in the main process (#5062): fetched through the app's own fetch from a server of the
 * test's on loopback (safe-fetch-harness.ts), checked against the size and SHA-256 the index lists, and kept by digest
 * in a folder of the test's. A miss, a hit, a file that is not the index's, an offline launch with and without a kept
 * copy, eviction of the picture used longest ago, and a launch that may fetch nothing. The open design's pictures are
 * fetched ahead of the gallery's, a kept copy is read without waiting on a save, and the folder is listed once (#5144).
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { CATALOGUE_PICTURE_LIMITS, type CatalogueFile } from '@catalogue/catalogue-index';
import type { CatalogueImage, CatalogueImagePriority } from '@catalogue/theme-catalogue';
import {
  CATALOGUE_IMAGES_MAX_BYTES,
  CATALOGUE_IMAGES_SIZED_FOR,
  createCatalogueImages,
  type CatalogueImagesOptions
} from '../../src/main/packs/catalogue-images';
import { FIXTURE_IMAGES_DIR } from '../../src/main/packs/theme-catalogue-source';
import type { SafeFetch } from '../../src/main/safe-fetch';
import { serve, testNetwork, type TestServer } from './safe-fetch-harness';

/** What a test does before a folder listing, a lookup or a timestamp write goes ahead: the listing's names, or a wait. */
const fsHooks = vi.hoisted(
  () =>
    ({}) as {
      readdir?: (path: string) => string[] | undefined;
      stat?: (path: string) => unknown;
      utimes?: (path: string) => unknown;
    }
);
/** The folder listings, lookups and timestamp writes the pictures make: the real ones, unless a test holds one. */
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const spied = {
    readdir: vi.fn(async (path: string) => fsHooks.readdir?.(path) ?? fs.readdir(path)),
    stat: vi.fn(async (path: string) => {
      await fsHooks.stat?.(path);
      return fs.stat(path);
    }),
    utimes: vi.fn(async (path: string, atime: Date, mtime: Date) => {
      await fsHooks.utimes?.(path);
      return fs.utimes(path, atime, mtime);
    })
  };
  return { ...fs, ...spied, default: { ...fs, ...spied } };
});
const fsSpy = (name: 'readdir' | 'stat' | 'utimes') => fsp[name] as unknown as Mock<(...args: unknown[]) => Promise<unknown>>;
afterEach(() => {
  delete fsHooks.readdir;
  delete fsHooks.stat;
  delete fsHooks.utimes;
  fsSpy('readdir').mockClear();
  fsSpy('stat').mockClear();
  fsSpy('utimes').mockClear();
});

/**
 * A lookup of a kept copy that isn't there fails at once, without the disk, so what an ask does after it (queue for a
 * turn) is done before the next timer: `waitQueued` can then say an ask is queued without racing the disk.
 */
function missingAtOnce() {
  fsHooks.stat = (path) => {
    if (!existsSync(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
  };
}
/** The ask for `file`, kept in `dir`, looked for a kept copy and is now fetching or waiting for its turn (missingAtOnce). */
async function waitQueued(dir: string, file: CatalogueFile) {
  await vi.waitFor(() => expect(fsSpy('stat').mock.calls.some(([path]) => path === join(dir, file.sha256))).toBe(true));
  await new Promise((r) => setTimeout(r, 0));
}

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
  const moved = new Map<string, string>();
  const asked: string[] = [];
  const server = await serve((req: IncomingMessage, res: ServerResponse) => {
    asked.push(req.url ?? '');
    const to = moved.get(req.url ?? '');
    if (to) return void res.writeHead(302, { location: to }).end();
    const body = files.get(req.url ?? '');
    if (!body) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'image/png' }).end(body);
  });
  servers.push(server);
  const publish = (file: CatalogueFile, bytes: Buffer) => files.set(new URL(file.url).pathname, bytes);
  const move = (file: CatalogueFile, to: string) => moved.set(new URL(file.url).pathname, to);
  return { publish, move, asked, net: testNetwork({ port: server.port }) };
}

/** Images over `offered` covers (all of them unless said), kept in `dir`, on a clock the test moves. */
function images(over: Partial<CatalogueImagesOptions> & Pick<CatalogueImagesOptions, 'fetch'>, offered: CatalogueFile[] = []) {
  const clock = { now: new Date('2026-12-08T12:00:00Z') };
  const logs: string[] = [];
  const offers = [...offered];
  const service = createCatalogueImages({
    source: { kind: 'remote', url: 'https://themes.example.com/index.json' },
    offered: async (digest) => offers.find((f) => f.sha256 === digest) ?? null,
    offeredPreviews: async () => null,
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
    expect(Buffer.from((second as { bytes: Uint8Array }).bytes).equals(bytes)).toBe(true);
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

  it('answers pictures asked for at once each with its own bytes, and fetches at most four at a time', async () => {
    const pictures = Array.from({ length: 6 }, () => picture());
    const files = pictures.map((b) => listed(b));
    const { publish, net } = await publisher();
    files.forEach((f, i) => publish(f, pictures[i]));
    let active = 0;
    let most = 0;
    const gate: Array<() => void> = [];
    const { service } = images(
      {
        fetch: async (url, opts) => {
          active++;
          most = Math.max(most, active);
          await new Promise<void>((go) => gate.push(go));
          try {
            return await net.fetch(url, opts);
          } finally {
            active--;
          }
        }
      },
      files
    );
    const answers = Promise.all(files.map((f) => service.get(f.sha256)));
    await vi.waitFor(() => expect(gate).toHaveLength(4));
    // The rest wait for a turn, so their deadlines have not started.
    for (let i = 0; i < 6; i++) {
      await vi.waitFor(() => expect(gate.length).toBeGreaterThan(0));
      gate.shift()!();
    }
    const got = await answers;
    expect(most).toBe(4);
    got.forEach((image, i) => expect(Buffer.from((image as { bytes: Uint8Array }).bytes).equals(pictures[i])).toBe(true));
  });

  /**
   * Images whose fetches each hold until the test lets them go, and a way to ask for pictures one after another, each
   * once it is fetching or waiting for its turn, so the order they reach the queue is the order they were asked in.
   */
  async function queue(count: number) {
    const pictures = Array.from({ length: count }, () => picture());
    const files = pictures.map((b) => listed(b));
    const { publish, asked, net } = await publisher();
    files.forEach((f, i) => publish(f, pictures[i]));
    const order: number[] = [];
    const gate: Array<() => void> = [];
    const dir = tempDir();
    const { service } = images(
      {
        dir,
        fetch: async (url, opts) => {
          order.push(files.findIndex((f) => f.url === url));
          await new Promise<void>((go) => gate.push(go));
          return net.fetch(url, opts);
        }
      },
      files
    );
    missingAtOnce();
    const answers: Promise<CatalogueImage>[] = [];
    /** Picture `i` is fetching or waiting for its turn. */
    const queued = (i: number) => waitQueued(dir, files[i]);
    /** Ask for each of `which` in turn, each queued before the next is asked. */
    const ask = async (which: number[], priority?: CatalogueImagePriority) => {
      for (const i of which) {
        answers.push(service.get(files[i].sha256, priority));
        await queued(i);
      }
    };
    /** Let the fetches go as they start, until every answer has come (or the test's time is up). */
    const drain = async () => {
      let done = false;
      const all = Promise.all(answers).finally(() => (done = true));
      for (let n = 0; !done && n < 5000; n++) {
        gate.shift()?.();
        await new Promise((r) => setTimeout(r, 1));
      }
      return all;
    };
    return { files, service, order, gate, asked, answers, queued, ask, drain };
  }

  it('fetches the open design’s pictures ahead of the gallery cards waiting for a turn, each in the order it came to wait (#5144)', async () => {
    const { order, gate, ask, drain } = await queue(9);
    // Seven gallery cards: four take the turns, three wait.
    await ask([0, 1, 2, 3, 4, 5, 6]);
    expect(gate).toHaveLength(4);
    // Then a design is opened: its two pictures go ahead of the three cards still waiting.
    await ask([7, 8], 'open');
    expect(order).toEqual([0, 1, 2, 3]);
    expect((await drain()).map((i) => i.state)).toEqual(Array(9).fill('ready'));
    expect(order).toEqual([0, 1, 2, 3, 7, 8, 4, 5, 6]);
  });

  it('moves a gallery card’s picture still waiting for a turn ahead when the open design asks for it too (#5144)', async () => {
    const { service, files, order, asked, ask, drain } = await queue(7);
    await ask([0, 1, 2, 3, 4, 5, 6]);
    // The last card waiting is the design opened: one fetch serves both asks.
    const opened = service.get(files[6].sha256, 'open');
    const answers = await drain();
    expect(answers.every((a) => a.state === 'ready')).toBe(true);
    expect((await opened).state).toBe('ready');
    expect(order).toEqual([0, 1, 2, 3, 6, 4, 5]);
    expect(asked).toHaveLength(7);
  });

  it('moves a picture up when the open design asks for it while it is still looking for a kept copy (#5144)', async () => {
    const { service, files, order, queued, ask, drain } = await queue(7);
    await ask([0, 1, 2, 3, 4, 5]);
    // Asked by a card, then by the open design before it has queued.
    const card = service.get(files[6].sha256);
    const opened = service.get(files[6].sha256, 'open');
    await queued(6);
    expect((await drain()).every((a) => a.state === 'ready')).toBe(true);
    expect((await card).state).toBe('ready');
    expect((await opened).state).toBe('ready');
    expect(order).toEqual([0, 1, 2, 3, 6, 4, 5]);
  });

  it('wakes every fetch waiting for a turn when disposed, starting none of them (#5144)', async () => {
    const { service, order, gate, answers, ask } = await queue(7);
    await ask([0, 1, 2, 3, 4]);
    await ask([5, 6], 'open');
    service.dispose();
    expect(await Promise.all(answers.slice(4))).toEqual(Array(3).fill({ state: 'failed', reason: 'Canceled.' }));
    for (const go of gate.splice(0)) go();
    expect((await Promise.all(answers.slice(0, 4))).map((a) => a.state)).toEqual(Array(4).fill('failed'));
    expect(order).toEqual([0, 1, 2, 3]);
  });

  it('serves a kept copy while another picture is being saved, without waiting for it (#5144)', async () => {
    const [a, b] = [picture(), picture()];
    const files = [a, b].map((bytes) => listed(bytes));
    const { publish, net } = await publisher();
    files.forEach((f, i) => publish(f, [a, b][i]));
    const dir = tempDir();
    const { service } = images({ fetch: net.fetch, dir }, files);
    expect((await service.get(files[0].sha256)).state).toBe('ready');

    // B's save holds once it has written its file, as a slow disk would.
    let release!: () => void;
    const held = new Promise<void>((go) => (release = go));
    let saving = false;
    fsHooks.utimes = (path) => {
      if (path !== join(dir, files[1].sha256) || saving) return;
      saving = true;
      return held;
    };
    const second = service.get(files[1].sha256);
    await vi.waitFor(() => expect(saving).toBe(true));

    const kept = await service.get(files[0].sha256);
    expect(kept).toMatchObject({ state: 'ready', type: 'image/png' });
    expect(Buffer.from((kept as { bytes: Uint8Array }).bytes).equals(a)).toBe(true);
    release();
    expect((await second).state).toBe('ready');
  });

  it('serves a kept copy while another kept copy is still being read, without waiting for it (#5144)', async () => {
    const [a, b] = [picture(), picture()];
    const files = [a, b].map((bytes) => listed(bytes));
    const { publish, asked, net } = await publisher();
    files.forEach((f, i) => publish(f, [a, b][i]));
    const dir = tempDir();
    const { service } = images({ fetch: net.fetch, dir }, files);
    for (const f of files) await service.get(f.sha256);

    // A's read holds, as a slow disk would; B's goes ahead of it.
    let release!: () => void;
    const held = new Promise<void>((go) => (release = go));
    let reading = false;
    fsHooks.stat = (path) => {
      if (path !== join(dir, files[0].sha256) || reading) return;
      reading = true;
      return held;
    };
    const first = service.get(files[0].sha256);
    await vi.waitFor(() => expect(reading).toBe(true));
    expect((await service.get(files[1].sha256)).state).toBe('ready');
    release();
    expect((await first).state).toBe('ready');
    expect(asked).toHaveLength(2);
  });

  it('lists the folder of kept pictures once, when the first is kept, and not for each one after (#5144)', async () => {
    const pictures = Array.from({ length: 5 }, () => picture());
    const files = pictures.map((b) => listed(b));
    const { publish, net } = await publisher();
    files.forEach((f, i) => publish(f, pictures[i]));
    const dir = tempDir();
    // Room for three, so the later saves let go of pictures too.
    const { service, tick } = images({ fetch: net.fetch, dir, maxBytes: 3 * pictures[0].length }, files);
    for (const f of files) {
      tick();
      expect((await service.get(f.sha256)).state).toBe('ready');
    }
    expect(fsSpy('readdir').mock.calls.filter(([path]) => path === dir)).toHaveLength(1);
    expect(readdirSync(dir).sort()).toEqual(
      files
        .slice(2)
        .map((f) => f.sha256)
        .sort()
    );
  });

  it('counts the pictures an earlier launch kept, letting go of the one it used longest ago first (#5144)', async () => {
    const [a, b, c] = [picture(), picture(), picture()];
    const files = [a, b, c].map((bytes) => listed(bytes));
    const { publish, net } = await publisher();
    files.forEach((f, i) => publish(f, [a, b, c][i]));
    const dir = tempDir();
    // Kept before this launch: B last used before A, though the folder lists A first.
    fsHooks.readdir = (path) => (path === dir ? [files[0].sha256, files[1].sha256, files[2].sha256] : undefined);
    writeFileSync(join(dir, files[0].sha256), a);
    utimesSync(join(dir, files[0].sha256), new Date('2026-12-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'));
    writeFileSync(join(dir, files[1].sha256), b);
    utimesSync(join(dir, files[1].sha256), new Date('2026-11-01T00:00:00Z'), new Date('2026-11-01T00:00:00Z'));
    const { service } = images({ fetch: net.fetch, dir, maxBytes: 2 * a.length }, files);

    expect((await service.get(files[2].sha256)).state).toBe('ready');
    expect(readdirSync(dir).sort()).toEqual([files[0], files[2]].map((f) => f.sha256).sort());
  });

  it('counts a picture read while the folder is first listed as just used, not as the listing saw it (#5144)', async () => {
    const [a, b, c] = [picture(), picture(), picture()];
    const files = [a, b, c].map((bytes) => listed(bytes));
    const { publish, asked, net } = await publisher();
    files.forEach((f, i) => publish(f, [a, b, c][i]));
    const dir = tempDir();
    // Kept before this launch: A used longest ago, then B.
    writeFileSync(join(dir, files[0].sha256), a);
    utimesSync(join(dir, files[0].sha256), new Date('2026-11-01T00:00:00Z'), new Date('2026-11-01T00:00:00Z'));
    writeFileSync(join(dir, files[1].sha256), b);
    utimesSync(join(dir, files[1].sha256), new Date('2026-12-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'));
    const { service } = images({ fetch: net.fetch, dir, maxBytes: 2 * a.length }, files);

    // Saving C lists the folder, A first; it has looked A up and is held looking up B. Reads of B go ahead.
    const names = [files[0].sha256, files[1].sha256, files[2].sha256];
    let release!: () => void;
    const held = new Promise<void>((go) => (release = go));
    let holding = false;
    let listing = false;
    fsHooks.readdir = (path) => {
      if (path !== dir) return undefined;
      listing = true;
      return names;
    };
    fsHooks.stat = (path) => {
      if (!listing || path !== join(dir, files[1].sha256) || holding) return;
      holding = true;
      return held;
    };
    const saving = service.get(files[2].sha256);
    await vi.waitFor(() => expect(holding).toBe(true));
    // A, B and A again are read meanwhile, so A is the one used last, and B is let go of in its place.
    expect((await service.get(files[0].sha256)).state).toBe('ready');
    expect((await service.get(files[1].sha256)).state).toBe('ready');
    expect((await service.get(files[0].sha256)).state).toBe('ready');
    release();
    expect((await saving).state).toBe('ready');
    expect(readdirSync(dir).sort()).toEqual([files[0], files[2]].map((f) => f.sha256).sort());
    expect(asked).toHaveLength(1);
  });

  it('counts a kept copy let go of for not matching its digest only once (#5144)', async () => {
    const [a, b, c] = [picture(), picture(), picture()];
    const files = [a, b, c].map((bytes) => listed(bytes));
    const { publish, net } = await publisher();
    files.forEach((f, i) => publish(f, [a, b, c][i]));
    const dir = tempDir();
    const { service, tick } = images({ fetch: net.fetch, dir, maxBytes: 2 * a.length }, files);
    tick();
    await service.get(files[0].sha256);
    tick();
    await service.get(files[1].sha256);
    // A changes on disk: the read lets go of it and fetches it again, so it is counted once, as the one used last.
    writeFileSync(join(dir, files[0].sha256), picture(a.length));
    tick();
    expect((await service.get(files[0].sha256)).state).toBe('ready');
    expect(readdirSync(dir).sort()).toEqual([files[0], files[1]].map((f) => f.sha256).sort());
    // C makes three: B, used longest ago, goes.
    tick();
    await service.get(files[2].sha256);
    expect(readdirSync(dir).sort()).toEqual([files[0], files[2]].map((f) => f.sha256).sort());
  });

  it('lets go of a picture removed while the folder was first listed, even when it is not fetched again (#5144)', async () => {
    const [a, b, c] = [picture(), picture(), picture()];
    const files = [a, b, c].map((bytes) => listed(bytes));
    const { publish, net } = await publisher();
    files.forEach((f, i) => publish(f, [a, b, c][i]));
    const dir = tempDir();
    // Kept before this launch: B, then A used last; A has since changed on disk.
    writeFileSync(join(dir, files[1].sha256), b);
    utimesSync(join(dir, files[1].sha256), new Date('2026-11-01T00:00:00Z'), new Date('2026-11-01T00:00:00Z'));
    writeFileSync(join(dir, files[0].sha256), picture(a.length));
    utimesSync(join(dir, files[0].sha256), new Date('2026-12-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'));
    let online = true;
    const { service } = images(
      {
        fetch: (url, opts) => (online ? net.fetch(url, opts) : testNetwork({ resolve: {} }).fetch(url, opts)),
        dir,
        maxBytes: 2 * a.length
      },
      files
    );
    // Saving C lists the folder, A first, and is held looking up B; meanwhile A is read, removed and can't be fetched.
    fsHooks.readdir = (path) => (path === dir ? [files[0].sha256, files[1].sha256, files[2].sha256] : undefined);
    let release!: () => void;
    const held = new Promise<void>((go) => (release = go));
    let holding = false;
    fsHooks.stat = (path) => {
      if (path !== join(dir, files[1].sha256) || holding) return;
      holding = true;
      return held;
    };
    const saving = service.get(files[2].sha256);
    await vi.waitFor(() => expect(holding).toBe(true));
    online = false;
    expect((await service.get(files[0].sha256)).state).toBe('offline');
    release();
    expect((await saving).state).toBe('ready');
    // B and C fit: B stays.
    expect(readdirSync(dir).sort()).toEqual([files[1], files[2]].map((f) => f.sha256).sort());
  });

  it('stops counting a kept copy removed for not matching when it can’t be fetched again (#5144)', async () => {
    const [a, b, c] = [picture(), picture(), picture()];
    const files = [a, b, c].map((bytes) => listed(bytes));
    const { publish, net } = await publisher();
    files.forEach((f, i) => publish(f, [a, b, c][i]));
    const dir = tempDir();
    let online = true;
    const { service, tick } = images(
      {
        fetch: (url, opts) => (online ? net.fetch(url, opts) : testNetwork({ resolve: {} }).fetch(url, opts)),
        dir,
        maxBytes: 2 * a.length
      },
      files
    );
    tick();
    await service.get(files[1].sha256);
    tick();
    await service.get(files[0].sha256);
    // A, used last, changes on disk and can't be fetched again: it is no longer kept, nor counted.
    writeFileSync(join(dir, files[0].sha256), picture(a.length));
    online = false;
    tick();
    expect((await service.get(files[0].sha256)).state).toBe('offline');
    online = true;
    tick();
    await service.get(files[2].sha256);
    // B and C fit: B stays.
    expect(readdirSync(dir).sort()).toEqual([files[1], files[2]].map((f) => f.sha256).sort());
  });

  it('counts a picture kept while the folder could not be listed once a later save lists it (#5144)', async () => {
    const [a, b, c] = [picture(), picture(), picture()];
    const files = [a, b, c].map((bytes) => listed(bytes));
    const { publish, net } = await publisher();
    files.forEach((f, i) => publish(f, [a, b, c][i]));
    const dir = tempDir();
    // A kept copy of A that has changed on disk: the read removes it, and it is fetched and kept again.
    writeFileSync(join(dir, files[0].sha256), picture(a.length));
    const { service, tick, logs } = images({ fetch: net.fetch, dir, maxBytes: 2 * a.length }, files);
    // The first listing fails: A is shown, and kept, but not yet counted.
    let failed = false;
    fsHooks.readdir = (path) => {
      if (path !== dir || failed) return undefined;
      failed = true;
      throw new Error('EIO: the folder could not be listed');
    };
    tick();
    expect((await service.get(files[0].sha256)).state).toBe('ready');
    expect(logs.join('\n')).toContain('could not be kept');
    tick();
    await service.get(files[1].sha256);
    tick();
    await service.get(files[2].sha256);
    // A counts as kept: with C, A (used longest ago) goes, and B and C fit the cap.
    expect(readdirSync(dir).sort()).toEqual([files[1], files[2]].map((f) => f.sha256).sort());
  });

  it('stops counting a kept copy removed by hand when it is next asked for (#5144)', async () => {
    const [a, b, c] = [picture(), picture(), picture()];
    const files = [a, b, c].map((bytes) => listed(bytes));
    const { publish, net } = await publisher();
    files.forEach((f, i) => publish(f, [a, b, c][i]));
    const dir = tempDir();
    let online = true;
    const { service, tick } = images(
      {
        fetch: (url, opts) => (online ? net.fetch(url, opts) : testNetwork({ resolve: {} }).fetch(url, opts)),
        dir,
        maxBytes: 2 * a.length
      },
      files
    );
    tick();
    await service.get(files[1].sha256);
    tick();
    await service.get(files[0].sha256);
    rmSync(join(dir, files[0].sha256));
    online = false;
    tick();
    expect((await service.get(files[0].sha256)).state).toBe('offline');
    online = true;
    tick();
    await service.get(files[2].sha256);
    expect(readdirSync(dir).sort()).toEqual([files[1], files[2]].map((f) => f.sha256).sort());
  });

  it('sizes the cap for 150 site kits browsed as cards and 50 of them looked at whole, at the widths a 2× screen fetches (#5652)', () => {
    const cards = 150 * (4 * 16 + 57);
    const opened = 50 * 9 * (109 + 412 + 54 + 268);
    expect(CATALOGUE_IMAGES_SIZED_FOR).toBe((cards + opened) * 1024);
    expect(CATALOGUE_IMAGES_MAX_BYTES).toBeGreaterThanOrEqual(CATALOGUE_IMAGES_SIZED_FOR);
  });

  it('fetches a queued picture from where the index lists it when its turn comes, and none withdrawn meanwhile', async () => {
    const pictures = Array.from({ length: 6 }, () => picture());
    const files = pictures.map((b) => listed(b));
    const { publish, asked, net } = await publisher();
    files.forEach((f, i) => publish(f, pictures[i]));
    // The fifth moves while it waits, and the sixth is withdrawn.
    const moved = { ...files[4], url: `https://themes.example.com/moved/${files[4].sha256}.png` };
    publish(moved, pictures[4]);
    const offers: (CatalogueFile | null)[] = [...files];
    const gate: Array<() => void> = [];
    const dir = tempDir();
    missingAtOnce();
    const { service } = images({
      dir,
      fetch: async (url, opts) => {
        await new Promise<void>((go) => gate.push(go));
        return net.fetch(url, opts);
      },
      offered: async (digest) => offers.find((f) => f?.sha256 === digest) ?? null
    });
    // Four take the turns; the other two, asked after, wait (reads go at once, so they are asked once the four fetch).
    const first = files.slice(0, 4).map((f) => service.get(f.sha256));
    await vi.waitFor(() => expect(gate).toHaveLength(4));
    const answers = Promise.all([...first, ...files.slice(4).map((f) => service.get(f.sha256))]);
    // Both looked themselves up in the index as it was, and wait for a turn, before it changes.
    await waitQueued(dir, files[4]);
    await waitQueued(dir, files[5]);
    offers[4] = moved;
    offers[5] = null;
    for (let i = 0; i < 5; i++) {
      await vi.waitFor(() => expect(gate.length).toBeGreaterThan(0));
      gate.shift()!();
    }
    expect((await answers).map((i) => i.state)).toEqual([...Array(5).fill('ready'), 'failed']);
    expect(asked).toContain(new URL(moved.url).pathname);
    expect(asked).not.toContain(new URL(files[4].url).pathname);
    expect(asked).not.toContain(new URL(files[5].url).pathname);
  });

  it('fetches only the address the index lists, never through a redirect, with the listed size as the limit', async () => {
    const bytes = picture();
    const file = listed(bytes);
    const { publish, move, asked, net } = await publisher();
    const elsewhere = listed(bytes, 'elsewhere');
    publish(elsewhere, bytes);
    move(file, elsewhere.url);
    const calls: Parameters<SafeFetch>[1][] = [];
    const { service } = images({ fetch: (url, opts) => (calls.push(opts), net.fetch(url, opts)) }, [file]);
    expect((await service.get(file.sha256)).state).toBe('failed');
    expect(asked).toEqual([new URL(file.url).pathname]);
    expect(calls[0]).toMatchObject({ maxBytes: file.size, redirects: 'refuse', httpsOnly: true });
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

    // The index lists a larger size than the file it names: the right digest, but not the index's file.
    const short = { ...file, size: file.size + 10 };
    const misListed = images({ fetch: net.fetch, dir }, [short]);
    publish(short, bytes);
    expect(await misListed.service.get(file.sha256)).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('not the one its index lists')
    });
    expect(existsSync(join(dir, file.sha256))).toBe(false);

    // Each failure is asked again: nothing of it was kept.
    publish(file, bytes);
    expect((await service.get(file.sha256)).state).toBe('ready');
    expect(asked).toHaveLength(4);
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

    // Removed even when it can't be fetched again.
    writeFileSync(join(dir, file.sha256), picture(bytes.length));
    const offline = images({ fetch: testNetwork({ resolve: {} }).fetch, dir }, [file]);
    expect((await offline.service.get(file.sha256)).state).toBe('offline');
    expect(existsSync(join(dir, file.sha256))).toBe(false);
  });

  it('says a fetch that timed out or lost its connection is offline, and one the server refused failed', async () => {
    const file = listed(picture());
    const failing =
      (code: 'timeout' | 'network' | 'http-status' | 'tls'): SafeFetch =>
      async () => ({
        ok: false,
        code,
        message: 'No.',
        host: 'themes.example.com',
        redirected: false
      });
    for (const code of ['timeout', 'network'] as const)
      expect((await images({ fetch: failing(code) }, [file]).service.get(file.sha256)).state).toBe('offline');
    for (const code of ['http-status', 'tls'] as const)
      expect((await images({ fetch: failing(code) }, [file]).service.get(file.sha256)).state).toBe('failed');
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

  it('lets go of as many as it takes when pictures differ in size', async () => {
    const small = [picture(500), picture(500), picture(500)];
    const large = picture(1200);
    const files = [...small, large].map((b) => listed(b));
    const { publish, net } = await publisher();
    files.forEach((f, i) => publish(f, [...small, large][i]));
    const dir = tempDir();
    const { service, tick } = images({ fetch: net.fetch, dir, maxBytes: 2000 }, files);
    for (const f of files) {
      tick();
      expect((await service.get(f.sha256)).state).toBe('ready');
    }
    // 2700 bytes: the two used longest ago go, leaving 1700.
    expect(readdirSync(dir).sort()).toEqual([files[2], files[3]].map((f) => f.sha256).sort());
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
    writeFileSync(join(dir, '.hidden'), 'x');
    const { service } = images({ fetch: net.fetch, dir }, [file]);
    await service.get(file.sha256);
    expect(readdirSync(dir).sort()).toEqual(['.hidden', file.sha256].sort());
  });

  it('never fetches a picture the catalogue does not offer, nor one past the size limit', async () => {
    const fetch = vi.fn<SafeFetch>();
    const big = listed(picture(), 'big');
    const withdrawn = picture();
    const dir = tempDir();
    writeFileSync(join(dir, sha(withdrawn)), withdrawn);
    const lookup = vi.fn(async (digest: string) => (digest === big.sha256 ? big : null));
    const { service } = images({ fetch, dir, maxImageBytes: 100, offered: lookup });
    expect(await service.get('a'.repeat(64))).toMatchObject({ state: 'failed', reason: 'The theme catalog does not offer this picture.' });
    // A copy kept of a picture no longer offered is never served.
    expect(await service.get(sha(withdrawn))).toMatchObject({ state: 'failed', reason: 'The theme catalog does not offer this picture.' });
    lookup.mockClear();
    expect(await service.get('not a digest')).toMatchObject({ state: 'failed', reason: 'That is not a picture’s digest.' });
    expect(lookup).not.toHaveBeenCalled();
    expect(await service.get(big.sha256)).toMatchObject({ state: 'failed', reason: expect.stringContaining('larger than') });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('takes a picture as heavy as the index lets a render be, and refuses one heavier before reading it (#5139)', async () => {
    const fetch = vi.fn<SafeFetch>();
    const fixture = tempDir();
    const at = (size: number) => ({
      url: 'https://themes.example.com/renders/home-full.webp',
      size,
      sha256: sha(Buffer.from(String(size)))
    });
    const largest = at(CATALOGUE_PICTURE_LIMITS.bytes);
    const over = at(CATALOGUE_PICTURE_LIMITS.bytes + 1);
    const { service } = images({ fetch, source: { kind: 'fixture', dir: fixture } }, [largest, over]);
    expect(await service.get(over.sha256)).toEqual({ state: 'failed', reason: 'The picture is larger than 4 MB, so it was not fetched.' });
    // Past the size check: only the fixture's missing copy stops it.
    expect(await service.get(largest.sha256)).toEqual({
      state: 'offline',
      reason: 'The theme catalog fixture has no copy of this picture.'
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('neither keeps nor shows a picture withdrawn while it was fetched', async () => {
    const bytes = picture();
    const file = listed(bytes);
    const { publish, asked, net } = await publisher();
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
    // Fetched while still offered.
    expect(asked).toEqual([new URL(file.url).pathname]);
  });

  it('shows no kept picture withdrawn while it was read', async () => {
    const bytes = picture();
    const file = listed(bytes);
    const { publish, asked, net } = await publisher();
    publish(file, bytes);
    const dir = tempDir();
    let size = file.size;
    const { service } = images({ fetch: net.fetch, dir, offered: async () => ({ ...file, size }) });
    expect((await service.get(file.sha256)).state).toBe('ready');
    expect(asked).toHaveLength(1);
    // The kept copy is read, then the index the answer is checked against lists the digest at another size.
    let reads = 0;
    const later = images({
      fetch: net.fetch,
      dir,
      offered: async () => (reads++ === 0 ? file : { ...file, size })
    });
    size = file.size + 1;
    expect(await later.service.get(file.sha256)).toMatchObject({
      state: 'failed',
      reason: 'The theme catalog does not offer this picture.'
    });
    expect(asked).toHaveLength(1);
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
    // A copy a remote launch kept is no copy of the fixture's.
    const kept = picture();
    const keptFile = listed(kept);
    writeFileSync(join(cache, keptFile.sha256), kept);
    const { service } = images({ fetch, dir: cache, source: { kind: 'fixture', dir: fixture } }, [file, missing, keptFile]);
    const read = await service.get(file.sha256);
    expect(read).toMatchObject({ state: 'ready', type: 'image/png' });
    expect(Buffer.from((read as { bytes: Uint8Array }).bytes).equals(bytes)).toBe(true);
    expect(await service.get(missing.sha256)).toMatchObject({ state: 'offline' });
    expect(await service.get(keptFile.sha256)).toMatchObject({ state: 'offline' });
    expect(fetch).not.toHaveBeenCalled();
    expect(readdirSync(cache)).toEqual([keptFile.sha256]);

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

  it('neither keeps nor shows a picture whose fetch ends well after the app is disposed', async () => {
    const bytes = picture();
    const file = listed(bytes);
    const { publish, net } = await publisher();
    publish(file, bytes);
    const dir = tempDir();
    let release: (() => void) | undefined;
    const { service } = images(
      {
        fetch: async (url, opts) => {
          const r = await net.fetch(url, { ...opts, signal: undefined });
          await new Promise<void>((go) => (release = go));
          return r;
        },
        dir
      },
      [file]
    );
    const asked = service.get(file.sha256);
    await vi.waitFor(() => expect(release).toBeDefined());
    service.dispose();
    release!();
    expect(await asked).toMatchObject({ state: 'failed', reason: 'Canceled.' });
    expect(existsSync(join(dir, file.sha256))).toBe(false);
  });
});

describe('page previews saved for offline use', () => {
  const theme = 'a'.repeat(64);
  const another = 'b'.repeat(64);
  const current = async () => true;

  it('keeps explicit downloads through eviction and restart, checks the current catalog, and never asks for a miss offline', async () => {
    const { publish, asked, net } = await publisher();
    const files = [picture(), picture(), picture(), picture()].map((bytes) => {
      const file = listed(bytes);
      publish(file, bytes);
      return file;
    });
    const [first, second, old, recent] = files;
    const dir = tempDir();
    const opts = { fetch: net.fetch, dir, maxBytes: 1000 };
    const { service } = images(opts, files);
    const saved = files.slice(0, 2);
    const plans = new Map([[theme, saved]]);
    const progress = vi.fn();
    await service.get(first.sha256);
    await service.downloads.save(theme, saved, new AbortController().signal, progress, current);
    expect(progress.mock.calls).toEqual([
      [0, 2000],
      [1000, 2000],
      [2000, 2000]
    ]);
    expect(asked).toHaveLength(2);
    await service.get(old.sha256);
    service.dispose();
    let offline = false;
    const { service: fresh, offers } = images({ ...opts, offline: () => offline }, files);
    await fresh.get(recent.sha256);
    offline = true;
    expect(await fresh.downloads.status(plans)).toEqual([{ digest: theme, bytes: 2000, saved: true, complete: true, total: 2000 }]);
    for (const file of [first, second, recent]) expect((await fresh.get(file.sha256)).state).toBe('ready');
    expect((await fresh.get(old.sha256)).state).toBe('offline');
    offers.shift();
    expect((await fresh.get(first.sha256)).state).toBe('failed');
    expect(asked).toHaveLength(4);
    await fresh.downloads.remove(theme);
    // Not saved any more, and what there is to save.
    expect(await fresh.downloads.status(plans)).toEqual([{ digest: theme, bytes: 0, saved: false, complete: false, total: 2000 }]);
    expect(await fresh.downloads.status(new Map())).toEqual([]);
    expect(existsSync(join(dir, first.sha256))).toBe(false);
    expect((await fresh.get(second.sha256)).state).toBe('offline');
    expect((await fresh.get(recent.sha256)).state).toBe('ready');
    expect(asked).toHaveLength(4);
  });

  it('keeps shared pictures until the last installed release goes and reports an incomplete download', async () => {
    const { publish, net } = await publisher();
    const bytes = picture();
    const file = listed(bytes);
    publish(file, bytes);
    const dir = tempDir();
    const { service } = images({ fetch: net.fetch, dir }, [file]);
    const { downloads } = service;
    await Promise.all([theme, another].map((id) => downloads.save(id, [file], new AbortController().signal, vi.fn(), current)));
    await downloads.retain(new Set([another]));
    const plans = new Map([[another, [file]]]);
    expect(await downloads.status(plans)).toEqual([{ digest: another, bytes: 1000, saved: true, complete: true, total: 1000 }]);
    expect((await downloads.status(new Map([[another, [file, listed(picture())]]])))[0].complete).toBe(false);
    writeFileSync(join(dir, file.sha256), picture(bytes.length));
    expect(await downloads.status(plans)).toEqual([{ digest: another, bytes: 0, saved: true, complete: false, total: 1000 }]);
    rmSync(join(dir, file.sha256));
    expect(await downloads.status(plans)).toEqual([{ digest: another, bytes: 0, saved: true, complete: false, total: 1000 }]);
    await downloads.save(another, [file], new AbortController().signal, vi.fn(), current);
    expect((await downloads.status(plans))[0].complete).toBe(true);
    await downloads.retain(new Set());
    expect(existsSync(join(dir, file.sha256))).toBe(false);
    expect(await downloads.status(plans)).toEqual([{ digest: another, bytes: 0, saved: false, complete: false, total: 1000 }]);
    // Nothing to save, and nothing saved, is nothing to report.
    expect(await downloads.status(new Map([[another, []]]))).toEqual([]);
  });

  it.each([false, true])('cancels a slow download promptly, preserving a shared gallery request (%s)', async (shared) => {
    const bytes = picture();
    const file = listed(bytes);
    const { net, publish, asked } = await publisher();
    publish(file, bytes);
    let release: (() => void) | undefined;
    let signal: AbortSignal | undefined;
    const { service } = images(
      {
        fetch: async (url, opts) => {
          signal = opts.signal;
          await new Promise<void>((go) => {
            release = go;
            signal?.addEventListener('abort', () => go(), { once: true });
          });
          return net.fetch(url, opts);
        }
      },
      [file]
    );
    const stop = new AbortController();
    const saving = service.downloads.save(theme, [file], stop.signal, vi.fn(), current);
    await vi.waitFor(() => expect(signal).toBeDefined());
    const viewing = shared && service.get(file.sha256, 'open');
    stop.abort();
    await expect(saving).rejects.toThrow();
    expect(signal!.aborted).toBe(!shared);
    release!();
    if (viewing) {
      expect((await viewing).state).toBe('ready');
      expect(asked).toHaveLength(1);
    }
    expect(await service.downloads.status(new Map([[theme, [file]]]))).toEqual([
      { digest: theme, bytes: 0, saved: false, complete: false, total: 1000 }
    ]);
  });

  it('never reports a failed, interrupted or replaced set of pictures as downloaded', async () => {
    const { publish, net } = await publisher();
    const bytes = picture();
    const file = listed(bytes);
    const { service } = images({ fetch: net.fetch }, [file]);
    const { downloads } = service;
    const signal = new AbortController().signal;
    await expect(downloads.save(theme, [file], signal, vi.fn(), current)).rejects.toThrow();
    publish(file, bytes);
    const stop = new AbortController();
    await expect(
      downloads.save(
        theme,
        [file],
        stop.signal,
        (done) => {
          if (done) stop.abort();
        },
        current
      )
    ).rejects.toThrow();
    await expect(downloads.save(theme, [file], signal, vi.fn(), async () => false)).rejects.toThrow(/changed/);
    expect(await downloads.status(new Map([[theme, [file]]]))).toEqual([
      { digest: theme, bytes: 0, saved: false, complete: false, total: 1000 }
    ]);
    expect((await downloads.protectedFiles()).size).toBe(0);
  });
});
