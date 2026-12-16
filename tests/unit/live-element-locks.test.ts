import { describe, expect, it } from 'vitest';
import { editsElement, ElementLocks, HOST_EDITOR } from '../../src/main/live/element-locks';
import { lockKey } from '../../src/shared/live/lock-target';
import {
  LOCK_CHANGED_SCHEMA,
  LOCK_COMMAND_SCHEMA,
  readLockChanged,
  readLockView,
  type LockHolder
} from '../../src/shared/live/element-locks';
import type { ElementTarget } from '../../src/shared/live/messages';
import { GUEST_ID_RE } from '../../src/shared/live/limits';

/**
 * The host's soft edit locks (#4647) on their own: who edits each element selected, who waits for it and in what
 * order, taking one over, and letting go however an editor goes.
 */

const NAMES: Record<string, string> = { g1: 'Ann', g2: 'Bea', g3: 'Cy' };
const holderOf = (editor: string): LockHolder =>
  editor === HOST_EDITOR ? { kind: 'host' } : { kind: 'guest', guestId: editor, displayName: NAMES[editor] ?? 'Someone' };
const ref = (nodeId: string, extra: Partial<ElementTarget> = {}): ElementTarget => ({
  owner: { kind: 'page', id: 'pg_home' },
  instancePath: [],
  nodeId,
  ...extra
});
const A = ref('n_a');
const B = ref('n_b');

describe('who edits an element', () => {
  it('lets the first editor to select an element edit it, and has the others wait for it in turn', () => {
    const locks = new ElementLocks(holderOf);
    expect(locks.select('g1', 'c_one_0001', A).view).toEqual({ claimId: 'c_one_0001', ref: A, own: true, holder: null, version: 1 });
    expect(locks.select(HOST_EDITOR, 'c_host_001', A).view).toEqual({
      claimId: 'c_host_001',
      ref: A,
      own: false,
      holder: { kind: 'guest', guestId: 'g1', displayName: 'Ann' },
      version: 1
    });
    expect(locks.select('g2', 'c_two_0001', A).view.holder).toEqual({ kind: 'guest', guestId: 'g1', displayName: 'Ann' });
    // Another element is nobody's: its own lock.
    expect(locks.select('g3', 'c_three_01', B).view).toMatchObject({ own: true, version: 2 });
    // An edit of A is someone else's to make for everyone but Ann; of B, for everyone but Cy.
    const touches = (nodeId: string) => (r: ElementTarget) => r.nodeId === nodeId;
    expect(locks.blocking(HOST_EDITOR, touches('n_a'))).toEqual({ kind: 'guest', guestId: 'g1', displayName: 'Ann' });
    expect(locks.blocking('g1', touches('n_a'))).toBeNull();
    expect(locks.blocking('g1', touches('n_b'))).toEqual({ kind: 'guest', guestId: 'g3', displayName: 'Cy' });
    expect(locks.blocking('g3', touches('n_b'))).toBeNull();
    expect(locks.blocking('g2', touches('n_x'))).toBeNull();
    // A lock on a part of a placement, or a node of its design, is found by the placement an edit is written to.
    locks.select('g2', 'c_two_0002', ref('n_hero', { partId: 'title' }));
    const inner = ref('n_deep', { instancePath: ['n_card', 'n_inner'] });
    locks.select(HOST_EDITOR, 'c_host_002', inner);
    const batch = (nodeId: string) => ({
      operations: [
        { type: 'node.setProps', owner: A.owner, nodeId: 'n_free', props: {} },
        { type: 'node.setStyle', owner: A.owner, nodeId, partId: 'description' }
      ]
    });
    expect(locks.blocking('g1', (r) => editsElement(batch('n_hero'), r))).toMatchObject({ guestId: 'g2' });
    expect(locks.blocking('g1', (r) => editsElement(batch('n_card'), r))).toEqual({ kind: 'host' });
    expect(locks.blocking('g1', (r) => editsElement(batch('n_inner'), r))).toBeNull();
  });

  it('passes an element on to the first still waiting when its editor moves away, and tells everyone still waiting', () => {
    const locks = new ElementLocks(holderOf);
    locks.select('g1', 'c_one_0001', A);
    locks.select('g2', 'c_two_0001', A);
    locks.select(HOST_EDITOR, 'c_host_001', A);
    const moved = locks.select('g1', 'c_one_0002', B);
    expect(moved.view).toMatchObject({ ref: B, own: true });
    // Bea came first: she edits it now, at a new version, and the host waits for her.
    expect(moved.moved).toEqual([{ editor: 'g2' }, { editor: HOST_EDITOR }]);
    expect(locks.view('g2')).toMatchObject({ own: true, holder: null });
    expect(locks.view(HOST_EDITOR)).toMatchObject({ own: false, holder: { kind: 'guest', guestId: 'g2', displayName: 'Bea' } });
    expect(locks.view('g2')!.version).toBeGreaterThan(1);
  });

  it('lets a waiting editor go without anyone else hearing of it, and nothing selected lets go of everything', () => {
    const locks = new ElementLocks(holderOf);
    locks.select('g1', 'c_one_0001', A);
    locks.select('g2', 'c_two_0001', A);
    expect(locks.select('g2', 'c_two_0002', null)).toEqual({
      view: { claimId: 'c_two_0002', ref: null, own: false, holder: null, version: 0 },
      moved: []
    });
    // Ann lets go too: nobody is left waiting, so the element is nobody's, and the next to select it edits it.
    expect(locks.select('g1', 'c_one_0002', null).moved).toEqual([]);
    expect(locks.select(HOST_EDITOR, 'c_host_001', A).view.own).toBe(true);
  });

  it('keeps an editor’s place when it selects the same element again, under its new claim', () => {
    const locks = new ElementLocks(holderOf);
    locks.select('g1', 'c_one_0001', A);
    locks.select('g2', 'c_two_0001', A);
    expect(locks.select('g1', 'c_one_0002', A)).toEqual({
      view: { claimId: 'c_one_0002', ref: A, own: true, holder: null, version: 1 },
      moved: []
    });
    // Nor does one waiting lose its turn.
    locks.select('g3', 'c_three_01', A);
    locks.select('g2', 'c_two_0002', A);
    expect(locks.select('g1', 'c_one_0003', null).moved[0]).toEqual({ editor: 'g2' });
  });

  it('takes a placement’s parts, items and design for the placement, which is where they are written, and a header element for the same one on every page', () => {
    const locks = new ElementLocks(holderOf);
    const placement = ref('n_hero');
    locks.select('g1', 'c_one_0001', { ...placement, partId: 'title' });
    expect(locks.select('g2', 'c_two_0001', placement).view).toMatchObject({ own: false, holder: { guestId: 'g1' } });
    expect(locks.select('g3', 'c_three_01', { ...placement, partId: 'description', itemPath: ['i1'] }).view.own).toBe(false);
    expect(locks.select(HOST_EDITOR, 'c_host_001', ref('n_inner', { instancePath: ['n_hero'] })).view.own).toBe(false);
    // Its neighbour, and a node of the same ID in another page, are their own.
    expect(locks.select('g2', 'c_two_0002', ref('n_hero_2')).view.own).toBe(true);
    expect(locks.select('g3', 'c_three_02', ref('n_hero', { owner: { kind: 'page', id: 'pg_about' } })).view.own).toBe(true);
    const header = { owner: { kind: 'shell' as const, id: 'header' }, instancePath: [], nodeId: 'n_logo' };
    const fresh = new ElementLocks(holderOf);
    fresh.select('g1', 'c_one_0001', header);
    expect(fresh.select('g2', 'c_two_0001', { ...header, instancePath: [] }).view.own).toBe(false);
    // IDs holding what a separator would: never the same key.
    expect(lockKey(ref('a|b'))).not.toBe(lockKey({ ...ref('b'), instancePath: ['a'] }));
  });
});

