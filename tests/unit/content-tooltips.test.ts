/**
 * Content and the SEO view use the app tooltip (#2972), never a native `title`: that one waits on the OS's delay, never
 * shows on keyboard focus, and is often a sentence. A `title` on an `iframe` names its frame, and a `title` prop on a
 * component (a dialog, a section, an image field) is that component's own, so neither is one.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const FILES = [
  'panels/TableEditor.tsx',
  'panels/PostsPanel.tsx',
  'panels/PostWriter.tsx',
  'panels/PostTerms.tsx',
  'panels/SeoView.tsx',
  'panels/EntryFields.tsx',
  'panels/EntryValueFields.tsx',
  'panels/PostSearchFields.tsx',
  'panels/PageSearchFields.tsx',
  'panels/TagField.tsx',
  'panels/CollectionListControls.tsx',
  'panels/WorkspacePreview.tsx',
  'panels/WorkspaceChecks.tsx',
  'panels/PostImportReview.tsx',
  'panels/TableImportDialog.tsx',
  'panels/RecordImportDialog.tsx',
  'components/RichTextField.tsx'
];

/** Where an HTML element (a lower-case tag other than an iframe) is given a `title`. */
function nativeTitles(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(resolve('src/renderer/src', file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      if (/^[a-z]/.test(tag) && tag !== 'iframe') {
        for (const a of node.attributes.properties) {
          if (ts.isJsxAttribute(a) && a.name.getText(source) === 'title')
            found.push(`${file}:${source.getLineAndCharacterOfPosition(a.getStart(source)).line + 1} <${tag}>`);
          // A spread of an object written out in place.
          if (
            ts.isJsxSpreadAttribute(a) &&
            ts.isObjectLiteralExpression(a.expression) &&
            a.expression.properties.some((p) => p.name?.getText(source) === 'title')
          )
            found.push(`${file}:${source.getLineAndCharacterOfPosition(a.getStart(source)).line + 1} <${tag}> {...{ title }}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('Content and the SEO view carry no native title tooltips (#2972)', () => {
  it.each(FILES)('%s', (file) => {
    expect(nativeTitles(file)).toEqual([]);
  });
});
