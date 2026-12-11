/**
 * The design branch on the canvas (#5406): named from whose design the site holds, as main says it, whichever
 * conversation the chat has open, with the design to go back to.
 */
import { describe, expect, it } from 'vitest';
import {
  branchName,
  canvasBranch,
  canvasBranchOf,
  canvasMayBeBranch,
  deletedBranchNote,
  restoringBranchNote,
  savingBranchNote,
  type CanvasConversation
} from '../../src/renderer/src/lib/canvas-branch';

const lineage = (parentId: string, rootId: string, ancestorIds: string[] = [], parentTitle = 'Parent') => ({
  rootId,
  parentId,
  parentTitle,
  throughMessageId: 'm1',
  turnNumber: 1,
  ancestorIds
});
const root: CanvasConversation = { id: 'c_root', title: 'Homepage' };
const fork: CanvasConversation = { id: 'c_fork', title: 'Coastal', lineage: lineage('c_root', 'c_root', [], 'Homepage') };
const deep: CanvasConversation = { id: 'c_deep', title: 'Darker', lineage: lineage('c_fork', 'c_root', ['c_root'], 'Coastal') };

describe('deletedBranchNote', () => {
  it('says the design stays and is published when the branch on the canvas is deleted, and how to go back first', () => {
    const note = deletedBranchNote('c_fork', fork, [root, fork]);
    expect(note).toContain('stays there as your site’s design, so Publish and Export will send it');
    expect(note).toContain('To go back to the main design');
    // With no main design left to go back to, it offers none.
    expect(deletedBranchNote('c_fork', fork, [fork])).not.toContain('To go back');
  });

  it('says nothing of a conversation whose design is not on the canvas, or one never forked', () => {
    expect(deletedBranchNote('c_root', fork, [root, fork])).toBeNull();
    expect(deletedBranchNote(undefined, fork, [root, fork])).toBeNull();
    expect(deletedBranchNote('c_root', root, [root, fork])).toBeNull();
  });
});

describe('canvasBranchOf', () => {
  it('names nothing while the site holds no conversation’s design, or one never forked', () => {
    expect(canvasBranchOf(undefined, null, [root, fork])).toBeNull();
    expect(canvasBranchOf('c_root', root, [root, fork])).toBeNull();
    expect(canvasBranchOf('c_root', null, [root, fork])).toBeNull();
  });

  it('names the branch whose design the site holds, whichever conversation the chat has open', () => {
    expect(canvasBranchOf('c_fork', root, [root, fork])).toEqual({
      id: 'c_fork',
      title: 'Coastal',
      back: { id: 'c_root', title: 'Homepage', main: true }
    });
    // The conversation open in the chat is the site's: its own title, as renamed since the list was read.
    expect(canvasBranchOf('c_fork', { ...fork, title: 'Coastal blues' }, [root, fork])?.title).toBe('Coastal blues');
  });

  it('goes back to the main design from a fork of a fork, or the nearest ancestor still there', () => {
    expect(canvasBranchOf('c_deep', null, [root, fork, deep])?.back).toEqual({ id: 'c_root', title: 'Homepage', main: true });
    expect(canvasBranchOf('c_deep', null, [fork, deep])?.back).toEqual({ id: 'c_fork', title: 'Coastal', main: false });
    expect(canvasBranchOf('c_deep', null, [deep])?.back).toBeNull();
  });

  it('goes back to the nearest ancestor still there, nearest first, when the main design and the parent are gone', () => {
    const a: CanvasConversation = { id: 'c_a', title: 'A', lineage: lineage('c_root', 'c_root') };
    const b: CanvasConversation = { id: 'c_b', title: 'B', lineage: lineage('c_a', 'c_root', ['c_root']) };
    const d: CanvasConversation = { id: 'c_d', title: 'D', lineage: lineage('c_c', 'c_root', ['c_b', 'c_a', 'c_root']) };
    expect(canvasBranchOf('c_d', null, [a, b, d])?.back).toEqual({ id: 'c_b', title: 'B', main: false });
    expect(canvasBranchOf('c_d', null, [a, d])?.back).toEqual({ id: 'c_a', title: 'A', main: false });
  });

  it('names an open fork before the list is read, its main design by name only when that is its parent', () => {
    expect(canvasBranchOf('c_fork', fork, null)).toEqual({
      id: 'c_fork',
      title: 'Coastal',
      back: { id: 'c_root', title: 'Homepage', main: true }
    });
    expect(canvasBranchOf('c_deep', deep, null)?.back).toEqual({ id: 'c_root', title: null, main: true });
    // Neither open nor listed: not said until it is known.
    expect(canvasBranchOf('c_fork', root, null)).toBeNull();
  });
});

