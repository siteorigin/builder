import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Posts empty state styles', () => {
  const css = readFileSync('src/renderer/src/panels/PostsPanel.css', 'utf8');

  it('wraps its add button’s words inside the button, and leaves the icon inside that button alone', () => {
    // The empty state is its words and its buttons, with no icon of its own: nothing restyles the button's own icon.
    expect(css).toMatch(/^\s*\.posts-empty p \{[^}]*margin: 0 0 2px;[^}]*overflow-wrap: anywhere;[^}]*\}$/m);
    expect(css).toMatch(
      /^\s*:is\(\.posts-empty, \.posts-none\) \.btn \{[^}]*max-width: 100%;[^}]*white-space: normal;[^}]*overflow-wrap: anywhere;[^}]*\}$/m
    );
    expect(css).not.toMatch(/\.posts-empty[^{,]*\bsvg\b/);
  });
});

describe('the collection settings dialog’s lists (#895)', () => {
  const dialog = readFileSync('src/renderer/src/panels/CollectionSchemaDialog.tsx', 'utf8');
  const css = readFileSync('src/renderer/src/panels/CollectionSchemaDialog.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const propSchema = readFileSync('src/renderer/src/panels/PropSchemaEditor.css', 'utf8');
  const listClasses = [...dialog.matchAll(/<(?:ul|ol|li)\b[^>]*?className="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/));
  // The declarations of each rule whose selector list names `.c` itself (not `.c-head`, nor `.c` inside another selector).
  const rulesFor = (c: string) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(',').some((s) => s.trim() === `.${c}`)).map((m) => m[2]);

  it('uses classes of its own, which the component settings’ bordered item-field box does not style', () => {
    expect(dialog).toContain("import './CollectionSchemaDialog.css';");
    expect(new Set(listClasses)).toEqual(new Set(['cs-fields', 'cs-field', 'cs-groups', 'cs-group', 'cs-cells', 'cs-cell', 'cs-links']));
    for (const c of listClasses) {
      expect(propSchema, c).not.toMatch(new RegExp(`\\.${c}\\b`));
      expect(rulesFor(c), c).not.toHaveLength(0);
    }
    // The lists themselves draw no box, so an empty or short list never shows one: a field's row is its own card.
    for (const c of ['cs-fields', 'cs-groups', 'cs-cells']) for (const body of rulesFor(c)) expect(body, c).not.toMatch(/border/);
  });

  it('shows a list only when it has rows, and a grouping by its name alone', () => {
    expect(dialog).toMatch(/\{draft\.fields\.length > 0 && \(\s*<ol className="cs-fields"[\s>]/);
    expect(dialog).toMatch(/\{draft\.taxonomies\.length > 0 && \(\s*<ul className="cs-groups"[\s>]/);
    expect(dialog).not.toContain('{t.id}</code>');
  });
});

describe('the Blog header-menu checkbox in the Add a collection starters (#1314)', () => {
  const src = readFileSync('src/renderer/src/panels/AddCollection.tsx', 'utf8');

  it('sits inside the Blog posts starter’s own list item, not after the whole list', () => {
    const open = src.indexOf('<ul className="content-starters">');
    const end = src.indexOf('</ul>', open);
    const list = src.slice(open, end);
    expect(list).toMatch(/const option = c\.id === POSTS_COLLECTION_ID && offersBlog;/);
    // Within the starter's own card (each starter's <li>), after its button.
    const item = list.slice(list.indexOf('<li key={c.id}'), list.indexOf('</li>'));
    expect(item).toMatch(/<\/button>\s*\{option && \(\s*<label className="content-check content-starter-option">/);
    // Its words name the menus that take the link (#1882), only inside that item: as the checkbox's label, and said
    // with the starter's button while it is ticked.
    expect(src.match(/indexMenuLabel\(menus\)/g)).toHaveLength(2);
    expect(item.match(/indexMenuLabel\(menus\)/g)).toHaveLength(2);
    expect(item).toContain('<span>{indexMenuLabel(menus)}</span>');
  });
});
