/**
 * Design Variations' model (#5175): a conversation's family of branches, what the stage shows of it as it opens and as
 * the author changes it, the baseline it offers, the pages it lists and the scale Fit draws at.
 */
import { describe, expect, it } from 'vitest';
import {
  FIRST_ARTBOARDS,
  MAX_ARTBOARDS,
  MIN_FIT_SCALE,
  MIN_ROW_HEIGHT,
  MIN_ROW_SCALE,
  baselineNote,
  baselineOf,
  baselineTip,
  designVariationsShown,
  familyMembers,
  familyOf,
  firstSelection,
  fitLayout,
  fitScale,
  hasBranches,
  keptSelection,
  pageUnion,
  promoteOthers,
  promoteTarget,
  rememberedSelection,
  sameCanvasView,
  toggledSelection,
  variationWidth,
  zoomLayout,
  type FamilyMember
} from '../../src/renderer/src/lib/design-variations';

const member = (id: string, createdAt: string, updatedAt: string, parent?: string, root = 'root'): FamilyMember => ({
  id,
  title: id,
  createdAt,
  updatedAt,
  ...(parent ? { lineage: { rootId: root, parentId: parent } } : {})
});

const root = member('root', '2026-12-01', '2026-12-02');
const coastal = member('coastal', '2026-12-03', '2026-12-09', 'root');
const bold = member('bold', '2026-12-04', '2026-12-05', 'root');
const boldDark = member('bold-dark', '2026-12-06', '2026-12-08', 'bold');
const other = member('other', '2026-12-02', '2026-12-10');
const list = [other, boldDark, coastal, root, bold];

describe('a conversation’s family', () => {
  it('is its first conversation’s, forks of forks included, in the order they were forked', () => {
    expect(familyOf(root)).toBe('root');
    expect(familyOf(boldDark)).toBe('root');
    expect(familyMembers(bold, list).map((c) => c.id)).toEqual(['root', 'coastal', 'bold', 'bold-dark']);
  });

  it('puts its first conversation first, even a fork dated before it', () => {
    const early = member('early', '2026-11-30', '2026-11-30', 'root');
    expect(familyMembers(root, [early, ...list]).map((c) => c.id)).toEqual(['root', 'early', 'coastal', 'bold', 'bold-dark']);
  });

  it('counts the open conversation even when the list doesn’t have it yet', () => {
    const fresh = member('fresh', '2026-12-10', '2026-12-10', 'root');
    expect(familyMembers(fresh, list).map((c) => c.id)).toEqual(['root', 'coastal', 'bold', 'bold-dark', 'fresh']);
  });

  it('has branches to compare only with two conversations or more, one of them forked', () => {
    expect(hasBranches(familyMembers(root, list))).toBe(true);
    expect(hasBranches(familyMembers(other, list))).toBe(false);
    // A fork whose family is gone but for itself has nothing to compare it with.
    expect(hasBranches(familyMembers(member('orphan', '2026-12-01', '2026-12-01', 'gone', 'gone'), list))).toBe(false);
  });
});

