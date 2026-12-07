/**
 * "Rewrite the main heading" in Get started (#4044) focused the heading at caret index 0, so typing prepended onto the
 * starter text. Revealing a field now selects what its input or textarea holds, so typing replaces it.
 */
import { describe, expect, it } from 'vitest';
import { selectContents } from '../../src/renderer/src/lib/select-contents';

describe('selectContents', () => {
  it('selects the text of an input or a textarea', () => {
    let selected = 0;
    selectContents({ select: () => void selected++ });
    expect(selected).toBe(1);
  });

  it('leaves an input with nothing to select, an editable element, a button and a missing control alone', () => {
    expect(() =>
      selectContents({
        select: () => {
          throw new Error('InvalidStateError');
        }
      })
    ).not.toThrow();
    expect(() => selectContents({})).not.toThrow();
    expect(() => selectContents(null)).not.toThrow();
    expect(() => selectContents(undefined)).not.toThrow();
  });
});
