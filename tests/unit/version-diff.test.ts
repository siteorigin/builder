/** A saved version's review, line by line (#4620): the rows a file's diff shows, and how a file that isn't text is said. */
import { describe, expect, it } from 'vitest';
import { DIFF_LINES, sideSummary, versionLineDiff } from '../../src/renderer/src/lib/version-diff';

const lines = (n: number, word = 'line') => Array.from({ length: n }, (_, i) => `${word} ${i + 1}`).join('\n');

describe('a saved version’s diff rows', () => {
  it('marks what restoring removes and adds, with unchanged lines around them and the rest counted', () => {
    const now = lines(20).replace('line 10', 'line ten');
    const d = versionLineDiff(now, lines(20));
    expect(d).toMatchObject({ removed: 1, added: 1, hidden: 0, approximate: false, tooLong: false });
    expect(d.rows).toEqual([
      { kind: 'skipped', lines: 6 },
      { kind: 'same', text: 'line 7', line: 7 },
      { kind: 'same', text: 'line 8', line: 8 },
      { kind: 'same', text: 'line 9', line: 9 },
      { kind: 'removed', text: 'line ten', line: 10 },
      { kind: 'added', text: 'line 10', line: 10 },
      { kind: 'same', text: 'line 11', line: 11 },
      { kind: 'same', text: 'line 12', line: 12 },
      { kind: 'same', text: 'line 13', line: 13 },
      { kind: 'skipped', lines: 7 }
    ]);
  });

  it('keeps short runs of unchanged lines whole rather than counting them', () => {
    const d = versionLineDiff('a\nb\nc\nd\ne', 'A\nb\nc\nd\nE');
    expect(d.rows.map((r) => r.kind)).toEqual(['removed', 'added', 'same', 'same', 'same', 'removed', 'added']);
  });

  it('shows every line of a file one side doesn’t have, and no line for the empty side', () => {
    expect(versionLineDiff('', 'one\ntwo\n')).toMatchObject({
      removed: 0,
      added: 2,
      rows: [
        { kind: 'added', text: 'one', line: 1 },
        { kind: 'added', text: 'two', line: 2 }
      ]
    });
    expect(versionLineDiff('gone\n', '')).toMatchObject({ removed: 1, added: 0, rows: [{ kind: 'removed', text: 'gone', line: 1 }] });
  });

  it('reads a final line break as the end of the last line, not a line of its own', () => {
    // The same two lines either way: nothing removed or added, and the lines counted.
    expect(versionLineDiff('a\nb\n', 'a\nb')).toMatchObject({ removed: 0, added: 0, rows: [{ kind: 'skipped', lines: 2 }] });
    expect(versionLineDiff('a\nb', 'a\nc\n')).toMatchObject({ removed: 1, added: 1 });
  });

  it('keeps the unchanged lines beside a line added at either end of the file', () => {
    expect(versionLineDiff('a\nb\nc', 'new\na\nb\nc').rows).toEqual([
      { kind: 'added', text: 'new', line: 1 },
      { kind: 'same', text: 'a', line: 1 },
      { kind: 'same', text: 'b', line: 2 },
      { kind: 'same', text: 'c', line: 3 }
    ]);
    expect(versionLineDiff(lines(5), `${lines(5)}\nend`).rows).toEqual([
      { kind: 'skipped', lines: 2 },
      { kind: 'same', text: 'line 3', line: 3 },
      { kind: 'same', text: 'line 4', line: 4 },
      { kind: 'same', text: 'line 5', line: 5 },
      { kind: 'added', text: 'end', line: 6 }
    ]);
  });

  it('numbers each side’s lines on its own side once the two have drifted apart', () => {
    const d = versionLineDiff('x\na\nb\nc\nd\ne\nf\ng\nh\ni\nlast', 'a\nb\nc\nd\ne\nf\ng\nh\ni\nLAST\nmore');
    expect(d.rows.filter((r) => r.kind !== 'same' && r.kind !== 'skipped')).toEqual([
      { kind: 'removed', text: 'x', line: 1 },
      { kind: 'removed', text: 'last', line: 11 },
      { kind: 'added', text: 'LAST', line: 10 },
      { kind: 'added', text: 'more', line: 11 }
    ]);
  });

  it('never matches a line against a side that has none', () => {
    expect(versionLineDiff('', '\nfoo')).toEqual({
      rows: [
        { kind: 'added', text: '', line: 1 },
        { kind: 'added', text: 'foo', line: 2 }
      ],
      removed: 0,
      added: 2,
      hidden: 0,
      approximate: false,
      tooLong: false
    });
    expect(versionLineDiff('foo\n\n', '')).toMatchObject({
      removed: 2,
      added: 0,
      rows: [
        { kind: 'removed', text: 'foo', line: 1 },
        { kind: 'removed', text: '', line: 2 }
      ]
    });
    expect(versionLineDiff('', '')).toMatchObject({ rows: [], removed: 0, added: 0 });
  });

  it('counts the unchanged lines past the row limit among those not shown', () => {
    const d = versionLineDiff(`${lines(10, 'gone')}\n${lines(100)}`, lines(100), 3, 12);
    expect(d.rows).toHaveLength(12);
    // Ten removed and two of the context lines shown; one context line and the 97 after it are not.
    expect(d.hidden).toBe(98);
  });

  it('shows at most the row limit, counting the changed and unchanged lines past it', () => {
    const d = versionLineDiff(lines(50, 'now'), lines(50, 'saved'), 3, 30);
    expect(d.rows).toHaveLength(30);
    expect(d.hidden).toBe(70);
    expect(d).toMatchObject({ removed: 50, added: 50 });
  });

  it('doesn’t compare files past the line limit, so a long file never holds up the panel', () => {
    const long = `a${'\n'.repeat(DIFF_LINES + 1)}b`;
    expect(versionLineDiff(long, long.replace('a', 'c'))).toEqual({
      rows: [],
      removed: 0,
      added: 0,
      hidden: 0,
      approximate: false,
      tooLong: true
    });
  });

  it('says what a side that isn’t shown as text holds, with its size', () => {
    expect(sideSummary({ state: 'missing' })).toBe('no file');
    expect(sideSummary({ state: 'binary', size: 2048 })).toBe('a file that isn’t text, 2 KB');
    expect(sideSummary({ state: 'too-large', size: 3 * 1024 * 1024 })).toBe('a file too large to compare, 3.0 MB');
    expect(sideSummary({ state: 'text', text: 'abc' })).toBe('text, 3 bytes');
    expect(sideSummary({ state: 'text', text: 'é' })).toBe('text, 2 bytes');
    expect(sideSummary({ state: 'unreadable' })).toBe('a file that couldn’t be read');
    expect(sideSummary({ state: 'binary' })).toBe('a file that isn’t text');
  });
});
