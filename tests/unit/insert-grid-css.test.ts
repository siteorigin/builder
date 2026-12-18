import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/renderer/src/panels/InsertPanel.css', 'utf8');

describe('Insert panel compact grid', () => {
  it('never breaks a label word mid-word ("Numbered" in the two-column Basic elements grid)', () => {
    expect(css).toMatch(/^\s*\.insert-grid\.compact:not\(\.list\):not\(\.managed\) \.insert-tile strong \{\s*overflow-wrap: normal;\s*\}/m);
    expect(css).toMatch(
      /^\s*\.insert-grid\.compact:not\(\.list\):not\(\.managed\) \{\s*grid-template-columns: repeat\(2, minmax\(min-content, 1fr\)\);\s*\}/m
    );
    // The library's long names keep wrapping inside the word.
    expect(css).not.toMatch(/^\s*\.insert-grid\.compact \.insert-tile strong \{[^}]*overflow-wrap: normal/m);
  });
});

describe('Insert panel column layouts', () => {
  it('lists the column layouts one to a row, so no phrase wraps unevenly', () => {
    const src = readFileSync('src/renderer/src/panels/InsertPanel.tsx', 'utf8');
    expect(src).toContain("className={`compact${narrow || group === 'columns' ? ' list' : ''}`}");
    expect(src).toContain("cols={narrow || group === 'columns' ? 1 : 2}");
  });
});

describe('Insert panel layout (#6828)', () => {
  const src = readFileSync('src/renderer/src/panels/InsertPanel.tsx', 'utf8');
  it('lists the column layouts before the basic elements, under Elements', () => {
    const elementsTab = src.indexOf(") : tab === 'sections' ? (");
    const columns = src.search(/elementGroup\(\s*'columns',\s*COLUMN_LAYOUTS/);
    const basics = src.search(/elementGroup\(\s*'basics',/);
    expect(elementsTab).toBeGreaterThan(0);
    expect(columns).toBeGreaterThan(elementsTab);
    expect(basics).toBeGreaterThan(columns);
  });
  it('shows one section picture to a row, its name on one line', () => {
    expect(src).not.toContain('cols={narrow ? 1 : 2}');
    expect(css).toMatch(
      /^\s*\.insert-tile\.section \.insert-label strong \{\s*overflow: hidden;\s*text-overflow: ellipsis;\s*white-space: nowrap;\s*\}/m
    );
  });
  it('has no Variants toggle, Import menu or destination strip', () => {
    for (const gone of ['insert-variants', 'insert-import', 'insert-where', 'insert-jump']) {
      expect(src).not.toContain(gone);
      expect(css).not.toContain(gone);
    }
  });
  it('keeps one 14px edge, 12px between parts and 8px under a heading, with its one line under the tabs', () => {
    // Search and the category menu keep the list's scrollbar gutter, so they end where its tiles do.
    expect(css).toMatch(
      /\.insert-edge \{[^}]*overflow: hidden;\s*scrollbar-gutter: stable;\s*scrollbar-width: thin;\s*padding: 3px 14px;\s*margin-block: -3px 9px;/
    );
    expect(css).toMatch(/\.insert-body \{[^}]*scrollbar-gutter: stable;/);
    expect(css).not.toMatch(/margin-inline: 14px 25px/);
    expect(css).toMatch(/\.insert-tabs \{[^}]*border-bottom: 1px solid var\(--border\);/);
    expect(css).toMatch(/\.insert-group \+ \.insert-group \{\s*margin-top: 12px;\s*\}/);
    expect(css).toMatch(/\.insert-head \{[^}]*margin: 0 0 8px;\s*padding: 0 14px;/);
    expect(css).toMatch(/\.panel-head\.insert-title \{\s*border-bottom: 0;/);
    expect(css).not.toMatch(/\.insert-body \{[^}]*border-top/);
  });
});

describe('Insert panel section tiles', () => {
  it('runs the artwork to the card’s top and side edges, with no frame of its own inside the card', () => {
    expect(css).toMatch(/^\s*\.insert-tile\.section \{\s*padding: 0 0 8px;\s*\}/m);
    expect(css).toMatch(
      /^\s*\.insert-tile\.section :is\(\.insert-shot, \.sketch, \.sp\) \{\s*border-radius: var\(--r-md\) var\(--r-md\) 0 0;\s*box-shadow: none;\s*\}/m
    );
  });
});
