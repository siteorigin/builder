/**
 * The article writer bar's details button (#3030): from deep in a long post it opens the collapsed details, brings them
 * under the bar and focuses them, whether they were closed or already open, and on a synced (read-only) entry.
 * A structured collection already shows its fields inline, so it has no button.
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright";
import { build, type Rolldown } from "vite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import type { ProjectState } from "@shared/types";
import { todayDate } from "@shared/dates";
import { createStarterState } from "@catalogue/starters";
import { run } from "./fixtures/seo-site";

const browserInstalled = existsSync(chromium.executablePath());
const SITE = "http://post-details-button.test";
const src = (path: string) => JSON.stringify(resolve("src", path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostWriter } from ${src("renderer/src/panels/PostWriter")};`,
  `import { PublishControls } from ${src("renderer/src/panels/PublishChanges")};`,
  `import { useStore } from ${src("renderer/src/store")};`,
  "function Editor() {",
  "  const leftTab = useStore((s) => s.leftTab);",
  '  return h("div", null, h("div", { id: "toolbar" }, h(PublishControls, { keys: (k) => k, unpublished: false, unpublishedNote: "", compact: false })), h("div", { id: "writer" }, h(PostWriter, { hidden: leftTab !== "posts" })));',
  "}",
  "window.mount = (state, post, assetUsage) => {",
  "  flushSync(() => useStore.setState({",
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId: 'posts', entryId: post }, postView: 'write'",
  "  }));",
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Editor)));",
  "};",
  "window.so = {",
  "  set: (patch) => flushSync(() => useStore.setState(patch)),",
  // A change as it arrives from main: the whole project, new objects throughout.
  "  change: (state) => flushSync(() => { const s = useStore.getState().snapshot; useStore.setState({ snapshot: { ...s, state, assetUsage: { ...s.assetUsage }, revision: s.revision + 1 } }); }),",
  "  toasts: () => useStore.getState().toasts.map((t) => t.text),",
  "  assets: () => useStore.getState().snapshot.state.assets.assets,",
  "  modal: () => useStore.getState().modal?.kind ?? null",
  "};",
].join("\n");

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: "silent",
    resolve: {
      alias: Object.fromEntries(
        ["shared", "engine", "generator", "pipeline", "catalogue", "agent", "runtime"].map(
          (n) => [`@${n}`, resolve("src", n)],
        ),
      ),
    },
    define: { "process.env.NODE_ENV": '"development"' },
    plugins: [
      {
        name: "post-details-button",
        enforce: "pre",
        resolveId: (id, importer) =>
          id === "\0entry"
            ? id
            : id.endsWith(".css") &&
                importer &&
                existsSync(resolve(dirname(importer), id))
              ? "\0empty"
              : null,
        load: (id) => (id === "\0entry" ? ENTRY : id === "\0empty" ? "" : null),
      },
    ],
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        input: "\0entry",
        output: { format: "iife", codeSplitting: false },
      },
    },
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find(
    (o) => o.type === "chunk",
  );
  if (!chunk || chunk.type !== "chunk")
    throw new Error("The writer did not bundle");
  return chunk.code;
}

const site = (change?: (state: ProjectState) => void): ProjectState => {
  const state = run(
    createStarterState("blank", "Riverside Studio", false),
    { type: "collection.create", collectionId: "posts" },
    {
      type: "entry.create",
      collectionId: "posts",
      entryId: "en_spring",
      title: "Spring classes",
      publishedAt: todayDate(),
      draft: false,
    },
  );
  change?.(state);
  return state;
};

describe.skipIf(!browserInstalled)(
  "the Post details button (#3030)",
  { timeout: 30_000 },
  () => {
    let browser: Browser;
    let script: string;
    let context: BrowserContext;
    let page: Page;
    let errors: string[];

    /** The bar's More menu, and its Go to post details item. */
    const more = () =>
      page
        .locator("#writer .post-bar")
        .getByRole("button", { name: "More post actions" });
    const button = () => ({
      click: async () => {
        await more().click();
        await page.getByRole("menuitem", { name: /^Go to post details/ }).click();
      },
    });
    const head = () =>
      page.locator('#writer [data-section="post-details"] .section-head');
    const mount = (state: ProjectState) =>
      page.evaluate(
        (state) =>
          (
            globalThis as unknown as {
              mount(s: unknown, post: string, usage: unknown): void;
            }
          ).mount(state, "en_spring", {}),
        state,
      );
    /** A long post: the details sit far above the scroll position. */
    const makeLong = () =>
      page.evaluate(`(() => {
      const scroller = document.querySelector('#writer .post-scroll');
      const pad = document.createElement('div');
      pad.style.height = '5000px';
      scroller.querySelector('.post-page').appendChild(pad);
      scroller.style.overflow = 'auto';
      scroller.style.height = '500px';
      scroller.scrollTop = 4000;
    })()`);
    const scrolledTo = async () => {
      await page.waitForFunction(`(() => {
      const scroller = document.querySelector('#writer .post-scroll');
      const section = document.querySelector('#writer [data-section="post-details"]');
      // Brought to the top, with a little room above its heading for the focus ring.
      return Math.abs(section.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12) < 4;
    })()`);
    };
    const focused = () =>
      page.evaluate(
        `document.activeElement.matches('#writer [data-section="post-details"] .section-head')`,
      );

    beforeAll(async () => {
      [script, browser] = await Promise.all([
        bundle(),
        chromium.launch({ headless: true }),
      ]);
    }, 120_000);
    afterAll(async () => {
      await browser?.close();
    }, 60_000);
    beforeEach(async () => {
      context = await browser.newContext({
        viewport: { width: 1200, height: 900 },
        reducedMotion: "reduce",
      });
      context.setDefaultTimeout(5_000);
      page = await context.newPage();
      errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route(`${SITE}/**`, (route) =>
        new URL(route.request().url()).pathname === "/app.js"
          ? route.fulfill({
              contentType: "text/javascript; charset=utf-8",
              body: script,
            })
          : route.fulfill({
              contentType: "text/html; charset=utf-8",
              body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`,
            }),
      );
      await page.goto(`${SITE}/`);
    });
    afterEach(async () => {
      await context.close();
      expect(errors).toEqual([]);
    });

    it("opens collapsed details, scrolls them into view and focuses them", async () => {
      await mount(site());
      await page.evaluate(`localStorage.removeItem('section:post-details')`);
      expect(await head().getAttribute("aria-expanded")).toBe("false");
      await makeLong();
      await button().click();
      expect(await head().getAttribute("aria-expanded")).toBe("true");
      await scrolledTo();
      expect(await focused()).toBe(true);
    });

    it("scrolls to details that are already open and focuses them", async () => {
      await mount(site());
      await head().click();
      expect(await head().getAttribute("aria-expanded")).toBe("true");
      await makeLong();
      await button().click();
      expect(await head().getAttribute("aria-expanded")).toBe("true");
      await scrolledTo();
      expect(await focused()).toBe(true);
    });

    it("opens the details of a synced, read-only article", async () => {
      await mount(
        site((state) => {
          (state.collections.posts.settings as { sourceId?: string }).sourceId =
            "wordpress";
        }),
      );
      await makeLong();
      await button().click();
      expect(await head().getAttribute("aria-expanded")).toBe("true");
      await scrolledTo();
      expect(await focused()).toBe(true);
    });

    it("gives a structured collection no jump to details", async () => {
      await mount(
        site((state) => {
          (state.collections.posts.settings as { kind?: string }).kind =
            "structured";
        }),
      );
      await page.locator("#writer .post-bar").waitFor();
      // A draft record still has its More menu (Save draft), without the jump to details.
      if (await more().count()) {
        await more().click();
        await page.getByRole("menu").waitFor();
        expect(await page.getByRole("menuitem", { name: /^Go to post details/ }).count()).toBe(0);
      }
    });
  },
);
