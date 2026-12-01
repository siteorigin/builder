/**
 * The dialogs and modals name their controls with the app's tooltip (#2973), never a native `title` attribute: that one
 * shows only after the OS delay, never on keyboard focus. Component props named `title` (a modal's heading, a part's,
 * a row's) are not attributes; an iframe's title is its accessible name. Read from source, so a control added to one of
 * these files with a `title` fails here.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const FILES = [
  'panels/Dialogs.tsx',
  'panels/SourceDialog.tsx',
  'panels/SavedVersions.tsx',
  'components/ProjectDialogs.tsx',
  'panels/ExportModal.tsx',
  'panels/SourceModal.tsx',
  'panels/SettingsModal.tsx',
  'panels/CollectionSchemaDialog.tsx',
  'panels/CropRotateDialog.tsx',
  'panels/ImportReview.tsx',
  'panels/PostImportReview.tsx',
  'panels/RemovalReview.tsx',
  'panels/RecordImportDialog.tsx',
  'panels/TableImportDialog.tsx',
  'panels/LocalModelSettings.tsx',
  'components/ConfirmDialog.tsx'
];
/** Components whose `title` is a heading or a name, not a DOM attribute. */
const PROP_TITLES = new Set(['Modal', 'Part', 'FoldHead', 'PageList', 'Dialog']);

/** The JSX opening tags of a source, each with its `title=` attribute if it has one. */
function titled(source: string): Array<{ tag: string; line: number }> {
  const found: Array<{ tag: string; line: number }> = [];
  const open = /<([A-Za-z][\w.]*)((?:[^<>{}"'`]|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}|"[^"]*"|'[^']*'|`[^`]*`)*)>/g;
  for (const m of source.matchAll(open)) {
    // Only the tag's own attributes: what sits inside braces (a nested element's props) is another tag's.
    if (!/(^|\s)title=/.test(m[2].replace(/\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}/g, '{}'))) continue;
    found.push({ tag: m[1], line: source.slice(0, m.index).split('\n').length });
  }
  return found;
}

describe('dialog and modal controls', () => {
  for (const file of FILES) {
    it(`${file} sets no native title attribute`, () => {
      const source = readFileSync(resolve('src/renderer/src', file), 'utf8');
      const attributes = titled(source).filter((t) => !PROP_TITLES.has(t.tag) && t.tag !== 'iframe');
      expect(attributes).toEqual([]);
    });
  }

  it('reads titles on elements the check is for', () => {
    expect(titled('<button className="a" title={`Go ${n}`} onClick={() => f({ a: 1 })}>x</button>')).toEqual([{ tag: 'button', line: 1 }]);
    expect(titled('<Modal title="History" icon={<History />} onClose={() => go()}>')).toEqual([{ tag: 'Modal', line: 1 }]);
    expect(titled('<span className="a">title=</span>')).toEqual([]);
    expect(titled('<Fold open summary={<FoldHead title="Record" />}>')).toEqual([]);
  });
});
