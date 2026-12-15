/**
 * Who is offered the way from a section that shows a collection to Content (#3018), and what: the author of this
 * computer's project has Open and Add, a project open read-only too (as Content's New is), and Content mode keeps both;
 * a collection synced from a source is viewed, never added to; a live session's collaborator and copy editor have the
 * ways, a guest whose editing is held has no Add, and a viewer, who has no Content, has none. Words a card or row shows
 * for one entry are never typed over on the canvas, whoever looks; the page's own words still are. The canvas menu puts
 * a card's Edit ‹entry› after Edit text.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentDefinition, ElementRef, OwnerRef, ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

vi.stubGlobal('window', { builder: { project: { saveLocalState: async () => undefined }, platform: 'darwin' } });

const load = (path: string) => import(/* @vite-ignore */ path);
type Offer = (s: unknown) => boolean;
let jumps: {
  contentJumpsOffered: Offer;
  entryAddOffered: (s: unknown, c: unknown) => boolean;
  jumpOrigin: (s: unknown, from: { section: ElementRef }) => unknown;
  backLabel: (s: unknown) => string | null;
};
let actions: { canInlineEdit: (ref: ElementRef) => boolean };
type Item = { label?: string; heading?: string; separator?: boolean };
let menus: { elementMenu: (offer: { ai: boolean; structure: boolean }, parts: Record<string, Item | Item[] | undefined>) => Item[] };
let store: { getState: () => unknown; setState: (p: Record<string, unknown>) => void };
let newEntry: { newEntryAsk: (s: unknown, collectionId: string, at: 'sidebar' | 'list') => unknown };

let state: ProjectState = createStarterState('business', 'Coast Realty', false);
const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
const run = (op: Record<string, unknown>) => {
  const r = applyOperations(state, [op as EditOperation]);
  state = r.state;
  return r.results[0]?.nodeId as string;
};
run({
  type: 'collection.create',
  collectionId: 'team',
  name: 'Team',
  kind: 'structured',
  singularName: 'Team member',
  route: '/team/',
  fields: {}
});
run({ type: 'entry.create', collectionId: 'team', entryId: 'en_ines', title: 'Ines Park', draft: false });
// A loop over Team whose row shows each entry's title, beside a heading of the page's own.
const box = run({ type: 'node.insert', owner, parentId: null, primitive: 'container' });
const loop = run({ type: 'node.insert', owner, parentId: box, primitive: 'repeat', query: { collectionId: 'team' } });
const title = run({ type: 'node.insert', owner, parentId: loop, primitive: 'paragraph', text: 'x' });
run({ type: 'node.setBinding', owner, nodeId: title, field: 'text', binding: { $item: 'title' } });
const own = run({ type: 'node.insert', owner, parentId: box, primitive: 'heading', text: 'Meet the team' });
const row: ElementRef = { owner, instancePath: [], nodeId: title, itemPath: ['en_ines'] };
const heading: ElementRef = { owner, instancePath: [], nodeId: own };
// A design whose cards show its People list's names, placed twice: once showing its own people, once Team's.
const cards = {
  id: 'people.cards',
  name: 'People cards',
  kind: 'managed',
  owner: 'project',
  properties: {
    people: {
      type: 'list',
      label: 'People',
      itemLabel: 'Person',
      titleField: 'name',
      fields: { name: { type: 'string', label: 'Name', default: '' } },
      default: [{ id: 'p1', name: 'Someone' }]
    }
  },
  parts: { root: { nodeId: 'root', label: 'Section' }, name: { nodeId: 'name', label: 'Name' } },
  tree: {
    rootIds: ['root'],
    nodes: {
      root: { id: 'root', kind: 'element', tag: 'section', children: ['each'], styles: {} },
      each: { id: 'each', kind: 'repeat', list: { $prop: 'people' }, children: ['name'] },
      name: { id: 'name', kind: 'text', tag: 'h3', text: { $item: 'name' }, styles: {} }
    }
  }
} as unknown as ComponentDefinition;
state = { ...state, components: { ...state.components, [cards.id]: cards } };
const ownCards = run({ type: 'node.insert', owner, parentId: null, definitionId: cards.id });
const teamCards = run({ type: 'node.insert', owner, parentId: null, definitionId: cards.id });
run({
  type: 'instance.setListSource',
  owner,
  nodeId: teamCards,
  prop: 'people',
  source: { query: { collectionId: 'team' }, fields: { name: 'title' } }
});
const ownName: ElementRef = { owner, instancePath: [ownCards], nodeId: 'name', partId: 'name', itemPath: ['p1'] };
const inesName: ElementRef = { owner, instancePath: [teamCards], nodeId: 'name', partId: 'name', itemPath: ['en_ines'] };

type Role = 'viewer' | 'copy-editor' | 'collaborator';
const COPY_ONLY = (paused: boolean) => ({ reason: 'Copy only', canUnlock: false, copyOnly: { props: {}, paused } });

/** The editor showing `project`, as this computer's own or to a live session's guest holding `role`. */
function shown(role: Role | null, { readOnly = null as unknown, project = state } = {}) {
  const remote = role
    ? { phase: 'admitted', joinId: 'join-1', role, projectName: 'Acme', participants: [] }
    : { phase: 'idle', ended: null };
  store.setState({
    remote,
    snapshot: { state: project, revision: 1, workspaceKey: role ? 'remote:join-1' : 'w1', readOnly } as unknown as ProjectSnapshot
  });
  return store.getState();
}

