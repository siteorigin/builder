/** Which side panes the code workspace shows in the room its row has (#1897). */
import { describe, expect, it } from 'vitest';
import { fitPanes } from '../../src/renderer/src/lib/workspace-panes';

const both = { files: true, preview: true };
const show = (files: boolean, preview: boolean) => ({ files, preview });

describe('fitPanes', () => {
  it('shows what is wanted where the editor keeps its room beside it', () => {
    expect(fitPanes(both, null, 1314)).toEqual(show(true, true));
    expect(fitPanes({ files: false, preview: true }, null, 1314)).toEqual(show(false, true));
    // Over 1000 the panes are at their wider widths: at 1075, 208 files, 322.5 preview and two gaps leave the editor 520.5.
    expect(fitPanes(both, null, 1075)).toEqual(show(true, true));
  });

  it('shows what is wanted before the row is measured', () => {
    expect(fitPanes({ files: true, preview: false }, null, null)).toEqual(show(true, false));
  });

  it('keeps the editor its 520px exactly', () => {
    // 722: the files (190) and a gap leave 520; at 721, 519.
    expect(fitPanes({ files: true, preview: false }, null, 722)).toEqual(show(true, false));
    expect(fitPanes({ files: true, preview: false }, null, 721)).toEqual(show(false, false));
  });

  it('puts the preview away first, then the files, as the row narrows', () => {
    // 1075 wide: 208 files, 322.5 preview and two 12px gaps leave 520.5; at 1074, 519.8.
    expect(fitPanes(both, null, 1075)).toEqual(show(true, true));
    expect(fitPanes(both, null, 1074)).toEqual(show(true, false));
    // 554 (1280 wide at 200%): even the files alone would leave the editor 352.
    expect(fitPanes(both, null, 554)).toEqual(show(false, false));
  });

  it('gives the pane last asked for the room the other had', () => {
    expect(fitPanes(both, 'preview', 860)).toEqual(show(false, true));
    expect(fitPanes(both, 'preview', 750)).toEqual(show(false, true));
    expect(fitPanes(both, 'files', 860)).toEqual(show(true, false));
  });

  it('shows the pane asked for even where the other would fit and it alone would not', () => {
    // 780: the files alone leave 578, the preview alone (280.8) only 487.2, so it takes the row.
    expect(fitPanes(both, null, 780)).toEqual(show(true, false));
    expect(fitPanes(both, 'preview', 780)).toEqual(show(false, true));
  });

  it('shows the pane asked for on its own where it would crush the editor, and nothing that was not', () => {
    expect(fitPanes(both, 'files', 554)).toEqual(show(true, false));
    expect(fitPanes(both, 'preview', 554)).toEqual(show(false, true));
    expect(fitPanes({ files: false, preview: true }, 'files', 554)).toEqual(show(false, false));
  });

  it('never brings back a pane that was turned off', () => {
    expect(fitPanes({ files: true, preview: false }, null, 1314)).toEqual(show(true, false));
    expect(fitPanes({ files: false, preview: true }, null, 600)).toEqual(show(false, false));
  });
});