describe('promoting a branch (#5435)', () => {
  const family = familyMembers(root, list);
  const none = new Set<string>();
  const idle = () => false;

  it('goes to the family’s first conversation, from a fork of a fork too, while the project lists it', () => {
    // Named as the list names it now.
    const renamed = list.map((c) => (c.id === 'root' ? { ...c, title: 'Brand refresh' } : c));
    expect(promoteTarget(coastal, renamed)).toEqual({ kind: 'root', id: 'root', title: 'Brand refresh' });
    // Forked from Bold, it still goes back to where the family started, not to Bold.
    expect(promoteTarget(boldDark, list)).toEqual({ kind: 'root', id: 'root', title: 'root' });
    // So once Bold, its parent, is deleted.
    expect(
      promoteTarget(
        boldDark,
        list.filter((c) => c.id !== 'bold')
      )
    ).toEqual({ kind: 'root', id: 'root', title: 'root' });
  });

  it('has nowhere to go once the first conversation is deleted, even when the branch’s own parent is still there', () => {
    const left = list.filter((c) => c.id !== 'root');
    expect(promoteTarget(coastal, left)).toEqual({ kind: 'gone' });
    expect(promoteTarget(boldDark, left)).toEqual({ kind: 'gone' });
    // Its parent deleted as well.
    expect(
      promoteTarget(
        boldDark,
        left.filter((c) => c.id !== 'bold')
      )
    ).toEqual({ kind: 'gone' });
  });

  it('is never offered for a conversation that was never forked', () => {
    expect(promoteTarget(root, list)).toBeNull();
    expect(promoteTarget(other, list)).toBeNull();
  });

  it('offers to archive every other fork of the family, on the stage or not, but none of another family', () => {
    expect(promoteOthers(bold, family, none, idle).map((c) => c.id)).toEqual(['coastal', 'bold-dark']);
    expect(promoteOthers(boldDark, family, none, idle).map((c) => c.id)).toEqual(['coastal', 'bold']);
    // Never the first conversation, nor one of another family listed with them, forked or not.
    const stranger = member('stranger', '2026-12-06', '2026-12-07', 'other', 'other');
    expect(promoteOthers(coastal, [...family, other, stranger], none, idle).map((c) => c.id)).toEqual(['bold', 'bold-dark']);
  });

  it('leaves out a fork archived already, or one with a request filed in it', () => {
    expect(promoteOthers(bold, family, new Set(['coastal']), idle).map((c) => c.id)).toEqual(['bold-dark']);
    expect(promoteOthers(bold, family, none, (id) => id === 'bold-dark').map((c) => c.id)).toEqual(['coastal']);
    expect(promoteOthers(bold, family, new Set(['coastal']), (id) => id === 'bold-dark')).toEqual([]);
  });
});

describe('the branches the stage shows', () => {
  const family = familyMembers(root, list);

  it('opens on the branch on the canvas and the ones continued most recently, in the family’s order', () => {
    expect(firstSelection(family, 'bold')).toEqual(['coastal', 'bold', 'bold-dark']);
    expect(firstSelection(family, 'bold')).toHaveLength(FIRST_ARTBOARDS);
    // The least recently continued one, when it is on the canvas, is among them.
    expect(firstSelection(family, 'root')).toEqual(['root', 'coastal', 'bold-dark']);
    // With none of the family on the canvas, the most recent ones.
    expect(firstSelection(family, null)).toEqual(['coastal', 'bold', 'bold-dark']);
  });

  it('keeps what the author chose as the family changes, and starts again once none of it is left', () => {
    const fewer = family.filter((c) => c.id !== 'bold');
    expect(keptSelection(['bold', 'bold-dark', 'root'], fewer, 'root')).toEqual(['root', 'bold-dark']);
    // Down to one, the first choice makes up the two it compares at least.
    expect(keptSelection(['bold', 'bold-dark'], fewer, 'root')).toEqual(['root', 'bold-dark']);
    expect(keptSelection(['bold'], fewer, 'root')).toEqual(firstSelection(fewer, 'root'));
  });

  it('puts back the branches the stage showed when closed, with the canvas branch on it (#5434)', () => {
    const five = [...family, member('fifth', '2026-12-09', '2026-12-09', 'root')];
    const ids = five.map((c) => c.id);
    // All four remembered stay, not cut to the first three.
    const four = ids.slice(0, MAX_ARTBOARDS);
    expect(rememberedSelection(four, five, four[0])).toEqual(four);
    // A deleted one leaves it.
    const fewer = five.filter((c) => c.id !== four[1]);
    expect(rememberedSelection(four, fewer, four[0])).toEqual(four.filter((id) => id !== four[1]));
    // The canvas branch not among them takes the last place of a full stage.
    const shown = rememberedSelection(four, five, 'fifth');
    expect(shown).toHaveLength(MAX_ARTBOARDS);
    expect(shown).toContain('fifth');
    expect(shown).not.toContain(four[3]);
    // Two saved, one deleted, another on the canvas: the survivor and the canvas branch are enough.
    const two = rememberedSelection(
      [ids[0]!, ids[1]!],
      five.filter((c) => c.id !== ids[1]),
      ids[2]!
    );
    expect(two).toEqual([ids[0], ids[2]]);
  });

  it('takes a branch on or off, never past the most it shows nor below the fewest it compares', () => {
    expect(toggledSelection(['root', 'bold'], 'coastal', family)).toEqual(['root', 'coastal', 'bold']);
    expect(toggledSelection(['root', 'coastal', 'bold'], 'bold', family)).toEqual(['root', 'coastal']);
    expect(toggledSelection(['root', 'bold'], 'bold', family)).toBeNull();
    const five = [...family, member('fifth', '2026-12-09', '2026-12-09', 'root')];
    const full = five.slice(0, MAX_ARTBOARDS).map((c) => c.id);
    expect(toggledSelection(full, 'fifth', five)).toBeNull();
  });
});

