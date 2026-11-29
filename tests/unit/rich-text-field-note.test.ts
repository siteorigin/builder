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

describe('RichTextField status line', () => {
  it('keeps the live region mounted without the error styling while there is no note', () => {
    const html = renderToStaticMarkup(createElement(RichTextField, { value: 'Hello', onCommit: () => undefined, pages: [] }));
    expect(html).toContain('role="status"');
    expect(html).not.toContain('field-error');
  });
});

describe('RichTextField for code that is handed paragraphs', () => {
  it('offers no subheading or quote, which would not show, only where the code takes no blocks', () => {
    const toolbar = (kind: 'code' | 'managed', codeForm?: 'blocks' | 'paragraphs') => {
      const schema = asCodeTakes({ kind }, { type: 'list', label: 'Items', itemLabel: 'Item', default: [], fields: { copy: { type: 'richtext', label: 'Copy', default: [], ...(codeForm ? { codeForm } : {}) } } });
      const copy = schema.fields.copy;
      return renderToStaticMarkup(createElement(RichTextField, { value: 'Hello', onCommit: () => undefined, pages: {}, paragraphs: copy.type === 'richtext' && copy.codeForm === 'paragraphs' }));
    };
    expect(toolbar('code')).not.toMatch(/Heading 3|Heading 4|Quote/);
    expect(toolbar('code')).toContain('Bulleted list');
    expect(toolbar('code', 'blocks')).toContain('Heading 3');
    expect(toolbar('managed')).toContain('Quote');
  });
});
