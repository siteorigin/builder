/**
 * The page kept from a project's last opening (#1766), on disk: what it was rendered from, checked as the project opens
 * (main/kept-page-inputs), and where it is kept, bounded across projects (main/kept-page-store).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildIdentity,
  heldAsFiles,
  heldAsInputs,
  inputsSame,
  inputsUnchanged,
  takeInputs as takeOrNull
} from '../../src/main/kept-page-inputs';
import { KeptPageStore, keptKey, KEPT_MAX_RECORD, type KeptRecord } from '../../src/main/kept-page-store';
import { keptPageFits, readKeptFrame, type KeptPageInfo } from '../../src/shared/kept-page';

/** The project's files, when it is one whose files can all be accounted for. */
const takeInputs = async (dir: string, opts: { settleMs: number }) => {
  const taken = await takeOrNull(dir, opts);
  if (!taken) throw new Error('the project could not be inventoried');
  return taken;
};

const dirs: string[] = [];
const made = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A project's files, each last changed a minute ago, so their stats can stand for their bytes. */
function project(): string {
  const dir = made('so-kept-project-');
  const files: Record<string, string> = {
    'siteorigin.project.json': '{"schemaVersion":1}',
    'package.json': '{}',
    'siteorigin/site.json': '{"name":"Harbour"}',
    'siteorigin/pages/home.json': '{"title":"Home"}',
    'src/routes/+page.svelte': '<h1>Home</h1>',
    'static/hero.jpg': 'jpeg bytes'
  };
  const old = new Date(Date.now() - 60_000);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), text);
    utimesSync(join(dir, rel), old, old);
  }
  return dir;
}

const SETTLE = { settleMs: 3000 };