describe('the baseline', () => {
  const family = familyMembers(root, list);

  it('is where the first forked branch on the stage was forked', () => {
    const coastalOf = family.find((c) => c.id === 'coastal')!;
    expect(baselineOf(['root', 'bold', 'coastal'], family)).toEqual({
      source: { conversationId: 'coastal', at: 'base' },
      from: coastalOf,
      // Neither says through which reply it was forked: nothing shows they started from one design.
      shared: [coastalOf]
    });
    expect(baselineOf(['bold-dark'], family)?.source).toEqual({ conversationId: 'bold-dark', at: 'base' });
  });

  it('is offered only with a forked branch on the stage', () => {
    expect(baselineOf(['root'], family)).toBeNull();
  });

  // Three directions branched from one reply of the first conversation, and one from a later reply (#5408).
  const fork = (id: string, createdAt: string, through: string, parent = 'root'): FamilyMember => ({
    id,
    title: id.replace(/^./, (c) => c.toUpperCase()).replace('-', ' '),
    createdAt,
    updatedAt: createdAt,
    lineage: { rootId: 'root', parentId: parent, throughMessageId: through }
  });
  const directions = familyMembers(root, [
    root,
    fork('coastal-calm', '2026-12-03', 'm1'),
    fork('bold-concrete', '2026-12-04', 'm1'),
    fork('heritage-plum', '2026-12-05', 'm1'),
    fork('later', '2026-12-06', 'm4'),
    fork('nested', '2026-12-07', 'm1', 'coastal-calm')
  ]);

  it('names every branch on the stage forked at the same point, not only the first (#5408)', () => {
    const base = baselineOf(['coastal-calm', 'bold-concrete', 'heritage-plum'], directions)!;
    expect(base.source).toEqual({ conversationId: 'coastal-calm', at: 'base' });
    expect(base.shared.map((c) => c.id)).toEqual(['coastal-calm', 'bold-concrete', 'heritage-plum']);
    expect(baselineNote(base)).toBe('Where “Coastal calm” was forked, at the same reply as “Bold concrete” and “Heritage plum”');
    // The design shown is the first one's: the others share its reply, which doesn't promise the same design.
    expect(baselineTip(base)).toBe(
      'Show “Coastal calm” as it was before it was forked, at the same reply as “Bold concrete” and “Heritage plum”, first on the stage'
    );
    // Two of them shown, with the first conversation.
    expect(baselineNote(baselineOf(['root', 'bold-concrete', 'heritage-plum'], directions)!)).toBe(
      'Where “Bold concrete” was forked, at the same reply as “Heritage plum”'
    );
  });

  it('names one branch alone when the others shown were forked elsewhere (#5408)', () => {
    // A later reply of the same conversation, and a reply of another conversation with the same message ID, are other
    // starting points.
    const base = baselineOf(['coastal-calm', 'later', 'nested'], directions)!;
    expect(base.shared.map((c) => c.id)).toEqual(['coastal-calm']);
    expect(baselineNote(base)).toBe('Where “Coastal calm” was forked');
    expect(baselineTip(base)).toBe('Show “Coastal calm” as it was before it was forked, first on the stage');
  });
});

