/**
 * Comparing the versions of a file in conflict in Project health (#739): a conflict an AI request's rollback left
 * shows what the request tried to save beside the other two, and the check before a choice covers all three.
 */
import { describe, expect, it } from 'vitest';
import {
  conflictPanes,
  diffCaption,
  fixLines,
  lineDiff,
  duplicateMembers,
  mergeDiff,
  mergedRows,
  mergedText,
  mergeHunkLines,
  mergeHunks,
  sameVersions,
  savedCopyDay,
  savedCopyLabel,
  shownVersions
} from '../../src/renderer/src/lib/conflict-versions';

const before = { state: 'text' as const, text: '{ "name": "Persist" }' };
const disk = { state: 'text' as const, text: '{ "name": "Persist", "description": "Edited by hand" }' };
const attempted = { state: 'text' as const, text: '{ "name": "AI name" }' };

describe('comparing the versions of a file in conflict', () => {
  it('shows three labelled panes for a conflict an AI rollback left', () => {
    expect(conflictPanes('canonical', { builder: before, disk, attempted })).toEqual([
      { key: 'builder', label: 'SiteOrigin Studio’s version, from before the AI request', version: before },
      { key: 'disk', label: 'The file on disk now, edited outside SiteOrigin Studio', version: disk },
      { key: 'attempted', label: 'The version the AI request tried to save (shown only, not a choice)', version: attempted }
    ]);
  });

  it('shows a file the run created or deleted as missing in the version that has none', () => {
    const created = conflictPanes('canonical', { builder: { state: 'missing' }, disk, attempted });
    expect(created.map((p) => p.version)).toEqual([{ state: 'missing' }, disk, attempted]);
    const deleted = conflictPanes('canonical', { builder: before, disk, attempted: { state: 'missing' } });
    expect(deleted.map((p) => [p.key, p.version])).toEqual([
      ['builder', before],
      ['disk', disk],
      ['attempted', { state: 'missing' }]
    ]);
  });

  it('shows the two versions it always has, with the same labels, for every other conflict', () => {
    expect(conflictPanes('canonical', { builder: before, disk })).toEqual([
      { key: 'builder', label: 'SiteOrigin Studio’s version', version: before },
      { key: 'disk', label: 'The file on disk, edited outside SiteOrigin Studio', version: disk }
    ]);
    expect(conflictPanes('generated', { builder: before, disk }).map((p) => p.label)).toEqual([
      'SiteOrigin Studio’s version, made from your pages',
      'The file on disk, edited outside SiteOrigin Studio'
    ]);
  });

  it('chooses nothing when any version shown changed, the attempted one included', () => {
    const shown = { builder: before, disk, attempted };
    expect(sameVersions(shown, { builder: before, disk, attempted: { ...attempted } })).toBe(true);
    expect(sameVersions(shown, { builder: before, disk, attempted: { state: 'unreadable' } })).toBe(false);
    expect(sameVersions(shown, { builder: before, disk })).toBe(false);
    expect(sameVersions(shown, { builder: before, disk: { state: 'missing' }, attempted })).toBe(false);
    expect(sameVersions({ builder: before, disk }, { builder: before, disk })).toBe(true);
    expect(sameVersions({ builder: before, disk }, { builder: before, disk, attempted })).toBe(false);
    // Text that changed while the state did not, in any version.
    expect(sameVersions(shown, { builder: { ...before, text: 'other' }, disk, attempted })).toBe(false);
    expect(sameVersions(shown, { builder: before, disk, attempted: { ...attempted, text: 'other' } })).toBe(false);
  });

  it('keeps the attempted version of a compare answer only when the answer has one', () => {
    expect(shownVersions({ builder: before, disk, attempted })).toEqual({ builder: before, disk, attempted });
    expect(shownVersions({ builder: before, disk })).toEqual({ builder: before, disk });
    expect('attempted' in shownVersions({ builder: before, disk, attempted: undefined })).toBe(false);
  });

  it('labels a saved copy of the attempted version as the AI’s', () => {
    expect(savedCopyLabel({ side: 'attempted' })).toBe('The AI request’s attempted version');
    expect(savedCopyLabel({ side: 'attempted', removed: true })).toBe('The AI request’s attempted version, which removed the file');
    expect(savedCopyLabel({ side: 'external' })).toBe('The file as edited outside SiteOrigin Studio');
    expect(savedCopyLabel({ side: 'builder' })).toBe('SiteOrigin Studio’s version');
  });
});

