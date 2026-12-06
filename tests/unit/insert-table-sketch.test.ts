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
/** Each row's cells, highlighted ('hi') or plain ('-'). */
const cells = (html: string) =>
  [...html.matchAll(/<span class="sketch-table-row">([\s\S]*?)<\/span>/g)].map((m) =>
    [...m[1].matchAll(/<i\b([^>]*)>/g)].map((c) => (/class="hi"/.test(c[1]) ? 'hi' : '-'))
  );

describe('the Table block’s sketch in Insert', () => {
  it('draws a heading row and three rows of three cells, with no heading over the table', async () => {
    const table = await sketch('block.table');
    expect(rows(table)).toBe(4);
    expect(cells(table)).toEqual([
      ['hi', 'hi', 'hi'],
      ['-', '-', '-'],
      ['-', '-', '-'],
      ['-', '-', '-']
    ]);
    expect(table.match(/<i /g)).toHaveLength(12);
    // Data table, a section, draws its heading above the same rows; an unknown block gets no table at all.
    const section = await sketch('data.table');
    expect(rows(section)).toBe(4);
    expect(section.match(/<i /g)).toHaveLength(13);
    expect(table).not.toBe(section);
    expect(rows(await sketch('block.unknown'))).toBe(0);
  });
});
