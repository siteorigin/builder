/**
 * Project health's advice never holds up the editor's copy of an edit (#4292). An edit that changes what every page is
 * checked against (a page added or renamed, the site styles, an entry) is sent to the editor at once, with the save
 * gate's checks of the new state and the advice the editor was shown before; the new state's advice is worked out on
 * the next turn and sent then, and once it is, the editor holds exactly what Project health and the AI read. An edit
 * of one page's content checks only that page again, so its advice is sent with it.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { ProjectFeedReader, type ProjectChange } from '@shared/project-feed';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  utilityProcess: {}
}));

/** The states each part of validation was worked out for. */
const cored: ProjectState[] = [];
const advised: ProjectState[] = [];
/** While set, the advice cannot be worked out: a check that throws on the project as it is. */
const failing = { on: false };
vi.mock('@pipeline/validate', async (load) => {
  const real = await load<typeof import('@pipeline/validate')>();
  return {
    ...real,
    coreValidation: (state: ProjectState, ...rest: unknown[]) => {
      cored.push(state);
      return real.coreValidation(state, ...(rest as []));
    },
    adviceValidation: (state: ProjectState, ...rest: unknown[]) => {
      advised.push(state);
      if (failing.on) throw new Error('A check could not read the project.');
      return real.adviceValidation(state, ...(rest as []));
    }
  };
});

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { listThemes, registerPacks } = await import('@catalogue/index');
const { keptSampleKey } = await import('@pipeline/sample-content');

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-advice-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  failing.on = false;
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

type Attaching = { attach(s: unknown, workspace: object, runtime: object): Promise<void> };

/** What the editor was sent: each change, with the project it made, and how far validation had got when it was sent. */
interface Sent {
  change: ProjectChange;
  snapshot: ProjectSnapshot | null;
  state: ProjectState;
  cored: number;
  advised: number;
}

/** A project open for editing with no preview, and an editor reading what it is sent. */
async function openProject() {
  const dir = join(temp('project'), 'site');
  await (await ProjectSession.create(dir, createStarterState('business', 'Advice Site', false))).close();
  const session = await ProjectSession.open(dir, 'this-window');
  const c = new Controller(() => null);
  controllers.push(c);
  const editor = { reader: new ProjectFeedReader(), sent: [] as Sent[], onSend: null as ((sent: Sent) => void) | null };
  const times = (list: ProjectState[], state: ProjectState) => list.filter((st) => st === state).length;
  c.send = (channel: string, payload?: unknown) => {
    if (channel !== 'project:changed') return;
    const change = structuredClone(payload) as ProjectChange;
    const state = session.state;
    const sent = { change, snapshot: editor.reader.read(change), state, cored: times(cored, state), advised: times(advised, state) };
    editor.sent.push(sent);
    editor.onSend?.(sent);
  };
  await partOf<Attaching>(c, 'lifecycle').attach(session, {}, { state: 'error', message: 'No preview in this test.' });
  await c.startingVersion;
  await settled(c, editor.reader);
  return { c, session, editor };
}

/** The opening the controller has open, read without asking for the project (which would work its advice out). */
const opening = (c: InstanceType<typeof Controller>) => partOf<{ workspaceKey: string }>(c, 'lifecycle').workspaceKey;

/** The editor holds exactly the project Project health reads whole (`snapshot()`, worked out at once). */
async function settled(c: InstanceType<typeof Controller>, reader: ProjectFeedReader) {
  await vi.waitFor(() => expect(JSON.stringify(reader.snapshot)).toBe(JSON.stringify(c.snapshot())), { timeout: 10_000 });
}

const key = (d: { code: string; owner?: { id: string }; nodeId?: string; site?: string; message: string }) =>
  JSON.stringify([d.code, d.owner?.id, d.nodeId, d.site, d.message]);
const keys = (snap: ProjectSnapshot | null) => (snap?.diagnostics ?? []).map(key);
/** Project health's findings on the page addPage adds. */
const added = (snap: ProjectSnapshot | null) => (snap?.diagnostics ?? []).filter((d) => d.owner?.id === 'pg_added').map(key);
/** Until the editor's copy shows the added page's advice: waited for without asking for the whole project, which works it out. */
const advisedOfAdded = (reader: ProjectFeedReader) =>
  vi.waitFor(() => expect(added(reader.snapshot).length).toBeGreaterThan(0), { timeout: 10_000 });

const addPage = (): EditOperation =>
  ({ type: 'page.create', pageId: 'pg_added', title: 'Added', route: '/added/', draft: false }) as unknown as EditOperation;

function textOnHome(s: ProjectState): { nodeId: string; prop: string } {
  const home = s.pages[s.site.homePageId];
  for (const [nodeId, node] of Object.entries(home.nodes)) {
    if (node.kind !== 'instance') continue;
    const prop = Object.entries((node as InstanceNode).props).find(([, v]) => typeof v === 'string')?.[0];
    if (prop) return { nodeId, prop };
  }
  throw new Error('The starter’s home page has no text to edit.');
}

