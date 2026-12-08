/**
 * Edit → Paste and Match Style (#2220, #4519): the surface that has the focus and reads Markdown pasted as plain text
 * (the Posts writer, text edited on the canvas) takes it and puts the words in as written; with none, the browser's own
 * Paste and Match Style runs.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.fn(() => Promise.resolve());
vi.mock('../../src/renderer/src/store', () => ({ api: { edit: { pasteAndMatchStyle: () => native() } } }));

const { pasteAndMatchStyle, setPlainPaste } = await import('../../src/renderer/src/lib/plain-paste');

describe('Paste and Match Style', () => {
  beforeEach(() => native.mockClear());

  it('goes to the surface that takes it, and to the browser when none does', () => {
    const writer = vi.fn(() => false);
    const canvas = vi.fn(() => true);
    const offWriter = setPlainPaste(writer);
    const offCanvas = setPlainPaste(canvas);
    pasteAndMatchStyle();
    expect(writer).toHaveBeenCalledTimes(1);
    expect(canvas).toHaveBeenCalledTimes(1);
    expect(native).not.toHaveBeenCalled();

    offCanvas();
    pasteAndMatchStyle();
    expect(canvas).toHaveBeenCalledTimes(1);
    expect(native).toHaveBeenCalledTimes(1);

    offWriter();
    offWriter();
    pasteAndMatchStyle();
    expect(writer).toHaveBeenCalledTimes(2);
    expect(native).toHaveBeenCalledTimes(2);
  });

  it('keeps one surface’s registration when the same paste is registered twice and one is taken back', () => {
    const paste = vi.fn(() => true);
    const first = setPlainPaste(paste);
    const second = setPlainPaste(paste);
    first();
    pasteAndMatchStyle();
    expect(paste).toHaveBeenCalledTimes(1);
    expect(native).not.toHaveBeenCalled();
    second();
  });
});
