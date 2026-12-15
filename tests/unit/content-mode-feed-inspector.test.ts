/**
 * A post feed's Inspector in Content mode (#6525): which entries it shows is part of the design there, so nothing that
 * would change that is offered. An empty list says that unlocking design editing is what changes it, and a pinned draft
 * can be opened and published again.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ListProp, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { entryQuery } from '@shared/entry-feed';
import { scheduledMoment } from '@shared/dates';
import { contentModeRefusal } from '@pipeline/content-mode';
import { getTree } from '@engine/tree';

interface StoreModule {
  getState(): unknown;
  setState(patch: Record<string, unknown>): void;
  StoreViewContext: import('react').Context<unknown>;
  useStore: { subscribe: (listener: () => void) => () => void };
}
let store: StoreModule;
let editors: { FeedQueryField: unknown };
let lists: { ComputedList: unknown };
let entryFields: { EntryFieldsSection: unknown };

beforeAll(async () => {
  // The Inspector's sections remember whether each was left open.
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
  entryFields = await load('../../src/renderer/src/panels/EntryFields');
});

const LATER = '2999-03-03T09:00:00+00:00';
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const post = (entryId: string, title: string, draft = false): EditOperation =>
  ({
    type: 'entry.create',
    collectionId: 'posts',
    entryId,
    title,
    publishedAt: '2026-04-01',
    draft,
    body: [`${title}.`]
  }) as EditOperation;

/** A blog with a published post and a draft, and a Featured post on Home placed with `props`, in Content mode or not. */
function placed(props: Record<string, unknown>, mode: 'content' | 'full') {
  let s = run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' } as EditOperation,
    post('en_kiln', 'New kiln'),
    post('en_plans', 'Secret plans', true),
    post('en_later', 'Spring show'),
    { type: 'entry.update', collectionId: 'posts', entryId: 'en_later', publishAt: LATER } as EditOperation
  );
  // A category and a tag to choose between: a picker with nothing but its default is unavailable either way.
  const { settings } = s.collections!.posts;
  for (const taxonomy of ['categories', 'tags'] as const) settings.taxonomies[taxonomy].terms.news = { label: 'News' };
  const home = s.site.homePageId;
  const r = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: home }, componentId: 'blog.featured', props }]);
  s = { ...r.state, manifest: { ...r.state.manifest, editingMode: mode === 'content' ? mode : undefined } };
  const nodeId = r.results[0].nodeId as string;
  const node = s.pages[home].nodes[nodeId] as InstanceNode;
  const def = s.components[node.definitionId];
  const [name, schema] = Object.entries(def.properties).find(([, p]) => p.type === 'list' && p.feed === 'entries')!;
  return { s, home, nodeId, def, node, name, schema: schema as ListProp };
}

/** Rendered as the store is now: the server renderer reads a store's initial state otherwise. */
function render(element: ReactElement, state: ProjectState, workspaceKey = '/Users/ana/Sites/handoff#1') {
  store.setState({ snapshot: { state, workspaceKey, revision: 1 } });
  return renderToStaticMarkup(
    createElement(
      store.StoreViewContext.Provider,
      { value: { getState: store.getState, getInitialState: store.getState, subscribe: store.useStore.subscribe } },
      element
    )
  );
}

const list = (props: Record<string, unknown>, mode: 'content' | 'full', workspaceKey?: string) => {
  const { s, home, nodeId, name, schema } = placed(props, mode);
  return render(
    createElement(lists.ComputedList as never, {
      name,
      schema,
      state: s,
      place: { ref: { owner: { kind: 'page', id: home }, instancePath: [], nodeId } },
      setProps: () => undefined
    }),
    s,
    workspaceKey
  );
};

const picker = (prop: string, props: Record<string, unknown>, mode: 'content' | 'full') => {
  const { s, def, node } = placed(props, mode);
  return render(
    createElement(editors.FeedQueryField as never, {
      prop,
      label: prop,
      value: node.props[prop] ?? '',
      query: entryQuery(def.properties, node.props as Record<string, unknown>),
      state: s,
      onChange: () => undefined
    }),
    s
  );
};

const buttons = (html: string) => [...html.matchAll(/<button type="button" class="btn btn-sm">([^<]*)<\/button>/g)].map((m) => m[1]);

