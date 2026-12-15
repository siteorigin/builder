/**
 * Cropping and turning a library image in Assets (#1932). The picture the image was added as stays in the project as
 * its edit's source; the file every use shows is made from it, by a quarter turn and a crop, its responsive copies made
 * once it lands. Changing the crop works from the source again, never from a copy of a copy, and showing the image as
 * it was puts the source back exactly.
 */
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VariantRequest } from '../../src/main/project/media-client';

const env = vi.hoisted(() => ({ userData: '' }));

/** The preview's worker: ready at once, gone when asked to stop. */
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

const { importAsset, storeImageEdit, stopMediaWorker } = await import('../../src/main/project/assets');
const { renderEdit } = await import('../../src/main/project/image-variants');
const { cleanPhoto, creditText } = await import('../../src/main/project/photo-metadata');
const { editSourceFiles, heldEditSourcesNote, isGeneratedReadme, leaveOutRetiredAssets, missingEditSourceWarnings, projectReadme } =
  await import('../../src/main/export');
const { libraryAsShipped } = await import('../../src/main/publication');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');
const { applyOperations } = await import('@pipeline/apply');
const { createStarterState } = await import('@catalogue/starters');
const { sampleId, themeSampleFiles } = await import('./theme-samples');
/** Foundation's hero picture, which the Business kit shows. */
const HERO = sampleId('hero');
const { validateOperation } = await import('@shared/ops');
const { liveSnapshot } = await import('../../src/shared/live/snapshot');
const { sha } = await import('../../src/main/project/fsutil');
type AssetRecord = import('@shared/types').AssetRecord;
type ProjectState = import('@shared/types').ProjectState;
type EditOperation = import('@shared/ops').EditOperation;

