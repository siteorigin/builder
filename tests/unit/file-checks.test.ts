/**
 * The media worker's file checks (#4282): a desktop font's WOFF2 web font, a web font's face, and an SVG made safe are
 * made in the worker, as they were made in the editor's main process: the same bytes, and the same reasons word for word.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { VariantRequest } from '../../src/main/project/media-client';

/** Set to make the WOFF2 encoder throw something that is not the font's own reason, as an encoder bug would. */
const encoder = vi.hoisted(() => ({ broken: false }));
vi.mock('../../src/main/project/woff2', async (original) => {
  const real = await original<typeof import('../../src/main/project/woff2')>();
  return {
    ...real,
    sfntToWoff2: (b: Buffer) =>
      encoder.broken ? Promise.reject(new RangeError('The value of "offset" is out of range.')) : real.sfntToWoff2(b)
  };
});
// The media worker the importer asks, run here in this process.
vi.mock('electron', async () => {
  const { InlineMediaWorker } = await import('./inline-media-worker');
  return {
    app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
    utilityProcess: { fork: () => new InlineMediaWorker() }
  };
});

const { handleVariantRequest } = await import('../../src/main/project/image-variants');
const { createVariantClient } = await import('../../src/main/project/media-client');
const { fontInfo } = await import('../../src/main/project/media');
const { sanitizeSvg } = await import('../../src/main/project/svg');
const { sfntToWoff2 } = await import('../../src/main/project/woff2');
const { DAMAGED_SFNT } = await import('../../src/main/project/file-checks');
const { importAsset, stopMediaWorker } = await import('../../src/main/project/assets');
const { InlineMediaWorker, inlineMedia } = await import('./inline-media-worker');

const FIXTURES = join(__dirname, 'fixtures/fonts');
const TTF = readFileSync(join(FIXTURES, 'fixture-sans-bold.ttf'));
const OTF = readFileSync(join(FIXTURES, 'fixture-sans-bold.otf'));
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><path d="M0 0h10v10z"/></svg>');
/** An SVG whose style takes the checker well over a second. */
const SLOW = Buffer.from(SVG.toString().replace('<path ', `<path style="fill:x${' '.repeat(600_000)}x" `));

const ask = (kind: VariantRequest['kind'], data: Buffer, extra: Partial<VariantRequest> = {}) =>
  handleVariantRequest({ id: 1, kind, data: new Uint8Array(data), mime: '', width: 0, ...extra });
