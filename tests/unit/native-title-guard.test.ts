/**
 * The toolbar, the status bar, the panel edges and headers and the window's menu button name their controls with the
 * app's tooltip (#2961), never a native `title` attribute (#2967). A `title` on an HTML element is the browser's own
 * tooltip: slow, unstyled, without keycaps, and not shown to the keyboard. (`title` as a prop of a component, such as a
 * dialog or a group's heading, is not that.)
 */
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import editor from '../../src/renderer/src/Editor.tsx?raw';
import menuButton from '../../src/renderer/src/components/WindowMenuButton.tsx?raw';
import publish from '../../src/renderer/src/panels/PublishChanges.tsx?raw';
import remote from '../../src/renderer/src/panels/RemoteSession.tsx?raw';
import share from '../../src/renderer/src/panels/SharePopover.tsx?raw';
import statusBar from '../../src/renderer/src/panels/StatusBar.tsx?raw';
import stylePaste from '../../src/renderer/src/panels/StylePaste.tsx?raw';
import toolbar from '../../src/renderer/src/panels/Toolbar.tsx?raw';

/** Every HTML element in `source` that carries a `title` attribute, as `line: <tag>`. */
function nativeTitles(file: string, source: string): string[] {
  const found: string[] = [];
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      // A host element is a lowercase name; a component, a member access or a namespaced name is not.
      if (/^[a-z][a-z0-9]*$/.test(tag) && node.attributes.properties.some((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === 'title')) {
        found.push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}: <${tag}>`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe('no native title on the editor chrome (#2967)', () => {
  it.each([
    ['Toolbar.tsx', toolbar],
    ['StatusBar.tsx', statusBar],
    ['Editor.tsx', editor],
    ['PublishChanges.tsx', publish],
    ['SharePopover.tsx', share],
    ['RemoteSession.tsx', remote],
    ['WindowMenuButton.tsx', menuButton],
    ['StylePaste.tsx', stylePaste]
  ])('%s has none on an HTML element', (file, source) => {
    expect(nativeTitles(file, source)).toEqual([]);
  });

  it('finds one when there is one', () => {
    expect(nativeTitles('x.tsx', 'const a = <button title="Save">Save</button>;')).toEqual(['x.tsx:1: <button>']);
    expect(nativeTitles('x.tsx', 'const a = <><Group title="Notes" /><time dateTime={d} title={t} /></>;')).toEqual(['x.tsx:1: <time>']);
  });
});
