/**
 * Who is offered the way from a section that shows a collection to Content (#3018), and what: the author of this
 * computer's project has Open and Add, a project open read-only too (as Content's New is), and Content mode keeps both;
 * a collection synced from a source is viewed, never added to; a live session's collaborator and copy editor have the
 * ways, a guest whose editing is held has no Add, and a viewer, who has no Content, has none. Words a card or row shows
 * for one entry are never typed over on the canvas, whoever looks; the page's own words still are. The canvas menu puts
 * a card's Edit ‹entry› after Edit text.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElementRef, OwnerRef, ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';

vi.stubGlobal('window', { builder: { project: { saveLocalState: async () => undefined }, platform: 'darwin' } });

const load = (path: string) => import(/* @vite-ignore */ path);
type Offer = (s: unknown) => boolean;
let jumps: { contentJumpsOffered: Offer; entryAddOffered: (s: unknown, c: unknown) => boolean };
let actions: { canInlineEdit: (ref: ElementRef) => boolean };
type Item = { label?: string; heading?: string; separator?: boolean };
let menus: { elementMenu: (offer: { ai: boolean; structure: boolean }, parts: Record<string, Item | Item[] | undefined>) => Item[] };
let store: { getState: () => unknown; setState: (p: Record<string, unknown>) => void };

let state: ProjectState = createStarterState('business', 'Coast Realty', false);
const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
const run = (op: Record<string, unknown>) => {
  const r = applyOperations(state, [op as EditOperation]);
  state = r.state;
  return r.results[0]?.nodeId as string;
};
run({ type: 'collection.create', collectionId: 'team', name: 'Team', kind: 'structured', singularName: 'Team member', route: '/team/', fields: {} });
run({ type: 'entry.create', collectionId: 'team', entryId: 'en_ines', title: 'Ines Park', draft: false });
// A loop over Team whose row shows each entry's title, beside a heading of the page's own.
const box = run({ type: 'node.insert', owner, parentId: null, primitive: 'container' });
const loop = run({ type: 'node.insert', owner, parentId: box, primitive: 'repeat', query: { collectionId: 'team' } });
const title = run({ type: 'node.insert', owner, parentId: loop, primitive: 'paragraph', text: 'x' });
run({ type: 'node.setBinding', owner, nodeId: title, field: 'text', binding: { $item: 'title' } });
const own = run({ type: 'node.insert', owner, parentId: box, primitive: 'heading', text: 'Meet the team' });
const row: ElementRef = { owner, instancePath: [], nodeId: title, itemPath: ['en_ines'] };
const heading: ElementRef = { owner, instancePath: [], nodeId: own };

type Role = 'viewer' | 'copy-editor' | 'collaborator';
const COPY_ONLY = (paused: boolean) => ({ reason: 'Copy only', canUnlock: false, copyOnly: { props: {}, paused } });

/** The editor showing `project`, as this computer's own or to a live session's guest holding `role`. */
function shown(role: Role | null, { readOnly = null as unknown, project = state } = {}) {
  const remote = role ? { phase: 'admitted', joinId: 'join-1', role, projectName: 'Acme', participants: [] } : { phase: 'idle', ended: null };
  store.setState({ remote, snapshot: { state: project, revision: 1, workspaceKey: role ? 'remote:join-1' : 'w1', readOnly } as unknown as ProjectSnapshot });
  return store.getState();
}

beforeEach(async () => {
  vi.resetModules();
  jumps = await load('../../src/renderer/src/lib/collection-jumps');
  actions = await load('../../src/renderer/src/lib/actions');
  menus = await load('../../src/renderer/src/lib/element-menu');
  store = await load('../../src/renderer/src/store');
});

describe('the way from a section to Content, by who looks', () => {
  const synced = () => ({ ...state, collections: { ...state.collections, team: { ...state.collections.team, settings: { ...state.collections.team.settings, sourceId: 'src_people' } } } });
  const contentMode = () => ({ ...state, manifest: { ...state.manifest, editingMode: 'content' } }) as ProjectState;

  it.each([
    ['this computer’s project', null, {}, [true, true]],
    ['this computer’s project, open read-only', null, { readOnly: { reason: 'Read-only', canUnlock: true } }, [true, true]],
    ['a collaborator', 'collaborator', {}, [true, true]],
    ['a copy editor', 'copy-editor', { readOnly: COPY_ONLY(false) }, [true, true]],
    ['a copy editor whose editing is paused', 'copy-editor', { readOnly: COPY_ONLY(true) }, [true, false]],
    ['a viewer', 'viewer', { readOnly: { reason: 'Viewing', canUnlock: false } }, [false, false]]
  ] as const)('%s: jumps %s', (_, role, opts, [offered, add]) => {
    const s = shown(role, opts);
    expect([jumps.contentJumpsOffered(s), jumps.entryAddOffered(s, state.collections.team)]).toEqual([offered, add]);
  });

  it('views a synced collection, adding nothing to it, and offers nothing for a collection that is gone', () => {
    const s = shown(null, { project: synced() });
    expect(jumps.contentJumpsOffered(s)).toBe(true);
    expect(jumps.entryAddOffered(s, synced().collections.team)).toBe(false);
    expect(jumps.entryAddOffered(s, undefined)).toBe(false);
  });

  it('keeps both in Content mode, which protects only the design', () => {
    const s = shown(null, { project: contentMode() });
    expect([jumps.contentJumpsOffered(s), jumps.entryAddOffered(s, contentMode().collections.team)]).toEqual([true, true]);
  });
});

describe('words shown for one entry, double-clicked on the canvas', () => {
  it.each([
    ['this computer’s project', null, {}],
    ['a collaborator', 'collaborator', {}]
  ] as const)('%s: an entry’s title in a loop’s row is not typed over; the page’s own heading is', (_, role, opts) => {
    shown(role, opts);
    expect(actions.canInlineEdit(row)).toBe(false);
    expect(actions.canInlineEdit(heading)).toBe(true);
  });

  it('nor in Content mode', () => {
    shown(null, { project: { ...state, manifest: { ...state.manifest, editingMode: 'content' } } as ProjectState });
    expect(actions.canInlineEdit(row)).toBe(false);
    expect(actions.canInlineEdit(heading)).toBe(true);
  });
});

describe('the canvas menu', () => {
  it('puts a card’s Edit entry after Edit text, before the way to its section', () => {
    const item = (label: string) => ({ label, onSelect: () => undefined });
    const parts = { heading: { heading: 'Card' }, editText: [item('Edit text')], selectParent: [item('Select Team')], inspect: item('Inspect'), ask: item('Edit with AI…'), style: [], structure: [], lock: [] };
    const labels = (entry?: Item[]) => menus.elementMenu({ ai: false, structure: false }, { ...parts, entry }).map((m) => m.label ?? m.heading ?? '-');
    expect(labels([item('Edit Hannah Wells')])).toEqual(['Card', 'Edit text', 'Edit Hannah Wells', 'Select Team', 'Inspect']);
    expect(labels()).toEqual(['Card', 'Edit text', 'Select Team', 'Inspect']);
  });
});
