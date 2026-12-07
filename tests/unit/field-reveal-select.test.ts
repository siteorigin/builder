/**
 * "Rewrite the main heading" in Get started (#4044) focused the heading at caret index 0, so typing prepended onto the
 * starter text. Revealing a field now selects what its text control holds, so typing replaces it.
 */
import { describe, expect, it } from 'vitest';
import { selectContents } from '../../src/renderer/src/lib/select-contents';

const calls: string[] = [];
const doc = {
  createRange: () => ({ selectNodeContents: () => void calls.push('range') }),
  defaultView: { getSelection: () => ({ removeAllRanges: () => void calls.push('clear'), addRange: () => void calls.push('add') }) }
};

describe('selectContents', () => {
  it('selects the text of an input or a textarea', () => {
    let selected = false;
    selectContents({ select: () => void (selected = true), ownerDocument: doc });
    expect(selected).toBe(true);
  });

  it('selects the contents of an editable element, such as a rich-text heading', () => {
    calls.length = 0;
    selectContents({ isContentEditable: true, ownerDocument: doc });
    expect(calls).toEqual(['range', 'clear', 'add']);
  });

  it('leaves a button or a missing control alone', () => {
    calls.length = 0;
    selectContents({ isContentEditable: false, ownerDocument: doc });
    selectContents(null);
    expect(calls).toEqual([]);
  });
});
