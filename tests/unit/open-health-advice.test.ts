/**
 * An opening's Project health advice waits for its preview (#4397). The editor's first snapshot of a project carries the
 * save gate's checks, and the whole site's advice is worked out only once the preview's server has been forked (or its
 * start has ended, or a few seconds have passed), so neither the editor nor the fork waits for it. A change or a close
 * meanwhile leaves nothing stale behind, and once it settles the editor holds exactly what Project health and the AI read.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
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
      return real.adviceValidation(state, ...(rest as []));
    }
  };
});

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { OPENING_ADVICE_HOLD_MS } = await import('../../src/main/controller/snapshots');
const { createStarterState } = await import('@catalogue/starters');

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-open-advice-${name}-`)));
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

type Lifecycle = {
  workspaceKey: string;
  attachShown(s: unknown, workspace: object, runtimeError: object | null): Promise<string>;
};

interface Sent {
  snapshot: ProjectSnapshot | null;
  state: ProjectState;
  advised: number;
}

const turns = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};

/**
 * A project attached as an opening with a preview coming (its start is not run here: `fork` stands for it), and an
 * editor reading what it is sent. `forkFirst` forks its preview before it is attached, as a server started when the
 * project was pointed at is.
 */
async function openProject(opts: { forkFirst?: boolean } = {}) {
  const dir = join(temp('project'), 'site');
  await (await ProjectSession.create(dir, createStarterState('business', 'Open Advice', false))).close();
  cored.length = 0;
  advised.length = 0;
  const session = await ProjectSession.open(dir, 'this-window');
  const c = new Controller(() => null);
  controllers.push(c);
  const lifecycle = partOf<Lifecycle>(c, 'lifecycle');
  const runtime = partOf<{ previewForked(s: unknown): void }>(c, 'runtime');
  const editor = { reader: new ProjectFeedReader(), sent: [] as Sent[] };
  c.send = (channel: string, payload?: unknown) => {
    if (channel !== 'project:changed') return;
    const state = session.state;
    editor.sent.push({
      snapshot: editor.reader.read(structuredClone(payload) as ProjectChange),
      state,
      advised: advised.filter((st) => st === state).length
    });
  };
  if (opts.forkFirst) runtime.previewForked(session);
  // Before the opening's hold on its advice begins.
  const attachedAt = Date.now();
  await lifecycle.attachShown(session, {}, null);
  await c.startingVersion;
  return { c, session, editor, lifecycle, attachedAt, fork: () => runtime.previewForked(session) };
}

const addPage = (): EditOperation =>
  ({ type: 'page.create', pageId: 'pg_added', title: 'Added', route: '/added/', draft: false }) as unknown as EditOperation;

const hasAdvice = (editor: { sent: Sent[] }, session: InstanceType<typeof ProjectSession>) =>
  editor.sent.some((s) => s.state === session.state && s.advised > 0);
/** Until the editor's copy has the open state's advice, waited for without asking for the whole project (which works it out). */
const adviceSent = (editor: { sent: Sent[] }, session: InstanceType<typeof ProjectSession>) =>
  vi.waitFor(() => expect(hasAdvice(editor, session)).toBe(true), { timeout: 10_000 });
/** The editor's copy has the open state's advice within a few turns: long before the hold's time limit could have let it go. */
async function adviceSentSoon(editor: { sent: Sent[] }, session: InstanceType<typeof ProjectSession>) {
  await turns(10);
  expect(hasAdvice(editor, session)).toBe(true);
}