describe('what a kept page was rendered from', () => {
  it('is the same project while nothing in it changes', async () => {
    const dir = project();
    const { inputs } = await takeInputs(dir, SETTLE);
    expect(Object.keys(inputs)).toEqual(
      expect.arrayContaining([
        'siteorigin/site.json',
        'src/routes/+page.svelte',
        'static/hero.jpg',
        'package.json',
        'siteorigin.project.json'
      ])
    );
    expect(await inputsUnchanged(dir, inputs, SETTLE)).toBe(true);
  });

  it('is checked by its files’ stats alone while they can stand for their bytes, reading none of them again', async () => {
    const dir = project();
    await new Promise((r) => setTimeout(r, 5));
    const { inputs } = await takeInputs(dir, { settleMs: 0 });
    expect(
      Object.values(inputs)
        .filter((i) => i.hash !== '-')
        .every((i) => i.trusted)
    ).toBe(true);
    expect(await inputsUnchanged(dir, inputs, { settleMs: 0, rereadBytes: 0 })).toBe(true);
    // Written again since, with the same bytes: its stat no longer stands for them, so it is read.
    const bytes = await fs.readFile(join(dir, 'static/hero.jpg'));
    rmSync(join(dir, 'static/hero.jpg'));
    writeFileSync(join(dir, 'static/hero.jpg'), bytes);
    expect(await inputsUnchanged(dir, inputs, { settleMs: 0, rereadBytes: 0 })).toBe(false);
    expect(await inputsUnchanged(dir, inputs, { settleMs: 0 })).toBe(true);
  });

  it('is another project once a document, the code or a public file is edited outside the app', async () => {
    for (const rel of ['siteorigin/pages/home.json', 'src/routes/+page.svelte', 'static/hero.jpg', 'package.json']) {
      const dir = project();
      const { inputs } = await takeInputs(dir, SETTLE);
      writeFileSync(join(dir, rel), 'changed');
      expect(await inputsUnchanged(dir, inputs, SETTLE)).toBe(false);
    }
  });

  it('is another project once a file is added or removed (a pull, a restored version), or a configuration file appears', async () => {
    const added = project();
    const a = await takeInputs(added, SETTLE);
    writeFileSync(join(added, 'src/routes/extra.js'), 'export {}');
    expect(await inputsUnchanged(added, a.inputs, SETTLE)).toBe(false);

    const removed = project();
    const b = await takeInputs(removed, SETTLE);
    rmSync(join(removed, 'static/hero.jpg'));
    expect(await inputsUnchanged(removed, b.inputs, SETTLE)).toBe(false);

    const configured = project();
    const c = await takeInputs(configured, SETTLE);
    writeFileSync(join(configured, 'vite.config.js'), 'export default {}');
    expect(await inputsUnchanged(configured, c.inputs, SETTLE)).toBe(false);
  });

  it('a file written again with the same bytes (a checkout, a copy) is read again and found the same', async () => {
    const dir = project();
    const { inputs } = await takeInputs(dir, SETTLE);
    rmSync(join(dir, 'static/hero.jpg'));
    writeFileSync(join(dir, 'static/hero.jpg'), 'jpeg bytes');
    expect(await inputsUnchanged(dir, inputs, SETTLE)).toBe(true);
    // A replacement of the same size is read, not taken on its size.
    writeFileSync(join(dir, 'static/hero.jpg'), 'JPEG BYTES');
    expect(await inputsUnchanged(dir, inputs, SETTLE)).toBe(false);
  });

  it('is not checked by reading more than its limit again: a project changed that much shows the outline', async () => {
    const dir = project();
    const { inputs } = await takeInputs(dir, SETTLE);
    for (const rel of Object.keys(inputs).filter((r) => inputs[r].hash !== '-')) {
      const bytes = await fs.readFile(join(dir, rel));
      rmSync(join(dir, rel));
      writeFileSync(join(dir, rel), bytes);
    }
    expect(await inputsUnchanged(dir, inputs, { ...SETTLE, rereadBytes: 10 })).toBe(false);
    expect(await inputsUnchanged(dir, inputs, SETTLE)).toBe(true);
  });

  it('a file just written when the page was pictured, whose stat cannot stand for its bytes, is read again', async () => {
    const dir = project();
    writeFileSync(join(dir, 'src/routes/+page.svelte'), '<h1>Fresh</h1>');
    const { inputs } = await takeInputs(dir, SETTLE);
    expect(inputs['src/routes/+page.svelte'].trusted).toBe(false);
    expect(await inputsUnchanged(dir, inputs, SETTLE)).toBe(true);
    writeFileSync(join(dir, 'src/routes/+page.svelte'), '<h1>Later</h1>');
    expect(await inputsUnchanged(dir, inputs, SETTLE)).toBe(false);
  });

  it('covers every file at the project’s top, and refuses a project with a folder there its code could import from', async () => {
    const dir = project();
    writeFileSync(join(dir, 'README.md'), 'Harbour');
    const { inputs } = await takeInputs(dir, SETTLE);
    expect(inputs['README.md']?.hash).not.toBe('-');
    writeFileSync(join(dir, 'README.md'), 'Harbour, edited');
    expect(await inputsUnchanged(dir, inputs, SETTLE)).toBe(false);
    // A file a file browser leaves, and the tools', the dev server's and the app's own folders, change nothing.
    const quiet = project();
    const q = await takeInputs(quiet, SETTLE);
    writeFileSync(join(quiet, '.DS_Store'), 'x');
    for (const d of ['node_modules', '.svelte-kit', '.siteorigin']) mkdirSync(join(quiet, d));
    expect(await inputsUnchanged(quiet, q.inputs, SETTLE)).toBe(true);
    // A build's output changes nothing either.
    mkdirSync(join(quiet, 'build'));
    expect(await inputsUnchanged(quiet, q.inputs, SETTLE)).toBe(true);
    // A folder of the project's own at its top, and a file at its top whatever its name.
    mkdirSync(join(quiet, 'content'));
    expect(await inputsUnchanged(quiet, q.inputs, SETTLE)).toBe(false);
    expect(await takeOrNull(quiet, SETTLE)).toBeNull();
    const temp = project();
    const t = await takeInputs(temp, SETTLE);
    writeFileSync(join(temp, 'banner.tmp'), 'x');
    expect(await inputsUnchanged(temp, t.inputs, SETTLE)).toBe(false);
  });

  it('tells a file only just written, changed and put back while the page was pictured, by its stat too', async () => {
    const dir = project();
    writeFileSync(join(dir, 'static/hero.jpg'), 'fresh hero');
    const before = await takeInputs(dir, SETTLE);
    expect(before.inputs['static/hero.jpg'].trusted).toBe(false);
    writeFileSync(join(dir, 'static/hero.jpg'), 'another hero');
    writeFileSync(join(dir, 'static/hero.jpg'), 'fresh hero');
    const after = await takeInputs(dir, SETTLE);
    expect(after.fingerprint).toBe(before.fingerprint);
    expect(inputsSame(before, after)).toBe(false);
  });

  it('tells a file changed and put back while the page was pictured from one left alone, by its stat', async () => {
    const dir = project();
    await new Promise((r) => setTimeout(r, 5));
    const before = await takeInputs(dir, { settleMs: 0 });
    expect(inputsSame(before, await takeInputs(dir, { settleMs: 0 }))).toBe(true);
    const bytes = await fs.readFile(join(dir, 'static/hero.jpg'));
    writeFileSync(join(dir, 'static/hero.jpg'), 'another hero');
    writeFileSync(join(dir, 'static/hero.jpg'), bytes);
    const after = await takeInputs(dir, { settleMs: 0 });
    expect(after.fingerprint).toBe(before.fingerprint);
    expect(inputsSame(before, after)).toBe(false);
  });

  it('is the documents the project holds only while their files are those documents, byte for byte', async () => {
    const dir = project();
    const { inputs } = await takeInputs(dir, SETTLE);
    const held = new Map([
      ['siteorigin.project.json', '{"schemaVersion":1}'],
      ['siteorigin/site.json', '{"name":"Harbour"}'],
      ['siteorigin/pages/home.json', '{"title":"Home"}']
    ]);
    expect(heldAsInputs(inputs, held)).toBe(true);
    // Changed outside the app and not read in yet, or one it holds that the folder does not have.
    expect(heldAsInputs(inputs, new Map([...held, ['siteorigin/pages/home.json', '{"title":"Home, edited"}']]))).toBe(false);
    expect(heldAsInputs(inputs, new Map([...held, ['siteorigin/pages/about.json', '{}']]))).toBe(false);
    // A document file the project does not hold (added outside the app, not read in yet).
    expect(
      heldAsInputs(
        inputs,
        new Map([
          ['siteorigin.project.json', '{"schemaVersion":1}'],
          ['siteorigin/site.json', '{"name":"Harbour"}']
        ])
      )
    ).toBe(false);
    // A file the folder has that is no document is the project's own business.
    expect(heldAsInputs({ ...inputs, 'siteorigin/draft-assets/a.jpg': { stamp: 's', hash: 'h', trusted: true } }, held)).toBe(true);
  });

  it('is the documents the project holds when another tool formatted their files otherwise, saying the same', async () => {
    const dir = project();
    writeFileSync(join(dir, 'siteorigin/site.json'), '{  "name" :\n"Harbour" }');
    const { inputs } = await takeInputs(dir, SETTLE);
    const held = new Map([
      ['siteorigin.project.json', '{"schemaVersion":1}'],
      ['siteorigin/site.json', '{\n  "name": "Harbour"\n}\n'],
      ['siteorigin/pages/home.json', '{"title":"Home"}']
    ]);
    expect(heldAsInputs(inputs, held)).toBe(false);
    expect(await heldAsFiles(dir, inputs, held)).toBe(true);
    // Saying something else, or changed since it was recorded, it is not.
    expect(await heldAsFiles(dir, inputs, new Map([...held, ['siteorigin/site.json', '{"name":"Elsewhere"}']]))).toBe(false);
    writeFileSync(join(dir, 'siteorigin/site.json'), '{"name":"Harbour" }');
    expect(await heldAsFiles(dir, inputs, held)).toBe(false);
  });

  it('gives vercel.json a stat like any other file, so two passes over an unchanged project are the same', async () => {
    const dir = project();
    writeFileSync(join(dir, 'vercel.json'), '{}');
    await new Promise((r) => setTimeout(r, 5));
    const before = await takeInputs(dir, { settleMs: 0 });
    expect(before.inputs['vercel.json']?.stamp).toEqual(expect.any(String));
    expect(inputsSame(before, await takeInputs(dir, { settleMs: 0 }))).toBe(true);
  });

  it('cannot tell a file unchanged whose stat could not be taken', () => {
    const at = (stamp: string | null) => ({ fingerprint: 'f', inputs: { 'static/a.jpg': { stamp, hash: 'h', trusted: false } } });
    expect(inputsSame(at(null), at(null))).toBe(false);
    expect(inputsSame(at('1:2:3:4:5'), at('1:2:3:4:5'))).toBe(true);
  });

  it('is the documents the project holds when a checkout gave their files CRLF line endings', async () => {
    const dir = project();
    writeFileSync(join(dir, 'siteorigin/site.json'), '{\r\n  "name": "Harbour"\r\n}\r\n');
    const { inputs } = await takeInputs(dir, SETTLE);
    const held = new Map([
      ['siteorigin.project.json', '{"schemaVersion":1}'],
      ['siteorigin/site.json', '{\n  "name": "Harbour"\n}\n'],
      ['siteorigin/pages/home.json', '{"title":"Home"}']
    ]);
    expect(heldAsInputs(inputs, held)).toBe(true);
  });

  it('names the build and every theme pack it has: an update to either is another build', () => {
    const packs = [{ id: 'foundation', version: '1.0.0', digest: 'a' }];
    const build = buildIdentity('0.1.0', 'abc', '2026-11-28T00:00:00Z', packs);
    expect(buildIdentity('0.1.0', 'abc', '2026-11-28T00:00:00Z', [...packs])).toBe(build);
    expect(buildIdentity('0.1.1', 'abc', '2026-11-28T00:00:00Z', packs)).not.toBe(build);
    expect(buildIdentity('0.1.0', 'abd', '2026-11-28T00:00:00Z', packs)).not.toBe(build);
    expect(buildIdentity('0.1.0', 'abc', '2026-11-28T00:00:00Z', [{ ...packs[0], digest: 'b' }])).not.toBe(build);
    expect(buildIdentity('0.1.0', 'abc', '2026-11-28T00:00:00Z', [...packs, { id: 'harbour', version: '2.0.0', digest: 'c' }])).not.toBe(
      build
    );
    expect(buildIdentity('0.1.0', 'abc', '2026-11-29T00:00:00Z', packs)).not.toBe(build);
    expect(buildIdentity('0.1.0', 'abc', '2026-11-28T00:00:00Z', [{ ...packs[0], version: '1.0.1' }])).not.toBe(build);
    // The order packs are listed in is not another build.
    const two = [packs[0], { id: 'harbour', version: '2.0.0', digest: 'c' }];
    expect(buildIdentity('0.1.0', 'abc', '2026-11-28T00:00:00Z', [...two].reverse())).toBe(
      buildIdentity('0.1.0', 'abc', '2026-11-28T00:00:00Z', two)
    );
  });
});

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const frame = { pageId: 'home', route: '/', width: 1280, height: 760, scale: 1, dpr: 1, scheme: 'light' as const };
function record(dir: string, picture: Buffer, over: Partial<KeptRecord> = {}): KeptRecord {
  const page: KeptPageInfo = { ...frame, token: sha(picture), pixelWidth: 1280, pixelHeight: 760 };
  return {
    dir,
    page,
    format: 'png',
    build: 'build',
    fingerprint: 'f',
    inputs: { 'package.json': { stamp: 's', hash: 'h', trusted: true } },
    ...over
  };
}