describe('the stage’s layout', () => {
  it('lists every page any artboard’s design has, once each', () => {
    const home = { id: 'home', title: 'Home', route: '/' };
    const about = { id: 'about', title: 'About', route: '/about/' };
    const aboutRenamed = { id: 'about', title: 'Our story', route: '/story/' };
    expect(pageUnion([[home, about], null, [aboutRenamed, { id: 'menu', title: 'Menu', route: '/menu/' }]])).toEqual([
      home,
      about,
      { id: 'menu', title: 'Menu', route: '/menu/' }
    ]);
  });

  it('fits the artboards in the room, never past their own size nor under the least scale', () => {
    expect(variationWidth('desktop')).toBe(1280);
    expect(variationWidth('tablet')).toBe(834);
    expect(variationWidth('phone')).toBe(390);
    expect(fitScale(1328, 1, 1280)).toBe(1);
    expect(fitScale(1000, 2, 1280)).toBeCloseTo((1000 - 48) / 2 / 1280);
    expect(fitScale(400, 4, 1280)).toBe(MIN_FIT_SCALE);
    expect(fitScale(2000, 3, 390)).toBe(1);
  });

  // A stage 700 high, each row spending 34 on its names and the stage 52 on its zoom bar (#5180).
  const chrome = { label: 34, bar: 52 };

  it('keeps one artboard at full size, as tall as the stage', () => {
    expect(fitLayout({ w: 1328, h: 700 }, 1, 1280, chrome)).toEqual({ scale: 1, perRow: 1, height: 700 - 32 - 34 - 52 });
  });

  it('wraps desktop pages beside the chat into even rows rather than drawing them too small to read', () => {
    // Four in one row would be 11%: two rows of two at 22% share the height.
    const four = fitLayout({ w: 628, h: 700 }, 4, 1280, chrome);
    expect(four).toEqual({ scale: 290 / 1280, perRow: 2, height: 266 });
    expect(four.scale).toBeGreaterThanOrEqual(MIN_ROW_SCALE);
  });

  it('scrolls to a third row rather than squash five pages, with the next row peeking above the zoom bar', () => {
    const five = fitLayout({ w: 836, h: 700 }, 5, 1280, chrome);
    expect(five.perRow).toBe(2);
    expect(five.scale).toBeCloseTo(394 / 1280);
    expect(five.height).toBe(217);
    expect(five.height).toBeGreaterThanOrEqual(MIN_ROW_HEIGHT);
  });

  it('keeps phone pages side by side in one row', () => {
    expect(fitLayout({ w: 628, h: 700 }, 4, 390, chrome)).toEqual({ scale: 137 / 390, perRow: 4, height: 582 });
  });

  it('falls back to one row at the least scale when no number of rows can be read', () => {
    expect(fitLayout({ w: 300, h: 700 }, 4, 1280, chrome)).toEqual({ scale: MIN_FIT_SCALE, perRow: 4, height: 582 });
  });

  it('puts as many artboards in a row as the stage holds at a set zoom', () => {
    expect(zoomLayout({ w: 1200, h: 700 }, 4, 1280, 0.25, chrome)).toEqual({ scale: 0.25, perRow: 3, height: 266 });
    expect(zoomLayout({ w: 1200, h: 700 }, 1, 1280, 0.5, chrome)).toEqual({ scale: 0.5, perRow: 1, height: 582 });
    // At 100% one page fills a row, and the rows are as tall as two of them can be with the next one peeking.
    expect(zoomLayout({ w: 1200, h: 700 }, 4, 1280, 1, chrome)).toEqual({ scale: 1, perRow: 1, height: 217 });
  });
});

