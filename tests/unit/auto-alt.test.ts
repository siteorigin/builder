/**
 * Alt text written automatically for new images (#4269): a picture that lands waiting for words is described in the
 * background with the model the switch was turned on for, gets them unchecked with each blank use placed meanwhile, and
 * Undo of the import takes them with it. A suggestion the author wrote, changed or removed meanwhile is left as it is,
 * a picture the assistant described is never described again, and nothing is sent while the switch can't take it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DescribeImageResult, DescriberChoice, DescriberRoute } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, OwnerRef } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { ProjectSession } from '../../src/main/project/session';
import { createAutoAlt, type AutoAltDeps, type AutoAltSession } from '../../src/main/auto-alt';
import type { DescribeTarget } from '../../src/main/image-describer';

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const ROUTE: DescriberRoute = { provider: 'openai', model: 'gpt-6-luna' };
const CHOICE: DescriberChoice = { ok: true, ...ROUTE, label: 'GPT-6 Luna', providerName: 'OpenAI', leaves: true };

const image = (id: string, extra: Partial<AssetRecord> = {}): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id.replace('_', '-')}-1a2b3c4d.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...extra
});

/** A deferred description for each picture asked about, answered by the test. */
function describer() {
  const asked: Array<{ target: DescribeTarget; route: DescriberRoute; current: () => boolean; answer: (r: DescribeImageResult) => void }> =
    [];
  const describe = vi.fn(
    (target: DescribeTarget, route: DescriberRoute, _signal: AbortSignal, current: () => boolean) =>
      new Promise<DescribeImageResult>((answer) => asked.push({ target, route, current, answer }))
  );
  return { asked, describe };
}

const alt = (text: string): DescribeImageResult => ({
  ok: true,
  description: { kind: 'alt', text },
  by: { provider: 'openai', model: 'gpt-6-luna' }
});

/** Until `check` holds, a few turns of the event loop at a time. */
async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(check()).toBe(true);
}

async function project() {
  const dir = mkdtempSync(join(tmpdir(), 'so-auto-alt-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Studio', false));
  open.push(s);
  return s;
}

function worker(deps: Partial<AutoAltDeps> & Pick<AutoAltDeps, 'describe'>) {
  const route = { on: ROUTE as DescriberRoute | null };
  const w = createAutoAlt({ route: () => route.on, choose: async () => CHOICE, ...deps });
  return { w, route };
}

/** The import as the author makes it: one History step, the picture waiting for its words, admitted by the switch. */
async function importStep(s: ProjectSession, asset: AssetRecord, w?: ReturnType<typeof createAutoAlt>) {
  // The model it waits for is the one the switch names as the import marks it.
  const route = w?.admitting() ?? null;
  const r = await s.apply({ operations: [{ type: 'asset.add', asset }] }, { label: 'Import image', source: 'user' });
  expect(r.error).toBeUndefined();
  w?.admit(s, () => true, [s.state.assets.assets[asset.id]], route);
  return r;
}