const dirs: string[] = [];
const temp = (name = 'files') => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-edit-${name}-`)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
afterAll(() => stopMediaWorker());

type Colour = 'red' | 'green' | 'blue' | 'white';
const RGB: Record<Colour, [number, number, number]> = {
  red: [220, 20, 20],
  green: [20, 200, 20],
  blue: [20, 20, 220],
  white: [250, 250, 250]
};

/**
 * A picture of four coloured quarters, as it shows: red at the top left, green at the top right, blue at the bottom
 * left, white at the bottom right. Each quarter is `q` pixels square.
 */
function quarters(q = 32): { data: Buffer; width: number; height: number } {
  const width = q * 2;
  const height = q * 2;
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const c: Colour = y < q ? (x < q ? 'red' : 'green') : x < q ? 'blue' : 'white';
      data.set(RGB[c], (y * width + x) * 3);
    }
  return { data, width, height };
}

/** The four quarters as a JPEG whose pixels are stored turned, with the EXIF orientation that shows them upright. */
async function sidewaysJpeg(q = 32, exif: Record<string, string> = {}): Promise<Buffer> {
  const { data, width, height } = quarters(q);
  // Stored a quarter turn anticlockwise; orientation 6 tells a viewer to turn it clockwise to show it.
  const stored = await sharp(data, { raw: { width, height, channels: 3 } })
    .rotate(270)
    .png()
    .toBuffer();
  return sharp(stored).jpeg({ quality: 100 }).withExif({ IFD0: exif }).withMetadata({ orientation: 6 }).toBuffer();
}

/** The colour nearest a pixel of a picture as it shows. */
async function colourAt(buf: Buffer, x: number, y: number): Promise<Colour> {
  const { data, info } = await sharp(buf).autoOrient().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * info.channels;
  const px = [data[at], data[at + 1], data[at + 2]];
  const dist = (c: Colour) => RGB[c].reduce((n, v, i) => n + (v - px[i]) ** 2, 0);
  return (Object.keys(RGB) as Colour[]).sort((a, b) => dist(a) - dist(b))[0];
}

/** Write `data` as `name` in a fresh folder, and return its path. */
function sourceFile(name: string, data: Buffer): string {
  const src = temp('source');
  writeFileSync(join(src, name), data);
  return join(src, name);
}

const image = (over: Partial<AssetRecord> = {}): AssetRecord => ({
  id: 'a_photo',
  name: 'Team photo',
  file: 'static/assets/team-1a2b3c4d.jpg',
  mime: 'image/jpeg',
  bytes: 1000,
  hash: '1'.repeat(64),
  width: 400,
  height: 300,
  kind: 'image',
  altSuggestion: 'The team outside the studio',
  variants: [{ width: 160, file: 'static/assets/team-1a2b3c4d-160w.jpg' }],
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over
});

const editOp = (over: Partial<Extract<EditOperation, { type: 'asset.edit' }>> = {}): EditOperation => ({
  type: 'asset.edit',
  assetId: 'a_photo',
  edit: { rotate: 90, crop: { x: 10, y: 20, width: 200, height: 100 } },
  file: 'static/assets/team-5e6f7a8b.jpg',
  mime: 'image/jpeg',
  bytes: 800,
  hash: '2'.repeat(64),
  width: 200,
  height: 100,
  copiesPending: true,
  ...over
});

describe('the asset.edit operation', () => {
  const withImage = (over: Partial<AssetRecord> = {}): ProjectState => {
    const s = createStarterState('blank', 'Edits', false);
    s.assets.assets.a_photo = image(over);
    return s;
  };

  it('shows the edited picture and keeps the one it was made from, with every detail the author gave it', () => {
    const { state } = applyOperations(withImage(), [editOp()]);
    const a = state.assets.assets.a_photo;
    expect(a).toMatchObject({
      id: 'a_photo',
      name: 'Team photo',
      altSuggestion: 'The team outside the studio',
      file: 'static/assets/team-5e6f7a8b.jpg',
      hash: '2'.repeat(64),
      width: 200,
      height: 100,
      copiesPending: true
    });
    // The copies of the picture shown before are not this one's.
    expect(a.variants).toBeUndefined();
    expect(a.edit).toEqual({
      rotate: 90,
      crop: { x: 10, y: 20, width: 200, height: 100 },
      source: { file: 'static/assets/team-1a2b3c4d.jpg', mime: 'image/jpeg', bytes: 1000, hash: '1'.repeat(64), width: 400, height: 300 }
    });
  });

  it('makes every later edit from the same source, and goes back to it exactly', () => {
    const first = applyOperations(withImage(), [editOp()]).state;
    const second = applyOperations(first, [
      editOp({
        edit: { rotate: 0, crop: { x: 0, y: 0, width: 400, height: 200 } },
        file: 'static/assets/team-9a9a9a9a.jpg',
        hash: '3'.repeat(64),
        width: 400,
        height: 200
      })
    ]).state;
    expect(second.assets.assets.a_photo.edit).toEqual({
      rotate: 0,
      crop: { x: 0, y: 0, width: 400, height: 200 },
      source: first.assets.assets.a_photo.edit!.source
    });
    // Turned only: the turn alone is an edit.
    const turned = applyOperations(first, [
      editOp({ edit: { rotate: 180 }, file: 'static/assets/team-9a9a9a9a.jpg', hash: '3'.repeat(64), width: 400, height: 300 })
    ]).state;
    expect(turned.assets.assets.a_photo.edit).toEqual({ rotate: 180, source: first.assets.assets.a_photo.edit!.source });
    const back = applyOperations(second, [
      editOp({ edit: null, file: 'static/assets/team-1a2b3c4d.jpg', hash: '1'.repeat(64), bytes: 1000, width: 400, height: 300 })
    ]).state;
    const { variants: _v, ...asAdded } = image();
    expect(back.assets.assets.a_photo).toEqual({ ...asAdded, copiesPending: true });
  });

  it('refuses a crop outside the turned picture, a change of format or size, and going back to anything but the source', () => {
    const fails = (state: ProjectState, op: EditOperation, message: RegExp) => expect(() => applyOperations(state, [op])).toThrow(message);
    // The crop fits the picture as added, but not once it is turned.
    fails(
      withImage(),
      editOp({ edit: { rotate: 90, crop: { x: 0, y: 0, width: 400, height: 300 } }, width: 400, height: 300 }),
      /outside the picture/
    );
    fails(withImage(), editOp({ mime: 'image/png', file: 'static/assets/team-5e6f7a8b.png' }), /keep the format/);
    // Its name must say so too.
    fails(withImage(), editOp({ file: 'static/assets/team-5e6f7a8b.png' }), /keep the format/);
    fails(withImage(), editOp({ width: 100, height: 200 }), /not the size/);
    fails(
      withImage(),
      editOp({ edit: { rotate: 0, crop: { x: 0, y: 0, width: 400, height: 300 } }, width: 400, height: 300 }),
      /as it was/
    );
    fails(
      withImage(),
      editOp({ edit: null, file: 'static/assets/team-1a2b3c4d.jpg', hash: '1'.repeat(64), bytes: 1000, width: 400, height: 300 }),
      /has not been cropped/
    );
    const edited = applyOperations(withImage(), [editOp()]).state;
    fails(
      edited,
      editOp({ edit: null, file: 'static/assets/other-1a2b3c4d.jpg', hash: '1'.repeat(64), bytes: 1000, width: 400, height: 300 }),
      /only go back to the picture it was made from/
    );
    fails(
      edited,
      editOp({ edit: null, file: 'static/assets/team-1a2b3c4d.jpg', hash: '9'.repeat(64), bytes: 1000, width: 400, height: 300 }),
      /only go back to the picture it was made from/
    );
    // Only a still picture of a known size, in a format copies are made in.
    fails(
      withImage({ mime: 'image/gif', file: 'static/assets/team-1a2b3c4d.gif' }),
      editOp({ mime: 'image/gif', file: 'static/assets/team-5e6f7a8b.gif' }),
      /can't be cropped or turned/
    );
    fails(withImage({ width: undefined, height: undefined }), editOp(), /can't be cropped or turned/);
    // A crop of part pixels never reaches the engine.
    expect(validateOperation({ ...editOp(), edit: { rotate: 90, crop: { x: 0.5, y: 0, width: 10, height: 10 } } }).ok).toBe(false);
    expect(validateOperation({ ...editOp(), edit: { rotate: 45 } }).ok).toBe(false);
  });

  it('is dropped when the image is given another picture', () => {
    const edited = applyOperations(withImage(), [editOp()]).state;
    const relinked = applyOperations(edited, [
      {
        type: 'asset.relink',
        assetId: 'a_photo',
        file: 'static/assets/new-0a0b0c0d.png',
        mime: 'image/png',
        bytes: 5,
        hash: '4'.repeat(64),
        width: 10,
        height: 10
      }
    ]).state;
    expect(relinked.assets.assets.a_photo.edit).toBeUndefined();
  });
});

describe('making the edited picture', () => {
  it('turns the picture as its orientation says, then by the edit, then crops the turned picture', async () => {
    const jpeg = await sidewaysJpeg();
    // As it shows: red top left.
    expect(await colourAt(jpeg, 8, 8)).toBe('red');
    expect(await colourAt(jpeg, 56, 8)).toBe('green');
    // A quarter turn clockwise puts blue at the top left and red at the top right; the crop takes the top right quarter.
    const made = await renderEdit(jpeg, 'image/jpeg', { rotate: 90, crop: { x: 32, y: 0, width: 32, height: 32 } });
    expect(made).toMatchObject({ width: 32, height: 32, source: { width: 64, height: 64 } });
    expect(await colourAt(made.data, 16, 16)).toBe('red');
    // No orientation is left to turn it again.
    expect((await sharp(made.data).metadata()).orientation).toBeUndefined();
    const turned = await renderEdit(jpeg, 'image/jpeg', { rotate: 270 });
    expect(await colourAt(turned.data, 8, 8)).toBe('green');
    expect(await colourAt(turned.data, 8, 56)).toBe('red');
  });

  it('keeps a picture with see-through pixels a PNG with them, and refuses a crop outside the picture or a moving picture', async () => {
    const png = await sharp({ create: { width: 40, height: 20, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 0.5 } } })
      .png()
      .toBuffer();
    const made = await renderEdit(png, 'image/png', { rotate: 90, crop: { x: 0, y: 0, width: 20, height: 30 } });
    const meta = await sharp(made.data).metadata();
    expect(meta).toMatchObject({ format: 'png', width: 20, height: 30, hasAlpha: true });
    await expect(renderEdit(png, 'image/png', { rotate: 0, crop: { x: 0, y: 0, width: 20, height: 30 } })).rejects.toThrow(
      /outside the picture/
    );
    const gif = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#f00' } })
      .gif()
      .toBuffer();
    await expect(renderEdit(gif, 'image/gif', { rotate: 90 })).rejects.toThrow(/still JPEG, PNG, WebP or AVIF/);
  });

  it('stores a wide-gamut crop with its color profile beside the credits, and export cleanup leaves both', async () => {
    const dir = temp('project');
    const jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 0, g: 220, b: 20 } } })
      .withExif({ IFD0: { Artist: 'Ana Field' } })
      .withIccProfile('p3')
      .jpeg({ quality: 100 })
      .toBuffer();
    const { record } = await importAsset(dir, sourceFile('team.jpg', jpeg), []);
    const stored = await storeImageEdit(dir, record, { rotate: 90, crop: { x: 0, y: 0, width: 32, height: 32 } });
    const written = readFileSync(join(dir, stored.file));
    const profile = (await sharp(written).metadata()).icc;
    expect(profile).toBeDefined();
    const published = cleanPhoto(written)!;
    expect(published.device).toBe(false);
    expect((await sharp(published.data).metadata()).icc?.equals(profile!)).toBe(true);
    expect(published.credits.tiff?.toString('latin1')).toContain('Ana Field');
  });

  it('stores it beside the source, named as the source is, with the source’s credits and no other metadata', async () => {
    const dir = temp('project');
    const jpeg = await sidewaysJpeg(32, { Artist: 'Ana Field', Copyright: 'Studio North' });
    const { record } = await importAsset(dir, sourceFile('team.jpg', jpeg), []);
    expect(record).toMatchObject({ width: 64, height: 64 });
    const stored = await storeImageEdit(dir, record, { rotate: 90, crop: { x: 32, y: 0, width: 32, height: 32 } });
    const data = readFileSync(join(dir, stored.file));
    expect(stored).toEqual({
      file: `static/assets/team-${sha(data).slice(0, 8)}.jpg`,
      mime: 'image/jpeg',
      bytes: data.length,
      hash: sha(data),
      width: 32,
      height: 32,
      copiesPending: true
    });
    expect(await colourAt(data, 16, 16)).toBe('red');
    expect(creditText(cleanPhoto(data)!.credits ?? {})).toMatchObject({ artist: 'Ana Field', copyright: 'Studio North' });
    expect((await sharp(data).metadata()).orientation).toBeUndefined();
    // The source is untouched.
    expect(sha(readFileSync(join(dir, record.file)))).toBe(record.hash);

    // Going back writes nothing: the source shows again, its copies made once it lands.
    const edited: AssetRecord = {
      ...record,
      ...stored,
      edit: {
        rotate: 90,
        crop: { x: 32, y: 0, width: 32, height: 32 },
        source: { file: record.file, mime: record.mime, bytes: record.bytes, hash: record.hash, width: 64, height: 64 }
      }
    };
    delete edited.variants;
    expect(await storeImageEdit(dir, edited, null)).toEqual({
      file: record.file,
      mime: 'image/jpeg',
      bytes: record.bytes,
      hash: record.hash,
      width: 64,
      height: 64,
      copiesPending: true
    });
    // A later crop is made of the source, not of the edited picture: the bottom left of the source is blue.
    const again = await storeImageEdit(dir, edited, { rotate: 0, crop: { x: 0, y: 32, width: 32, height: 32 } });
    expect(await colourAt(readFileSync(join(dir, again.file)), 16, 16)).toBe('blue');

    // A source that has gone, or is another picture now, is said to be.
    writeFileSync(
      join(dir, record.file),
      await sharp({ create: { width: 64, height: 64, channels: 3, background: '#000' } })
        .jpeg()
        .toBuffer()
    );
    await expect(storeImageEdit(dir, edited, { rotate: 180 })).rejects.toThrow(
      /The original picture of team is not the picture the library recorded/
    );
    rmSync(join(dir, record.file));
    await expect(storeImageEdit(dir, edited, null)).rejects.toThrow(/The original picture of team is missing from the project folder/);
  });
});

describe('naming the edited picture', () => {
  it('never writes over another file where the edited picture would go', async () => {
    const dir = temp('project');
    const { record } = await importAsset(dir, sourceFile('team.jpg', await sidewaysJpeg()), []);
    const edit = { rotate: 90 as const, crop: { x: 32, y: 0, width: 32, height: 32 } };
    const first = await storeImageEdit(dir, record, edit);
    // Changed by hand since, for a page of the author's own that names it.
    writeFileSync(join(dir, first.file), 'retouched');
    const again = await storeImageEdit(dir, record, edit);
    expect(again.file).toBe(first.file.replace(/-([a-f0-9]{8})\.jpg$/, '-2-$1.jpg'));
    expect(again.hash).toBe(first.hash);
    expect(readFileSync(join(dir, first.file), 'utf8')).toBe('retouched');
    expect(sha(readFileSync(join(dir, again.file)))).toBe(again.hash);
    // The very bytes there already are this picture: the same name, nothing written.
    expect((await storeImageEdit(dir, record, edit)).file).toBe(again.file);
  });
});

describe('what can be cropped', () => {
  it('refuses a source the importer did not name, and a moving picture, saying why', async () => {
    const dir = temp('project');
    mkdirSync(join(dir, 'static/assets'), { recursive: true });
    const jpeg = await sidewaysJpeg();
    writeFileSync(join(dir, 'static/assets/team.jpg'), jpeg);
    const hand = image({ file: 'static/assets/team.jpg', hash: sha(jpeg), bytes: jpeg.length, width: 64, height: 64, variants: undefined });
    await expect(storeImageEdit(dir, hand, { rotate: 90 })).rejects.toThrow(
      /Team photo can't be cropped or turned: only a JPEG, PNG, WebP or AVIF picture the library added can\./
    );
    const frame = (background: string) =>
      sharp({ create: { width: 16, height: 16, channels: 3, background } })
        .png()
        .toBuffer();
    const moving = await sharp([await frame('#f00'), await frame('#00f')], { join: { animated: true } })
      .webp()
      .toBuffer();
    writeFileSync(join(dir, 'static/assets/spin-1a2b3c4d.webp'), moving);
    const spin = image({
      name: 'Spinner',
      file: 'static/assets/spin-1a2b3c4d.webp',
      mime: 'image/webp',
      hash: sha(moving),
      bytes: moving.length,
      width: 16,
      height: 16,
      variants: undefined
    });
    await expect(storeImageEdit(dir, spin, { rotate: 90 })).rejects.toThrow(
      "Spinner can't be cropped or turned: it moves, and only a still JPEG, PNG, WebP or AVIF picture can be."
    );
  });
});

describe('the source stays with the project', () => {
  /** A project whose image was cropped: its source, the edited picture, and an old copy of the source, all written. */
  async function editedProject() {
    const dir = temp('kept');
    const state = createStarterState('blank', 'Kept', false);
    mkdirSync(join(dir, 'static/assets'), { recursive: true });
    const files = ['team-1a2b3c4d.jpg', 'team-1a2b3c4d-480w.webp', 'team-5e6f7a8b.jpg', 'team-0f0f0f0f.jpg'];
    for (const f of files) writeFileSync(join(dir, 'static/assets', f), 'jpeg');
    state.assets.assets.a_photo = {
      ...image({ file: 'static/assets/team-5e6f7a8b.jpg', hash: '2'.repeat(64), width: 200, height: 100, variants: undefined }),
      edit: {
        rotate: 90,
        crop: { x: 10, y: 20, width: 200, height: 100 },
        source: { file: 'static/assets/team-1a2b3c4d.jpg', mime: 'image/jpeg', bytes: 1000, hash: '1'.repeat(64), width: 400, height: 300 }
      }
    };
    return { dir, state };
  }

  it('is never swept away while the image keeps it', async () => {
    const { dir, state } = await editedProject();
    const s = await ProjectSession.create(dir, state);
    try {
      const old = new Date(Date.now() - 60 * 60_000);
      for (const f of ['team-1a2b3c4d.jpg', 'team-5e6f7a8b.jpg', 'team-0f0f0f0f.jpg']) utimesSync(join(dir, 'static/assets', f), old, old);
      s.historyByteLimit = 1;
      await s.collectGarbage();
      expect(existsSync(join(dir, 'static/assets/team-1a2b3c4d.jpg'))).toBe(true);
      expect(existsSync(join(dir, 'static/assets/team-5e6f7a8b.jpg'))).toBe(true);
      // A file nothing names any more goes.
      expect(existsSync(join(dir, 'static/assets/team-0f0f0f0f.jpg'))).toBe(false);
    } finally {
      await s.close();
    }
  });

  it('goes with an editable copy of the project, but not to live guests or a publication', async () => {
    const { dir, state } = await editedProject();
    const s = await ProjectSession.create(dir, state);
    await s.close();
    // The source goes with the copy; the copies made of it before its crop are no one's, so they don't.
    expect((await leaveOutRetiredAssets(dir, state)).sort()).toEqual([
      'static/assets/team-0f0f0f0f.jpg',
      'static/assets/team-1a2b3c4d-480w.webp'
    ]);
    expect(existsSync(join(dir, 'static/assets/team-1a2b3c4d.jpg'))).toBe(true);
    // A handoff's build would serve it: it is held aside, unless the website names it.
    expect(await editSourceFiles(dir, state)).toEqual(['static/assets/team-1a2b3c4d.jpg']);
    expect(heldEditSourcesNote(state, ['static/assets/team-1a2b3c4d.jpg'])).toBe(
      'The originals of cropped or rotated images are kept in siteorigin/draft-assets/ rather than static/assets/, so a build of the exported project leaves them out: Team photo. Opening the project in SiteOrigin Studio puts them back.'
    );
    // Named by the site's own styles, in any language the build reads, or by a page: it stays where the site needs it.
    mkdirSync(join(dir, 'src/routes'), { recursive: true });
    writeFileSync(join(dir, 'src/routes/brand.scss'), '.hero { background: url(/assets/team-1a2b3c4d.jpg); }');
    expect(await editSourceFiles(dir, state)).toEqual([]);
    rmSync(join(dir, 'src/routes/brand.scss'));
    writeFileSync(join(dir, 'src/routes/+page.svelte'), '<img src="/assets/team-1a2b3c4d.jpg" alt="" />');
    expect(await editSourceFiles(dir, state)).toEqual([]);
    // The handoff's README says where the originals are, and that an opening puts them back.
    const readme = projectReadme('Kept', false, undefined, false, false, null, false, true);
    expect(readme).toContain('## Originals of cropped images');
    expect(isGeneratedReadme(readme)).toBe(true);
    expect(projectReadme('Kept')).not.toContain('Originals of cropped images');
    expect(await missingEditSourceWarnings(dir, state)).toEqual([]);
    rmSync(join(dir, 'static/assets/team-1a2b3c4d.jpg'));
    expect(await missingEditSourceWarnings(dir, state)).toEqual([
      "Team photo is missing the original it was cropped or rotated from in the project folder, so the exported project can't crop it again or restore it. Locate the original in Crop and rotate, then export again."
    ]);
    const guest = liveSnapshot(
      { state, revision: 1, readOnly: false, aiBusy: false, runtime: 'ready', copyEditable: {}, shipped: {}, diagnostics: [] },
      []
    );
    expect(guest.state.assets.assets.a_photo).not.toHaveProperty('edit');
    expect(guest.state.assets.assets.a_photo.file).toBe('static/assets/team-5e6f7a8b.jpg');
    // Named by the site's logo, so the publication keeps the record.
    const placed: ProjectState = structuredClone(state);
    placed.site.identity = { ...placed.site.identity, logo: 'a_photo' };
    const shipped = await libraryAsShipped(dir, placed);
    expect(shipped.assets.assets.a_photo).toBeDefined();
    expect(shipped.assets.assets.a_photo).not.toHaveProperty('edit');
  });
});

/** A Business site with its theme's sample pictures imported, its preview tools in place, opened in the Controller. */
async function openProject(): Promise<{ c: InstanceType<typeof Controller>; dir: string }> {
  const dir = temp('project');
  const state = createStarterState('business', 'Edit Room', true);
  for (const a of themeSampleFiles()) {
    if (!state.assets.assets[a.id]) continue;
    const { record } = await importAsset(dir, a.path, []);
    state.assets.assets[a.id] = { ...record, id: a.id, name: a.name, altSuggestion: a.alt };
  }
  const created = await ProjectSession.create(dir, state);
  await created.close();
  const pkg = '{"name":"site","type":"module"}';
  const lock = JSON.stringify({ name: 'site', lockfileVersion: 3, requires: true, packages: { '': { name: 'site' } } }, null, 2) + '\n';
  writeFileSync(join(dir, 'package.json'), pkg);
  writeFileSync(join(dir, 'package-lock.json'), lock);
  writeFileSync(join(dir, 'vite.config.js'), 'export default {};');
  mkdirSync(join(dir, 'node_modules/@sveltejs/kit'), { recursive: true });
  writeFileSync(join(dir, 'node_modules/@sveltejs/kit/package.json'), '{"name":"@sveltejs/kit"}');
  writeFileSync(
    join(dir, '.siteorigin/cache/deps.json'),
    JSON.stringify({ lockHash: sha(lock + pkg), preparedAt: '2026-01-01T00:00:00.000Z' })
  );
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  return { c, dir };
}

async function until(check: () => boolean, what: string, ms = 30_000) {
  for (let i = 0; i < ms / 20 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!check()) throw new Error(`Timed out waiting for ${what}`);
}

describe('cropping and turning in Assets', () => {
  it('crops an image everywhere it is used in one step, changes the crop from the source, and shows it as it was', async () => {
    const { c, dir } = await openProject();
    const s = c.session!;
    const opening = c.snapshot()!.workspaceKey;
    const hero = s.state.assets.assets[HERO];
    expect(hero).toMatchObject({ width: 1024, height: 1280 });
    const uses = c.snapshot()!.assetUsage[HERO];
    expect(uses).toBeGreaterThan(0);
    const alts = JSON.stringify(s.state).match(new RegExp(`"assetId":"${HERO}"[^}]*`, 'g'));

    const crop = { rotate: 90 as const, crop: { x: 100, y: 50, width: 800, height: 450 } };
    const r = await c.editImage(HERO, { edit: crop, expected: { hash: hero.hash, edit: null, source: hero.hash }, opening });
    expect(r).toMatchObject({ ok: true, entryId: expect.any(String), revision: s.revision });
    expect(c.snapshot()!.history.entries.find((e) => e.id === r.entryId)).toMatchObject({
      applied: true,
      label: 'Crop and rotate Hero interior'
    });
    const edited = s.state.assets.assets[HERO];
    expect(edited).toMatchObject({
      id: HERO,
      name: 'Hero interior',
      altSuggestion: hero.altSuggestion,
      mime: 'image/webp',
      width: 800,
      height: 450
    });
    expect(edited.edit).toEqual({
      ...crop,
      source: { file: hero.file, mime: hero.mime, bytes: hero.bytes, hash: hero.hash, width: 1024, height: 1280 }
    });
    expect(sha(readFileSync(join(dir, edited.file)))).toBe(edited.hash);
    // Every use still shows the image, with the alt text it had.
    expect(c.snapshot()!.assetUsage[HERO]).toBe(uses);
    expect(JSON.stringify(s.state).match(new RegExp(`"assetId":"${HERO}"[^}]*`, 'g'))).toEqual(alts);
    // Its responsive copies are made of the edited picture once it lands.
    await until(
      () => !s.state.assets.assets[HERO].copiesPending && !!s.state.assets.assets[HERO].variants?.length,
      'the edited picture’s copies'
    );
    for (const v of s.state.assets.assets[HERO].variants!) {
      expect(existsSync(join(dir, v.file))).toBe(true);
      const m = await sharp(join(dir, v.file)).metadata();
      expect(m.width).toBe(v.width);
      expect(m.height).toBe(Math.round((v.width * 450) / 800));
    }

    // The same crop asked for again makes nothing while its picture is whole, and makes it again once another file took
    // its place (#6386), leaving that file as it is.
    const again = () => {
      const now = s.state.assets.assets[HERO];
      return c.editImage(HERO, { edit: crop, expected: { hash: now.hash, edit: crop, source: hero.hash }, opening });
    };
    expect(await again()).toEqual({ ok: true });
    const swapped = readFileSync(join(dir, hero.file));
    writeFileSync(join(dir, edited.file), swapped);
    expect(await again()).toMatchObject({ ok: true, entryId: expect.any(String) });
    const remade = s.state.assets.assets[HERO];
    expect(remade.file).not.toBe(edited.file);
    expect(remade.hash).toBe(edited.hash);
    expect(sha(readFileSync(join(dir, remade.file)))).toBe(edited.hash);
    expect(readFileSync(join(dir, edited.file)).equals(swapped)).toBe(true);
    await until(() => !s.state.assets.assets[HERO].copiesPending, 'the remade picture’s copies');

    // A dialog opened on the picture as it was before is too late: nothing changes.
    const revision = s.revision;
    const stale = await c.editImage(HERO, { edit: { rotate: 0 }, expected: { hash: hero.hash, edit: null, source: hero.hash }, opening });
    expect(stale).toEqual({
      ok: false,
      message: 'Hero interior changed while it was being cropped, so it was left as it is. Open Crop and rotate again.'
    });
    expect(s.revision).toBe(revision);
    const now = s.state.assets.assets[HERO];
    // The same picture with another edit, or another source, is not the image the dialog showed either.
    expect(
      await c.editImage(HERO, { edit: { rotate: 0 }, expected: { hash: now.hash, edit: { rotate: 90 }, source: hero.hash }, opening })
    ).toMatchObject({ ok: false, message: expect.stringMatching(/changed while it was being cropped/) });
    expect(
      await c.editImage(HERO, { edit: { rotate: 0 }, expected: { hash: now.hash, edit: crop, source: '0'.repeat(64) }, opening })
    ).toMatchObject({ ok: false, message: expect.stringMatching(/changed while it was being cropped/) });
    expect(s.revision).toBe(revision);
    // Asked for what it already is: nothing to do.
    expect(await c.editImage(HERO, { edit: crop, expected: { hash: now.hash, edit: crop, source: hero.hash }, opening })).toEqual({
      ok: true
    });
    expect(s.revision).toBe(revision);

    // A new crop is made of the source again.
    const second = await c.editImage(HERO, {
      edit: { rotate: 0, crop: { x: 0, y: 0, width: 1024, height: 640 } },
      expected: { hash: now.hash, edit: crop, source: hero.hash },
      opening
    });
    expect(second.ok).toBe(true);
    const recropped = s.state.assets.assets[HERO];
    expect(recropped).toMatchObject({
      width: 1024,
      height: 640,
      edit: { rotate: 0, crop: { x: 0, y: 0, width: 1024, height: 640 }, source: edited.edit!.source }
    });

    // Its picture gone from the folder, the same crop makes it again.
    await until(() => !s.state.assets.assets[HERO].copiesPending, 'the second crop’s copies');
    rmSync(join(dir, recropped.file));
    const rebuilt = await c.editImage(HERO, {
      edit: recropped.edit!,
      expected: { hash: recropped.hash, edit: recropped.edit!, source: hero.hash },
      opening
    });
    expect(rebuilt).toMatchObject({ ok: true, entryId: expect.any(String) });
    expect(sha(readFileSync(join(dir, recropped.file)))).toBe(recropped.hash);
    expect(s.state.assets.assets[HERO]).toMatchObject({ file: recropped.file, hash: recropped.hash, edit: recropped.edit });

    // An original that has left the project folder can't be cropped from, until it is located: only its very bytes.
    const kept = join(temp('kept'), 'hero.webp');
    writeFileSync(kept, readFileSync(join(dir, hero.file)));
    rmSync(join(dir, hero.file));
    const missing = await c.editImage(HERO, {
      edit: { rotate: 180 },
      expected: { hash: recropped.hash, edit: recropped.edit!, source: hero.hash },
      opening
    });
    expect(missing).toEqual({
      ok: false,
      message:
        "The original picture of Hero interior is missing from the project folder, so it can't be cropped or turned. Locate the original in Crop and rotate first."
    });
    const restoreWithout = await c.editImage(HERO, {
      edit: null,
      expected: { hash: recropped.hash, edit: recropped.edit!, source: hero.hash },
      opening
    });
    expect(restoreWithout).toEqual({
      ok: false,
      message:
        "The original picture of Hero interior is missing from the project folder, so it can't be shown as it was. Locate the original in Crop and rotate first."
    });
    expect(s.state.assets.assets[HERO].hash).toBe(recropped.hash);
    // A Locate for an original the image no longer has puts nothing back.
    expect(await c.locateEditSource(HERO, { file: 'static/assets/other-0a0b0c0d.jpg', hash: hero.hash }, kept)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/changed while the file was being chosen/)
    });
    expect(existsSync(join(dir, hero.file))).toBe(false);
    const other = sourceFile('other.jpg', await sidewaysJpeg());
    expect(await c.locateEditSource(HERO, { file: hero.file, hash: hero.hash }, other)).toEqual({
      ok: false,
      message: "other.jpg can't be used because it is not the original picture of Hero interior. Choose the file the image was added from."
    });
    expect(existsSync(join(dir, hero.file))).toBe(false);
    expect(await c.locateEditSource(HERO, { file: hero.file, hash: hero.hash }, kept)).toEqual({
      ok: true,
      message: 'The original of Hero interior is back in the project folder.'
    });
    expect(sha(readFileSync(join(dir, hero.file)))).toBe(hero.hash);
    expect(await c.locateEditSource(HERO, { file: hero.file, hash: hero.hash }, kept)).toEqual({
      ok: true,
      message: 'The original of Hero interior is already in the project folder.'
    });

    // Shown as it was: exactly the picture it was added as, with its copies made again.
    const back = await c.editImage(HERO, {
      edit: null,
      expected: { hash: recropped.hash, edit: recropped.edit!, source: hero.hash },
      opening
    });
    expect(back).toMatchObject({ ok: true, entryId: expect.any(String) });
    expect(c.snapshot()!.history.entries.find((e) => e.id === back.entryId)).toMatchObject({ label: 'Show Hero interior as it was' });
    await until(() => !s.state.assets.assets[HERO].copiesPending, 'the source’s copies');
    const { variants, ...rest } = s.state.assets.assets[HERO];
    const { variants: before, ...added } = hero;
    expect(rest).toEqual(added);
    expect([...(variants ?? [])].map((v) => v.file).sort()).toEqual([...(before ?? [])].map((v) => v.file).sort());

    // Undo brings the crop back, its picture still in the project.
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.assets.assets[HERO]).toMatchObject({ hash: recropped.hash, edit: recropped.edit });
    expect(existsSync(join(dir, recropped.file))).toBe(true);
  }, 120_000);

  it('is the editor’s alone: an AI request cannot crop or turn an image', async () => {
    const { c } = await openProject();
    const s = c.session!;
    const hero = s.state.assets.assets[HERO];
    const r = await s.apply(
      {
        operations: [
          {
            type: 'asset.edit',
            assetId: HERO,
            edit: { rotate: 90 },
            file: hero.file,
            mime: hero.mime,
            bytes: hero.bytes,
            hash: hero.hash,
            width: 1280,
            height: 1024
          }
        ]
      },
      { label: 'Turn', source: 'ai' }
    );
    expect(r).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/Only the editor can crop or turn an image/) }
    });
    expect(s.state.assets.assets[HERO]).toEqual(hero);
  }, 60_000);
});

describe('a crop and turn carried over to a new file (#4640)', () => {
  const edited = () => {
    const s = createStarterState('blank', 'Edits', false);
    s.assets.assets.a_photo = image();
    return applyOperations(s, [editOp()]).state;
  };
  const source = { file: 'static/assets/new-0a0b0c0d.jpg', mime: 'image/jpeg', bytes: 900, hash: '4'.repeat(64), width: 300, height: 400 };
  const carried = (over: Partial<Extract<EditOperation, { type: 'asset.relink' }>> = {}): EditOperation => ({
    type: 'asset.relink',
    assetId: 'a_photo',
    file: 'static/assets/new-5e5e5e5e.jpg',
    mime: 'image/jpeg',
    bytes: 500,
    hash: '5'.repeat(64),
    width: 200,
    height: 100,
    edit: { rotate: 90, crop: { x: 10, y: 20, width: 200, height: 100 }, source },
    copiesPending: true,
    ...over
  });

  it('shows the picture the edit makes of the new file, keeping that file as its source', () => {
    expect(validateOperation(carried()).ok).toBe(true);
    const a = applyOperations(edited(), [carried()]).state.assets.assets.a_photo;
    expect(a).toMatchObject({ id: 'a_photo', file: 'static/assets/new-5e5e5e5e.jpg', width: 200, height: 100, copiesPending: true });
    expect(a.variants).toBeUndefined();
    expect(a.edit).toEqual({ rotate: 90, crop: { x: 10, y: 20, width: 200, height: 100 }, source });
  });

  it('refuses an edit the new file can’t make, a picture of the wrong size or format, copies, or another kind of asset', () => {
    const refused = (op: EditOperation) => expect(() => applyOperations(edited(), [op])).toThrow();
    refused(carried({ edit: { rotate: 0, crop: { x: 200, y: 0, width: 200, height: 100 }, source } }));
    refused(carried({ width: 199 }));
    refused(carried({ file: 'static/assets/new-5e5e5e5e.png', mime: 'image/png' }));
    refused(carried({ variants: [{ width: 100, file: 'static/assets/new-5e5e5e5e-100w.jpg' }] }));
    refused(carried({ edit: { rotate: 90, crop: { x: 0, y: 0, width: 400, height: 300 }, source } }));
    refused(carried({ edit: { rotate: 0, source: { ...source, file: 'static/assets/new-0a0b0c0d.svg', mime: 'image/svg+xml' } } }));
    const withDoc = edited();
    withDoc.assets.assets.a_doc = {
      ...image({ id: 'a_doc' }),
      kind: 'document',
      file: 'static/assets/menu-1a2b3c4d.pdf',
      mime: 'application/pdf'
    };
    expect(() =>
      applyOperations(withDoc, [
        {
          type: 'asset.relink',
          assetId: 'a_doc',
          file: 'static/assets/m-1a2b3c4d.pdf',
          mime: 'application/pdf',
          bytes: 1,
          hash: '6'.repeat(64),
          copiesPending: true
        }
      ])
    ).toThrow();
  });
});

describe('Replace file for an image in Assets (#4640)', () => {
  const crop = { rotate: 90 as const, crop: { x: 100, y: 50, width: 800, height: 450 } };
  /** A plain JPEG of `width` × `height`. */
  const picture = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: { r: 30, g: 120, b: 200 } } })
      .jpeg()
      .toBuffer();

  it('gives a present image a new picture in one step, its uses and alt text kept, the alt text to check', async () => {
    const { c, dir } = await openProject();
    const s = c.session!;
    const hero = s.state.assets.assets[HERO];
    const uses = c.snapshot()!.assetUsage[HERO];
    const file = sourceFile('studio.jpg', await picture(800, 600));
    const r = await c.locateAsset(HERO, file);
    expect(r).toMatchObject({ ok: true, message: 'studio.jpg now shows wherever Hero interior is used.', entryId: expect.any(String) });
    expect(r.altReview!.length).toBeGreaterThan(0);
    expect(c.snapshot()!.history.entries.find((e) => e.id === r.entryId)).toMatchObject({ label: 'Replace the file of Hero interior' });
    const now = s.state.assets.assets[HERO];
    expect(now).toMatchObject({ id: HERO, mime: 'image/jpeg', width: 800, height: 600, hash: r.hash, originalName: 'studio.jpg' });
    expect(sha(readFileSync(join(dir, now.file)))).toBe(now.hash);
    // Its responsive copies are the new picture's, made before it lands.
    expect(now.variants?.length).toBeGreaterThan(0);
    expect(now.variants!.every((v) => !(hero.variants ?? []).some((h) => h.file === v.file))).toBe(true);
    for (const v of now.variants!) expect((await sharp(join(dir, v.file)).metadata()).width).toBe(v.width);
    expect(c.snapshot()!.assetUsage[HERO]).toBe(uses);
    // One undo puts the old picture back.
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.assets.assets[HERO]).toMatchObject({ file: hero.file, hash: hero.hash });
    // The same picture again changes nothing.
    const same = sourceFile('hero.webp', readFileSync(join(dir, hero.file)));
    const revision = s.revision;
    expect(await c.locateAsset(HERO, same)).toEqual({ ok: true, message: 'Hero interior already has that file.' });
    expect(s.revision).toBe(revision);
  }, 120_000);

  it('carries a crop and turn over to a picture of the same shape, cutting the same part, in the same one step', async () => {
    const { c, dir } = await openProject();
    const s = c.session!;
    const opening = c.snapshot()!.workspaceKey;
    const hero = s.state.assets.assets[HERO];
    expect((await c.editImage(HERO, { edit: crop, expected: { hash: hero.hash, edit: null, source: hero.hash }, opening })).ok).toBe(true);
    const cropped = s.state.assets.assets[HERO];
    await until(() => !s.state.assets.assets[HERO].copiesPending, 'the crop’s copies');
    const entries = c.snapshot()!.history.entries.length;
    // Hero is 1024 × 1280; half its size is the same shape.
    const r = await c.locateAsset(HERO, sourceFile('studio.jpg', await picture(512, 640)));
    expect(r).toMatchObject({ ok: true, message: 'studio.jpg now shows wherever Hero interior is used, cropped and rotated as before.' });
    expect(c.snapshot()!.history.entries.length).toBe(entries + 1);
    const now = s.state.assets.assets[HERO];
    expect(now.edit).toMatchObject({
      rotate: 90,
      crop: { x: 50, y: 25, width: 400, height: 225 },
      source: { width: 512, height: 640, mime: 'image/jpeg' }
    });
    expect(now).toMatchObject({ width: 400, height: 225, mime: 'image/jpeg', hash: r.hash });
    expect(sha(readFileSync(join(dir, now.file)))).toBe(now.hash);
    expect(sha(readFileSync(join(dir, now.edit!.source.file)))).toBe(now.edit!.source.hash);
    expect(await sharp(join(dir, now.file)).metadata()).toMatchObject({ width: 400, height: 225 });
    // Its copies are made of the edited picture once it lands.
    expect(now.copiesPending).toBe(true);
    await until(
      () => !s.state.assets.assets[HERO].copiesPending && !!s.state.assets.assets[HERO].variants?.length,
      'the carried crop’s copies'
    );
    for (const v of s.state.assets.assets[HERO].variants!)
      expect((await sharp(join(dir, v.file)).metadata()).height).toBe(Math.round((v.width * 225) / 400));
    // Undo goes back to the old picture and its crop.
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.assets.assets[HERO]).toMatchObject({ file: cropped.file, hash: cropped.hash, edit: cropped.edit });
  }, 120_000);

  it('clears a crop that doesn’t fit the new picture, and says so', async () => {
    const { c } = await openProject();
    const s = c.session!;
    const opening = c.snapshot()!.workspaceKey;
    const hero = s.state.assets.assets[HERO];
    expect((await c.editImage(HERO, { edit: crop, expected: { hash: hero.hash, edit: null, source: hero.hash }, opening })).ok).toBe(true);
    const r = await c.locateAsset(HERO, sourceFile('square.jpg', await picture(600, 600)));
    expect(r).toMatchObject({
      ok: true,
      message:
        'square.jpg now shows wherever Hero interior is used. Its crop and rotation were cleared: they don’t fit the new picture, which is 600 × 600.'
    });
    expect(s.state.assets.assets[HERO]).toMatchObject({ width: 600, height: 600, hash: r.hash });
    expect(s.state.assets.assets[HERO].edit).toBeUndefined();
    // A picture that can't be cropped at all clears it too.
    expect((await s.undo()).ok).toBe(true);
    const svg = sourceFile(
      'mark.svg',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>')
    );
    expect(await c.locateAsset(HERO, svg)).toMatchObject({
      ok: true,
      message:
        'mark.svg now shows wherever Hero interior is used. Its crop and rotation were cleared: only a JPEG, PNG, WebP or AVIF picture can be cropped or turned.'
    });
    expect(s.state.assets.assets[HERO].edit).toBeUndefined();
    // So does one that moves, though it is the same shape and the crop would fit it.
    expect((await s.undo()).ok).toBe(true);
    const frame = (background: string) =>
      sharp({ create: { width: 64, height: 80, channels: 3, background } })
        .png()
        .toBuffer();
    const moving = await sharp([await frame('#f00'), await frame('#00f')], { join: { animated: true } })
      .webp()
      .toBuffer();
    expect(await c.locateAsset(HERO, sourceFile('spin.webp', moving))).toMatchObject({
      ok: true,
      message:
        'spin.webp now shows wherever Hero interior is used. Its crop and rotation were cleared: the new picture moves, and only a still picture can be cropped or turned.'
    });
    expect(s.state.assets.assets[HERO]).toMatchObject({ mime: 'image/webp', width: 64, height: 80 });
    expect(s.state.assets.assets[HERO].edit).toBeUndefined();
  }, 120_000);
});
