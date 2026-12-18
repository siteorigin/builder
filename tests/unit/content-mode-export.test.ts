/**
 * Content mode (#2403) through the Controller: turned on for the project an opening names (never one opened since),
 * it travels in the editable project's ZIP file, and the copy opened from it is in Content mode, its copy editable
 * and its design protected, until it is unlocked.
 */
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';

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
const { contentModeOn } = await import('@pipeline/content-mode');

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-content-${name}-`)));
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

const heading = (s: ProjectState) => {
  const home = s.pages[s.site.homePageId];
  const node = Object.values(home.nodes).find(
    (n): n is InstanceNode => n.kind === 'instance' && n.definitionId === 'foundation.cta.banner'
  )!;
  return { owner: { kind: 'page' as const, id: home.id }, nodeId: node.id, prop: 'heading' };
};

describe('Content mode in an editable export', () => {
  it('travels in the ZIP file and opens the copy with its design protected', async () => {
    const dir = temp('project');
    mkdirSync(dir, { recursive: true });
    await (await ProjectSession.create(dir, createStarterState('business', 'Handoff', false))).close();
    const c = new Controller(() => null);
    c.send = () => undefined;
    controllers.push(c);
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    const opening = c.openingKey!;

    // Only the opening asked about, and only a mode a project can have.
    expect(await c.setEditingMode('another-opening', 'content')).toMatchObject({ ok: false });
    expect(await c.setEditingMode(opening, 'locked')).toMatchObject({ ok: false });
    expect(contentModeOn(c.snapshot()!.state)).toBe(false);
    expect(await c.setEditingMode(opening, 'content')).toEqual({ ok: true });
    expect(c.snapshot()!.state.manifest.editingMode).toBe('content');

    const zip = join(temp('zip'), 'handoff.zip');
    expect(await c.exportSourceTo(zip, 'zip')).toMatchObject({ ok: true });
    await c.close();
    const found = await readProjectZip(zip);
    if (found.kind !== 'project') throw new Error('not a project ZIP');
    const copy = await unpackProject(zip, found, temp('client'), 'handoff');
    expect(JSON.parse(readFileSync(join(copy, 'siteorigin.project.json'), 'utf8')).editingMode).toBe('content');

    // The client's copy: words change, the design does not.
    const client = await ProjectSession.open(copy, 'client');
    try {
      expect(contentModeOn(client.state)).toBe(true);
      expect(client.readOnly).toBeFalsy();
      expect(
        (
          await client.apply(
            { operations: [{ type: 'instance.setProp', ...heading(client.state), value: 'New season, new hours' }] },
            { label: 'Edit heading' }
          )
        ).ok
      ).toBe(true);
      const at = heading(client.state);
      expect((client.state.pages[at.owner.id].nodes[at.nodeId] as InstanceNode).props.heading).toBe('New season, new hours');
      expect(
        (await client.apply({ operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#ff0000' }] }, { label: 'Brand color' })).ok
      ).toBe(false);
      // Unlocked, the owner edits the design again.
      expect((await client.setEditingMode('full')).ok).toBe(true);
      expect(
        (await client.apply({ operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#ff0000' }] }, { label: 'Brand color' })).ok
      ).toBe(true);
    } finally {
      await client.close();
    }
  });

  describe('locked for the copy alone (#6992)', () => {
    const openProject = async () => {
      const dir = temp('project');
      mkdirSync(dir, { recursive: true });
      await (await ProjectSession.create(dir, createStarterState('business', 'Handoff', false))).close();
      const c = new Controller(() => null);
      c.send = () => undefined;
      controllers.push(c);
      expect((await c.trustAndOpen(dir)).ok).toBe(true);
      // A change in History, so a lock that went through History would show.
      const at = heading(c.snapshot()!.state);
      expect(
        (await c.apply({ operations: [{ type: 'instance.setProp', ...at, value: 'Spring hours' }] }, { label: 'Edit heading' }))?.ok
      ).toBe(true);
      return { c, dir };
    };
    const manifestOf = (dir: string) => JSON.parse(readFileSync(join(dir, 'siteorigin.project.json'), 'utf8')) as { editingMode?: string };
    const unchanged = (c: InstanceType<typeof Controller>, dir: string, history: unknown) => {
      const snap = c.snapshot()!;
      expect(snap.state.manifest.editingMode).toBeUndefined();
      expect(manifestOf(dir).editingMode).toBeUndefined();
      expect(snap.history).toEqual(history);
    };
    const exported = async (dest: string, format: 'folder' | 'zip') => {
      if (format === 'folder') return dest;
      const found = await readProjectZip(dest);
      if (found.kind !== 'project') throw new Error('not a project ZIP');
      return unpackProject(dest, found, temp('client'), 'handoff');
    };

    for (const format of ['folder', 'zip'] as const)
      for (const publishedOnly of [false, true])
        it(`opens the ${format} copy${publishedOnly ? ' of published content only' : ''} locked, the open project unlocked`, async () => {
          const { c, dir } = await openProject();
          const history = c.snapshot()!.history;
          const dest = join(temp('out'), format === 'zip' ? 'handoff.zip' : 'handoff');
          const r = await c.exportSourceTo(dest, format, undefined, { lockDesign: true, ...(publishedOnly ? { publishedOnly } : {}) });
          expect(r).toMatchObject({ ok: true });
          // The receipt says how the copy opens.
          expect(r.contents?.[0]).toBe('It opens with its design locked, so only words, pictures, SEO and posts can change.');
          unchanged(c, dir, history);
          const copy = await exported(dest, format);
          expect(manifestOf(copy).editingMode).toBe('content');
          const client = await ProjectSession.open(copy, 'client');
          try {
            expect(contentModeOn(client.state)).toBe(true);
            expect(
              (
                await client.apply(
                  { operations: [{ type: 'instance.setProp', ...heading(client.state), value: 'Summer hours' }] },
                  { label: 'Edit' }
                )
              ).ok
            ).toBe(true);
            expect(
              (await client.apply({ operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#ff0000' }] }, { label: 'Brand' })).ok
            ).toBe(false);
            // Whoever receives it can still unlock it on purpose.
            expect((await client.setEditingMode('full')).ok).toBe(true);
            expect(contentModeOn(client.state)).toBe(false);
          } finally {
            await client.close();
          }
        });

    it('keeps the project’s own mode without the choice: unlocked stays unlocked, locked stays locked', async () => {
      const { c } = await openProject();
      for (const options of [{}, { publishedOnly: true }, { lockDesign: false }]) {
        const open = join(temp('out'), 'open');
        const unlocked = await c.exportSourceTo(open, 'folder', undefined, options);
        expect(unlocked).toMatchObject({ ok: true });
        expect(unlocked.contents?.join(' ')).not.toContain('design locked');
        expect(manifestOf(open).editingMode).toBeUndefined();
      }
      expect(await c.setEditingMode(c.openingKey!, 'content')).toEqual({ ok: true });
      for (const options of [{}, { publishedOnly: true }]) {
        const locked = join(temp('out'), 'locked');
        const r = await c.exportSourceTo(locked, 'folder', undefined, options);
        expect(r).toMatchObject({ ok: true });
        expect(r.contents?.[0]).toBe('It opens with its design locked, so only words, pictures, SEO and posts can change.');
        expect(manifestOf(locked).editingMode).toBe('content');
      }
    });

    it('leaves the open project as it was when the export is cancelled or fails', async () => {
      const { c, dir } = await openProject();
      const history = c.snapshot()!.history;
      // Cancelled at the file chooser.
      expect(await c.exportSource('zip', undefined, { lockDesign: true })).toMatchObject({ ok: false });
      unchanged(c, dir, history);
      // Refused: the folder chosen is the project's own.
      expect((await c.exportSourceTo(join(dir, 'inside'), 'folder', undefined, { lockDesign: true })).ok).toBe(false);
      unchanged(c, dir, history);
      // Failed once the copy was locked: it could not be put in place.
      const internals = (c as unknown as { exports: { publish: () => Promise<string | null> } }).exports;
      vi.spyOn(internals, 'publish').mockResolvedValueOnce('Your disk is full.');
      const dest = join(temp('out'), 'handoff.zip');
      expect(await c.exportSourceTo(dest, 'zip', undefined, { lockDesign: true })).toMatchObject({
        ok: false,
        message: 'Your disk is full.'
      });
      unchanged(c, dir, history);
    });
  });
});
