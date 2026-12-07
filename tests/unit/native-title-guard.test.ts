/// <reference types="vite/client" />
/**
 * Every control under `src/renderer/src` names itself with the app's tooltip (#2961), never a native `title` attribute
 * (#2967, #2975). A `title` on an HTML element is the browser's own tooltip: slow, unstyled, without keycaps, and not
 * shown to the keyboard. Allowed: an `iframe`'s title (its required accessible name) and `title` as a prop of a
 * component, such as a dialog or a group's heading.
 */
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/** Every renderer source file, raw. A glob import keeps the files in the test's import graph, so CI reruns it when one changes. */
const sources = import.meta.glob<string>('/src/renderer/src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true });

const isTitle = (name: string) => name.toLowerCase() === 'title';

/**
 * Every place in `source` that sets a native title on an HTML element, as `file:line: what`: a `title` attribute on a
 * host element (`<button title>`, or a `{...{ title }}` spread of an object literal), `setAttribute('title', ...)`,
 * a `title` key in `createElement(tag, { title })`, and `el.title = ...` in a file that builds DOM by hand.
 */
function nativeTitles(file: string, source: string): string[] {
  const found: string[] = [];
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const buildsDom = /\bdocument\.createElement\(|\.createElementNS\(|\.cloneNode\(|\binnerHTML\b/.test(source);
  const at = (node: ts.Node, what: string) =>
    found.push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}: ${what}`);
  const objectHasTitle = (o: ts.ObjectLiteralExpression) =>
    o.properties.some((p) => p.name && isTitle(p.name.getText(sf).replace(/^['"]|['"]$/g, '')));
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      // A host element is a lowercase name (or has a dash, a custom element); a component, a member access or a namespaced name is not.
      // An iframe's title is its required accessible name, not a tooltip.
      if (/^[a-z][a-z0-9-]*$/.test(tag) && tag !== 'iframe') {
        const has = node.attributes.properties.some(
          (p) =>
            (ts.isJsxAttribute(p) && isTitle(p.name.getText(sf))) ||
            (ts.isJsxSpreadAttribute(p) && ts.isObjectLiteralExpression(p.expression) && objectHasTitle(p.expression))
        );
        if (has) at(node, `<${tag}>`);
      }
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(sf);
      const [first, second] = node.arguments;
      if (/\.setAttribute$/.test(callee) && first && ts.isStringLiteralLike(first) && isTitle(first.text)) at(node, 'setAttribute(title)');
      if (
        /(^|\.)createElement$/.test(callee) &&
        first &&
        ts.isStringLiteralLike(first) &&
        first.text !== 'iframe' &&
        /^[a-z]/.test(first.text) &&
        second &&
        ts.isObjectLiteralExpression(second) &&
        objectHasTitle(second)
      )
        at(node, `createElement(${first.text}, { title })`);
    } else if (
      buildsDom &&
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === 'title' &&
      node.left.expression.getText(sf) !== 'document'
    ) {
      at(node, `${node.left.getText(sf)} =`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe('no native title on a renderer control (#2967, #2975)', () => {
  it('scans the renderer', () => {
    expect(Object.keys(sources).filter((f) => f.endsWith('.tsx')).length).toBeGreaterThan(100);
  });

  it('has none on an HTML element anywhere under src/renderer/src', () => {
    const found = Object.entries(sources).flatMap(([file, source]) => nativeTitles(file.replace(/^\//, ''), source));
    // A native title is the browser's tooltip: late, unstyled and not shown to the keyboard.
    // Wrap the control in the app tooltip (`Tooltip`, src/renderer/src/components/Tooltip.tsx) instead.
    expect(found, 'Use the app tooltip (components/Tooltip.tsx) instead of a native title').toEqual([]);
  });

  it('finds one when there is one', () => {
    expect(nativeTitles('x.tsx', 'const a = <button title="Save">Save</button>;')).toEqual(['x.tsx:1: <button>']);
    expect(nativeTitles('x.tsx', 'const a = <><Group title="Notes" /><time dateTime={d} title={t} /></>;')).toEqual(['x.tsx:1: <time>']);
    expect(nativeTitles('x.tsx', 'const a = <button {...{ title: t }} />;')).toEqual(['x.tsx:1: <button>']);
    expect(nativeTitles('x.ts', "b.setAttribute('title', t);")).toEqual(['x.ts:1: setAttribute(title)']);
    expect(nativeTitles('x.ts', "const b = document.createElement('div'); b.title = t;")).toEqual(['x.ts:1: b.title =']);
    expect(nativeTitles('x.ts', "h('button', { title: t });\nReact.createElement('button', { title: t });")).toEqual([
      'x.ts:2: createElement(button, { title })'
    ]);
  });

  it('allows an iframe title, a component prop and document.title', () => {
    expect(nativeTitles('x.tsx', 'const a = <iframe title="Preview" />;')).toEqual([]);
    expect(nativeTitles('x.tsx', 'const a = <Dialog title="Notes" />;')).toEqual([]);
    expect(nativeTitles('x.ts', "document.title = t; const d = document.createElement('div');")).toEqual([]);
    expect(nativeTitles('x.ts', 'edit.title = t;')).toEqual([]);
  });
});
