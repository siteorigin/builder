/**
 * A live-session guest's own Undo and Redo (#4648), as the host's project takes them (session-guest-history.ts): one
 * step of the guest's own admission at a time, taken back or put back on its own as a new History step that names the
 * guest, element by element, so the host's and other guests' edits stay; refused, changing nothing, once someone else
 * has changed what the step changed, or the step is no longer the one the guest was offered.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { InstanceNode, ProjectState } from '@shared/types';
import { ProjectSession } from '../../src/main/project/session';
import type { GuestHistoryAsk } from '../../src/main/project/session-guest-history';
import type { EditOperation } from '../../src/shared/ops';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

type Who = 'Ann' | 'Bob';

/**
 * A Blank site whose Home holds a section of three lines of text, `a` (anchored “hours”), `b` and `c`, each its own
 * element, then two boxes: `n_p`, holding the box `n_x`, and the empty `n_q`.
 */
async function project() {
  const dir = mkdtempSync(join(tmpdir(), 'so-guest-history-'));
  dirs.push(dir);
  const start = createStarterState('blank', 'Bakery', false);
  const home = start.site.homePageId;
  const owner = { kind: 'page' as const, id: home };
  const placed = applyOperations(start, [{ type: 'node.insert', owner, componentId: 'layout.section' }]);
  const page = placed.state.pages[home];
  const [a, b, c] = ['n_a', 'n_b', 'n_c'];
  for (const id of [a, b, c]) page.nodes[id] = { id, kind: 'text', tag: 'p', text: `Line ${id}`, ...(id === a ? { anchor: 'hours' } : {}) };
  page.nodes.n_p = { id: 'n_p', kind: 'element', tag: 'div', children: ['n_x'] };
  page.nodes.n_x = { id: 'n_x', kind: 'element', tag: 'div', children: [] };
  page.nodes.n_q = { id: 'n_q', kind: 'element', tag: 'div', children: [] };
  (page.nodes[placed.results[0].nodeId as string] as InstanceNode).slots = { content: [a, b, c, 'n_p', 'n_q'] };
  const s = await ProjectSession.create(dir, placed.state);
  /** A guest's edit, as the live host makes it: a History step of its own, naming the guest and its admission. */
  const guest = async (who: Who, operations: EditOperation[], label: string) => {
    const r = await s.apply(
      { operations },
      { label: `${label} (${who})`, guestName: who, guestGrant: `grant-${who}`, guestAccess: { role: 'collaborator', generation: 0 } }
    );
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    return r;
  };
  const host = async (operations: EditOperation[], label = 'Host edit') => {
    const r = await s.apply({ operations }, { label });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    return r;
  };
  const words = (nodeId: string, value: string): EditOperation => ({ type: 'node.setContent', owner, nodeId, field: 'text', value });
  const text = (nodeId: string) => (s.state.pages[home].nodes[nodeId] as { text?: string }).text;
  /** A guest's Undo or Redo of the step it was offered, with nothing of its grant in the way. */
  const step = (who: Who, direction: 'undo' | 'redo', entryId?: string, more: Partial<GuestHistoryAsk> = {}) =>
    s.stepGuestHistory({
      grant: `grant-${who}`,
      name: who,
      direction,
      entryId: entryId ?? s.guestHistory(`grant-${who}`)[direction]?.entryId ?? 'none',
      refusal: () => null,
      guard: () => null,
      ...more
    });
  /** What the guest is offered, as the host names it to the guest: the access each was made with is the host's own. */
  const offers = (who: Who) => {
    const { undo, redo } = s.guestHistory(`grant-${who}`);
    const named = (o: typeof undo) => o && { entryId: o.entryId, label: o.label };
    return { undo: named(undo), redo: named(redo) };
  };
  return { s, home, a, b, c, guest, host, words, text, step, offers };
}

/** What a refused step must leave as it found: the revision, History and the project. */
const unchanged = (s: ProjectSession) => ({ revision: s.revision, history: s.historyInfo(), state: structuredClone(s.state) });