describe('Project health’s advice and the editor’s copy of an edit (#4292)', { timeout: 60_000 }, () => {
  it('sends an edit to a shared part at once, with the advice shown before, then its own advice once worked out', async () => {
    const { c, session, editor } = await openProject();
    const before = editor.reader.snapshot!;
    const from = editor.sent.length;
    const r = await c.apply({ operations: [addPage()] }, { opening: opening(c) });
    expect(r.ok).toBe(true);
    const edited = session.state;
    expect(edited.pages.pg_added).toBeDefined();
    await advisedOfAdded(editor.reader);
    const sent = editor.sent.slice(from).filter((s) => s.state === edited);
    // First, the new state, its save gate's checks worked out once and its advice not at all.
    const [first, last] = [sent[0], sent.at(-1)!];
    expect(first.snapshot!.state.pages.pg_added).toBeDefined();
    expect(first.change.revision).toBe(r.revision);
    expect(first.cored).toBe(1);
    expect(first.advised).toBe(0);
    // Shown meanwhile: the advice the editor had, and nothing yet of the page just added.
    expect(added(first.snapshot)).toEqual([]);
    expect(keys(first.snapshot)).toEqual(expect.arrayContaining(keys(before).filter((k) => !k.includes('pg_added'))));
    // Then its advice, worked out once, on the copy the editor holds: what Project health and the AI read whole.
    expect(sent.length).toBeGreaterThan(1);
    expect(last.advised).toBe(1);
    expect(last.cored).toBe(1);
    expect(last.change.base).not.toBeNull();
    expect(last.change.revision).toBe(first.change.revision);
    expect(added(last.snapshot).length).toBeGreaterThan(0);
    // Project health's problems as the session reads them, in their order, then the editor's own missing-file and
    // refused-source findings (none here).
    expect(last.snapshot!.diagnostics).toEqual(session.diagnostics());
    expect(advised.filter((st) => st === edited)).toHaveLength(1);
    await settled(c, editor.reader);
  });

  it('sends an edit of one page’s content with its advice, worked out at once', async () => {
    const { c, session, editor } = await openProject();
    const from = editor.sent.length;
    const r = await c.apply(
      {
        operations: [
          {
            type: 'instance.setProp',
            owner: { kind: 'page', id: session.state.site.homePageId },
            ...textOnHome(session.state),
            value: 'Changed words'
          } as EditOperation
        ]
      },
      { opening: opening(c) }
    );
    expect(r.ok).toBe(true);
    const edited = session.state;
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
    const sent = editor.sent.slice(from).filter((s) => s.state === edited);
    expect(sent.length).toBeGreaterThan(0);
    // Every copy of it sent has its advice, worked out once before the first.
    for (const each of sent) expect(each.advised).toBe(1);
    expect(sent[0].snapshot!.diagnostics).toEqual(session.diagnostics());
    expect(advised.filter((st) => st === edited)).toHaveLength(1);
    await settled(c, editor.reader);
  });

  it('works an edit’s advice out on the next turn when the theme packs were loaded again before it', async () => {
    const { c, session, editor } = await openProject();
    registerPacks([...listThemes()]);
    const from = editor.sent.length;
    const r = await c.apply(
      {
        operations: [
          {
            type: 'instance.setProp',
            owner: { kind: 'page', id: session.state.site.homePageId },
            ...textOnHome(session.state),
            value: 'Words under new packs'
          } as EditOperation
        ]
      },
      { opening: opening(c) }
    );
    expect(r.ok).toBe(true);
    const edited = session.state;
    // Every document is checked against the packs loaded now: not while the edit is sent.
    await vi.waitFor(() => expect(editor.sent.slice(from).filter((s) => s.state === edited && s.advised === 1).length).toBeGreaterThan(0));
    const sent = editor.sent.slice(from).filter((s) => s.state === edited);
    expect(sent[0].advised).toBe(0);
    expect(sent.at(-1)!.snapshot!.diagnostics).toEqual(session.diagnostics());
    await settled(c, editor.reader);
  });

  it('drops a version check on window close and works it out again when the same project gets a new editor', async () => {
    const { c, session, editor } = await openProject();
    await vi.waitFor(() => expect(editor.reader.snapshot?.matchingVersions).toBeDefined(), { timeout: 10_000 });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const check = vi.spyOn(session, 'matchingVersions').mockImplementationOnce(async () => {
      await held;
      // Even if the check finished just as the window closed, its result belongs to the old editor.
      return [];
    });
    partOf<{ filesChanged(): void }>(c, 'snapshots').filesChanged();
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    const gone = editor.sent.length;
    c.forgetEditorCopy();
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(editor.sent).toHaveLength(gone);
    expect(check.mock.calls[0][1]()).toBe(true);
    editor.reader.forget();
    expect(c.resyncEditor()).toBe(true);
    expect(editor.reader.snapshot?.matchingVersions).toBeUndefined();
    await vi.waitFor(() => expect(editor.reader.snapshot?.matchingVersions).toBeDefined(), { timeout: 10_000 });
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('works nothing out for an editor that has gone, and sends the advice to the next one', async () => {
    const { c, session, editor } = await openProject();
    let gone = 0;
    editor.onSend = (sent) => {
      // The editor's window closes as the edit reaches it.
      if (sent.state.pages.pg_added && !gone) {
        gone = editor.sent.length;
        c.forgetEditorCopy();
      }
    };
    const r = await c.apply({ operations: [addPage()] }, { opening: opening(c) });
    expect(r.ok).toBe(true);
    const edited = session.state;
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(gone).toBeGreaterThan(0);
    expect(editor.sent.length).toBe(gone);
    expect(advised.filter((st) => st === edited)).toHaveLength(0);
    // A new page loads: it is sent the project whole, then the advice.
    editor.onSend = null;
    editor.reader.forget();
    expect(c.resyncEditor()).toBe(true);
    expect(added(editor.reader.snapshot)).toEqual([]);
    await advisedOfAdded(editor.reader);
    expect(advised.filter((st) => st === edited)).toHaveLength(1);
    await settled(c, editor.reader);
  });

  it('leaves out sample content kept as it is while the advice is worked out, and once it is', async () => {
    const { c, session, editor } = await openProject();
    const samples = (snap: ProjectSnapshot | null) => (snap?.diagnostics ?? []).filter((d) => d.code.startsWith('SAMPLE_'));
    const shown = samples(editor.reader.snapshot);
    expect(shown.length).toBeGreaterThan(1);
    // Half of them kept as they are; the rest still shown, from the advice before and the new state's alike.
    const kept = new Set(shown.slice(0, Math.ceil(shown.length / 2)).map(keptSampleKey));
    const left = shown.map(keptSampleKey).filter((k) => !kept.has(k));
    const lifecycle = partOf<{ workspaceKey: string; saveLocalState(state: object, key: string): void }>(c, 'lifecycle');
    let keptAt = -1;
    editor.onSend = (sent) => {
      // Kept as it is just as the edit reaches the editor, before its advice is worked out.
      if (sent.state.pages.pg_added && sent.advised === 0 && keptAt < 0) {
        keptAt = editor.sent.length;
        lifecycle.saveLocalState({ keptSampleContent: [...kept] }, lifecycle.workspaceKey);
      }
    };
    const r = await c.apply({ operations: [addPage()] }, { opening: lifecycle.workspaceKey });
    expect(r.ok).toBe(true);
    await advisedOfAdded(editor.reader);
    // Every copy sent since, with the advice shown before and with the new state's, leaves them out.
    const since = editor.sent.slice(keptAt);
    expect(since.length).toBeGreaterThan(1);
    expect(since[0].advised).toBe(0);
    for (const sent of since) {
      const keys = samples(sent.snapshot).map(keptSampleKey);
      expect(keys.filter((k) => kept.has(k))).toEqual([]);
      expect(keys).toEqual(expect.arrayContaining(left));
    }
    expect(advised.filter((st) => st === session.state)).toHaveLength(1);
    await settled(c, editor.reader);
  });

  it('makes an edit whose advice cannot be worked out, sends it, and tries that advice once', async () => {
    const { c, session, editor } = await openProject();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const before = editor.reader.snapshot!;
      const from = editor.sent.length;
      failing.on = true;
      const r = await c.apply(
        {
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: session.state.site.homePageId },
              ...textOnHome(session.state),
              value: 'Words a check cannot read'
            } as EditOperation
          ]
        },
        { opening: opening(c) }
      );
      expect(r.ok).toBe(true);
      const edited = session.state;
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
      // Sent with the advice shown before.
      const sent = editor.sent.slice(from).filter((s) => s.state === edited);
      expect(sent.length).toBeGreaterThan(0);
      expect(sent[0].snapshot!.state.pages).toBe(editor.reader.snapshot!.state.pages);
      expect(keys(editor.reader.snapshot)).toEqual(expect.arrayContaining(keys(before)));
      expect(warn).toHaveBeenCalled();
      // Tried at once and on its turn, then not again however often the editor is sent the project.
      const tries = advised.filter((st) => st === edited).length;
      expect(tries).toBeLessThanOrEqual(2);
      for (let i = 0; i < 3; i++) c.broadcast();
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
      expect(advised.filter((st) => st === edited)).toHaveLength(tries);
      // The next change is tried again.
      failing.on = false;
      expect(
        (
          await c.apply(
            {
              operations: [
                {
                  type: 'instance.setProp',
                  owner: { kind: 'page', id: session.state.site.homePageId },
                  ...textOnHome(session.state),
                  value: 'Readable again'
                } as EditOperation
              ]
            },
            { opening: opening(c) }
          )
        ).ok
      ).toBe(true);
      await settled(c, editor.reader);
    } finally {
      warn.mockRestore();
    }
  });
});
