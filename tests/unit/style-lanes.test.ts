/**
 * A style stepped from the keyboard in the Inspector (the Position box's arrows, a grid track's size, a clip-path
 * handle nudged) saves through its lane (#4596): a burst of steps reaches the project as its first step and the value
 * it ends on, never one save per step queued behind each other, and the two are one Undo step. A step held for the save
 * before it goes as the typed commit it was made in, so the project takes it as the author's own and holds nothing.
 * The renderer store and the Inspector's save run against a real project session behind a faked bridge.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectSnapshot } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { OwnerRef, StyleValue } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { ProjectSession } from '../../src/main/project/session';
import { written } from '../../src/main/project/save-error';
import { LANE_PACE } from '../../src/renderer/src/lib/pick-gate';

/** What the test uses of the store and the Inspector's styling, loaded by path: renderer code that reads `window`. */
interface StoreModule {
  provideEditing(apply: typeof applyOperations): void;
  commitDraft<T>(base: ProjectSnapshot | null, commit: () => T, text?: string | null): T;
  commitOps(operations: EditOperation[], label: string, coalesceKey?: string, expectedRevision?: number): Promise<unknown>;
  sendPicksAhead(): void;
  getState(): { snapshot: ProjectSnapshot | null; heldEdits: unknown[] };
  setState(patch: Record<string, unknown>): void;
}
interface StylingModule {
  savedWithPreview(
    t: { owner: OwnerRef; nodeId: string; partId?: string },
    scope: 'base',
    save: (property: string, value: StyleValue | null, expectedRevision?: number) => unknown
  ): (property: string, value: StyleValue | null, expectedRevision?: number) => unknown;
}

/** Loaded by path, so the Node type check never follows them into renderer code. */
const STORE_PATH = '../../src/renderer/src/store';
const STYLING_PATH = '../../src/renderer/src/panels/inspector/styling';
let store: StoreModule;
let styling: StylingModule;
let session: ProjectSession | null = null;
let dir = '';
/** The batches that reached the project, in order, and the saves the test has not let answer yet. */
const applied: EditOperation[][] = [];
const unanswered: Array<() => Promise<unknown>> = [];
let most = 0;
let running = 0;

const snapshot = (): ProjectSnapshot =>
  ({
    dir,
    workspaceKey: `${dir}#1`,
    state: structuredClone(session!.state),
    revision: session!.revision,
    aiBusy: false,
    aiRunId: null,
    conflicts: []
  }) as unknown as ProjectSnapshot;

beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window = {
    builder: {
      platform: 'test',
      project: {
        snapshot: async () => snapshot(),
        // As the controller answers a save, once the test lets it: the window then hears the project as it is.
        apply: (batch: { operations: EditOperation[] }, opts?: { label?: string; coalesceKey?: string }) => {
          applied.push(batch.operations);
          most = Math.max(most, ++running);
          return new Promise((resolve) =>
            unanswered.push(() => {
              running--;
              const r = written(
                session!,
                session!.apply(batch, { label: opts?.label ?? 'Edit', coalesceKey: opts?.coalesceKey, source: 'user' })
              ).then((r) => (store.setState({ snapshot: snapshot() }), r));
              resolve(r);
              return r;
            })
          );
        }
      }
    }
  };
  store = (await import(/* @vite-ignore */ STORE_PATH)) as StoreModule;
  styling = (await import(/* @vite-ignore */ STYLING_PATH)) as StylingModule;
  store.provideEditing(applyOperations);
});

afterEach(async () => {
  vi.useRealTimers();
  await session?.close().catch(() => undefined);
  session = null;
  applied.length = 0;
  unanswered.length = 0;
  most = 0;
  running = 0;
  store.setState({ snapshot: null, heldEdits: [] });
  if (dir) rmSync(dir, { recursive: true, force: true });
});
afterAll(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
});

