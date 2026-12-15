/**
 * A typed value the project refuses is said in an error that stays until dismissed. Once that same field saves, the
 * refusal is out of date and goes (#6471): left up, it still told the owner to choose another anchor or slug. Another
 * field's refusal stays. The renderer store runs against a real project session behind a faked bridge.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { ProjectSession } from '../../src/main/project/session';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** What the test uses of the store, loaded by path: renderer code that reads `window`. */
interface StoreModule {
  commitDraft<T>(base: ProjectSnapshot | null, commit: () => T, text?: string | null): T;
  applyOps(operations: EditOperation[], label: string): Promise<unknown>;
  provideEditing(apply: typeof applyOperations): void;
  retryUnfinishedSave(): Promise<unknown>;
  getState(): { toasts: Array<{ text: string; kind: string }> };
  setState(patch: Record<string, unknown>): void;
}

const STORE_PATH = '../../src/renderer/src/store';
let store: StoreModule;
let session: ProjectSession | null = null;
let dir = '';
/** Set to keep the next save's answer back until it is called. */
let holdReply: Promise<void> | null = null;
/** Set to have the next save answer that it did not finish writing, as a disk that fails part way does. */
let unfinished = false;
/** Set with `unfinished` when none of the save reached the disk. */
let lost = false;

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
        retrySave: async () => ({ ok: true, notes: [] }),
        apply: async (batch: { operations: EditOperation[] }, opts?: { label?: string }) => {
          const held = holdReply;
          holdReply = null;
          const r = lost ? { revision: session!.revision } : await session!.apply(batch, { label: opts?.label ?? 'Edit', source: 'user' });
          lost = false;
          await held;
          store.setState({ snapshot: snapshot() });
          if (unfinished) {
            unfinished = false;
            return {
              ok: false,
              revision: r.revision,
              error: { code: 'SAVE_FAILED', message: 'Not written.', details: { save: 'unfinished' } }
            };
          }
          return r;
        }
      }
    }
  };
  store = (await import(/* @vite-ignore */ STORE_PATH)) as StoreModule;
  store.provideEditing(applyOperations);
});

afterEach(async () => {
  await session?.close().catch(() => undefined);
  session = null;
  store.setState({ snapshot: null, toasts: [], pendingSave: 0 });
  rmSync(dir, { recursive: true, force: true });
});

async function open(state: ProjectState) {
  dir = mkdtempSync(join(tmpdir(), 'refusal-notices-'));
  session = await ProjectSession.create(join(dir, 'site'), state);
  store.setState({ snapshot: snapshot() });
}

/** A save as a field on screen makes it: a typed commit. */
const typed = (operations: EditOperation[]) => store.commitDraft(snapshot(), () => store.applyOps(operations, 'Set field'), 'typed');

/** Home's first two sections, as the Inspector's Anchor ID field saves them. */
async function sections() {
  const state = createStarterState('business', 'Fold and Field', false);
  const page = state.pages[state.site.homePageId];
  const [first, second] = Object.values(page.nodes).filter((n): n is InstanceNode => n.kind === 'instance');
  await open(state);
  const anchor = (node: InstanceNode, value: string) =>
    typed([{ type: 'node.setContent', owner: { kind: 'page', id: page.id }, nodeId: node.id, field: 'anchor', value }]);
  return { first, second, anchor };
}

const errors = () =>
  store
    .getState()
    .toasts.filter((t) => t.kind === 'error')
    .map((t) => t.text);