describe('marking what differs between two versions', () => {
  it('marks the changed line on each side, and nothing else', () => {
    const a = '{\n  "title": "About",\n  "route": "/about/"\n}';
    const b = '{\n  "title": "About the studio",\n  "route": "/about/"\n}';
    expect([...lineDiff(a, b).changed]).toEqual([1]);
    expect([...lineDiff(b, a).changed]).toEqual([1]);
    // A line replaced is a change on both sides, not also a gap.
    expect(lineDiff(a, b)).toEqual({ changed: new Set([1]), gaps: new Set(), missing: 0, approximate: false });
    expect(lineDiff(a, a)).toEqual({ changed: new Set(), gaps: new Set(), missing: 0, approximate: false });
  });

  it('says where the other version has lines this one lacks, rather than that nothing differs', () => {
    const short = 'one\nthree';
    const long = 'one\ntwo\nthree';
    expect(lineDiff(long, short)).toMatchObject({ changed: new Set([1]), missing: 0 });
    expect(lineDiff(short, long)).toEqual({ changed: new Set(), gaps: new Set([1]), missing: 1, approximate: false });
    // Lines only at the end of the other version: the gap is after the last line.
    expect(lineDiff('one', 'one\ntwo')).toMatchObject({ gaps: new Set([1]), missing: 1 });
  });

  it('marks the whole middle, and says so, when the versions are too long to match line by line', () => {
    const many = (tag: string) => ['same', ...Array.from({ length: 2100 }, (_, i) => `${tag}${i}`), 'end'].join('\n');
    const d = lineDiff(many('a'), many('b'));
    expect(d.approximate).toBe(true);
    expect(d.changed.size).toBe(2100);
    expect(d.changed.has(0)).toBe(false);
    // Said as where it starts, never as an exact count, and without spreading the marked lines.
    expect(diffCaption(d)).toBe('Differs from line 2');
    const huge = (tag: string) => Array.from({ length: 200_000 }, (_, i) => `${tag}${i}`).join('\n');
    expect(diffCaption(lineDiff(huge('a'), huge('b')))).toBe('Differs from line 1');
  });

  it('captions both what differs here and what is only in the other version', () => {
    expect(diffCaption(lineDiff('a\nx\nc', 'a\ny\nc'))).toBe('1 line differs');
    expect(diffCaption(lineDiff('a\nx\nc', 'a\ny\nc\nd\ne'))).toBe('1 line differs, and 2 lines only in the other version');
    expect(diffCaption(lineDiff('a\nc', 'a\nb\nc'), 'SiteOrigin Studio’s version')).toBe('A line only in SiteOrigin Studio’s version');
    expect(diffCaption(lineDiff('a', 'a'))).toBe('Same as the other version');
  });
});

describe('the day a saved copy is listed under', () => {
  const now = new Date(2026, 10, 27, 9, 30).getTime();
  it('says Today and Yesterday by the calendar day, not the last 24 hours', () => {
    expect(savedCopyDay(new Date(2026, 10, 27, 0, 5).getTime(), now)).toBe('Today');
    expect(savedCopyDay(new Date(2026, 10, 26, 23, 55).getTime(), now)).toBe('Yesterday');
    expect(savedCopyDay(new Date(2026, 10, 26, 0, 1).getTime(), now)).toBe('Yesterday');
  });
  it('names an earlier day by its date, with the year only when it is not this one', () => {
    expect(savedCopyDay(new Date(2026, 9, 24, 12).getTime(), now)).not.toMatch(/2026/);
    expect(savedCopyDay(new Date(2025, 9, 24, 12).getTime(), now)).toMatch(/2025/);
  });
});

