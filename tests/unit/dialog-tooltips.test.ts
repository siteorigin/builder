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
  'components/DesignGallery.tsx',
  'components/DesignShortlist.tsx',
  'components/StarterPicture.tsx',
  'components/ThemesView.tsx',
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
  'panels/UrlImportDialog.tsx',
  'panels/LocalModelSettings.tsx',
  'components/ConfirmDialog.tsx'
];
/** Components whose `title` is a heading or a name, not a DOM attribute. */
const PROP_TITLES = new Set(['Modal', 'Part', 'FoldHead', 'PageList', 'Dialog', 'SettingsPage', 'SettingsGroup', 'ShortcutsSection']);

/**
 * Every JSX element with a `title=` attribute of its own. Each opening tag is read to its closing `>`, past the braces
 * and strings of its props, and the scan goes on from the tag's name, so an element inside a prop (a footer's button)
 * is read as well.
 */
function titled(source: string): Array<{ tag: string; line: number }> {
  const found: Array<{ tag: string; line: number }> = [];
  for (const m of source.matchAll(/<([A-Za-z][\w.]*)(?=[\s/>])/g)) {
    let i = m.index + m[0].length;
    let depth = 0;
    let quote = '';
    let own = '';
    for (; i < source.length; i++) {
      const c = source[i];
      if (quote) {
        if (c === '\\' && quote !== '"') i++;
        else if (c === quote) quote = '';
        continue;
      }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '>' && depth === 0) break;
      if (depth === 0 && c !== '}' && c !== '"' && c !== "'" && c !== '`') own += c;
    }
    if (/(^|\s)title=/.test(own)) found.push({ tag: m[1], line: source.slice(0, m.index).split('\n').length });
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
    expect(titled('<Fold open summary={<FoldHead title="Record" />}>')).toEqual([{ tag: 'FoldHead', line: 1 }]);
    expect(titled('<Modal onClose={f} footer={<button title="Save">Save</button>}>')).toEqual([{ tag: 'button', line: 1 }]);
    expect(titled('<a href="https://x.test/?a>b" title={t}>x</a>')).toEqual([{ tag: 'a', line: 1 }]);
  });
});