describe('an opening’s Project health advice (#4397)', { timeout: 60_000 }, () => {
  it('sends the first snapshot with the save gate’s checks, then the advice once the preview is forked', async () => {
    const { c, session, editor, fork } = await openProject();
    const opened = session.state;
    expect(editor.sent.length).toBeGreaterThan(0);
    // Sent at once, its save gate's checks worked out once and its advice not at all, however many turns pass.
    expect(editor.sent[0].advised).toBe(0);
    expect(cored.filter((st) => st === opened)).toHaveLength(1);
    // What it shows meanwhile is everything but the advice: the save gate's checks and the editor's own findings.
    expect(editor.sent[0].snapshot!.diagnostics).toEqual(session.diagnosticsWith([[], []]));
    await turns();
    expect(advised).toHaveLength(0);
    expect(editor.sent.every((s) => s.advised === 0)).toBe(true);
    const sample = editor.reader.snapshot!.diagnostics;
    expect(sample.every((d) => !d.code.startsWith('SAMPLE_'))).toBe(true);
    // Forked: the advice is worked out on a later turn, once, and sent.
    fork();
    expect(advised).toHaveLength(0);
    await adviceSentSoon(editor, session);
    expect(advised.filter((st) => st === opened)).toHaveLength(1);
    // Settled, the editor holds exactly what Project health and the AI read (ProjectSession.diagnostics).
    expect(editor.reader.snapshot!.diagnostics).toEqual(session.diagnostics());
    expect(editor.reader.snapshot!.diagnostics.some((d) => d.code.startsWith('SAMPLE_'))).toBe(true);
    expect(JSON.stringify(editor.reader.snapshot)).toBe(JSON.stringify(c.snapshot()));
    expect(advised.filter((st) => st === opened)).toHaveLength(1);
  });

  it('works out only the newest state’s advice when the project changes before the preview is forked', async () => {
    const { c, session, editor, lifecycle, fork } = await openProject();
    const opened = session.state;
    const r = await c.apply({ operations: [addPage()] }, { opening: lifecycle.workspaceKey });
    expect(r.ok).toBe(true);
    const edited = session.state;
    expect(edited).not.toBe(opened);
    await turns();
    // Sent at once with the save gate's checks, still held.
    expect(editor.reader.snapshot!.state.pages.pg_added).toBeDefined();
    expect(advised).toHaveLength(0);
    fork();
    await adviceSentSoon(editor, session);
    expect(advised.filter((st) => st === opened)).toHaveLength(0);
    expect(advised.filter((st) => st === edited)).toHaveLength(1);
    expect(editor.reader.snapshot!.diagnostics).toEqual(session.diagnostics());
  });

  it('works nothing out for an opening closed before its preview is forked', async () => {
    const { c, editor, fork } = await openProject();
    const sent = editor.sent.length;
    // A background check (e.g. which saved versions match) finishes after the opening has been given up,
    // but before close has finished with its session.
    c.onSessionClosing = async () => {
      c.broadcast();
      expect(c.editorFeed()).toBeNull();
    };
    await c.close();
    fork();
    await turns(10);
    expect(advised).toHaveLength(0);
    expect(editor.sent.length).toBe(sent);
  });

  it('sends the restored opening after a failed close, with its advice still held for the preview', async () => {
    const { c, session, editor, fork } = await openProject();
    const opening = c.openingKey;
    const sent = editor.sent.length;
    c.onSessionClosing = async () => {
      c.broadcast();
      throw new Error('Could not close');
    };
    try {
      await expect(c.close()).rejects.toThrow('Could not close');
    } finally {
      c.onSessionClosing = null;
    }
    expect(editor.sent.slice(sent).map((s) => s.snapshot?.workspaceKey)).toEqual([opening]);
    expect(advised).toHaveLength(0);
    fork();
    await adviceSentSoon(editor, session);
  });

  it('works nothing out for an opening a newer one has replaced', async () => {
    const { session, editor, lifecycle, fork } = await openProject();
    // Another opening of the project (as a failed close giving it back would make): the first one's fork changes nothing.
    await lifecycle.attachShown(session, {}, { state: 'error', message: 'No preview in this test.' });
    const reopened = lifecycle.workspaceKey;
    await adviceSent(editor, session);
    const count = advised.length;
    fork();
    await turns(10);
    expect(lifecycle.workspaceKey).toBe(reopened);
    expect(advised).toHaveLength(count);
  });

  it('works the advice out at once for an opening whose preview was forked before it was attached', async () => {
    const { session, editor } = await openProject({ forkFirst: true });
    await adviceSentSoon(editor, session);
    expect(advised.filter((st) => st === session.state)).toHaveLength(1);
    expect(editor.reader.snapshot!.diagnostics).toEqual(session.diagnostics());
  });

  it('works the advice out after a while for a preview that is never forked', async () => {
    const { session, editor, attachedAt } = await openProject();
    await turns();
    expect(advised).toHaveLength(0);
    await adviceSent(editor, session);
    // Not before the hold's time limit (timers may fire a millisecond early).
    expect(Date.now() - attachedAt).toBeGreaterThanOrEqual(OPENING_ADVICE_HOLD_MS - 5);
    expect(editor.reader.snapshot!.diagnostics).toEqual(session.diagnostics());
  });
});
