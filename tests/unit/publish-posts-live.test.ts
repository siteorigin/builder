/**
 * Update the live site when publishing posts (#3069): an opt-in project setting, off by default, kept in the manifest
 * outside History as Content mode is. It travels with the editable project in its ZIP file, and never reaches the
 * website, a publication, or a live session's guests. Turning it on or off never stops an earlier step being undone.
 */
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectState } from '@shared/types';

/** A stand-in for Electron's utility process that starts at once and exits when asked to stop. */
class FakeWorker extends EventEmitter {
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
    if (this.exited) return true;
    this.exited = true;
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showSaveDialog: async () => ({ canceled: true }), showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  utilityProcess: { fork: () => new FakeWorker() }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { readProjectZip, unpackProject } = await import('../../src/main/unzip');
const { publicationState } = await import('../../src/main/publication');
const { liveSnapshot } = await import('@shared/live/snapshot');

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-posts-live-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const business = () => createStarterState('business', 'Riverside Studio', false);
const manifestOn = (dir: string) => JSON.parse(readFileSync(join(dir, 'siteorigin.project.json'), 'utf8')) as Record<string, unknown>;

describe('updating the live site when publishing posts, in a project session', () => {
  async function open(start: ProjectState = business()) {
    const dir = temp('project');
    return { dir, s: await ProjectSession.create(dir, start) };
  }

  it('is off by default, saved in the manifest outside History, and kept when the project is opened again', async () => {
    const { dir, s } = await open();
    expect(s.state.manifest.publishPostsLive).toBeUndefined();
    expect(manifestOn(dir)).not.toHaveProperty('publishPostsLive');
    const steps = s.historyInfo().entries.length;
    expect(await s.setPublishPostsLive(true)).toMatchObject({ ok: true });
    expect(s.state.manifest.publishPostsLive).toBe(true);
    expect(manifestOn(dir).publishPostsLive).toBe(true);
    // No Undo turns it off again.
    expect(s.historyInfo().entries).toHaveLength(steps);
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    expect(again.state.manifest.publishPostsLive).toBe(true);
    expect(await again.setPublishPostsLive(false)).toMatchObject({ ok: true });
    expect(manifestOn(dir)).not.toHaveProperty('publishPostsLive');
    await again.close();
  });

  it('never stops an earlier rename being undone and redone, and keeps the setting as it is through both', async () => {
    const { s } = await open();
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Riverside Ceramics' }] }, { label: 'Rename site' })).ok).toBe(true);
    await s.setPublishPostsLive(true);
    const undo = await s.undo();
    expect(undo.error).toBeUndefined();
    expect(s.state.manifest.name).toBe('Riverside Studio');
    expect(s.state.manifest.publishPostsLive).toBe(true);
    await s.setPublishPostsLive(false);
    const redo = await s.redo();
    expect(redo.error).toBeUndefined();
    expect(s.state.manifest.name).toBe('Riverside Ceramics');
    expect(s.state.manifest).not.toHaveProperty('publishPostsLive');
    await s.close();
  });

  it('keeps it on through a redo too, in memory and on disk', async () => {
    const { dir, s } = await open();
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Riverside Ceramics' }] }, { label: 'Rename site' })).ok).toBe(true);
    expect((await s.undo()).ok).toBe(true);
    await s.setPublishPostsLive(true);
    expect((await s.redo()).error).toBeUndefined();
    expect(s.state.manifest).toMatchObject({ name: 'Riverside Ceramics', publishPostsLive: true });
    expect(manifestOn(dir)).toMatchObject({ name: 'Riverside Ceramics', publishPostsLive: true });
    await s.close();
  });

  it('still refuses an undo over another change made to the manifest outside the app', async () => {
    const { dir, s } = await open();
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Riverside Ceramics' }] }, { label: 'Rename site' })).ok).toBe(true);
    await s.setPublishPostsLive(true);
    await s.close();
    // A key that reads as absent, but is not the manifest the rename left.
    writeFileSync(join(dir, 'siteorigin.project.json'), JSON.stringify({ ...manifestOn(dir), starterSiteName: null }, null, 2) + '\n');
    const again = await ProjectSession.open(dir, 'test');
    const undo = await again.undo();
    expect(undo.ok).toBe(false);
    expect(manifestOn(dir)).toHaveProperty('starterSiteName', null);
    await again.close();
  });

  it('leaves the setting out of a publication and a live session', () => {
    const state: ProjectState = { ...business(), manifest: { ...business().manifest, publishPostsLive: true } };
    expect(publicationState(state).manifest).not.toHaveProperty('publishPostsLive');
    expect(
      liveSnapshot(
        { state, revision: 1, readOnly: false, aiBusy: false, runtime: 'ready', copyEditable: {}, shipped: {}, diagnostics: [] },
        []
      ).state.manifest
    ).not.toHaveProperty('publishPostsLive');
  });
});

describe('updating the live site when publishing posts, through the Controller', () => {
  it('changes only the opening asked about, takes only on or off, and travels in the editable project’s ZIP file', async () => {
    const dir = temp('project');
    mkdirSync(dir, { recursive: true });
    await (await ProjectSession.create(dir, business())).close();
    const c = new Controller(() => null);
    c.send = () => undefined;
    controllers.push(c);
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    const opening = c.openingKey!;

    expect(await c.setPublishPostsLive('another-opening', true)).toMatchObject({ ok: false });
    expect(await c.setPublishPostsLive(opening, 'yes')).toMatchObject({ ok: false });
    expect(c.snapshot()!.state.manifest.publishPostsLive).toBeUndefined();
    expect(await c.setPublishPostsLive(opening, true)).toEqual({ ok: true });
    expect(c.snapshot()!.state.manifest.publishPostsLive).toBe(true);
    // Off again, and on again for the handover.
    expect(await c.setPublishPostsLive(opening, false)).toEqual({ ok: true });
    expect(manifestOn(dir)).not.toHaveProperty('publishPostsLive');
    expect(await c.setPublishPostsLive(opening, true)).toEqual({ ok: true });

    const zip = join(temp('zip'), 'handoff.zip');
    expect(await c.exportSourceTo(zip, 'zip')).toMatchObject({ ok: true });
    await c.close();
    const found = await readProjectZip(zip);
    if (found.kind !== 'project') throw new Error('not a project ZIP');
    const copy = await unpackProject(zip, found, temp('client'), 'handoff');
    expect(manifestOn(copy).publishPostsLive).toBe(true);
  });
});
