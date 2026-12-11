/**
 * A project's own name (#4144): the author can give any project a name of its own, change it, or clear it so the
 * project follows its site's name again, without renaming the site its visitors see. Recent projects follows at once;
 * the name is kept in the manifest outside History, and never reaches a live session, a publication or an export.
 */
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
const { recents } = await import('../../src/main/settings');
const { MAX_COPY_NAME, projectDisplayName } = await import('@shared/project-name');

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-rename-${name}-`)));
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

const json = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, file), 'utf8')) as Record<string, unknown>;
const manifestOn = (dir: string) => json(dir, 'siteorigin.project.json');
const siteNameOn = (dir: string) => json(dir, 'siteorigin/site.json').name;

async function open() {
  const dir = temp('project');
  return { dir, s: await ProjectSession.create(dir, createStarterState('blank', 'Harbor Press', false)) };
}

describe('a project’s own name, in a project session', () => {
  it('is set, changed and cleared in the manifest outside History, and never renames the site', async () => {
    const { dir, s } = await open();
    const steps = s.historyInfo().entries.length;
    expect(projectDisplayName(s.state)).toBe('Harbor Press');

    expect(await s.setProjectName('  Harbor   Press — round 2 ')).toMatchObject({ ok: true });
    expect(s.state.manifest.workingCopyName).toBe('Harbor Press — round 2');
    expect(manifestOn(dir).workingCopyName).toBe('Harbor Press — round 2');
    expect(projectDisplayName(s.state)).toBe('Harbor Press — round 2');

    expect(await s.setProjectName('Client redesign')).toMatchObject({ ok: true });
    expect(manifestOn(dir).workingCopyName).toBe('Client redesign');

    // The site its visitors see keeps its name throughout, and no Undo renames the project back.
    expect(s.state.site.name).toBe('Harbor Press');
    expect(siteNameOn(dir)).toBe('Harbor Press');
    expect(s.historyInfo().entries).toHaveLength(steps);

    // Cleared: the project follows its site's name again, through a later rename of the site.
    expect(await s.setProjectName('   ')).toMatchObject({ ok: true });
    expect(s.state.manifest).not.toHaveProperty('workingCopyName');
    expect(manifestOn(dir)).not.toHaveProperty('workingCopyName');
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Harbor Books' }] }, { label: 'Rename site' })).ok).toBe(true);
    expect(projectDisplayName(s.state)).toBe('Harbor Books');
    await s.close();
  });

  it('refuses a name longer than a project takes, and changes nothing', async () => {
    const { dir, s } = await open();
    const r = await s.setProjectName('x'.repeat(MAX_COPY_NAME + 1));
    expect(r.ok).toBe(false);
    expect(r.error?.message).toContain(String(MAX_COPY_NAME));
    expect(manifestOn(dir)).not.toHaveProperty('workingCopyName');
    // The longest name it takes is kept whole.
    expect(await s.setProjectName('y'.repeat(MAX_COPY_NAME))).toMatchObject({ ok: true });
    expect(manifestOn(dir).workingCopyName).toBe('y'.repeat(MAX_COPY_NAME));
    await s.close();
  });

  it('never stops an earlier rename of the site being undone, and keeps its own name through the undo and redo', async () => {
    const { dir, s } = await open();
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Harbor Books' }] }, { label: 'Rename site' })).ok).toBe(true);
    await s.setProjectName('Bookshop draft');
    expect((await s.undo()).error).toBeUndefined();
    expect(s.state.site.name).toBe('Harbor Press');
    expect(s.state.manifest.workingCopyName).toBe('Bookshop draft');
    expect((await s.redo()).error).toBeUndefined();
    expect(s.state.site.name).toBe('Harbor Books');
    expect(manifestOn(dir)).toMatchObject({ name: 'Harbor Books', workingCopyName: 'Bookshop draft' });
    await s.close();
  });

  it('stays cleared through an undo and redo of a rename made while a working copy still had its own name', async () => {
    const dir = temp('copy');
    const start = createStarterState('blank', 'Harbor Press', false);
    start.manifest.workingCopyName = 'Harbor Press copy';
    const s = await ProjectSession.create(dir, start);
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Harbor Books' }] }, { label: 'Rename site' })).ok).toBe(true);
    expect(await s.setProjectName('')).toMatchObject({ ok: true });
    expect((await s.undo()).error).toBeUndefined();
    expect(s.state.manifest).not.toHaveProperty('workingCopyName');
    expect((await s.redo()).error).toBeUndefined();
    expect(s.state.manifest).not.toHaveProperty('workingCopyName');
    expect(manifestOn(dir)).not.toHaveProperty('workingCopyName');
    expect(projectDisplayName(s.state)).toBe('Harbor Books');
    await s.close();
  });

  it('is kept when the project is opened again', async () => {
    const { dir, s } = await open();
    await s.setProjectName('Spring refresh');
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    expect(projectDisplayName(again.state)).toBe('Spring refresh');
    expect(again.state.site.name).toBe('Harbor Press');
    await again.close();
  });
});

describe('a project’s own name, through the Controller', () => {
  it('renames only the opening asked about, and Recent projects follows it, and the site again once cleared', async () => {
    const dir = temp('project');
    mkdirSync(dir, { recursive: true });
    await (await ProjectSession.create(dir, createStarterState('blank', 'Harbor Press', false))).close();
    const c = new Controller(() => null);
    c.send = () => undefined;
    controllers.push(c);
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    const opening = c.openingKey!;
    const recentName = async () => (await recents()).find((r) => r.dir === dir)?.name;
    expect(await recentName()).toBe('Harbor Press');

    expect(await c.setProjectName('another-opening', 'Elsewhere')).toMatchObject({ ok: false });
    expect(await c.setProjectName(opening, 42)).toMatchObject({ ok: false });
    expect(c.snapshot()!.state.manifest.workingCopyName).toBeUndefined();

    expect(await c.setProjectName(opening, 'Client copy')).toEqual({ ok: true });
    expect(projectDisplayName(c.snapshot()!.state)).toBe('Client copy');
    await vi.waitFor(async () => expect(await recentName()).toBe('Client copy'));
    expect(c.snapshot()!.state.site.name).toBe('Harbor Press');

    expect(await c.setProjectName(opening, '')).toEqual({ ok: true });
    await vi.waitFor(async () => expect(await recentName()).toBe('Harbor Press'));
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Harbor Books' }] }, { label: 'Rename site', opening })).ok).toBe(
      true
    );
    await vi.waitFor(async () => expect(await recentName()).toBe('Harbor Books'));
  });

  it('names a live session’s room after the site, never the author’s own name for the project', async () => {
    const dir = temp('project');
    mkdirSync(dir, { recursive: true });
    await (await ProjectSession.create(dir, createStarterState('blank', 'Harbor Press', false))).close();
    const c = new Controller(() => null);
    c.send = () => undefined;
    controllers.push(c);
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(await c.setProjectName(c.openingKey!, 'Confidential acquisition')).toEqual({ ok: true });
    const live = c.live as unknown as { ctx: { opening(): { projectName: string } | null } };
    expect(live.ctx.opening()?.projectName).toBe('Harbor Press');
  });

  it('renames a working copy made by Duplicate project, and clears its name so it follows the site', async () => {
    const parent = temp('sites');
    const original = join(parent, 'storefront');
    mkdirSync(original);
    await (await ProjectSession.create(original, createStarterState('blank', 'Storefront', false))).close();
    const c = new Controller(() => null);
    c.send = () => undefined;
    controllers.push(c);
    expect((await c.trustAndOpen(original)).ok).toBe(true);
    const dup = await c.duplicate({ mode: 'copy', name: 'Fall Campaign', parentDir: parent, opening: c.openingKey! });
    expect(dup).toMatchObject({ ok: true });
    const copy = (dup as { dir: string }).dir;
    expect(await c.open(copy)).toEqual({ ok: true });
    const opening = c.openingKey!;
    expect(projectDisplayName(c.snapshot()!.state)).toBe('Fall Campaign');

    // The copy's manifest names the site, never its private name, which a live guest's snapshot would carry.
    expect(manifestOn(copy).name).toBe('Storefront');
    expect(await c.setProjectName(opening, 'Winter Campaign')).toEqual({ ok: true });
    expect(manifestOn(copy).workingCopyName).toBe('Winter Campaign');
    expect(await c.setProjectName(opening, '')).toEqual({ ok: true });
    expect(manifestOn(copy)).not.toHaveProperty('workingCopyName');
    expect(projectDisplayName(c.snapshot()!.state)).toBe('Storefront');
    expect(siteNameOn(copy)).toBe('Storefront');
  });
});
