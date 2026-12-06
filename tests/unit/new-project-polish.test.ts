/**
 * New project polish (#3760): the style variation belongs to the theme that offered it, so choosing another theme
 * clears it; Enter on an empty name says what is missing; the name has the same length limit as Duplicate project;
 * the starter radios sit on their title's first line and the sample-images switch hugs its label.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const tsx = readFileSync(
  resolve("src/renderer/src/components/ProjectDialogs.tsx"),
  "utf8",
);
const css = readFileSync(
  resolve("src/renderer/src/components/ProjectDialogs.css"),
  "utf8",
);

describe("New project dialog polish (#3760)", () => {
  it("resets the variation when the theme changes", () => {
    const select =
      tsx.match(/id="new-project-theme"[\s\S]*?<\/select>/)?.[0] ?? "";
    expect(select).toMatch(
      /setThemeId\(e\.target\.value\);[\s\S]*setVariation\(''\)/,
    );
  });
  it("limits the name and answers Enter on an empty one", () => {
    expect(tsx).toMatch(
      /id="new-project-name"[\s\S]{0,80}maxLength=\{MAX_COPY_NAME\}/,
    );
    expect(tsx).toMatch(
      /if \(!name\.trim\(\) && !running\) \{[^}]*?if \(!problem\) setProblem\(\{ about: 'other', text: EMPTY_NAME \}\);\s*nameRef\.current\?\.focus\(\);/,
    );
  });
  it("aligns radios to the first title line and sizes the switch to its label", () => {
    expect(css).toMatch(
      /\.starter-card \.title-row \{[^}]*align-items: flex-start/,
    );
    expect(css).toMatch(
      /\.starter-card \.mark \{[^}]*margin-top: calc\(\(1lh - 16px\) \/ 2\)/,
    );
    expect(css).not.toMatch(/\.np-option > \.switch-row \{[^}]*calc\(\(100%/);
  });
});
