import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const baseCss = (file: string): string =>
  (JSON.parse(readFileSync(file, "utf8")) as { baseCss: string }).baseCss;

// Forced colours remove box-shadows and background images, so the canvas selection ring and the selected Layers row
// are drawn from outlines and system colours there (#1551).
function forcedBlocks(path: string, css = readFileSync(path, "utf8")): string {
  const out: string[] = [];
  let at = css.indexOf("@media (forced-colors: active)");
  while (at !== -1) {
    let depth = 0;
    let i = css.indexOf("{", at);
    const start = i;
    for (; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) break;
    }
    out.push(css.slice(start, i));
    at = css.indexOf("@media (forced-colors: active)", i);
  }
  return out.join("\n");
}

describe("forced colours keep the selection visible", () => {
  it("draws the canvas selection and hover as outlines", () => {
    const css = forcedBlocks("src/renderer/src/panels/Canvas.css");
    expect(css).toMatch(/\.ov-selected \{[^}]*outline: 3px solid SelectedItem/);
    expect(css).toMatch(/\.ov-hover \{[^}]*outline: 2px solid CanvasText/);
  });

  it("outlines the selected layer row, dashed for the others selected with it", () => {
    const css = forcedBlocks("src/renderer/src/panels/LayersPanel.css");
    expect(css).toMatch(
      /\.layer-row\.selected \{[^}]*outline: 2px solid SelectedItem/,
    );
    expect(css).toMatch(
      /\.layer-row\.selected:where\(\.member\) \{[^}]*outline-style: dashed/,
    );
  });

  it("keeps the canvas ring while the page scrolls and while a move is dragged", () => {
    const css = readFileSync("src/renderer/src/panels/Canvas.css", "utf8");
    const forced = forcedBlocks("src/renderer/src/panels/Canvas.css");
    expect(forced).not.toMatch(/paged/);
    // Placed after the rule that sets the moving outline, so it wins the tie.
    expect(css.indexOf("@media (forced-colors: active)")).toBeGreaterThan(
      css.indexOf(".ov-selected.moving {"),
    );
    expect(forced).toMatch(
      /\.ov-selected\.moving \{[^}]*outline-color: SelectedItem/,
    );
  });
});

// Foundation's tab row and choice group mark the chosen option by colour alone, which forced colours replace with one
// system colour, so there only the chosen tab keeps its bar and the choice that is on gains one (#1911).
describe.each([
  "resources/packs/foundation/pack.json",
  "resources/packs-dev/foundation-alt/pack.json",
])("forced colours keep %s's chosen tab and choice visible", (file) => {
  it("draws a bar under the chosen tab alone and inside the choice that is on", () => {
    const base = baseCss(file);
    const css = forcedBlocks(file, base);
    expect(css).toMatch(
      /\.so-tablist > \.so-plain-link\[role='tab'\]:not\(\[aria-selected='true'\]\)::after \{ display: none; \}/,
    );
    expect(css).toMatch(
      /\.so-tablist > \.so-plain-link\[role='tab'\]\[aria-selected='true'\]:active::after \{ border-block-end-color: CanvasText; \}/,
    );
    expect(css).toMatch(
      /\.so-tablist > \.so-plain-link\[role='tab'\]\[aria-selected='true'\]::after,\s*\.so-tablist/,
    );
    expect(css).toMatch(
      /\.so-choice-group > \.so-btn--secondary\[aria-pressed='true'\] \{ position: relative; \}/,
    );
    const bar =
      css.match(
        /\.so-choice-group > \.so-btn--secondary\[aria-pressed='true'\]::after \{[^}]*\}/,
      )?.[0] ?? "";
    expect(bar).toMatch(/content: '';/);
    expect(bar).toMatch(/position: absolute;/);
    expect(bar).toMatch(/border-block-end: 2px solid ButtonText;/);
    // After the rules that colour the chosen tab's bar while it is pressed, so it wins the tie.
    expect(base.indexOf("@media (forced-colors: active)")).toBeGreaterThan(
      base.indexOf(
        ".so-tablist > .so-plain-link[role='tab'][aria-selected='true']:active::after",
      ),
    );
  });
});

describe("forced colours keep colour swatches and the crop drawing (#2264)", () => {
  it("opts the swatches, chips, picker surfaces and thumbs out of replacement", () => {
    const css = forcedBlocks("src/renderer/src/components/ColorPick.css");
    for (const sel of [
      ".color-pick",
      ".color-chip",
      ".color-pop-area",
      ".color-pop-track",
      ".color-pop-thumb",
    ])
      expect(css).toMatch(
        new RegExp(
          `(?:^|[\\s,])${sel.replace(".", "\\.")}(?=[\\s,{])[^{]*\\{[^}]*forced-color-adjust: none`,
        ),
      );
    expect(css).toMatch(/\.color-pop-unit \{[^}]*forced-color-adjust: none/);
  });

  it("opts the crop stage out so the shade, thirds and handles keep drawing", () => {
    const css = forcedBlocks("src/renderer/src/panels/CropRotateDialog.css");
    expect(css).toMatch(/\.crop-dialog-stage \{[^}]*forced-color-adjust: none/);
  });
});