describe('a live-session guest’s own Undo and Redo (#4648)', () => {
  it('takes back its own edit on its own, keeping a later edit of another element on the same page, and puts it back', async () => {
    const { s, a, b, guest, host, words, text, step, offers } = await project();
    const original = text(a);
    await guest('Ann', [words(a, 'Fresh bread daily')], 'Reword heading');
    const edit = s.historyInfo().entries.at(-1)!;
    expect(offers('Ann')).toEqual({ undo: { entryId: edit.id, label: 'Reword heading' }, redo: null });
    // Nobody else is offered it.
    expect(offers('Bob')).toEqual({ undo: null, redo: null });
    await host([words(b, 'Open every day')]);
    const revision = s.revision;
    const undone = await step('Ann', 'undo');
    expect(undone, JSON.stringify(undone)).toMatchObject({ ok: true, revision: revision + 1 });
    expect(text(a)).toBe(original);
    expect(text(b)).toBe('Open every day');
    // A new step, which names the guest, at the end of History: every step before it stays applied.
    expect(s.historyInfo().entries.at(-1)).toMatchObject({ label: 'Undo Reword heading (Ann)', guestName: 'Ann', applied: true });
    expect(s.historyInfo().entries.every((e) => e.applied)).toBe(true);
    expect(offers('Ann')).toEqual({ undo: null, redo: { entryId: edit.id, label: 'Reword heading' } });
    expect(await step('Ann', 'redo')).toMatchObject({ ok: true });
    expect(text(a)).toBe('Fresh bread daily');
    expect(text(b)).toBe('Open every day');
    expect(s.historyInfo().entries.at(-1)).toMatchObject({ label: 'Redo Reword heading (Ann)', guestName: 'Ann' });
    expect(offers('Ann')).toEqual({ undo: { entryId: edit.id, label: 'Reword heading' }, redo: null });
  });

  it('refuses once someone else changed the same element since, even to change it back, changing nothing', async () => {
    const { s, a, guest, host, words, step } = await project();
    await guest('Ann', [words(a, 'Fresh bread daily')], 'Reword heading');
    await host([words(a, 'The host’s words')]);
    const before = unchanged(s);
    expect(await step('Ann', 'undo')).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: 'Nothing was undone: someone else has changed what “Reword heading” changed since.' }
    });
    expect(unchanged(s)).toEqual(before);
    // Put back as the guest left it, by another step of the host's: the host's two steps still stand on it.
    await host([words(a, 'Fresh bread daily')]);
    const again = unchanged(s);
    expect((await step('Ann', 'undo')).ok).toBe(false);
    expect(unchanged(s)).toEqual(again);
  });

  it('refuses a Redo once someone else changed what it would put back since it was undone', async () => {
    const { s, a, guest, words, step } = await project();
    await guest('Ann', [words(a, 'Fresh bread daily')], 'Reword heading');
    expect(await step('Ann', 'undo')).toMatchObject({ ok: true });
    await guest('Bob', [words(a, 'Bob’s words')], 'Reword heading');
    const before = unchanged(s);
    expect(await step('Ann', 'redo')).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: 'Nothing was redone: someone else has changed what “Reword heading” changed since you undid it.' }
    });
    expect(unchanged(s)).toEqual(before);
    // Even once Bob has put it back as Ann's Undo left it: his steps still stand on it.
    await guest('Bob', [words(a, 'Line n_a')], 'Reword heading');
    const again = unchanged(s);
    expect(await step('Ann', 'redo')).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(unchanged(s)).toEqual(again);
  });

  it('refuses to move an element back where someone else’s move since would leave two inside each other', async () => {
    const { s, home, guest, host, step } = await project();
    const owner = { kind: 'page' as const, id: home };
    // Ann moves the box out of n_p into n_q; the host then puts n_p inside that box.
    await guest('Ann', [{ type: 'node.move', owner, nodeId: 'n_x', parentId: 'n_q', index: 0 }], 'Move box');
    await host([{ type: 'node.move', owner, nodeId: 'n_p', parentId: 'n_x', index: 0 }]);
    // Each part on its own is as Ann left it, but taking hers back would leave n_p and the box each inside the other,
    // reached from nowhere.
    const before = unchanged(s);
    expect(await step('Ann', 'undo')).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: 'Nothing was undone: someone else has changed what “Move box” changed since.' }
    });
    expect(unchanged(s)).toEqual(before);
  });

  it('refuses to bring back an anchor another element has taken since', async () => {
    const { s, a, b, home, guest, host, step } = await project();
    const owner = { kind: 'page' as const, id: home };
    const anchor = (nodeId: string, value: string): EditOperation => ({ type: 'node.setContent', owner, nodeId, field: 'anchor', value });
    await guest('Ann', [anchor(a, 'opening')], 'Rename anchor');
    await host([anchor(b, 'hours')]);
    const before = unchanged(s);
    expect(await step('Ann', 'undo')).toMatchObject({
      ok: false,
      error: {
        code: 'CONFLICT',
        message: 'Nothing was undone: something else now uses the anchor “#hours” that “Rename anchor” would bring back.'
      }
    });
    expect(unchanged(s)).toEqual(before);
    // Free again, it comes back.
    await host([anchor(b, 'times')]);
    expect(await step('Ann', 'undo')).toMatchObject({ ok: true });
    expect(s.state.pages[home].nodes[a].anchor).toBe('hours');
  });

  it('undoes two edits of its own to one element in turn, and redoes them in order, past another guest’s edit', async () => {
    const { a, b, guest, words, text, step, offers } = await project();
    const original = text(a);
    await guest('Ann', [words(a, 'One')], 'First');
    await guest('Bob', [words(b, 'Bob’s words')], 'Elsewhere');
    await guest('Ann', [words(a, 'Two')], 'Second');
    expect(offers('Ann').undo?.label).toBe('Second');
    expect(await step('Ann', 'undo')).toMatchObject({ ok: true });
    expect(text(a)).toBe('One');
    expect(offers('Ann')).toMatchObject({ undo: { label: 'First' }, redo: { label: 'Second' } });
    expect(await step('Ann', 'undo')).toMatchObject({ ok: true });
    expect(text(a)).toBe(original);
    expect(offers('Ann')).toMatchObject({ undo: null, redo: { label: 'First' } });
    expect(await step('Ann', 'redo')).toMatchObject({ ok: true });
    expect(text(a)).toBe('One');
    expect(await step('Ann', 'redo')).toMatchObject({ ok: true });
    expect(text(a)).toBe('Two');
    expect(text(b)).toBe('Bob’s words');
    expect(offers('Ann')).toMatchObject({ undo: { label: 'Second' }, redo: null });
    // Bob's own edit is still his to undo.
    expect(offers('Bob')).toMatchObject({ undo: { label: 'Elsewhere' }, redo: null });
  });

  it('ends its Redo with a new edit of its own, never with someone else’s', async () => {
    const { a, b, c, guest, host, words, step, offers } = await project();
    await guest('Ann', [words(a, 'One')], 'First');
    expect(await step('Ann', 'undo')).toMatchObject({ ok: true });
    await host([words(b, 'The host’s words')]);
    await guest('Bob', [words(b, 'Bob’s words')], 'Bob’s');
    expect(offers('Ann').redo?.label).toBe('First');
    await guest('Ann', [words(c, 'Elsewhere')], 'Second');
    expect(offers('Ann')).toMatchObject({ undo: { label: 'Second' }, redo: null });
  });

  it('follows the host’s Undo and Redo of the guest’s steps', async () => {
    const { s, a, guest, words, text, step, offers } = await project();
    await guest('Ann', [words(a, 'One')], 'First');
    const edit = s.historyInfo().entries.at(-1)!;
    // The host undoes it (#2192): not in the project, so not the guest's to undo; the host's Redo puts it back.
    expect((await s.undo({ entryId: edit.id, revision: edit.revision })).ok).toBe(true);
    expect(offers('Ann')).toEqual({ undo: null, redo: null });
    expect((await s.redo()).ok).toBe(true);
    expect(offers('Ann').undo?.entryId).toBe(edit.id);
    // The guest undoes it, and the host undoes that: the edit is back, and back on the guest's Undo.
    expect(await step('Ann', 'undo')).toMatchObject({ ok: true });
    const marker = s.historyInfo().entries.at(-1)!;
    expect((await s.undo({ entryId: marker.id, revision: marker.revision })).ok).toBe(true);
    expect(text(a)).toBe('One');
    expect(offers('Ann')).toEqual({ undo: { entryId: edit.id, label: 'First' }, redo: null });
    expect(await step('Ann', 'undo')).toMatchObject({ ok: true });
    expect(text(a)).not.toBe('One');
  });

  it('refuses a step it was not offered, or nothing of its own, changing nothing', async () => {
    const { s, a, guest, words, step } = await project();
    await guest('Ann', [words(a, 'One')], 'First');
    const before = unchanged(s);
    expect(await step('Ann', 'undo', 'h-other')).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
    expect(await step('Bob', 'undo', s.historyInfo().entries.at(-1)!.id)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: 'Nothing of yours to undo.' }
    });
    expect(await step('Ann', 'redo', 'h-other')).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    // Refused by the guest's grant, before anything is written, or at the last moment.
    const no = { code: 'CANCELLED' as const, message: 'Not now.', recoverable: false };
    expect(await step('Ann', 'undo', undefined, { refusal: () => no })).toMatchObject({ ok: false, error: no });
    expect(await step('Ann', 'undo', undefined, { guard: (next) => (next ? no : null) })).toMatchObject({ ok: false, error: no });
    expect(unchanged(s)).toEqual(before);
  });

  it('asks about an Undo with the designs as the guest’s edit found them, once the host has changed one since', async () => {
    const { s, home, guest, host, step } = await project();
    const owner = { kind: 'page' as const, id: home };
    const section = (await host([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }])).results![0]
      .nodeId as string;
    const box = (await host([{ type: 'component.createFromNode', owner, nodeId: section, name: 'Box' }])).results![0]
      .definitionId as string;
    await guest('Ann', [{ type: 'node.remove', owner, nodeId: 'n_b' }], 'Remove B');
    const seen: Array<ProjectState | null> = [];
    const no = { code: 'CANCELLED' as const, message: 'Asked.', recoverable: false };
    const asked: Partial<GuestHistoryAsk> = { refusal: (_entry, _edit, _next, then) => (seen.push(then), no) };
    // No design has changed since: nothing to compare.
    expect(await step('Ann', 'undo', undefined, asked)).toMatchObject({ ok: false, error: no });
    expect(seen).toEqual([null]);
    await host([
      { type: 'component.setPropSchema', definitionId: box, prop: 'tagline', schema: { type: 'string', label: 'Tagline', default: '' } }
    ]);
    expect(await step('Ann', 'undo', undefined, asked)).toMatchObject({ ok: false, error: no });
    // The project the Undo would leave, with the design as Ann's edit found it.
    const then = seen[1]!;
    expect(then.pages[home].nodes.n_b).toBeDefined();
    expect(Object.hasOwn(then.components[box].properties, 'tagline')).toBe(false);
    expect(Object.hasOwn(s.state.components[box].properties, 'tagline')).toBe(true);
    // Once the host has taken that change back, no design has changed since.
    const top = s.historyInfo().entries.at(-1)!;
    expect((await s.undo({ entryId: top.id, revision: top.revision })).ok).toBe(true);
    expect(await step('Ann', 'undo', undefined, asked)).toMatchObject({ ok: false, error: no });
    expect(seen[2]).toBeNull();
  });

  it('takes a page it made away whole, puts it back as it was, and refuses once someone else changed it', async () => {
    const { s, home, guest, host, step } = await project();
    const pages = Object.keys(s.state.pages);
    const made = await guest('Ann', [{ type: 'page.create', title: 'Workshops', layoutId: 'intro', addToNavigation: true }], 'Add page');
    const pageId = made.results![0].pageId as string;
    // The host's own edit of another page stays. (Renaming the site would not: the header's brand and its menu, which
    // the new page joined, are one element.)
    await host([{ type: 'page.update', pageId: home, seoTitle: 'Home title' }]);
    const undone = await step('Ann', 'undo');
    expect(undone, JSON.stringify(undone)).toMatchObject({ ok: true });
    expect(Object.keys(s.state.pages)).toEqual(pages);
    expect(s.state.pages[home].seo.title).toBe('Home title');
    expect(await step('Ann', 'redo')).toMatchObject({ ok: true });
    expect(s.state.pages[pageId]?.title).toBe('Workshops');
    await host([{ type: 'page.update', pageId, title: 'Classes' }]);
    const before = unchanged(s);
    expect(await step('Ann', 'undo')).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(unchanged(s)).toEqual(before);
  });

  it('takes back an edit that rewrote a starter’s entry, though the host’s since rewrote another (#6443)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-guest-history-'));
    dirs.push(dir);
    const start = createStarterState('journal', 'Kitchen notes', true);
    const [one, two] = Object.values(start.collections.journal.entries).filter((e) => e.featuredImage);
    expect(two.featuredImage).not.toBe(one.featuredImage);
    const [p, q] = [one.featuredImage!, two.featuredImage!];
    start.assets.assets.a_new = { ...start.assets.assets[p], id: 'a_new' };
    const s = await ProjectSession.create(dir, start);
    const swap = (assetId: string): EditOperation[] => [{ type: 'asset.replace', assetId, withAssetId: 'a_new' }];
    const pictureOf = (id: string) => s.state.collections.journal.entries[id].featuredImage;
    const access = { guestName: 'Ann', guestGrant: 'grant-Ann', guestAccess: { role: 'collaborator' as const, generation: 0 } };
    expect(await s.apply({ operations: swap(p) }, { label: 'Swap (Ann)', ...access })).toMatchObject({ ok: true });
    expect(await s.apply({ operations: swap(q) }, { label: 'Host swap' })).toMatchObject({ ok: true });
    const marks = structuredClone(s.state.manifest.starterEntries!);
    expect([marks[one.id].whole.length, marks[two.id].whole.length]).toEqual([2, 2]);
    const undone = await s.stepGuestHistory({
      grant: 'grant-Ann',
      name: 'Ann',
      direction: 'undo',
      entryId: s.guestHistory('grant-Ann').undo!.entryId,
      refusal: () => null,
      guard: () => null
    });
    expect(undone, JSON.stringify(undone)).toMatchObject({ ok: true });
    expect([pictureOf(one.id), pictureOf(two.id)]).toEqual([p, 'a_new']);
    // The marks are no step's: each stays.
    expect(s.state.manifest.starterEntries).toEqual(marks);
  });

  it('is recorded so a reopened History still reads it', async () => {
    const { s, a, guest, words, step } = await project();
    await guest('Ann', [words(a, 'One')], 'First');
    expect(await step('Ann', 'undo')).toMatchObject({ ok: true });
    const dir = s.dir;
    await s.close();
    const reopened = await ProjectSession.open(dir, 'test');
    let entryId: string;
    try {
      expect(reopened.guestHistory('grant-Ann')).toMatchObject({ undo: null, redo: { label: 'First' } });
      entryId = reopened.guestHistory('grant-Ann').redo!.entryId;
      const redo = { grant: 'grant-Ann', name: 'Ann', direction: 'redo' as const, entryId, refusal: () => null, guard: () => null };
      expect(await reopened.stepGuestHistory(redo)).toMatchObject({ ok: true });
    } finally {
      await reopened.close();
    }
    // Its Redo too, and the access it was made with, which its Undo is asked again by.
    const again = await ProjectSession.open(dir, 'test');
    try {
      expect(again.guestHistory('grant-Ann')).toMatchObject({
        undo: { entryId, label: 'First', access: { role: 'collaborator', generation: 0 } },
        redo: null
      });
    } finally {
      await again.close();
    }
  });
});
