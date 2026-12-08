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

const alt = (text: string): DescribeImageResult => ({ ok: true, description: { kind: 'alt', text }, by: { provider: 'openai', model: 'gpt-6-luna' } });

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

/** The import as the author makes it: one History step, the picture waiting for its words. */
const importStep = (s: ProjectSession, asset: AssetRecord) =>
  s.apply({ operations: [{ type: 'asset.add', asset }] }, { label: 'Import image', source: 'user' });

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
  it('describes a waiting picture in the background, unchecked, filling a use placed before it arrived, and Undo takes it with the import', async () => {
    const s = await project();
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    expect(w.accepting()).toBe(true);
    expect(await importStep(s, image('a_door', { altPending: true }))).toMatchObject({ ok: true });
    const steps = s.historyInfo().entries.length;
    w.kick(s, () => true);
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
    const s = await project();
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    await importStep(s, image('a_door', { altPending: true }));
    w.kick(s, () => true);
    await until(() => d.asked.length === 1);
    // Written, then removed again: the author's blank is kept.
    await s.apply({ operations: [{ type: 'asset.update', assetId: 'a_door', altSuggestion: 'Ours' }] }, { label: 'Edit', source: 'user' });
    await s.apply({ operations: [{ type: 'asset.update', assetId: 'a_door', altSuggestion: '' }] }, { label: 'Edit', source: 'user' });
    expect(s.state.assets.assets.a_door.altPending).toBeUndefined();
    // The description in flight is told the picture no longer waits.
    expect(d.asked[0].current()).toBe(false);
    d.asked[0].answer(alt('A red front door'));
    await new Promise((r) => setTimeout(r, 20));
    expect(s.state.assets.assets.a_door.altSuggestion).toBe('');
    expect(s.state.assets.assets.a_door.altSuggestionUnchecked).toBeUndefined();
  });

  it('undone before its description arrives, the import leaves nothing behind', async () => {
    const s = await project();
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    await importStep(s, image('a_door', { altPending: true }));
    w.kick(s, () => true);
    await until(() => d.asked.length === 1);
    expect((await s.undo()).ok).toBe(true);
    d.asked[0].answer(alt('A red front door'));
    await new Promise((r) => setTimeout(r, 20));
    expect(s.state.assets.assets.a_door).toBeUndefined();
  });

  it('never describes a picture the assistant already described: it only stops waiting', async () => {
    const s = await project();
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    await importStep(s, image('a_door', { altPending: true }));
    w.described(s, () => true, s.state.assets.assets.a_door);
    w.kick(s, () => true);
    await until(() => s.state.assets.assets.a_door.altPending === undefined);
    expect(d.describe).not.toHaveBeenCalled();
    expect(s.state.assets.assets.a_door.altSuggestion).toBeUndefined();
  });

  it('takes no picture and sends nothing while the switch is off, the describer is unavailable, or Settings name another model', async () => {
    const s = await project();
    const d = describer();
    const choice = { now: { ok: false, unavailable: 'no-key', message: 'Add an OpenAI API key.' } as DescriberChoice };
    const { w, route } = worker({ describe: d.describe, choose: async () => choice.now });
    await w.refresh();
    expect(w.accepting()).toBe(false);
    await importStep(s, image('a_door', { altPending: true }));
    w.kick(s, () => true);
    // Another model than the one it was turned on for.
    choice.now = { ...CHOICE, model: 'gpt-6-sol', label: 'GPT-6 Sol' };
    await w.refresh();
    expect(w.accepting()).toBe(false);
    // Off.
    choice.now = CHOICE;
    route.on = null;
    await w.refresh();
    expect(w.accepting()).toBe(false);
    w.kick(s, () => true);
    await new Promise((r) => setTimeout(r, 20));
    expect(d.describe).not.toHaveBeenCalled();
    // On again for that model: the picture still waiting is described.
    route.on = ROUTE;
    await w.refresh();
    await until(() => d.asked.length === 1);
  });

  it('stops taking pictures when the describer says it is unavailable, and a decorative verdict only ends the wait', async () => {
    const s = await project();
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    await importStep(s, image('a_door', { altPending: true }));
    await importStep(s, image('a_wall', { altPending: true }));
    w.kick(s, () => true);
    await until(() => d.asked.length === 1);
    d.asked[0].answer({ ok: true, description: { kind: 'decorative' }, by: { provider: 'openai', model: 'gpt-6-luna' } });
    await until(() => d.asked.length === 2);
    const first = d.asked[0].target.asset.id;
    expect(s.state.assets.assets[first].altPending).toBeUndefined();
    expect(s.state.assets.assets[first].altSuggestion).toBeUndefined();
    d.asked[1].answer({ ok: false, reason: 'unavailable', unavailable: 'no-key', message: 'Add an OpenAI API key.' });
    await until(() => !w.accepting());
    expect(s.state.assets.assets[d.asked[1].target.asset.id].altPending).toBe(true);
    // The model is back (the editor asked, and it answered): the picture still waiting is described.
    w.heard(CHOICE);
    expect(w.accepting()).toBe(true);
    await until(() => d.asked.length === 3);
    expect(d.asked[2].target.asset.id).toBe(d.asked[1].target.asset.id);
  });

  it('holds words an AI request kept from being saved, and gives them once it ends without describing again', async () => {
    const d = describer();
    const { w } = worker({ describe: d.describe });
    await w.refresh();
    const state = createStarterState('business', 'Studio', false);
    state.assets.assets.a_door = image('a_door', { altPending: true });
    const applied: EditOperation[][] = [];
    const busy = { now: false };
    const fake = {
      dir: '/nowhere',
      get state() {
        return state as never;
      },
      get activeRun() {
        return null;
      },
      readOnly: null,
      apply: async (batch: { operations: EditOperation[] }) => {
        if (busy.now) return { ok: false, revision: 1, error: { code: 'BUSY', message: 'Busy', recoverable: true } };
        applied.push(batch.operations);
        delete (state.assets.assets.a_door as { altPending?: true }).altPending;
        return { ok: true, revision: 2 };
      }
    } as unknown as AutoAltSession;
    w.kick(fake, () => true);
    await until(() => d.asked.length === 1);
    busy.now = true;
    d.asked[0].answer(alt('A red front door'));
    await new Promise((r) => setTimeout(r, 20));
    expect(applied).toEqual([]);
    busy.now = false;
    w.kick(fake, () => true);
    await until(() => applied.length === 1);
    expect(applied[0]).toEqual([
      { type: 'asset.fillAlt', assetId: 'a_door', hash: 'hash-a_door', alt: 'A red front door', pending: true }
    ]);
    expect(d.describe).toHaveBeenCalledTimes(1);
  });
});