describe('whether the stage shows', () => {
  const s = {
    designVariations: { opening: 'w1', family: 'root' },
    snapshot: { workspaceKey: 'w1' },
    conversation: { id: 'bold', lineage: { rootId: 'root' } },
    workspace: null,
    postView: 'write' as const,
    mode: 'edit' as const,
    post: null,
    assetsExpanded: null,
    leftTab: 'pages'
  };

  it('shows in the opening it was opened in, on the family the chat has open', () => {
    expect(designVariationsShown(s)).toBe(true);
    expect(designVariationsShown({ ...s, snapshot: { workspaceKey: 'w2' } })).toBe(false);
    expect(designVariationsShown({ ...s, conversation: { id: 'other' } })).toBe(false);
    expect(designVariationsShown({ ...s, designVariations: null })).toBe(false);
  });

  it('gives way to a workspace over the canvas and to Assets widened', () => {
    expect(designVariationsShown({ ...s, workspace: 'seo' })).toBe(false);
    expect(designVariationsShown({ ...s, leftTab: 'assets', assetsExpanded: 'w1' })).toBe(false);
  });
});

describe('the canvas under the stage (#5404)', () => {
  const view = {
    mode: 'edit' as const,
    definitionMode: null,
    templateMode: null,
    snapshot: { state: { manifest: {} } }
  };

  it('is the same view for the same mode, component, layout and design lock, whatever else changed', () => {
    // A save (another snapshot, the lock as it was) and a change inside the studio are no new view.
    expect(sameCanvasView(view, { ...view, snapshot: { state: { manifest: {} } } })).toBe(true);
    const locked = { ...view, snapshot: { state: { manifest: { editingMode: 'content' as const } } } };
    expect(sameCanvasView(locked, { ...view, snapshot: { state: { manifest: { editingMode: 'content' as const } } } })).toBe(true);
    const studio = { ...view, definitionMode: { definitionId: 'card', studio: { sample: 'defaults' } } };
    expect(sameCanvasView(studio, { ...view, definitionMode: { definitionId: 'card', studio: { sample: 'long' } } })).toBe(true);
    const layout = { ...view, templateMode: { collectionId: 'posts', entryId: 'e1' } };
    expect(sameCanvasView(layout, { ...view, templateMode: { collectionId: 'posts', entryId: 'e1' } })).toBe(true);
    const index = { ...view, templateMode: { collectionId: 'posts', entryId: null, archive: true as const } };
    expect(sameCanvasView(index, { ...view, templateMode: { collectionId: 'posts', entryId: null, archive: true as const } })).toBe(true);
  });

  it('is another view in Preview, with a component or layout opened or left, or the design locked', () => {
    expect(sameCanvasView(view, { ...view, mode: 'preview' })).toBe(false);
    const placement = { ...view, definitionMode: { definitionId: 'card' } };
    expect(sameCanvasView(view, placement)).toBe(false);
    expect(sameCanvasView(placement, { ...view, definitionMode: { definitionId: 'card', studio: {} } })).toBe(false);
    expect(sameCanvasView(placement, { ...view, definitionMode: { definitionId: 'hero' } })).toBe(false);
    const layout = { ...view, templateMode: { collectionId: 'posts', entryId: 'e1' } };
    expect(sameCanvasView(view, layout)).toBe(false);
    expect(sameCanvasView(layout, { ...view, templateMode: { collectionId: 'posts', entryId: 'e2' } })).toBe(false);
    expect(sameCanvasView(layout, { ...view, templateMode: { collectionId: 'posts', entryId: 'e1', archive: true } })).toBe(false);
    // Another collection's layout on an entry of the same ID, or its index.
    expect(sameCanvasView(layout, { ...view, templateMode: { collectionId: 'news', entryId: 'e1' } })).toBe(false);
    const index = { ...view, templateMode: { collectionId: 'posts', entryId: null, archive: true as const } };
    expect(sameCanvasView(index, { ...view, templateMode: { collectionId: 'news', entryId: null, archive: true as const } })).toBe(false);
    expect(sameCanvasView(view, { ...view, snapshot: { state: { manifest: { editingMode: 'content' } } } })).toBe(false);
  });
});