describe('a refused edit’s notice', () => {
  it('goes once that section’s Anchor ID saves', async () => {
    const { first, anchor } = await sections();
    await anchor(first, 'main');
    expect(errors()).toEqual([expect.stringContaining('Choose another anchor')]);
    await anchor(first, 'visit-prices');
    expect(errors()).toEqual([]);
  });

  it('stays when another section’s Anchor ID saves', async () => {
    const { first, second, anchor } = await sections();
    await anchor(first, 'main');
    await anchor(second, 'visit-prices');
    expect(errors()).toEqual([expect.stringContaining('Choose another anchor')]);
  });

  it('stays, said once for two sections, until both have saved', async () => {
    const { first, second, anchor } = await sections();
    await anchor(first, 'main');
    await anchor(second, 'main');
    expect(errors()).toHaveLength(1);
    await anchor(second, 'visit-prices');
    expect(errors()).toHaveLength(1);
    await anchor(first, 'our-fees');
    expect(errors()).toEqual([]);
  });

  it('stays for a section refused while another’s correction is still on its way', async () => {
    const { first, second, anchor } = await sections();
    await anchor(first, 'main');
    let answer!: () => void;
    holdReply = new Promise<void>((r) => (answer = r));
    const correction = anchor(first, 'visit-prices');
    // Typed before the correction is answered: its turn comes after.
    const other = anchor(second, 'main');
    answer();
    await Promise.all([correction, other]);
    expect(errors()).toHaveLength(1);
    await anchor(second, 'our-fees');
    expect(errors()).toEqual([]);
  });

  it('goes once a batch that is not typed saves that section’s Anchor ID, as a link picker’s does', async () => {
    const { first, anchor } = await sections();
    await anchor(first, 'main');
    const owner = { kind: 'page' as const, id: session!.state.site.homePageId };
    await store.applyOps(
      [
        { type: 'node.setContent', owner, nodeId: first.id, field: 'anchor', value: 'fees' },
        { type: 'node.rename', owner, nodeId: first.id, name: 'Fees' }
      ],
      'Set link'
    );
    expect(errors()).toEqual([]);
  });

  it('stays when a definition’s layer, bound to another property since, saves that one', async () => {
    const made = applyOperations(createStarterState('blank', 'Bound', false), [{ type: 'component.create', name: 'Card' }]);
    const definitionId = made.results[0].definitionId as string;
    const owner = { kind: 'component' as const, id: definitionId };
    const prop = (name: string): EditOperation => ({
      type: 'component.setPropSchema',
      definitionId,
      prop: name,
      schema: { type: 'string', label: name, default: name, required: true }
    });
    const put = applyOperations(made.state, [
      prop('first'),
      prop('second'),
      { type: 'node.insert', owner, parentId: made.state.components[definitionId].tree!.rootIds[0], primitive: 'heading' }
    ]);
    const nodeId = put.results[2].nodeId as string;
    const bind = (to: string): EditOperation => ({ type: 'node.setBinding', owner, nodeId, field: 'text', binding: { $prop: to } });
    await open(applyOperations(put.state, [bind('first')]).state);
    const text = (value: string) => typed([{ type: 'node.setContent', owner, nodeId, field: 'text', value }]);
    await text('');
    await text('Start');
    expect(errors()).toEqual([]);
    await text('');
    await store.applyOps([bind('second')], 'Bind');
    await text('Fees');
    expect(session!.state.components[definitionId].properties.second.default).toBe('Fees');
    expect(errors()).toHaveLength(1);
  });

  it('goes once Retry finishes an interrupted save that no held edit stands for, as a link picker’s', async () => {
    const { first, anchor } = await sections();
    await anchor(first, 'main');
    const owner = { kind: 'page' as const, id: session!.state.site.homePageId };
    unfinished = true;
    await store.applyOps([{ type: 'node.setContent', owner, nodeId: first.id, field: 'anchor', value: 'fees' }], 'Set link');
    expect(errors()).toContainEqual(expect.stringContaining('Choose another anchor'));
    await store.retryUnfinishedSave();
    expect(errors()).not.toContainEqual(expect.stringContaining('Choose another anchor'));
  });

  it('stays when Retry finishes without writing that save', async () => {
    const { first, anchor } = await sections();
    await anchor(first, 'main');
    const owner = { kind: 'page' as const, id: session!.state.site.homePageId };
    unfinished = lost = true;
    await store.applyOps([{ type: 'node.setContent', owner, nodeId: first.id, field: 'anchor', value: 'fees' }], 'Set link');
    await store.retryUnfinishedSave();
    expect(errors()).toContainEqual(expect.stringContaining('Choose another anchor'));
  });

  it('goes for a post’s address once that address saves, not when its title does', async () => {
    const state = applyOperations(createStarterState('blank', 'Kloof', false), [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_kitchen', title: 'Galley kitchen', slug: 'galley-kitchen' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_counter', title: 'Counter', slug: 'counter' }
    ]).state;
    await open(state);
    const update = (fields: { title?: string; slug?: string }) =>
      typed([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_counter', ...fields }]);
    await update({ slug: 'galley-kitchen' });
    expect(errors()).toEqual([expect.stringContaining('Choose another slug')]);
    await update({ title: 'District Six counter' });
    expect(errors()).toHaveLength(1);
    await update({ slug: 'district-six-counter' });
    expect(errors()).toEqual([]);
  });
});