describe('a post feed in Content mode', () => {
  it('refuses both ways of changing a pin', () => {
    const { s, home, nodeId } = placed({ entry: 'en_plans' }, 'content');
    for (const value of ['', 'en_kiln'])
      expect(
        contentModeRefusal(s, [{ type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId, prop: 'entry', value }])
      ).toBeTruthy();
  });

  it('offers to open a pinned draft, never to change the pin, and says what would', () => {
    const html = list({ entry: 'en_plans' }, 'content');
    expect(html).toContain('“Secret plans”, is a draft.');
    expect(html).toContain('Unlock design editing to change the pinned entry.');
    expect(html).not.toContain('Choose another');
    expect(buttons(html)).toEqual(['Open in Content']);
  });

  it('says when a scheduled pin is due, in the list and the picker, without calling it a draft', () => {
    const due = scheduledMoment(LATER, 'en');
    const said = `is scheduled for ${due}. The first publish after that includes it.`;
    const full = list({ entry: 'en_later' }, 'full');
    expect(full).toContain(`“Spring show”, ${said}`);
    expect(full).toContain('To fill the section sooner, choose another under Pinned entry, or use the automatic choice.');
    expect(full).not.toContain('draft. Publish');
    expect(buttons(full)).toEqual(['Use automatic']);
    const locked = list({ entry: 'en_later' }, 'content');
    expect(locked).toContain(`“Spring show”, ${said}`);
    expect(buttons(locked)).toEqual(['Open in Content']);
    const choice = picker('entry', { entry: 'en_later' }, 'full');
    expect(choice).toContain('“Spring show” (scheduled)');
    expect(choice).not.toContain('(draft)');
    expect(choice).toContain(`Scheduled for ${due}. The first publish after that includes it.`);
  });

  it('promises the other entries’ pages a scheduled pin on its own page, only once it is due', () => {
    const { s, def, node } = placed({ entry: 'en_later' }, 'full');
    store.setState({ templateMode: { entryId: 'en_later' } });
    const own = render(
      createElement(editors.FeedQueryField as never, {
        prop: 'entry',
        label: 'entry',
        value: 'en_later',
        query: entryQuery(def.properties, node.props as Record<string, unknown>),
        layout: { collectionId: 'posts', nodeId: node.id, properties: def.properties },
        state: s,
        onChange: () => undefined
      }),
      s
    );
    store.setState({ templateMode: null });
    expect(own).toContain('“Spring show” (scheduled)');
    expect(own).toContain(`from the first publish after ${scheduledMoment(LATER, 'en')}.`);
    // With no other entry on the website, there is no other page to promise.
    const alone = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_kiln', draft: true } as EditOperation);
    const lonely = render(
      createElement(editors.FeedQueryField as never, {
        prop: 'entry',
        label: 'entry',
        value: 'en_later',
        query: entryQuery(def.properties, node.props as Record<string, unknown>),
        layout: { collectionId: 'posts', nodeId: node.id, properties: def.properties },
        state: alone,
        onChange: () => undefined
      }),
      alone
    );
    expect(lonely).toContain('no other entry will have a page to show it on by then');
  });

  it('offers nothing for a pin that no longer exists', () => {
    const html = list({ entry: 'en_gone' }, 'content');
    expect(html).toContain('The pinned entry no longer exists.');
    expect(html).toContain('Unlock design editing to change the pinned entry.');
    expect(buttons(html)).toEqual([]);
  });

  it('keeps the automatic choice on offer where the design is not locked, a live guest’s editor included', () => {
    for (const html of [list({ entry: 'en_plans' }, 'full'), list({ entry: 'en_plans' }, 'content', 'remote:join-1')]) {
      expect(buttons(html)).toEqual(['Use automatic']);
      expect(html).not.toContain('Unlock design editing');
    }
  });

  it('offers no change of filter or collection either', () => {
    const category = list({ category: 'gone' }, 'content');
    expect(category).toContain('Unlock design editing to change');
    expect(buttons(category)).not.toContain('Show every category');
    const collection = list({ collection: 'gone' }, 'content');
    expect(collection).toContain('Unlock design editing to choose a collection.');
    expect(buttons(collection)).toEqual([]);
  });

  it('leaves out the choice of what each entry shows, a second way to the same settings', () => {
    const section = (mode: 'content' | 'full') => {
      const { s } = placed({}, mode);
      const r = applyOperations({ ...s, manifest: { ...s.manifest, editingMode: undefined } }, [
        { type: 'node.insert', owner: { kind: 'template', id: 'posts' }, componentId: 'blog.featured' }
      ]);
      const state = { ...r.state, manifest: s.manifest };
      const node = getTree(state, { kind: 'template', id: 'posts' }).nodes[r.results[0].nodeId as string];
      return render(
        createElement(entryFields.EntryFieldsSection as never, { state, owner: { kind: 'template', id: 'posts' }, node }),
        state
      );
    };
    expect(section('full')).toContain('data-testid="entry-field-entry"');
    expect(section('content')).toBe('');
  });

  it('draws every picker unavailable, saying why', () => {
    for (const prop of ['collection', 'category', 'tag', 'entry']) {
      const locked = picker(prop, { entry: 'en_plans' }, 'content');
      expect(locked).toMatch(/<select[^>]* disabled=""/);
      expect(locked).toContain('Unlock design editing to change');
    }
    expect(picker('entry', { entry: 'en_plans' }, 'full')).not.toMatch(/<select[^>]* disabled=""/);
  });
});

describe('a post feed that leaves out one entry by its link (#6717)', () => {
  /** The Featured post, declaring the choice as Octavo's Posts does, set to leave out the one published post. */
  const leaving = (mode: 'content' | 'full', required = false) => {
    const { s: placedState, home, nodeId, def, name, schema } = placed({}, mode);
    const s = structuredClone(placedState);
    s.components[def.id] = {
      ...def,
      properties: {
        ...def.properties,
        leaveOut: { type: 'link', label: 'Leave out this entry', default: { type: 'none', target: '' }, ...(required ? { required } : {}) }
      }
    };
    (s.pages[home].nodes[nodeId] as InstanceNode).props.leaveOut = { type: 'entry', target: 'en_kiln' };
    return render(
      createElement(lists.ComputedList as never, {
        name,
        schema,
        state: s,
        place: { ref: { owner: { kind: 'page', id: home }, instancePath: [], nodeId } },
        setProps: () => undefined
      }),
      s
    );
  };

  it('says the one entry it could show is the one it leaves out, and offers to show it', () => {
    const html = leaving('full');
    expect(html).toContain('The only entry it could show, “New kiln”, is the one it leaves out.');
    expect(buttons(html)).toEqual(['Show it here too']);
  });

  it('never offers to clear one it must leave out', () => {
    const html = leaving('full', true);
    expect(html).toContain('Choose another entry for it to leave out, or publish another entry.');
    expect(buttons(html)).toEqual([]);
  });

  it('only says what would show it in Content mode', () => {
    const html = leaving('content');
    expect(html).toContain('Unlock design editing to show it here too.');
    expect(buttons(html)).toEqual([]);
  });
});
