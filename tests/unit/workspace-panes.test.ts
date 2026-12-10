/** Which side panes the code workspace shows in the room its row has (#1897). */
import { describe, expect, it } from 'vitest';
import { fitPanes } from '../../src/renderer/src/lib/workspace-panes';

const both = { files: true, preview: true };
const show = (files: boolean, preview: boolean) => ({ files, preview });

describe('fitPanes', () => {
  it('shows what is wanted where the editor keeps its room beside it', () => {
    // 1314 wide: 208 files, 394.2 preview and two 12px gaps leave the editor 687.8.
    expect(fitPanes(both, null, 1314)).toEqual(show(true, true));
    expect(fitPanes({ files: false, preview: true }, null, 1314)).toEqual(show(false, true));
  });

  it('shows what is wanted before the row is measured', () => {
    expect(fitPanes({ files: true, preview: false }, null, null)).toEqual(show(true, false));
  });

  it('keeps the editor its 640px exactly', () => {
    // 842: the files (190) and a gap leave 640; at 841, 639.
    expect(fitPanes({ files: true, preview: false }, null, 842)).toEqual(show(true, false));
    expect(fitPanes({ files: true, preview: false }, null, 841)).toEqual(show(false, false));
  });

  it('gives the editor reading room on a 1200 by 780 window, the preview put away (#5242)', () => {
    // The workspace's row there is 1114: files and preview (334.2) would leave the editor 547.8, the files alone 894.
    expect(fitPanes(both, null, 1114)).toEqual(show(true, false));
    // The preview stays one click away: asked for, it shows in the files' place.
    expect(fitPanes(both, 'preview', 1114)).toEqual(show(false, true));
  });

  it('puts the preview away first, then the files, as the row narrows', () => {
    // 1246 wide: 208 files, 373.8 preview and two 12px gaps leave 640.2; at 1245, 639.5.
    expect(fitPanes(both, null, 1246)).toEqual(show(true, true));
    expect(fitPanes(both, null, 1245)).toEqual(show(true, false));
    // 554 (1280 wide at 200%): even the files alone would leave the editor 352.
    expect(fitPanes(both, null, 554)).toEqual(show(false, false));
  });

  it('gives the pane last asked for the room the other had', () => {
    expect(fitPanes(both, 'preview', 860)).toEqual(show(false, true));
    expect(fitPanes(both, 'preview', 750)).toEqual(show(false, true));
    expect(fitPanes(both, 'files', 860)).toEqual(show(true, false));
  });

  it('shows the pane asked for even where the other would fit and it alone would not', () => {
    // 900: the files alone leave 698, the preview alone (324) only 564, so it takes the row.
    expect(fitPanes(both, null, 900)).toEqual(show(true, false));
    expect(fitPanes(both, 'preview', 900)).toEqual(show(false, true));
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