describe('where kept pages are kept', () => {
  it('keeps one page for each project, and hands back the picture its record names', async () => {
    const store = new KeptPageStore(made('so-kept-store-'));
    const picture = Buffer.from('a picture');
    await store.write(record('/p/a', picture), picture);
    const r = await store.record('/p/a');
    expect(r?.page.token).toBe(sha(picture));
    expect((await store.picture(r!))?.equals(picture)).toBe(true);
    // A newer one takes its place.
    const next = Buffer.from('a later picture');
    await store.write(record('/p/a', next), next);
    expect((await store.picture((await store.record('/p/a'))!))?.equals(next)).toBe(true);
    expect(await store.record('/p/b')).toBeNull();
  });

  it('removes a picture cut short or replaced, a record of the wrong shape or for another folder, and counts them as nothing kept', async () => {
    const root = made('so-kept-store-');
    const store = new KeptPageStore(root);
    const picture = Buffer.from('a picture');
    await store.write(record('/p/a', picture), picture);
    await fs.writeFile(join(root, `${keptKey('/p/a')}.pic`), 'a pict');
    expect(await store.picture((await store.record('/p/a'))!)).toBeNull();
    expect(await store.record('/p/a')).toBeNull();

    await store.write(record('/p/b', picture), picture);
    // Each field of the wrong shape on its own.
    for (const over of [
      { page: { ...record('/p/b', picture).page, token: 'x' } },
      { format: 'gif' },
      { build: 1 },
      { fingerprint: null },
      { inputs: { a: { stamp: 1, hash: 'h', trusted: true } } }
    ]) {
      await store.write(record('/p/b', picture), picture);
      await fs.writeFile(join(root, `${keptKey('/p/b')}.json`), JSON.stringify({ ...record('/p/b', picture), ...over }));
      expect(await store.record('/p/b'), JSON.stringify(over)).toBeNull();
      expect(readdirSync(root).filter((n) => n.startsWith(keptKey('/p/b')))).toEqual([]);
    }

    await store.write(record('/p/c', picture), picture);
    await fs.writeFile(join(root, `${keptKey('/p/c')}.json`), JSON.stringify(record('/p/elsewhere', picture)));
    expect(await store.record('/p/c')).toBeNull();
  });

  it('keeps the page’s remembered element apart from its picture, for the frame it was measured in only, and gone with it', async () => {
    const root = made('so-kept-store-');
    const store = new KeptPageStore(root);
    // Nothing kept for a project with no picture.
    await store.writePlace('/p/none', frame, { key: 'home/hero', fits: true });
    expect(readdirSync(root).filter((n) => n.startsWith(keptKey('/p/none')))).toEqual([]);
    const picture = Buffer.from('a picture');
    await store.write(record('/p/a', picture), picture);
    expect((await store.record('/p/a'))?.page.place).toBeUndefined();
    await store.writePlace('/p/a', frame, { key: 'home/hero', fits: true });
    expect((await store.record('/p/a'))?.page.place).toEqual({ key: 'home/hero', fits: true });
    // A newer picture has its own: the one measured on the last goes with it, unless it is given along.
    await store.write(record('/p/a', picture), picture);
    expect((await store.record('/p/a'))?.page.place).toBeUndefined();
    await store.write(record('/p/a', picture), picture, { key: 'home/hero', fits: true });
    expect((await store.record('/p/a'))?.page.place).toEqual({ key: 'home/hero', fits: true });
    // One measured at another width, or on another page, is not this picture's.
    await store.writePlace('/p/a', { ...frame, width: 1024 }, { key: 'home/hero', fits: true });
    expect((await store.record('/p/a'))?.page.place).toBeUndefined();
    await store.writePlace('/p/a', { ...frame, pageId: 'about', route: '/about/' }, { key: 'about/x', fits: true });
    expect((await store.record('/p/a'))?.page.place).toBeUndefined();
    await store.writePlace('/p/a', frame, { key: 'home/hero', fits: true });
    await store.drop('/p/a');
    expect(readdirSync(root).filter((n) => n.startsWith(keptKey('/p/a')))).toEqual([]);
  });

  it('keeps no record larger than its limit, and reads none that is', async () => {
    const root = made('so-kept-store-');
    const store = new KeptPageStore(root);
    const picture = Buffer.from('a picture');
    const inputs = Object.fromEntries(
      Array.from({ length: 60_000 }, (_, i) => [`static/${'x'.repeat(40)}-${i}.jpg`, { stamp: 's', hash: 'h'.repeat(64), trusted: true }])
    );
    await expect(store.write(record('/p/a', picture, { inputs }), picture)).rejects.toThrow(/too many files/);
    expect(await store.record('/p/a')).toBeNull();
    writeFileSync(join(root, `${keptKey('/p/b')}.json`), 'x'.repeat(KEPT_MAX_RECORD + 1));
    expect(await store.record('/p/b')).toBeNull();
    expect(existsSync(join(root, `${keptKey('/p/b')}.json`))).toBe(false);
  });

  it('never keeps a picture under a record that names other bytes', async () => {
    const store = new KeptPageStore(made('so-kept-store-'));
    await expect(store.write(record('/p/a', Buffer.from('one')), Buffer.from('two'))).rejects.toThrow();
    expect(await store.record('/p/a')).toBeNull();
  });

  it('never evicts the one just kept, even when it alone is over the limit', async () => {
    const store = new KeptPageStore(made('so-kept-store-'), { entries: 5, bytes: 10 });
    const a = Buffer.from('a picture larger than the whole limit');
    await store.write(record('/p/a', a), a);
    expect(await store.record('/p/a')).not.toBeNull();
    // The next one takes its place.
    const b = Buffer.from('another picture larger than the limit');
    await store.write(record('/p/b', b), b);
    expect(await store.record('/p/a')).toBeNull();
    expect(await store.record('/p/b')).not.toBeNull();
  });

  it('is bounded across many projects, the least recently used going first, and never the one just kept', async () => {
    const root = made('so-kept-store-');
    const store = new KeptPageStore(root, { entries: 3, bytes: 1_000_000 });
    for (const [i, name] of ['a', 'b', 'c', 'd', 'e'].entries()) {
      const picture = Buffer.from(`picture ${name}`);
      await store.write(record(`/p/${name}`, picture), picture);
      // Each one used a second after the last.
      const at = new Date(Date.now() - 10_000 + i * 1000);
      utimesSync(join(root, `${keptKey(`/p/${name}`)}.json`), at, at);
    }
    const kept = async () =>
      (await Promise.all(['a', 'b', 'c', 'd', 'e'].map(async (n) => ((await store.record(`/p/${n}`)) ? n : null)))).filter(Boolean);
    expect(await kept()).toEqual(['c', 'd', 'e']);
    // Opening one counts as using it.
    await store.touch('/p/c');
    const picture = Buffer.from('picture f');
    await store.write(record('/p/f', picture), picture);
    expect((await kept()).sort()).toEqual(['c', 'e']);
    expect(await store.record('/p/f')).not.toBeNull();
  });

  it('is bounded in bytes too, and leaves nothing of a write that never finished', async () => {
    const root = made('so-kept-store-');
    const big = Buffer.alloc(4000, 1);
    writeFileSync(join(root, '.left.tmp.pic'), 'from a write that never finished');
    const store = new KeptPageStore(root, { entries: 10, bytes: 10_000 });
    for (const name of ['a', 'b', 'c']) {
      const picture = Buffer.concat([big, Buffer.from(name)]);
      await store.write(record(`/p/${name}`, picture), picture);
    }
    expect(readdirSync(root).filter((n) => n.endsWith('.pic')).length).toBe(2);
    expect(readdirSync(root).some((n) => n.includes('.tmp.'))).toBe(false);
  });
});

