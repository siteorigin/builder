/**
 * A post feed whose collection has "A page for each entry" off (#6499): it needs entry pages, so ready entries can't
 * show in it. The Inspector and Project health name the missing pages and the collection, never drafts, and an empty
 * collection or one of drafts alone still says that.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ListProp, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { entryQuery } from '@shared/entry-feed';

interface StoreModule {
  getState(): unknown;
  setState(patch: Record<string, unknown>): void;
  StoreViewContext: import('react').Context<unknown>;
  useStore: { subscribe: (listener: () => void) => () => void };
}
let store: StoreModule;
let editors: { FeedQueryField: unknown };
let lists: { ComputedList: unknown };

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
  vi.stubGlobal('window', {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    builder: { platform: 'test' }
  });
  const load = (path: string) => import(/* @vite-ignore */ path);
  store = await load('../../src/renderer/src/store');
  editors = await load('../../src/renderer/src/panels/PropEditors');
  lists = await load('../../src/renderer/src/panels/prop-editors/computed-list');
});

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const entry = (collectionId: string, entryId: string, title: string, draft = false) =>
  ({ type: 'entry.create', collectionId, entryId, title, draft }) as EditOperation;
const SALTMARSH = entry('work', 'en_salt', 'Saltmarsh Press');
const DRAFT = entry('work', 'en_plans', 'Secret plans', true);

/** Journal with a post, and Selected work holding `entries`, with a Featured post on Home placed with `props`. */
function placed(entries: EditOperation[], props: Record<string, unknown> = {}, detail = false) {
  const base = run(
    createStarterState('business', 'Alex Rowan', false),
    { type: 'collection.create', collectionId: 'posts', name: 'Journal' } as EditOperation,
    entry('posts', 'en_note', 'A note'),
    {
      type: 'collection.create',
      collectionId: 'work',
      name: 'Selected work',
      route: '/work/',
      pages: { detail, archive: false }
    } as EditOperation,
    ...entries
  );
  const home = base.site.homePageId;
  const r = applyOperations(base, [
    {
      type: 'node.insert',
      owner: { kind: 'page', id: home },
      componentId: 'blog.featured',
      props: { collection: 'work', ...props }
    } as EditOperation
  ]);
  const nodeId = r.results[0].nodeId as string;
  return { s: r.state, home, nodeId, node: r.state.pages[home].nodes[nodeId] as InstanceNode };
}

function render(element: ReactElement, state: ProjectState, snapshot: Record<string, unknown> = {}) {
  store.setState({ snapshot: { state, workspaceKey: '/Users/ana/Sites/alex#1', revision: 1, ...snapshot } });
  return renderToStaticMarkup(
    createElement(
      store.StoreViewContext.Provider,
      { value: { getState: store.getState, getInitialState: store.getState, subscribe: store.useStore.subscribe } },
      element
    )
  );
}

/** The feed in the Inspector. */
function list({ s, home, nodeId, node }: ReturnType<typeof placed>, snapshot?: Record<string, unknown>) {
  const [name, schema] = Object.entries(s.components[node.definitionId].properties).find(
    ([, p]) => p.type === 'list' && p.feed === 'entries'
  )!;
  return render(
    createElement(lists.ComputedList as never, {
      name,
      schema: schema as ListProp,
      state: s,
      place: { ref: { owner: { kind: 'page', id: home }, instancePath: [], nodeId } },
      setProps: () => undefined
    }),
    s,
    snapshot
  );
}

/** Its empty state: what it says, and the button it offers. */
function empty(at: ReturnType<typeof placed>, snapshot?: Record<string, unknown>) {
  const box = /<div class="computed-empty"><p>(.*?)<\/p>(.*?)<\/div>/.exec(list(at, snapshot));
  return { text: box?.[1], buttons: [...(box?.[2] ?? '').matchAll(/<button[^>]*>([^<]*)</g)].map((m) => m[1]) };
}

const pinPicker = ({ s, node }: ReturnType<typeof placed>) =>
  render(
    createElement(editors.FeedQueryField as never, {
      prop: 'entry',
      label: 'Pinned entry',
      value: node.props.entry ?? '',
      query: entryQuery(s.components[node.definitionId].properties, node.props as Record<string, unknown>),
      state: s,
      onChange: () => undefined
    }),
    s
  );

