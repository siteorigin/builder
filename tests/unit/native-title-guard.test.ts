/// <reference types="vite/client" />
/**
 * Every control under `src/renderer/src` is named with the app's tooltip (#2961), never a native `title` attribute
 * (#2967, #2975). A `title` on an HTML element is the browser's own
 * tooltip: slow, unstyled, without keycaps, and not shown to the keyboard. (`title` as a prop of a component, such as a
 * dialog or a group's heading, is not that.)
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** Every renderer source file, raw. A glob import keeps the files in the test's import graph, so CI reruns it when one changes. */
const sources = import.meta.glob<string>("/src/renderer/src/**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Every HTML element in `source` that carries a `title` attribute, as `line: <tag>`. */
function nativeTitles(file: string, source: string): string[] {
  const found: string[] = [];
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      // A host element is a lowercase name; a component, a member access or a namespaced name is not.
      // An iframe's title is its required accessible name, not a tooltip.
      if (
        /^[a-z][a-z0-9]*$/.test(tag) &&
        tag !== "iframe" &&
        node.attributes.properties.some(
          (p) => ts.isJsxAttribute(p) && p.name.getText(sf) === "title",
        )
      ) {
        found.push(
          `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}: <${tag}>`,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe("no native title on a renderer control (#2967, #2975)", () => {
  it("scans the renderer", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
  });

  it("has none on an HTML element anywhere under src/renderer/src", () => {
    const found = Object.entries(sources)
      .filter(([file]) => file.endsWith(".tsx"))
      .flatMap(([file, source]) =>
        nativeTitles(file.replace(/^\//, ""), source),
      );
    // Wrap the control in the app tooltip (`Tooltip`, components/Tooltip.tsx) instead of a native `title`.
    expect(
      found,
      "A native title is the browser tooltip: late, unstyled and not shown to the keyboard. Use the app tooltip.",
    ).toEqual([]);
  });

  it("finds one when there is one", () => {
    expect(
      nativeTitles("x.tsx", 'const a = <iframe title="Preview" />;'),
    ).toEqual([]);
    expect(
      nativeTitles("x.tsx", 'const a = <button title="Save">Save</button>;'),
    ).toEqual(["x.tsx:1: <button>"]);
    expect(
      nativeTitles(
        "x.tsx",
        'const a = <><Group title="Notes" /><time dateTime={d} title={t} /></>;',
      ),
    ).toEqual(["x.tsx:1: <time>"]);
  });
});
