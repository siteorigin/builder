/**
 * Site styles and the style controls use the app's tooltip (#2969): no control in this area carries a native `title`,
 * which shows only after the OS delay and never on keyboard focus. `title` on a component (a Section's heading, a
 * dialog's, ImageEditor's) is a prop, not a tooltip, and is left alone.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const AREA = [
  'panels/SiteStyles.tsx',
  'panels/ContractControls.tsx',
  'panels/StyleControls.tsx',
  'panels/InteractionControls.tsx',
  'panels/PlacedSlotsSection.tsx',
  'panels/CustomTokens.tsx',
  'panels/FontSelect.tsx',
  'panels/FontFiles.tsx',
  'panels/FontFaceHead.tsx',
  'panels/PaletteHarmony.tsx',
  'panels/StatePicker.tsx',
  'panels/StylePaste.tsx',
  'panels/VisitorText.tsx',
  'panels/FocusEditor.tsx',
  'components/ColorPick.tsx'
];

/** Every `title` attribute written on a plain HTML element (a lowercase tag), as `file:line <tag>`. */
function nativeTitles(file: string): string[] {
  const source = readFileSync(resolve('src/renderer/src', file), 'utf8');
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && node.name.getText() === 'title') {
      const tag = (node.parent.parent as ts.JsxOpeningElement | ts.JsxSelfClosingElement).tagName.getText();
      if (/^[a-z]/.test(tag)) found.push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1} <${tag}>`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe('the app tooltip in Site styles and the style controls', () => {
  for (const file of AREA) it(`${file} has no native title`, () => expect(nativeTitles(file)).toEqual([]));
});