describe('showing what a fix changes (#4118)', () => {
  it('lists each line taken out, then each line put in, with its line number in its own version', () => {
    const { lines, more } = fixLines('a\nb\nc\nd', 'a\nB\nc\nd\ne');
    expect(lines.map((l) => [l.kind, l.line, l.text])).toEqual([
      ['removed', 2, 'b'],
      ['added', 2, 'B'],
      ['added', 5, 'e']
    ]);
    expect(lines.map((l) => l.gap)).toEqual([true, false, true]);
    expect(more).toBe(0);
  });

  it('shows a moved line as taken out and put back, never skipping it', () => {
    const { lines } = fixLines('a\nb', 'b\na');
    const removed = lines.filter((l) => l.kind === 'removed').map((l) => l.text);
    const added = lines.filter((l) => l.kind === 'added').map((l) => l.text);
    expect(removed).toHaveLength(1);
    expect(added).toEqual(removed);
  });

  it('shows nothing for the same code, whatever its line endings', () => {
    expect(fixLines('a\r\nb', 'a\nb').lines).toEqual([]);
  });

  it('counts the changed lines past what it lists', () => {
    const many = Array.from({ length: 100 }, (_, i) => `x${i}`).join('\n');
    const { lines, more } = fixLines('', many);
    expect(lines).toHaveLength(80);
    expect(more).toBe(20);
    expect(fixLines('', many, Infinity)).toMatchObject({ more: 0, added: 100, removed: 0 });
    // No code before is no lines, not one empty line taken out (#4549).
    expect(fixLines('', many, Infinity).lines).toHaveLength(100);
    expect(fixLines('', many, Infinity).lines.every((l) => l.kind === 'added')).toBe(true);
  });

  it('says when the code is too long to compare line by line', () => {
    const body = Array.from({ length: 2001 }, (_, i) => `x${i}`);
    const { approximate, more, lines } = fixLines(['a', ...body, 'z'].join('\n'), ['A', ...body, 'Z'].join('\n'));
    expect(approximate).toBe(true);
    expect(lines.length + more).toBe(2 * 2003);
    expect(fixLines('a\nb', 'a\nc').approximate).toBe(false);
  });
});

