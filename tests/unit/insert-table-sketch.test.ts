/**
 * Insert draws Foundation's Table block (#3451) as the bare table it is: rows of cells under a heading row, with no
 * section heading above them as Data table has, and not the generic sketch an unknown section gets.
 */
import { describe, expect, it } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const PANEL = '../../src/renderer/src/panels/InsertPanel';
const sketch = async (id: string) => {
  const { SectionSketch } = (await import(/* @vite-ignore */ PANEL)) as { SectionSketch: FunctionComponent<{ id: string }> };
  return renderToStaticMarkup(createElement(SectionSketch, { id }));
};
const rows = (html: string) => html.match(/class="sketch-table-row"/g)?.length ?? 0;

describe('the Table block’s sketch in Insert', () => {
  it('draws a heading row and three rows of three cells, with no heading over the table', async () => {
    const table = await sketch('block.table');
    expect(rows(table)).toBe(4);
    expect(table.match(/<i /g)).toHaveLength(12);
    expect(table.match(/<i class="hi"/g)).toHaveLength(3);
    // Data table, a section, draws its heading above the same rows; an unknown block gets no table at all.
    const section = await sketch('data.table');
    expect(rows(section)).toBe(4);
    expect(section.match(/<i /g)).toHaveLength(13);
    expect(table).not.toBe(section);
    expect(rows(await sketch('block.unknown'))).toBe(0);
  });
});
