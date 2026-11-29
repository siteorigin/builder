/** Which side panes the code workspace shows in the room its row has (#1897). */
import { describe, expect, it } from 'vitest';
import { fitPanes } from '../../src/renderer/src/panels/workspace-panes';

const both = { files: true, preview: true };

describe('fitPanes', () => {
  it('shows what is wanted where the editor keeps its room beside it', () => {
    expect(fitPanes(both, null, 1314)).toEqual(both);
    expect(fitPanes({ files: false, preview: true }, null, 1314)).toEqual({ files: false, preview: true });
  });

  it('shows what is wanted before the row is measured', () => {
    expect(fitPanes(both, null, null)).toEqual(both);
  });

  it('puts the preview away first, then the files, as the row narrows', () => {
    // 900 wide: 190 files + 324 preview + two gaps leaves 362, still room.
    expect(fitPanes(both, null, 900)).toEqual(both);
    expect(fitPanes(both, null, 860)).toEqual({ files: true, preview: false });
    // 554 (1280 wide at 200%): even the files alone would leave the editor 352.
    expect(fitPanes(both, null, 554)).toEqual({ files: false, preview: false });
  });

  it('gives the pane last asked for the room the other had', () => {
    expect(fitPanes(both, 'preview', 860)).toEqual({ files: false, preview: true });
    expect(fitPanes(both, 'files', 860)).toEqual({ files: true, preview: false });
  });

  it('shows the pane asked for on its own where nothing fits, and nothing that was not', () => {
    expect(fitPanes(both, 'files', 554)).toEqual({ files: true, preview: false });
    expect(fitPanes({ files: false, preview: true }, 'files', 554)).toEqual({ files: false, preview: false });
  });

  it('never brings back a pane that was turned off', () => {
    expect(fitPanes({ files: true, preview: false }, null, 1314)).toEqual({ files: true, preview: false });
  });
});