describe('taking over', () => {
  it('moves an element to the editor taking it over, and tells the one it was taken from, who waits for it first', () => {
    const locks = new ElementLocks(holderOf);
    locks.select('g1', 'c_one_0001', A);
    locks.select('g2', 'c_two_0001', A);
    locks.select(HOST_EDITOR, 'c_host_001', A);
    const taken = locks.take(HOST_EDITOR, 'c_host_001', 1);
    expect(taken.view).toMatchObject({ claimId: 'c_host_001', own: true, holder: null });
    expect(taken.moved).toEqual([{ editor: 'g1', takenBy: HOST_EDITOR }, { editor: 'g2' }]);
    expect(locks.view('g1')).toMatchObject({ own: false, holder: { kind: 'host' }, version: taken.view.version });
    // The host moves away: Ann, taken over from, is first in line again.
    expect(locks.select(HOST_EDITOR, 'c_host_002', null).moved[0]).toEqual({ editor: 'g1' });
    expect(locks.view('g1')!.own).toBe(true);
  });

  it('takes nothing over for a version that has moved on, a claim replaced, or an editor already editing it', () => {
    const locks = new ElementLocks(holderOf);
    locks.select('g1', 'c_one_0001', A);
    locks.select('g2', 'c_two_0001', A);
    locks.select('g3', 'c_three_01', A);
    // Two take it over from the version they were both shown: only the first does.
    const first = locks.take('g2', 'c_two_0001', 1);
    expect(first.view.own).toBe(true);
    const second = locks.take('g3', 'c_three_01', 1);
    expect(second.moved).toEqual([]);
    expect(second.view).toMatchObject({
      own: false,
      holder: { kind: 'guest', guestId: 'g2', displayName: 'Bea' },
      version: first.view.version
    });
    // An earlier claim's take changes nothing, and answers with the claim as it is.
    locks.select('g3', 'c_three_02', B);
    expect(locks.take('g3', 'c_three_01', first.view.version)).toEqual({ view: locks.view('g3'), moved: [] });
    expect(locks.take('g2', 'c_two_0001', first.view.version).moved).toEqual([]);
    // An editor with no claim is answered as claiming nothing.
    expect(locks.take('g9', 'c_nine_001', 1).view).toEqual({ claimId: 'c_nine_001', ref: null, own: false, holder: null, version: 0 });
  });
});

