/** A rich text field's status line is a live region, but it only looks like an error while it holds a message (#900). */
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// The renderer store reads `window` when it loads, so the stub is in place before the static import below.
vi.hoisted(() => {
  (globalThis as unknown as { window: unknown }).window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    builder: { platform: 'test' }
  };
});
// @ts-expect-error TS6142: the Node type-check project sets no --jsx; Vitest compiles the component itself.
import { RichTextField } from '../../src/renderer/src/components/RichTextField';
import { asCodeTakes } from '../../src/renderer/src/lib/richtext';
import type { ComponentDefinition } from '../../src/shared/types';

describe('RichTextField status line', () => {
  it('keeps the live region mounted without the error styling while there is no note', () => {
    const html = renderToStaticMarkup(createElement(RichTextField, { value: 'Hello', onCommit: () => undefined, pages: [] }));
    expect(html).toContain('role="status"');
    expect(html).not.toContain('field-error');
  });
});

describe('which rich text is handed to code as paragraphs', () => {
  const rich = (codeForm?: 'blocks' | 'paragraphs') => ({
    type: 'richtext' as const,
    label: 'Copy',
    default: [],
    ...(codeForm ? { codeForm } : {})
  });
  const component = (id: string, extra: object) =>
    ({
      id,
      kind: 'code',
      properties: {
        copy: rich(),
        card: { type: 'object', label: 'Card', default: {}, fields: { copy: rich() } },
        items: { type: 'list', label: 'Items', itemLabel: 'Item', default: [], fields: { copy: rich() } }
      },
      ...extra
    }) as unknown as ComponentDefinition;
  const code = component('code', {});
  const blocks = component('blocks', { properties: { copy: rich('blocks') } });
  const instance = (definitionId: string) => ({ kind: 'instance', definitionId, props: { copy: { $prop: 'copy' } } });
  const design = (nodes: object) =>
    component('design', { kind: 'managed', properties: { copy: rich('paragraphs') }, tree: { rootIds: [], nodes } });
  const converted = component('converted', { generatedFrom: 'plain' });
  const plain = component('plain', { kind: 'managed', tree: { rootIds: [], nodes: {} } });
  const only = (def: ComponentDefinition, prop = 'copy') => {
    const state = { components: { code, blocks, plain, converted, [def.id]: def } };
    const marked = asCodeTakes(state, def, prop, def.properties[prop]);
    return 'fields' in marked ? 'paragraphsOnly' in marked.fields.copy : 'paragraphsOnly' in marked;
  };

  it('marks code’s own rich text, object and list fields unless it takes blocks', () => {
    expect([only(code), only(code, 'card'), only(code, 'items'), only(blocks)]).toEqual([true, true, true, false]);
  });

  it('leaves a design’s own, and code written from a design’s file', () => {
    expect([only(design({ text: { kind: 'text', rich: true, text: { $prop: 'copy' } } })), only(converted)]).toEqual([false, false]);
  });

  it('marks a design’s property only when everything it goes to takes paragraphs', () => {
    expect(only(design({ a: instance('code') }))).toBe(true);
    expect(only(design({ a: instance('code'), b: instance('blocks') }))).toBe(false);
    expect(only(design({ a: instance('code'), t: { kind: 'text', rich: true, text: { $prop: 'copy' } } }))).toBe(false);
  });

  it('leaves an object field’s buttons where the whole object is also handed on', () => {
    const copy = { $prop: 'card', field: 'copy' };
    const nodes = { a: { kind: 'instance', definitionId: 'code', props: { copy } } };
    const card = (extra: object) =>
      component('card', {
        kind: 'managed',
        properties: { card: code.properties.card },
        tree: { rootIds: [], nodes: { ...nodes, ...extra } }
      });
    expect(only(card({}), 'card')).toBe(true);
    expect(only(card({ b: { kind: 'instance', definitionId: 'blocks', props: { card: { $prop: 'card' } } } }), 'card')).toBe(false);
  });

  it('offers no subheading or quote for it, and every other button', () => {
    const toolbar = (paragraphs: boolean) =>
      renderToStaticMarkup(createElement(RichTextField, { value: 'Hello', onCommit: () => undefined, pages: {}, paragraphs }));
    expect(toolbar(true)).not.toMatch(/aria-label="(Heading 3|Heading 4|Quote)"/);
    expect(toolbar(true)).toContain('Bulleted list');
    expect(toolbar(false)).toContain('aria-label="Quote"');
  });
});
