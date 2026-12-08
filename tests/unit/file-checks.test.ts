/**
 * The media worker's file checks (#4282): a desktop font's WOFF2 web font, a web font's face, and an SVG made safe are
 * made in the worker, as they were made in the editor's main process: the same bytes, and the same reasons word for word.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { handleVariantRequest } from '../../src/main/project/image-variants';
import { createVariantClient, type VariantRequest } from '../../src/main/project/media-client';
import { fontInfo } from '../../src/main/project/media';
import { sanitizeSvg } from '../../src/main/project/svg';
import { sfntToWoff2 } from '../../src/main/project/woff2';
import { DAMAGED_SFNT } from '../../src/main/project/file-checks';
import { InlineMediaWorker, inlineMedia } from './inline-media-worker';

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

afterEach(() => {
  inlineMedia.fail = false;
});

describe('the worker’s file checks', () => {
  it('makes the very WOFF2 bytes the conversion makes, and gives its reasons as they are', async () => {
    for (const font of [TTF, OTF]) {
      const r = await ask('woff2', font);
      expect(r.ok && Buffer.from(r.woff2!).equals(await sfntToWoff2(font))).toBe(true);
    }
    for (const bad of [Buffer.concat([Buffer.from('ttcf'), Buffer.alloc(40)]), TTF.subarray(0, 200), Buffer.alloc(0)])
      expect(await ask('woff2', bad)).toEqual({ id: 1, ok: false, error: await reasonOf(sfntToWoff2(bad)), unreadable: true });
    expect(DAMAGED_SFNT).toBe(await reasonOf(sfntToWoff2(TTF.subarray(0, 200))));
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
    const started = Date.now();
    expect(await ask('svg', SLOW, { checkMs: 200 })).toEqual({
      id: 1,
      ok: false,
      error: 'it is too complex',
      unreadable: true,
      timedOut: true
    });
    expect(Date.now() - started).toBeLessThan(5_000);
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