describe('letting go', () => {
  it('passes an element on once, to the first left, when its editor and the next in line go together', () => {
    const locks = new ElementLocks(holderOf);
    locks.select('g1', 'c_one_0001', A);
    locks.select('g2', 'c_two_0001', A);
    locks.select('g3', 'c_three_01', A);
    locks.select(HOST_EDITOR, 'c_host_001', A);
    const moved = locks.release(['g1', 'g2']);
    expect(moved).toEqual([{ editor: 'g3' }, { editor: HOST_EDITOR }]);
    expect(locks.view('g3')!.own).toBe(true);
    expect(locks.view('g1')).toBeNull();
    expect(locks.editors().sort()).toEqual([HOST_EDITOR, 'g3'].sort());
    expect(locks.release(['g1'])).toEqual([]);
  });

  it('forgets every collaborator’s claim when the host loses the room, and the host goes on editing what it was, or gets it', () => {
    const locks = new ElementLocks(holderOf);
    locks.select('g1', 'c_one_0001', A);
    locks.select(HOST_EDITOR, 'c_host_001', A);
    locks.select('g2', 'c_two_0001', B);
    expect(locks.releaseAllBut(HOST_EDITOR)).toEqual([{ editor: HOST_EDITOR }]);
    expect(locks.view(HOST_EDITOR)).toMatchObject({ own: true, ref: A });
    expect(locks.editors()).toEqual([HOST_EDITOR]);
    expect(locks.select('g2', 'c_two_0002', B).view.own).toBe(true);
  });
});

describe('what is claimed', () => {
  it('claims a page’s element or the shared header’s, never a component’s design or a layout, and lets go of the last', () => {
    const locks = new ElementLocks(holderOf);
    const shell = { owner: { kind: 'shell' as const, id: 'header' }, instancePath: [], nodeId: 'n_a' };
    expect(locks.select('g1', 'c_one_0001', shell).view).toMatchObject({ own: true, version: 1 });
    // The same node ID in another page is another element.
    expect(locks.select('g2', 'c_two_0001', ref('n_a', { owner: { kind: 'page', id: 'pg_about' } })).view).toMatchObject({ own: true });
    expect(locks.select('g3', 'c_cy_00001', ref('n_a', { owner: { kind: 'page', id: 'pg_other' } })).view).toMatchObject({ own: true });
    const design = { owner: { kind: 'component' as const, id: 'proj.card-ab12c' }, instancePath: [], nodeId: 'root' };
    expect(locks.select('g1', 'c_one_0002', design).view).toEqual({
      claimId: 'c_one_0002',
      ref: null,
      own: false,
      holder: null,
      version: 0
    });
    // The shared header Ann let go of is anyone's: Bea, selecting it, edits it.
    expect(locks.select('g2', 'c_two_0002', shell).view).toMatchObject({ own: true });
    expect(locks.select('g1', 'c_one_0003', { ...design, owner: { kind: 'template' as never, id: 'col_posts' } }).view.ref).toBeNull();
  });

  it('takes over only at the version it was shown, and only for the claim made last', () => {
    const locks = new ElementLocks(holderOf);
    locks.select('g1', 'c_one_0001', A);
    const seen = locks.select('g2', 'c_two_0001', A).view.version;
    locks.select('g3', 'c_cy_00001', A);
    // Cy takes it first: Bea's take at the version she saw is about an owner gone.
    expect(locks.take('g3', 'c_cy_00001', seen).view).toMatchObject({ own: true });
    expect(locks.take('g2', 'c_two_0001', seen).view).toMatchObject({ own: false, holder: { guestId: 'g3' } });
    // A claim Bea has replaced (selecting A again) takes nothing, at the right version or not.
    const now = locks.view('g2')!.version;
    locks.select('g2', 'c_two_0002', A);
    expect(locks.take('g2', 'c_two_0001', now).view).toMatchObject({ claimId: 'c_two_0002', own: false });
    expect(locks.take('g2', 'c_two_0002', now).view).toMatchObject({ claimId: 'c_two_0002', own: true });
  });
});