const finding = ({ s, nodeId }: ReturnType<typeof placed>) =>
  validateState(s).find((d) => d.code === 'SECTION_EMPTY' && d.nodeId === nodeId)?.message;

const PAGES_OFF = 'The entries in Selected work have no pages of their own';

describe('a post feed of a collection whose entries have no pages', () => {
  it('names the missing pages and the collection, with both ways forward, and opens that collection', () => {
    const { text, buttons } = empty(placed([SALTMARSH, DRAFT]));
    expect(text).toContain(PAGES_OFF);
    expect(text).toContain('Turn on “A page for each entry” in the Collection settings of Selected work');
    expect(text).toContain('use a section whose list shows a collection instead');
    expect(text).not.toMatch(/published yet|draft/i);
    expect(buttons).toEqual(['Open Selected work']);
  });

  it('shows the entry once pages are on', () => {
    const html = list(placed([SALTMARSH], {}, true));
    expect(html).toContain('Saltmarsh Press');
    expect(html).not.toContain('computed-empty');
  });

  it('keeps an empty collection and one of drafts alone apart from it, and opens the same collection', () => {
    expect(empty(placed([]))).toEqual({ text: 'Selected work has no entries yet.', buttons: ['Open Selected work'] });
    expect(empty(placed([DRAFT]))).toEqual({
      text: 'Nothing in Selected work is published yet. Drafts don’t show.',
      buttons: ['Open Selected work']
    });
  });

  it('comes before a filter or a pin, none of which would fill it', () => {
    for (const props of [{ category: 'gone' }, { tag: 'gone' }, { entry: 'en_salt' }]) {
      const { text, buttons } = empty(placed([SALTMARSH], props));
      expect(text).toContain(PAGES_OFF);
      expect(buttons).toEqual(['Open Selected work']);
    }
    // A pin or filter that would keep it empty with pages is named too.
    expect(empty(placed([SALTMARSH], { category: 'gone' })).text).toContain('Selected work also has no category called “gone”.');
    expect(empty(placed([SALTMARSH], { entry: 'en_gone' })).text).toContain('The pinned entry no longer exists.');
    expect(empty(placed([SALTMARSH, DRAFT], { entry: 'en_plans' })).text).toMatch(
      /have no pages of their own.*“Secret plans”, is also a draft\.$/
    );
    // One in another collection is empty for that reason alone.
    expect(empty(placed([SALTMARSH], { entry: 'en_note' })).text).toContain('is in Journal, not Selected work.');
  });

  it('offers the settings only where they can be opened', () => {
    const at = placed([SALTMARSH]);
    const locked = { ...at, s: { ...at.s, manifest: { ...at.s.manifest, editingMode: 'content' as const } } };
    const content = empty(locked);
    expect(content.text).toContain(PAGES_OFF);
    expect(content.text).toContain('Unlock design editing to turn it on.');
    expect(content.buttons).toEqual([]);
    const readOnly = empty(at, { readOnly: true });
    expect(readOnly.text).toContain('“A page for each entry” is off in the Collection settings of Selected work.');
    expect(readOnly.text).not.toContain('Unlock');
    expect(readOnly.buttons).toEqual([]);
  });

  it('is what the pinned entry picker says too', () => {
    for (const props of [{}, { entry: 'en_salt' }]) {
      const html = pinPicker(placed([SALTMARSH], props));
      expect(html).toContain(`${PAGES_OFF}, so none can show here.`);
      expect(html).not.toMatch(/published yet|choose another/);
    }
    expect(pinPicker(placed([DRAFT]))).toContain('Nothing in Selected work is published yet.');
  });

  it('is what Project health says too', () => {
    for (const props of [{}, { entry: 'en_salt' }, { category: 'gone' }]) {
      const message = finding(placed([SALTMARSH], props));
      expect(message).toContain(PAGES_OFF);
      expect(message).toContain('turn on “A page for each entry” in Collection settings');
      expect(message).not.toMatch(/add some|pin another/);
    }
    expect(finding(placed([SALTMARSH, DRAFT], { entry: 'en_plans' }))).toContain(`“Secret plans”, is a draft. ${PAGES_OFF}`);
    expect(finding(placed([DRAFT]))).toContain('add some');
    expect(finding(placed([SALTMARSH], { entry: 'en_note' }))).toContain('is in another collection');
  });
});
