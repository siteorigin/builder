/**
 * Entry content in a collection's layout offers a list field to a placed section's list (#2936), and once it is bound,
 * one choice for each item field of the cells that can fill it, even where the cells are named unlike the item fields.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { GraphNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const PANEL_PATH = '../../src/renderer/src/panels/EntryFields';
let Panel: FunctionComponent<{ state: ProjectState; owner: OwnerRef; node: GraphNode }>;

beforeAll(async () => {
  (globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined
  };
  (globalThis as unknown as { window: unknown }).window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    builder: { platform: 'test' }
  };
  Panel = (await import(PANEL_PATH)).EntryFieldsSection;
});

const SERVICES: OwnerRef = { kind: 'template', id: 'services' };
const FACTS = {
  type: 'list',
  label: 'Facts',
  itemLabel: 'Fact',
  fields: {
    name: { type: 'string', label: 'Name', required: true },
    detail: { type: 'richtext', label: 'Detail' },
    photo: { type: 'image', label: 'Photo' },
    more: { type: 'link', label: 'More' }
  }
};

function placed(): { s: ProjectState; id: string } {
  const base = applyOperations(createStarterState('business', 'Harbour Studio', false), [
    {
      type: 'collection.create',
      collectionId: 'services',
      kind: 'structured',
      singularName: 'Service',
      route: '/services/',
      fields: { facts: FACTS }
    } as unknown as EditOperation
  ]).state;
  const r = applyOperations(base, [{ type: 'node.insert', owner: SERVICES, parentId: null, componentId: 'block.facts' }]);
  return { s: r.state, id: r.results[0].nodeId as string };
}

const html = (s: ProjectState, id: string) =>
  renderToStaticMarkup(createElement(Panel, { state: s, owner: SERVICES, node: s.collections.services.settings.template.nodes[id] }));
/** The options of the select with a test ID, as their values. */
const options = (markup: string, testId: string): string[] => {
  const select = markup.match(new RegExp(`<select[^>]*data-testid="${testId}"[^>]*>(.*?)</select>`))?.[1] ?? '';
  return [...select.matchAll(/<option[^>]*value="([^"]*)"/g)].map((m) => m[1]);
};
const selected = (markup: string, testId: string): string | undefined =>
  markup.match(new RegExp(`<select[^>]*data-testid="${testId}"[^>]*>.*?<option[^>]*value="([^"]*)"[^>]*selected`))?.[1];

describe('Entry content for a section list and a list field', () => {
  it('offers the list field to the list, and once bound, the cells that fit each item field', () => {
    const { s, id } = placed();
    let markup = html(s, id);
    expect(options(markup, 'entry-field-items')).toContain('field.facts');
    expect(markup).not.toContain('data-testid="entry-list-map-items"');
    const bound = applyOperations(s, [
      {
        type: 'node.setBinding',
        owner: SERVICES,
        nodeId: id,
        field: 'prop',
        prop: 'items',
        binding: { $entry: 'field.facts', fields: { label: 'name', value: 'detail' } }
      }
    ]).state;
    markup = html(bound, id);
    expect(selected(markup, 'entry-field-items')).toBe('field.facts');
    // A required label: only the cell every row fills, and no default to fall back on.
    expect(options(markup, 'entry-list-map-items-label')).toEqual(['name']);
    expect(selected(markup, 'entry-list-map-items-label')).toBe('name');
    // Text from text or rich text, never a picture or a link; or the item's own default.
    expect(options(markup, 'entry-list-map-items-value')).toEqual(['', 'name', 'detail']);
    expect(selected(markup, 'entry-list-map-items-value')).toBe('detail');
    expect(options(markup, 'entry-list-map-items-link')).toEqual(['', 'more']);
    expect(markup).not.toContain('data-testid="entry-list-map-items-problem"');
  });

  it('keeps showing a cell since removed from the field, with what is wrong', () => {
    const { s, id } = placed();
    const bound = structuredClone(
      applyOperations(s, [
        {
          type: 'node.setBinding',
          owner: SERVICES,
          nodeId: id,
          field: 'prop',
          prop: 'items',
          binding: { $entry: 'field.facts', fields: { label: 'name', value: 'detail' } }
        }
      ]).state
    );
    delete (bound.collections.services.settings.fields.facts as { fields: Record<string, unknown> }).fields.detail;
    const markup = html(bound, id);
    expect(selected(markup, 'entry-list-map-items-value')).toBe('detail');
    expect(markup).toContain('detail (gone)');
    expect(markup).toMatch(/data-testid="entry-list-map-items-problem"[^>]*>[^<]*no longer have/);
  });
});