describe('the edits a waiting collaborator may not make', () => {
  const batch = (...operations: unknown[]) => ({ operations });
  it('names the element’s node in its owner, or the placement for a part of one', () => {
    expect(editsElement(batch({ type: 'node.setProps', owner: A.owner, nodeId: 'n_a', props: {} }), A)).toBe(true);
    expect(editsElement(batch({ type: 'node.setProps', owner: A.owner, nodeId: 'n_b', props: {} }), A)).toBe(false);
    expect(editsElement(batch({ type: 'node.setProps', owner: { kind: 'shell', id: 'pg_home' }, nodeId: 'n_a' }), A)).toBe(false);
    expect(editsElement(batch({ type: 'node.setProps', owner: { kind: 'page', id: 'pg_about' }, nodeId: 'n_a' }), A)).toBe(false);
    const part = ref('n_title', { instancePath: ['n_hero'], partId: 'title' });
    expect(editsElement(batch({ type: 'node.setStyle', owner: A.owner, nodeId: 'n_hero', partId: 'title' }), part)).toBe(true);
    // Another named part of the same placement is written to the same placement, as is the placement's own props.
    expect(editsElement(batch({ type: 'node.setStyle', owner: A.owner, nodeId: 'n_hero', partId: 'description' }), part)).toBe(true);
    expect(editsElement(batch({ type: 'instance.setProp', owner: A.owner, nodeId: 'n_hero', prop: 'heading', value: 'Hi' }), part)).toBe(
      true
    );
    expect(editsElement(batch({ type: 'node.wrap', owner: A.owner, nodeIds: ['n_x', 'n_a'], primitive: 'stack' }), A)).toBe(true);
    // A copy or a duplicate leaves it as it was.
    expect(editsElement(batch({ type: 'node.duplicate', owner: A.owner, nodeId: 'n_a', newNodeId: 'n_c' }), A)).toBe(false);
    expect(editsElement(batch({ type: 'node.copy', owner: A.owner, nodeId: 'n_a', toOwner: B.owner, parentId: null }), A)).toBe(false);
    expect(editsElement(batch({ type: 'page.update', pageId: 'pg_home', patch: {} }), A)).toBe(false);
    expect(editsElement(null, A)).toBe(false);
    expect(editsElement(batch(null, 'x'), A)).toBe(false);
  });
});

describe('the contract', () => {
  it('reads claims, views and changes, and refuses what is not one', () => {
    expect(LOCK_COMMAND_SCHEMA.safeParse({ kind: 'select', claimId: 'c_abcdefgh', ref: A }).success).toBe(true);
    expect(LOCK_COMMAND_SCHEMA.safeParse({ kind: 'select', claimId: 'c_abcdefgh', ref: null }).success).toBe(true);
    expect(LOCK_COMMAND_SCHEMA.safeParse({ kind: 'take', claimId: 'c_abcdefgh', version: 3 }).success).toBe(true);
    for (const bad of [
      { kind: 'select', claimId: 'short', ref: A },
      { kind: 'select', claimId: 'c_abcdefgh', ref: { ...A, extra: 1 } },
      { kind: 'take', claimId: 'c_abcdefgh', version: 0 },
      { kind: 'take', claimId: 'c_abcdefgh', version: 1.5 },
      { kind: 'select', claimId: 'c_abcdefgh', ref: A, extra: true },
      { kind: 'drop', claimId: 'c_abcdefgh' }
    ])
      expect(LOCK_COMMAND_SCHEMA.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    const view = { claimId: 'c_abcdefgh', ref: A, own: false, holder: { kind: 'guest', guestId: 'g1', displayName: 'Ann' }, version: 2 };
    expect(readLockView(view)).toEqual(view);
    // A claim on an element is someone's; one on nothing is nobody's.
    expect(readLockView({ ...view, holder: null })).toBeNull();
    expect(readLockView({ ...view, own: true })).toBeNull();
    expect(readLockView({ ...view, ref: null, holder: null, version: 0 })).toEqual({ ...view, ref: null, holder: null, version: 0 });
    expect(readLockView({ ...view, holder: { kind: 'guest', guestId: 'g1', displayName: ' Ann ' } })).toBeNull();
    expect(readLockChanged({ view, takenBy: { kind: 'host' } })).toEqual({ view, takenBy: { kind: 'host' } });
    expect(readLockChanged({ view, takenBy: { kind: 'nobody' } })).toBeNull();
    expect(LOCK_CHANGED_SCHEMA.safeParse({ view }).success).toBe(true);
    // The host is never taken for a guest: no guest ID holds its mark.
    expect(GUEST_ID_RE.test(HOST_EDITOR)).toBe(false);
  });
});