beforeEach(async () => {
  vi.resetModules();
  jumps = await load('../../src/renderer/src/lib/collection-jumps');
  actions = await load('../../src/renderer/src/lib/actions');
  menus = await load('../../src/renderer/src/lib/element-menu');
  store = await load('../../src/renderer/src/store');
  newEntry = await load('../../src/renderer/src/lib/new-entry');
});

describe('the way from a section to Content, by who looks', () => {
  const synced = () => ({
    ...state,
    collections: {
      ...state.collections,
      team: { ...state.collections.team, settings: { ...state.collections.team.settings, sourceId: 'src_people' } }
    }
  });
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

  it('adds nothing to a collection connected to a source before its first sync, which brings its entries in (#3187)', () => {
    const connected = { ...state, sources: { src_people: { id: 'src_people', collectionId: 'team' } } } as unknown as ProjectState;
    expect(jumps.entryAddOffered(shown(null), state.collections.team)).toBe(true);
    expect(newEntry.newEntryAsk(store.getState(), 'team', 'list')).not.toBeNull();
    const s = shown(null, { project: connected });
    expect(jumps.contentJumpsOffered(s)).toBe(true);
    expect(jumps.entryAddOffered(s, connected.collections.team)).toBe(false);
    // Nor does an Add asked before it was connected begin a form it can't send.
    expect(newEntry.newEntryAsk(s, 'team', 'list')).toBeNull();
  });

  it('keeps both in Content mode, which protects only the design', () => {
    const s = shown(null, { project: contentMode() });
    expect([jumps.contentJumpsOffered(s), jumps.entryAddOffered(s, contentMode().collections.team)]).toEqual([true, true]);
  });
});

describe('words shown for one entry, double-clicked on the canvas', () => {
  it.each([
    ['this computer’s project', null, {}],
    ['a collaborator', 'collaborator', {}],
    ['Content mode', null, { project: { ...state, manifest: { ...state.manifest, editingMode: 'content' } } as ProjectState }]
  ] as const)(
    '%s: a card’s name showing an entry is not typed over; a design’s own item’s, and the page’s heading, are',
    (_, role, opts) => {
      shown(role, opts);
      expect(actions.canInlineEdit(inesName)).toBe(false);
      expect(actions.canInlineEdit(ownName)).toBe(true);
      expect(actions.canInlineEdit(heading)).toBe(true);
      // A loop's row shows its entry's field: never typed over either.
      expect(actions.canInlineEdit(row)).toBe(false);
    }
  );
});

describe('where Back goes', () => {
  it('uses the newest saved revision of this opening even when a prior save answers last', async () => {
    const { latestOwnRevision, recordOwnRevision } = await load('../../src/renderer/src/store/sending');
    recordOwnRevision('w1', 6);
    recordOwnRevision('w1', 5);
    recordOwnRevision('w2', 8);
    expect(latestOwnRevision('w1')).toBe(6);
    expect(latestOwnRevision('w2')).toBe(8);
    expect(latestOwnRevision('w3')).toBe(0);
  });

  it('records no way back for a jump asked from a page no longer shown', () => {
    const section = { owner, instancePath: [], nodeId: box };
    store.setState({ ...(shown(null) as object), pageId: owner.id, templateMode: null, definitionMode: null, workspace: null });
    expect(jumps.jumpOrigin(store.getState(), { section })).toEqual({ opening: 'w1', view: { kind: 'page', pageId: owner.id }, section });
    const other = Object.keys(state.pages).find((id) => id !== owner.id)!;
    store.setState({ pageId: other });
    expect(jumps.jumpOrigin(store.getState(), { section })).toBeNull();
  });

  it('offers no Back to an index layout once the collection lists no index', () => {
    const indexed = applyOperations(
      applyOperations(state, [{ type: 'collection.update', collectionId: 'team', pages: { detail: true, archive: true } } as EditOperation])
        .state,
      [{ type: 'collection.update', collectionId: 'team', archiveTemplate: 'start' } as EditOperation]
    ).state;
    const contentReturn = {
      opening: 'w1',
      view: { kind: 'layout', collectionId: 'team', entryId: null, archive: true },
      section: { owner: { kind: 'archive', id: 'team' }, instancePath: [], nodeId: 'x' }
    };
    const at = (project: ProjectState) => jumps.backLabel({ contentReturn, snapshot: { workspaceKey: 'w1', state: project } });
    expect(at(indexed)).toBe('Back to the layout');
    const off = applyOperations(indexed, [
      { type: 'collection.update', collectionId: 'team', pages: { detail: true, archive: false } } as EditOperation
    ]).state;
    expect(off.collections.team.settings.archiveTemplate).toBeTruthy();
    expect(at(off)).toBeNull();
  });
});

describe('the canvas menu', () => {
  it('puts a card’s Edit entry after Edit text, before the way to its section', () => {
    const item = (label: string) => ({ label, onSelect: () => undefined });
    const parts = {
      heading: { heading: 'Card' },
      editText: [item('Edit text')],
      selectParent: [item('Select Team')],
      inspect: item('Inspect'),
      ask: item('Edit with AI…'),
      style: [],
      structure: [],
      lock: []
    };
    const labels = (entry?: Item[]) =>
      menus.elementMenu({ ai: false, structure: false }, { ...parts, entry }).map((m) => m.label ?? m.heading ?? '-');
    expect(labels([item('Edit Hannah Wells')])).toEqual(['Card', 'Edit text', 'Edit Hannah Wells', 'Select Team', 'Inspect']);
    expect(labels()).toEqual(['Card', 'Edit text', 'Select Team', 'Inspect']);
  });
});