/** The picture placed on the home page with no words of its own, a step of its own. */
async function place(s: ProjectSession, assetId: string) {
  const owner: OwnerRef = { kind: 'page', id: s.state.site.homePageId };
  const r = await s.apply(
    {
      operations: [
        { type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section', newNodeId: 'n_section' } as EditOperation,
        { type: 'node.insert', owner, parentId: 'n_section', slot: 'content', primitive: 'image', newNodeId: 'n_picture' } as EditOperation,
        { type: 'node.setContent', owner, nodeId: 'n_picture', field: 'image', value: { assetId, alt: '' } } as EditOperation
      ]
    },
    { label: 'Place image', source: 'user' }
  );
  expect(r.error).toBeUndefined();
  return () => {
    const node = s.state.pages[owner.id].nodes.n_picture as { image?: { alt?: string } } | undefined;
    return node?.image?.alt;
  };
}

describe('alt text written automatically for new images (#4269)', () => {
  it('describes an admitted picture in the background, unchecked, filling a use placed before it arrived, and Undo takes it with the import', async () => {
    const s = await project();
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    expect(w.accepting()).toBe(true);
    await importStep(s, image('a_door', { altPending: true }), w);
    const steps = s.historyInfo().entries.length;
    await until(() => d.asked.length === 1);
    // Described with the model the switch is on for, in the site's language, and nothing else about a page.
    expect(d.asked[0].route).toEqual(ROUTE);
    expect(d.asked[0].target).toMatchObject({ asset: { id: 'a_door' }, language: expect.any(String) });
    expect(d.asked[0].target.pageTitle).toBeUndefined();
    // Placed while it was being described, with no words of its own.
    const placedAlt = await place(s, 'a_door');
    d.asked[0].answer(alt('A red front door'));
    await until(() => s.state.assets.assets.a_door.altPending === undefined);
    expect(s.state.assets.assets.a_door).toMatchObject({ altSuggestion: 'A red front door', altSuggestionUnchecked: true });
    expect(placedAlt()).toBe('A red front door');
    // No step of its own: Undo takes back the placement, then the import, the words with each.
    expect(s.historyInfo().entries).toHaveLength(steps + 1);
    expect((await s.undo()).ok).toBe(true);
    expect(placedAlt()).toBeUndefined();
    expect(s.state.assets.assets.a_door).toMatchObject({ altSuggestion: 'A red front door' });
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.assets.assets.a_door).toBeUndefined();
    // Redo brings both back with the words, and nothing is asked again.
    expect((await s.redo()).ok).toBe(true);
    expect((await s.redo()).ok).toBe(true);
    expect(s.state.assets.assets.a_door).toMatchObject({ altSuggestion: 'A red front door', altSuggestionUnchecked: true });
    expect(s.state.assets.assets.a_door.altPending).toBeUndefined();
    expect(placedAlt()).toBe('A red front door');
    w.kick(s, () => true);
    await new Promise((r) => setTimeout(r, 20));
    expect(d.describe).toHaveBeenCalledTimes(1);
  });

  it('leaves a suggestion written, changed or removed before the description arrives as it is', async () => {
    for (const words of ['Ours', '']) {
      const s = await project();
      const d = describer();
      const { w } = worker({ describe: d.describe });
      await w.refresh();
      await importStep(s, image('a_door', { altPending: true }), w);
      await until(() => d.asked.length === 1);
      // Written (and, the second time, removed again): the author's words, or blank, are kept.
      await s.apply(
        { operations: [{ type: 'asset.update', assetId: 'a_door', altSuggestion: 'Ours' }] },
        { label: 'Edit', source: 'user' }
      );
      if (!words)
        await s.apply({ operations: [{ type: 'asset.update', assetId: 'a_door', altSuggestion: '' }] }, { label: 'Edit', source: 'user' });
      expect(s.state.assets.assets.a_door.altPending).toBeUndefined();
      // The description in flight is told the picture no longer waits.
      expect(d.asked[0].current()).toBe(false);
      d.asked[0].answer(alt('A red front door'));
      await new Promise((r) => setTimeout(r, 20));
      expect(s.state.assets.assets.a_door.altSuggestion).toBe(words);
      expect(s.state.assets.assets.a_door.altSuggestionUnchecked).toBeUndefined();
    }
  });

  it('undone before its description arrives, the import leaves nothing behind', async () => {
    const s = await project();
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    await importStep(s, image('a_door', { altPending: true }), w);
    await until(() => d.asked.length === 1);
    expect((await s.undo()).ok).toBe(true);
    expect(d.asked[0].current()).toBe(false);
    d.asked[0].answer(alt('A red front door'));
    await new Promise((r) => setTimeout(r, 20));
    expect(s.state.assets.assets.a_door).toBeUndefined();
  });

  it('never describes a picture the assistant already described, even with words held for it: it only stops waiting', async () => {
    const s = await project();
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    w.described(s, () => true, image('a_door'));
    await importStep(s, image('a_door', { altPending: true }), w);
    await until(() => s.state.assets.assets.a_door.altPending === undefined);
    expect(d.describe).not.toHaveBeenCalled();
    expect(s.state.assets.assets.a_door.altSuggestion).toBeUndefined();
  });

  it('sends a picture only when this opening admitted it: never one a project arrives with', async () => {
    const s = await project();
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    // Waiting in the project as it was opened (copied from elsewhere, or left by a quit): no admission here.
    await importStep(s, image('a_door', { altPending: true }));
    w.kick(s, () => true);
    await new Promise((r) => setTimeout(r, 20));
    expect(d.describe).not.toHaveBeenCalled();
  });

  it('admits nothing while the switch is off or the describer is unavailable, and never sends a picture to another model', async () => {
    const s = await project();
    const d = describer();
    const choice = { now: { ok: false, unavailable: 'no-key', message: 'Add an OpenAI API key.' } as DescriberChoice };
    const { w, route } = worker({ describe: d.describe, choose: async () => choice.now });
    await w.refresh();
    expect(w.accepting()).toBe(false);
    // Unavailable: not admitted, so never described, even once the model is back.
    await importStep(s, image('a_door', { altPending: true }), w);
    choice.now = CHOICE;
    await w.refresh();
    expect(w.accepting()).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(d.describe).not.toHaveBeenCalled();
    // Off: not admitted.
    route.on = null;
    await w.refresh();
    expect(w.accepting()).toBe(false);
    await importStep(s, image('a_wall', { altPending: true }), w);
    // Admitted for this model, then the switch moved to another: nothing goes to that one.
    route.on = ROUTE;
    await w.refresh();
    const other: DescriberRoute = { provider: 'openai', model: 'gpt-6-sol' };
    await importStep(s, image('a_roof', { altPending: true }), w);
    await until(() => d.asked.length === 1);
    expect(d.asked[0].target.asset.id).toBe('a_roof');
    route.on = other;
    expect(d.asked[0].current()).toBe(false);
    d.asked[0].answer({ ok: false, reason: 'cancelled', message: 'Canceled' });
    choice.now = { ...CHOICE, model: 'gpt-6-sol', label: 'GPT-6 Sol' };
    await w.refresh();
    expect(w.accepting()).toBe(true);
    w.kick(s, () => true);
    await new Promise((r) => setTimeout(r, 20));
    expect(d.describe).toHaveBeenCalledTimes(1);
    // Back on for the model it was admitted under: it is described.
    route.on = ROUTE;
    choice.now = CHOICE;
    await w.refresh();
    await until(() => d.asked.length === 2);
    expect(d.asked[1].route).toEqual(ROUTE);
    expect(d.asked[1].target.asset.id).toBe('a_roof');
  });

  it('drops a picture the describer turned out unable to describe, and a decorative verdict only ends the wait', async () => {
    const s = await project();
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    await importStep(s, image('a_door', { altPending: true }), w);
    await importStep(s, image('a_wall', { altPending: true }), w);
    await until(() => d.asked.length === 1);
    d.asked[0].answer({ ok: true, description: { kind: 'decorative' }, by: { provider: 'openai', model: 'gpt-6-luna' } });
    await until(() => d.asked.length === 2);
    const first = d.asked[0].target.asset.id;
    expect(s.state.assets.assets[first].altPending).toBeUndefined();
    expect(s.state.assets.assets[first].altSuggestion).toBeUndefined();
    d.asked[1].answer({ ok: false, reason: 'unavailable', unavailable: 'no-key', message: 'Add an OpenAI API key.' });
    await until(() => !w.accepting());
    // The model is back (the editor asked): the picture that met the outage is not queued, a new one is described.
    expect(await w.ask()).toEqual(CHOICE);
    expect(w.accepting()).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(d.asked).toHaveLength(2);
    await importStep(s, image('a_roof', { altPending: true }), w);
    await until(() => d.asked.length === 3);
    expect(d.asked[2].target.asset.id).toBe('a_roof');
  });

  it('counts only the newest answer of the describer', async () => {
    const answers: Array<(c: DescriberChoice) => void> = [];
    const { w } = worker({ describe: describer().describe, choose: () => new Promise<DescriberChoice>((r) => answers.push(r)) });
    const older = w.ask();
    const newer = w.ask();
    answers[1](CHOICE);
    await newer;
    answers[0]({ ok: false, unavailable: 'no-key', message: 'Add an OpenAI API key.' });
    await older;
    expect(w.accepting()).toBe(true);
  });

  /** A session whose saves answer as `answer` says, recording what they were asked to save. */
  type Answer = 'ok' | 'busy' | 'conflict' | 'cancelled' | 'throw';
  function fakeSession(answer: () => Answer, gate: () => Promise<void> = async () => undefined) {
    const state = createStarterState('business', 'Studio', false);
    state.assets.assets.a_door = image('a_door', { altPending: true });
    const applied: EditOperation[][] = [];
    const fake = {
      dir: '/nowhere',
      get state() {
        return state as never;
      },
      get activeRun() {
        return null;
      },
      readOnly: null,
      apply: async (batch: { operations: EditOperation[] }, opts: { guard?: () => unknown }) => {
        // Its turn in the project's queue, then the guard, as ProjectSession takes them.
        await gate();
        const turned = opts.guard?.();
        if (turned) return { ok: false, revision: 1, error: turned };
        const now = answer();
        if (now === 'throw') throw new Error('The disk is full.');
        // Each refused as not recoverable: the worker holds the words by what refused them.
        if (now === 'busy') return { ok: false, revision: 1, error: { code: 'BUSY', message: 'Busy', recoverable: false } };
        if (now === 'conflict') return { ok: false, revision: 1, error: { code: 'CONFLICT', message: 'In conflict', recoverable: false } };
        if (now === 'cancelled') return { ok: false, revision: 1, error: { code: 'CANCELLED', message: 'Canceled', recoverable: false } };
        // Its import undone ahead of the save: the engine skips it.
        if (!state.assets.assets.a_door) return { ok: true, revision: 2, results: [{ skipped: 'removed' }] };
        applied.push(batch.operations);
        delete (state.assets.assets.a_door as { altPending?: true }).altPending;
        return { ok: true, revision: 2 };
      }
    } as unknown as AutoAltSession;
    return { fake, applied, state };
  }

  for (const why of ['busy', 'conflict', 'cancelled', 'throw'] as const)
    it(`holds words it could not save yet (${why}), and gives them later without describing again`, async () => {
      const d = describer();
      const { w } = worker({ describe: d.describe });
      await w.refresh();
      const mode = { now: why as Answer };
      const { fake, applied, state } = fakeSession(() => mode.now);
      w.admit(fake, () => true, [state.assets.assets.a_door], ROUTE);
      await until(() => d.asked.length === 1);
      d.asked[0].answer(alt('A red front door'));
      await new Promise((r) => setTimeout(r, 20));
      expect(applied).toEqual([]);
      mode.now = 'ok';
      w.kick(fake, () => true);
      await until(() => applied.length === 1);
      expect(applied[0]).toEqual([
        { type: 'asset.fillAlt', assetId: 'a_door', hash: 'hash-a_door', alt: 'A red front door', pending: true }
      ]);
      expect(d.describe).toHaveBeenCalledTimes(1);
    });

  it('gives a held picture no words once the assistant has described it meanwhile', async () => {
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    const mode = { now: 'busy' as Answer };
    const { fake, applied, state } = fakeSession(() => mode.now);
    w.admit(fake, () => true, [state.assets.assets.a_door], ROUTE);
    await until(() => d.asked.length === 1);
    d.asked[0].answer(alt('A red front door'));
    await new Promise((r) => setTimeout(r, 20));
    w.described(fake, () => true, state.assets.assets.a_door);
    mode.now = 'ok';
    w.kick(fake, () => true);
    await until(() => applied.length === 1);
    expect(applied[0]).toEqual([{ type: 'asset.fillAlt', assetId: 'a_door', hash: 'hash-a_door', alt: '', pending: true }]);
  });

  it('never saves words for a picture the author wrote words for and undid while the save waited its turn', async () => {
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    let release!: () => void;
    const turn = new Promise<void>((r) => (release = r));
    const { fake, applied, state } = fakeSession(
      () => 'ok',
      () => turn
    );
    w.admit(fake, () => true, [state.assets.assets.a_door], ROUTE);
    await until(() => d.asked.length === 1);
    d.asked[0].answer(alt('A red front door'));
    await new Promise((r) => setTimeout(r, 20));
    // Words written, heard, then undone: waiting again as it was, but no longer admitted.
    const door = state.assets.assets.a_door as AssetRecord;
    door.altSuggestion = 'Ours';
    delete door.altPending;
    w.kick(fake, () => true);
    delete door.altSuggestion;
    door.altPending = true;
    release();
    await new Promise((r) => setTimeout(r, 20));
    w.kick(fake, () => true);
    await new Promise((r) => setTimeout(r, 20));
    expect(applied).toEqual([]);
    expect(d.describe).toHaveBeenCalledTimes(1);
  });

  it('describes a picture with the model it was marked under, never one the switch names by the time the import is saved', async () => {
    const s = await project();
    const d = describer();
    const choice = { now: CHOICE };
    const { w, route } = worker({ describe: d.describe, choose: async () => choice.now });
    await w.refresh();
    // Marked while the switch names one model; turned on for another before the import's save is done.
    const marked = w.admitting();
    expect(marked).toEqual(ROUTE);
    const other: DescriberRoute = { provider: 'anthropic', model: 'claude-vision' };
    route.on = other;
    choice.now = { ok: true, provider: 'anthropic', model: 'claude-vision', label: 'Claude', providerName: 'Anthropic', leaves: true };
    await w.refresh();
    expect(w.admitting()).toEqual(other);
    await s.apply(
      { operations: [{ type: 'asset.add', asset: image('a_door', { altPending: true }) }] },
      { label: 'Import image', source: 'user' }
    );
    w.admit(s, () => true, [s.state.assets.assets.a_door], marked);
    await new Promise((r) => setTimeout(r, 20));
    expect(d.describe).not.toHaveBeenCalled();
    route.on = ROUTE;
    choice.now = CHOICE;
    await w.refresh();
    await until(() => d.asked.length === 1);
    expect(d.asked[0].route).toEqual(ROUTE);
  });

  it('keeps taking pictures when a description started before a newer answer finds the model unavailable', async () => {
    const s = await project();
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    await importStep(s, image('a_door', { altPending: true }), w);
    await importStep(s, image('a_wall', { altPending: true }), w);
    await until(() => d.asked.length === 1);
    // The editor asks again, and the model answers: the failure of the description begun before counts for it alone.
    expect(await w.ask()).toEqual(CHOICE);
    d.asked[0].answer({ ok: false, reason: 'unavailable', unavailable: 'local-unavailable', message: 'The local server stopped.' });
    await until(() => d.asked.length === 2);
    expect(w.accepting()).toBe(true);
  });

  it('keeps the words for a Redo when Undo of the import lands just ahead of their save, never describing it again', async () => {
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    let release!: () => void;
    let turn = new Promise<void>((r) => (release = r));
    const { fake, applied, state } = fakeSession(
      () => 'ok',
      () => turn
    );
    const door = state.assets.assets.a_door;
    w.admit(fake, () => true, [door], ROUTE);
    await until(() => d.asked.length === 1);
    d.asked[0].answer(alt('A red front door'));
    await new Promise((r) => setTimeout(r, 20));
    // Undo takes the import back while the save waits its turn.
    delete state.assets.assets.a_door;
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(applied).toEqual([]);
    // Redo brings it back, waiting: the words held are saved.
    state.assets.assets.a_door = door;
    turn = Promise.resolve();
    w.kick(fake, () => true);
    await until(() => applied.length === 1);
    expect(applied[0]).toEqual([{ type: 'asset.fillAlt', assetId: 'a_door', hash: 'hash-a_door', alt: 'A red front door', pending: true }]);
    expect(d.describe).toHaveBeenCalledTimes(1);
  });
});