describe('merging a conflict difference by difference (#4624)', () => {
  const text = (t: string) => ({ state: 'text' as const, text: t });
  const merge = (a: string, b: string) => mergeDiff('canonical', { builder: text(a), disk: text(b) })!;
  const builderText = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';
  const diskText = 'one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\n';

  it('splits the two versions into the differences a merge chooses between', () => {
    const d = merge(builderText, diskText);
    expect(d.hunks).toHaveLength(2);
    expect(mergeHunkLines(d)).toEqual([
      { builder: ['two'], disk: ['TWO'] },
      { builder: [], disk: ['eight'] }
    ]);
  });

  it('makes the file from each difference’s pick, SiteOrigin Studio’s lines before the disk’s for both', () => {
    const d = merge(builderText, diskText);
    expect(mergedText(d, ['builder', 'builder'])).toBe(builderText);
    expect(mergedText(d, ['disk', 'disk'])).toBe(diskText);
    expect(mergedText(d, ['builder', 'disk'])).toBe('one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n');
    expect(mergedText(d, ['both', 'builder'])).toBe('one\ntwo\nTWO\nthree\nfour\nfive\nsix\nseven\n');
    expect(mergedText(d, ['disk', 'both'])).toBe(diskText);
    // A difference without a pick takes SiteOrigin Studio's lines.
    expect(mergedText(d, [])).toBe(builderText);
  });

  it('merges a deletion, an insertion and empty text', () => {
    const d = merge('a\nb\nc\n', 'a\nc\nd\n');
    expect(mergeHunkLines(d)).toEqual([
      { builder: ['b'], disk: [] },
      { builder: [], disk: ['d'] }
    ]);
    expect(mergedText(d, ['disk', 'disk'])).toBe('a\nc\nd\n');
    expect(mergedText(d, ['builder', 'disk'])).toBe('a\nb\nc\nd\n');
    expect(mergedText(d, ['disk', 'builder'])).toBe('a\nc\n');
    const empty = merge('', 'new\n');
    expect(mergedText(empty, ['builder'])).toBe('');
    expect(mergedText(empty, ['both'])).toBe('new\n');
    // Blank lines are lines like any other.
    expect(mergedText(merge('a\n\nb\n', 'a\nb\n'), ['builder'])).toBe('a\n\nb\n');
  });

  it('keeps a last line without a newline from running into the next', () => {
    expect(mergedText(merge('a\n', 'b'), ['both'])).toBe('a\nb');
    expect(mergedText(merge('b', 'a\n'), ['both'])).toBe('b\na\n');
    // A line chosen brings its own ending, the last one too.
    const d = merge('x\ny\n', 'x\nz');
    expect(mergeHunkLines(d)).toEqual([{ builder: ['y'], disk: ['z'] }]);
    expect(mergedText(d, ['builder'])).toBe('x\ny\n');
    expect(mergedText(d, ['disk'])).toBe('x\nz');
    expect(mergedText(d, ['both'])).toBe('x\ny\nz');
    // Differing only in whether the last line ends in a newline: nothing to choose line by line, so it is settled whole.
    expect(mergeDiff('canonical', { builder: text('x\ny\n'), disk: text('x\ny') })).toBeNull();
  });

  it('matches CRLF lines with LF lines by their text, keeping each line’s own ending', () => {
    const a = 'a\nb\nc\nd\n';
    const b = 'a\r\nB\r\nc\r\nd\r\n';
    const d = merge(a, b);
    expect(mergeHunkLines(d)).toEqual([{ builder: ['b'], disk: ['B'] }]);
    // Every difference from one side is that version exactly.
    expect(mergedText(d, ['builder'])).toBe(a);
    expect(mergedText(d, ['disk'])).toBe(b);
    // Mixed, the shared lines are the disk's.
    expect(mergedText(d, ['both'])).toBe('a\r\nb\nB\r\nc\r\nd\r\n');
    const crlf = merge('a\r\nb\r\nc', 'a\r\nB\r\nc');
    expect(mergedText(crlf, ['both'])).toBe('a\r\nb\r\nB\r\nc');
  });

  it('leaves to the whole-file choices what can’t be merged by difference', () => {
    const builder = text(builderText);
    expect(mergeDiff('generated', { builder, disk: text(diskText) })).toBeNull();
    expect(mergeDiff('canonical', { builder, disk: { state: 'missing' } })).toBeNull();
    expect(mergeDiff('canonical', { builder, disk: { state: 'binary' } })).toBeNull();
    expect(mergeDiff('canonical', { builder, disk: { state: 'too-large' } })).toBeNull();
    expect(mergeDiff('canonical', { builder, disk: { state: 'unreadable' } })).toBeNull();
    expect(mergeDiff('canonical', { builder: { state: 'missing' }, disk: text(diskText) })).toBeNull();
    expect(mergeDiff('canonical', { builder, disk: undefined })).toBeNull();
    // Text holding a NUL byte is not merged line by line.
    expect(mergeDiff('canonical', { builder: text('a\u0000\n'), disk: text('b\n') })).toBeNull();
    expect(mergeDiff('canonical', { builder: text('a\n'), disk: text('b\u0000\n') })).toBeNull();
    // The same text, or the same lines with other endings: nothing to choose between line by line.
    expect(mergeDiff('canonical', { builder, disk: text(builderText) })).toBeNull();
    expect(mergeDiff('canonical', { builder, disk: text(builderText.replace(/\n/g, '\r\n')) })).toBeNull();
    // Too long to match line by line: only the whole files can be chosen.
    const long = (tag: string) => Array.from({ length: 3000 }, (_, i) => `${tag}${i}`).join('\n');
    expect(mergeDiff('canonical', { builder: text(long('a')), disk: text(long('b')) })).toBeNull();
  });
});