const reasonOf = (p: Promise<unknown>) =>
  p.then(
    () => '',
    (e: Error) => e.message
  );

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-file-checks-')));
  dirs.push(d);
  return d;
};
afterEach(() => {
  inlineMedia.fail = false;
  encoder.broken = false;
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
afterAll(() => stopMediaWorker());

describe('the worker’s file checks', () => {
  it('makes the very WOFF2 bytes the conversion makes, and gives its reasons as they are', async () => {
    for (const font of [TTF, OTF]) {
      const r = await ask('woff2', font);
      expect(r.ok && Buffer.from(r.woff2!).equals(await sfntToWoff2(font))).toBe(true);
    }
    for (const bad of [Buffer.concat([Buffer.from('ttcf'), Buffer.alloc(40)]), TTF.subarray(0, 200), Buffer.alloc(0)])
      expect(await ask('woff2', bad)).toEqual({ id: 1, ok: false, error: await reasonOf(sfntToWoff2(bad)), unreadable: true });
    expect(DAMAGED_SFNT).toBe(await reasonOf(sfntToWoff2(TTF.subarray(0, 200))));
    // Anything else the encoder throws is said as the importer always said it, never in the encoder's own words.
    encoder.broken = true;
    expect(await ask('woff2', TTF)).toEqual({ id: 1, ok: false, error: DAMAGED_SFNT, unreadable: true });
  });

  it('reads a web font’s face as fontInfo does, and its reason when it cannot', async () => {
    const web = await sfntToWoff2(TTF);
    expect(await ask('font', web)).toEqual({ id: 1, ok: true, variants: [], font: await fontInfo(web) });
    const damaged = web.subarray(0, 60);
    expect(await ask('font', damaged)).toEqual({ id: 1, ok: false, error: await reasonOf(fontInfo(damaged)), unreadable: true });
  });

  it('rebuilds an SVG as sanitizeSvg does, refuses what it refuses, and stops one that takes longer than allowed', async () => {
    expect(await ask('svg', SVG)).toEqual({ id: 1, ok: true, variants: [], svg: sanitizeSvg(SVG) });
    const entities = Buffer.from(`<!DOCTYPE svg [<!ENTITY a "b">]>${SVG}`);
    expect(await ask('svg', entities)).toEqual({ id: 1, ok: false, error: 'it declares XML entities', unreadable: true });
    // Stopped at the time it is given, well before the SVG_CHECK_MS it would otherwise have.
    const started = Date.now();
    expect(await ask('svg', SLOW, { checkMs: 200 })).toEqual({
      id: 1,
      ok: false,
      error: 'it is too complex',
      unreadable: true,
      timedOut: true
    });
    expect(Date.now() - started).toBeLessThan(900);
  });
});

describe('the client’s file checks', () => {
  const client = () => createVariantClient(() => new InlineMediaWorker());

  it('hands back what the worker made, or the file’s own reason', async () => {
    const c = client();
    try {
      const web = await c.woff2(TTF);
      expect(web.ok && web.value.equals(await sfntToWoff2(TTF))).toBe(true);
      expect(await c.woff2(Buffer.alloc(0))).toEqual({ ok: false, error: await reasonOf(sfntToWoff2(Buffer.alloc(0))) });
      expect(await c.fontInfo(await sfntToWoff2(OTF))).toEqual({ ok: true, value: await fontInfo(await sfntToWoff2(OTF)) });
      expect(await c.sanitizeSvg(SVG)).toEqual({ ok: true, value: sanitizeSvg(SVG) });
      expect(await c.sanitizeSvg(SLOW, 200)).toEqual({ ok: false, error: 'it is too complex', timedOut: true });
      // Every check has a time limit, SVG_CHECK_MS unless it is given another, so a slow SVG never holds the worker.
      expect(await c.sanitizeSvg(SLOW)).toEqual({ ok: false, error: 'it is too complex', timedOut: true });
    } finally {
      c.stop();
    }
  });

  it('gives no reason when the worker fails, which says nothing of the file', async () => {
    const c = client();
    inlineMedia.fail = true;
    try {
      expect(await c.woff2(TTF)).toEqual({ ok: false });
      expect(await c.fontInfo(TTF)).toEqual({ ok: false });
      expect(await c.sanitizeSvg(SVG, 1000)).toEqual({ ok: false });
    } finally {
      c.stop();
    }
  });
});

describe('the client’s time and room for a font', () => {
  /** A worker that never answers: what it was sent, and when. */
  const silent = (sent: VariantRequest[]) => () => {
    const w = new EventEmitter() as EventEmitter & { postMessage: (m: VariantRequest) => void; kill: () => boolean };
    w.postMessage = (m) => void sent.push(m);
    w.kill = () => true;
    return w;
  };

  it('gives a font’s conversion the web copy’s longer time, and a check the usual time', async () => {
    const c = createVariantClient(silent([]), { timeoutMs: 20, webTimeoutMs: 300 });
    try {
      const started = Date.now();
      expect(await c.fontInfo(TTF)).toEqual({ ok: false });
      expect(Date.now() - started).toBeLessThan(250);
      const converting = Date.now();
      expect(await c.woff2(TTF)).toEqual({ ok: false });
      expect(Date.now() - converting).toBeGreaterThanOrEqual(250);
    } finally {
      c.stop();
    }
  });

  it('counts a font being converted by its size: a large one has the worker to itself, small ones share it', async () => {
    const sent: VariantRequest[] = [];
    const c = createVariantClient(silent(sent), { timeoutMs: 100, webTimeoutMs: 100, parallel: 2, pixelBudget: 1000 });
    try {
      // 600 bytes count as 1200 pixels, more than the budget: nothing else goes in beside it.
      const large = c.woff2(Buffer.alloc(600));
      const check = c.fontInfo(Buffer.alloc(10));
      await new Promise((r) => setTimeout(r, 20));
      expect(sent.map((m) => m.kind)).toEqual(['woff2']);
      await Promise.all([large, check]);
      sent.length = 0;
      // 100 bytes count as 200 pixels: a check's share (500) still fits beside it.
      const small = c.woff2(Buffer.alloc(100));
      const beside = c.fontInfo(Buffer.alloc(10));
      await new Promise((r) => setTimeout(r, 20));
      expect(sent.map((m) => m.kind)).toEqual(['woff2', 'font']);
      await Promise.all([small, beside]);
    } finally {
      c.stop();
    }
  });

  it('skips an SVG check still waiting for the worker once its signal has stopped it', async () => {
    const sent: VariantRequest[] = [];
    const c = createVariantClient(silent(sent), { timeoutMs: 100, webTimeoutMs: 100, pixelBudget: 1000 });
    try {
      const busy = c.woff2(Buffer.alloc(600));
      const stop = new AbortController();
      const waiting = c.sanitizeSvg(SVG, 1000, stop.signal);
      stop.abort();
      expect(await waiting).toEqual({ ok: false });
      await busy;
      expect(sent.map((m) => m.kind)).toEqual(['woff2']);
    } finally {
      c.stop();
    }
  });
});

describe('importing an SVG (#4282)', () => {
  const fence = async (write: () => Promise<void>) => (await write(), true);
  const write = (name: string, data: Buffer) => {
    const p = join(temp(), name);
    writeFileSync(p, data);
    return p;
  };

  it('stores the markup the media worker rebuilt, and a worker that fails refuses it without blaming the file', async () => {
    inlineMedia.kinds.length = 0;
    const project = temp();
    const { record } = await importAsset(project, write('mark.svg', SVG), [], fence);
    expect(inlineMedia.kinds).toContain('svg');
    expect(readFileSync(join(project, record.file), 'utf8')).toBe(sanitizeSvg(SVG));
    await expect(importAsset(temp(), write('mark.svg', Buffer.from(`<!DOCTYPE svg [<!ENTITY a "b">]>${SVG}`)), [], fence)).rejects.toThrow(
      'mark.svg was not imported because it declares XML entities. Export a plain SVG or use a PNG instead.'
    );
    inlineMedia.fail = true;
    await expect(importAsset(temp(), write('mark.svg', SVG), [], fence)).rejects.toThrow(
      /^mark\.svg was not imported because it could not be checked\. Try again\.$/
    );
  });
});
