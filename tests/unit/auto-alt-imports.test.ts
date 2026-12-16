/**
 * Which ways into the library queue alt text written automatically (#4269): the import that Assets, the canvas, the post
 * writer and Chat share, and pictures the assistant imports from the web, each only while the switch takes new
 * pictures and only for a picture with no words of its own. A picture the library already had is not queued again.
 */
import { EventEmitter } from 'node:events';
import { copyFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DescribeImageResult, DescriberChoice, DescriberRoute } from '@shared/api';
import type { VariantRequest } from '../../src/main/project/media-client';
import type { AutoAlt } from '../../src/main/auto-alt';
import { themeSampleFiles, sampleId } from './theme-samples';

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
const { createAutoAlt } = await import('../../src/main/auto-alt');
const { createStarterState } = await import('@catalogue/starters');

const png = (width: number, height: number, g = 80) =>
  sharp({ create: { width, height, channels: 3, background: { r: 40, g, b: 60 } } })
    .png()
    .toBuffer();

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-auto-alt-${name}-`)));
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

async function openProject() {
  const dir = temp('project');
  await (await ProjectSession.create(dir, createStarterState('business', 'Kiln', false))).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  return { c, s: c.session! };
}

const ROUTE: DescriberRoute = { provider: 'openai', model: 'gpt-6-luna' };

/** A switch that takes new pictures for ROUTE while `on`, recording what each import hands it. */
function stubSwitch(on: boolean, later?: DescriberRoute) {
  const admitted: Array<{ s: unknown; ids: string[]; route: DescriberRoute | null }> = [];
  // With `later`, the switch names another model once asked: as if turned on for it while the import was saved.
  let asked = 0;
  const auto = {
    accepting: () => on,
    admitting: () => (on ? (later && asked++ > 0 ? later : ROUTE) : null),
    kick: () => undefined,
    detach: () => undefined,
    admit: (s: unknown, _current: unknown, assets: Array<{ id: string }>, route: DescriberRoute | null) =>
      void admitted.push({ s, ids: assets.map((a) => a.id), route }),
    refresh: async () => undefined
  } as unknown as AutoAlt;
  return { auto, admitted };
}

const newImages = (s: InstanceType<typeof ProjectSession>, before: Set<string>) =>
  Object.values(s.state.assets.assets).filter((a) => !before.has(a.id));

describe('which imports queue alt text written automatically (#4269)', () => {
  it('queues each new picture of an author’s import while the switch takes them, and none while it does not', async () => {
    const { c, s } = await openProject();
    const files = temp('files');
    const one = join(files, 'door.png');
    const two = join(files, 'wall.png');
    writeFileSync(one, await png(64, 48, 10));
    writeFileSync(two, await png(64, 48, 200));
    const off = stubSwitch(false);
    c.autoAlt = off.auto;
    let before = new Set(Object.keys(s.state.assets.assets));
    expect((await c.importAssets([one])).ok).toBe(true);
    expect(newImages(s, before).map((a) => a.altPending)).toEqual([undefined]);
    expect(off.admitted).toEqual([]);
    // Turned on for another model while the import is saved: its pictures wait for the one named as they were marked.
    const on = stubSwitch(true, { provider: 'local', model: 'qwen-vl', server: '127.0.0.1:1234' });
    c.autoAlt = on.auto;
    before = new Set(Object.keys(s.state.assets.assets));
    // The picture the library already has is that one: not queued again. The new one is.
    expect((await c.importAssets([one, two])).ok).toBe(true);
    const added = newImages(s, before);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ kind: 'image', altPending: true });
    expect(on.admitted).toEqual([{ s, ids: [added[0].id], route: ROUTE }]);
  });

  it('queues a picture the assistant imports from the web with no words, never one it gave words', async () => {
    const { c, s } = await openProject();
    const on = stubSwitch(true);
    c.autoAlt = on.auto;
    const replies: Record<string, { bytes: Buffer; mime: string }> = {
      'https://kiln.example/oven.png': { bytes: await png(80, 60, 30), mime: 'image/png' },
      'https://kiln.example/shed.png': { bytes: await png(80, 60, 160), mime: 'image/png' }
    };
    c.aiRunId = () => 'run_1';
    c.aiBusy = () => true;
    c.remoteImageFetch = async (url) => ({ ...replies[url], size: replies[url].bytes.length });
    expect(await s.beginRun('run_1')).toBeNull();
    const images = c.agentImages()!;
    const signal = new AbortController().signal;
    const bare = await images.add('run_1', { url: 'https://kiln.example/oven.png' }, signal);
    const worded = await images.add('run_1', { url: 'https://kiln.example/shed.png', alt: 'A garden shed' }, signal);
    if (!bare.ok || !worded.ok) throw new Error('not imported');
    expect(bare.asset.altPending).toBe(true);
    expect(worded.asset.altPending).toBeUndefined();
    expect(s.state.assets.assets[bare.asset.id].altPending).toBe(true);
    expect(on.admitted).toEqual([{ s, ids: [bare.asset.id], route: ROUTE }]);
    // With the switch off, a picture with no words lands as it is.
    c.autoAlt = stubSwitch(false).auto;
    replies['https://kiln.example/kiln.png'] = { bytes: await png(80, 60, 240), mime: 'image/png' };
    const plain = await images.add('run_1', { url: 'https://kiln.example/kiln.png' }, signal);
    if (!plain.ok) throw new Error('not imported');
    expect(plain.asset.altPending).toBeUndefined();
  });

  it('adds a theme’s sample picture with its own words, never waiting, when the library has its file waiting already', async () => {
    const { c, s } = await openProject();
    c.autoAlt = stubSwitch(true).auto;
    const kitchen = themeSampleFiles().find((f) => f.mediaId === 'kitchen')!;
    const file = join(temp('files'), 'kitchen.webp');
    copyFileSync(kitchen.path, file);
    const before = new Set(Object.keys(s.state.assets.assets));
    expect((await c.importAssets([file])).ok).toBe(true);
    expect(newImages(s, before)[0]?.altPending).toBe(true);
    const owner = { kind: 'page' as const, id: s.state.site.homePageId };
    const placed = await c.apply(
      { operations: [{ type: 'pattern.insert', owner, parentId: null, patternId: 'gallery-and-quote' }] },
      { label: 'Insert Gallery and quote on Home', opening: c.openingKey! }
    );
    expect(placed.error).toBeUndefined();
    const sample = s.state.assets.assets[sampleId('kitchen')];
    expect(sample).toMatchObject({ kind: 'image', altSuggestion: kitchen.alt });
    expect(sample.altPending).toBeUndefined();
  });

  it('rechecks the open project when the model returns, and releases it once it closes', async () => {
    const { c, s } = await openProject();
    const choice: DescriberChoice = { ...ROUTE, ok: true, label: 'GPT-6 Luna', providerName: 'OpenAI', leaves: true };
    const auto = createAutoAlt({ route: () => ROUTE, choose: async () => choice, describe: vi.fn() });
    c.autoAlt = auto;
    const current = vi.fn(() => c.session === s);
    auto.kick(s, current);
    current.mockClear();
    await auto.refresh();
    expect(current).toHaveBeenCalled();
    await c.close();
    current.mockClear();
    await auto.refresh();
    expect(current).not.toHaveBeenCalled();
  });

  it('describes an imported picture once it lands, in the background, and Undo of the import leaves nothing of it', async () => {
    const { c, s } = await openProject();
    let answer!: (r: DescribeImageResult) => void;
    const choice: DescriberChoice = {
      ok: true,
      provider: 'openai',
      model: 'gpt-6-luna',
      label: 'GPT-6 Luna',
      providerName: 'OpenAI',
      leaves: true
    };
    const auto = createAutoAlt({
      route: () => ({ provider: 'openai', model: 'gpt-6-luna' }),
      choose: async () => choice,
      describe: () => new Promise<DescribeImageResult>((r) => (answer = r))
    });
    await auto.refresh();
    c.autoAlt = auto;
    const file = join(temp('files'), 'door.png');
    writeFileSync(file, await png(64, 48, 90));
    const before = new Set(Object.keys(s.state.assets.assets));
    // The import is answered before the picture is described.
    expect((await c.importAssets([file])).ok).toBe(true);
    const [added] = newImages(s, before);
    expect(added.altPending).toBe(true);
    for (let i = 0; i < 200 && !answer; i++) await new Promise((r) => setTimeout(r, 5));
    answer({ ok: true, description: { kind: 'alt', text: 'A blue door' }, by: { provider: 'openai', model: 'gpt-6-luna' } });
    for (let i = 0; i < 200 && s.state.assets.assets[added.id].altPending; i++) await new Promise((r) => setTimeout(r, 5));
    expect(s.state.assets.assets[added.id]).toMatchObject({ altSuggestion: 'A blue door', altSuggestionUnchecked: true });
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.assets.assets[added.id]).toBeUndefined();
  });
});
