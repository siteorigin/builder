/**
 * An entry's links to the entries beside it, at phone width in Chromium (#2914). Foundation's entry layout ends with
 * "Previous: …" and "Next: …"; a new blog or collection copies that layout, so each link must be a comfortable tap
 * target out of the box: at least 44×44px on its own box below 768px, as the preview's tap-target check
 * (src/runtime/bridge/readability.js, TAP_TARGET_PX) measures it. The exported entry page is rendered on the server as the
 * static site ships it, with the theme's stylesheets and the page's scoped styles.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GraphNode, ProjectState } from "@shared/types";
import { createStarterState } from "@catalogue/starters";
import { applyOperations } from "@pipeline/apply";
import { STYLES_DIR, generateProject } from "@generator/index";
import { publishedState } from '@engine/published-state';
import { removeRendered, serverHtml } from "./generated-site";
import { scopedStyles } from "./fixtures/split-layout-styles";

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = "https://entry-taps.test";
/** The preview's minimum, and the half pixel it forgives (TAP_TARGET_PX in src/runtime/bridge/readability.js). */
const TAP = 44 - 0.5;

/** Three published posts in `theme`, the newest and oldest with one-letter titles, so their links are as short as they come. */
function blog(theme: string): ProjectState {
  return applyOperations(
    createStarterState("business", "Riverside Studio", false),
    [
      { type: "theme.apply", themeId: theme },
      { type: "collection.create", collectionId: "posts" },
      {
        type: "entry.create",
        collectionId: "posts",
        entryId: "en_old",
        title: "A",
        publishedAt: "2026-01-12",
        draft: false,
        body: ["Bring an apron."],
      },
      {
        type: "entry.create",
        collectionId: "posts",
        entryId: "en_middle",
        title: "Glazing evenings",
        publishedAt: "2026-02-01",
        draft: false,
        body: ["Clay supplied."],
      },
      {
        type: "entry.create",
        collectionId: "posts",
        entryId: "en_new",
        title: "B",
        publishedAt: "2026-03-02",
        draft: false,
        body: ["Twenty new makers."],
      },
    ],
  ).state;
}

const named = (s: ProjectState, name: string) =>
  Object.values(s.collections.posts.settings.template.nodes).find(
    (n) => n.name === name,
  ) as GraphNode;

async function entryPage(s: ProjectState, prefix: string): Promise<string> {
  const files = generateProject(publishedState(s));
  const route = "src/routes/blog/glazing-evenings/+page.svelte";
  if (!files.has(route))
    throw new Error("Expected the page of the middle post");
  const { css, ssr } = scopedStyles(
    files,
    files,
    await serverHtml(files, prefix, route),
  );
  const styles = [
    ...["tokens", "theme", "components", "site"].map(
      (f) => files.get(`${STYLES_DIR}/${f}.css`) ?? "",
    ),
    css,
  ].join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style></head><body><div id="app">${ssr}</div></body></html>`;
}

afterAll(removeRendered);

if (!browserInstalled)
  describe.skip("an entry’s previous and next links at phone width (needs Chromium)", () =>
    it("measures in a browser", () => {}));

describe.runIf(browserInstalled)(
  "an entry’s previous and next links at phone width in chromium",
  () => {
    let browser: Browser;

    beforeAll(async () => {
      browser = await chromium.launch({
        headless: true,
        executablePath: chromium.executablePath(),
        timeout: 30_000,
      });
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
    });

    it.each([
      { theme: "foundation", own: false, labels: ["Previous: B", "Next: A"] },
      {
        theme: "foundation-alt",
        own: false,
        labels: ["Previous: B", "Next: A"],
      },
      // An author's link text can be the title alone, a letter wide.
      { theme: "foundation", own: true, labels: ["B", "A"] },
    ])(
      "makes each link a 44px tap target with its label centred in it ($theme, own link text: $own)",
      async ({ theme, own, labels }) => {
        let s = blog(theme);
        if (own)
          s = applyOperations(s, [
            {
              type: "site.update",
              visitorText: {
                language: "en",
                text: { entryPrevious: "{title}", entryNext: "{title}" },
              },
            },
          ]).state;
        const body = await entryPage(s, `entry-nav-taps-${theme}-${own}-`);
        const page = await browser.newPage({
          viewport: { width: 390, height: 844 },
          hasTouch: true,
          isMobile: true,
        });
        try {
          await page.route(`${ORIGIN}/**`, (route) =>
            route.fulfill({ contentType: "text/html; charset=utf-8", body }),
          );
          await page.goto(`${ORIGIN}/blog/glazing-evenings/`);
          const boxes = await page.evaluate<
            Array<{
              text: string;
              width: number;
              height: number;
              centred: boolean;
            }>
          >(`(() => {
        return [...document.querySelectorAll('nav[aria-label] a')].map((a) => {
          const box = a.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(a);
          const text = range.getBoundingClientRect();
          return { text: a.textContent.trim(), width: box.width, height: box.height, centred: Math.abs((text.top + text.bottom) / 2 - (box.top + box.bottom) / 2) <= 1 && Math.abs((text.left + text.right) / 2 - (box.left + box.right) / 2) <= 1 };
        });
      })()`);
          expect(boxes.map((b) => b.text)).toEqual(labels);
          for (const b of boxes) {
            expect(b.width, b.text).toBeGreaterThanOrEqual(TAP);
            expect(b.height, b.text).toBeGreaterThanOrEqual(TAP);
            expect(b.centred, b.text).toBe(true);
          }
        } finally {
          await page.close();
        }
      },
      60_000,
    );

    it("still hides a link its author hides at phone width, and shows it again wider", async () => {
      const s = structuredClone(blog("foundation"));
      const next = named(s, "Next entry");
      next.styles = {
        ...next.styles,
        phone: { ...next.styles?.phone, hidden: true },
      };
      const body = await entryPage(s, "entry-nav-taps-hidden-");
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
      });
      try {
        await page.route(`${ORIGIN}/**`, (route) =>
          route.fulfill({ contentType: "text/html; charset=utf-8", body }),
        );
        await page.goto(`${ORIGIN}/blog/glazing-evenings/`);
        const shown = () =>
          page.evaluate<string[]>(
            `[...document.querySelectorAll('nav[aria-label] a')].filter((a) => a.getBoundingClientRect().height > 0).map((a) => a.textContent.trim())`,
          );
        expect(await shown()).toEqual(["Previous: B"]);
        await page.setViewportSize({ width: 1024, height: 800 });
        expect(await shown()).toEqual(["Previous: B", "Next: A"]);
      } finally {
        await page.close();
      }
    }, 60_000);
  },
);
