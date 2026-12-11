/**
 * A stock photo in the library (#5205): the import records the credit the main process kept for the photo's file, and
 * the alt text its title suggests, on the new picture alone; the record keeps it through History and drops it with a new
 * file; the assistant can't claim one; and a source export lists the credits of the photos it ships.
 */
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssetRecord, StockSource } from '@shared/types';
import type { VariantRequest } from '../../src/main/project/media-client';

const env = vi.hoisted(() => ({ userData: '' }));

class FakeRuntime extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    // The preview holds a save's hot updates when asked (runtime/manager.ts hold), as the real one does, so no save waits
    // out HOLD_ACK_MS.
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: (m as { id?: string }).id }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (!this.exited) queueMicrotask(() => this.emit('exit', 0));
    this.exited = true;
    return true;
  }
}

/** The media worker, run in this process by the code the real worker runs. */
class InlineMediaWorker extends EventEmitter {
  postMessage(m: VariantRequest) {
    void import('../../src/main/project/image-variants')
      .then(({ handleVariantRequest }) => handleVariantRequest(m))
      .then((r) => this.emit('message', r));
  }
  kill() {
    return true;
  }
}

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: (path: string) => (path.endsWith('media-worker.js') ? new InlineMediaWorker() : new FakeRuntime()) }
}));

const { stopMediaWorker } = await import('../../src/main/project/assets');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { EditOperationSchema } = await import('@shared/ops');
const { finishExportedSource, STOCK_PHOTO_CREDITS_FILE, shippedStockPhotos, stockPhotoCredits } = await import('../../src/main/export');

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-stock-${name}-`)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
beforeEach(() => void (env.userData = temp('userdata')));
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
afterAll(() => stopMediaWorker());

const SOURCE: StockSource = {
  provider: 'openverse',
  id: '63807d59-9355-4ee8-b10f-7cc9d230597c',
  title: 'A cup of coffee on a wooden table',
  creator: 'Ana Ruiz',
  creatorUrl: 'https://stocksnap.io/author/ana',
  license: 'cc0',
  licenseVersion: '1.0',
  licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  landingUrl: 'https://stocksnap.io/photo/coffee-ABC123',
  source: 'stocksnap'
};

const jpeg = (g = 90) =>
  sharp({ create: { width: 96, height: 64, channels: 3, background: { r: 140, g, b: 60 } } })
    .jpeg()
    .toBuffer();

const picture = (id: string, extra: Partial<AssetRecord> = {}): AssetRecord => ({
  id,
  name: 'Coffee',
  file: `static/assets/${id.replace(/_/g, '-')}.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  width: 96,
  height: 64,
  createdAt: '2026-12-10T00:00:00.000Z',
  ...extra
});

async function openProject() {
  const dir = temp('project');
  await (await ProjectSession.create(dir, createStarterState('business', 'Kiln', false))).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  return { c, s: c.session! };
}

const newImages = (s: InstanceType<typeof ProjectSession>, before: Set<string>) =>
  Object.values(s.state.assets.assets).filter((a) => !before.has(a.id));