describe('a kept page and the frame it is shown in', () => {
  const kept: KeptPageInfo = { ...frame, scale: 2, token: 'b'.repeat(64), pixelWidth: 2560, pixelHeight: 1520 };

  it('fits only the frame it was taken of, at the size that comes to in pixels', () => {
    expect(keptPageFits(kept, { ...frame, scale: 2 })).toBe(true);
    // A fit zoom worked out again to the last bit is the same zoom.
    expect(keptPageFits(kept, { ...frame, scale: 2 * (1 + 1e-9) })).toBe(true);
    expect(keptPageFits(kept, { ...frame, scale: 1.9 })).toBe(false);
    expect(keptPageFits({ ...kept, pixelWidth: 2000 }, { ...frame, scale: 2 })).toBe(false);
    // A pixel either way of the size the frame comes to is that size, rounded; two are another size.
    expect(keptPageFits({ ...kept, pixelWidth: 2561, pixelHeight: 1519 }, { ...frame, scale: 2 })).toBe(true);
    expect(keptPageFits({ ...kept, pixelWidth: 2562 }, { ...frame, scale: 2 })).toBe(false);
    // The same zoom on a screen of another pixel ratio is another page to the page: it picks its images by it.
    expect(keptPageFits(kept, { ...frame, scale: 2, dpr: 2 })).toBe(false);
  });

  it('reads only a frame the canvas can have: a page, a whole layout size, a pixel ratio and a scheme', () => {
    expect(readKeptFrame(frame)).toEqual(frame);
    for (const bad of [
      null,
      'x',
      { ...frame, pageId: '' },
      { ...frame, route: '//evil' },
      { ...frame, route: 'home' },
      { ...frame, width: 1280.5 },
      { ...frame, height: 760.5 },
      { ...frame, height: 20 },
      { ...frame, scale: 0 },
      { ...frame, dpr: 0 },
      { ...frame, scale: 8, dpr: 1 },
      { ...frame, scheme: 'blue' },
      { ...frame, width: 4000, height: 8000, scale: 8, dpr: 8 }
    ])
      expect(readKeptFrame(bad), JSON.stringify(bad)).toBeNull();
  });
});
