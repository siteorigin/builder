/**
 * Foundation's own sample pictures (#961) through the sample cache, cold and then warm: every copy of each full-size
 * photo encoded by the code the media worker runs, then given to the next project from the cache as the very bytes
 * that import wrote. Every other case of the cache runs on small photos in starter-samples.test.ts.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import type { VariantRequest } from '../../src/main/project/media-client';

const worker = vi.hoisted(() => ({ requests: 0 }));

/** The media worker, run in this process by the code the real worker runs; it counts what it is asked. */
class InlineMediaWorker extends EventEmitter {
  postMessage(m: VariantRequest) {
    worker.requests++;
    void import('../../src/main/project/image-variants')
      .then(({ handleVariantRequest }) => handleVariantRequest(m))
      .then((r) => this.emit('message', r));
  }
  kill() {
    return true;
  }
}

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  utilityProcess: { fork: () => new InlineMediaWorker() }
}));

const { importSamples } = await import('../../src/main/project/starter-samples');
const { importAsset, stopMediaWorker } = await import('../../src/main/project/assets');
const { themeSamples } = await import('@catalogue/starters');
const { getTheme } = await import('@catalogue/index');

/** Foundation's sample pictures, in the order the theme lists them, each with its file in the committed release. */
const PACK = join(process.cwd(), 'resources', 'packs', 'foundation');
const MEDIA = getTheme('foundation').media ?? [];
const ASSETS = themeSamples('foundation');
const SAMPLES = ASSETS.map((asset, i) => ({ asset, path: join(PACK, 'media', MEDIA[i].file.split('/').pop()!) }));

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-samples-${name}-`)));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
afterAll(() => stopMediaWorker());

/** Every file under `dir`, by path relative to it, with its bytes. */
function files(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const at = join(d, e.name);
      if (e.isDirectory()) walk(at);
      else out[relative(dir, at)] = readFileSync(at).toString('base64');
    }
  };
  walk(dir);
  return out;
}
/** A record with what differs between two imports of the same photo (its ID, the time it was added) left out. */
const stable = ({ id: _id, createdAt: _at, ...rest }: { id: string; createdAt?: string }) => rest;

it('imports Foundation’s photos for the first project as one by one before, and gives the next the same bytes without encoding again', async () => {
  expect(SAMPLES.length).toBeGreaterThan(1);
  const cache = { dir: join(temp('cache'), 'starter-samples'), build: 'build 1' };
  // What importing each photo in turn writes and records, as creation did before.
  const reference = temp('reference');
  const before = [];
  for (const s of SAMPLES) before.push((await importAsset(reference, s.path, [])).record);

  const first = temp('first');
  worker.requests = 0;
  const made = await importSamples(first, SAMPLES, cache);
  expect(worker.requests).toBeGreaterThan(0);
  expect(made.map((s) => s.asset.id)).toEqual(ASSETS.map((a) => a.id));
  expect(files(first)).toEqual(files(reference));
  expect(made.map((s) => stable(s.record))).toEqual(before.map(stable));
  // Every photo has its copies, so every one is kept.
  expect(made.every((s) => s.record.variants?.length)).toBe(true);

  worker.requests = 0;
  const second = temp('second');
  const again = await importSamples(second, SAMPLES, cache);
  expect(worker.requests).toBe(0);
  expect(files(second)).toEqual(files(reference));
  expect(again.map((s) => stable(s.record))).toEqual(before.map(stable));
}, 300_000);