describe('importing a stock photo (#5205)', () => {
  it('records the credit the main process kept for its file, and the alt text its title suggests, on the new picture', async () => {
    const { c, s } = await openProject();
    const files = temp('files');
    const photo = join(files, 'A cup of coffee on a wooden table.jpg');
    const own = join(files, 'kiln.jpg');
    writeFileSync(photo, await jpeg(90));
    writeFileSync(own, await jpeg(200));
    const stock = new Map([[photo, { source: SOURCE, alt: 'A cup of coffee on a wooden table' }]]);
    let before = new Set(Object.keys(s.state.assets.assets));
    expect((await c.importAssets([photo, own], 'image', undefined, undefined, stock)).ok).toBe(true);
    const [coffee, kiln] = newImages(s, before).sort((a, b) => a.name.localeCompare(b.name));
    expect(coffee).toMatchObject({ kind: 'image', stockSource: SOURCE, altSuggestion: 'A cup of coffee on a wooden table' });
    expect(coffee.altSuggestionUnchecked).toBeUndefined();
    // A file of the author's own in the same import carries nothing.
    expect(kiln.stockSource).toBeUndefined();
    expect(kiln.altSuggestion).toBeUndefined();
    // Undone and redone, the record comes back with its credit.
    expect((await c.undo())?.ok).toBe(true);
    expect(coffee.id in s.state.assets.assets).toBe(false);
    expect((await s.redo()).ok).toBe(true);
    expect(s.state.assets.assets[coffee.id].stockSource).toEqual(SOURCE);
    // The same photo again is the picture already here: nothing new, and nothing of it changed.
    const again = join(temp('again'), 'Coffee again.jpg');
    writeFileSync(again, await jpeg(90));
    before = new Set(Object.keys(s.state.assets.assets));
    const other = { ...SOURCE, id: '0b6b0a52-1111-4ee8-b10f-7cc9d230597c', creator: 'Someone Else' };
    const r = await c.importAssets([again], 'image', undefined, undefined, new Map([[again, { source: other, alt: 'Coffee' }]]));
    expect(r.assetIds).toEqual([coffee.id]);
    expect(newImages(s, before)).toEqual([]);
    expect(s.state.assets.assets[coffee.id].stockSource).toEqual(SOURCE);
  });

  it('keeps no alt text a title doesn’t suggest, and imports a photo with no credit kept as any other file', async () => {
    const { c, s } = await openProject();
    const files = temp('files');
    const photo = join(files, 'StockSnap photo.jpg');
    writeFileSync(photo, await jpeg(30));
    const before = new Set(Object.keys(s.state.assets.assets));
    expect((await c.importAssets([photo], 'image', undefined, undefined, new Map([[photo, { source: SOURCE, alt: '' }]]))).ok).toBe(true);
    const [added] = newImages(s, before);
    expect(added.stockSource).toEqual(SOURCE);
    expect(added.altSuggestion).toBeUndefined();
  });

  it('goes with the picture’s web-sized copy', async () => {
    const { c, s } = await openProject();
    const big = join(temp('files'), 'A harbour at dawn.png');
    const raw = await sharp({
      create: { width: 3000, height: 2000, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 50 } }
    })
      .png({ compressionLevel: 1 })
      .toBuffer();
    writeFileSync(big, raw);
    const r = await c.importAssets([big], 'image', undefined, undefined, new Map([[big, { source: SOURCE, alt: 'A harbour at dawn' }]]));
    expect(r.ok).toBe(true);
    const made = await c.makeWebCopy(r.assetIds[0], { replace: false, opening: c.openingKey! });
    expect(made.ok).toBe(true);
    expect(s.state.assets.assets[made.assetId!]).toMatchObject({ stockSource: SOURCE, altSuggestion: 'A harbour at dawn' });
  }, 60_000);

  it('refuses a credit a live session guest claims', async () => {
    const { s } = await openProject();
    const claimed = await s.apply(
      { operations: [{ type: 'asset.add', asset: { ...picture('a-guest'), stockSource: SOURCE } }] },
      { label: 'Edit (Sam)', source: 'user', guest: true, guestName: 'Sam' }
    );
    expect(claimed.error?.code).toBe('SCOPE_MISMATCH');
    expect('a-guest' in s.state.assets.assets).toBe(false);
    // The same picture without a credit is the guest's to add.
    const plain = await s.apply(
      { operations: [{ type: 'asset.add', asset: picture('a-guest') }] },
      { label: 'Edit (Sam)', source: 'user', guest: true, guestName: 'Sam' }
    );
    expect(plain.ok).toBe(true);
    expect(s.state.assets.assets['a-guest']?.stockSource).toBeUndefined();
    expect('a-guest' in s.state.assets.assets).toBe(true);
  });

  it('refuses a credit the assistant claims', async () => {
    const { s } = await openProject();
    const claimed = await s.apply(
      { operations: [{ type: 'asset.add', asset: { ...picture('a-claimed'), stockSource: SOURCE } }] },
      { label: 'AI', source: 'ai' }
    );
    expect(claimed.ok).toBe(false);
    expect(claimed.error?.code).toBe('SCOPE_MISMATCH');
    expect('a-claimed' in s.state.assets.assets).toBe(false);
  });
});

