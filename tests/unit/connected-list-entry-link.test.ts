/**
 * A connected list's item link filled from Link to its page, after its collection's entry pages are turned off (#6924):
 * the connection is still valid and comes back with the pages, so the mapping still names it, says why the items show
 * unlinked and offers the collection's settings. Only a field the collection really no longer has is called missing.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ListProp, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

interface StoreModule {
  getState(): unknown;
  setState(patch: Record<string, unknown>): void;
  StoreViewContext: import('react').Context<unknown>;
  useStore: { subscribe: (listener: () => void) => () => void };
}
let store: StoreModule;
let controls: { ListSourceSwitch: unknown };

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
  controls = await load('../../src/renderer/src/panels/CollectionListControls');
});

/** Work, a collection of records, filling Home's Team grid by name and by the link to each one's page. */
function connected({ pages, link = 'entryLink', readOnly = false }: { pages: boolean; link?: string; readOnly?: boolean }) {
  let s: ProjectState = createStarterState('business', 'Coast Realty', false);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const apply = (op: EditOperation) => {
    const r = applyOperations(s, [op]);
    s = r.state;
    return r.results[0]?.nodeId as string;
  };
  apply({
    type: 'collection.create',
    collectionId: 'work',
    name: 'Work',
    kind: 'structured',
    singularName: 'Mark',
    route: '/work/',
    fields: {}
  } as EditOperation);
  apply({ type: 'entry.create', collectionId: 'work', entryId: 'en_kiln', title: 'Kiln', draft: false } as EditOperation);
  const grid = apply({ type: 'node.insert', owner, parentId: null, componentId: 'team.grid' } as EditOperation);
  apply({
    type: 'instance.setListSource',
    owner,
    nodeId: grid,
    prop: 'people',
    source: { query: { collectionId: 'work' }, fields: { name: 'title', link: 'entryLink' } }
  } as EditOperation);
  apply({ type: 'collection.update', collectionId: 'work', pages: { detail: pages, archive: false } } as EditOperation);
  // Set on the document itself: a deleted field's connection is one no operation would make.
  const node = s.pages[owner.id].nodes[grid] as InstanceNode;
  node.listSources!.people.fields.link = link;
  store.setState({ snapshot: { state: s, workspaceKey: 'w', revision: 1, readOnly: readOnly ? 'Read only' : null } });
  const schema = s.components[node.definitionId].properties.people as ListProp;
  // A second link beside the one that reads the page.
  const fields = { ...schema.fields, more: { type: 'link' as const, label: 'Second link', default: { type: 'none', target: '' } } };
  const html = renderToStaticMarkup(
    createElement(
      store.StoreViewContext.Provider,
      { value: { getState: store.getState, getInitialState: store.getState, subscribe: store.useStore.subscribe } },
      createElement(controls.ListSourceSwitch as never, {
        state: s,
        owner,
        node,
        prop: 'people',
        schema: { ...schema, fields },
        manual: null
      })
    )
  );
  const selects = [...html.matchAll(/<select\b[^>]*>.*?<\/select>/g)].map((m) => m[0]);
  const linkSelect = selects.find((x) => /id="[^"]*-link"/.test(x))!;
  const otherSelect = selects.find((x) => /id="[^"]*-more"/.test(x))!;
  return { html, linkSelect, otherSelect };
}

const WHY = 'Each person shows unlinked: Work has no entry pages.';

describe('a connected list whose link reads Link to its page', () => {
  it('names the field, unmarked, while the collection has no entry pages, and says why with a way to them', () => {
    const { html, linkSelect } = connected({ pages: false });
    expect(linkSelect).toContain('<option value="entryLink" selected="">Link to its page</option>');
    expect(linkSelect).toContain('<option value="">');
    expect(linkSelect).not.toContain('aria-invalid');
    expect(html).not.toContain('Field no longer available');
    expect(html).toContain(WHY);
    expect(linkSelect).toContain('value="author.url"');
    const described = /aria-describedby="([^"]+)"/.exec(linkSelect)?.[1];
    expect(new RegExp(`<span id="${described}">([^<]*(?:<!-- -->[^<]*)*)</span>`).exec(html)?.[1].replaceAll('<!-- -->', '')).toBe(WHY);
    expect(html).toMatch(/aria-label="Collection settings of Work"[^>]*>Collection settings<\/button>/);
  });

  it('says nothing of it while the entries have pages, listed in an archive or not', () => {
    const { html, linkSelect } = connected({ pages: true });
    expect(linkSelect).toContain('Link to its page');
    expect(html).not.toContain('shows unlinked');
  });

  it('keeps the reason but offers no settings in a read-only project', () => {
    const { html } = connected({ pages: false, readOnly: true });
    expect(html).toContain(WHY);
    expect(html).not.toContain('Collection settings of Work');
  });

  it('offers Link to its page to no other item field', () => {
    const { otherSelect } = connected({ pages: false });
    expect(otherSelect).toContain('value="author.url"');
    expect(otherSelect).not.toContain('Link to its page');
    expect(connected({ pages: false, link: '' }).linkSelect).not.toContain('Link to its page');
  });

  it('still calls a field the collection no longer has missing', () => {
    const { html, linkSelect } = connected({ pages: false, link: 'field.gone' });
    expect(linkSelect).toContain('Field no longer available');
    expect(linkSelect).toContain('aria-invalid="true"');
    expect(html).not.toContain('shows unlinked');
  });
});
