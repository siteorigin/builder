/**
 * "Rewrite the main heading" in Get started (#4044) focused the heading at caret index 0, so typing prepended onto the
 * starter text. Revealing a field now selects what its text control holds, so typing replaces it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

class FakeTextArea {
  selected = false;
  focused = false;
  focus() {
    this.focused = true;
  }
  select() {
    this.selected = true;
  }
}

afterEach(() => vi.unstubAllGlobals());

describe('revealField', () => {
  it('selects the existing text of the control it focuses', async () => {
    vi.stubGlobal('HTMLInputElement', class {});
    vi.stubGlobal('HTMLTextAreaElement', FakeTextArea);
    vi.stubGlobal('getComputedStyle', () => ({ display: 'block' }));
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    const area = new FakeTextArea();
    const slot = {
      scrollIntoView() {},
      offsetWidth: 0,
      classList: { add() {}, remove() {} },
      querySelector: () => area,
      matches: () => false
    };
    const { revealField } = await import('../../src/renderer/src/lib/field-reveal');
    revealField(slot as unknown as HTMLElement, 'text');
    expect(area.focused).toBe(true);
    expect(area.selected).toBe(true);
  });
});