describe('showing a merge in the editor’s terms (#6862)', () => {
  const text = (t: string) => ({ state: 'text' as const, text: t });
  const merge = (a: string, b: string) => mergeDiff('canonical', { builder: text(a), disk: text(b) })!;
  const doc = (...l: string[]) => l.join('\n') + '\n';

  it('names each difference by the field it sets, shows its words, and takes off the indentation both sides share', () => {
    const d = merge(
      doc(
        '{',
        '  "title": "About",',
        '  "seo": {',
        '    "description": "Meet the team"',
        '  },',
        '  "props": {',
        '    "heading": "Fifteen years"',
        '  }',
        '}'
      ),
      doc(
        '{',
        '  "title": "About the studio",',
        '  "seo": {',
        '    "description": "London architects"',
        '  },',
        '  "props": {',
        '    "heading": "Your first meeting"',
        '  }',
        '}'
      )
    );
    const hunks = mergeHunks(d);
    expect(hunks.map((h) => h.name)).toEqual(['Title', 'Search description', 'Heading']);
    expect(hunks.map((h) => h.values)).toEqual([
      { builder: 'About', disk: 'About the studio' },
      { builder: 'Meet the team', disk: 'London architects' },
      { builder: 'Fifteen years', disk: 'Your first meeting' }
    ]);
    expect(hunks[1].builder).toEqual(['"description": "Meet the team"']);
    expect(hunks[1].disk).toEqual(['"description": "London architects"']);
  });

  it('offers Both only where each side sets something the other does not', () => {
    // One title on each side: both lines would leave the page one title, the last, so Both is not offered.
    expect(mergeHunks(merge(doc('{', '  "title": "A",', '  "x": 1', '}'), doc('{', '  "title": "B",', '  "x": 1', '}')))[0].both).toBe(
      false
    );
    // Different fields: both can be kept, and each side's are named with their words.
    const fields = mergeHunks(
      merge(
        doc('{', '  "heading": "H",', '  "secondaryLabel": "",', '  "x": 1', '}'),
        doc('{', '  "heading": "H",', '  "lead": "We reply",', '  "x": 1', '}')
      )
    )[0];
    expect(fields.both).toBe(true);
    expect(fields.name).toBe('Secondary label and lead');
    expect(fields.values).toBeNull();
    expect(fields.fields).toEqual({ builder: [{ name: 'Secondary label', value: '' }], disk: [{ name: 'Lead', value: 'We reply' }] });
    // A side with nothing: Both is the other side, so it is not offered.
    expect(mergeHunks(merge(doc('{', '  "x": 1', '}'), doc('{', '  "lead": "New",', '  "x": 1', '}')))[0].both).toBe(false);
    // A new item added whole on each side: their members belong to the new items, not to one object, so both can be
    // kept (written by hand, so its lines are indented differently and no line matches).
    const items = mergeHunks(
      merge(
        doc('{', '  "people": [', '    "Hannah",', '    {', '      "name": "Marcus"', '    }', '  ]', '}'),
        doc('{', '  "people": [', '    "Hannah",', '      {', '        "name": "Sofia"', '      }', '  ]', '}')
      )
    );
    expect(items).toHaveLength(1);
    expect(items[0].both).toBe(true);
  });

  it('lays out the merged file line by line with the difference and side each changed line came from', () => {
    const d = merge(doc('a', 'B1', 'c', 'D1', 'e'), doc('a', 'B2', 'c', 'e'));
    expect(mergedRows(d, ['both', 'builder'])).toEqual([
      { text: 'a', hunk: null, side: null },
      { text: 'B1', hunk: 0, side: 'builder' },
      { text: 'B2', hunk: 0, side: 'disk' },
      { text: 'c', hunk: null, side: null },
      { text: 'D1', hunk: 1, side: 'builder' },
      { text: 'e', hunk: null, side: null }
    ]);
    // A pick that keeps no lines still has its place, marked, and it is not a line of the file.
    const rows = mergedRows(d, ['disk', 'disk']);
    expect(rows).toEqual([
      { text: 'a', hunk: null, side: null },
      { text: 'B2', hunk: 0, side: 'disk' },
      { text: 'c', hunk: null, side: null },
      { text: '', hunk: 1, side: null, empty: true },
      { text: 'e', hunk: null, side: null }
    ]);
    expect(
      rows
        .filter((r) => !r.empty)
        .map((r) => r.text)
        .join('\n') + '\n'
    ).toBe(mergedText(d, ['disk', 'disk']));
  });

  it('finds a field set twice in one object, with the lines that set it', () => {
    expect(duplicateMembers('{\n  "title": "About",\n  "route": "/",\n  "title": "About the studio"\n}\n')).toEqual([
      { key: 'title', name: 'Title', path: '', lines: [1, 3] }
    ]);
    // Where the object is, by keys and item numbers, so the same one is found in another text; a key may end its line
    // before its colon, and keeps its own line.
    expect(
      duplicateMembers('{\n  "sections": [\n    {},\n    { "props": {\n      "lead": "A",\n      "lead"\n        : "B"\n    } }\n  ]\n}')
    ).toEqual([{ key: 'lead', name: 'Lead', path: '/sections/1/props', lines: [4, 5] }]);
    // The same key in two objects, or in an array's items, or inside a string, is not set twice.
    expect(
      duplicateMembers(
        '{\n  "a": { "title": "x" },\n  "b": { "title": "y" },\n  "c": [{ "k": 1 }, { "k": 2 }],\n  "d": "\\"title\\": 1"\n}'
      )
    ).toEqual([]);
  });
});