describe('a stock photo’s record (#5205)', () => {
  const state = () => createStarterState('blank', 'Stock', false);

  it('is kept as recorded, on a picture alone, with links that are https', () => {
    const s = applyOperations(state(), [{ type: 'asset.add', asset: { ...picture('a_coffee'), stockSource: SOURCE } }]).state;
    expect(s.assets.assets.a_coffee.stockSource).toEqual(SOURCE);
    expect(() =>
      applyOperations(state(), [
        {
          type: 'asset.add',
          asset: { ...picture('a_doc'), kind: 'document', mime: 'application/pdf', file: 'static/assets/a.pdf', stockSource: SOURCE }
        }
      ])
    ).toThrow(/not a picture/);
    // As an edit is checked when it arrives: a link that isn't https, another licence or provider, or more than a
    // credit says, is refused.
    const add = (stockSource: unknown) => EditOperationSchema.safeParse({ type: 'asset.add', asset: { ...picture('a_x'), stockSource } });
    expect(add(SOURCE).success).toBe(true);
    for (const bad of [
      { ...SOURCE, landingUrl: 'http://stocksnap.io/photo/1' },
      { ...SOURCE, licenseUrl: 'javascript:alert(1)' },
      { ...SOURCE, creatorUrl: 'not a link' },
      { ...SOURCE, license: 'by' },
      { ...SOURCE, provider: 'unsplash' },
      { ...SOURCE, id: '../x' },
      { ...SOURCE, extra: true }
    ])
      expect(add(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it('goes when another picture is given the image’s file', () => {
    const s = applyOperations(state(), [
      { type: 'asset.add', asset: { ...picture('a_coffee'), stockSource: SOURCE } },
      {
        type: 'asset.relink',
        assetId: 'a_coffee',
        file: 'static/assets/other-9f8e7d6c.jpg',
        mime: 'image/jpeg',
        bytes: 20,
        hash: 'hash-new',
        width: 900,
        height: 600
      }
    ]).state;
    expect(s.assets.assets.a_coffee.stockSource).toBeUndefined();
  });
});

describe('a source export’s stock photo credits (#5205)', () => {
  const write = (dir: string, rel: string, text: string) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  const credits = (dir: string) =>
    existsSync(join(dir, STOCK_PHOTO_CREDITS_FILE)) ? readFileSync(join(dir, STOCK_PHOTO_CREDITS_FILE), 'utf8') : null;

  it('lists each photo that ships, with its credit, page and licence, and goes once none does', async () => {
    const state = createStarterState('blank', 'Stock', false);
    state.assets.assets.a_coffee = picture('a_coffee', {
      variants: [{ width: 48, file: 'static/assets/a-coffee-48.jpg' }],
      stockSource: SOURCE
    });
    state.assets.assets.a_tea = picture('a_tea', {
      stockSource: {
        ...SOURCE,
        id: '0b6b0a52-1111-4ee8-b10f-7cc9d230597c',
        title: undefined,
        creator: '[Click](https://x.example) *me* &copy;',
        license: 'pdm',
        licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
        landingUrl: 'https://flickr.com/photos/a b>c',
        source: '**museum**'
      }
    });
    state.assets.assets.a_own = picture('a_own');
    const dest = temp('export');
    // Nothing ships yet: no credits.
    await finishExportedSource(dest, state);
    expect(credits(dest)).toBeNull();
    // A responsive copy is enough for a photo to ship; the author's own picture is never listed.
    write(dest, 'static/assets/a-coffee-48.jpg', 'copy');
    write(dest, 'static/assets/a-tea.jpg', 'tea');
    write(dest, 'static/assets/a-own.jpg', 'own');
    expect(shippedStockPhotos(dest, state).map((a) => a.id)).toEqual(['a_coffee', 'a_tea']);
    await finishExportedSource(dest, state);
    const text = credits(dest)!;
    expect(text).toBe(stockPhotoCredits(shippedStockPhotos(dest, state)));
    expect(text).toMatch(/^# Stock photo credits\n/);
    expect(text).toContain('public domain');
    // The Public Domain Mark is said for what it is: a mark, not a dedication.
    expect(text).toContain('marked with the Public Domain Mark 1.0 as free of known copyright restrictions');
    expect(text).toContain(
      '- `static/assets/a-coffee.jpg`: "A cup of coffee on a wooden table", photo by Ana Ruiz on StockSnap (CC0 1.0). Source: <https://stocksnap.io/photo/coffee-ABC123>. License: <https://creativecommons.org/publicdomain/zero/1.0/>.'
    );
    // A credit's own words never become Markdown of their own, the collection's name included, and an address is
    // written as the URL parser writes it, so it never ends its link early.
    expect(text).toContain(
      'photo by \\[Click\\]\\(https://x.example\\) \\*me\\* \\&copy; on \\*\\*museum\\*\\* (Public Domain Mark 1.0). Source: <https://flickr.com/photos/a%20b%3Ec>.'
    );
    expect(text).not.toContain('a-own');
    // A read-only file from an earlier pass is replaced.
    chmodSync(join(dest, STOCK_PHOTO_CREDITS_FILE), 0o444);
    // Another pass without the photos (a published-only one) takes the credits away.
    const { a_coffee: _c, a_tea: _t, ...rest } = state.assets.assets;
    void [_c, _t];
    await finishExportedSource(dest, { ...state, assets: { ...state.assets, assets: rest } });
    expect(credits(dest)).toBeNull();
    // A folder of that name is not the export's to touch.
    mkdirSync(join(dest, STOCK_PHOTO_CREDITS_FILE));
    await finishExportedSource(dest, state);
    expect(existsSync(join(dest, STOCK_PHOTO_CREDITS_FILE, '.'))).toBe(true);
  });
});
