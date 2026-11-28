/**
 * The page kept from a project's last opening (#1766), on disk: what it was rendered from, checked as the project opens
 * (main/kept-page-inputs), and where it is kept, bounded across projects (main/kept-page-store).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIdentity, inputsUnchanged, takeInputs } from '../../src/main/kept-page-inputs';
import { KeptPageStore, keptKey, type KeptRecord } from '../../src/main/kept-page-store';
import { keptPageFits, readKeptFrame, type KeptPageInfo } from '../../src/shared/kept-page';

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
    expect(Object.keys(inputs)).toEqual(expect.arrayContaining(['siteorigin/site.json', 'src/routes/+page.svelte', 'static/hero.jpg', 'package.json', 'siteorigin.project.json']));
    expect(await inputsUnchanged(dir, inputs, SETTLE)).toBe(true);
  });

  it('is checked by its files’ stats alone while they can stand for their bytes, reading none of them again', async () => {
    const dir = project();
    await new Promise((r) => setTimeout(r, 5));
    const { inputs } = await takeInputs(dir, { settleMs: 0 });
    expect(Object.values(inputs).filter((i) => i.hash !== '-').every((i) => i.trusted)).toBe(true);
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

  it('names the build and every theme pack it has: an update to either is another build', () => {
    const packs = [{ id: 'foundation', version: '1.0.0', digest: 'a' }];
    const build = buildIdentity('0.1.0', 'abc', '2026-11-28T00:00:00Z', packs);
    expect(buildIdentity('0.1.0', 'abc', '2026-11-28T00:00:00Z', [...packs])).toBe(build);
    expect(buildIdentity('0.1.1', 'abc', '2026-11-28T00:00:00Z', packs)).not.toBe(build);
    expect(buildIdentity('0.1.0', 'abd', '2026-11-28T00:00:00Z', packs)).not.toBe(build);
    expect(buildIdentity('0.1.0', 'abc', '2026-11-28T00:00:00Z', [{ ...packs[0], digest: 'b' }])).not.toBe(build);
    expect(buildIdentity('0.1.0', 'abc', '2026-11-28T00:00:00Z', [...packs, { id: 'harbour', version: '2.0.0', digest: 'c' }])).not.toBe(build);
  });
});

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const frame = { pageId: 'home', route: '/', width: 1280, height: 760, scale: 1, scheme: 'light' as const };
function record(dir: string, picture: Buffer, over: Partial<KeptRecord> = {}): KeptRecord {
  const page: KeptPageInfo = { ...frame, token: sha(picture), pixelWidth: 1280, pixelHeight: 760 };
  return { dir, page, format: 'png', build: 'build', fingerprint: 'f', inputs: { 'package.json': { stamp: 's', hash: 'h', trusted: true } }, ...over };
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
    await fs.writeFile(join(root, `${keptKey('/p/b')}.json`), '{"dir":"/p/b","page":{}}');
    expect(await store.record('/p/b')).toBeNull();
    expect(readdirSync(root).filter((n) => n.startsWith(keptKey('/p/b')))).toEqual([]);

    await store.write(record('/p/c', picture), picture);
    await fs.writeFile(join(root, `${keptKey('/p/c')}.json`), JSON.stringify(record('/p/elsewhere', picture)));
    expect(await store.record('/p/c')).toBeNull();
  });

  it('never keeps a picture under a record that names other bytes', async () => {
    const store = new KeptPageStore(made('so-kept-store-'));
    await expect(store.write(record('/p/a', Buffer.from('one')), Buffer.from('two'))).rejects.toThrow();
    expect(await store.record('/p/a')).toBeNull();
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
    const kept = async () => (await Promise.all(['a', 'b', 'c', 'd', 'e'].map(async (n) => ((await store.record(`/p/${n}`)) ? n : null)))).filter(Boolean);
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
  });

  it('reads only a frame the canvas can have: a page, a whole layout size, a pixel ratio and a scheme', () => {
    expect(readKeptFrame(frame)).toEqual(frame);
    for (const bad of [null, 'x', { ...frame, route: '//evil' }, { ...frame, width: 1280.5 }, { ...frame, height: 20 }, { ...frame, scale: 0 }, { ...frame, scheme: 'blue' }, { ...frame, width: 4000, height: 8000, scale: 8 }]) expect(readKeptFrame(bad)).toBeNull();
  });
});
