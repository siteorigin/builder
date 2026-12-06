/**
 * Where the canvas's selection chip goes (#905): parked in the strip above the page, never over the page, lined up with
 * the selection and inside the frame.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHIP_H, chipLeft } from "../../src/renderer/src/lib/chip-place";

describe("the selection chip", () => {
  it("lines up with the selection, inside the frame", () => {
    expect(chipLeft(120, 200, 1000)).toBe(120);
    expect(chipLeft(-40, 200, 1000)).toBe(0);
    // Near the frame's right edge it ends at the edge rather than past it.
    expect(chipLeft(900, 200, 1000)).toBe(800);
    // Wider than the frame: from its left.
    expect(chipLeft(50, 1200, 1000)).toBe(0);
  });

  it("takes the strip’s whole width, whatever width it had for the last selection", () => {
    // A short chip near the right edge, then a longer one: it moves left to fit rather than keeping the short one's place.
    expect(chipLeft(900, 80, 1000)).toBe(900);
    expect(chipLeft(900, 300, 1000)).toBe(700);
  });

  it("stays within the part of a wider-than-canvas frame in view (#2741)", () => {
    // Scrolled so the frame's first 300 px are off the canvas's left edge: a selection there is not followed off it.
    expect(chipLeft(40, 200, 1280, { left: 300, right: 900 })).toBe(300);
    // Nor off the right edge, however far the selection runs on.
    expect(chipLeft(1100, 200, 1280, { left: 300, right: 900 })).toBe(700);
    // A selection in view keeps its place.
    expect(chipLeft(500, 200, 1280, { left: 300, right: 900 })).toBe(500);
    // The frame's own edges still bound it, and a view wider than the chip's room never pushes it past them.
    expect(chipLeft(1200, 200, 1280, { left: 1000, right: 1500 })).toBe(1080);
    expect(chipLeft(10, 200, 1280, { left: -30, right: 600 })).toBe(10);
  });

  it("is drawn above the page frame, never on it", () => {
    // The canvas parks it its own height and a gap above the frame's top edge: nothing of it reaches the page.
    // The chip itself is drawn by canvas/SelectionChrome; Canvas places it and hands it the view.
    const chrome = readFileSync("src/renderer/src/panels/canvas/SelectionChrome.tsx", "utf8");
    const canvas = readFileSync("src/renderer/src/panels/Canvas.tsx", "utf8");
    expect(chrome).toMatch(/const top = -CHIP_H - 6;/);
    expect(chrome).not.toMatch(/chipPlacement|placement === 'inside'/);
    expect(canvas).not.toMatch(/chipPlacement|placement === 'inside'/);
    const both = chrome + canvas;
    // Both chips (selected, and text being typed) line up with the selection and may be as wide as the frame: a
    // collection layout's band has a row of its own, so nothing else shares the strip.
    expect(
      both.match(/chipLeft\(box\.left, w, frameWidth, view\)/g),
    ).toHaveLength(1);
    expect(
      both.match(
        /maxWidth: view \? Math\.min\(frameWidth, view\.right - view\.left\) : frameWidth \}/g,
      ),
    ).toHaveLength(2);
    // The canvas hands it the part of the frame in view, measured from its scroll position (#2741).
    expect(canvas).toMatch(/view=\{chipView\}/);
    expect(canvas).toMatch(/onScroll=\{measureScrollView\}/);
    // The height the canvas parks it by is the height the stylesheet draws it at.
    expect(readFileSync("src/renderer/src/panels/Canvas.css", "utf8")).toMatch(
      new RegExp(`\\.ov-chip \\{[^}]*height: ${CHIP_H}px;`),
    );
  });
});