async function setup() {
  dir = mkdtempSync(join(tmpdir(), 'so-lanes-'));
  session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  store.setState({ snapshot: snapshot() });
  const home = Object.values(session.state.pages).find((p) => p.title === 'Home')!;
  const owner: OwnerRef = { kind: 'page', id: home.id };
  const nodeId = home.rootIds[0];
  // As the Inspector saves a placement's own style (inspector/instance.tsx): one property in a row is one Undo step.
  const save = styling.savedWithPreview({ owner, nodeId, partId: 'root' }, 'base', (property, value, expectedRevision) =>
    store.commitOps(
      [{ type: 'node.setStyle', owner, nodeId, partId: 'root', scope: 'base', property, value }],
      'Set top offset',
      `${nodeId}:root:base:${property}`,
      expectedRevision
    )
  );
  /** A style the placement holds now, wherever its part's styles are kept. */
  const held = (property: string) => /"([^"]+)":"([^"]*)"/g;
  const styleOf = (property: string): string | undefined => {
    const json = JSON.stringify(session!.state.pages[home.id].nodes[nodeId]);
    for (const [, k, v] of json.matchAll(held(property))) if (k === property) return v;
    return undefined;
  };
  const top = () => styleOf('top');
  /** A step from the keyboard, as a field commits it: a typed edit, made on the project as the window shows it. */
  const step = (value: string) => store.commitDraft(store.getState().snapshot, () => save('top', value), value);
  return { step, top, styleOf, save };
}

/** Let every save sent so far answer, and the window hear of each (the session writes to disk: real time). */
const answerAll = async () => {
  while (unanswered.length) {
    await unanswered.shift()!();
    await vi.advanceTimersByTimeAsync(0);
  }
};

describe('a style stepped from the keyboard (#4596)', () => {
  it('saves a burst of twenty steps as two saves, one at a time, and one Undo step', async () => {
    const { step, top } = await setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    // Twenty presses 30ms apart, while the first step's save takes longer than all of them.
    const steps: unknown[] = [];
    for (let i = 1; i <= 20; i++) {
      steps.push(step(`${i}px`));
      await vi.advanceTimersByTimeAsync(30);
    }
    expect(applied).toHaveLength(1);
    await answerAll();
    // The keys have paused: the value they ended on goes, and nothing else.
    await vi.advanceTimersByTimeAsync(LANE_PACE.quiet!);
    await answerAll();
    await vi.advanceTimersByTimeAsync(LANE_PACE.quiet!);
    expect(applied.map((ops) => (ops[0] as { value: unknown }).value)).toEqual(['1px', '20px']);
    expect(most).toBe(1);
    await Promise.all(steps);
    expect(top()).toBe('20px');
    // The held step was the author's own typed commit: nothing was held back for them to choose.
    expect(store.getState().heldEdits).toEqual([]);
    // One Undo takes the whole burst back.
    expect((await session!.undo()).ok).toBe(true);
    expect(top()).toBeUndefined();
  });

  it('sends each focal point at once: every change of one is its own Undo step, never held in place of another', async () => {
    const { save } = await setup();
    void save('objectPosition', '10% 10%');
    void save('objectPosition', '20% 20%');
    expect(applied.map((ops) => (ops[0] as { value: unknown }).value)).toEqual(['10% 10%', '20% 20%']);
    while (unanswered.length) await unanswered.shift()!();
  });

  it('sends a held step ahead of another edit at once, without waiting for the keys to pause', async () => {
    const { top, styleOf, save } = await setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    // Steps of a control that saves as it is chosen (no typed draft): each reaches the project as it is sent.
    void save('top', '1px');
    void save('top', '2px');
    void save('top', '3px');
    expect(applied).toHaveLength(1);
    // Another edit is sent (store.ts sends what each lane holds ahead of it). No time passes, so only that can send the
    // held step, and it reaches the project before the edit.
    void save('left', '5px');
    expect(applied.map((ops) => (ops[0] as { property: string; value: unknown }).value)).toEqual(['1px', '3px', '5px']);
    await answerAll();
    expect(top()).toBe('3px');
    expect(styleOf('left')).toBe('5px');
  });
});
