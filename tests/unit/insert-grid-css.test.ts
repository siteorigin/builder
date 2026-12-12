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

describe('Insert panel order and destination line', () => {
  const src = readFileSync('src/renderer/src/panels/InsertPanel.tsx', 'utf8');
  it('lists ready-made sections before the column layouts', () => {
    const sections = src.indexOf('{[...groups.entries()].map(([group, list], gi)');
    const columns = src.search(/elementGroup\(\s*'columns',\s*COLUMN_LAYOUTS/);
    expect(sections).toBeGreaterThan(0);
    expect(columns).toBeGreaterThan(sections);
  });
  it('stacks the Next destination over two rows so it is not cut mid-word', () => {
    expect(src).toContain('<Placement verb={line.verb} target={line.target} stacked />');
    expect(css).toMatch(/\.insert-where \.rl\.stacked \{\s*flex-direction: column;/);
  });
});

describe('Insert panel section tiles', () => {
  it('runs the artwork to the card’s top and side edges, with no frame of its own inside the card', () => {
    expect(css).toMatch(/^\s*\.insert-tile\.section \{\s*padding: 0 0 8px;\s*\}/m);
    expect(css).toMatch(
      /^\s*\.insert-tile\.section :is\(\.insert-shot, \.sketch\) \{\s*border-radius: var\(--r-md\) var\(--r-md\) 0 0;\s*box-shadow: none;\s*\}/m
    );
  });
});