describe('canvasBranch', () => {
  it('reads the list only from the opening on screen', () => {
    const s = (opening: string) => ({
      snapshot: { designOwner: 'c_fork', workspaceKey: 'w2' },
      conversation: null,
      canvasConversations: { opening, list: [root, fork] }
    });
    expect(canvasBranch(s('w2'))?.id).toBe('c_fork');
    expect(canvasBranch(s('w1'))).toBeNull();
  });

  it('takes a conversation whose lineage isn’t known yet as maybe a branch, never as the main design', () => {
    const s = (owner: string, list: CanvasConversation[] | null, open: CanvasConversation | null = null) => ({
      snapshot: { designOwner: owner, workspaceKey: 'w1' },
      conversation: open,
      canvasConversations: list ? { opening: 'w1', list } : null
    });
    // A design no conversation is known to have: maybe, whoever's chat is open.
    expect(
      canvasMayBeBranch({
        snapshot: { designUnknown: true, workspaceKey: 'w1' },
        conversation: null,
        canvasConversations: { opening: 'w1', list: [root] }
      })
    ).toBe(true);
    // Not open, and the list still on its way (or its read failed): maybe.
    expect(canvasMayBeBranch(s('c_fork', null, root))).toBe(true);
    expect(canvasMayBeBranch(s('c_fork', null))).toBe(true);
    // Listed without it: a fork made since the list was read, or one whose chat can't be read, is never taken for main.
    expect(canvasMayBeBranch(s('c_other', [root, fork], root))).toBe(true);
    // Listed as a root: the main design.
    expect(canvasMayBeBranch(s('c_root', [root, fork], null))).toBe(false);
    // A list from another opening is not this one's.
    expect(
      canvasMayBeBranch({
        snapshot: { designOwner: 'c_root', workspaceKey: 'w2' },
        conversation: null,
        canvasConversations: { opening: 'w1', list: [root] }
      })
    ).toBe(true);
    // Known: a fork is, the main design isn't.
    expect(canvasMayBeBranch(s('c_fork', [root, fork], root))).toBe(true);
    expect(canvasMayBeBranch(s('c_root', [root, fork]))).toBe(false);
    expect(canvasMayBeBranch(s('c_root', null, root))).toBe(false);
    expect(canvasMayBeBranch({ snapshot: { workspaceKey: 'w1' }, conversation: null, canvasConversations: null })).toBe(false);
  });

  it('names an untitled branch in words', () => {
    expect(branchName({ title: 'Coastal' })).toBe('“Coastal”');
    expect(branchName({ title: ' Coastal ' })).toBe('“Coastal”');
    expect(branchName({ title: '  ' })).toBe('an untitled branch');
  });
});

describe('savingBranchNote and restoringBranchNote (#5438)', () => {
  it('name the branch on the canvas, and that restoring changes it without switching conversations', () => {
    expect(savingBranchNote({ title: 'Coastal' }, true)).toBe(
      'A version saved now holds the design branch “Coastal”, which the canvas shows.'
    );
    expect(restoringBranchNote({ title: 'Coastal' }, true)).toBe(
      'Restoring it changes the design branch “Coastal”, which the canvas shows, without switching conversations.'
    );
    expect(savingBranchNote({ title: '  ' }, true)).toBe('A version saved now holds an untitled design branch, which the canvas shows.');
    expect(restoringBranchNote({ title: '' }, false)).toBe(
      'Restoring it changes an untitled design branch, which the canvas shows, without switching conversations.'
    );
  });

  it('say the design may be a branch’s while whose it is isn’t known, and nothing for the main design', () => {
    expect(savingBranchNote(null, true)).toContain('which may be a design branch’s');
    expect(restoringBranchNote(null, true)).toContain('which may be a design branch’s, without switching conversations');
    expect(savingBranchNote(null, false)).toBeNull();
    expect(restoringBranchNote(null, false)).toBeNull();
  });
});
